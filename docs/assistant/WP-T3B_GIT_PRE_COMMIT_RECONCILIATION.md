# WP-T3b: Git Pre-Commit Reconciliation (2026-11-27)

**Nothing was staged, committed or pushed by this reconciliation.** The real index was only read; every simulation used a separate, temporary index file (`GIT_INDEX_FILE`) and throw-away exports. The commands in section 5 are for the user to run, or for the assistant to run **only after the user says so**.

## 1. Baseline (preserved)

| Item                                            | Value                                                                                                                                                                   |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Branch / HEAD                                   | `145-ai-completion-01` / `ae4c276f7ee9349e12abbf50b720fa111d3ac410`                                                                                                     |
| Staged entries                                  | **75**, unchanged before and after this reconciliation                                                                                                                  |
| Index fingerprint (sha256 of `git ls-files -s`) | `1b17e75c8ce235f6a9903568e566f045c5494ed72f29ad3f3c585d2f899b5021`                                                                                                      |
| Staged tree (`git write-tree`)                  | `a53c77412ffa64fbd39c20de00ac8d0a1a8ad4e6`                                                                                                                              |
| Frozen migrations, index and working tree       | `0100` `bb495a12d5a6dd9cbf300eaaebb9997cec066403519073437b4068b5cfb18314`; `0101` `6efc1d3b38af151bf9146f8eac28f0f535ecde669f3adf1718ee65b4c1867c83`; identical in both |
| Excluded, untracked, untouched                  | `docs/sales/` (2 files), `pyyaml-6.0.4-cp312-cp312-win_amd64.whl`                                                                                                       |

## 2. The nine files with a staged AND a newer unstaged version

All nine unstaged changes were read line by line; every one is an intended change of the technical-final-fixes phase, nothing else.

| File                                             | Index blob     | Working blob   | Unstaged change | What the newer version adds                                                 |
| ------------------------------------------------ | -------------- | -------------- | --------------- | --------------------------------------------------------------------------- |
| `packages/db/src/index.ts`                       | `4411f9f0bc0f` | `6b0a8f975634` | +27 -0          | `DEVELOPER_DB_MARKER_PREFIX`, `assertDeveloperDatabase` (first-apply guard) |
| `scripts/env/seed-demo.ts`                       | `aceac048e898` | `0220785e9c98` | +2 -2           | governance check replaced by the developer-database check                   |
| `scripts/env/seed-dev.ts`                        | `26245cee1656` | `010e861150ce` | +2 -2           | same                                                                        |
| `scripts/env/seed-directory.ts`                  | `8721e6e2dac0` | `d4171d7ada38` | +2 -2           | same                                                                        |
| `scripts/env/seed-observability.ts`              | `47fcea4675fc` | `9d7af4e122ba` | +2 -2           | same                                                                        |
| `scripts/migrate.ts`                             | `9553ff4c2d8e` | `2be56efbdf6b` | +6 -4           | developer-database check before `migrate()`; header updated                 |
| `scripts/ops/migrate-approved.ts`                | `c55f32fe9fa9` | `4a66da63186e` | +11 -31         | commit-identity check moved to the library (behaviour unchanged)            |
| `scripts/ops/migration-control.ts`               | `95b42cf02d48` | `4342b5be6304` | +30 -0          | `gitCommitCheck(root, manifest)` (testable)                                 |
| `tests/integration/ops-migration-bypass.test.ts` | `c4405ba0aeb7` | `b532b43ec22e` | +5 -1           | the static check names the new guard                                        |

**Decision: the working version of all nine must be committed.** Committing the index as it stands would commit the older guard (governance only) together with tests that expect the newer one.

## 3. Inclusion plan: 89 paths in four commits

Totals: the 75 staged entries (74 paths and the deletion of `0099`), 6 tracked files with unstaged changes only, 7 new files of the last phase, and this report. Every path belongs to exactly one group. Each group carries its own tests, so **every commit builds and passes on its own** (section 4).

