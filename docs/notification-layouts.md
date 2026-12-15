# Notification layouts — Phase 1, Step 7D.8

The final reusable application route, `/notifications`, is available only in development for one of the nine explicit preview roles. Production visitors are redirected to login until the authentication integration is implemented. Query values cannot select a tenant, a real user, senior permissions or another role's notification IDs.

## Inbox and header

The universal dark teal shell contains a header bell, latest-three preview dialog, unread badge and inbox link. All nine roles have the notification sidebar entry. The inbox has All, Unread and Read views, event-type and text filters, pagination, an explicit mark-read/unread control and a bulk mark-all-read control. Opening a linked record marks the synthetic alert read. Links are derived from role-scoped source fixtures and resolve only to existing permitted workspace routes. The hospital administrator's inventory summary has no pharmacy record link because the role does not have the pharmacy workspace. Patient portal activity reuses the same patient notification list.

Read state is shared by the header and inbox through a development-only `useSyncExternalStore` adapter. Only synthetic notification IDs are stored in role-keyed `sessionStorage`, with an in-memory fallback. It does not store credentials or clinical content. This is not the production notification store or an authorization mechanism.

## Data and delivery

Alerts derive from hospital verification and administration, scheduled appointments, ward allocations, approved lab reports, lab queues, pharmacy stock and prescriptions, issued invoices, recorded payments and claims. Patient alerts are restricted to the fixed fictional patient's own appointments, approved reports, released prescriptions and issued invoices. Amounts are computed from the existing billing ledger. Timestamp labels distinguish source record dates/times from snapshot times; no email, SMS or delivery timestamp is invented. Unknown or missing delivery states are not described as successful. External channels are shown as not connected.

Phase 3 implements the real backend inbox, persistent read state, tenant-safe Socket.IO, Redis/BullMQ, notification jobs and delivery status. Phase 5 verifies external delivery. Phase 1 preview permissions are not substitutes for authenticated server authorization.

## Verification

Run the existing frontend unit suite (`pnpm.cmd --filter @medcore/frontend run test:ui`) and workspace formatting, typecheck, lint and build. Verify the inbox for each role, the header badge, the read/unread filters, bulk mark, navigation to linked records and refresh persistence in the same browser tab. Try invalid preview roles and use the development loading, empty and error links. The unit suite checks all role projections and resolves deep links through the same page state builders used by the destination routes.
