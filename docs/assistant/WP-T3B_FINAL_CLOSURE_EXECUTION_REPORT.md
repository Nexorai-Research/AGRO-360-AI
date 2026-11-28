# WP-T3b: Final Closure Execution Report (2026-11-27)

**Verdict: ENGINEERING COMPLETE, RELEASE NOT AUTHORIZED.** Prompt 03 stays OPEN (it needs human approvals and environment evidence); Prompt 04 was not started. The author of the code also ran the checks: this is not an independent human review.

## 1. Previous claims, revalidated against the current tree

| Claim of the previous report            | Current evidence                                                                                                                      | Result                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `0100` is `bb495a12…` and unchanged     | `sha256sum` 2026-11-27: `bb495a12d5a6dd9cbf300eaaebb9997cec066403519073437b4068b5cfb18314`, 26388 bytes                               | holds                                          |
| `0101` is `6efc1d3b…`, 18184 bytes      | `6efc1d3b38af151bf9146f8eac28f0f535ecde669f3adf1718ee65b4c1867c83`, 18184 bytes                                                       | holds                                          |
| Index still stale                       | `git show :database/migrations/0100_m15_assistant_proposal.sql` is `e099e22efe86669013cfc47fb13ccbf78e6868dc9f9455753b9eaf93af95850a` | holds (N8 open)                                |
| `deploy.sh` no longer migrates or seeds | `tests/unit/deploy-safety.test.ts` (5/5)                                                                                              | holds                                          |
| Compose requires DB passwords           | `docker compose config` fails without them (run in the previous phase)                                                                | holds                                          |
| `seed-dev.ts` refuses on a server       | test B5                                                                                                                               | holds, and now also refuses governed databases |
| Typecheck, ESLint pass                  | re-run: exit 0, exit 0                                                                                                                | holds                                          |
| Unit 644/644                            | re-run: 644/644, exit 0                                                                                                               | holds                                          |
| M15 118/118, API 39/39                  | re-run: 118/118 exit 0; 39/39 exit 0                                                                                                  | holds                                          |
| Controlled migration 7/7                | now 15/15 (7 approved + 6 bypass + 2 collector)                                                                                       | extended                                       |
| Full integration 1137/1140              | now **1145/1148**, same 3 failures                                                                                                    | holds                                          |
| `npm audit` 0                           | re-run: 0 of every severity                                                                                                           | holds                                          |
| Chat writes OFF                         | `.env` has no `ASSISTANT_ALLOW_CHAT_WRITES=true`; code default false                                                                  | holds                                          |
| The plain runner is a manual bypass     | **confirmed, and closed for governed databases** (section 3)                                                                          | fixed with a stated limitation                 |
| EC2 evidence exists                     | **not present** in the repository nor provided                                                                                        | not usable                                     |

## 2. Workstream results

| Workstream                           | Status                                                                                                                                     |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 1 Repository and Git closure         | VERIFIED inventory (72 candidate paths classified); staging plan prepared; **nothing staged** (`…GIT_STAGING_PLAN.md`)                     |
| 2 Manual migration bypass            | IMPLEMENTED and VERIFIED on disposable databases; one architectural limitation documented (T2)                                             |
| 3 R1 security                        | R1 NOT ELIMINATED; monitoring IMPLEMENTED BUT NOT OPERATIONALLY VERIFIED; ADR drafted (`…SECURITY_VERIFICATION.md`)                        |
| 4 Database Owner evidence            | workstation VERIFIED; all else NOT ACCESSIBLE; a tested read-only collector and request package prepared                                   |
| 5 Backup and migration authorization | package prepared (`…MIGRATION_AUTHORIZATION_PACKAGE.md`), blank, NOT AUTHORIZED                                                            |
| 6 SI-04 and legal                    | decision package prepared from what the repository actually holds (`…RELEASE_READINESS_REPORT.md` section 3); nothing decided or scheduled |
| 7 Final testing                      | section 4                                                                                                                                  |
| 8 Adversarial review                 | 17 attack classes, matrix in the security report; automated (A), not human (H)                                                             |
| 9 Acceptance register                | rewritten with A to E sections (`…ACCEPTANCE_AND_BLOCKER_REGISTER.md`)                                                                     |

