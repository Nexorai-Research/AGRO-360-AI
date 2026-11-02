# CI pipeline

Three workflows. Pull requests get fast, cheap checks (one small database smoke test, everything else database-free); the heavy checks run after a merge to `main`; a weekly run sweeps the whole git history and the dependencies. Toolchain versions come from `.nvmrc` (Node) and `services/ai/pyproject.toml` (Python 3.11, installed against `services/ai/constraints.txt`). Runners are GitHub-hosted (`ubuntu-latest`); PostgreSQL 16 is a service container. Third-party actions are pinned to commit SHAs and the gitleaks image to a digest; `.github/dependabot.yml` proposes updates weekly.

## Branch protection (do this once in GitHub)

Settings -> Branches -> branch protection rule for `main`: require a pull request, require status checks to pass, require the branch to be up to date, and mark **only** `Gate: unit tests` as required (the gate depends on every other pull-request job, so adding more required checks is unnecessary).

The post-merge checks (`Gate: integration + e2e`) run **after** the merge, so a pull request never has them and they cannot be made a required status check. If one goes red, `main` is broken: the Slack message (secret `SLACK_WEBHOOK_URL`) says so, and the agreed response is to fix forward or revert quickly. If that is not acceptable, move the fast part of the integration suite into the pull-request gate.

## Pull requests - `.github/workflows/ci.yml`

| Job                      | What it checks                                                                                                                                                  | Estimate | Reproduce locally                                                                                                                           |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Lint + format            | ESLint with zero warnings (`npm run lint`), Prettier check (never rewrites)                                                                                     | 1 min    | `npm run lint && npm run format:check`                                                                                                      |
| Standards                | rules STD-001..STD-011 below                                                                                                                                    | 0.5 min  | `PR_TITLE=... PR_BODY=... npm run ci:standards -- --base origin/main --commits origin/main..HEAD --pr-text`                                 |
| Security                 | gitleaks over the commits of the pull request; `npm audit` failing on high/critical unless listed with a reason in `.github/audit-ignore.json`                  | 1-2 min  | `npm run ci:audit`; gitleaks: see below                                                                                                     |
| Typecheck + unit tests   | `tsc` for the root and API projects; unit and architecture tests (module boundaries, DAG, domain rules, the CI scripts themselves)                              | 1 min    | `npm run typecheck && npm run test:unit`                                                                                                    |
| AI service               | `ruff` and `pytest` for `services/ai`, installed against the pinned constraints                                                                                 | 1 min    | `pip install -c services/ai/constraints.txt -r services/ai/requirements-dev.txt && ruff check services/ai && pytest services/ai/tests`      |
| Migrations apply cleanly | every migration on an empty PostgreSQL, a second run applies nothing, history matches the files, **every table with `tenant_id` has forced row-level security** | 0.5 min  | `PG_ADMIN_URL=postgres://postgres:postgres@localhost:5433/postgres node --import ./scripts/dev/register.mjs scripts/ci/migrations-smoke.ts` |
| **Gate: unit tests**     | fails if any job above failed, was cancelled or was skipped                                                                                                     | seconds  | -                                                                                                                                           |

Behaviour: a new push to a pull request cancels the previous run; closing a pull request cancels its runs (all jobs are skipped for the `closed` event); editing the title or description re-runs the checks (the text is checked for AI attribution). Dependencies install with `npm ci` (frozen lockfile, cached by `package-lock.json`). A secret-scan false positive is allowed only by an exact fingerprint with a written reason in `.gitleaksignore`.

Differences from a "big sharded unit suite": this repository's unit suite is small (about 80 tests, seconds), so it is not sharded. The large suite is the integration suite, which needs PostgreSQL and therefore runs after merge, sharded (below). The one database job on pull requests is the migration smoke test.

Run gitleaks locally (same image as CI): `docker run --rm -v "$PWD:/repo" -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0=/repo ghcr.io/gitleaks/gitleaks:v8.21.2@sha256:0e99e8821643ea5b235718642b93bb32486af9c8162c8b8731f7cbdc951a7f46 detect --source /repo --config /repo/.gitleaks.toml --redact`

### House rules (`scripts/ci/standards.ts`)

| Id      | Rule                                                                                                                                                                                                                                                |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| STD-001 | Migrations are named `NNNN_snake_case.sql`, numbered without gaps, stored with LF line endings (judged by what git stores)                                                                                                                          |
| STD-002 | A migration that is already on the base branch is never edited, renamed or deleted                                                                                                                                                                  |
| STD-003 | Permission codes follow `<domain>.<resource>.<verb>` (domains = the modules of `docs/architecture/module-dag.json`); every route requires a catalogue code and passes it as a string literal                                                        |
| STD-004 | Unit tests (`tests/unit`, `tests/architecture`) touch no real service: no database helper, `pg`/`ioredis`/`bullmq`, or service ports                                                                                                                |
| STD-005 | No `.only` in tests                                                                                                                                                                                                                                 |
| STD-006 | Required files exist (README, CONTRIBUTING, this file, progress overview, module DAG, conformance register, `.nvmrc`, lock file, the workflows, the audit ignore list)                                                                              |
| STD-007 | Workflows: top-level `permissions`, no `write-all`, a timeout on every job, actions pinned to a commit SHA, container images pinned to a digest, no `pull_request_target`, no GitHub context (title, body, branch names) pasted into a shell script |
| STD-008 | No AI attribution in new commit messages (older commits are grandfathered in `docs/ci-standards.json`)                                                                                                                                              |
| STD-009 | No AI attribution in the pull-request title or description                                                                                                                                                                                          |
| STD-010 | `SYSTEM_ROLES` (directory seed) and `ROLE_PERMISSIONS` (token-role fallback) grant the same tenant permissions                                                                                                                                      |
| STD-011 | `docs/ci-standards.json` is valid and its commit reference exists                                                                                                                                                                                   |

