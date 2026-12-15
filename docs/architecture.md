# MedCore HMS — System architecture

**Basis:** Official PRD sections 03–10 and 12; Roadmap v1.1 sections 1.2–1.6 and Phases 2–5; approved 27-screen archive. This is the Phase 1 architecture specification. Only the scaffold and local infrastructure are verified as running at the start of Step 4; boxes representing later modules are planned, not implemented.

![MedCore HMS architecture and data flow](architecture.svg)

Editable diagram: [architecture.drawio](architecture.drawio). REST paths, payload contracts, scope checks and the nine-role endpoint matrix: [api-contracts-and-rbac.md](api-contracts-and-rbac.md). The database ER diagram and Prisma schema belong to Step 5.

## Architecture boundaries

| Layer                    | Responsibility                                                                                                                                                                                                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Presentation             | Next.js 15 App Router and React 19; public/auth/protected layouts; Tailwind CSS and shadcn/ui; minimal Framer Motion; React Hook Form/Zod; TanStack Query for server state; small Zustand stores; Recharts.                                                                               |
| API and orchestration    | NestJS REST API; controller → guard/DTO → service → Prisma; Passport JWT and Google OAuth; Swagger at `/api/docs`. Auth, hospital, users/staff, department and doctor modules first. Clinical and operational modules are implemented in Phases 2–3.                                      |
| Data access              | PostgreSQL 16 via Prisma, normalized relational schema targeting 3NF; transactions, constraints, tenant-aware queries and append-only clinical history. Redis 7 for rotated sessions, rate limits, short-lived caches and BullMQ.                                                         |
| Background and real-time | BullMQ queues for reminders, notifications, PDFs and reports; isolated email/SMS delivery handlers and safe retries. Socket.IO sends authorized notifications and minimal event identifiers only. Planned in later functional phases.                                                     |
| Documents and providers  | Local private attachment storage; authenticated downloads, Multer + Sharp, validated uploads and Puppeteer PDFs. Cloudinary private storage, Resend, Twilio, Stripe/Razorpay test mode, Google OAuth and Sentry are configurable adapters; no online calls or trial activation in Step 4. |
| Deployment               | Nginx/HTTPS, Docker and GitHub Actions. Select verified zero-cost hosting in Phase 5; AWS in the PRD conflicts with the approved roadmap's removal of AWS. Keep this conflict visible until deployment decisions are finalized.                                                           |

Use the existing monorepo directories: `frontend/`, `backend/`, `packages/types/`, `infra/`, `docs/`, `scripts/`, `.github/workflows/`. Feature modules own their controllers, DTOs and services; avoid circular dependencies. Shared `@medcore/types` contains API wire contracts and projections, not database models or authorization code. Import using `import type`; neither app should require runtime JS from this package at this stage. Keep NestJS validation and guards as the enforcement boundary; client types, forms and menu filtering alone provide no security.

## Local and deployed routing

| Component  | Current local address / behavior                                |
| ---------- | --------------------------------------------------------------- |
| Next.js    | `http://127.0.0.1:3000`                                         |
| NestJS     | `http://127.0.0.1:3001` (existing `/health` route)              |
| PostgreSQL | `127.0.0.1:55433`, container port 5432, database/user `medcore` |
| Redis      | `127.0.0.1:56380`, container port 6379                          |

The current machine uses local `infra/.env` overrides after resolving port conflicts; the checked-in template retains its original defaults. Read the configured values rather than assuming the template ports. Do not commit credentials or include them in logs. Use only fictional demonstration data. Current runtime: user-approved Node.js 24.12.0, pnpm 9.15.9; the PRD specifies Node.js 20, and Roadmap v1.1 recommends 22. The existing Next/Nest scaffold passed the user's Windows installation, lint, format, build and type checks on Node 24.

Development frontend requests go to the loopback API using an exact CORS origin allowlist (`http://127.0.0.1:3000`), with credentials where required. Do not mix `localhost` and `127.0.0.1` in auth URLs. In deployment, the browser uses one HTTPS origin: Nginx routes `/api/<path>` to the backend `/<path>` and routes application pages to Next.js. Preserve Swagger's actual `/api/docs` and generated OpenAPI routes explicitly; forward `/socket.io/` to the API with WebSocket upgrade support. This prefix mapping prevents collisions between application paths such as `/appointments` and identically named REST paths. No Nginx production configuration is installed in Step 4.

Keep local development HTTP loopback-only; production uses HTTPS and Secure cookies. Separate development/testing/offline/online configuration; isolate the test database and Redis keys. Offline means core workflows can run locally after prerequisites and dependencies are installed, not that an unconfigured external provider can deliver messages or collect payments. Offline provider actions must show clear unavailable states. No public object storage access or real payment collection.

## Security and data flow

1. The client submits a validated request over HTTP locally or HTTPS online; the API independently validates DTOs, authenticates the caller and derives role and hospital from the verified identity.
2. The authorization guard checks endpoint permission, then service/repository checks tenant, ownership, assignment, record state and every related ID. Deny by default; platform administration is an explicit exception for Super Admin only. Use tenant-scoped unique relations and queries. No cross-tenant fallback on missing data.
3. Prisma performs parameterized operations; domain transactions enforce concurrent booking, bed occupancy, inventory and invoice consistency. Audit writes without secret or clinical content exposure. PostgreSQL retains protected clinical data; encrypt sensitive diagnosis/notes fields using pgcrypto in the database/security implementation.
4. Redis stores rotating refresh sessions, rate-limit state and carefully scoped caches; doctor availability TTL is 60 seconds. Queue jobs carry only required identifiers and re-establish tenant scope in the worker. Separate provider delivery jobs and make side effects idempotent.
5. Return a safe typed response or error; never serialize Prisma objects directly. Cache keys include user/tenant and permitted filters; clear private state on logout/identity change. Recheck links and files on the API, including direct navigation. No API, socket, worker or attachment handler may bypass the same scope checks.

