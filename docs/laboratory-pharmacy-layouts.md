# Laboratory and pharmacy layout foundation (Phase 1, Step 7D.4)

Both workspaces use the shared dark teal shell and responsive clinical components. No live transactions, notifications, report generation, attachment uploads or external integrations are performed in this step. The snapshot date is 9 December 2026 (10:15 IST). Fictional data, illustrative ranges and placeholder medicine names must never be used as clinical advice or in an actual patient record.

## Route and permission boundaries

- `/laboratory?preview=LAB_TECHNICIAN` supports orders, test catalogue/reference ranges, sample collection, results/reports, approval queue and report history. The explicitly labelled senior scenario (`review=senior`) is a development-only display simulation of the separate lab approval/catalogue permission, not a new role or authentication mechanism. The ordinary scenario cannot submit review decisions. Approved reports only are listed on the patient's own dashboard. The doctor receives assigned order status summaries. Order creation from the encounter, sample collection from the receptionist workflow, result release, private document storage, notification and billing are Phase 3 integrations.
- `/pharmacy?preview=PHARMACIST` supports inventory, catalogue/reorder levels, prescription queue, stock movements, expiry, low stock, and fulfillment history. Only fulfillment metadata is projected; diagnoses and notes are omitted. Doctor catalogue and administrator stock alerts remain scoped via their existing components. The fulfillment history is intentionally empty because no snapshot prescription is fulfilled. Receipt history, physical/dispensable quantities and reorder alerts are derived from the same batches.
- Production and non-development preview routes fail closed; this is not backend RBAC. Authenticated route access is a later Phase 1 task. Keep production authorization independent of any query parameter.

## Data and validation

`frontend/constants/service-preview.ts` derives lab order identities from started/completed encounter fixtures and uses the same prescription and medicine identities as the care workspace. Lab timestamps, multi-test fees, illustrative numeric flags and visibility are internally consistent. Lab category filtering includes each test's category in multi-test orders. `frontend/lib/service-validation.ts` checks preview input, PDF metadata, review notes, catalogue entries, batch dates, stock adjustment bounds and FIFO plans. FIFO uses the earliest receipt date among eligible batches; expiry is evaluated against the fixed snapshot (a batch is expired after its expiry date in this preview), with quarantine always preventing dispensing. Plans do not mutate fixtures, create charges or reserve stock. Actual prescription quantity authorization, currency precision, reference range applicability, file content validation, stock locks and server-side state transitions must be implemented and tested in Phase 3. The display-only test ranges are not clinical reference standards.

Lab, doctor, patient, pharmacist and hospital admin dashboard summaries now share the same lab and stock fixtures. Billing and finance summaries now derive from the shared billing ledger in Step 7D.5; only approved laboratory orders contribute lab lines, and unfulfilled prescriptions never contribute pharmacy charges.

## Verification

- `pnpm.cmd --filter @medcore/frontend run test:ui` includes all previous tests plus the service tests.
- Check both new routes and the dashboard sidebar, search/status/category filters, pagination, mobile record cards, detail links and preview forms. Review the ordinary versus senior approval scenario and verify insufficient or expired stock cannot be included in a FIFO preview.
- Full Next.js build and browser interactions on Windows are required before accepting this patch. Local static layout previews use mocked framework/icon bindings.
