# Analytics & Reports — Phase 1 layout preview

The approved screen 25 and Roadmap v1.1 page 16 guide the `/analytics` workspace. This is a development-only UI and data-projection foundation; actual authenticated reporting endpoints, role enforcement, query optimization, and any report export are Phase 3 work. All data is fictional and comes from the existing clinical, care, administration and billing preview fixtures, not PostgreSQL or a remote service.

## Role and report coverage

| Role           | Categories                                 | Scope                                                   |
| -------------- | ------------------------------------------ | ------------------------------------------------------- |
| Super Admin    | Financial, service, patient, custom        | Authorized platform aggregates or one selected hospital |
| Hospital Admin | Financial, service, patient, custom        | City Care Hospital only                                 |
| Accountant     | Financial, custom (financial reports only) | City Care Hospital financial aggregates only            |

All other roles are rejected by the preview route; production redirects to login. Query parameters cannot grant another hospital to a hospital-level role. No analytics projection contains patient names, contact details, diagnoses, clinical notes, individual doctor identities, or raw invoice, appointment, prescription, and payment references. The URL role selector is only a development preview gate, not authenticated RBAC. Backend permission checks and tenant-scoped data retrieval remain mandatory.

## Reports and date semantics

- Revenue: recorded cash receipts by payment date, with separately labelled issued invoice totals and cohort outstanding balances. Invoice cohorts use the invoice creation/visit date; balances account for recorded payments through the selected end date. Failed/cancelled attempts and claims never count as collections. All arithmetic uses integer paise.
- Invoice status: counts and values for draft, issued, partially paid, and paid invoices in the chosen cohort, as of the period end. Drafts are not payable.
- Billed services: authorized issued invoice line values by source, not a fabricated allocation of cash to individual services. Only consultation and laboratory sources occur in the current issued fixtures.
- Appointment volume: counts by scheduled date and all six appointment statuses as recorded in the demo snapshot. Historical status transitions are not reconstructed.
- Doctor activity: aggregate counts, configured slots excluding blocked slots, blocked slots, and appointments by department. Historical free-slot availability is not asserted.
- Department occupancy and bed status: a point-in-time snapshot, including inactive beds in the capacity denominator to match the ward and dashboard previews. The historical capacity dataset does not exist; date filters are not offered on these reports.
- Patient growth: registrations by registration date and cumulative registration counts. Hospital-wide only; assigning registrations to departments would be misleading.
- Custom report: the same permitted report choices with explicit scope, department where applicable, and date filters. It does not accept arbitrary fields or query text.

The snapshot ends on 9 December 2026. The supported 30-day date window is 10 November to 9 December 2026, inclusive. The default shows the last seven days. Longer periods group dates into at most seven chronological buckets. The second fictional hospital (Maple Grove Hospital) is pending onboarding: no report dataset is provided, not a fabricated zero-valued clinical/financial report. Platform totals explicitly state that only City Care contributes data.

## Layout and verification

Uses the existing dark teal sidebar, shared cards, inputs, dialogs, states, and Recharts 3 dependency. A keyboard-accessible exact-value disclosure and aggregate summary table supplement charts; narrow displays replace summary tables with record cards. Export opens a clearly marked preview dialog with aggregate totals and no file-generation claim. Loading/empty/error controls are simulated preview states; the retry and reset routes clear those states.

The server builds aggregate report projections before passing props to the client. Client formatting helpers do not import the underlying fixture modules. Nine new unit tests cover roles and routes, dates/scopes/states, cash accounting, invoice status, service lines, appointments/doctor capacity, bed occupancy, registration counts, and no raw identity exposure. All 63 existing and new tests passed in the development sandbox. Strict type checking of the fixture projections passed; 86 static component cases at nine widths (320–1920 px) passed 774 horizontal-overflow checks using mocked framework and chart components. Actual Next.js compilation, Recharts axes/tooltips, dialog/keyboard interactions and browser form submissions must be verified in the Windows workspace.

## Local checks

Run from the project root after applying the patch and stopping the development server:

```powershell
pnpm.cmd exec prettier --write "frontend/app/(dashboard)/analytics" "frontend/app/(dashboard)/analytics.css" frontend/components/analytics frontend/constants/analytics-preview.ts frontend/constants/navigation.ts frontend/lib/analytics-format.ts frontend/tests/analytics-preview.test.mjs frontend/package.json docs/analytics-layouts.md
pnpm.cmd run format:check
pnpm.cmd --filter @medcore/frontend run test:ui
pnpm.cmd run typecheck
pnpm.cmd run lint
pnpm.cmd run build
pnpm.cmd run dev:frontend
```

Expected test count: 63. The `/analytics` route must appear in the build output. Check each authorized role, different report selections, filters, values and mobile view. An unrelated preview role must receive a 404. No new packages or database migrations are needed.

## Phase 3 live reporting (Step 3.8b)

The authenticated `/analytics` route now uses `GET /analytics/revenue` (revenue, invoices, services) and `GET /analytics/operations` (appointments, doctors, occupancy, beds, patients). Both accept `from` and `to` (ISO dates, inclusive, up to 31 days ending no later than the current IST date), an optional fixed `report`, `hospitalId` (Super Admin only) and `departmentId` (applicable reports in a single hospital only). The server derives staff scope from the authenticated account and rechecks permission inside the account transaction. A single parameterized statement uses the verified hospital set and selected department; no patient/doctor identities or raw record references are returned. Platform totals cover currently verified hospitals. Options/ward groups are bounded at 200, with an explicit error rather than silently truncating totals.

- Revenue uses confirmed payment dates; cash, simulated and provider-test receipts are separate. Issued value, invoice count and outstanding refer to the issued-in-period invoice cohort; outstanding uses all successful payments through the period end. Simulated and provider-test receipts are not real funds.
- Invoice counts reconstruct unpaid/partial/paid from the cohort ledger; current drafts use creation date and are not reconstructed historically. Void invoices are excluded. Billed services group issued line value by source, not payment allocation.
- Activity and patient growth use IST date buckets; appointment status is current, archived appointments and patients are excluded. Doctor capacity projects the current active recurring schedule onto the period and excludes current recorded exceptions. It is not historical or real-time free-slot capacity. Doctor-day counts are not unique doctors across the period.
- Ward occupancy replaces department occupancy because the schema relates beds to rooms and wards, not departments. Both occupancy and bed reports use current capacity and active allocations, including unavailable beds. Registration and capacity reports do not offer department filters.
- The existing chart styling, category navigation and responsive aggregate views are reused. CSV export is a client download of the authorized validated snapshot, with spreadsheet formula escaping. No external service, new package, migration or credential is required. The development fixture route remains unchanged.
- Full PostgreSQL and browser acceptance must be confirmed locally. Run shared typecheck, backend typecheck/lint/build, `test:analytics`, `test:dashboard`, `test:rbac`, frontend typecheck/lint/test:ui/build and `clinical:check-appointments`. Sign in as the three authorized roles, open `/analytics`, change report and date, select a hospital (platform), generate and filter by department where applicable, inspect exact values and export CSV. Verify other roles cannot access reports. Check the responsive layout and confirm labelled simulated amounts.