### Group 1: feat(ai): WP-T3b server-side approval of assistant writes (migrations 0100, 0101)

| Path                                                                            | State now                                             |
| ------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `.env.example`                                                                  | staged (= working)                                    |
| `apps/api/src/ai-assistant-writes.controller.ts`                                | staged (= working)                                    |
| `apps/api/src/app.ts`                                                           | staged (= working)                                    |
| `apps/api/src/assistant-core.ts`                                                | staged (= working)                                    |
| `apps/api/src/assistant-orchestrator.ts`                                        | staged (= working)                                    |
| `apps/api/src/config.ts`                                                        | staged (= working)                                    |
| `apps/api/src/http.ts`                                                          | staged (= working)                                    |
| `apps/api/src/main.ts`                                                          | tracked, unstaged change                              |
| `apps/api/test/assistant-harness.ts`                                            | staged (= working)                                    |
| `apps/api/test/assistant-stepup.test.ts`                                        | staged (= working)                                    |
| `apps/api/test/assistant-writes-approval-api.test.ts`                           | staged (= working)                                    |
| `apps/api/test/assistant-writes-guard-api.test.ts`                              | staged (= working)                                    |
| `database/migrations/0099_m15_assistant_proposal.sql`                           | staged (= working)                                    |
| `database/migrations/0100_m15_assistant_proposal.sql`                           | staged (= working)                                    |
| `database/migrations/0101_m15_assistant_write_proposal_lifecycle_hardening.sql` | staged (= working)                                    |
| `modules/ai/src/application/assistant-integrity.ts`                             | new, untracked                                        |
| `modules/ai/src/application/assistant-proposals.ts`                             | staged (= working)                                    |
| `modules/ai/src/public/index.ts`                                                | tracked, unstaged change                              |
| `packages/db/src/index.ts`                                                      | staged + newer unstaged change (working version wins) |
| `tests/helpers/assistant-proposal-0101.ts`                                      | staged (= working)                                    |
| `tests/helpers/assistant-proposal-time.ts`                                      | staged (= working)                                    |
| `tests/integration/m15-assistant-approval.test.ts`                              | staged (= working)                                    |
| `tests/integration/m15-assistant-proposal-adversarial-0101.test.ts`             | staged (= working)                                    |
| `tests/integration/m15-assistant-proposal-app.test.ts`                          | staged (= working)                                    |
| `tests/integration/m15-assistant-proposal-db-review.test.ts`                    | staged (= working)                                    |
| `tests/integration/m15-assistant-proposal-event-redaction.test.ts`              | staged (= working)                                    |
| `tests/integration/m15-assistant-proposal-hardening.test.ts`                    | staged (= working)                                    |
| `tests/integration/m15-assistant-proposal-lifecycle-hardening.test.ts`          | staged (= working)                                    |
| `tests/integration/m15-assistant-proposal-monitoring.test.ts`                   | new, untracked                                        |
| `tests/integration/m15-assistant-proposal-n5-n6-r1.test.ts`                     | staged (= working)                                    |
| `tests/integration/m15-assistant-proposal-rls.test.ts`                          | staged (= working)                                    |
| `tests/integration/m15-assistant-proposal-rollback.test.ts`                     | staged (= working)                                    |
| `tests/integration/m15-assistant-proposal-service-mode.test.ts`                 | staged (= working)                                    |
| `tests/integration/m15-assistant-proposal.test.ts`                              | staged (= working)                                    |
| `tests/integration/m15-assistant-write-proposal-names.test.ts`                  | staged (= working)                                    |

### Group 2: feat(ops): approved migration workflow, first-apply guard and deployment safety

