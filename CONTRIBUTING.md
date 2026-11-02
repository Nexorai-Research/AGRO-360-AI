# Contributing

Short rules that keep the pipeline (docs/ci.md) green. Work in a branch, open a pull request; the check "Gate: unit tests" must pass before merge.

## Tests (enforced by review; the mechanical parts by `npm run ci:standards`)

1. **Every behaviour change ships with a test.** A bug fix ships with a test that was **red before the fix** - prove it once by reverting the fix and watching the test fail.
2. **Pick the right level.**
   - API route or service change -> an integration test (real PostgreSQL) under `tests/integration/` or `apps/api/test/`.
   - UI screen / component -> a test next to the web code; until the browser suite (Playwright) exists, cover the API calls the screen makes in `e2e/`.
   - Pure logic (validators, parsers, domain rules) -> a unit test under `tests/unit/`.
   - A new module -> add `e2e/specs/<module>.mjs` for the live flow and a `docs/modules/Mxx-status.md` tracker.
3. **Unit tests never touch a real service** - no database, Redis, Keycloak or network. The standards job fails a unit test that imports the database helper. Anything that needs a service is an integration or e2e test.
4. **Name test files after the screen or feature they cover** (`identity-security.test.ts`, `org-api.test.ts`), so results can be grouped by feature later.
5. **No `.only`** in committed tests. Skips need a reason string, for example `{ skip: !reachable && 'PgBouncer not running' }`.
6. **Locally, run only the test files you touched**, for example `node --import ./scripts/dev/register.mjs --test tests/integration/org.test.ts`. CI runs the rest. Run `npm run verify` before opening the pull request.

## Database changes

- Migrations are forward-only files `database/migrations/NNNN_name.sql`, numbered without gaps, LF line endings. Never edit or rename a migration that has been merged; add a new one (the standards job compares with the base branch).
- Every tenant table has `tenant_id`, composite keys and row-level security (see earlier migrations).

## Permissions

Codes follow `<domain>.<resource>.<verb>`. A route may only require a code that exists in the permission catalogue (a migration) or the platform role map; a system role may only grant catalogue codes.

## Commits and pull requests

- Small, focused commits with a clear message. Do not add AI attribution (no "Co-Authored-By" for assistants, no "generated with" lines) to commit messages or to the pull-request title and description; the standards job checks both.
- Never commit secrets. Local development credentials are throw-away values documented in `infra/docker/compose.yml`.
- Updating documentation is part of the change: status rows in `docs/modules/`, an ADR for a design decision, a conformance-register line for a known gap.

## Security findings

The dependency audit fails on high and critical advisories. If a finding cannot be fixed immediately, add it to `.github/audit-ignore.json` **with a written reason** (and an `until` date when it is temporary). Never lower the severity bar.

A secret-scan false positive (a test value that merely looks like a key) is silenced with one exact line in `.gitleaksignore` (`<commit>:<file>:<rule>:<line>`, copied from the finding) and a comment saying why it is not a secret. Never allowlist a whole file or rule.
