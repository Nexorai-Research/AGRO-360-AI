# WP-T3b: Technical Final Fixes Report (2026-11-27)

## A. Executive verdict

**TECHNICAL FIXES COMPLETE — GOVERNANCE BLOCKERS OPEN**

All four areas were reproduced, fixed where justified, and verified on a disposable PostgreSQL 16.16: the first-apply bypass is closed for every development entry point (deny by default); the monitoring consumer exists and is tested, but its **operational ownership is pending**; the three integration failures were test defects and are fixed with regression coverage; the full integration suite is **green (1164/1164, exit 0)**. The staged index was preserved byte for byte. The author of the fixes is also their reviewer: no independent human review exists.

Monitoring status, stated separately as required: **MONITORING IMPLEMENTATION PARTIAL — OPERATIONAL OWNERSHIP PENDING.**

## B. Baseline

Recorded before any change in `WP-T3B_TECHNICAL_FINAL_FIXES_BASELINE.md`: branch `145-ai-completion-01`, HEAD `ae4c276f7ee9349e12abbf50b720fa111d3ac410`, **75 staged entries**, staged tree `a53c77412ffa64fbd39c20de00ac8d0a1a8ad4e6`, index fingerprint (sha256 of `git ls-files -s`) `1b17e75c8ce235f6a9903568e566f045c5494ed72f29ad3f3c585d2f899b5021`, no unstaged change, untracked only `docs/sales/` and the PyYAML wheel, `0100` `bb495a12…8314` and `0101` `6efc1d3b…7c83` in index and working tree. No discrepancy from the reported state.

## C. First-apply migration guard

**Finding (reproduced, by source and test):** before this phase, `npm run db:migrate` and the seeds refused a _governed_ database, a remote host and `AGRO_DEPLOY_ENV`, but **accepted any ungoverned database reached as localhost**, which is what a server database looks like from its own host or through a tunnel, and what every persistent database looks like before its first approved apply. Localhost was being used as proof; it is not.

**Entry-point inventory and call graph** (search of `package.json`, `scripts`, `apps`, `modules`, `packages`, `infra`, `Dockerfile`, `e2e`; no CI workflow exists):

