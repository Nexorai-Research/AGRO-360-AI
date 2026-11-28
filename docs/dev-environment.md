# Developer environment

Everything needed to start implementing is provisioned by **one command** and verified by a **doctor** that exits non-zero when anything is wrong.

```bash
npm install
npm run env:setup     # containers -> wait healthy -> Keycloak realm/users -> dev DB migrate + seed -> Python venv -> doctor
npm run env:doctor    # re-check at any time (24 checks)
npm run verify        # typecheck + lint + all tests
```

`env:setup` is idempotent: re-running it is always safe.

**Once per developer database (WP-T3b first-apply guard):** `npm run db:migrate` and the seed scripts (`env:seed`, `env:directory`, `env:seed-demo`, `env:seed-observability`) accept only a database that YOU marked as your own developer database; every other database (the EC2 test server, staging, production, a colleague's) is refused even when it is reached as `localhost`. Mark yours once and put the printed token **in the environment of the shell you run the scripts from**. The scripts read environment variables only; they do **not** load `.env` by themselves, so a token that is only written in `.env` is not seen.

```
# bash
PG_URL=postgres://<user>:<password>@localhost:5433/agro360 node scripts/dev/mark-developer-database.ts --database agro360 --i-own-this-database
# prints AGRO_DEV_DB_TOKEN=<32 hex>
export AGRO_DEV_DB_TOKEN=<32 hex> PG_URL=postgres://<user>:<password>@localhost:5433/agro360
npm run db:migrate

# PowerShell
$env:PG_URL='postgres://<user>:<password>@localhost:5433/agro360'
node scripts/dev/mark-developer-database.ts --database agro360 --i-own-this-database
$env:AGRO_DEV_DB_TOKEN='<32 hex>'
npm run db:migrate
```

To keep both values in your git-ignored `.env`, load it yourself (for example add them to your shell profile, or run a script as `node --env-file=.env scripts/migrate.ts`). The seeds use `PG_DEV_ADMIN_URL` for their login, the runner uses `PG_URL` (or `PG_DEV_ADMIN_URL`); both need `AGRO_DEV_DB_TOKEN`. A run that refuses prints `DEVELOPER_DATABASE_UNVERIFIED` or `MIGRATION_GOVERNED` and changes nothing.

Never mark a shared or server database: that is exactly what the guard is there to prevent. Shared and server databases are changed only by `scripts/ops/migrate-approved.ts`.

## Toolchain (what is installed and verified)

| Tool                                  | Version                         | Used for                                                                |
| ------------------------------------- | ------------------------------- | ----------------------------------------------------------------------- |
| Node.js                               | 24 (`.nvmrc`)                   | TypeScript is run directly (native type stripping); `node:test`         |
| npm                                   | 11                              | Package manager (single `package.json`; see ADR 0001)                   |
| TypeScript                            | 5.9                             | `npm run typecheck` (strict, `erasableSyntaxOnly`)                      |
| NestJS                                | 12                              | API tier (decorators compiled by SWC at dev time, see below)            |
| BullMQ + ioredis                      | 6 / 6                           | Queues, outbox relay                                                    |
| jose                                  | 6                               | JWT/JWKS verification for Keycloak tokens                               |
| ESLint / Prettier                     | 10 / 3                          | `npm run lint`, `npm run format:check`                                  |
| Docker Desktop (WSL2)                 | 4.73 / engine 29                | Local services                                                          |
| Python + FastAPI/pydantic/pytest/ruff | 3.12 (venv `services/ai/.venv`) | AI tier toolchain (`npm run test:ai`)                                   |
| Git                                   | 2.49                            | `.gitattributes` forces LF (migration checksums must match on all OSes) |

Not installed on purpose: **Bun** (Technology Spec V2 names it; npm is used for now — ADR 0001, CR-013) and a local **psql** (use `npm run db:psql`, which runs psql inside the database container).

## Services (docker compose, project `agro360`)

| Service               | Host port(s)                 | URL / connection                                          | Notes                                                                   |
| --------------------- | ---------------------------- | --------------------------------------------------------- | ----------------------------------------------------------------------- |
| PostgreSQL 16         | 5433                         | `postgres://postgres:postgres@localhost:5433/agro360`     | App role `agro_app` / `agro_app_dev` (non-superuser, no BYPASSRLS)      |
| PgBouncer 1.26        | 6433                         | `postgres://agro_app:agro_app_dev@localhost:6433/agro360` | Transaction pooling, pool size 2 (spike #21: proves RLS is pool-safe)   |
| Redis 7.4             | 6380                         | `redis://localhost:6380`                                  | Queues, cache, rate limits (never a source of truth)                    |
| S3-compatible storage | 9000                         | `http://localhost:9000` (Adobe S3Mock)                    | Buckets: `agro360-documents`, `agro360-exports`, `agro360-ai-artefacts` |
| Keycloak 26           | 8081                         | `http://localhost:8081` (admin / admin), realm `agro360`  | Single realm, tenant as a claim (ADR-A2)                                |
| Mailpit               | 1025 (SMTP), 8025 (UI)       | `http://localhost:8025`                                   | Catches all outgoing mail in dev                                        |
| Jaeger                | 16686 (UI), 4317/4318 (OTLP) | `http://localhost:16686`                                  | Traces; OTLP HTTP at `http://localhost:4318`                            |

Planned application ports: API `4000`, Web `5173`. Ports 3000 (Grafana) and 9090 (Prometheus) may be used by other local projects, so they are deliberately avoided.

Why S3Mock and not MinIO: MinIO no longer publishes pullable public images. Storage stays provider-neutral (TECH-019). **Limitation:** S3Mock does not enforce request signatures, so signed-URL expiry must be verified against a real S3-compatible provider in staging.

## Identity (Keycloak, dev only)

Password for every dev user: `Agro360#dev`. Access tokens carry `tid` (tenant id), `roles`, `branch_scope`, and `aud` = `agro360-api`.

| User             | Role             | Tenant               |
| ---------------- | ---------------- | -------------------- |
| `platform.admin` | platform_admin   | — (platform)         |
| `a.owner`        | franchise_admin  | demo-a               |
| `a.manager`      | branch_manager   | demo-a (MAIN branch) |
| `a.cashier`      | cashier          | demo-a (MAIN branch) |
| `a.keeper`       | inventory_keeper | demo-a (MAIN branch) |
| `a.accountant`   | accountant       | demo-a               |
| `b.owner`        | franchise_admin  | demo-b               |
| `b.cashier`      | cashier          | demo-b (MAIN branch) |

Token (dev): `POST http://localhost:8081/realms/agro360/protocol/openid-connect/token` with `grant_type=password`, `client_id=agro360-web`, `username`, `password`, `scope=openid`.
**Signed-in sessions (My account) in dev:** the API lists and ends sessions through the Keycloak admin API. Without `KEYCLOAK_ADMIN_PASSWORD` it answers 503 on `/auth/sessions` and My account only says the devices cannot be listed. To see them, start the API with the dev admin password of the compose Keycloak: `KEYCLOAK_ADMIN_PASSWORD=admin npm run api:dev` (PowerShell: `$env:KEYCLOAK_ADMIN_PASSWORD='admin'; npm run api:dev`).

**Dev-only conveniences that must never reach another environment:** the password grant (`directAccessGrantsEnabled`), `http`, simple passwords, admin/admin.

## Dev data

`env:seed` migrates `agro360` and loads two tenants with deterministic ids (`scripts/env/dev-constants.ts`): `demo-a` and `demo-b`, each with a branch, godown, KG unit, one batch-tracked SKU with two batches (50 + 50 units), a 2026-27 invoice series, an open fiscal period and a basic chart of accounts. Tenant ids equal the `tid` claims in the Keycloak users, so API work can use real tokens against real seeded data.

## Running the API and the worker

Decorator code (only `apps/api/**`) goes through an SWC loader; everything else is type-stripped natively by Node.

```bash
npm run api:dev        # http://localhost:4000/api/v1  (docs: /api/docs, OpenAPI: /api/v1/openapi.json)
npm run worker:dev     # outbox relay -> BullMQ queue "domain-events"
npm run e2e:foundation # live proof: Keycloak token -> API, outbox row -> worker -> queue (needs both running)
```

The platform foundation (decisions in `docs/adr/0002-platform-foundation.md`) currently exposes only `GET /health/live`, `GET /health/ready` and `GET /me`. The worker connects as database role `agro_relay` (dev password `agro_relay_dev`, set by `env:seed`).

## Commands

| Command                                                   | Purpose                                                         |
| --------------------------------------------------------- | --------------------------------------------------------------- |
| `npm run env:setup` / `env:doctor`                        | Provision / verify everything                                   |
| `npm run env:up` / `env:down` / `env:reset` / `env:logs`  | Start / stop / stop and DELETE all volumes / tail logs          |
| `npm run api:dev` / `worker:dev` / `e2e:foundation`       | Run the API / the outbox relay / the live foundation proof      |
| `npm run env:keycloak` / `env:seed`                       | Re-run only the Keycloak or the database bootstrap              |
| `npm run db:psql`                                         | psql shell into the dev database                                |
| `npm test` / `test:unit` / `test:integration` / `test:ai` | Test suites (integration uses a throw-away database per file)   |
| `npm run lint` / `format` / `format:check` / `typecheck`  | Static checks                                                   |
| `npm run verify`                                          | typecheck + lint + all tests                                    |
| `npm run evidence`                                        | Writes a machine-readable test-run record under `docs/evidence` |

VS Code: open **this folder** (`agro360-ai`). Recommended extensions are listed in `.vscode/extensions.json`; tasks and debug launch configs are provided.

## Troubleshooting

- **Doctor says Docker is not running:** start Docker Desktop, then `npm run env:setup`.
- **Docker commands hang / "no space left on device":** free disk space; Docker's data disk is a single `docker_data.vhdx`. On the primary development machine it was moved to `D:\Docker\wsl\disk` (a directory junction at `%LOCALAPPDATA%\Docker\wsl\disk`), so do not delete that junction.
- **Integration tests cannot connect / say `REFUSED`:** they no longer run on the dev PostgreSQL (port 5433, database `agro360`): the safety guard refuses it. Start the disposable test cluster with `npm run db:test:up` and follow `docs/qa/disposable-test-database.md`.
- **Keycloak not ready:** the first start takes ~40 s; `env:setup` waits for it.
- **S3 check slow once:** S3Mock initialises lazily on the first request.
