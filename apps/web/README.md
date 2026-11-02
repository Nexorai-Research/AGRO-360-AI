# apps/web

Dependency-free web client (ES modules, no build step) for the franchise app (M02) and the platform console (M01).

Run locally (Keycloak, database and API must be up: `npm run env:setup`, then `npm run api:dev` with `KEYCLOAK_ADMIN_PASSWORD=admin` and `npm run worker:dev`):

```
npm run web:dev        # http://localhost:5173
```

Sign in with `<username>@<franchise code>` for franchise users or `platform.admin` for the platform console (dev password in `scripts/env/dev-constants.ts`; dev only).

Screens: My account, Users, Roles & permissions, Security centre (M02), Settings with ten tabs (M03: company, branches, warehouses, licences, financial years, tax, numbering, print with sample-data preview, payment modes, general policies) and the platform console (M01).

Design rules: OIDC authorization-code + PKCE against Keycloak (no secret in the browser); tokens in sessionStorage; no raw-HTML APIs (enforced by `tests/integration/web-app.test.ts`); strict CSP from `scripts/dev/web-serve.ts`; the client only decides which menus to show, the API authorises every call. Settings: `src/config.js`. The API allows the dev origin through `CORS_ORIGINS` (default `http://localhost:5173` outside production).

Not yet verified in a real browser by an automated run (the browser extension was unavailable); the API calls each screen makes are exercised against the live stack, and the static delivery and source safety are in the test suite.
