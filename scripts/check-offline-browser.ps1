# Test the populated local Compose stack without host Node.js or Playwright.
param([switch]$OfflineConfirmed)
$ErrorActionPreference = 'Stop'
if (!$OfflineConfirmed) { throw 'Disconnect internet access first, then pass -OfflineConfirmed.' }
. (Join-Path $PSScriptRoot 'offline-common.ps1')
Assert-OfflineEngine
Assert-OfflineState
# Never use a host service or an unrelated Compose project as a test target.
$running = @(Invoke-OfflineCompose @('ps','--status','running','--services'))
foreach ($service in @('gateway','postgres','redis','api','frontend','scheduler','delivery')) {
    if ($service -notin $running) { throw "Required offline service not running: $service" }
}
$gateway = (Invoke-OfflineCompose @('ps','-q','gateway')).Trim()
if ($gateway -cnotmatch '^[0-9a-f]{64}$') { throw 'Could not identify a single running offline gateway.' }
# Windows PowerShell 5.1 strips embedded double quotes from some native arguments.
# Use a quote-free Go template and read the dotted label names in PowerShell.
$gatewayLabelJson = (Invoke-OfflineDocker @('inspect','--format','{{json .Config.Labels}}',$gateway)).Trim()
$gatewayLabels = $gatewayLabelJson | ConvertFrom-Json -ErrorAction Stop
if ($null -eq $gatewayLabels -or $gatewayLabels.'com.docker.compose.project' -cne $script:OfflineProject -or $gatewayLabels.'com.docker.compose.service' -cne 'gateway') { throw 'Gateway project or service mismatch.' }
$homepageResponse = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/' -TimeoutSec 15
$health = Invoke-RestMethod -Uri 'http://127.0.0.1:3001/health' -TimeoutSec 15
$directory = Invoke-RestMethod -Uri 'http://127.0.0.1:3001/hospitals/public' -Headers @{Origin='http://127.0.0.1:3000'} -TimeoutSec 15
if ($homepageResponse.StatusCode -ne 200 -or $homepageResponse.Content -notmatch 'MedCore HMS' -or $health.status -cne 'ok' -or $health.service -cne 'medcore-api' -or $directory.success -ne $true -or @($directory.data).Count -ne 2 -or ((@($directory.data | ForEach-Object {$_.name} | Sort-Object) -join '|') -cne 'MedCore Fictional Demo Hospital A|MedCore Fictional Demo Hospital B')) { throw 'Published Nginx/seeded API preflight failed.' }
Write-Host 'PASS published Nginx homepage, health and exact populated hospital directory.'
$credentialDir = Join-Path $script:OfflineState 'demo-credentials'
$credentialFile = Join-Path $credentialDir 'demo-credentials.dpapi'
$folder = Get-Item -LiteralPath $credentialDir
$item = Get-Item -LiteralPath $credentialFile
if (!$folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 1048576) { throw 'Invalid protected offline credential path.' }
$profile = Join-Path $script:OfflineRoot 'infra\chromium-seccomp.json'
$launcher = Join-Path $script:OfflineRoot 'infra\chromium-launcher.sh'
$testFile = Join-Path $script:OfflineRoot 'backend\tests\compose-offline-browser-check.cjs'
$appFile = Join-Path $script:OfflineState 'app.env'
foreach ($file in @($profile,$launcher,$testFile,$appFile)) {
    $entry = Get-Item -LiteralPath $file
    if ($entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $entry.FullName.Contains(',')) { throw 'Unexpected redirected file or comma in Docker mount path.' }
}
# The same verified API sandbox policy and launcher; no DB owner or encryption keys.
$profileJson = Get-Content -LiteralPath $profile -Raw | ConvertFrom-Json
if ($profileJson.defaultAction -cne 'SCMP_ACT_ERRNO') { throw 'Unexpected seccomp default policy.' }
foreach ($syscall in @('clone','setns','unshare','chroot')) {
    if (!@($profileJson.syscalls | Where-Object { $_.action -ceq 'SCMP_ACT_ALLOW' -and $syscall -in $_.names -and @($_.args | Where-Object { $_ -ne $null }).Count -eq 0 }).Count) { throw "Missing verified namespace permission: $syscall" }
}
# Use Docker CLI stdin only. Never put plaintext credentials in arguments, env, logs, or temporary files.
$cipher = (Get-Content -LiteralPath $credentialFile -Raw).Trim()
if ($cipher -notmatch '^01000000d08c9ddf[0-9a-f]+$') { throw 'Invalid DPAPI ciphertext.' }
$secure = ConvertTo-SecureString -String $cipher
$credential = [System.Management.Automation.PSCredential]::new('demo',$secure)
$plain = $credential.GetNetworkCredential().Password
try {
    $mountApp = 'type=bind,source=' + $appFile.Replace('\','/') + ',target=/opt/medcore/backend/.env,readonly'
    $mountLauncher = 'type=bind,source=' + $launcher.Replace('\','/') + ',target=/opt/medcore/infra/chromium-launcher.sh,readonly'
    $mountTest = 'type=bind,source=' + $testFile.Replace('\','/') + ',target=/opt/medcore/backend/tests/compose-offline-browser-check.cjs,readonly'
    $command = "tr -d '\r' < /opt/medcore/infra/chromium-launcher.sh > /tmp/medcore-chromium && chmod 700 /tmp/medcore-chromium && exec node tests/compose-offline-browser-check.cjs --offline-confirmed"
    $arguments = @('run','--rm','-i','--pull','never','--network',"container:$gateway",'--cap-drop','ALL','--security-opt','no-new-privileges','--security-opt',"seccomp=$profile",'--shm-size','256m','--init','--mount',$mountApp,'--mount',$mountLauncher,'--mount',$mountTest,'--env','MEDCORE_COMPOSE_BROWSER=true','--env','MEDCORE_CHROME_PATH=/tmp/medcore-chromium','--entrypoint','/bin/sh','medcore-hms-backend:offline-v1','-ec',$command)
    Invoke-OfflineDocker -Arguments $arguments -InputText $plain
} finally { $plain = $null; $credential = $null; $secure = $null; $cipher = $null }
Write-Host 'PASS temporary browser container completed; offline stack retained.'
