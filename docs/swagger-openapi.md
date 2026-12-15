# Swagger and OpenAPI reference

- OpenAPI 3.1: 130 registered REST operations, including 114 role-protected routes, 16 explicit flow routes and the three optional Google OAuth operations within those flows. The build checks that every shared contract corresponds to a route. The compiled-route test verifies method, path, success status and RBAC coverage. All generated models describe shared wire types; runtime DTO rules, resource scoping, conditional response fields and provider-specific payloads remain authoritative in the implementation. This is a reference, not an assertion that every response or integration is live-tested.
- Actual Swagger UI is supplied by the pinned `swagger-ui-dist` npm dependency, installed through pnpm. Do not use a CDN. `pnpm --filter @medcore/backend build` generates `backend/dist/openapi/document.json` after compiling NestJS. Generated output is not committed. If a route changes, reconcile the shared contract and route count before rebuilding.
- Built offline API: `http://127.0.0.1:3001/api/docs` and `/api/docs-json`. Existing images must be rebuilt before this new feature is available in the offline stack. Watch-mode startup without a generated document continues to work without docs. Developer-only preview: `pnpm --filter @medcore/backend exec node scripts/preview-openapi.cjs`, then visit `http://127.0.0.1:3002/api/docs`; Ctrl+C stops it. No real API, DB or credentials are used by the preview.
- Production: `MEDCORE_API_DOCS=true` explicitly enables the reference; unset or false disables it. The production reverse proxy must pass `/api/docs`, `/api/docs-json`, and `/api/docs-assets/*` unchanged, before the general `/api/` prefix strip. The documented production API server URL is `/api`. Production hosting and proxy rules will be verified separately.
- Only GET/HEAD are handled by the docs middleware. It sits after the existing Helmet/CORS, request logging and rate-limit middleware. No resource guard, CSRF, password policy or database isolation rule is changed. Swagger request submission is disabled, credentials are not persisted, and no external validator is used. The public reference, when explicitly enabled, contains schema metadata only, never live records or secrets. Test API requests through the existing authorized clients and test scenarios, not Swagger.
- Existing CSRF flow cookie, exact Origin, refresh cookie rotation and provider webhook requirements still apply. Socket.IO has its separate `docs/notification-realtime.md` transport reference. Offline payment and delivery simulations and optional provider availability must be reported honestly.

## Verification

Run after resolving the pinned dependency and generating Prisma:

```text
pnpm --filter @medcore/backend build
pnpm --filter @medcore/backend typecheck
pnpm --filter @medcore/backend lint
pnpm --filter @medcore/backend test:jest --runTestsByPath tests/openapi.test.cjs
pnpm audit --audit-level high
```

Open the preview and expand the authentication, appointments and medical-record operations. Confirm the schemas display and that there is no Try it out button. Check production integration after deployment and rerun the offline browser acceptance checks after rebuilding the final offline images.
