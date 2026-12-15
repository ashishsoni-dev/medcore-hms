# MedCore HMS

Internmo internship hospital management system. Fictional demonstration data only; not a production medical service or a certified HIPAA-compliant system.

## Run the offline demonstration

Follow [OFFLINE_SETUP.md](OFFLINE_SETUP.md) for the Windows/Docker Desktop installation, generated demo accounts, testing and persistent shutdown/restart. The offline bundle includes the five prebuilt Linux images and requires no host Node.js, registry pulls or provider accounts after extraction. Local installation state is separate from source code. Do not deploy this loopback development-mode configuration publicly.

- Application: http://127.0.0.1:3000/
- API health: http://127.0.0.1:3001/health
- [Phase 4 test evidence](docs/phase4-testing-evidence.md)
- [Compiled backend unit coverage report](backend/coverage/jest/index.html) (included in offline bundle)

## Source and architecture

The monorepo uses Next.js 15, React 19, NestJS 11, TypeScript, PostgreSQL 16, Prisma, Redis and pnpm 9.15.9 on the approved Node.js 24 runtime. Source is in `frontend`, `backend`, `packages/types`, `infra` and `scripts`.

- [Architecture](docs/architecture.md) and [diagram](docs/architecture.svg)
- [Database design](docs/database-design.md) and [ER diagram](docs/database-er.svg)
- [API contracts and RBAC](docs/api-contracts-and-rbac.md)

Use the actual `pnpm-lock.yaml` with `pnpm install --frozen-lockfile` for connected development. For existing local development, preserve ignored environment files, encryption keys and database volumes. The original `infra/compose.yaml` is not the independent offline Compose installation. Never put generated secrets, credentials or private attachments in Git.

External payment, email and SMS workflows are explicitly simulated offline; Google OAuth and cloud-provider activation are not required. These user-approved substitutions and remaining online-deployment requirements are documented in the test evidence; evaluator approval is not confirmed. Live deployment, image vulnerability scanning, full visual/accessibility acceptance and final submission are separate gates. The final clean-install verification is recorded only after execution.
