# Patient management — Phase 2, Step 2.1A

Basis: Roadmap v1.1 section 2.1 and page 09; PRD sections 05, 06, 08, 10 and 11; approved screen 18. This is the first increment, not completion of all patient management.

## Implemented paths and projections

| Method | Path | Scope |
| --- | --- | --- |
| GET | `/patients` | Receptionist: own hospital demographics and masked phone; Hospital Admin: name, UHID, registration date; Doctor/Nurse: current care assignments, name, UHID and demographics only. |
| GET | `/patients/:id` | Receptionist: own-hospital demographic/contact/address/emergency information; Hospital Admin: directory projection; Doctor/Nurse: current care assignment and demographics only; Patient: own linked profile. |
| POST | `/patients` | Receptionist only; server-generated UUID and `P-<uuid>` UHID, optional address and emergency contact; no login creation. |

Existing role guard and account-locked transaction are used for every request. Caller-supplied hospital/role/account/identity/deletion fields are rejected. Active assignments are checked in the same SQL statement as the scoped directory or detail read. An inactive/missing doctor profile is not clinical authority. Soft-deleted patients are excluded. Clinical content is never returned by these endpoints. Patient portal UI and profile editing are deferred to the next slice; clinical history depends on the authorized encounter service (2.4).

Directory filters: literal case-insensitive name/UHID search, optional gender (not Hospital Admin), today/last 7/last 30 calendar days in Asia/Kolkata, stable descending registration time + ID ordering. Pagination: 1–100 rows per page, max page 100000, default 20; the response count and selected page use one query snapshot. The existing shared shell is unchanged; local patient search is in the directory rather than enabling the Phase 3 global search.

Both public and receptionist registration share the hospital-scoped transaction advisory lock namespace `94672778`. A possible duplicate is a case-insensitive matching name and date of birth with at least one matching normalized contact, or missing contact information on either record. Archived records participate in this check. Possible duplicates are rejected, not merged or linked automatically. This is not a fuzzy identity-matching algorithm and cannot reliably recognize someone whose entered identity/contact data differ. Intake records have no login; existing-account reconciliation/linking requires an explicitly authorized, verified process and is not implemented here. Public self-registration of new identities continues through its existing OTP path. Existing UUID-based UHIDs and schema constraints are retained.

Patient creation, address creation (if supplied) and audit are atomic in the same account-locked transaction. The public registration transaction records the patient creation event as well as the existing AUTH_REGISTERED event, with no verified staff actor. Audit events contain no medical or contact values, and remain outside the administrative history allowlist. No schema changes, new dependencies, new application routes, online providers, or paid services.

## Verification

Run `test:patients`, `clinical:check-patients`, all existing backend `test:*` and integration scripts, `test:ui` and the root gates before browser checks. The integration test uses fictional disposable fixtures and the restricted runtime role, checks real Nest HTTP/PostgreSQL/Redis interactions, and rolls back its database transaction. The savepoint-backed fixture does not simulate separate-connection concurrent writers. Cross-connection scheduling tests are still required in the later appointment/bed slices.

In the authoring environment: 148 frontend Node tests passed; 109 backend dependency-free tests passed against TypeScript-transpiled source (103 baseline + 6 new). Strict TypeScript checking of patient policy/service, account-challenges, shared wire types and auth-client passed. Full pinned-runtime build, formatting, ESLint, NestJS HTTP/DB/Redis tests and browser tests require the existing Windows environment. These remain unverified until local output confirms them.

## Step 2.1B — profile editing, own profile and soft deletion

Step 2.1A was verified locally: 117 backend tests, 148 frontend tests, 13 integration suites, formatting, typecheck, lint, builds and all database foundation checks passed. Browser verification is deferred to the end of Phase 2 by the user's revised workflow.

| Method | Path | Scope |
| --- | --- | --- |
| PATCH | `/patients/:id` | Receptionist: own hospital demographics and profile contact fields. Patient: own linked patient contact fields only (email, phone, address, emergency contact). |
| DELETE | `/patients/:id` | Receptionist: own hospital, active unlinked record without unfinished dependencies. Returns `{ accepted: true }`; sets `deletedAt`, never physically deletes. |

`PatientUpdate` is a strict partial request. Omission leaves a field unchanged; `null` clears an optional profile field. Identity, hospital, UHID, login data and deletion fields cannot be supplied. Patient self-service cannot change name, date of birth or sex. Verified account email/phone, credentials, membership and session identity remain independent of clinical profile contacts. Changed identity/contact is checked against the same duplicate heuristic as registration, excluding only the current patient. No-op edits do not create audit rows. Address replacement creates a new tenant-bound row instead of mutating a potentially shared historical address; previous address rows are retained, never hard-deleted in this step. Mutation audits contain the actor and patient IDs, not submitted contact values. Existing administrative audit allowlist is unchanged.

The authenticated actor lock and verified hospital share lock precede the existing patient identity advisory namespace lock; the target patient is then locked `FOR UPDATE` with hospital and active-record predicates. Archiving is refused for linked accounts, current/future care assignments, pending/confirmed/in-progress appointments, occupied beds, or draft/issued/part-paid invoices. Repeated archive or edit of archived records fails closed (404). The linked-account block avoids silently disabling the patient portal or destroying access to own history; there is no account unlink or merge workflow in this slice. Historical appointments, medical records, invoices and allocations are not changed. Subsequent appointment, care, bed, billing and other dependent writers must lock the same patient row and recheck `deletedAt` before writes, within their transactions. Extend dependency checks for pending lab/pharmacy workflows when Phase 3 integrates those modules. Real concurrent booking/bed tests are still mandatory in those slices.

The `/patients` directory reuses its existing registration form and profile dialog for edits, with explicit archive confirmation. `/portal` now presents only the authenticated patient's live profile and self-service contact edit; other tabs remain deferred until their APIs exist. No preview data is shown in this live view. Uncertain writes are not automatically replayed. Scoped reads are revalidated and stale responses are discarded using the existing session lifecycle. Clinical history remains scheduled with EMR (2.4), which must enforce role, assignment and own-record scope and preserve authorized history after archival. No new app routes, dependencies, migrations or paid services.

Authoring checks for 2.1B: 114 dependency-free backend tests passed (109 baseline + 5 new); all 152 frontend tests passed (148 + 4 new); focused strict TypeScript and TS/TSX syntax checks passed. The pinned full build/lint, 8 additional dependency-requiring backend tests, extended real HTTP/DB/Redis suites, and browser acceptance are not available in this environment. Expected local totals are 122 backend, 152 frontend and 13 integration suites. Run automated checks before committing; comprehensive browser checks at Phase 2 exit.
