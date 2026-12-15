# Install prebuilt image archive without network, rebuilds or host Node.js.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'offline-bundle-common.ps1')
Assert-OfflineEngine
$manifest = Get-Content -LiteralPath (Join-Path $script:OfflineRoot 'bundle-manifest.json') -Raw | ConvertFrom-Json
if ($manifest.format -ne 1 -or $manifest.platform -cne (Get-OfflinePlatform) -or @($manifest.images).Count -ne $script:OfflineImages.Count -or !$manifest.files) { throw 'Invalid bundle format or incompatible Docker architecture.' }
$tags = @($manifest.images | ForEach-Object { $_.tag })
if (($tags -join '|') -cne ($script:OfflineImages -join '|')) { throw 'Unexpected bundle image list.' }
$seen = @{}
foreach ($file in $manifest.files) {
    if ($seen.ContainsKey([string]$file.path)) { throw 'Duplicate manifest path.' }
    $seen[[string]$file.path] = $true
    Assert-BundleFileRecord $script:OfflineRoot $file
}
foreach ($required in @('images/medcore-offline-images.tar','pnpm-lock.yaml','infra/chromium-seccomp.json','infra/compose.offline.yaml','scripts/start-offline-stack.ps1','scripts/initialize-offline-demo.ps1','scripts/check-offline-browser.ps1','OFFLINE_SETUP.md')) {
    if (!$seen.ContainsKey($required)) { throw "Missing required manifest entry: $required" }
}
Write-Host 'PASS extracted source and image archive SHA-256 verification.'
$localTags = @(Invoke-OfflineDocker @('image','ls','--format','{{.Repository}}:{{.Tag}}'))
foreach ($image in $manifest.images) {
    if ($image.platform -cne $manifest.platform -or $image.configSha256 -cnotmatch '^[0-9a-f]{64}$' -or !@($image.layers).Count -or @($image.layers | Where-Object { $_ -cnotmatch '^sha256:[0-9a-f]{64}$' }).Count) { throw 'Invalid image fingerprint.' }
    if ($image.tag -in $localTags) { Assert-OfflineImageRecord $image (Get-OfflineImageRecord $image.tag) }
}
# Refuse conflicting tags rather than silently replace any pre-existing image.
Invoke-OfflineDocker @('image','load','--input',(Join-Path $script:OfflineRoot 'images\medcore-offline-images.tar'))
foreach ($image in $manifest.images) { Assert-OfflineImageRecord $image (Get-OfflineImageRecord $image.tag) }
Write-Host 'PASS all five imported image fingerprints; no registry access requested.'
Write-Host 'OFFLINE IMAGE IMPORT PASSED'
