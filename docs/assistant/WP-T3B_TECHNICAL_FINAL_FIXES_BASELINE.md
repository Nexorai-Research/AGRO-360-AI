# WP-T3b: Technical Final Fixes, Baseline (2026-11-27)

Captured **before any change** of this phase. Read-only git commands only (`git write-tree` writes a tree object to the object store and leaves the index untouched).

| Item                                            | Value                                                                                                                                             |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repository root                                 | `D:/Medhavya Systems/agro360-ai`                                                                                                                  |
| Branch / HEAD                                   | `145-ai-completion-01` / `ae4c276f7ee9349e12abbf50b720fa111d3ac410`                                                                               |
| Staged entries                                  | **75** (`git diff --cached --name-status`), as reported by the staging operation: 74 paths plus the deletion of `0099_m15_assistant_proposal.sql` |
| Staged diff summary                             | 75 files changed, 9705 insertions(+), 241 deletions(-)                                                                                            |
| Staged tree hash                                | `a53c77412ffa64fbd39c20de00ac8d0a1a8ad4e6`                                                                                                        |
| Index fingerprint (sha256 of `git ls-files -s`) | `1b17e75c8ce235f6a9903568e566f045c5494ed72f29ad3f3c585d2f899b5021`                                                                                |
| Unstaged changes to tracked files               | **none** (0 entries)                                                                                                                              |
| Untracked                                       | `docs/sales/`, `pyyaml-6.0.4-cp312-cp312-win_amd64.whl` (both excluded; neither is in the index)                                                  |
| `0100` index / working tree                     | `bb495a12d5a6dd9cbf300eaaebb9997cec066403519073437b4068b5cfb18314` / same                                                                         |
| `0101` index / working tree                     | `6efc1d3b38af151bf9146f8eac28f0f535ecde669f3adf1718ee65b4c1867c83` / same                                                                         |
| Discrepancy from the reported baseline          | **none**                                                                                                                                          |
| `ASSISTANT_ALLOW_CHAT_WRITES`                   | not set in `.env` (OFF; code default false)                                                                                                       |

Rule for this phase: any file changed now gets an **unstaged** change on top of its staged version; nothing new is staged; the staged versions are re-checked at the end against the fingerprint and tree hash above.

## Staged entries at baseline

