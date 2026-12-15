# Image and file integrity helpers for the offline distribution, not runtime state.
. (Join-Path $PSScriptRoot 'offline-common.ps1')
$script:OfflineImages = @('medcore-hms-backend:offline-v1','medcore-hms-frontend:offline-v1','postgres:16-alpine','redis:7-alpine','nginx:stable-alpine')
function Get-OfflinePlatform {
    $platform = (Invoke-OfflineDocker @('info','--format','{{.OSType}}/{{.Architecture}}')).Trim()
    if ($platform -in @('linux/x86_64','linux/amd64')) { return 'linux/amd64' }
    if ($platform -in @('linux/aarch64','linux/arm64')) { return 'linux/arm64' }
    throw 'Unsupported Docker engine platform.'
}
function Get-TextSha256 {
    param([string]$Text)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { return ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text)))).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
}
function Get-OfflineImageRecord {
    param([string]$Tag)
    $platform = (Invoke-OfflineDocker @('image','inspect',$Tag,'--format','{{.Os}}/{{.Architecture}}')).Trim()
    $id = (Invoke-OfflineDocker @('image','inspect',$Tag,'--format','{{.Id}}')).Trim()
    $layers = ((Invoke-OfflineDocker @('image','inspect',$Tag,'--format','{{json .RootFS.Layers}}')) -join "`n") | ConvertFrom-Json
    $layers = @($layers | ForEach-Object { [string]$_ })
    $config = (Invoke-OfflineDocker @('image','inspect',$Tag,'--format','{{json .Config}}')) -join "`n"
    if ($id -cnotmatch '^sha256:[0-9a-f]{64}$' -or !$layers.Count -or @($layers | Where-Object { $_ -cnotmatch '^sha256:[0-9a-f]{64}$' }).Count -or !$config) { throw "Invalid image metadata: $Tag" }
    return [PSCustomObject]@{ tag=$Tag; platform=$platform; id=$id; layers=$layers; configSha256=(Get-TextSha256 $config) }
}
function Assert-OfflineImageRecord {
    param($Expected,$Actual)
    # The Docker manifest/index ID may differ between image stores after save/load.
    # Require the same ordered filesystem diff IDs and exact inspected config hash.
    if ($Expected.tag -cne $Actual.tag -or $Expected.platform -cne $Actual.platform -or $Expected.configSha256 -cne $Actual.configSha256 -or (($Expected.layers -join '|') -cne ($Actual.layers -join '|'))) { throw "Image content or configuration mismatch: $($Expected.tag). No automatic retagging or deletion." }
}
function Get-BundleFileRecord {
    param([string]$Base,[string]$Relative)
    $path = Join-Path $Base $Relative
    $item = Get-Item -LiteralPath $path -ErrorAction Stop
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Invalid bundle file: $Relative" }
    return [PSCustomObject]@{ path=$Relative.Replace('\','/'); bytes=[long]$item.Length; sha256=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant() }
}
function Assert-BundleFileRecord {
    param([string]$Base,$Record)
    $relative = [string]$Record.path
    if (!$relative -or $relative.Contains('\') -or $relative.Contains(':') -or $relative.StartsWith('/') -or @($relative.Split('/') | Where-Object { $_ -in @('','.','..') }).Count -or $Record.sha256 -cnotmatch '^[0-9a-f]{64}$' -or [long]$Record.bytes -lt 0) { throw 'Invalid bundle manifest file entry.' }
    $actual = Get-BundleFileRecord $Base $relative
    if ($actual.bytes -ne [long]$Record.bytes -or $actual.sha256 -cne $Record.sha256) { throw "Bundle file hash/size mismatch: $relative" }
}
