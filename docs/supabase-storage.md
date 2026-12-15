# Private Supabase Storage

Offline remains the default (`MEDCORE_ATTACHMENT_PROVIDER=local`, or unset). It continues to use `MEDCORE_ATTACHMENT_DIR` and the existing encrypted files, with no storage network calls. The explicit cloud mode is `MEDCORE_ATTACHMENT_PROVIDER=s3` and requires the following server-only environment variables:

- `MEDCORE_S3_ENDPOINT`: dashboard S3 HTTPS endpoint ending in `.storage.supabase.co/storage/v1/s3`.
- `MEDCORE_S3_REGION`: project S3 region.
- `MEDCORE_S3_BUCKET`: `medcore-private`.
- `MEDCORE_S3_ACCESS_KEY_ID`, `MEDCORE_S3_SECRET_ACCESS_KEY`: project's S3 credentials. These bypass storage RLS and must be restricted to the backend. Do not commit or expose them.
- Existing independent `MEDCORE_CLINICAL_KEY`: stable across seeding and restarts, never included in the source ZIP or passed to the browser. Back it up securely.

The dedicated fictional demo bucket must remain private, with no public policies, `application/octet-stream` uploads, a limit of at least 20 MiB + 29 bytes (the configured 21 MB bucket limit), and versioning disabled. Verify conditional `If-None-Match: *` support before using cloud mode. There are no signed public URLs. The API's existing RBAC, patient authorization and hospital isolation run before reading or writing attachments. AES-256-GCM binds each envelope to its hospital and attachment UUIDs; hash, file format and exact length are verified on download. The logical database storage key and encrypted envelope format remain compatible with local storage; the physical cloud object path is `local-v1/<hospital UUID>/<attachment UUID>.bin`. There is no silent fallback from S3 to disk, and no schema migration or automatic transfer of existing files.

The S3 provider is used for EMR uploads, doctor signatures, laboratory reports and insurance documents. Generated PDFs continue to use the existing authorized generation/download path. Cloud object writes take place before the associated database transaction commits; interrupted/uncertain transactions can leave encrypted orphan objects. Do not delete them automatically without checking database references. Storage failures fail closed. Full application integration, large-file timing, backup/restore and persistence still need verification in the deployed environment.

Dependency: install the exact tested `@aws-sdk/client-s3@3.1190.0` using pnpm and retain the resulting actual lockfile. Tests: build/typecheck/lint, backend Jest suite, audit, then run `pnpm --filter @medcore/backend exec node scripts/check-s3-live.cjs --approved-self-test` with temporary environment settings. The self-test generates a random key and synthetic PDF, verifies encrypted storage, rejects replacement and wrong keys, and removes its temporary object. It does not seed the database or modify existing objects.