| Path                                                | State now                                             |
| --------------------------------------------------- | ----------------------------------------------------- |
| `docs/deploy.md`                                    | staged (= working)                                    |
| `docs/dev-environment.md`                           | tracked, unstaged change                              |
| `docs/engineering/runbook-backup-restore.md`        | staged (= working)                                    |
| `infra/aws/compose.yml`                             | staged (= working)                                    |
| `infra/aws/deploy.sh`                               | staged (= working)                                    |
| `scripts/dev/mark-developer-database.ts`            | new, untracked                                        |
| `scripts/env/seed-demo.ts`                          | staged + newer unstaged change (working version wins) |
| `scripts/env/seed-dev.ts`                           | staged + newer unstaged change (working version wins) |
| `scripts/env/seed-directory.ts`                     | staged + newer unstaged change (working version wins) |
| `scripts/env/seed-observability.ts`                 | staged + newer unstaged change (working version wins) |
| `scripts/migrate.ts`                                | staged + newer unstaged change (working version wins) |
| `scripts/ops/collect-db-evidence.ts`                | staged (= working)                                    |
| `scripts/ops/migrate-approved.ts`                   | staged + newer unstaged change (working version wins) |
| `scripts/ops/migration-control.ts`                  | staged + newer unstaged change (working version wins) |
| `tests/integration/ops-approved-migrations.test.ts` | staged (= working)                                    |
| `tests/integration/ops-evidence-collector.test.ts`  | staged (= working)                                    |
| `tests/integration/ops-first-apply-guard.test.ts`   | new, untracked                                        |
| `tests/integration/ops-migration-bypass.test.ts`    | staged + newer unstaged change (working version wins) |
| `tests/unit/deploy-safety.test.ts`                  | staged (= working)                                    |

### Group 3: test: make three date- and harness-dependent tests deterministic

| Path                                         | State now                |
| -------------------------------------------- | ------------------------ |
| `apps/api/test/ai-feeds-api.test.ts`         | tracked, unstaged change |
| `apps/api/test/m16-api.test.ts`              | tracked, unstaged change |
| `tests/integration/web-app.test.ts`          | tracked, unstaged change |
| `tests/unit/ai-cash-payroll-horizon.test.ts` | new, untracked           |

### Group 4: docs(assistant): WP-T3b Prompt 03 reports, decisions and evidence

