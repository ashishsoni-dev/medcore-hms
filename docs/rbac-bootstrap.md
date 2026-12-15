# Phase 1 — Step 9A: Initial administrator and role authorization

## Scope

- The existing signed JWT, Redis session, durable session, account and hospital checks now serve a dedicated Passport JWT strategy. The NestJS global `RolesGuard` checks explicit handler metadata. `@Roles('METHOD /contract/:id')` uses the approved `role-grants.ts` allowlist; unclassified handlers fail closed. `@AuthFlow()` is reserved for reviewed health, public, CSRF, provider, refresh, challenge and logout handlers, which retain their own existing proof rules (phone verification still checks the live session inside the transaction).
- `authorizedResource` repeats current permission and account/session checks in the account-locked database transaction before a resource operation. Do not trust a role, user ID, hospital ID, permission, or actor supplied by the client, or treat a route grant as authorization for an arbitrary record. Future write services must lock and revalidate affected resources, revoke sessions on deactivation/permission change, and audit transactional changes. The guard does not itself grant ownership, assignment or tenant-wide clinical access.
- `GET /users/:id` returns only `UserSummary`: id, name, email, role, active, hospitalId. Every role may read self. Super Admin may read staff directory identities across hospitals (explicit platform permission); Hospital Admin may read staff directory identities only inside their own hospital. Other users may read only themselves. Patient identities are excluded from the administrative staff directory, and clinical data, password hashes, phone, permissions and session details are never returned here. A missing or out-of-scope resource returns the same 404; malformed UUID returns 400. Self profile and dashboard routes also use the transactional gate.
- Other administration and clinical endpoints are not implemented by this patch. Hospital onboarding/verification, hospital administrator and staff provisioning, department/doctor CRUD, audit-log views, session revocation on administrative changes and remaining resource-level checks follow in their planned slices. No frontend layout, database schema, dependencies, or cost changes.

Guard pattern reference: [NestJS Guards](https://docs.nestjs.com/guards). The approved PRD, API matrix and current schema remain authoritative.

## Local-only first administrator

The database seed deliberately creates no login accounts. Run the explicit bootstrap command only after tests pass, with both Docker containers healthy and both application servers stopped. It uses the restricted `medcore_app` connection to the configured local `medcore` database. A transaction-level advisory lock serializes competing bootstrap attempts; any existing Super Admin (including a disabled one) prevents a new account or password overwrite. An email collision also fails without mutation. The chosen password is validated (minimum 16 characters; letter, digit and special character; maximum 72 UTF-8 bytes; no line breaks or NUL), hashed with bcrypt cost 12, and received only through stdin. The command never prints or stores the password in a file, argument, environment variable or ordinary log.

The account email is `platform.admin@example.invalid`, the fictional platform account has no hospital membership, and the local operator explicitly establishes its email-verified status. This is local development trust, not online mailbox verification. Never reuse this demonstration identity for real production users. A bootstrap audit row is committed with the account. Existing hospital statuses are unchanged. The command is not an HTTP endpoint, does not run at startup, and refuses non-development mode. A future production bootstrap needs an operator-approved production identity and a separate secured provisioning process.

```powershell
$env:NODE_ENV = "development"
$secret = Read-Host "Choose a unique demo admin password (16+ characters)" -AsSecureString
$oldEncoding = $OutputEncoding
try {
    $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
    @{ password = ([System.Net.NetworkCredential]::new("", $secret)).Password } | ConvertTo-Json -Compress | node backend/scripts/bootstrap-admin.cjs
    if ($LASTEXITCODE -ne 0) { throw "Administrator bootstrap failed" }
} finally {
    $secret.Dispose()
    Remove-Variable secret -ErrorAction SilentlyContinue
    $OutputEncoding = $oldEncoding
}
```

Keep the password private; do not paste it into chat or source control. If an administrator already exists, the command reports that fact and does not reset the password. Do not delete existing users to repeat bootstrap.

## Verification

1. Run `format:check`, `typecheck`, `lint`, `build` from the workspace root, then `test:auth-foundation`, `test:auth-sessions`, `test:auth-challenges`, `test:auth-http`, `test:auth-google`, `test:rbac`, `auth:check-infra`, `auth:check-sessions`, `auth:check-challenges`, `auth:check-http`, `auth:check-google`, `auth:check-rbac` in `@medcore/backend`; run `test:ui` in `@medcore/frontend`.
2. `auth:check-rbac` creates only temporary fictional fixtures in a rollback-only transaction, tests the bootstrap path if no existing admin/email conflict, confirms the advisory lock from a second database connection, forces deferred integrity checks, and tests all nine authenticated roles against real Nest/Passport/Redis/PostgreSQL. Temporary policy probes are registered only in this test process; they do not exist in the normal API. It tests explicit platform permission, senior lab permission, missing handler metadata, profile projection, tenant scoping, revoked/inactive/suspended accounts, and cleans fixture Redis keys. If an admin already exists, the test verifies the no-overwrite path instead of first creation. It does not simulate a committed production deployment.
3. After successful checks, run the explicit local bootstrap command above. Start `pnpm.cmd run dev:backend` with `NODE_ENV=development` in one terminal and `pnpm.cmd run dev:frontend` in another. Open `http://127.0.0.1:3000/login` in a fresh browser window. Log in as the fictional platform administrator using the chosen password; the authenticated dashboard must show the Super Admin identity and authorized navigation, not fictional clinical values. While signed in, visiting `/dashboard?preview=DOCTOR` must not switch roles. Sign out; `/dashboard` should return to login. Google remains disabled without online configuration. Hospital management is still deferred.

Sandbox: 50 dependency-independent backend tests (including 10 new tests) and 93 frontend tests passed. Strict backend structural type checks used local dependency declarations; actual framework/package typecheck, lint, builds, Redis/PostgreSQL HTTP integration and live browser login require Windows verification. No live DB connection or persisted account was created in the sandbox.

## Step 9A bootstrap command hotfix

The standalone command now distinguishes explicit development mode, invalid piped UTF-8 JSON, compiled helper loading, password policy, local database configuration, connection, transaction and disconnect failures. Only fixed stage names and recognized error codes are emitted. It retains the first-account lock and no-overwrite rule, and uses a bounded 30-second transaction with a 10-second acquisition window. The `test:rbac` script includes six additional CLI tests; these use the actual compiled password policy and fake database connections to check stdin handling and sanitized diagnostics. Actual PostgreSQL provisioning must still be verified locally. A close-stage failure can occur after commit; do not reset or delete the account.
