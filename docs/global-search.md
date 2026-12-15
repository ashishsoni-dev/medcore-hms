# Global search (Phase 3)

The existing protected header opens one accessible search dialog. There is no new application page, search provider or dependency. Only permitted categories appear; a two-character minimum, 350 ms debounce, explicit retry, and ten results per page bound the workload. The category selector filters results. Results show a name and a short directory summary; the related-workspace link is not a record deep link. Search history is not persisted, and the panel is closed on navigation, hidden-tab departure or session-change notification.

## API

`GET /search?type=PATIENT&search=Fictional&page=1` (bearer, `GET /search`, no-store).

Types: `PATIENT`, `DOCTOR`, `MEDICINE`. Search is literal and case-insensitive, trimmed to 2–120 characters; page is a canonical integer from 1 to 10,000 (default 1). Limit is fixed at 10. Duplicate or unknown query parameters, including caller-provided tenant or patient identifiers, are rejected. Response is the ordinary success envelope with `data: { type, search, hospitalId, page, limit, total, totalPages, rows }`. Rows contain only `{ type, id, hospitalId, name, detail }`. The frontend verifies the exact requested page, category, scope, counts and row identities before rendering.

| Role | Search categories |
| --- | --- |
| Super Admin | Doctors (explicit platform staff directory only) |
| Hospital Admin | Patients, doctors (own hospital) |
| Doctor | Assigned patients, doctors, active medicine catalogue |
| Nurse | Assigned/current ward-care patients, doctors |
| Receptionist | Patients, doctors |
| Lab Technician | Doctors |
| Pharmacist | Doctors, active medicine catalogue |
| Accountant | Doctors |
| Patient | Own linked patient record, active eligible doctor directory |

All entries also require current constituent grants. The backend rechecks the account and hospital in the resource transaction; it inherits the existing directory predicates and does not query clinical notes or diagnosis text. Administrative doctor results can include inactive profiles and identify their hospital; ordinary doctor readers see only eligible doctors. Patient self-search uses the unique account linkage and exact hospital/patient predicates; no arbitrary patient ID is accepted. Only the minimal directory fields are returned. Browser-side results are not authorization to open other resources.

The implementation reuses existing indexed hospital/identity and assignment queries with server pagination; no new schema or index migration. Substring matching may scan the scoped directory, so no claim is made about large-production-dataset performance. The demo dataset and bounded pages do not need a third-party search engine.

## Checks

`pnpm.cmd --filter @medcore/backend run test:search`

`pnpm.cmd --filter @medcore/frontend run test:ui`

`pnpm.cmd --filter @medcore/backend run clinical:check-appointments` (disposable PostgreSQL/HTTP scenario compares real directory results, patient self scope, foreign denial and strict input). Browser: open global search from each authorized dashboard, select categories, type two or more characters, verify empty/error/loading states and pagination, close the dialog, and verify that a session or tab change discards results.
