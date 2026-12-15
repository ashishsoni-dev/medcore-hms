# MedCore HMS — Teal Mint design system

Phase 1, Step 6; sidebar standard updated in Step 7C. Based on the 27 approved screen designs, roadmap v1.1 section 1.4, and the PRD frontend architecture. This is a reusable UI foundation, not a claim of implemented clinical, administrative or authentication workflows.

## Visual tokens

| Purpose             | Value                                                       |
| ------------------- | ----------------------------------------------------------- |
| Canvas              | `#EEF8F9`                                                   |
| Panel               | `#FFFFFF`                                                   |
| Primary and focus   | `#007E78`                                                   |
| Mint selection      | `#D3F3F0`                                                   |
| Text                | `#102B36`                                                   |
| Secondary text      | `#48616D`                                                   |
| Border              | `#D6E6E9`                                                   |
| Sidebar             | Dark teal gradient `#064C51` to `#095E61`                   |
| Sidebar active item | `#C7F4EF` background, `#094B4E` text                        |
| Font                | Inter Variable, bundled by Fontsource; system sans fallback |

These values are inferred from the raster references, not supplied original design tokens. Inter is a close local substitute, not a claim to have identified the original font. Use white panels, restrained panel shadows, rounded controls, 4px-based spacing, small icon backgrounds and readable semantic status labels. Use utility classes, with one global Tailwind v4 theme entry. No CDN requests, external photographs or animations beyond brief control transitions and loading skeletons. Respect reduced motion. The approved homepage's hospital illustration is deferred to Step 7; no original standalone illustration was supplied.

## Component architecture

- `components/ui/`: local shadcn-style primitives with CVA variants and Radix Dialog/Slot accessibility. Native text inputs, selects and labels preserve browser keyboard semantics. These are locally authored compatible primitives, not a claim that the shadcn CLI was executed.
- `components/shared/`: `AppShell`, `Brand`, `PageHeader`, `StatCard`, `DataTable`, `SearchField`, `Pagination`, `LoadingState`, `EmptyState`, `ErrorState`, `ConfirmDialog`, `AppToaster`. `DataTable` takes typed columns; callers own server pagination, filtering and record authorization. `ConfirmDialog` confirms an action; feature modules handle async requests, duplicate-submission protection and failures.
- `constants/navigation.ts`: all nine role menus. All nine roles and subsequent application pages use the same dark teal sidebar, mint active item, typography, icons and spacing via the shared AppShell and `sidebarAppearance`. The user approved standardizing on the Doctor dashboard in Step 7C, superseding the mixed dark/light reference treatments. Role-specific route menus remain unchanged. Only authorized top-level pages from the Step 4 route blueprint are exposed. The broader dashboard mockups do not override role permissions. Super Admin tenant-specific administration is contextual rather than a default navigation grant. Mobile uses a focus-managed Radix drawer; desktop uses a fixed sidebar.
- `lib/utils.ts`: `cn` merges Tailwind classes.

Global search and sign-out are callback-driven, not wired to the API yet. Navigation hints are **not** security enforcement. Real protected layouts must obtain the role from `/auth/me`, enforce backend RBAC/tenant ownership, and never accept a browser-selected privileged role. In Step 6 the existing `/` route shows a clearly labeled fictional component preview with inert protected navigation. There is no additional feature route, no real account, no database call and no role-switch control. The Step 7C update removes the old sidebar tone toggle and override; the public homepage has replaced the temporary preview root. Do not expose the preview in final deployment.

## Verification

`pnpm --filter @medcore/frontend run test:ui` tests exact route lists, all nine roles, the shared sidebar appearance and privileged menu omissions. This is a navigation unit test, not an authorization test. Run repository formatting, typecheck, lint and build. In the browser, test the preview form, toast, confirm/cancel, search, filter, pagination, all state examples and the shared sidebar. At 375px and 768px, use the mobile menu, Tab/Shift+Tab and Escape to verify focus management; table scroll stays within its container. No horizontal page overflow. Test offline after installing dependencies, with the browser disconnected from the internet. Automated browser/component and auth tests remain pending in subsequent steps.
