# Repository discovery report

Date: 2026-11-11. Branch `70-enterprise-partial-use-case-completion`, base `d75a547` (main after PR #69).

## Architecture

- Modular monolith. Node 24, TypeScript, NestJS API (`apps/api`), a no-build browser app (`apps/web`), modules under `modules/` (`org`, `identity`, `catalogue`, `inventory`, `procurement`, `sales`, `customer`, `credit`, `finance`, `compliance`, `hr`, `reporting`, `platform`), shared `packages/kernel` and `packages/authz`.
- PostgreSQL 16 with forced row level security per tenant (`shared.apply_tenant_rls`); 50+ migrations in `database/migrations`.
- Module rule (enforced by `tests/architecture`): a module imports other modules only through their `public/index.ts` and `#kernel`. M13 reads other modules only through `reporting.ds_*` views.
- Keycloak 26 (single realm, tenant as a claim), Redis, S3-compatible storage, Mailpit and Jaeger in docker compose.

## Documentation and status records

- Use-case status: `docs/modules/M01..M13-status.md` (authoritative, one row per use case). `docs/PROGRESS.md` is generated from them (`npm run docs:progress`; a test fails when it is stale).
- Decisions: `docs/adr/*`, `docs/architecture/conformance-register.md` (CR-xx debts and mitigations), house rules in `docs/ci-standards.json` (STD-001..011).
- The product documentation pack (445 use cases) lives outside the repository; the trackers quote the specifications they implement.

## Tests

`node --test` over `tests/unit`, `tests/architecture`, `tests/integration` (real PostgreSQL, one database per test file) and `apps/*/test` (HTTP tests with a real app). Web: syntax and i18n checks. No browser test runner is installed; browser checks were done with headless Chrome over the DevTools protocol.

## CI/CD

`.github/workflows/ci.yml` (lint, prettier, typecheck, unit, integration, standards, migrations smoke, docs check), `post-merge-tests.yml`, `security-scheduled.yml`, `deploy.yml`. Local equivalent: `npm run verify` plus `ci:standards`, `docs:check` and `prettier --check .`.

## Risks and constraints

- STD-008: no AI attribution in commit messages or PR text.
- CSP `style-src 'self'`: no inline style attributes in the web app.
- The web test has a crude syntax check: no `export { x };` lists in browser files.
- Many Partial use cases wait for things that do not exist yet (file storage credentials, M14 channels, M15, a GSP provider, a Keycloak custom authenticator) or for owner decisions. These are recorded, not invented.
