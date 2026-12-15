# Phase 1 — Role-specific dashboard layouts

## Scope and access

One shared `/dashboard` route, nine role-specific views. The current route is **development-only**, not a signed-in session, and uses fictional UI fixtures. `NODE_ENV=production` redirects `/dashboard` to `/login`; a preview query parameter never authenticates anyone. Invalid preview roles return not-found. Step 8 must replace this temporary gate with server-verified identity. No database queries, API calls, provider integrations, clinical or financial writes, authentication or fake successful transactions are introduced here.

Run `pnpm.cmd run dev:frontend`, then visit `http://127.0.0.1:3000/dashboard`. Use the explicitly labeled preview-role selector or `?preview=ROLE_CODE` to inspect another layout. The existing shared AppShell supplies role menus, a universal dark teal sidebar, mobile navigation and header. Future workspace links, global search and sign out remain inactive in preview mode. Quick actions open explanatory dialogs. Only the doctor’s local fixture lookup filters a fictional list. Table and chart data do not represent current operations or database seed records. Step 7D.2 shares scheduling and patient fixtures with the three clinical preview workspaces. Appointment totals, timeline rows, active doctors, patient counts, follow-ups and registrations are calculated from that dataset. Step 7D.3 derives bed/ward occupancy, active admissions, nursing care tasks and recorded observations, and released/fulfillment prescription counts from the same encounter dataset and `care-preview.ts`. The remaining lab, medicine-stock, billing and financial aggregates are illustrative until their respective layout batches.

## Screen mapping

| Role code      | Approved screen | Layout content                                                                                                            |
| -------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------- |
| SUPER_ADMIN    | 07              | Hospital verification, platform totals, subscription status, platform activity                                            |
| HOSPITAL_ADMIN | 01              | Six indicators, weekly appointments, department occupancy, appointment summary, bed status, stock alerts, recent activity |
| DOCTOR         | 08              | Appointment timeline, local patient lookup, follow-up month view, lab approval status, prescriptions                      |
| NURSE          | 09              | Assigned patients, vital alerts, care tasks, ward capacity, medication schedule, recent vitals and care notes             |
| RECEPTIONIST   | 10              | Appointment summary, registration, booking and draft invoice shortcuts, pending invoices                                  |
| LAB_TECHNICIAN | 11              | Order queue, collection, results and approval status                                                                      |
| PHARMACIST     | 12              | Prescription queue, medicine inventory, expiry and quarantine alerts                                                      |
| ACCOUNTANT     | 13              | Collections, invoices, payments, reconciliation and claims                                                                |
| PATIENT        | 14              | Own appointments, released prescriptions and medical history, approved reports and invoices                               |

The user approved standardizing the sidebar on the Doctor dashboard's dark teal styling in Step 7C, superseding the mixed sidebar treatments in the references. All nine roles share the same styling; navigation permissions and dashboard widgets are unchanged.

The official PRD Doctor and Hospital Admin dashboard widgets and roadmap sections 1.4.1, 2.7 and 3.6 are the scope authority. Approved screenshot 07 includes tenant-clinical navigation and patient activity; the platform preview intentionally excludes individual clinical records and follows the approved Step 4 permissions matrix. Screens 01 and 08 also show shortcuts outside the approved route menu; the preview only includes shortcuts within the existing role's allowed workspaces. There is no senior-lab approval action in the default technician preview.

## Reusable components and visual system

`DashboardPreview` composes `AppShell`, shared Card, Badge, DataTable, SearchField, EmptyState and Dialog primitives. Role-specific fixtures and panel definitions are typed in `frontend/constants/dashboard-preview.ts`. Chart components use the approved Recharts dependency, with `react-is` aligned to React 19. All styling is local; the existing public homepage and authentication layouts are unchanged. Container queries adapt the grids to the actual content width, including the desktop sidebar. Tables scroll inside their own region, charts provide readable values, and no chart animation is enabled.

## Acceptance checks

Run the existing root format, type, lint and build scripts and `pnpm.cmd --filter @medcore/frontend run test:ui` (navigation, authentication preview and dashboard fixture tests). Check all nine dashboard variants on desktop, tablet and narrow mobile, verifying identical sidebar styling, role-specific menu items, sidebar drawer, role selector, doctor patient lookup, chart values and quick-action dialogs. In a production build, `/dashboard` must redirect to `/login`, including requests with preview parameters. Full role-protected routes, real data, navigation and authorization remain pending Steps 8–9 and the relevant later-phase modules.

## Billing consistency (Step 7D.5)

Receptionist, accountant, patient and hospital-admin financial widgets use `frontend/constants/billing-preview.ts`. Draft values are not amounts due; only recorded fictional cash affects outstanding balances. The patient dashboard displays only its own issued invoices. The platform subscription ledger remains distinct from hospital patient billing.