## After merge - `.github/workflows/post-merge-tests.yml`

Every merge to `main` gets its own run (concurrency group per commit), so quick successive merges are all tested.

| Job                               | What it runs                                                                                                                                                                                                | Estimate (calibrate after the first runs)  | Reproduce locally                                                                                                                                                    |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Integration (shard 1/3, 2/3, 3/3) | `tests/integration` + `apps/*/test` against real PostgreSQL. Migrations are applied once into a template database; every test file clones it (`PG_TEMPLATE_DB`). JUnit XML, run summary, skip allowance     | measured locally: about 20-30 s per shard  | `node --import ./scripts/dev/register.mjs scripts/ci/template-db.ts` then `PG_TEMPLATE_DB=agro_ci_template NODE_OPTIONS="--test-shard=1/3" npm run test:integration` |
| Unit results (node)               | unit and architecture tests again, with a JUnit report and run summary                                                                                                                                      | seconds                                    | `npm run test:unit`                                                                                                                                                  |
| Unit results (AI service)         | `pytest` with a JUnit report and run summary                                                                                                                                                                | seconds                                    | see the AI service row above                                                                                                                                         |
| End-to-end (live stack)           | PostgreSQL, Redis, Keycloak, Mailpit containers; API and worker processes; `e2e/specs/*.mjs` over HTTP with the dev users (identity, sessions, lockout, invite mail, UI API contract, franchise suspension) | about 2 min of scripts plus Keycloak start | `npm run env:setup`, then `KEYCLOAK_ADMIN_PASSWORD=admin npm run api:dev`, `npm run worker:dev`, `npm run e2e:live`                                                  |
| Gate: integration + e2e           | needs all of the above; an alert, not a merge blocker (see Branch protection)                                                                                                                               | seconds                                    | -                                                                                                                                                                    |
| Notify                            | run summary; Slack message with a link to the run if the secret `SLACK_WEBHOOK_URL` is set                                                                                                                  | seconds                                    | -                                                                                                                                                                    |

Notes:

- **Options travel in `NODE_OPTIONS`.** `node --test` ignores options placed after the file patterns of an npm script, so `npm run test:integration -- --test-shard=1/3` would silently run everything. Setting `NODE_OPTIONS="--test-shard=1/3 --test-reporter=..."` works (checked).
- **Stale template.** A template database made from an older checkout would give every test file the old schema. `createTestDb` compares it with the migrations on disk and fails with "template database ... is stale". Template and smoke databases must be named `agro_ci_*`/`agro_test_*`; anything else is refused before a `DROP DATABASE` can run.
- **Run summary.** `scripts/ci/junit-summary.ts` writes a table (and every failed test name) to the run page, fails when no test ran, and fails when more than the agreed number of tests were skipped. The one allowed skip is `tests/integration/pgbouncer.test.ts`, which needs a PgBouncer container that CI does not start; it runs locally with the compose stack.
- The e2e job is one job, not two shards: starting Keycloak dominates and the scripts together take about two minutes. The scripts refuse non-local targets (`E2E_ALLOW_REMOTE=1` overrides on purpose).

## Weekly - `.github/workflows/security-scheduled.yml`

Mondays 03:17 UTC (and on demand): gitleaks over the **whole** history (all refs) and the dependency audit. Pull requests only scan their own commits and see dependencies as they are that day; this run catches a newly published advisory when nobody has opened a pull request. The audit covers all dependencies, development tools included. Exit code 2 from `scripts/ci/audit.ts` means "the audit could not run" (registry unreachable), which is not a vulnerability.

## Not in the pipeline yet (pending)

- **Browser end-to-end (Playwright)** for the web UI: needs the Playwright dependency and browsers (an install decision) and specs; the API contract the screens rely on is covered by `e2e/specs/identity-ui-api.mjs`.
- **PgBouncer RLS test** in CI (needs a PgBouncer service container; today it is the one allowed skip).
- **Test-report dashboard**: JUnit files are uploaded as artifacts and summarised on the run page; a long-term dashboard is not chosen.
- **Not verifiable on a developer machine:** the GitHub Actions execution itself. The workflows are checked structurally (`tests/unit/ci-workflows.test.ts`, STD-007) and every script they call has been run locally.

## Adding a module

1. Tests next to the code (see CONTRIBUTING.md). 2. `e2e/specs/<module>.mjs` for the live flow (the runner picks up every file in that folder). 3. Tracker `docs/modules/Mxx-status.md`, then `npm run docs:progress`. 4. Nothing to change in the workflows.
