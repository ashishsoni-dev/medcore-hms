# MedCore HMS — offline Windows installation

## Requirements

Windows with Windows PowerShell 5.1, a working Docker Desktop Linux engine and Compose v2, matching the Linux image architecture recorded in `bundle-manifest.json`. Docker Desktop itself is a prerequisite and is not included. Allow at least 20 GB of free disk space for extraction, image loading and persistent data. Ports 3000 and 3001 must be free. No Node.js, pnpm, separate browser installation, API keys, or internet connection is needed for this packaged runtime. Use only fictional data.

## Extract and install

Extract the **whole** ZIP into a new, empty directory, not over an existing installation. The archive can contain a multi-gigabyte entry; use the .NET ZIP64-capable extraction API rather than `Expand-Archive` for the final bundle. Use a local, non-synchronized directory; do not relocate it after initialization. Example in Windows PowerShell, with the ZIP filename replaced by the actual exported filename:

```powershell
$zip = "$HOME\Downloads\MedCore_HMS_Offline_<actual-filename>.zip"
$destination = "$HOME\MedCore_Offline"
if (Test-Path -LiteralPath $destination) { throw 'Choose a new empty destination.' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::ExtractToDirectory($zip,$destination)
Set-Location $destination
```

Disconnect internet access. Keep Docker Desktop running. Stop existing MedCore frontend/backend/worker processes or stop their offline stack using its own `stop-offline-stack.ps1`. Leave unrelated Docker containers and volumes alone. Run each command from the new extracted root; stop immediately on any failure:

```powershell
$ErrorActionPreference = 'Stop'
foreach ($script in @('import-offline-images.ps1','start-offline-stack.ps1','initialize-offline-demo.ps1')) {
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path '.\scripts' $script)
    if ($LASTEXITCODE -ne 0) { throw "$script failed. Preserve state; do not reset or rerun seeding blindly." }
}
```

The importer verifies source/image hashes and refuses conflicting pre-existing tags. The start script creates an independent Compose project, generates random per-installation environment files outside the source tree, applies nine migrations and configures the restricted runtime role. The seed adds two verified fictional hospitals, eight doctors, 30 patients, 25 accounts, 64 visits, clinical records, pharmacy stock, lab results, invoices, cash ledger, insurance claims and notifications. Do not rerun initialization on a populated installation. `infra/offline.env.example` documents the configuration; do not use it as live credentials. Only Nginx exposes localhost ports. The API uses the verified namespace/Seccomp-BPF Chromium sandbox configuration for PDFs. This local development-mode architecture is not for public deployment.

## Sign in

Open http://127.0.0.1:3000/login (use the exact 127.0.0.1 address). All 25 fictional accounts in a fresh offline installation use `Pass@1234`. This shared password is for loopback-only demonstration, never real data or public deployment. The credential envelope remains protected with Windows CurrentUser DPAPI. Run this explicit command to copy a selected demo password into your clipboard and display its fictional login email:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\copy-offline-demo-login.ps1 -Role PATIENT -Hospital a
```

Use these role codes (hospital `a` or `b`; platform administrator ignores hospital). The table shows hospital A account names; replace `.a.` with `.b.` for hospital B. The helper selects doctor 1 and the ordinary lab technician.

| Role | Email |
|---|---|
| SUPER_ADMIN | demo.platform@example.invalid |
| HOSPITAL_ADMIN | demo.a.admin@example.invalid |
| DOCTOR | demo.a.doctor1@example.invalid |
| NURSE | demo.a.nurse@example.invalid |
| RECEPTIONIST | demo.a.reception@example.invalid |
| LAB_TECHNICIAN | demo.a.lab@example.invalid |
| PHARMACIST | demo.a.pharmacy@example.invalid |
| ACCOUNTANT | demo.a.accounts@example.invalid |
| PATIENT | demo.a.patient@example.invalid |

Disable clipboard sync/history before copying passwords. Paste into the local login form and clear the clipboard afterward (`Set-Clipboard -Value ''`). Do not share protected credential files or real credentials. Log out between roles. The offline demo is not intended for real patients or public network exposure.

## Verify offline and restart

With internet disconnected and browser tabs closed, run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\check-offline-browser.ps1 -OfflineConfirmed
if ($LASTEXITCODE -ne 0) { throw 'Browser verification failed' }
```

Expected: published Nginx preflight, nine populated role dashboards, local signed prescription/receipt PDFs, labelled simulated checkout, local notifications, durable logout and `STEP 4.6e POPULATED COMPOSE BROWSER CHECK PASSED`. The browser runs in a temporary non-root container and accesses the real loopback services. It does not submit clinical or financial changes. Tests assume the unmodified seeded data; normal edits may change expected fixture counts. The physical offline confirmation is supplied by you, not an OS-wide connectivity probe.

Stop and restart using the same extracted root:

```powershell
foreach ($script in @('stop-offline-stack.ps1','start-offline-stack.ps1')) {
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path '.\scripts' $script)
    if ($LASTEXITCODE -ne 0) { throw "$script failed" }
}
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\initialize-offline-demo.ps1 -VerifyOnly
if ($LASTEXITCODE -ne 0) { throw 'Saved demo verification failed' }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\check-offline-browser.ps1 -OfflineConfirmed
if ($LASTEXITCODE -ne 0) { throw 'Restart browser verification failed' }
```

`-VerifyOnly` verifies the original 25 accounts, baseline database counts and private signatures without resetting data. Stop retains PostgreSQL, Redis and attachment volumes, and keys under `%LOCALAPPDATA%\MedCoreHMS\offline\<installation-id>`. Never delete volumes, remove the installation state, regenerate its keys, run `down -v`, or move the root to repair an error. Preserve state and report the failure. The package includes no actual database/secret files; each fresh installation independently seeds fictional accounts and generates unique infrastructure secrets. If image fingerprints conflict, do not remove unrelated images automatically.

## Boundaries and evidence

Payment and email/SMS delivery are explicitly simulated. No real funds, external delivery or live OAuth activation is claimed. Sentry is replaced with sanitized local logging. Database and attachments persist locally. Offline API and frontend are intentionally restricted to loopback. Full visual acceptance, image vulnerability scanning, evaluator approval for provider substitutions and public deployment remain separate requirements. See `docs/phase4-testing-evidence.md` and `backend/coverage/jest/index.html`. Hashes verify local bundle integrity, not a digitally signed publisher identity. Do not import untrusted archives.
