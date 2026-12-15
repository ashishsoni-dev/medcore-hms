# EMR and ward care layouts (Phase 1, Step 7D.3)

## Scope and roles

Roadmap pages 11–12, reference screens 20–21. Both reuse the approved dark teal shell and shared clinical controls. They are development-only preview routes; invalid roles return not-found and nondevelopment requests redirect to login. Preview role selection is not authentication or a substitute for RBAC.

| Route              | Role           | Views and actions                                                                                                                                                                                                                                           |
| ------------------ | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/medical-records` | Doctor         | Encounter directory/selection, vitals/BMI, append-only notes, prescription item review, historical records and history categories, attachments and deferred laboratory/PDF workflows. Review encounter completion through the existing appointment details. |
| `/medical-records` | Nurse          | Assigned encounters, permitted history, vitals and authorized attachment state. Record vitals; no prescribing, clinical-note editing or diagnosis fields.                                                                                                   |
| `/wards`           | Hospital Admin | Ward/room/bed directory, capacity, daily room-charge context; facility review forms, no patient identities or clinical content.                                                                                                                             |
| `/wards`           | Nurse          | Assigned ward capacity and admissions, patient/vital detail, care history, available-bed allocation review, discharge and append-only medication-note review.                                                                                               |
| `/wards`           | Doctor         | Assigned admitted-patient context and records; no facility mutations or nurse allocation actions.                                                                                                                                                           |

Patient portal and pharmacist fulfillment are separate later layout batches. Their dashboard prescription lists and counts are reconciled now, without granting EMR access. A patient directory or authorized appointment can link to the EMR. Ward details link to the corresponding authorized encounter. Tabs, filters, encounter and item selections are URL-based.

## Shared sample data

The fictional City Care Hospital snapshot remains 9 December 2026, 10:15 IST. The scheduling fixtures supply patient/doctor IDs and dates. Seven medical records correspond to six completed and one in-progress appointment; no clinical records are associated with pending, cancelled or no-show bookings. Six observations, four notes and three prescriptions have valid record references and chronology. Two released prescriptions belong to the patient preview. Medicine names are deliberately nonexistent; the structured values are only test data, not care instructions. A missing allergy or history entry means **not recorded**, not absence of a condition. Two active admissions occupy six example beds across two wards and four rooms (two occupied, three available, one unavailable). Nursing tasks, ward observations, prescriptions and hospital bed metrics derive from these fixtures. Administrative facility/charge projections omit clinical data and patient identifiers. No real patient records are used. No database or environment data is modified.

## Preview form review

Required fields, numerical ranges and BMI display, multi-item completeness, sample file metadata (20 MB, allowed MIME/extension), free-bed and unallocated-patient options, facility duplicate/parent checks and administration timestamps are checked in the preview. These checks do not replace backend clinical validation, file signature inspection, transactional allocation, concurrency protection, tenant and field-level authorization, encryption, append-only integrity, prescription PDF generation or billing. Nothing is saved, sent, uploaded, dispensed or signed. Lab ordering is deferred to Phase 3. Real clinical and facility workflows are Phase 2.

## Verification

Run `pnpm.cmd --filter @medcore/frontend run test:ui`, root `format:check`, `typecheck`, `lint`, `build` and `dev:frontend`. Expected 37 tests, including 9 new fixture/permission/action checks. Verify Doctor and Nurse EMR; Hospital Admin, Nurse and Doctor wards; change tabs and select a patient/bed; open review dialogs, check filters and keyboard/mobile navigation. Verify dashboard counts and role-restricted links. Production requests to these previews must redirect to login.

Sandbox: 37 Node tests passed; strict TypeScript checking of constants, shared types and validation module passed; TypeScript/JSX transpilation syntax checked. Static Chromium layout tests ran 54 role/view/detail/state cases at 9 widths (320–1920px), with no detected page or selected-card overflow. Actual project components/styles were rendered with mocked framework bindings and icon glyphs, not a live Next.js runtime. Full dependency-backed build, real browser behavior, accessibility, actual authentication/authorization and API integration remain pending their local verification or functional phase.
