# Patient Portal — Phase 1, Step 7D.7

## Scope

The `/portal` route is a development-only, patient-only preview, aligned with roadmap page 17 and approved screen 26. It uses the universal dark teal shell, shared cards, forms, buttons, dialogs and status indicators. This is not authentication or production authorization. Production redirects to login; inappropriate preview roles return not found.

## Views and sources

| View                | Source and restriction                                                                                                                 |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| My health           | Existing Patient dashboard identity, upcoming visits, released encounters and issued invoices                                          |
| Appointments        | Own visits; existing doctor schedules; conflict-free future slots only; cancel/reschedule review for future pending/confirmed bookings |
| Medical records     | Own released encounter summaries only                                                                                                  |
| Prescriptions       | Own released prescriptions; fictional example products only                                                                            |
| Lab reports         | Own approved orders and corresponding approved values only                                                                             |
| Invoices & payments | Own issued invoices; integer-paise ledger, line items, payment attempts and recorded receipt previews                                  |
| Insurance           | Claims linked to own issued invoices; approval amount shown only if confirmed                                                          |
| My profile          | Read-only identity; contact field validation and review without saving                                                                 |
| Notifications       | Derived own-account activity only, pending shared notification inbox in Step 7D.8                                                      |

The synthetic account is fixed to DEMO-P-001. Query values cannot choose another identity. Data selectors reuse the previously verified fixture modules; no duplicate clinical or payment ledger is introduced. All records, permissions and data must be revalidated by backend APIs when integrated. The UI fixtures are fictional, not clinical or financial advice.

## Phase boundaries

Phase 2: core portal workflows, own-record API checks and prescription documents. Phase 3: approved reports, actual invoice and receipt workflows, notifications and test-mode payments. Phase 5: external activation. This patch performs no persistence, file generation, real payment, network delivery or credential changes. Notification activity now reuses the Step 7D.8 inbox fixtures. Read/unread controls are provided by the shared notification inbox and header preview, using browser-local fictional state only. Global search and logout remain disabled in the unauthenticated preview.

## Verification

`pnpm.cmd --filter @medcore/frontend run test:ui` should pass 71 tests including eight portal regression tests. Strict TypeScript checked the portal projection and its imported data modules in the development sandbox. Static mocked-framework Chromium layout checks covered 34 cases at nine widths (320–1920 px). The real Next.js build, interactive controls and actual mobile navigation require verification on the user's installed workspace.

## Phase 3 — patient insurance history (Step 3.7b)

The live Insurance tab uses `GET /insurance-claims/me` with the current bearer and patient-only grant. The server rechecks the linked active patient, tenant and invoice ownership. Only submitted, approved and rejected claims on issued, partially paid or paid invoices are visible; internal drafts and void invoices are excluded. Search is literal against provider and invoice number, with bounded server pagination and a status filter. The patient sees the provider, invoice, requested and approved amounts, updated date and confirmed-payment outstanding balance. Policy numbers (including the preview's policy reference), TPA reference and supporting documents remain staff-only; patients can contact billing for those details. No claim mutation or payment action is added. Approval does not change the invoice balance. Existing accountant APIs and permissions are unchanged.

Verify `test:billing`, `test:rbac`, `auth:check-rbac`, `clinical:check-appointments` and frontend `test:ui`, typecheck, lint and build. Browser: sign in as a fictional linked patient, select Insurance, verify no draft is shown, check submitted/approved/rejected filters, pagination, refresh and the link to Invoices & payments. No external integration is needed.
