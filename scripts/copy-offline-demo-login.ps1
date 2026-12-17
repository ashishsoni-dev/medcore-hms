# Explicitly copy one fictional demo password to the current Windows clipboard.
# No credential values printed, no reset, no external account lookup.
param([Parameter(Mandatory=$true)][ValidateSet('SUPER_ADMIN','HOSPITAL_ADMIN','DOCTOR','NURSE','RECEPTIONIST','LAB_TECHNICIAN','PHARMACIST','ACCOUNTANT','PATIENT')][string]$Role,[ValidateSet('a','b')][string]$Hospital='a')
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'offline-common.ps1')
Assert-OfflineState
$credentialFile = Join-Path $script:OfflineState 'demo-credentials\demo-credentials.dpapi'
$item = Get-Item -LiteralPath $credentialFile -ErrorAction Stop
if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Length -gt 1048576) { throw 'Invalid offline credential file.' }
$keys = @{ SUPER_ADMIN='platform'; HOSPITAL_ADMIN='admin'; DOCTOR='doctor1'; NURSE='nurse'; RECEPTIONIST='reception'; LAB_TECHNICIAN='lab'; PHARMACIST='pharmacy'; ACCOUNTANT='accounts'; PATIENT='patient' }
$email = if ($Role -eq 'SUPER_ADMIN') { 'demo.platform@example.invalid' } else { "demo.$Hospital.$($keys[$Role])@example.invalid" }
try {
    $cipher = (Get-Content -LiteralPath $credentialFile -Raw).Trim()
    if ($cipher -notmatch '^01000000d08c9ddf[0-9a-f]+$') { throw 'Invalid DPAPI ciphertext.' }
    $secure = ConvertTo-SecureString -String $cipher
    $credential = [System.Management.Automation.PSCredential]::new('demo',$secure)
    $payload = $credential.GetNetworkCredential().Password | ConvertFrom-Json
    $selected = @($payload.accounts | Where-Object { $_.email -ceq $email -and $_.role -ceq $Role })
    if ($payload.format -ne 1 -or @($payload.accounts).Count -ne 25 -or $selected.Count -ne 1 -or ($selected[0].password -cne 'Pass@1234' -and $selected[0].password -cnotmatch '^MedCoreDemo9![0-9a-f]{36}$')) { throw 'Invalid selected demo account.' }
    Set-Clipboard -Value $selected[0].password
    Write-Host "Email: $email"
    Write-Host 'Password copied to clipboard. Paste into the local login form; clear the clipboard afterwards. Avoid synced clipboard/history when using passwords.'
} finally { $selected=$null; $payload=$null; $credential=$null; $secure=$null; $cipher=$null }