| Path                                                                        | State now          |
| --------------------------------------------------------------------------- | ------------------ |
| `docs/assistant/WP-T3B_APPROVAL_REGISTER_AND_TRACEABILITY.md`               | staged (= working) |
| `docs/assistant/WP-T3B_COMPLETE_REMEDIATION_EXECUTION_REPORT.md`            | staged (= working) |
| `docs/assistant/WP-T3B_DATABASE_OWNER_Q1_Q5_EVIDENCE_REPORT.md`             | staged (= working) |
| `docs/assistant/WP-T3B_DEPLOYMENT_SAFETY_REMEDIATION.md`                    | staged (= working) |
| `docs/assistant/WP-T3B_FINAL_ACCEPTANCE_AND_BLOCKER_REGISTER.md`            | staged (= working) |
| `docs/assistant/WP-T3B_FINAL_CLOSURE_EXECUTION_REPORT.md`                   | staged (= working) |
| `docs/assistant/WP-T3B_FINAL_MIGRATION_AUTHORIZATION_PACKAGE.md`            | staged (= working) |
| `docs/assistant/WP-T3B_FINAL_PATH_SPECIFIC_GIT_STAGING_PLAN.md`             | staged (= working) |
| `docs/assistant/WP-T3B_FINAL_RELEASE_READINESS_REPORT.md`                   | staged (= working) |
| `docs/assistant/WP-T3B_FINAL_SECURITY_VERIFICATION.md`                      | staged (= working) |
| `docs/assistant/WP-T3B_FINAL_TEST_AND_REGRESSION_EVIDENCE.md`               | staged (= working) |
| `docs/assistant/WP-T3B_GIT_PRE_COMMIT_RECONCILIATION.md`                    | new, untracked     |
| `docs/assistant/WP-T3B_MIGRATION_0100_AUTHORIZATION_PACKAGE.md`             | staged (= working) |
| `docs/assistant/WP-T3B_MIGRATION_INTEGRITY_AND_AUTHORIZATION.md`            | staged (= working) |
| `docs/assistant/WP-T3B_PROMPT_03C_PRE_COMMIT_INDEPENDENT_REVIEW.md`         | staged (= working) |
| `docs/assistant/WP-T3B_PROMPT_03D_BLOCKING_FINDINGS_REMEDIATION.md`         | staged (= working) |
| `docs/assistant/WP-T3B_PROMPT_03E_EVENT_AND_REDACTION_REMEDIATION.md`       | staged (= working) |
| `docs/assistant/WP-T3B_PROMPT_03G_TABLE_COLLISION_REMEDIATION.md`           | staged (= working) |
| `docs/assistant/WP-T3B_PROMPT_03H_INDEPENDENT_REAUDIT.md`                   | staged (= working) |
| `docs/assistant/WP-T3B_PROMPT_03I_N5_N6_R1_REMEDIATION.md`                  | staged (= working) |
| `docs/assistant/WP-T3B_PROMPT_03J_INDEPENDENT_REAUDIT.md`                   | staged (= working) |
| `docs/assistant/WP-T3B_R1_APPROVAL_DECISIONS_ADDENDUM.md`                   | staged (= working) |
| `docs/assistant/WP-T3B_R1_DECISION_AND_ENVIRONMENT_EVIDENCE_REQUEST.md`     | staged (= working) |
| `docs/assistant/WP-T3B_SECURITY_AND_ARCHITECTURE_CLOSURE.md`                | staged (= working) |
| `docs/assistant/WP-T3B_SI04_D-T3B-08_DISCREPANCY_RESOLUTION.md`             | staged (= working) |
| `docs/assistant/WP-T3B_TECHNICAL_FINAL_FIXES_BASELINE.md`                   | new, untracked     |
| `docs/assistant/WP-T3B_TECHNICAL_FINAL_FIXES_REPORT.md`                     | new, untracked     |
| `docs/assistant/contracts/WP-T3B_CONTRACT_CHANGE_REQUESTS.md`               | staged (= working) |
| `docs/assistant/decisions/WP-T3B_OWNER_DECISIONS_2026-11-20.md`             | staged (= working) |
| `docs/assistant/evidence/WP-T3B_LOCAL_DEV_EVIDENCE_2026-11-27.json`         | staged (= working) |
| `docs/assistant/evidence/WP-T3B_LOCAL_DEV_MIGRATION_STATUS_2026-11-27.json` | staged (= working) |

## 4. Simulation evidence (temporary index and exports only)

Built from `HEAD` in a temporary index, adding the groups cumulatively from the working tree, exactly as section 5 would commit them; each point exported with `git archive` and tested (the database suites on a disposable PostgreSQL 16.16, removed afterwards).

| After   | Tree                                                             | Typecheck            | Unit            | Database / API suites                                                                                              |
| ------- | ---------------------------------------------------------------- | -------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------ |
| Group 1 | `e3004e588f0863d9952c4f2c1cc95cb14679e993`                       | exit 0               | 639/639, exit 0 | M15 + assistant API: 164/164, exit 0                                                                               |
| Group 2 | `bb0c5b6827a768f9758d8dab76b9f5138f8b91d6`                       | exit 0               | 644/644, exit 0 | ops + M15: 148/148, exit 0                                                                                         |
| Group 3 | `59c32448d693aac791ad10e4368b86fc4b284e68`                       | exit 0               | 647/647, exit 0 | equals the working tree's code and tests; full integration on it: 1164/1164, exit 0 (technical-final-fixes report) |
| Group 4 | `703674806e229623d6bc0ccf9f2410c3d5c2e2d0` (without this report) | n/a (documents only) | n/a             | n/a                                                                                                                |

A first grouping (all tests in one later commit) was rejected: its first two commit points failed the typecheck because the HEAD versions of two test files did not match the new code.

