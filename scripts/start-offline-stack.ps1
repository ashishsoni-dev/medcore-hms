# Start the separate image-only offline installation. Do not stop or delete the original DB.
param([switch]$VerifyOnly)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'offline-common.ps1')
Assert-OfflineEngine
foreach ($file in @('infra/compose.offline.yaml','infra/offline-nginx.conf','infra/chromium-launcher.sh','infra/chromium-seccomp.json')) {
    if (!(Test-Path -LiteralPath (Join-Path $script:OfflineRoot $file) -PathType Leaf)) { throw "Missing required offline file: $file" }
}
# Preserve the exact locally verified custom profile. No download, modification, or blanket allow.
$profile = Get-Content -LiteralPath (Join-Path $script:OfflineRoot 'infra\chromium-seccomp.json') -Raw | ConvertFrom-Json
if ($profile.defaultAction -cne 'SCMP_ACT_ERRNO') { throw 'Unexpected seccomp default policy.' }
foreach ($name in @('clone','setns','unshare','chroot')) {
    if (!@($profile.syscalls | Where-Object { $_.action -ceq 'SCMP_ACT_ALLOW' -and $name -in $_.names -and @($_.args | Where-Object { $_ -ne $null }).Count -eq 0 }).Count) { throw "Missing verified namespace permission: $name" }
}
if ($VerifyOnly) {
    # Resume the gates without starting, recreating, migrating or changing credentials.
    Assert-OfflineState
    Invoke-OfflineCompose @('config','--quiet')
    $running = @(Invoke-OfflineCompose @('ps','--status','running','--services'))
    foreach ($service in @('gateway','postgres','redis','api','frontend','scheduler','delivery')) {
        if ($service -notin $running) { throw "Offline service is not running: $service. Start the offline stack normally before verification." }
    }
    Write-Host 'PASS existing offline installation found; resuming verification without restart.'
} else {
    $busy = @(Get-NetTCPConnection -LocalPort 3000,3001 -State Listen -ErrorAction SilentlyContinue)
    if ($busy.Count) { throw 'Ports 3000 or 3001 are occupied. Stop old frontend/backend, or stop this offline stack first. Keep Docker running.' }
    foreach ($image in @('medcore-hms-backend:offline-v1','medcore-hms-frontend:offline-v1','postgres:16-alpine','redis:7-alpine','nginx:stable-alpine')) {
        Invoke-OfflineDocker @('image','inspect',$image,'--format','{{.Id}}') | Out-Null
    }
    Initialize-OfflineState
    Invoke-OfflineCompose @('config','--quiet')
    Invoke-OfflineCompose @('up','-d','--no-build','--pull','never','--wait','--wait-timeout','180','gateway','postgres','redis')
    Invoke-OfflineCompose @('run','--rm','--no-deps','setup')
    Invoke-OfflineCompose @('up','-d','--no-build','--pull','never','--wait','--wait-timeout','180','api','frontend','scheduler','delivery')
}
# Both host requests go through Nginx, not a host Node process.
$homepageResponse = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:3000/' -TimeoutSec 15
if ($homepageResponse.StatusCode -ne 200 -or $homepageResponse.Content -notmatch 'MedCore HMS') { throw 'Frontend proxy smoke failed.' }
$health = Invoke-RestMethod -Uri 'http://127.0.0.1:3001/health' -TimeoutSec 15
if ($health.status -cne 'ok' -or $health.service -cne 'medcore-api') { throw 'API proxy smoke failed.' }
$directory = Invoke-RestMethod -Uri 'http://127.0.0.1:3001/hospitals/public' -Headers @{ Origin = 'http://127.0.0.1:3000' } -TimeoutSec 15
if ($directory.success -ne $true -or $null -eq $directory.data) { throw 'Public directory read failed.' }
Write-Host 'PASS Nginx frontend, API health and real PostgreSQL directory read.'
# Test the persistent launch path in the actual running backend service.
Invoke-OfflineCompose @('exec','-T','api','node','tests/pdf-engine-check.cjs')
# Use a standalone browser process inside the same service to inspect sandbox status.
# Suppress only the expected headless D-Bus stderr noise; the status page must contain all gates.
$sandbox = (Invoke-OfflineCompose @('exec','-T','api','/bin/sh','-ec','/tmp/medcore-chromium --headless --allow-chrome-scheme-url --dump-dom chrome://sandbox 2>/dev/null')) -join "`n"
foreach ($text in @('You are adequately sandboxed.','>Namespace</td>','>PID namespaces</td><td class="good">Yes</td>','>Network namespaces</td><td class="good">Yes</td>','>Seccomp-BPF sandbox</td><td class="good">Yes</td>')) {
    if (!$sandbox.Contains($text)) { throw 'Chromium sandbox status check failed.' }
}
Write-Host 'PASS PDF generation and Chromium namespace/Seccomp-BPF sandbox inside Compose.'
# Check actual startup messages; no secret-bearing logs displayed.
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
    $scheduled = (Invoke-OfflineCompose @('logs','--no-color','--tail','100','scheduler')) -join "`n"
    $delivery = (Invoke-OfflineCompose @('logs','--no-color','--tail','100','delivery')) -join "`n"
    if ($scheduled.Contains('MedCore scheduled notification workers ready') -and $delivery.Contains('MedCore email and SMS workers ready (email: simulation, SMS: simulation)')) { $ready = $true; break }
    Start-Sleep -Seconds 2
}
if (!$ready) { throw 'Worker readiness not confirmed.' }
$running = @(Invoke-OfflineCompose @('ps','--status','running','--services'))
foreach ($service in @('gateway','postgres','redis','api','frontend','scheduler','delivery')) {
    if ($service -notin $running) { throw "Offline service is not running: $service" }
}
Write-Host 'PASS all seven offline services running; scheduled and simulated delivery workers ready.'
Write-Host 'STEP 4.6c OFFLINE COMPOSE FOUNDATION CHECK PASSED'
