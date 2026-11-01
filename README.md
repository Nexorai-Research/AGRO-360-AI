# agro360-ai

AGRO 360 AI — multi-tenant agro-retail ERP (POS, batch/expiry inventory, procurement, credit, accounting, compliance, AI).
This repository is the **independent implementation** repository. `ganesh-agroshop` is a read-only reference and is never modified.

**Status: R0 walking skeleton (foundation).** Nothing here is production-ready. No formal Phase 2.6 acceptance has been recorded.

## What exists today

| Area                       | State                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database foundation        | 10 reviewed SQL migrations: tenancy + RLS (forced) on every tenant table, outbox, idempotency, append-only audit, org, catalogue, inventory ledger, finance (balanced immutable journals, period lock), sales invoice                                                                                                                                                                                                                                     |
| Kernel (`packages/kernel`) | UUIDv7, exact decimals, `withTenant` unit of work, idempotency guard, outbox + audit writers, error mapping                                                                                                                                                                                                                                                                                                                                               |
| Modules                    | `identity` (M02 slice 1: user directory, roles, permission matrix, branch scope, role limits, approvals; ADR 0004), `platform` (M01 slice 1: franchise registry and lifecycle, plans, subscriptions/entitlements, provisioning port, platform audit, `agro_platform` role; ADR 0003), `org` (gapless numbering), `inventory` (FEFO issue, atomic stock guard, weighted-average receipt), `finance` (PostingPort), `sales` (`finalizeInvoice` golden path) |
| Architecture tests         | Module DAG, public-port-only imports, no vendor SDKs in modules, kernel purity                                                                                                                                                                                                                                                                                                                                                                            |
| Not yet built              | HTTP API (NestJS), authentication/authorisation, web UI, worker/outbox relay, tax engine, credit, AI, offline                                                                                                                                                                                                                                                                                                                                             |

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
infra/docker        local stack                                    apps/*, services/ai   placeholders for deployables
```

## Non-negotiable rules (enforced by tests, not by convention)

1. Every tenant table has `tenant_id`, RLS enabled **and forced**, composite foreign keys; the app role is not a superuser and has no BYPASSRLS.
2. Stock and money ledgers are append-only; journals balance at commit; posting into a locked period fails — all enforced in the database.
3. Mutating commands are idempotent (key row in the same transaction as the effects).
4. Modules import other modules only through their public alias (`#org`, `#inventory`, …) along edges allowed by `docs/architecture/module-dag.json`.
5. Modules never import database drivers or vendor SDKs; they use kernel ports.

## Documentation

The specification pack lives outside this repository (`D:\Medhavya Systems\AGRO 360 AI`): Software Architecture Document V3.0, Architecture Registers, 79 specifications (D2701–D3804), use-case specs, Approval Record. Start with `README.md` in that folder, then `03_Architecture/Software_Architecture_Document_V3.0.docx`.