Method proven in a throw-away repository: `git commit -m … -- <paths>` commits the **working-tree** content of exactly those paths (including a rename's deletion side and a newly added file) and leaves every other staged entry staged. No `reset`, `restore` or re-staging of the other groups is needed.

## 5. Commands for the user (nothing here has been run)

Before each group: `git diff --cached --name-only | wc -l` and `git status --short` to see the state. A new, untracked file must be added first (git cannot commit an unknown path by pathspec); every other path is committed by pathspec.

**Group 1**

```bash
git add -- "modules/ai/src/application/assistant-integrity.ts" "tests/integration/m15-assistant-proposal-monitoring.test.ts"
git commit -F msg-group1.txt -- \
  ".env.example" \
  "apps/api/src/ai-assistant-writes.controller.ts" \
  "apps/api/src/app.ts" \
  "apps/api/src/assistant-core.ts" \
  "apps/api/src/assistant-orchestrator.ts" \
  "apps/api/src/config.ts" \
  "apps/api/src/http.ts" \
  "apps/api/src/main.ts" \
  "apps/api/test/assistant-harness.ts" \
  "apps/api/test/assistant-stepup.test.ts" \
  "apps/api/test/assistant-writes-approval-api.test.ts" \
  "apps/api/test/assistant-writes-guard-api.test.ts" \
  "database/migrations/0099_m15_assistant_proposal.sql" \
  "database/migrations/0100_m15_assistant_proposal.sql" \
  "database/migrations/0101_m15_assistant_write_proposal_lifecycle_hardening.sql" \
  "modules/ai/src/application/assistant-integrity.ts" \
  "modules/ai/src/application/assistant-proposals.ts" \
  "modules/ai/src/public/index.ts" \
  "packages/db/src/index.ts" \
  "tests/helpers/assistant-proposal-0101.ts" \
  "tests/helpers/assistant-proposal-time.ts" \
  "tests/integration/m15-assistant-approval.test.ts" \
  "tests/integration/m15-assistant-proposal-adversarial-0101.test.ts" \
  "tests/integration/m15-assistant-proposal-app.test.ts" \
  "tests/integration/m15-assistant-proposal-db-review.test.ts" \
  "tests/integration/m15-assistant-proposal-event-redaction.test.ts" \
  "tests/integration/m15-assistant-proposal-hardening.test.ts" \
  "tests/integration/m15-assistant-proposal-lifecycle-hardening.test.ts" \
  "tests/integration/m15-assistant-proposal-monitoring.test.ts" \
  "tests/integration/m15-assistant-proposal-n5-n6-r1.test.ts" \
  "tests/integration/m15-assistant-proposal-rls.test.ts" \
  "tests/integration/m15-assistant-proposal-rollback.test.ts" \
  "tests/integration/m15-assistant-proposal-service-mode.test.ts" \
  "tests/integration/m15-assistant-proposal.test.ts" \
  "tests/integration/m15-assistant-write-proposal-names.test.ts"
```

`msg-group1.txt`:

```
feat(ai): WP-T3b server-side approval of assistant writes (migrations 0100, 0101)

Proposal tables ai.assistant_write_proposal and ai.assistant_write_proposal_event (0100, renamed from the
first 0099 text) and the forward lifecycle hardening 0101: every log kind validated, expiry and
execution judged by the real clock, closed proposals frozen, EXECUTED needs execute_ok at commit,
legacy forged rows stop the migration. Application lifecycle with a paged sweep, the approval API
and step-up, the governed-database and developer-database guards in packages/db, and the integrity
check that turns EXECUTED without execute_ok into a CRITICAL finding. With their database and API tests.

ASSISTANT_ALLOW_CHAT_WRITES stays off by default. No migration is applied by this commit.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

**Group 2**

```bash
git add -- "scripts/dev/mark-developer-database.ts" "tests/integration/ops-first-apply-guard.test.ts"
git commit -F msg-group2.txt -- \
  "docs/deploy.md" \
  "docs/dev-environment.md" \
  "docs/engineering/runbook-backup-restore.md" \
  "infra/aws/compose.yml" \
  "infra/aws/deploy.sh" \
  "scripts/dev/mark-developer-database.ts" \
  "scripts/env/seed-demo.ts" \
  "scripts/env/seed-dev.ts" \
  "scripts/env/seed-directory.ts" \
  "scripts/env/seed-observability.ts" \
  "scripts/migrate.ts" \
  "scripts/ops/collect-db-evidence.ts" \
  "scripts/ops/migrate-approved.ts" \
  "scripts/ops/migration-control.ts" \
  "tests/integration/ops-approved-migrations.test.ts" \
  "tests/integration/ops-evidence-collector.test.ts" \
  "tests/integration/ops-first-apply-guard.test.ts" \
  "tests/integration/ops-migration-bypass.test.ts" \
  "tests/unit/deploy-safety.test.ts"
```

`msg-group2.txt`:

```
feat(ops): approved migration workflow, first-apply guard and deployment safety

deploy.sh no longer migrates, seeds or sets database passwords; it only reads the migration status.
The server compose file takes every database password from the server .env. scripts/ops/migrate-approved.ts
applies only a signed-off manifest in one transaction (environment, database, role, commit identity,
checksums, preflight, lock, evidence) and marks the database as governed. The development runner and
seeds accept only a database the developer marked as their own (deny by default, localhost is not proof).
Read-only evidence collector for the Database Owner. With the tests of all of it.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

**Group 3**

```bash
git add -- "tests/unit/ai-cash-payroll-horizon.test.ts"
git commit -F msg-group3.txt -- \
  "apps/api/test/ai-feeds-api.test.ts" \
  "apps/api/test/m16-api.test.ts" \
  "tests/integration/web-app.test.ts" \
  "tests/unit/ai-cash-payroll-horizon.test.ts"
```

`msg-group3.txt`:

```
test: make three date- and harness-dependent tests deterministic

web-app: the syntax check now strips export lists (report-kit.js uses one) and still fails real syntax
errors. m16: the voucher export range is relative to today (a fixed 2027-03-31 end date is refused as
future). ai-feeds: the payroll fixture uses last month, so the payment is always inside the 30-day
horizon; a unit test proves the old fixture failed on days 21 to 30. No assertion was weakened.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

**Group 4**

```bash
git add -- "docs/assistant/WP-T3B_GIT_PRE_COMMIT_RECONCILIATION.md" "docs/assistant/WP-T3B_TECHNICAL_FINAL_FIXES_BASELINE.md" "docs/assistant/WP-T3B_TECHNICAL_FINAL_FIXES_REPORT.md"
git commit -F msg-group4.txt -- \
  "docs/assistant/WP-T3B_APPROVAL_REGISTER_AND_TRACEABILITY.md" \
  "docs/assistant/WP-T3B_COMPLETE_REMEDIATION_EXECUTION_REPORT.md" \
  "docs/assistant/WP-T3B_DATABASE_OWNER_Q1_Q5_EVIDENCE_REPORT.md" \
  "docs/assistant/WP-T3B_DEPLOYMENT_SAFETY_REMEDIATION.md" \
  "docs/assistant/WP-T3B_FINAL_ACCEPTANCE_AND_BLOCKER_REGISTER.md" \
  "docs/assistant/WP-T3B_FINAL_CLOSURE_EXECUTION_REPORT.md" \
  "docs/assistant/WP-T3B_FINAL_MIGRATION_AUTHORIZATION_PACKAGE.md" \
  "docs/assistant/WP-T3B_FINAL_PATH_SPECIFIC_GIT_STAGING_PLAN.md" \
  "docs/assistant/WP-T3B_FINAL_RELEASE_READINESS_REPORT.md" \
  "docs/assistant/WP-T3B_FINAL_SECURITY_VERIFICATION.md" \
  "docs/assistant/WP-T3B_FINAL_TEST_AND_REGRESSION_EVIDENCE.md" \
  "docs/assistant/WP-T3B_GIT_PRE_COMMIT_RECONCILIATION.md" \
  "docs/assistant/WP-T3B_MIGRATION_0100_AUTHORIZATION_PACKAGE.md" \
  "docs/assistant/WP-T3B_MIGRATION_INTEGRITY_AND_AUTHORIZATION.md" \
  "docs/assistant/WP-T3B_PROMPT_03C_PRE_COMMIT_INDEPENDENT_REVIEW.md" \
  "docs/assistant/WP-T3B_PROMPT_03D_BLOCKING_FINDINGS_REMEDIATION.md" \
  "docs/assistant/WP-T3B_PROMPT_03E_EVENT_AND_REDACTION_REMEDIATION.md" \
  "docs/assistant/WP-T3B_PROMPT_03G_TABLE_COLLISION_REMEDIATION.md" \
  "docs/assistant/WP-T3B_PROMPT_03H_INDEPENDENT_REAUDIT.md" \
  "docs/assistant/WP-T3B_PROMPT_03I_N5_N6_R1_REMEDIATION.md" \
  "docs/assistant/WP-T3B_PROMPT_03J_INDEPENDENT_REAUDIT.md" \
  "docs/assistant/WP-T3B_R1_APPROVAL_DECISIONS_ADDENDUM.md" \
  "docs/assistant/WP-T3B_R1_DECISION_AND_ENVIRONMENT_EVIDENCE_REQUEST.md" \
  "docs/assistant/WP-T3B_SECURITY_AND_ARCHITECTURE_CLOSURE.md" \
  "docs/assistant/WP-T3B_SI04_D-T3B-08_DISCREPANCY_RESOLUTION.md" \
  "docs/assistant/WP-T3B_TECHNICAL_FINAL_FIXES_BASELINE.md" \
  "docs/assistant/WP-T3B_TECHNICAL_FINAL_FIXES_REPORT.md" \
  "docs/assistant/contracts/WP-T3B_CONTRACT_CHANGE_REQUESTS.md" \
  "docs/assistant/decisions/WP-T3B_OWNER_DECISIONS_2026-11-20.md" \
  "docs/assistant/evidence/WP-T3B_LOCAL_DEV_EVIDENCE_2026-11-27.json" \
  "docs/assistant/evidence/WP-T3B_LOCAL_DEV_MIGRATION_STATUS_2026-11-27.json"
```

`msg-group4.txt`:

```
docs(assistant): WP-T3b Prompt 03 reports, decisions and evidence

Audit and remediation reports 03C to 03J, the closure, security, migration authorization, release
readiness and staging reports, the R1 decision addendum (decisions as reported, risk owner unreconciled),
the SI-04 / D-T3b-08 ruling, the Database Owner evidence request and the read-only workstation evidence.
Nothing here is an approval: every approval block is blank.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
```

After group 1, verify the frozen migrations in the commit: `git show HEAD:database/migrations/0100_m15_assistant_proposal.sql | sha256sum` prints `bb495a12d5a6dd9cbf300eaaebb9997cec066403519073437b4068b5cfb18314`; the same for `0101` prints `6efc1d3b38af151bf9146f8eac28f0f535ecde669f3adf1718ee65b4c1867c83`; `git show --stat HEAD` lists `0099` as deleted.

After group 4: `git diff --cached --name-only` is empty, `git status --short` shows only `docs/sales/` and the wheel, and `git log --oneline -4` shows the four commits. Then run `npm run typecheck`, `npm run test:unit` and, on a disposable cluster, `npm run test:integration` on the committed tree.

## 6. What the commits do NOT mean

No push, merge or pull request is part of this plan. A commit or a merge is **not** migration authorization (the Database Owner block in `WP-T3B_FINAL_MIGRATION_AUTHORIZATION_PACKAGE.md` is blank), not a security approval and not a release. `ASSISTANT_ALLOW_CHAT_WRITES` stays OFF. Prompt 03 stays OPEN; Prompt 04 is not started.

## 7. Notes for the reviewer before committing

- Approver names supplied by the user (Suraj Todkari, Jaykumar Kedar) appear "as reported" in four reports of group 4; they will be in the repository history.
- `docs/assistant/evidence/*.json` describe the author's workstation database (role names, versions, checksums; no secrets).
- Group 3 changes three tests that belong to other modules (M13 web, M15 feeds, M16); their owners may prefer to review it separately. It touches no production code.
- `npm run db:migrate` and the seeds will refuse a developer's database until it is marked once (`docs/dev-environment.md`); developers should be told when group 2 lands.

## 8. Execution conditions set by the user (2026-11-27) and their state

No commit is made until the condition of its group is met. Status of each:

| Group               | Condition                                         | State                                                                 | What the reviewer or decider needs                                                                                                                                   |
| ------------------- | ------------------------------------------------- | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 `feat(ai)`        | technical review                                  | **AWAITING REVIEW**                                                   | the 35 paths of group 1; the review points of `WP-T3B_FINAL_SECURITY_VERIFICATION.md` section 3 and `WP-T3B_TECHNICAL_FINAL_FIXES_REPORT.md` sections C and D        |
| 2 `feat(ops)`       | developer-database marking documentation verified | **VERIFIED by the assistant, awaiting the user's acceptance** (below) | `docs/dev-environment.md` lines 14 onwards; `scripts/dev/mark-developer-database.ts`                                                                                 |
| 3 `test`            | review by the owners of the related modules       | **AWAITING REVIEW** (M13 web, M15 feeds, M16)                         | the 4 paths of group 3 and section E of the technical-fixes report                                                                                                   |
| 4 `docs(assistant)` | decision on name attribution                      | **AWAITING DECISION**                                                 | the four reports that carry the two approver names "as reported"; options: keep them, replace them by roles before committing, or keep group 4 out of the repository |

**Group 2 documentation verification (done):** the documented command matches the tool's flags; the whole flow was run on a throw-away database of the disposable cluster: marking printed a 32-hex token; with the token only written in an env file and not exported, `npm run db:migrate` was refused (`DEVELOPER_DATABASE_UNVERIFIED`); with the token exported, `npm run db:migrate` applied all 100 files; `node --env-file=<file> scripts/migrate.ts` then reported nothing pending. **Defect found and fixed:** the guide and the tool's own message told developers to keep the token in `.env`, but no script of the repository loads `.env` by itself, so a token kept only there is not seen. Both texts now say so and show bash and PowerShell commands (`docs/dev-environment.md`, `scripts/dev/mark-developer-database.ts`; working-tree changes, nothing staged). After these text-only changes the group 2 commit point was simulated again: typecheck exit 0, unit 644/644. Tree hashes in section 4 are the current ones.

**Per-commit verification (the user's precaution):** a read-only verifier (kept outside the repository, in the assistant's scratch directory) is run after every commit with the commit's number. It checks: HEAD's parent is the previously verified HEAD; the subject and the attribution line; the number of commits since the baseline; the commit contains **exactly** the group's paths; the remaining staged, unstaged and untracked sets are exactly what the plan leaves; `0100` and `0101` match their checksums in the working tree and in HEAD; `0099` is gone from HEAD; `docs/sales/` and the wheel are not in HEAD; chat writes are not switched on; nothing is on an upstream. Any mismatch prints `STOP` and exits 1, and execution stops there. Checked now: step 0 (baseline) OK; asking for step 1 before any commit gives `STOP` with 11 mismatches, as it should.

> **Update 2026-11-27 (master completion phase):** group 4 now has **32** paths: `docs/assistant/WP-T3B_MASTER_COMPLETION_REPORT.md` was added. Its group-4 command must include that path in both the `git add` and the `git commit -- …` lists. `contracts/WP-T3B_CONTRACT_CHANGE_REQUESTS.md` received an appended note (working version is committed). See `WP-T3B_MASTER_COMPLETION_REPORT.md` section 8.
