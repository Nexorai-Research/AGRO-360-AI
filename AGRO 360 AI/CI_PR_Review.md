# Review: CI pipeline pull request (branch 7-creating-the-ci-for-every-push)

Reviewed commit: `442e5f10740abc17db519c31b8dce4607eef7625` (25 files, +1521/-27). Every changed file was read line by line; line numbers below refer to that commit.

**Result: 1 blocker, 1 high, 15 medium, 18 low, 4 nit.**

## What was verified (actually run)

| Check | Result |
| --- | --- |
| Lint with --max-warnings 0, Prettier check, standards, dependency audit | pass |
| Typecheck, unit tests (this branch) | 77 / 77 |
| AI service ruff + pytest | pass |
| Migrations smoke (apply twice) | pass, 11 migrations |
| Integration, 3 shards with template DB | 55 + 60 + 24 = 139 / 139 |
| Live end-to-end | 56 / 56 |
| NODE_OPTIONS alternative for sharding / JUnit | works (55 test cases in shard 1, JUnit file written) |
| Merge with current origin/main (throw-away worktree) | CONFLICT in package.json; after resolving: lint, format, standards, docs:check, typecheck, unit 79/79, migrations (12), integration 59 + 71 + 33 = 163/163 all pass |

**Not verified (stated plainly)**: execution on GitHub Actions (no `actionlint`/runner available here) and the gitleaks container scan (image not pulled). Findings about those parts are from reading, not running.

## What is good

Small single-purpose scripts that export pure functions and are unit-tested; a gate job that fails on *skipped* and *cancelled* as well as *failed*; least-privilege token and timeouts everywhere; the audit gate never lowers the severity bar and demands written reasons; template-database cloning gave a measured ~2.5x speed-up; real bugs were found by the new tests themselves (invalid YAML step, ignored shard options, catalogue parsing).

## BLOCKER (1)

### Branch conflicts with main
`package.json:54` - Flow