The Phase 1 auth implementation must meet the exact nine JSON endpoint contracts, 15-minute JWT, seven-day HttpOnly refresh cookie with rotation/reuse protection, bcrypt cost 12, expiry/single-use challenges, CSRF, rate limits, Helmet and restricted local verification. These controls and automated isolation tests are upcoming work, not certified by this architecture document. See the endpoint matrix for scoped grants and required test cases.

## Approved page and navigation blueprint

One public homepage plus the 18 base application routes. The shared `/dashboard` has nine variants (26 application variants total; 27 including homepage). Routes are the roadmap's proposed convention; use tabs, dialogs and master/detail views instead of adding feature pages. The original approved screen names are retained below. All layouts are implemented in Phase 1; functionality follows the indicated phase. A dashboard or menu item must not imply an unfinished service is working.

| Route                | Approved screen(s)                                                                                                             | Access and delivery                                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `/`                  | 02_Public_Homepage                                                                                                             | Public; approved homepage, Phase 1.                                                                                                |
| `/login`             | 03_Login                                                                                                                       | Public; all nine roles, Phase 1.                                                                                                   |
| `/register`          | 04_Registration                                                                                                                | Public patient only; remove privileged self-registration option, Phase 1.                                                          |
| `/password-recovery` | 05_Forgot_Reset_Password                                                                                                       | Public recovery with valid reset challenge, Phase 1.                                                                               |
| `/verify`            | 06_OTP_Verification_MFA                                                                                                        | Authorized challenge, Phase 1.                                                                                                     |
| `/dashboard`         | 01_Hospital_Admin_Dashboard; 07–14 (Super Admin, Doctor, Nurse, Receptionist, Lab Technician, Pharmacist, Accountant, Patient) | All nine roles; own role shell Phase 1, real widgets Phases 2–3.                                                                   |
| `/hospitals`         | 15_Hospital_Subscription_Management                                                                                            | Super Admin; onboarding Phase 1, subscription Phase 3.                                                                             |
| `/hospital-admin`    | 16_Hospital_Administration                                                                                                     | Hospital Admin own tenant; expressly authorized platform administration for Super Admin, Phase 1 and later facility/billing links. |
| `/availability`      | 17_Doctor_Availability_Calendar                                                                                                | Doctor own schedule; Hospital Admin tenant schedules, Phase 2.                                                                     |
| `/patients`          | 18_Patient_Management                                                                                                          | Receptionist; scoped administrative/clinical D/N/HA views, Phase 2.                                                                |
| `/appointments`      | 19_Appointment_Management                                                                                                      | Receptionist, Doctor, permitted administrative view; patient through portal, Phase 2.                                              |
| `/medical-records`   | 20_EMR_Prescriptions                                                                                                           | Assigned Doctor/Nurse; patient own released data through portal, Phase 2 and Phase 3 links.                                        |
| `/wards`             | 21_Nursing_Wards_Beds                                                                                                          | Hospital Admin facilities, assigned Nurse/Doctor care context, Phase 2.                                                            |
| `/laboratory`        | 22_Laboratory_Management                                                                                                       | Lab Technician, scoped doctor/receptionist actions via their workflows, Phase 3.                                                   |
| `/pharmacy`          | 23_Pharmacy_Management                                                                                                         | Pharmacist, scoped catalogue/alerts via permitted views, Phase 3.                                                                  |
| `/billing`           | 24_Billing_Payments_Insurance                                                                                                  | Receptionist, Accountant, permitted Hospital Admin summaries; patient via portal, Phase 2 draft and Phase 3 completion.            |
| `/analytics`         | 25_Analytics_Reports                                                                                                           | Super Admin, Hospital Admin, Accountant according to scope, Phase 3.                                                               |
| `/portal`            | 26_Patient_Portal                                                                                                              | Patient own account/records only, Phase 2 core and Phase 3 completion.                                                             |
| `/notifications`     | 27_Notifications                                                                                                               | All authenticated roles, own notifications, Phase 3.                                                                               |

The approved **Teal Mint** screens determine the visual identity; the roadmap's earlier generic blue/neutral guidance is superseded for visual styling by the approved screens. Implement the shared responsive shell and navigation with accessible keyboard/focus states, local assets, skeleton/empty/error states and minimal transitions in Steps 6–7. The approved homepage is the only public marketing/landing page. Staff provisioning remains administrator-controlled regardless of the registration screenshot's role selection. These visual and functional conflicts are recorded here; no UI changes in Step 4.

## Phase gates

- Step 4: architecture, shared wire types, role matrix and proposed API contracts only. No schema migrations, auth implementation, UI components, external services or clinical endpoints.
- Step 5: complete Prisma schema, ER diagram, initial migration and fictional seed foundation; validate tenant relations, indexing, soft deletion, decimal money, booking/facility constraints and clinical history before coding APIs.
- Steps 6–10: reusable design system, layouts, functional authentication, backend RBAC/tenant enforcement and initial administration, then security and acceptance tests.
- Phases 2–3: implement each module as a vertical slice using these contracts; update the matrix and tests when a contract is refined. Phases 4–5: full offline/security validation and verified deployment/submission.
