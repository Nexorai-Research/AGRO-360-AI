# 01 Repository Discovery and Existing Architecture Assessment

## 1. Repository Discovery Report (D01)

### 1.1 Structure [V]

| Area             | Path                                                                                                                                                  | Content                                                       |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Deployables      | `apps/api`, `apps/worker`, `apps/web`                                                                                                                 | HTTP API, outbox relay worker, browser app                    |
| Business modules | `modules/*` (16 directories M01-M16)                                                                                                                  | each has `src/{public,domain,application,infrastructure,api}` |
| Shared packages  | `packages/{kernel,db,auth,authz,keycloak,observability,outbox}`                                                                                       |                                                               |
| Database         | `database/migrations/0001..0077`                                                                                                                      | forward-only SQL                                              |
| Tests            | `tests/{unit,architecture,integration,perf,fixtures,helpers}`, `apps/api/test`, `e2e/`                                                                |                                                               |
| Scripts          | `scripts/{ci,dev,docs,env,evals,i18n,ops}`                                                                                                            |                                                               |
| Infra            | `infra/{docker,aws,backup}`                                                                                                                           |                                                               |
| AI-related       | `modules/ai`, `apps/api/src/ai-*.ts`, `assistant-*.ts`, `evals/assistant`, `services/ai` (placeholder), `services/voice` (empty)                      |                                                               |
| Documentation    | `docs/{adr,architecture,engineering,modules,qa,evidence}`, `docs/PROGRESS.md` (generated), `AGRO 360 AI/` spec pack, root `PROMPT_08..12_*_REPORT.md` |                                                               |

### 1.2 Documentation conventions [V]

ADRs numbered `docs/adr/NNNN-slug.md` (last 0021) with Status/Context/Decision/Consequences; module trackers `docs/modules/Mxx-status.md` feed generated `docs/PROGRESS.md` (`npm run docs:progress`, `docs:check`); engineering notes in `docs/engineering/`; per-prompt reports at repo root; prettier formatting is enforced (`docs/evidence` and `docs/PROGRESS.md` are in `.prettierignore`). Safe destination chosen: new directory `docs/assistant/` (no existing file touched; not scanned by `docs:progress`, which reads `docs/modules`).

### 1.3 Quality and delivery conventions [V]

TypeScript executed directly by Node (type stripping), strict lint with zero warnings, `node:test`, house rules STD-001..STD-011 (`scripts/ci/standards.ts`), gitleaks, `npm audit` with reasoned exceptions (`.github/audit-ignore.json`), module DAG and public-port-only import tests, RLS check for every `tenant_id` table, migrations smoke. Workflows: `ci.yml`, `post-merge-tests.yml`, `security-scheduled.yml`, `deploy.yml` (`docs/ci.md`).

### 1.4 Project status [V]

"Pre-production, partially implemented; nothing is ACCEPTED" (`README.md`). `docs/PROGRESS.md` tracked 421 use cases: 326 done, 72 partial, 13 pending, 10 blocked; M14 has no tracker. DONE means implemented and automatically tested, not approved.

## 2. Existing System Architecture Assessment (D02)

### 2.1 Frontend and backend boundaries [V]

`apps/web` is a framework-free browser app (PWA shell, offline encrypted journal, 23 languages, `portal.html` for farmer self-service). It talks to `apps/api` over HTTP with the signed-in person's token (`apps/web/src/api.js`, `auth.js`). `apps/api` is the only place that composes modules; modules never import each other except through `#alias` public ports along `docs/architecture/module-dag.json`, enforced by `tests/architecture/boundaries.test.ts`.

### 2.2 Backend [V]

NestJS controllers (`apps/api/src/*.controller.ts`) are thin adapters over module public ports. Cross-cutting: `AuthGuard` and `RequirePermission` (`http.ts`), tenant lifecycle gate (`tenant-gate.ts`), idempotency (`idempotency.ts`), rate limiting (`rate-limit.ts`), error mapping (`ProblemFilter`), correlation id middleware, in-process job scheduler (`scheduler.ts`), metrics and telemetry (`metrics.ts`, `telemetry.ts`, `error-sink.ts`). Worker relays the transactional outbox.

### 2.3 Database [V]