`origin/main` moved on (PR #6, M03 merged) and also adds `docs:progress` / `docs:check` right after `web:dev`. This PR adds six scripts at the same spot, so the merge stops with a conflict in `package.json` and the PR cannot be merged as is.

I merged `origin/main` into this branch in a throw-away worktree, kept both script sets (add a comma after `"e2e:live": "node e2e/run.mjs"`) and re-ran every PR job on the result: lint (0 warnings), format, standards, `docs:check`, typecheck, unit (79/79), migrations smoke (12 migrations), integration in 3 shards (59 + 71 + 33 = 163/163). All green, so only the conflict needs resolving.

## HIGH (1)

### createTemplateDb can drop any database, including the dev database
`tests/helpers/db.ts:33` - Security

The name guard `/^[a-z][a-z0-9_]{2,40}$/` accepts `agro360` (the local dev DB) and `postgres`; line 37 then runs `DROP DATABASE IF EXISTS <name> WITH (FORCE)`. `npm run ci:template-db agro360` or a wrong `PG_TEMPLATE_DB` would wipe the developer database (I checked the regex: `agro360=true postgres=true`; I did not execute the drop).

Require a throw-away prefix and refuse anything else:
```ts
if (!/^agro_(ci|test)_[a-z0-9_]{1,30}$/.test(templateName)) throw new Error(`refusing to (re)create "${templateName}": template databases must be named agro_ci_* or agro_test_*`);
```
The default `agro_ci_template` and `agro_ci_smoke_*` already comply.

## MEDIUM (15)

### PG_TEMPLATE_DB is interpolated into SQL unvalidated, and a stale template is trusted
`tests/helpers/db.ts:59` - Security

Two issues on this line:
1. `TEMPLATE ${template}` takes an environment variable straight into DDL. Validate it with the same guard as `createTemplateDb` (identifier regex + prefix).
2. If a developer exports `PG_TEMPLATE_DB` once and later pulls new migrations, every test file silently runs against the OLD schema and can pass or fail for the wrong reason. After cloning, compare `count(*) FROM public.schema_migrations` with the number of files in `MIGRATIONS_DIR` and throw "template is stale, run npm run ci:template-db" on mismatch (one cheap query per test file).
Also add a test for the template path (invalid name refused, stale template detected); today it is only exercised by CI.

### Expression injection hardening: github.base_ref is interpolated into a shell command
`.github/workflows/ci.yml:53` - Security

`${{ github.base_ref }}` is pasted into the script before the shell runs. Git allows characters such as `;`, `$`, `(` and backticks in branch names, so a crafted base branch name becomes shell code. Pass it through the environment instead:
```yaml
      - run: node scripts/ci/standards.ts --base "origin/$BASE_REF" --commits "origin/$BASE_REF..HEAD"
        env:
          BASE_REF: ${{ github.base_ref }}
```
Also: the spec asks that neither commits **nor PR text** carry AI attribution; only commit messages are checked. Add the PR title/body (again via `env:`, never inline) as an input to `standards.ts`.

### Secret scan: mutable image tag, whole history on every PR, no scheduled run
`.github/workflows/ci.yml:70` - Security

- `ghcr.io/gitleaks/gitleaks:v8.21.2` is a tag; pin the image **digest** (`@sha256:...`) like any supply-chain dependency.
- Scanning the full history on every PR grows linearly with the repo. Scan only `--log-opts="origin/$BASE_REF..HEAD"` on pull requests and the full history on a weekly `schedule:` run.
- Nothing in this workflow runs when no code changes, so a newly published advisory is not noticed until someone opens a PR. Add a weekly `schedule:` trigger for the `security` job.
- The gitleaks step runs before the audit step; if it fails the audit never runs. Use separate jobs or `if: always()` so one run reports both problems.

### Python tooling is unpinned, so CI can break without any code change
`.github/workflows/ci.yml:111` - Quality

`services/ai/requirements*.txt` use `>=` (`ruff>=0.6`, `pytest>=8`, `fastapi>=0.115`). A new ruff release with new default rules will fail unrelated pull requests, and two runs of the same commit can differ. Generate a pinned constraints file (`pip-compile` / `uv pip compile`), install with `-c constraints.txt`, and let Dependabot bump it. The pip cache key (line 110) only sees the loose files.

### cancel-in-progress: false does not queue every merge
`.github/workflows/post-merge-tests.yml:15` - Flow

GitHub keeps at most ONE running and ONE pending run per concurrency group; a newer pending run replaces the older pending one. With rapid merges the middle commits are never tested, which contradicts the comment "the next merge queues behind it". Either scope the group by commit (`post-merge-${{ github.sha }}`, no cancellation) so every merge is tested, or change the comment to say intermediate runs may be skipped.

### Results are only artifacts; silent skips are possible
`.github/workflows/post-merge-tests.yml:51` - Quality

- JUnit files are uploaded but nobody sees them: a failing test is visible only by opening the log. Publish them (for example `dorny/test-reporter`, pinned) or write a table to `$GITHUB_STEP_SUMMARY`.
- `pgbouncer.test.ts` skips itself in CI. A skip is reported as green, and new skips can creep in. Parse the JUnit file and fail if `skipped` exceeds an agreed number (currently 1).
- Shards are file-based and uneven (locally 55 / 60 / 24 tests, 3 shards -> 59 / 71 / 33 after the M03 merge). Fine for now; balance by recorded timings if one shard becomes the long pole.

### Worker readiness is not awaited; failure artifacts skip cancelled runs
`.github/workflows/post-merge-tests.yml:133` - Correctness

Only the API is polled. `e2e/franchise-lifecycle.mjs` assumes the worker is already consuming. Wait for the worker's "listening/started" log line (or a Redis queue check) before running the scripts.
Line 141 uses `if: failure()`; add `|| cancelled()` so a timeout (cancelled job) still uploads `api.log` and `worker.log`, which is when you need them most.

### Wrong advice: a post-merge check cannot be a required status check on a PR
`docs/ci.md:7` - Docs

"Optionally also require `Gate: integration + e2e` on the next pull request" does not work: that job runs after merge on `main`, so a pull request never has it and GitHub would wait forever. Replace with the real options: alert plus a revert/fix policy, or move a fast subset of the integration suite into the PR gate.

### Allowlisting whole files hides future secrets
`.gitleaks.toml:15` - Security

`infra/docker/compose.yml`, `scripts/env/dev-constants.ts`, `.env.example` and `package-lock.json` are skipped completely. A real token added to any of them would never be reported. The two `regexes` above already cover the known dev passwords; keep only the regex allowlist, or use a narrow `[[allowlists]]` with `condition = "AND"` (path + regex). Lock files do not need an allowlist (integrity hashes are not flagged by the default rules). `[allowlist]` is also the deprecated syntax in gitleaks 8.21; prefer `[[allowlists]]`. I could not run the container here, so the first CI run is the real test of these rules.

### Workflow rules are weaker than they sound
`scripts/ci/standards.ts:151` - Security

- "Pinned" accepts `@v4`, a movable tag. For third-party actions require a full commit SHA (with a trailing `# v4.x` comment); Dependabot keeps them current.
- `docker run ghcr.io/...:tag` inside `run:` steps and `services.*.image` (`postgres:16` floats across minor versions) are not checked at all.
- Only top-level `permissions` (line 148) is checked; a job that sets `permissions: write-all` passes.
- Add the classic script-injection rule: fail if `${{ github.event.pull_request.title|body|head_ref }}` or `github.base_ref` appears inside a `run:` string (this PR's own ci.yml:53 would have been caught).

### Hard-coded permission domains will reject valid codes from new modules
`scripts/ci/standards.ts:76` - Architecture

`(platform|identity|org|catalogue|inventory|sales|finance)` means a permission that lives only in `packages/authz` (for example `procurement.po.create`) is reported as "unknown" once M06 arrives, even though it is correct. Derive the domains from `docs/architecture/module-dag.json` (`directories`), or accept any `<domain>.<resource>.<verb>` literal in the authz file.

### An infrastructure failure looks like a crash, not like "audit could not run"
`scripts/ci/audit.ts:86` - Correctness

If the registry is unreachable, `npm audit --json` can print nothing or plain text; line 89 then throws an uncaught `SyntaxError` with a stack trace, indistinguishable from a real finding and not retried. Also there is no timeout (a stalled request blocks until the 15 min job limit). Suggested: `timeout: 120_000`, one retry, then print "audit could not run (network)" with exit code 2 so people do not chase a phantom vulnerability. Wrap the `JSON.parse` of the ignore file (line 77) too.

### No request timeout
`e2e/lib.mjs:67` - Quality

`fetch` has no timeout by default. If Keycloak or the API hangs, a script blocks until the 30 minute job timeout and the logs show nothing. Use `signal: AbortSignal.timeout(15_000)` in `api`, `get`, `login`, `refresh` and `keycloakAdmin`. Do the same for `spawnSync` in e2e/run.mjs:14 (`timeout: 300_000`).

### These scripts are destructive; refuse non-local targets
`e2e/lib.mjs:3` - Security

They lock accounts, create and deactivate users, suspend a franchise and change security policy. The only protection is a comment, while the URLs are overridable by `E2E_*` variables. Fail fast unless the host is `localhost`/`127.0.0.1` (or `E2E_ALLOW_REMOTE=1` is set explicitly), so a mistyped variable cannot point them at a shared environment.

### No cleanup: a failure leaves demo-b suspended
`e2e/franchise-lifecycle.mjs:12` - Correctness

The franchise is suspended here and reactivated at line 17-20. If anything throws in between (network error, assertion helper change) the script exits with the franchise still SUSPENDED and every later script (and every later run on a long-lived dev stack) fails for an unrelated reason. Wrap lines 12-22 in `try { ... } finally { reactivate }`.
The fixed `sleep(8000)` (line 13) and `sleep(16000)` (line 21) make the script slow and still racy on a slow runner; poll with the existing `until()` helper (refresh rejected / login works) with a 30 s limit instead. That also removes ~20 s from every run.

## LOW (18)

### npm ci is not needed for the audit job
`.github/workflows/ci.yml:78` - Performance

`scripts/ci/audit.ts` imports only Node built-ins and `npm audit` reads `package-lock.json`, so the `setup-node` cache and `npm ci` (lines 74-78) add 20-40 s for nothing. Keep `setup-node` (for `node`) and drop `npm ci`.
More generally the same install runs in five jobs; consider caching `node_modules` keyed by the lock file, or merging lint/typecheck/unit if wall-clock matters more than separate check names.

### Trigger types
`.github/workflows/ci.yml:8` - Flow

- If the PR's base branch is changed (`edited`), `standards` compares against a different base but the workflow does not re-run.
- A `closed` run shows a column of "skipped" checks on every merged PR. It works, but a tiny separate workflow that only cancels on close would avoid the noise.
- If a merge queue is ever enabled, required checks also need the `merge_group` trigger.
- `env: CI: 'true'` (line 18) is already set by GitHub.

### scripts/ci/run-suite.ts can be replaced by NODE_OPTIONS (verified)
`.github/workflows/post-merge-tests.yml:51` - Simplification

The helper exists because options after the file patterns are ignored by `node --test`. Node also accepts these options from the environment. I ran `NODE_OPTIONS="--test-shard=1/3 --test-reporter=junit --test-reporter-destination=<file>" npm run test:integration` and got exactly the shard-1 file set (55 test cases) plus a JUnit file. So the step can be:
```yaml
        env:
          NODE_OPTIONS: --test-shard=${{ matrix.shard }}/3 --test-reporter=spec --test-reporter-destination=stdout --test-reporter=junit --test-reporter-destination=junit-integration-${{ matrix.shard }}.xml
        run: npm run test:integration
```
That deletes `scripts/ci/run-suite.ts` (44 lines) and `tests/unit/ci-run-suite.test.ts` (35 lines), which parse the npm script string with a regex (fragile: it breaks if someone writes the globs unquoted).

### unit-results repeats the pull-request run and needs seven conditional steps
`.github/workflows/post-merge-tests.yml:68` - Simplification

The matrix with `if: matrix.part == ...` on every step is hard to read; two plain jobs (node-unit, ai-service) are clearer. The unit tests already passed on the PR; unless the merge changed something, rerunning them after merge adds cost but no new signal. Consider having the PR `typecheck-unit` job upload the JUnit file and dropping this job (set `retention-days: 14` on artifacts either way, line 52).

### Notification has no link and no failure emphasis
`.github/workflows/post-merge-tests.yml:184` - Quality

Add the run URL (`${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`) and the commit author/subject to the Slack text; a bare "failure" is not actionable. A broken `main` cannot be blocked by this workflow (it runs after merge), so agree who reverts or fixes and how fast.

### Timings are guesses
`docs/ci.md:29` - Docs

"3-4 min each", "6-8 min" were not measured. Locally an integration shard takes about 20-30 s and the e2e scripts about 2 minutes. Mark the column "estimate - calibrate after the first runs on GitHub" and update it from the real workflow durations. Also document the template-DB pitfall (stale template) and that the PgBouncer test is skipped in CI.

### Malformed catalogue entries are ignored instead of reported
`scripts/ci/standards.ts:70` - Correctness

The catalogue regex only matches lower-case dotted codes, so `('Org.Bad.Code', 'org', ...)` and `('onlyone', 'org', ...)` are not parsed at all (I checked: both return []), and the naming rule on line 79 can only fire for a leading underscore or 5+ segments. The test at ci-standards.test.ts:61-64 even asserts that nothing is reported. Parse every first tuple element of an `INSERT INTO identity.permission` statement and validate it against the naming rule, so mistakes are loud.

### Only literal @RequirePermission arguments are verified
`scripts/ci/standards.ts:82` - Correctness

A constant (`@RequirePermission(PERMS.USER_MANAGE)`), a double-quoted string or a template literal is silently skipped. Make that an explicit error ("pass a string literal") so the check cannot be bypassed by accident. Also consider a check that every controller route has either `@RequirePermission` or `@Public` (default-deny is a documented invariant), and that SYSTEM_ROLES (identity.ts) and the static ROLE_PERMISSIONS map in packages/authz do not drift: the same permission lists are maintained in two places today.

### One git process per migration
`scripts/ci/standards.ts:44` - Performance

`storedWithCr` spawns `git ls-files --eol` for every migration file (12 today, hundreds later). Call it once for `database/migrations` and parse the lines. Also note the order: an unreadable `git` returns `null`, then the working-tree fallback is used, which on a Windows checkout can report CRLF that Git itself does not store (this happened with 0004_finance.sql); the comment on line 25 explains it, but a unit test with a real temporary git repository is missing for that branch.

### Commit-range logic is heavier and less safe than needed
`scripts/ci/standards.ts:202` - Simplification

- `docs/ci-standards.json` is parsed twice (lines 203 and 206); a syntax error throws a raw stack trace.
- `git rev-list <enforceAfter>` lists the entire history into one string (`spawnSync` default maxBuffer is 1 MiB, so a large history fails and the code then silently enforces on everything). Use `git merge-base --is-ancestor <sha> <enforceAfter>` for each commit in the (small) PR range.
- If `enforceAfter` is not a valid commit, `rev-list` fails and the rule silently applies to all commits; report that as a configuration error.
- The attribution regex also matches a human whose name is Claude/Gemini (`Co-authored-by: Claude Dubois`) and any 🤖; acceptable, but say so in the message so people know how to appeal.

### Stale ignore entries and dev-only findings
`scripts/ci/audit.ts:91` - Quality

- An ignore entry that matches no advisory only logs "note:". Emit `::warning::` in CI, and consider failing when it is stale for a long time, otherwise the list silently grows.
- `Date.parse` is lenient about impossible dates (line 47); validate the calendar date explicitly like `isIsoDate` in the org domain.
- The audit includes devDependencies, so a high advisory in a lint tool blocks unrelated PRs. That may be exactly what you want; if not, block on `--omit=dev` and only report dev findings. Write the decision in docs/ci.md.
- Ignores apply to an advisory id for all packages; allow an optional `package` field to scope it.

### Use the smoke database to enforce the multi-tenancy invariant
`scripts/ci/migrations-smoke.ts:19` - Architecture

The job proves migrations apply twice, but the project's central invariant (every tenant table has `tenant_id`, row-level security **enabled and forced**) is not checked mechanically. Right here, with the freshly migrated database, run:
```sql
SELECT n.nspname || '.' || c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'tenant_id' AND NOT a.attisdropped
WHERE c.relkind = 'r' AND NOT (c.relrowsecurity AND c.relforcerowsecurity);
```
and fail if any row is returned (with a small allow-list for global tables such as `platform.tenant`). Cheap, runs in milliseconds, and would catch a forgotten `apply_tenant_rls` in any future migration. Also `createTemplateDb` (line 12) is a misleading name for a smoke database; rename it to `createMigratedDb`.

### Argument handling edge cases
`scripts/ci/run-suite.ts:36` - Quality

`flag()` returns the next token even if it is another option, so `--shard --junit x` sets shard to "--junit". Use `util.parseArgs`. The shard check accepts `5/3` (index larger than total); require `n <= m`. A missing `test:<suite>` script gives an obscure TypeError from `splitScript(undefined)`. (All moot if the NODE_OPTIONS approach in the workflow comment is adopted.)

### A failed login produces confusing follow-up errors
`e2e/lib.mjs:43` - Quality

`login` returns the error body when the password is refused, so callers continue with `access_token === undefined` and send `Authorization: Bearer undefined`; the log then shows 401s far from the cause. Add `mustLogin(username)` that throws "login failed for X: <error_description>", and use it where the test needs a token (the lockout test deliberately uses plain `login`).

### State leaks between runs if the script stops early
`e2e/identity-security.mjs:33` - Correctness

Six wrong passwords lock `a.cashier` (Keycloak lock lasts 15 minutes). Unlock happens only at line 42; if the script dies in between, the next run's "correct password" login fails for 15 minutes. Create a throw-away user for the lockout scenario, or unlock in a `finally`. Same idea in `e2e/identity-ui-api.mjs:46-47`, which leaves the franchise security policy at minLength 10 / history 5 (restore it at the end).

### Test hygiene
`tests/unit/ci-standards.test.ts:21` - Tests

- `mkdtempSync` directories are never removed; use `t.after(() => rmSync(dir, { recursive: true, force: true }))`.
- Fixtures such as `test${'.only'}(...)` (lines 74-75) are written to avoid tripping the rules on this very file. It works but hides intent; an allowlist for `tests/unit/ci-*.test.ts` in the rule, or fixtures stored as `.txt` files, would read better.
- No test covers the real-git path of `storedWithCr` (temp dirs are not repositories). Create a repo with `git init`, commit a CRLF file with `.gitattributes` `eol=lf`, and assert the result.
- No test for `--commits` with an invalid `enforceAfter` sha, nor for a copy status (`C`) in `checkMigrationsAppendOnly`.

### Assertions are coupled to command strings
`tests/unit/ci-workflows.test.ts:56` - Tests

`assert.match(lint, /eslint \. --max-warnings 0/)` and the `JSON.stringify` regex checks (lines 58, 77) fail when the command is moved into an npm script even though the behaviour is unchanged. Assert outcomes where possible (e.g. "a step runs a script whose definition in package.json contains --max-warnings 0") and keep string checks for the few security-critical facts (no `continue-on-error`, no audit level override).

### Script sprawl and a hand-edited lock file
`package.json:59` - Quality

Six new top-level scripts (lint:ci, ci:standards, ci:audit, ci:migrations, ci:template-db, e2e:live) duplicate what `node scripts/ci/<name>.ts` already says in the workflow. Keep only those developers type (`ci:standards`, `e2e:live`). Separately, `js-yaml` was added to `package-lock.json`'s root by hand (it was already in the tree via eslint); `npm ci --dry-run` accepts it, but regenerate with `npm install --package-lock-only` so the lock is produced by npm.

## NIT (4)

### Use the npm script instead of repeating the command
`.github/workflows/ci.yml:34` - Simplification

The same command exists as `npm run lint:ci`; two copies can drift (a test asserts the string, see ci-workflows.test.ts:56). Better still, make the existing `lint` script use `--max-warnings 0` and delete `lint:ci`, so local `npm run verify` and CI cannot disagree.
```
      - run: npm run lint:ci
```

### Hand-rolled argument parsing and one big file
`scripts/ci/standards.ts:231` - Simplification

`arg('--base')` returns the next token even when it is another flag (`--base --commits x`). Use `util.parseArgs`. Longer term, a small rule registry (`{ id: 'STD-003', run }`) would give every problem a stable id, make the rule list in docs/ci.md and the PDF generated rather than hand-written, and let the file be split by concern (repo hygiene / workflows / commits). Today ~240 lines mixes all three.

### Runner excludes helper files by name
`e2e/run.mjs:9` - Simplification

`f !== 'run.mjs' && f !== 'lib.mjs'` breaks as soon as another helper is added. Put specs in `e2e/specs/*.mjs` (or name them `*.e2e.mjs`) and keep `lib.mjs`/`run.mjs` outside the glob. Scripts are independent (different franchises), so they could also run in parallel to save time.

### Temporary conditional can become permanent after the merge
`.github/workflows/ci.yml:56` - Flow

`if: hashFiles('scripts/docs/progress.ts') != ''` exists only because this branch was cut before the progress overview landed. Once main is merged in, drop the condition so a missing generator fails loudly, and add `docs/PROGRESS.md` to `REQUIRED` in scripts/ci/standards.ts:115. Likewise remove the two grandfathered SHAs from docs/ci-standards.json only when you are happy to rewrite history; otherwise leave them (they are harmless).

## How to post these as GitHub comments

This machine has no `gh` CLI and no token, and no pull request exists yet for this branch, so nothing was posted. Once a PR exists:

```
gh api repos/Nexorai-Research/AGRO-360-AI/pulls/<PR number>/reviews --input CI_PR_Review_comments.json
```

The file is a ready-made review (summary + 39 inline comments on commit 442e5f10). If the branch moves, GitHub may reject comments whose lines are no longer in the diff.
