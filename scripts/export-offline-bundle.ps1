# Export only approved source trees, verified coverage artifacts and five local images.
# No database export, DPAPI state, secret files, host dependencies, or image pulls.
param([string]$Destination = (Join-Path $HOME 'Downloads'))
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'offline-bundle-common.ps1')
Assert-OfflineEngine
Assert-OfflineState
$destinationPath = (Resolve-Path -LiteralPath $Destination).Path
if (!$destinationPath -or !(Test-Path -LiteralPath $destinationPath -PathType Container)) { throw 'Choose an existing output directory.' }
$drive = [IO.DriveInfo]::new([IO.Path]::GetPathRoot($destinationPath))
if ($drive.AvailableFreeSpace -lt 16GB) { throw 'At least 16 GB of free space in the output drive is required for staging and ZIP creation.' }
$platform = Get-OfflinePlatform
$records = @()
foreach ($tag in $script:OfflineImages) {
    $record = Get-OfflineImageRecord $tag
    if ($record.platform -cne $platform) { throw "Image platform mismatch: $tag" }
    $records += $record
}
$lock = Get-BundleFileRecord $script:OfflineRoot 'pnpm-lock.yaml'
foreach ($tag in $script:OfflineImages[0..1]) {
    $result = (Invoke-OfflineDocker @('run','--rm','--pull','never','--network','none','--cap-drop','ALL','--security-opt','no-new-privileges','--entrypoint','sha256sum',$tag,'/opt/medcore/pnpm-lock.yaml')).Trim()
    if (($result -split '\s+')[0] -cne $lock.sha256) { throw "Source lockfile differs from built image: $tag. Do not export stale images." }
}
# Coverage is historical, measured on compiled first-party backend code, not all source.
$coverage = Join-Path $script:OfflineRoot 'backend\coverage\jest'
$summary = Get-Content -LiteralPath (Join-Path $coverage 'coverage-summary.json') -Raw | ConvertFrom-Json
$results = Get-Content -LiteralPath (Join-Path $coverage 'test-results.json') -Raw | ConvertFrom-Json
if ($results.success -ne $true -or $results.numTotalTests -ne 510 -or $results.numPassedTests -ne 510 -or $results.numTotalTestSuites -ne 69 -or $results.numPassedTestSuites -ne 69 -or $results.numPendingTests -ne 0 -or $results.numTodoTests -ne 0 -or $results.numFailedTests -ne 0) { throw 'Verified 510-test Jest report required. Do not fabricate coverage.' }
foreach ($metric in @('lines','statements','branches','functions')) {
    $value = $summary.total.$metric
    if (!$value -or $value.total -le 0 -or $value.covered -gt $value.total -or $value.pct -lt 80 -or ($value.covered / $value.total) -lt 0.8) { throw "Coverage gate failed: $metric" }
}
if (!(Test-Path -LiteralPath (Join-Path $coverage 'index.html') -PathType Leaf)) { throw 'Missing Jest HTML report.' }
$profile = Get-Content -LiteralPath (Join-Path $script:OfflineRoot 'infra\chromium-seccomp.json') -Raw | ConvertFrom-Json
if ($profile.defaultAction -cne 'SCMP_ACT_ERRNO') { throw 'Verified Chromium profile required.' }
foreach ($name in @('clone','setns','unshare','chroot')) {
    if (!@($profile.syscalls | Where-Object { $_.action -ceq 'SCMP_ACT_ALLOW' -and $name -in $_.names -and @($_.args | Where-Object { $_ -ne $null }).Count -eq 0 }).Count) { throw "Missing Chromium sandbox permission: $name" }
}
$stage = Join-Path $destinationPath ('.medcore-export-' + [Guid]::NewGuid().ToString('N'))
$zipPath = Join-Path $destinationPath ('MedCore_HMS_Offline_' + (Get-Date -Format 'yyyyMMdd_HHmmss') + '_' + [Guid]::NewGuid().ToString('N').Substring(0,8) + '.zip')
New-Item -ItemType Directory -Path $stage -ErrorAction Stop | Out-Null
$zipCreated = $false
$complete = $false
$allowedSource = @{}
$copiedSource = @{}
# Explicitly copy only the named file or a file in a known source subtree.
function Copy-BundleFile {
    param([string]$Relative,[switch]$Coverage)
    if (!$Coverage) {
        if (!$allowedSource.ContainsKey($Relative)) { throw "Unexpected source file: $Relative. Review the inventory before export." }
        if ($copiedSource.ContainsKey($Relative)) { throw "Duplicate source path: $Relative" }
        $copiedSource[$Relative] = $true
    }
    $source = Join-Path $script:OfflineRoot $Relative
    $entry = Get-Item -LiteralPath $source -Force -ErrorAction Stop
    if ($entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Refusing redirected source file: $Relative" }
    $target = Join-Path $stage $Relative
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    Copy-Item -LiteralPath $source -Destination $target -ErrorAction Stop
}
$sourceExtensions = @('.ts','.tsx','.cts','.mts','.js','.cjs','.mjs','.jsx','.json','.css','.scss','.sql','.prisma','.toml','.yaml','.yml','.md','.svg','.drawio','.dot','.webp','.png','.jpg','.jpeg','.ico','.woff','.woff2','.ttf','.txt')
function Copy-BundleTree {
    param([string]$Relative,[switch]$Coverage)
    $directory = Get-Item -LiteralPath (Join-Path $script:OfflineRoot $Relative) -Force -ErrorAction Stop
    if (!$directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw "Refusing redirected source directory: $Relative" }
    foreach ($entry in Get-ChildItem -LiteralPath $directory.FullName -Force) {
        $name = $entry.Name
        $child = "$Relative/$name"
        # Never walk generated output, private runtime data, or dot directories.
        if ($name.StartsWith('.') -or $name -match '\.(log|dpapi|pem|key|pfx|p12|tsbuildinfo|zip|tar|bak|tmp|env)$') { continue }
        if (!$Coverage -and $name -in @('node_modules','dist','generated','coverage','.next','out','test-results','playwright-report','attachments','uploads','secrets','credentials','logs','cache','__pycache__','initial.preview.sql','next-env.d.ts','PATCH_README.md')) { continue }
        if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Refusing redirected source entry: $child" }
        if ($entry.PSIsContainer) { Copy-BundleTree -Relative $child -Coverage:$Coverage; continue }
        if ($Coverage) {
            # HTML and its static assets only; no raw test-result logs or host paths in JSON coverage maps.
            if ($name -eq 'coverage-summary.json') { continue }
            if ($entry.Extension -notin @('.html','.css','.js','.png','.svg','.ico')) { continue }
        } elseif ($entry.Extension -notin $sourceExtensions) { throw "Unexpected source file type: $child. Review before exporting." }
        Copy-BundleFile -Relative $child -Coverage:$Coverage
    }
}
try {
    foreach ($relative in Get-Content -LiteralPath (Join-Path $script:OfflineRoot 'scripts\offline-source-files.txt')) {
        if (!$relative -or $relative.Contains('\') -or $relative.Contains(':') -or $relative.StartsWith('/') -or @($relative.Split('/') | Where-Object { $_ -in @('','.','..') }).Count -or $allowedSource.ContainsKey($relative)) { throw 'Invalid source inventory.' }
        $allowedSource[$relative] = $true
    }
    foreach ($relative in @('.gitignore','.dockerignore','.prettierignore','.prettierrc.json','package.json','pnpm-lock.yaml','pnpm-workspace.yaml','tsconfig.base.json','README.md','OFFLINE_SETUP.md','backend/package.json','backend/tsconfig.json','backend/nest-cli.json','backend/prisma.config.ts','backend/eslint.config.mjs','backend/jest.config.cjs','backend/jest.integration.config.cjs','frontend/package.json','frontend/tsconfig.json','frontend/next.config.mjs','frontend/eslint.config.mjs','frontend/postcss.config.mjs','frontend/vitest.config.mjs','frontend/playwright.config.mjs','frontend/playwright.authenticated.config.mjs','packages/types/package.json','packages/types/tsconfig.json','infra/hosted-build.cjs','infra/hosted-config.cjs','infra/hosted-gateway.cjs','infra/hosted-gateway.test.cjs','infra/hosted-start.cjs','infra/hosted-start.test.cjs','infra/compose.yaml','infra/compose.offline.yaml','infra/offline.Dockerfile','infra/offline-nginx.conf','infra/chromium-launcher.sh','infra/chromium-seccomp.json','infra/offline-image-smoke.cjs','infra/offline.env.example','scripts/build-offline-images.ps1','scripts/offline-common.ps1','scripts/start-offline-stack.ps1','scripts/stop-offline-stack.ps1','scripts/initialize-offline-demo.ps1','scripts/check-offline-browser.ps1','scripts/offline-bundle-common.ps1','scripts/export-offline-bundle.ps1','scripts/import-offline-images.ps1','scripts/copy-offline-demo-login.ps1','scripts/offline-source-files.txt')) { Copy-BundleFile $relative }
    foreach ($relative in @('backend/src','backend/prisma','backend/scripts','backend/tests','frontend/app','frontend/components','frontend/constants','frontend/lib','frontend/public','frontend/tests','packages/types/src','docs')) { Copy-BundleTree $relative }
    foreach ($relative in $allowedSource.Keys) {
        if (!$copiedSource.ContainsKey($relative)) { throw "Required source file missing from export: $relative" }
    }
    Copy-BundleTree -Relative 'backend/coverage/jest' -Coverage
    # Generate a portable aggregate-only coverage summary; avoid host absolute paths.
    $portable = [PSCustomObject]@{ total=$summary.total; verifiedUnitTests=510; verifiedUnitSuites=69; scope='compiled first-party backend; generated Prisma excluded' }
    [IO.File]::WriteAllText((Join-Path $stage 'backend\coverage\jest\coverage-summary.json'),($portable | ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
    Write-Host 'PASS source allowlist, actual lockfile and historical coverage gate.'
    New-Item -ItemType Directory -Path (Join-Path $stage 'images') | Out-Null
    $tar = Join-Path $stage 'images\medcore-offline-images.tar'
    Write-Host 'Exporting five local images (no pulls)...'
    Invoke-OfflineDocker -Arguments (@('image','save','--output',$tar) + $script:OfflineImages)
    if (!(Test-Path -LiteralPath $tar -PathType Leaf) -or (Get-Item -LiteralPath $tar).Length -le 0) { throw 'Docker image archive missing.' }
    foreach ($record in $records) { Assert-OfflineImageRecord $record (Get-OfflineImageRecord $record.tag) }
    $files = @(Get-ChildItem -LiteralPath $stage -Recurse -File -Force | Sort-Object FullName | ForEach-Object { Get-BundleFileRecord $stage $_.FullName.Substring($stage.Length + 1) })
    $manifest = [PSCustomObject]@{ format=1; createdUtc=[DateTime]::UtcNow.ToString('o'); platform=$platform; images=$records; files=$files }
    [IO.File]::WriteAllText((Join-Path $stage 'bundle-manifest.json'),($manifest | ConvertTo-Json -Depth 12),[Text.UTF8Encoding]::new($false))
    $allRecords = @($files) + @(Get-BundleFileRecord $stage 'bundle-manifest.json')
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    # ZipArchive supports ZIP64; Compress-Archive is unsuitable for very large entries.
    $stream = [IO.File]::Open($zipPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    $zipCreated = $true
    try {
        $archive = [IO.Compression.ZipArchive]::new($stream,[IO.Compression.ZipArchiveMode]::Create,$true)
        try {
            foreach ($record in $allRecords) {
                $level = if ($record.path -eq 'images/medcore-offline-images.tar') { [IO.Compression.CompressionLevel]::NoCompression } else { [IO.Compression.CompressionLevel]::Optimal }
                [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,(Join-Path $stage $record.path),$record.path,$level) | Out-Null
            }
        } finally { $archive.Dispose() }
    } finally { $stream.Dispose() }
    Write-Host 'Verifying every ZIP entry and SHA-256 (including the image tar)...'
    $archive = [IO.Compression.ZipFile]::OpenRead($zipPath)
    try {
        if ($archive.Entries.Count -ne $allRecords.Count) { throw 'Unexpected ZIP entry count.' }
        $seen = @{}
        foreach ($record in $allRecords) {
            if ($seen.ContainsKey($record.path)) { throw 'Duplicate archive path.' }
            $seen[$record.path] = $true
            $entry = $archive.GetEntry($record.path)
            if (!$entry -or $entry.Length -ne [long]$record.bytes) { throw "ZIP size mismatch: $($record.path)" }
            $entryStream = $entry.Open()
            $sha = [Security.Cryptography.SHA256]::Create()
            try { $digest = ([BitConverter]::ToString($sha.ComputeHash($entryStream))).Replace('-','').ToLowerInvariant() }
            finally { $entryStream.Dispose(); $sha.Dispose() }
            if ($digest -cne $record.sha256) { throw "ZIP hash mismatch: $($record.path)" }
        }
    } finally { $archive.Dispose() }
    $zipHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
    $complete = $true
    Write-Host "OFFLINE ZIP: $zipPath"
    Write-Host "SIZE BYTES: $((Get-Item -LiteralPath $zipPath).Length)"
    Write-Host "SHA256: $zipHash"
    Write-Host 'STEP 4.6f OFFLINE ZIP EXPORT CHECK PASSED'
} finally {
    # Only delete the unique staging folder and our incomplete output, never Docker state.
    if (!$complete -and $zipCreated -and (Test-Path -LiteralPath $zipPath)) { Remove-Item -LiteralPath $zipPath -Force }
    if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force }
}