| Entry point                                                                          | Call graph                                                                               | Can change schema/data | Guard now                                                                                                                                                     |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run db:migrate` / `node scripts/migrate.ts`                                     | script → `Pool(PG_URL)` → `assertDeveloperDatabase` → `packages/db migrate()`            | schema                 | no default login; localhost; refuses `AGRO_DEPLOY_ENV`; **developer marker + token required**; governed refused                                               |
| `npm run env:seed` / `scripts/env/seed-dev.ts` (also run by `npm run env:setup`)     | script → `Pool(PG.adminUrl)` → `assertDeveloperDatabase` → roles, `migrate()`, demo data | schema, roles, data    | refuses `AGRO_DEPLOY_ENV`; **marker + token** before any role statement                                                                                       |
| `seed-directory.ts`, `seed-demo.ts`, `seed-observability.ts`                         | script → admin pool → `assertDeveloperDatabase` → data                                   | data                   | **marker + token**                                                                                                                                            |
| `scripts/dev/mark-developer-database.ts` (new)                                       | script → `Pool(PG_URL)` → `COMMENT ON DATABASE`                                          | one comment            | no default; localhost; refuses deployment, governed DB, other comment; requires `--database <actual name>` and `--i-own-this-database`                        |
| `scripts/ops/migrate-approved.ts`                                                    | CLI → `migration-control.ts` → one transaction                                           | schema                 | manifest, environment, database, **role**, **git commit identity**, checksums, unlisted files, preflight, lock, superuser policy, evidence, governance marker |
| `scripts/ci/migrations-smoke.ts`, `scripts/ci/template-db.ts`, `tests/helpers/db.ts` | → `getAdminOps()` (disposable-cluster preflight: marker database + token) → `migrate()`  | schema                 | existing disposable-cluster guard                                                                                                                             |
| `scripts/ops/restore-tenant.ts`                                                      | → `--database-url` → restores one franchise's data                                       | data (recovery)        | existing: empty recovery database, refuses production-looking addresses; **not a migration path; out of this scope**                                          |
| `scripts/ops/collect-db-evidence.ts`                                                 | → `BEGIN READ ONLY`                                                                      | none                   | read-only                                                                                                                                                     |
| `infra/aws/deploy.sh`                                                                | no migration or seed (static test)                                                       | none                   | n/a                                                                                                                                                           |
| API (`apps/api/src/main.ts`), worker, Dockerfile, compose                            | no runner call (static test B6)                                                          | none                   | n/a                                                                                                                                                           |

**Fix (deny by default):** `packages/db` `assertDeveloperDatabase(db, AGRO_DEV_DB_TOKEN)`: refuses a governed database, then accepts only a database whose comment is `agro360-developer-database:<token>` with the token the operator holds. The marker is written once by the developer on their own database (new marking tool). An unmarked database, i.e. every server and shared database, is refused even before its first approved apply. No new dependency; `0100`/`0101` untouched. The commit-identity check moved into the library (`gitCommitCheck(root, manifest)`) so that it can be tested against a real repository.

**Tests** (`tests/integration/ops-first-apply-guard.test.ts`, 8, plus the existing 15 ops tests): missing `PG_URL`; no default login; **localhost with no developer identity** (direct script and `npm run db:migrate`, nothing applied); **a fully migrated database without the marker (persistent-like)**; foreign comment; wrong and malformed token; remote URL with a valid token; `AGRO_DEPLOY_ENV` set and unset; direct and package-script invocation; governance marker present (wins even over a valid developer marker) and absent; seeds refuse before touching a role (the `agro_app` password hash is unchanged); marking tool refusals; forged or incomplete approval metadata; a real git repository: verified, another commit, wrong checksum, **unexpected untracked migration file**, **modified uncommitted migration**, no git metadata (recorded as NOT VERIFIED). Modified-after-approval, unlisted file, superuser and non-approved role were already covered (ops tests).

**Remaining limitations (not hidden):** (1) the marker is not a credential: a person with superuser rights can mark a server database deliberately; the guard prevents accidents, not attacks. (2) Persistent-database safety is established **in the repository only**: no server was inspected. (3) `npm run env:setup` on a new machine now stops at the seed step until the developer marks their database (documented in `docs/dev-environment.md`; deliberately not automated, because an automatic mark would also mark a server database reached at localhost:5433). (4) The commit identity of a deployed image without git metadata is NOT VERIFIED; only the file checksums bind it.

## D. Monitoring consumer

| Item             | State                                                                                                                                                                                                                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Detection        | migration `0101`: commit-time refusal (deferred constraint trigger) and view `ai.assistant_write_proposal_executed_without_event` (security_invoker); "matching" = an `execute_ok` row of the same tenant and proposal id; `0101` allows at most one closing event, so duplicates cannot exist                  |
| Consumer (new)   | `modules/ai/src/application/assistant-integrity.ts`: integrity check `ai.assistant_executed_without_execute_ok`, registered in `apps/api/src/main.ts` as `extraChecks` of the **existing** UC-400 integrity run (the documented extension point "checks other modules contribute")                              |
| Schedule         | the existing scheduler job `integrity.check` (per franchise, `apps/api/src/scheduler.ts:95`) and the existing manual run endpoint; **it runs only where the API has `INTEGRATION_SECRET` set (the integration runtime) and the scheduler is on (`CRM_SCHEDULE_MINUTES` > 0)**. No new schedule was invented     |
| Alert mechanism  | an open CRITICAL finding raises the existing `INTEGRITY_CRITICAL` alert of the franchise (`modules/integration/src/application/alerts.ts`); its message text speaks of "books or stock", which is the integration module's generic wording (not changed)                                                        |
| Monitor identity | the job runs as the application role without a person; the check reads in the feature's existing service mode `sweep`, SELECT only, through the view, inside the job's franchise, and puts the previous settings back. A dedicated monitor mode would need a migration change to the frozen functions; not done |
| Privacy          | finding = `assistant proposal <id>` and `executedAt` only (tested: no name, mobile, payload, person or business reference)                                                                                                                                                                                      |
| Ownership        | **none assigned.** No person, on-call route or paging exists; the alert appears in the franchise's in-app alert list. Assigning an owner is a human decision                                                                                                                                                    |

Tests (`tests/integration/m15-assistant-proposal-monitoring.test.ts`, 7): executed with its event; executed without (planted by the table owner of the disposable database with the commit-time check off); unrelated events only; event of another proposal; second `execute_ok` refused; other franchise; non-executed states; event written after the transition; rolled-back transaction; six concurrent executions; hostile actor/service settings before the run (finding still found, settings restored); auto-resolution after the owner records the missing event; the `INTEGRITY_CRITICAL` alert is raised.

## E. The three integration failures

Reproduced before any fix on the current tree (identical to the staged tree, no unstaged change at that moment) and on a clean `git archive` export of HEAD: both 31 tests, 28 pass, **3 fail**, exit 1.

| Test                                                                                        | Root cause                                                                                                                                                                                                         | Class                                                                             | Fix                                                                                                                        | Regression                                                                                                                                                                                        | Result |
| ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| `source files are valid JavaScript…` (`tests/integration/web-app.test.ts`)                  | the test strips module syntax with regexes before compiling each file as a function body; it did not handle export lists; `apps/web/src/pages/report-kit.js:8` `export { num, qty, rowMatches };` is valid ESM     | **test-harness defect** (production unaffected: the browser loads it as a module) | the stripper also removes `export { … }` and `export { … } from '…'` lines; one helper used by the check                   | new test: the stripper removes export lists and **still fails** a real syntax error and an unhandled form (`export default`)                                                                      | pass   |
| `alerts over HTTP, and the generic CSV export connector…` (`apps/api/test/m16-api.test.ts`) | fixed range `to: '2027-03-31'`; the export refuses a `to` later than tomorrow (`modules/finance/src/domain/finance-b.ts:620`); reproduced: the connector answered `VALIDATION_FAILED: to: cannot be in the future` | **test-fixture time dependency**                                                  | range relative to today (`today-30` … `today`); validation unchanged                                                       | added assertion: a range ending in the future is still refused with that message                                                                                                                  | pass   |
| `cash outlook: payroll…` (`apps/api/test/ai-feeds-api.test.ts`)                             | fixture run period "20 days ago": from the 21st that is this month, so the next salary is due at the end of NEXT month (on 2026-11-27: 2026-12-31, 34 days), outside the 30-day horizon the test checks            | **test-fixture time dependency** (proved with fixed dates, no clock)              | the latest run is last month's, so the payment is due at the end of this month (always ≤ 30 days); business rule unchanged | `tests/unit/ai-cash-payroll-horizon.test.ts` (3): the failing day gives 34 days; last month's run is within 30 days on every day of 2026; the old fixture fails exactly on days 21–30 of November | pass   |

No assertion was deleted, skipped or weakened; production code was not changed for any of them.

## F. Verification results (environment: Windows 11, Node 24.19.0, disposable PostgreSQL 16.16 `agro360-pgtest` on 127.0.0.1:55433, identity verified by the repository's preflight; removed afterwards)

| Check                                              | Command                                                                                                           | Exit  | Tests                              | Pass     | Fail  | Skip |
| -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ----- | ---------------------------------- | -------- | ----- | ---- |
| Typecheck                                          | `npm run typecheck`                                                                                               | 0     |                                    |          |       |      |
| ESLint                                             | `npx eslint . --max-warnings 0`                                                                                   | 0     |                                    |          |       |      |
| Unit and architecture                              | `npm run test:unit`                                                                                               | 0     | 647                                | 647      | 0     | 0    |
| First-apply, bypass, approved migration, collector | `node --import ./scripts/dev/register.mjs --test --test-concurrency=1 tests/integration/ops-*.test.ts`            | 0     | 23                                 | 23       | 0     | 0    |
| Monitoring consumer                                | same runner, `tests/integration/m15-assistant-proposal-monitoring.test.ts`                                        | 0     | 7                                  | 7        | 0     | 0    |
| The three formerly failing files                   | same runner, `tests/integration/web-app.test.ts apps/api/test/ai-feeds-api.test.ts apps/api/test/m16-api.test.ts` | 0     | 32                                 | 32       | 0     | 0    |
| **Full integration**                               | `npm run test:integration`                                                                                        | **0** | **1164**                           | **1164** | **0** | 0    |
| Dependency audit                                   | `npm audit --omit=dev --json`                                                                                     | 0     | 0 vulnerabilities (all severities) |          |       |      |

The full integration run includes all WP-T3b database, API, migration-guard, seed-guard and monitoring suites. Not run: browser/E2E (`npm run e2e:live` needs the live stack and the persistent development database), real Keycloak, Python AI service tests, load tests, any persistent or production validation.

## G. Security residuals (retained)

- **R1**: SQL under the application role can still set actor, service and tenant context. Not eliminated.
- **Independent security review**: required, not done (author self-review and automated adversarial tests only).
- **SQL injection review**: repository level only (parameterized queries; interpolated names frozen by a static test); no human review, no SAST tool.
- **Database Owner evidence**: EC2, staging, production, shared/demo, other developers' databases NOT ACCESSIBLE; role layout and credentials unverified.
- **Operational monitoring ownership**: pending (section D).
- **SI-04 retention**: open; the one-year period of D-T3b-08 is a recorded owner input, not an approved or legally approved policy (`WP-T3B_SI04_D-T3B-08_DISCREPANCY_RESOLUTION.md`).
- **Counsel confirmation**: none in the repository.
- **Risk-owner discrepancy**: Suraj Todkari (Security Approver's reply) and Jaykumar Kedar (Product/Platform Owner's reply), as reported; **unresolved**.

## H. Git status

| Item                                     | Before                    | After                       |
| ---------------------------------------- | ------------------------- | --------------------------- |
| Staged entries                           | 75                        | **75, unchanged**           |
| Index fingerprint                        | `1b17e75c…5021`           | `1b17e75c…5021` (identical) |
| Staged tree                              | `a53c7741…d4e6`           | `a53c7741…d4e6` (identical) |
| `0100` / `0101` (index and working tree) | `bb495a12…` / `6efc1d3b…` | unchanged                   |

Files changed in this phase, **none staged**:

- Unstaged change on top of an already staged file (both versions kept): `packages/db/src/index.ts`, `scripts/migrate.ts`, `scripts/env/seed-dev.ts`, `seed-directory.ts`, `seed-demo.ts`, `seed-observability.ts`, `scripts/ops/migrate-approved.ts`, `scripts/ops/migration-control.ts`, `tests/integration/ops-migration-bypass.test.ts`.
- Unstaged change to a tracked, unstaged file: `apps/api/src/main.ts`, `modules/ai/src/public/index.ts`, `apps/api/test/ai-feeds-api.test.ts`, `apps/api/test/m16-api.test.ts`, `tests/integration/web-app.test.ts`, `docs/dev-environment.md`.
- New, untracked: `modules/ai/src/application/assistant-integrity.ts`, `scripts/dev/mark-developer-database.ts`, `tests/integration/ops-first-apply-guard.test.ts`, `tests/integration/m15-assistant-proposal-monitoring.test.ts`, `tests/unit/ai-cash-payroll-horizon.test.ts`, `WP-T3B_TECHNICAL_FINAL_FIXES_BASELINE.md`, this report.
- Excluded and untouched: `docs/sales/`, `pyyaml-6.0.4-cp312-cp312-win_amd64.whl`.

**Important for the next commit:** the index still holds the previous phase's versions of the nine files in the first list. Committing the index as it is would commit the older guard (governance check only) and none of this phase's fixes. To include them, the listed paths must be staged path by path after review.

No commit, push, PR, merge, rebase, reset, restore or checkout was run.

## I. Remaining blockers and owners (roles only; no person assigned without documented approval)

| Blocker                                                                                                                                                           | Role                                                     |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Operational owner and route for the `INTEGRITY_CRITICAL` alert of this check; confirm `INTEGRATION_SECRET` and the scheduler are on where writes would be enabled | Product/Platform Owner                                   |
| Independent security review (code, `0100`, `0101`, tooling)                                                                                                       | Independent Security Approver                            |
| R1 decision provenance and **one** reconciled risk owner                                                                                                          | Independent Security Approver and Product/Platform Owner |
| Q1 to Q5 evidence, role layout, credentials, backup and restore test for EC2 test, staging, production, shared/demo                                               | Database Owner                                           |
| SI-04 retention policy and counsel's position                                                                                                                     | Legal Counsel with the Product owner                     |
| Migration authorization per environment                                                                                                                           | Database Owner                                           |
| Browser/E2E on a disposable full stack                                                                                                                            | Release Authority / QA                                   |
| Release authorization                                                                                                                                             | Release Authority                                        |

## J. Release status

**RELEASE NOT AUTHORIZED**

**ASSISTANT_ALLOW_CHAT_WRITES=OFF**

**PROMPT 03 REMAINS OPEN**

**PROMPT 04 NOT STARTED**

Prompt 03 cannot legitimately close yet: its technical part is done, but its closure criteria include the human and environment items of section I, none of which a repository change can satisfy.
