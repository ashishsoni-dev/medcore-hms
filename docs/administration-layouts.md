# Administration layouts (Phase 1, Step 7D-1)

The roadmap's pages 06–07 and approved screens 15–16 establish hospital onboarding, verification, subscription views, and the hospital administration workspace. The user-approved universal dark teal sidebar replaces the light reference sidebar. The existing Teal Mint tokens, typography, shared shell, buttons, cards, inputs, dialogs and status badges remain unchanged.

## Routes and access

| Route | Development preview role | Sections |
| --- | --- | --- |
| `/hospitals` | `SUPER_ADMIN` | Hospital directory, subscription records, billing history |
| `/hospital-admin` | `HOSPITAL_ADMIN` | Hospital profile, departments, staff and users, doctor profiles, billing configuration, activity history |

Preview navigation is enabled only from the development dashboard and these development-only pages, and other implemented preview pages in the shared allowlist. Invalid or mismatched preview roles return not-found; non-development requests redirect to login. Preview query parameters are not authentication credentials. The full backend session and RBAC checks remain required in Steps 8–9. Super Admin uses explicit hospital-level management through `/hospitals`; the hospital administrator is not offered platform verification or privileged staff role assignment.

## Layout behaviors

Search, group/status filters, pagination and selected-record details are derived from validated URL parameters. Tabs reset incompatible filters. Loading, empty and error controls intentionally simulate component states, not actual server responses. At phone widths under 640px, the directory tables become labeled record cards; wider tables have a contained horizontal scroll region. Dialogs use the existing Radix primitives and native field checks; submit only reviews the example form, does not send data or save anything. Edit actions are form-layout previews, not populated live edit forms.

The fictional visual dataset is separate from PostgreSQL seed data. Step 7D.2 reconciles the staff and department directories with the dashboard identities, including Finance and an active pharmacist. The two doctor profiles, their departments and charges match the clinical fixtures; automated cross-page tests enforce this. All status changes, provisioning, activity queries, subscriptions and billing records remain nonfunctional until the assigned integration phase. No network request, financial transaction, database migration, dependency addition or real identity is introduced.

## Verification

Run the existing workspace formatting, lint, typecheck, build and frontend UI tests. Check all nine tabs across the two pages, filters and pagination, details and preview dialogs, mobile navigation and record-card layouts. Test both production redirects and invalid-role development URLs. Actual full Next.js build and live interactions must be verified locally.
