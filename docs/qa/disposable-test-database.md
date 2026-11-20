# Disposable test database: how tests reach PostgreSQL safely

Status: WP-01 (Phase 0 of the remediation programme). Owner-approved specification: Prompt 05B, report `WP01_DISPOSABLE_DATABASE_SAFETY_SPECIFICATION`.

## Why this exists

PostgreSQL roles are **cluster-global**. The test helper and the migrations create or alter the roles `agro_app`, `agro_relay` and `agro_platform` for every database of the server. A check of the database _name_ cannot make a run safe, so every test-side entry point now goes through one guard, `scripts/ci/disposable-cluster.ts`, which refuses (fail closed) unless the target is positively identified as a disposable test cluster. Only a closed set of typed operations can then run; callers never pass SQL.

## What the guard checks (before the first privileged statement of a process)

| #   | Control                                                                                                                                                                                              |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P1  | `AGRO_TEST_DB_CONFIRM=disposable-cluster-roles-may-be-reset` (exact sentence)                                                                                                                        |
| P2  | host is `localhost`, `127.0.0.1` or `::1` (nothing else, also not the name of a CI service container: the CI service port is published to the runner and used as `localhost`)                        |
| P3  | every resolved address is loopback                                                                                                                                                                   |
| P4  | one naming policy for throw-away databases: `agro_ci_*`, `agro_test_*`, `agro_upg_*` (`scripts/ci/db-names.ts`)                                                                                      |
| P5  | the database `agro_disposable_marker` exists                                                                                                                                                         |
| P6  | its comment equals `AGRO_TEST_CLUSTER_TOKEN` (32 hex characters, generated when the cluster is started)                                                                                              |
| P7  | **empty-cluster rule**: no database other than `postgres`, `template0`, `template1`, the marker and throw-away names. A cluster holding `agro360`, a staging or a production database is refused     |
| P8  | host, database and user must not look like prod/production/stage/staging/uat/live/cloud targets (defence in depth)                                                                                   |
| P9  | login roles ⊆ {`postgres`, `agro_app`, `agro_relay`, `agro_platform`}; exactly one superuser (`postgres`)                                                                                            |
| P10 | one structured `[disposable-cluster-preflight]` record is printed (host, port, version, marker, token verdict, database and role inventory, verdict, reason); any failed or slow probe means REFUSED |
| PV  | PostgreSQL major version 16 (the version of the CI service container and of `db:test:up`); anything else is refused before any inventory is read                                                     |
| PR  | the connecting session is the superuser `postgres` (`current_user` and `is_superuser`); anything else is refused before the inventories are read                                                     |

Teardown, and replacing a template, can drop **only databases that the current process created** (N14). Ownership is recorded in memory when this process's own `CREATE DATABASE` succeeds, together with the database's identity (its OID), and both are re-checked immediately before every drop. Consequences: a template made by an earlier process, a crashed process or another job is never replaced or dropped; a stale template is replaced by creating one under a **new `agro_ci_*` name** (then set `PG_TEMPLATE_DB` to it) or by recreating the disposable cluster (`npm run db:test:down` then `db:test:up`).

### One policy for local and CI

The guard has **no CI mode**. It never looks at CI variables, the runner or the build environment: `CI=true` or any other variable changes nothing (static tests reject direct reads of CI or runner variables and any environment access in these sources outside a short allow-list; this is a text-level safeguard, not a proof, so changes to `scripts/ci/**` and `.github/**` need human review). The confirmation (P1), marker (P5) and token (P6) are always required. The guard only **verifies** evidence; it never creates it.

Who creates the evidence:

- **Locally:** `npm run db:test:up` (below).
- **A CI runner (no pipeline exists in this repository any more):** the script `scripts/ci/disposable-bootstrap.ts` is kept and can create the evidence on a brand-new disposable cluster if a pipeline is ever added again; the confirmation sentence would be set as a literal in the job environment. The bootstrap:
  1. runs the guard's own read-only checks (confirmation, loopback host, PostgreSQL 16, inventories);
  2. requires a pristine cluster (only `postgres`, `template0`, `template1`; no `agro_*` role; exactly one superuser `postgres`; no marker) and a writable `GITHUB_ENV`, before it changes anything;
  3. generates a fresh 128-bit token and prints `::add-mask::<token>` before anything else can print it;
  4. creates `agro_disposable_marker`, sets its comment to the token and reads it back (three fixed statements, no general SQL);
  5. only then exports `AGRO_TEST_CLUSTER_TOKEN` to the job environment.
     On any failure nothing is exported, a marker this process created is removed again, and the job stops (the later steps are not conditional). A second bootstrap on the same cluster, or one that loses a race, is refused and leaves the other marker alone. The token lives for one job, is never committed, and is not written to logs, JUnit files or artifacts (only the JUnit XML is uploaded).

**What the token is.** An identity marker, not a confidentiality secret: the marker's comment is readable by every role that can connect to the cluster, a failing `COMMENT` statement could appear with its text in the PostgreSQL server log (not uploaded by the workflows), and every later step and test process of the job inherits the variable. Its value is that a dev, shared or staging cluster has no matching marker.

**Trust boundary.** The marker and token defend against wrong-target mistakes. They do **not** stop code that already holds PostgreSQL superuser credentials (it could create its own marker). That risk is controlled by reviewing changes to `scripts/ci/**` (CODEOWNERS is a separate, pending work package).

## Local use

```
npm run db:test:up      # one PostgreSQL 16 container "agro360-pgtest", data on tmpfs, 127.0.0.1:55433 only, marker + token created
# the command prints the three variables to set (also written to .tmp-smoke/disposable-cluster.env, which is git-ignored)
npm run test:integration
npm run db:test:down    # removes that container only (name and label agro360.disposable=true must both match)
```

PowerShell: `$env:PG_ADMIN_URL='postgres://postgres:postgres@127.0.0.1:55433/postgres'; $env:AGRO_TEST_DB_CONFIRM='disposable-cluster-roles-may-be-reset'; $env:AGRO_TEST_CLUSTER_TOKEN='<printed token>'`.

## Never

- Point `PG_ADMIN_URL` at the development database (port 5433, compose service `db`), a shared server, staging or production. The guard will refuse it; do not work around it by creating a marker on a shared server.
- Run `npm run env:*` against the test cluster, or the test suite against the development stack.
- Stop or remove containers other than `agro360-pgtest`.

## Troubleshooting

`REFUSED: P1…` set the three variables. `REFUSED: P5/P6` start the cluster with `npm run db:test:up` (a cluster started any other way has no marker). `REFUSED: P7` the cluster contains a non-test database: use a fresh cluster. `REFUSED: PV` the server is not PostgreSQL 16. `REFUSED: P10` the server is not reachable or too slow: start it and retry.

## Known limits

The guard is a safety net, not an authorisation system: it cannot stop a person who deliberately builds a marker on a shared, otherwise empty server. `scripts/env/*` and `scripts/evidence.ts` are development tooling, outside this guard, and still read `PG_ADMIN_URL` (recorded for a later package).
