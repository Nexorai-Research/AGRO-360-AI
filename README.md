# agro360-ai

AGRO 360 AI — multi-tenant agro-retail ERP (POS, batch/expiry inventory, procurement, credit, accounting, compliance, AI).
This repository is the **independent implementation** repository. `ganesh-agroshop` is a read-only reference and is never modified.

**Status: pre-production, partially implemented; nothing is ACCEPTED.** Nothing here is production-ready, and no formal Phase 2.6 acceptance has been recorded. Per-use-case status is generated from the module trackers in [`docs/PROGRESS.md`](docs/PROGRESS.md); a use case marked DONE there means "implemented and covered by automated tests", not "approved".

## What exists today

Verified against the repository at commit `e324cff` (2026-11-13), by source inspection. Counts are from the source tree, not from a running system.

- **Database:** 70 forward-only SQL migrations (`database/migrations`). Tenant tables get forced row-level security through `shared.apply_tenant_rls`; stock, journal and audit tables are append-only (`shared.deny_mutation`); journals balance at commit and posting into a locked period fails; the outbox, idempotency records and gapless document numbering are in place. The migration runner checksums applied files.
- **Kernel and packages (`packages/*`):** `kernel` (UUIDv7, exact decimals, `withTenant`, idempotency, outbox/audit writers, error mapping), `db` (migration runner), `auth`, `authz`, `keycloak`, `observability`, `outbox`.
- **Modules (`modules/*`, 16 logical modules M01–M16):** M01 `platform`, M02 `identity`, M03 `org`, M04 `catalogue`, M05 `inventory`, M06 `procurement`, M07 `sales`, M08 `customer`, M09 `credit`, M10 `finance`, M11 `compliance`, M12 `hr`, M13 `reporting`, M14 `comms`, M15 `ai`, M16 `integration`. Implementation depth varies; M14 is a port, message drafts, a queue and a mock sender only. See `docs/PROGRESS.md` and `docs/modules/`.
- **API (`apps/api`):** NestJS HTTP API with OIDC authentication, permission guards, tenant gate, rate limiting and an in-process job scheduler. OpenAPI is served only when `API_DOCS=true`.
- **Worker (`apps/worker`):** relays the transactional outbox to BullMQ.
- **Web (`apps/web`):** a framework-free browser app with a PWA shell, an encrypted offline journal and 23 languages.
- **AI:** governance, forecasting and assistant features run in the API process (`modules/ai`, Anthropic API when configured). `services/ai` is still a **placeholder**: there is no Python service and no retrieval/vector search.
- **Architecture tests:** module DAG, public-port-only imports, no vendor SDKs in modules, kernel purity. They check TypeScript imports only, not SQL; known cross-module SQL reads are listed in `docs/architecture/conformance-register.md`.
- **Not production-grade yet:** real messaging and payment providers (sandbox or mock only), whole-database backup/PITR, multi-instance rate limiting and caches, and the AWS profile in `infra/aws` (labelled TEST).

## Prerequisites

Node.js ≥ 24 (TypeScript runs directly via Node's type stripping), Docker Desktop, Git, Python ≥ 3.11 (AI tier, optional until R7).

## Quick start

```bash
npm install
npm run env:setup      # PostgreSQL, Redis, S3 storage, Keycloak (realm + dev users), Mailpit, Jaeger, dev data, Python venv; ends with the doctor
npm run verify         # typecheck + lint + all tests (integration tests use real PostgreSQL)
npm run evidence       # writes docs/evidence/*.json (input for the Phase 2.6 evidence records)
```

Details, ports, dev users and troubleshooting: [`docs/dev-environment.md`](docs/dev-environment.md).

## Layout

```
packages/kernel     shared kernel (small, framework-free)        packages/db   migration runner
modules/<module>/src/{public,domain,application,infrastructure,api}   one folder per bounded context (public/ is the only importable surface)
database/migrations reviewed SQL (RLS, triggers, constraints)     tests/{unit,architecture,integration}
docs/architecture   module DAG, conformance register               docs/adr   decision records
infra/docker        local stack                                    apps/{api,web,worker} deployables; services/ai is a placeholder
```

## Non-negotiable rules (enforced by tests, not by convention)

1. Every tenant table has `tenant_id`, RLS enabled **and forced**, composite foreign keys; the app role is not a superuser and has no BYPASSRLS.
2. Stock and money ledgers are append-only; journals balance at commit; posting into a locked period fails — all enforced in the database.
3. Mutating commands are idempotent (key row in the same transaction as the effects).
4. Modules import other modules only through their public alias (`#org`, `#inventory`, …) along edges allowed by `docs/architecture/module-dag.json`.
5. Modules never import database drivers or vendor SDKs; they use kernel ports.

## Documentation

The specification pack is committed in this repository under [`AGRO 360 AI/`](<AGRO 360 AI/README.md>). A working copy also exists at `D:\Medhavya Systems\AGRO 360 AI`; as of 2026-11-13 the two differ only in line endings and one extra folder in the working copy (`06_Modules/M15_AI_Intelligence/M15_Game_Changing_AI_Documentation_v1`). It holds the Software Architecture Document V3.0, Architecture Registers, domain specifications (D2701–D3804), use-case specs and the Approval Record. Start with `README.md` in that folder, then `03_Architecture/Software_Architecture_Document_V3.0.docx`.
