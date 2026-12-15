# Billing, payments and insurance layouts (Phase 1, Step 7D.5)

The `/billing` workspace uses the shared dark teal shell and responsive components. It implements layouts and non-mutating preview forms only. Phase 2 adds draft consultation/room-charge APIs; Phase 3 completes invoice, laboratory/pharmacy, claim, payment and receipt transactions; Phase 5 activates the external test-mode integrations. No payment providers, insurer, storage or database are contacted here.

## Role-specific views

- Accountant (`?preview=ACCOUNTANT`): invoices, payments, insurance claims and reconciliation. Includes invoice line items/history, draft creation, charge source review, permitted line removal, finalization eligibility, cash amount review, fictional receipt preview, claim review and PDF metadata checks.
- Receptionist (`?preview=RECEPTIONIST`): invoices and payment history/receipt previews, permitted draft and cash actions. No claim or reconciliation controls.
- Hospital admin (`?preview=HOSPITAL_ADMIN`): aggregate billing summary and link to permitted billing configuration. No patient identities, invoice identifiers, payment rows or mutation controls in the summary state.
- Patients see their own issued invoices on the existing dashboard; the dedicated portal layout and its checkout preview follow in the remaining Phase 1 layout batch. Staff cannot start patient checkout. Production preview routes redirect to login; this is not backend RBAC.

## Consistent fictional records

The snapshot remains 9 December 2026 at 10:15 IST. Three historical consultation-only visits, APT-DEMO-017/018/019, are added to the canonical scheduling dataset with matching care records and observations. The date selector covers 5–27 December. This allows realistic issued, paid and partially paid invoice examples without prematurely closing visits that have open clinical services. The previous care test now traverses pagination instead of assuming all records fit on one page.

All amounts use integer paise. Each invoice references exactly one eligible appointment, derives consultation fees from the doctor directory, and includes approved lab lines only. All current prescriptions remain unfulfilled and the sample beds are still allocated; no pharmacy or final room charges are posted. Draft finalization is blocked while encounter, laboratory, prescription or bed sources remain open in this sample. This conservative preview rule is not a replacement for the future server billing policy. Draft amounts are not payable. Cash examples are fictional ledger entries, failed/cancelled provider attempts are explicitly illustrative and do not affect balances, and claims never count as payment. No external test or real payment is shown as successful.

The finance and patient dashboard totals, invoice rows and claims use the same ledger. Subscription billing is separate. Monetary inputs are checked in decimal form (at most two decimal places); preview validators reject overpayment, duplicate invoices, ineligible claims, premature finalization, invalid attachments and unauthorized source IDs. File checks validate metadata only; no upload occurs. Print/download, actual authorization, signature verification, idempotency, cash recording, reconciliation, insurance settlement, PDF generation and audit logs remain scheduled backend work. No real medical or financial data should be entered.

## Verification

Run the frontend UI tests, formatting, typecheck, lint and production build, then start the frontend. Verify the three role previews, tabs, filters, record detail anchors, pagination, cash review, claim review and mobile layouts. A cash review, claim approval or reconciliation review must report that nothing was saved. The development route must be unavailable in production.

Sandbox tests run the actual fixture and validation logic. Static browser layout checks use mocked framework/icon bindings rather than a live Next.js runtime. Full build and live browser interactions must be verified locally.
