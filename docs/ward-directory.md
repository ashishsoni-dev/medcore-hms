# Phase 2.6A — Ward directory and occupancy

## Implemented
- Nine preapproved GET/POST/PATCH facility routes under `/wards`, `/rooms`, `/beds`.
- Admin: configure hierarchical wards, rooms, beds, exact daily room charges, activation and deactivation. Existing parent IDs immutable. No deletion. Case-insensitive sibling-name checks and safe audit events in the write transaction.
- Nurse: read active facilities only in explicitly assigned wards. Doctor: read only active beds occupied by their currently assigned patients, and the corresponding parent rooms/wards. Counts are scoped to that visibility. No patient identity in facility projections.
- Ward assignment: same-tenant composite FK to membership and ward, role guard on insertion, one current row per nurse/ward. Add/remove via distinct admin PATCH action, max 50 per ward. Changes audited. Disabled nurse cannot log in; removing an assignment immediately removes new ward reads. Staff role changes must remove assignments first.
- Reads are one SQL statement with bounded pagination and explicit tenant scope; counts include all active beds visible in selected parent, not just current page. Occupancy derives from current open BedAllocation rows. No simulated data in live workspace.
- Existing `/wards` route uses approved shared Teal Mint components and ward/room selection, counts, bed cards, admin editing and nurse selection. No additional application pages.

## Locking and future admission contract
Facility and assignment mutations acquire the existing hospital advisory namespace `94672777` after account authentication. All admission/discharge operations must acquire the same lock before validating live assignment and hierarchy; take patient namespace/row locks in the established order. The existing native exclusion constraints prevent overlapping patient and bed intervals. New allocations must snapshot the current room rate. No admission, discharge, medication-note or bed-allocation read endpoints are enabled yet. Ward assignment by itself grants no patient EMR access; those grants remain separate.

## Validation
Run `db:preflight`, `db:validate`, `db:generate`, root format/typecheck/lint/build, `db:migrate`, `db:runtime-role`, `test:facilities`, all remaining backend tests, frontend `test:ui`, all existing `auth/admin/clinical:check-*` suites, `db:status` and `db:check`. The disposable appointment HTTP database includes the new migration and tests real scope, occupancy, audit rollback and deactivation. The foundation verifier checks same-tenant ward assignment, nurse role, immutable assignment identity and both native overlap constraints. Expected 60 tables, six migrations. Live checks and manual browser acceptance remain pending local execution.

## Phase 2.6B — Admission and discharge

- Use the existing ward/room/bed selectors; select an available bed, enter an exact patient number from a started consultation, verify identity, and confirm admission. Only nurses in the assigned ward can allocate/discharge. Admins see masked stay history; doctors see currently assigned patients. The bed list refreshes after mutations.
- Facility namespace (94672777) then patient namespace (94672778) serialize allocations, ward assignment changes, patient archiving and encounter completion. PostgreSQL exclusion constraints remain the final overlap defense. An open linked stay prevents encounter completion. Discharge the bed first, then complete/release the consultation.
- Admission links the selected active visit and snapshots the current room charge. Elapsed days are rounded up to 24-hour blocks, minimum one. Discharge calculates final exact decimal charges; no invoice/payment is written yet. An unusually large total beyond future invoice precision must be handled by billing validation, never by preventing discharge. Browser displays local date/time. Legacy rows without visit IDs remain readable/dischargeable, but cannot automatically contribute to a visit invoice.
- Nurse patient/EMR scope includes linked current stays in active assigned wards; vitals writes require the same open encounter. Explicit patient-care assignments remain independent. Assignment removal takes the patient lock too, so no late clinical writes can use a revoked ward grant. Patient/doctor release and existing immutable clinical history rules remain unchanged. Nurse admission lookup reveals only the exact active candidate, not general hospital patient browsing.
- Pending: medication administration notes, core dashboards and draft consultation billing. No external service or new dependency. Run all prior gates plus `test:facilities`, the extended disposable appointment suite and `db:check`; expected seven migrations, 60 tables. Live PostgreSQL and browser verification pending.

## Step 2.6C — Care history

Current occupied stays expose a nurse-only patient-care record action. It reuses authorized EMR timeline, vitals and medication documentation, without granting a separate read scope. Discharge and removed ward assignments revoke the derived grant; independent live patient assignments still apply. No stock movement is performed by nursing notes. See `medical-records.md` for the medication endpoint and history contract. Eight migrations, 60 tables. Next: core dashboards, then initial consultation billing.