PostgreSQL, forward-only migrations with checksum, `shared.apply_tenant_rls` (forced RLS), `shared.deny_mutation` (append-only ledgers, journals, audit, AI decision log), gapless numbering, outbox, idempotency records. Schemas per module (`platform`, `identity`, `org`, `ai`, `reporting`, ...).

### 2.4 Authentication and authorization [V]

OIDC via Keycloak, JWT verification in `packages/auth` (token expiry required, lifetime capped, failures logged: commit `25feb51`); permission codes `<domain>.<resource>.<verb>`; role/permission directory in M02; branch and territory scope (`territory-scope.ts`); farmer portal uses a separate per-customer portal token (`portal.controller.ts` header); public REST API uses per-franchise API keys with scopes (`public-api.controller.ts` header).

### 2.5 Multi-tenancy [V]

`tenant_id` on every tenant table, forced RLS, composite foreign keys, app role non-superuser without BYPASSRLS, `withTenant` unit of work in the kernel, tenant taken only from the verified token (`security.controller.ts` header states it), franchise lifecycle gate with TTL cache.

### 2.6 Existing AI capabilities [V]

| Capability                                                     | Where                                                                                                          | Notes                                                |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| Chat assistant with tools                                      | `assistant.controller.ts`, `assistant-core.ts`, `apps/web/src/assistant*.js`                                   | text, streaming, browser-run tools, offline rules    |
| Governance                                                     | `modules/ai` `governance.ts`, `recommendations.ts` (`assertAiAllowed`), `risk.ts`, `approval.ts`, `actions.ts` | kill switch, quota, tiers, approval token, 7 actions |
| Forecast, reorder, expiry, seasonal, pricing, scenario, budget | `modules/ai/src/domain/*`, `ai-forecast.controller.ts`, `ai-insights.controller.ts`                            | deterministic engines                                |
| Customer risk, churn, collection                               | `domain/customers.ts`, `collection-plan.ts`                                                                    |                                                      |
| Reports and narratives                                         | `ai-reports.controller.ts`, `domain/nlreport.ts`, `narrative.ts`                                               |                                                      |
| Search                                                         | `ai-search.controller.ts`, `domain/search.ts`                                                                  | multilingual, deterministic, explains match          |
| Voice-to-cart parsing                                          | `ai-staff.controller.ts`, `domain/voice.ts`                                                                    | text transcript only                                 |
| Document/label/shelf/crop vision                               | `ai-ocr.controller.ts`, `shelf-vision.ts`, `agro-vision.ts`, `vision-provider.ts`                              | needs configured vision provider, otherwise 503      |
| Agronomy knowledge workflow                                    | `ai-agro.controller.ts`, `domain/agro.ts`                                                                      | create, submit, approve, retire; no retrieval layer  |
| Weather                                                        | `ai-weather.controller.ts`, `weather-provider.ts`                                                              |                                                      |
| Business context                                               | `context.controller.ts`, `context-data.ts`, `context-projection.ts`, `modules/reporting/src/domain/context.ts` | not connected to the assistant                       |
| Evals                                                          | `evals/assistant`, `scripts/evals`                                                                             | 67 cases                                             |

`services/ai` is a placeholder; there is no retrieval or embedding facility [V absence].

### 2.7 Workflows, notifications, observability [V]

Core workflows in M05-M10 with idempotent commands, approvals and drafts (reports PROMPT_08..10). Notifications: M14 has templates, message drafts, a delivery queue and a mock sender only (`modules/comms/src/application/*`); no real provider. Integration framework with connectors, webhooks, offline sync in M16 (ADR 0019-0021), sandbox-grade. Observability: OpenTelemetry traces, metrics endpoint `/ops/metrics` behind a token, structured errors, `packages/observability`, app observability screen (migration 0075).

### 2.8 Testing and CI [V]

See 1.3. Integration tests need PostgreSQL (disposable cluster scripts). Eval dry run is a unit test; live eval is manual.

### 2.9 Existing architectural decisions relevant to the assistant [V]

ADR 0018 (M15 slice 1: DAG unchanged, one risk scheme T0..T3 + PROHIBITED, L4 automation rejected, schema `ai`, voice deferred to R8), ADR 0016/0017 (M13 pattern: pure engines, API composes ports), ADR 0019-0021 (M16), conformance register CR-013..CR-036 (stack deviations and debts), `docs/architecture/context-ownership.md`.