## 3. The manual-migration bypass: entry points and fix

Every entry point that can change a schema, found by search of `package.json`, `scripts`, `apps`, `modules`, `infra`, `Dockerfile`, CI (no workflows exist) and tests:

| Entry point                                                                 | Before                                               | Now                                                                                                             |
| --------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `infra/aws/deploy.sh`                                                       | ran `seed-dev.ts` (migrations, passwords, demo data) | runs none; read-only status only                                                                                |
| `npm run db:migrate` (`scripts/migrate.ts`)                                 | default superuser login, any host                    | no default login; localhost only; refuses `AGRO_DEPLOY_ENV`; the runner refuses a **governed** database         |
| `seed-dev.ts`, `seed-directory.ts`, `seed-demo.ts`, `seed-observability.ts` | any database that the default login reaches          | refuse governed databases (check before any role or data statement); `seed-dev` also refuses server deployments |
| `packages/db` `migrate()` called directly                                   | unconditional                                        | refuses a governed database                                                                                     |
| `scripts/ci/migrations-smoke.ts`                                            | disposable cluster only (existing guard)             | unchanged                                                                                                       |
| API, worker, Dockerfile, compose                                            | none call a runner                                   | static test B6 freezes the list of callers                                                                      |
| `scripts/ops/migrate-approved.ts`                                           | new                                                  | the only supported way for a persistent database                                                                |

The proof that a database is under the workflow is a **table in the database** (`public.migration_governance`), written by the approved tool in the same transaction as its first batch, not an environment variable. The approved tool checks all twelve required controls: environment name, database name, **login (expectedRole)**, **commit identity** (git: HEAD equals the manifest commit, the migrations directory is clean, each file equals its blob; without git: recorded as NOT VERIFIED and only the checksums bind), exact file names and sha256, unlisted files refused, whole-batch preflight, duplicate prefixes, checksum drift, advisory lock, superuser refused unless written into the manifest, complete evidence (no secrets). Tested on disposable databases: `ops-approved-migrations.test.ts` (7), `ops-migration-bypass.test.ts` (6).

**Remaining limitation (T2):** a persistent database that has not yet been through one approved `--apply` has no marker, so the plain runner can still reach it from the host or through a tunnel. No repository change can fix that without writing to the persistent database. Closing it is an operation per environment (the first approved apply establishes the marker).

## 4. Tests (exact commands and results; environment: disposable PostgreSQL 16.16, `agro360-pgtest`, 127.0.0.1:55433)

| Check                                   | Command                                                                                                          | Exit         | Tests    | Pass              | Fail  | Skip                                                         |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------ | -------- | ----------------- | ----- | ------------------------------------------------------------ |
| Typecheck                               | `npm run typecheck`                                                                                              | 0            | n/a      | n/a               | n/a   | n/a                                                          |
| ESLint                                  | `npx eslint . --max-warnings 0`                                                                                  | 0            | n/a      | n/a               | n/a   | n/a                                                          |
| Prettier                                | `npx prettier --check` on every touched path                                                                     | 1 file warns | n/a      | n/a               | n/a   | n/a                                                          |
| Unit and architecture                   | `npm run test:unit`                                                                                              | 0            | 644      | 644               | 0     | 0                                                            |
| M15 DB and application                  | `node --import ./scripts/dev/register.mjs --test --test-concurrency=1 tests/integration/m15-assistant-*.test.ts` | 0            | 118      | 118               | 0     | 0                                                            |
| Controlled migration, bypass, collector | same runner, `tests/integration/ops-*.test.ts`                                                                   | 0            | 15       | 15                | 0     | 0                                                            |
| Assistant API                           | same runner, `apps/api/test/assistant-*.test.ts`                                                                 | 0            | 39       | 39                | 0     | 0                                                            |
| Deployment static                       | `tests/unit/deploy-safety.test.ts`                                                                               | 0            | 5        | 5                 | 0     | 0                                                            |
| **Full integration**                    | `npm run test:integration`                                                                                       | **1**        | **1148** | **1145**          | **3** | 0                                                            |
| Dependency audit                        | `npm audit --omit=dev --json`                                                                                    | 0            | n/a      | 0 vulnerabilities | n/a   | n/a                                                          |
| Browser / E2E                           | `npm run e2e:live`                                                                                               | **NOT RUN**  |          |                   |       | needs the live stack and the persistent development database |
| Python AI, real Keycloak, load          | n/a                                                                                                              | **NOT RUN**  |          |                   |       | outside WP-T3b                                               |

