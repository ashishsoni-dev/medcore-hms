# Stop ONLY the generated offline Compose project; keep its named volumes and keys.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'offline-common.ps1')
Assert-OfflineEngine
Invoke-OfflineCompose @('down')
Write-Host 'Offline stack stopped. Database, Redis, attachments and generated credentials retained.'
