# One-time initialization of the separate, empty offline installation.
# Passwords pass only through process memory/stdin and Windows CurrentUser DPAPI.
param([switch]$VerifyOnly)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'offline-common.ps1')
Assert-OfflineEngine
Assert-OfflineState
$credentialDir = Join-Path $script:OfflineState 'demo-credentials'
$credentialFile = Join-Path $credentialDir 'demo-credentials.dpapi'
if (!(Test-Path -LiteralPath $credentialDir)) {
    if ($VerifyOnly) { throw 'No offline demo credential directory. Initialize the demo first.' }
    New-Item -ItemType Directory -Path $credentialDir | Out-Null
}
$directoryItem = Get-Item -LiteralPath $credentialDir
if (!$directoryItem.PSIsContainer -or ($directoryItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { throw 'Invalid offline credential directory.' }
function Read-OfflineDemoEnvelope {
    $item = Get-Item -LiteralPath $credentialFile
    if ($item.PSIsContainer -or ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 1048576) { throw 'Invalid protected demo credential file.' }
    $cipher = (Get-Content -LiteralPath $credentialFile -Raw).Trim()
    if ($cipher -notmatch '^01000000d08c9ddf[0-9a-f]+$') { throw 'Invalid DPAPI ciphertext.' }
    $secure = ConvertTo-SecureString -String $cipher
    $credential = [System.Management.Automation.PSCredential]::new('demo',$secure)
    $plain = $credential.GetNetworkCredential().Password
    # Preserve the exact ISO timestamp and JSON through Windows PowerShell.
    return [PSCustomObject]@{ json = ('{"payload":' + $plain + ',"protected":"' + $cipher + '"}'); protected = $cipher }
}
$running = @(Invoke-OfflineCompose @('ps','--status','running','--services'))
foreach ($service in @('gateway','postgres','redis')) {
    if ($service -notin $running) { throw "Required offline service not running: $service" }
}
if ($VerifyOnly) {
    $saved = Read-OfflineDemoEnvelope
    $envelopeJson = $saved.json
    Invoke-OfflineCompose -Arguments @('run','--rm','--no-deps','-T','demo','--verify-offline-container') -InputText $envelopeJson
    $envelopeJson = $null; $saved = $null
} else {
    if (Test-Path -LiteralPath $credentialFile) { throw 'Offline demo credentials already exist. Use -VerifyOnly. No accounts or credentials reset.' }
    foreach ($service in @('api','frontend','scheduler','delivery')) {
        if ($service -notin $running) { throw "Run the offline foundation first: $service not running." }
    }
    # Keep database/Redis/gateway running. No normal-development containers touched.
    Invoke-OfflineCompose @('stop','frontend','api','scheduler','delivery')
    try {
        $planJson = (Invoke-OfflineCompose @('run','--rm','--no-deps','-T','demo','--offline-plan')) -join "`n"
        $plan = $planJson | ConvertFrom-Json
        if ($plan.format -ne 1 -or @($plan.accounts).Count -ne 25 -or @($plan.accounts.role | Sort-Object -Unique).Count -ne 9) { throw 'Unexpected offline fixture plan.' }
        $accounts = @()
        foreach ($account in $plan.accounts) {
            $accounts += [PSCustomObject]@{ email = $account.email; role = $account.role; hospitalId = $account.hospitalId; password = ('MedCoreDemo9!' + (New-OfflineSecret).Substring(0,36)) }
        }
        $createdAt = $plan.createdAt
        if ($createdAt -is [DateTime]) { $createdAt = $createdAt.ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ss.fffZ", [Globalization.CultureInfo]::InvariantCulture) }
        if ($createdAt -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$') { throw 'Invalid fixture timestamp.' }
        $payload = [PSCustomObject]@{ format = 1; createdAt = $createdAt; accounts = $accounts }
        $plain = $payload | ConvertTo-Json -Depth 8 -Compress
        $secure = ConvertTo-SecureString -String $plain -AsPlainText -Force
        $cipher = ConvertFrom-SecureString -SecureString $secure
        $roundtrip = [System.Management.Automation.PSCredential]::new('demo',(ConvertTo-SecureString -String $cipher))
        if ($roundtrip.GetNetworkCredential().Password -cne $plain -or $cipher -notmatch '^01000000d08c9ddf[0-9a-f]+$') { throw 'DPAPI verification failed.' }
        $envelopeJson = [PSCustomObject]@{ payload = $payload; protected = $cipher } | ConvertTo-Json -Depth 8 -Compress
        Invoke-OfflineCompose -Arguments @('run','--rm','--no-deps','-T','demo','--apply-offline-container') -InputText $envelopeJson
        $saved = Read-OfflineDemoEnvelope
        if ($saved.protected -cne $cipher) { throw 'Protected credential file mismatch. Preserve installation state.' }
        $savedJson = $saved.json
        Invoke-OfflineCompose -Arguments @('run','--rm','--no-deps','-T','demo','--verify-offline-container') -InputText $savedJson
        Write-Host 'PASS Windows DPAPI credential round trip and persisted database/signature verification.'
        Invoke-OfflineCompose @('up','-d','--no-build','--pull','never','--wait','--wait-timeout','180','api','frontend','scheduler','delivery')
    } catch {
        # Fail closed, preserve all existing volumes/credential files. Do not retry blindly.
        throw 'Offline demo initialization stopped. Preserve the original state, do not delete volumes or regenerate keys. Runtime services may be stopped; inspect the preceding diagnostic.'
    } finally {
        $accounts = $null; $payload = $null; $plain = $null; $secure = $null; $cipher = $null; $roundtrip = $null; $envelopeJson = $null; $saved = $null; $savedJson = $null
    }
}
# Public directory via Nginx confirms the running API sees the separate seeded database.
$directory = Invoke-RestMethod -Uri 'http://127.0.0.1:3001/hospitals/public' -Headers @{ Origin = 'http://127.0.0.1:3000' } -TimeoutSec 15
if ($directory.success -ne $true -or @($directory.data).Count -ne 2) { throw 'Seeded public directory verification failed.' }
# Database-side verification checks exact hospital identities; public directory must expose both.
if ((@($directory.data | ForEach-Object { $_.name } | Sort-Object) -join '|') -cne 'MedCore Fictional Demo Hospital A|MedCore Fictional Demo Hospital B') { throw 'Unexpected public hospital directory.' }
Write-Host 'PASS both populated hospitals visible through the real Nginx/API stack.'
Write-Host 'Credentials: generated offline installation state under %LOCALAPPDATA%\MedCoreHMS\offline\<installation-id>\demo-credentials\demo-credentials.dpapi'
Write-Host 'STEP 4.6d OFFLINE COMPOSE DEMO INITIALIZATION PASSED'