Prettier's one warning: `apps/api/src/observability.controller.ts`, an untouched file. The full run took 1489 s; `tuple concurrently updated` did not occur.

### The three failing integration tests: reproduced on a clean baseline and on the current tree, and root-caused

Clean baseline: `git archive HEAD` (`ae4c276`) extracted to a temporary directory, `node_modules` linked, the same cluster; 31 tests, the same 3 failed. Current tree: the same 3 failed in the full run.

| Test                                                                                           | Root cause                                                                                                                                                                                                                                                                                                                                                                            | Evidence                                                                                     | Class                                                                           |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `source files are valid JavaScript…` (`tests/integration/web-app.test.ts`)                     | `apps/web/src/pages/report-kit.js:8` is `export { num, qty, rowMatches };`; the test strips only `export function/const/class` before its syntax check, so `export {…}` is a syntax error **in the test's harness**; the source is valid ESM (commit `cc11b50`, M13 reporting)                                                                                                        | failure text "Unexpected token 'export'" at that file                                        | test-harness defect, unrelated                                                  |
| `alerts over HTTP, and the generic CSV export connector…` (`apps/api/test/m16-api.test.ts`)    | the test exports vouchers with the hard-coded range `to: '2027-03-31'`; the connector rejects it today: `VALIDATION_FAILED: to: cannot be in the future` (today is 2026-11-27), so the run status is `UNKNOWN`, not `SUCCEEDED`/`FAILED`                                                                                                                                              | reproduced with a temporary debug copy of the test (removed) printing the connector's answer | date-dependent test, unrelated (passes only after that date: inferred, not run) |
| `cash outlook: payroll shows only with hr.salary.view…` (`apps/api/test/ai-feeds-api.test.ts`) | by source reading: the fixture's latest payroll run is dated 20 days ago (period 2026-11), the expected payroll month is the next one (2026-12) and falls due on 2026-12-31, **34 days** away, outside the 30-day horizon the assertion checks (function `payrollOutflow` in `modules/ai/src/domain/cash-plus.ts`); it holds on days of the month when the due date is within 30 days | source analysis only: **not proven by a time-shifted run**                                   | date-dependent test, unrelated                                                  |

None of them was changed: they belong to other modules, and editing assertions to get green is excluded. They do not touch WP-T3b code.

## 5. Changes in this phase

Modified: `packages/db/src/index.ts` (`assertNotGoverned`, `migrate()` refuses governed databases); `scripts/migrate.ts` (no default login, localhost, refuses deployments); `scripts/env/seed-dev.ts`, `seed-directory.ts`, `seed-demo.ts`, `seed-observability.ts` (governance check); `scripts/ops/migration-control.ts` (`expectedRole`, commit check, governance marker, evidence field); `scripts/ops/migrate-approved.ts` (git-based commit verification, role in dry-run and candidate); `docs/engineering/runbook-backup-restore.md`; `tests/integration/ops-approved-migrations.test.ts` (`expectedRole`). New: `scripts/ops/collect-db-evidence.ts`, `tests/integration/ops-migration-bypass.test.ts`, `tests/integration/ops-evidence-collector.test.ts`, `docs/assistant/evidence/` (two JSON files, no secrets), and the six final reports. `0100` and `0101` were **not** edited in this phase (checksums above).

**Behaviour change developers will notice:** `npm run db:migrate` now needs `PG_URL` (or `PG_DEV_ADMIN_URL`) for a local database; there is no default login any more.

## 6. Safety

- `ASSISTANT_ALLOW_CHAT_WRITES`: OFF.
- Persistent database modifications: **NO** (disposable cluster only for writes; the workstation database received read-only queries from the collector and `--status`).
- Persistent migration applied: **NO**. Production deployment: **NO**. Credentials rotated: **NO**.
- Unapproved files modified: **NO** (section 5 and the staging plan list every path).
- Files staged: **NO** (one entry was already staged before this work). Committed: **NO**. Pushed: **NO**.
- Human approvals fabricated: **NO**.
