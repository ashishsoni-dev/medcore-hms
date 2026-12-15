$ErrorActionPreference = 'Stop'
$script:OfflineRoot = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (!$env:LOCALAPPDATA) { throw 'LOCALAPPDATA is required.' }
$hasher = [System.Security.Cryptography.SHA256]::Create()
try {
    $rootBytes = [System.Text.Encoding]::UTF8.GetBytes($script:OfflineRoot.ToLowerInvariant())
    $rootHash = ([BitConverter]::ToString($hasher.ComputeHash($rootBytes))).Replace('-', '').ToLowerInvariant().Substring(0, 16)
} finally { $hasher.Dispose() }
$script:OfflineProject = "medcore-hms-offline-$rootHash"
$script:OfflineState = Join-Path $env:LOCALAPPDATA "MedCoreHMS\offline\$rootHash"
$script:OfflineCompose = Join-Path $script:OfflineRoot 'infra\compose.offline.yaml'
$script:StateFiles = @('compose.env','postgres.env','redis.env','redis.conf','app.env','owner.env','auth.env','clinical.env','runtime-infra.env','owner-infra.env','installation.txt')
function Invoke-OfflineDocker {
    param([Parameter(Mandatory=$true)][string[]]$Arguments,[string]$InputText)
    if ($PSBoundParameters.ContainsKey('InputText')) { $InputText | & docker.exe @Arguments }
    else { & docker.exe @Arguments }
    if ($LASTEXITCODE -ne 0) { throw "Docker command failed: $($Arguments[0])" }
}
function Assert-OfflineEngine {
    Get-Command docker.exe -ErrorAction Stop | Out-Null
    if ($env:DOCKER_HOST -or $env:BUILDX_BUILDER) { throw 'Refusing overridden Docker host or builder.' }
    $ctx = (Invoke-OfflineDocker @('context','show')).Trim()
    $endpoint = (Invoke-OfflineDocker @('context','inspect',$ctx,'--format','{{.Endpoints.docker.Host}}')).Trim()
    if ($endpoint -notin @('npipe:////./pipe/dockerDesktopLinuxEngine','npipe:////./pipe/docker_engine')) { throw 'Use the local Docker Desktop Linux engine.' }
    if ((Invoke-OfflineDocker @('info','--format','{{.OSType}}')).Trim() -cne 'linux') { throw 'Linux containers required.' }
}
function New-OfflineSecret {
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $bytes = New-Object byte[] 32
        $rng.GetBytes($bytes)
        return ([BitConverter]::ToString($bytes)).Replace('-', '').ToLowerInvariant()
    } finally { $rng.Dispose() }
}
function Write-NewOfflineFile {
    param([string]$Name,[string]$Content)
    $file = Join-Path $script:OfflineState $Name
    $handle = [System.IO.File]::Open($file,[System.IO.FileMode]::CreateNew,[System.IO.FileAccess]::Write,[System.IO.FileShare]::None)
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($Content)
        $handle.Write($bytes,0,$bytes.Length)
        $handle.Flush()
    } finally { $handle.Dispose() }
}
function Assert-OfflineState {
    if (!(Test-Path -LiteralPath $script:OfflineState -PathType Container)) { throw 'Offline installation state missing. Run start-offline-stack.ps1.' }
    if ((Get-Item -LiteralPath $script:OfflineState).Attributes -band [System.IO.FileAttributes]::ReparsePoint) { throw 'Offline state cannot be a junction or symlink.' }
    foreach ($name in $script:StateFiles) {
        $file = Join-Path $script:OfflineState $name
        if (!(Test-Path -LiteralPath $file -PathType Leaf) -or ((Get-Item -LiteralPath $file).Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { throw "Incomplete or redirected offline state: $name. Preserve files and volumes; do not regenerate secrets." }
    }
    if ((Get-Content -LiteralPath (Join-Path $script:OfflineState 'installation.txt') -Raw).Trim() -cne $script:OfflineProject) { throw 'Offline installation marker mismatch.' }
}
function Initialize-OfflineState {
    if (Test-Path -LiteralPath $script:OfflineState) { Assert-OfflineState; return }
    # If state has disappeared but data persists, fail closed instead of regenerating keys.
    $volumes = @(Invoke-OfflineDocker @('volume','ls','--filter',"label=com.docker.compose.project=$script:OfflineProject",'--format','{{.Name}}'))
    $containers = @(Invoke-OfflineDocker @('ps','-a','--filter',"label=com.docker.compose.project=$script:OfflineProject",'--format','{{.ID}}'))
    if ($volumes.Count -or $containers.Count) { throw 'Existing offline Docker state has no credential files. Restore the original state; no reset performed.' }
    New-Item -ItemType Directory -Path $script:OfflineState -ErrorAction Stop | Out-Null
    # Restrict generated state to the current Windows user and SYSTEM, outside the source tree.
    $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    & icacls.exe $script:OfflineState /inheritance:r /grant:r "*${sid}:(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'Could not restrict offline state ACL; no credentials generated.' }
    $pg = New-OfflineSecret
    $app = New-OfflineSecret
    $redis = New-OfflineSecret
    $jwt = New-OfflineSecret
    $challenge = New-OfflineSecret
    $csrf = New-OfflineSecret
    $clinical = New-OfflineSecret
    $appUrl = "postgresql://medcore_app:${app}@127.0.0.1:5432/medcore"
    $ownerUrl = "postgresql://medcore:${pg}@127.0.0.1:5432/medcore"
    Write-NewOfflineFile 'compose.env' "# Generated locally; no provider credentials.`n"
    Write-NewOfflineFile 'postgres.env' "POSTGRES_DB=medcore`nPOSTGRES_USER=medcore`nPOSTGRES_PASSWORD=$pg`nPOSTGRES_HOST_AUTH_METHOD=scram-sha-256`n"
    Write-NewOfflineFile 'redis.env' "REDISCLI_AUTH=$redis`n"
    Write-NewOfflineFile 'redis.conf' "bind 127.0.0.1`nprotected-mode yes`nport 6379`nappendonly yes`ndir /data`nrequirepass $redis`n"
    Write-NewOfflineFile 'app.env' "APP_DATABASE_URL=$appUrl`n"
    Write-NewOfflineFile 'owner.env' "DATABASE_URL=$ownerUrl`nAPP_DATABASE_URL=$appUrl`n"
    Write-NewOfflineFile 'auth.env' "AUTH_JWT_SECRET=$jwt`nAUTH_CHALLENGE_SECRET=$challenge`nAUTH_CSRF_SECRET=$csrf`nAUTH_REDIS_URL=redis://:${redis}@127.0.0.1:6379/0`nAUTH_ALLOWED_ORIGIN=http://127.0.0.1:3000`n"
    Write-NewOfflineFile 'clinical.env' "MEDCORE_CLINICAL_KEY=$clinical`n"
    Write-NewOfflineFile 'runtime-infra.env' "MEDCORE_POSTGRES_PORT=5432`n"
    Write-NewOfflineFile 'owner-infra.env' "MEDCORE_POSTGRES_PORT=5432`nMEDCORE_POSTGRES_PASSWORD=$pg`n"
    Write-NewOfflineFile 'installation.txt' "$script:OfflineProject`n"
    Assert-OfflineState
    Write-Host 'PASS fresh independent offline credentials created outside project source.'
}
function Invoke-OfflineCompose {
    param([Parameter(Mandatory=$true)][string[]]$Arguments,[string]$InputText)
    Assert-OfflineState
    $env:MEDCORE_OFFLINE_PROJECT = $script:OfflineProject
    $env:MEDCORE_OFFLINE_ROOT = $script:OfflineRoot.Replace('\','/')
    $env:MEDCORE_OFFLINE_STATE = $script:OfflineState.Replace('\','/')
    $prefix = @('compose','--project-name',$script:OfflineProject,'--project-directory',$script:OfflineRoot,'--env-file',(Join-Path $script:OfflineState 'compose.env'),'-f',$script:OfflineCompose)
    if ($PSBoundParameters.ContainsKey('InputText')) { Invoke-OfflineDocker -Arguments ($prefix + $Arguments) -InputText $InputText }
    else { Invoke-OfflineDocker -Arguments ($prefix + $Arguments) }
}