```
M	.env.example
A	apps/api/src/ai-assistant-writes.controller.ts
M	apps/api/src/app.ts
M	apps/api/src/assistant-core.ts
M	apps/api/src/assistant-orchestrator.ts
M	apps/api/src/config.ts
M	apps/api/src/http.ts
M	apps/api/test/assistant-harness.ts
A	apps/api/test/assistant-stepup.test.ts
A	apps/api/test/assistant-writes-approval-api.test.ts
M	apps/api/test/assistant-writes-guard-api.test.ts
D	database/migrations/0099_m15_assistant_proposal.sql
A	database/migrations/0100_m15_assistant_proposal.sql
A	database/migrations/0101_m15_assistant_write_proposal_lifecycle_hardening.sql
A	docs/assistant/WP-T3B_APPROVAL_REGISTER_AND_TRACEABILITY.md
A	docs/assistant/WP-T3B_COMPLETE_REMEDIATION_EXECUTION_REPORT.md
A	docs/assistant/WP-T3B_DATABASE_OWNER_Q1_Q5_EVIDENCE_REPORT.md
A	docs/assistant/WP-T3B_DEPLOYMENT_SAFETY_REMEDIATION.md
A	docs/assistant/WP-T3B_FINAL_ACCEPTANCE_AND_BLOCKER_REGISTER.md
A	docs/assistant/WP-T3B_FINAL_CLOSURE_EXECUTION_REPORT.md
A	docs/assistant/WP-T3B_FINAL_MIGRATION_AUTHORIZATION_PACKAGE.md
A	docs/assistant/WP-T3B_FINAL_PATH_SPECIFIC_GIT_STAGING_PLAN.md
A	docs/assistant/WP-T3B_FINAL_RELEASE_READINESS_REPORT.md
A	docs/assistant/WP-T3B_FINAL_SECURITY_VERIFICATION.md
A	docs/assistant/WP-T3B_FINAL_TEST_AND_REGRESSION_EVIDENCE.md
A	docs/assistant/WP-T3B_MIGRATION_0100_AUTHORIZATION_PACKAGE.md
A	docs/assistant/WP-T3B_MIGRATION_INTEGRITY_AND_AUTHORIZATION.md
A	docs/assistant/WP-T3B_PROMPT_03C_PRE_COMMIT_INDEPENDENT_REVIEW.md
A	docs/assistant/WP-T3B_PROMPT_03D_BLOCKING_FINDINGS_REMEDIATION.md
A	docs/assistant/WP-T3B_PROMPT_03E_EVENT_AND_REDACTION_REMEDIATION.md
A	docs/assistant/WP-T3B_PROMPT_03G_TABLE_COLLISION_REMEDIATION.md
A	docs/assistant/WP-T3B_PROMPT_03H_INDEPENDENT_REAUDIT.md
A	docs/assistant/WP-T3B_PROMPT_03I_N5_N6_R1_REMEDIATION.md
A	docs/assistant/WP-T3B_PROMPT_03J_INDEPENDENT_REAUDIT.md
A	docs/assistant/WP-T3B_R1_APPROVAL_DECISIONS_ADDENDUM.md
A	docs/assistant/WP-T3B_R1_DECISION_AND_ENVIRONMENT_EVIDENCE_REQUEST.md
A	docs/assistant/WP-T3B_SECURITY_AND_ARCHITECTURE_CLOSURE.md
A	docs/assistant/WP-T3B_SI04_D-T3B-08_DISCREPANCY_RESOLUTION.md
M	docs/assistant/contracts/WP-T3B_CONTRACT_CHANGE_REQUESTS.md
M	docs/assistant/decisions/WP-T3B_OWNER_DECISIONS_2026-11-20.md
A	docs/assistant/evidence/WP-T3B_LOCAL_DEV_EVIDENCE_2026-11-27.json
A	docs/assistant/evidence/WP-T3B_LOCAL_DEV_MIGRATION_STATUS_2026-11-27.json
M	docs/deploy.md
M	docs/engineering/runbook-backup-restore.md
M	infra/aws/compose.yml
M	infra/aws/deploy.sh
M	modules/ai/src/application/assistant-proposals.ts
M	packages/db/src/index.ts
M	scripts/env/seed-demo.ts
M	scripts/env/seed-dev.ts
M	scripts/env/seed-directory.ts
M	scripts/env/seed-observability.ts
M	scripts/migrate.ts
A	scripts/ops/collect-db-evidence.ts
A	scripts/ops/migrate-approved.ts
A	scripts/ops/migration-control.ts
A	tests/helpers/assistant-proposal-0101.ts
A	tests/helpers/assistant-proposal-time.ts
A	tests/integration/m15-assistant-approval.test.ts
A	tests/integration/m15-assistant-proposal-adversarial-0101.test.ts
M	tests/integration/m15-assistant-proposal-app.test.ts
A	tests/integration/m15-assistant-proposal-db-review.test.ts
A	tests/integration/m15-assistant-proposal-event-redaction.test.ts
A	tests/integration/m15-assistant-proposal-hardening.test.ts
A	tests/integration/m15-assistant-proposal-lifecycle-hardening.test.ts
A	tests/integration/m15-assistant-proposal-n5-n6-r1.test.ts
A	tests/integration/m15-assistant-proposal-rls.test.ts
A	tests/integration/m15-assistant-proposal-rollback.test.ts
A	tests/integration/m15-assistant-proposal-service-mode.test.ts
M	tests/integration/m15-assistant-proposal.test.ts
A	tests/integration/m15-assistant-write-proposal-names.test.ts
A	tests/integration/ops-approved-migrations.test.ts
A	tests/integration/ops-evidence-collector.test.ts
A	tests/integration/ops-migration-bypass.test.ts
A	tests/unit/deploy-safety.test.ts
```
