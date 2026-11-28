# WP-T3b Prompt 03D: Remediation of the Three Blocking Findings (2026-11-26)

**This report is not an approval and not an authorization.** It records the repair of the three blocking findings of `WP-T3B_PROMPT_03C_PRE_COMMIT_INDEPENDENT_REVIEW.md`. The same assistant wrote the code, the tests and this report; no human reviewer, security approver or database owner has signed anything. Nothing was committed, pushed, fetched, staged or unstaged, nothing was applied to a persistent database, and nothing was deployed.

**Numbering.** The prompt for this work calls the three findings F2 (service mode), F4 (deployment documentation) and F3 (index). The audit report calls them 03C-F2, 03C-F3 and 03C-F1. This report uses the audit's names with the prompt's in brackets. The package's own findings table (its section 7) has separate numbers.

## 1. Baseline Git state (before any edit)

Branch `145-ai-completion-01`, HEAD `ae4c276` (unchanged). Staged: one change, `R100 database/migrations/0099_m15_assistant_proposal.sql -> database/migrations/0100_m15_assistant_proposal.sql`. Unstaged tracked changes: 13 files plus the migration's working-tree text; untracked: 14 entries including `docs/sales/` (two files) and the PyYAML wheel. The index held the first 0099 text (sha256 `e099e22efe86669013cfc47fb13ccbf78e6868dc9f9455753b9eaf93af95850a`); the working tree held `45f8b7e8d5d8b83f31bd07476519457b84b4e33aedc8fab9fd9e4ad7f272e3e0` (15422 bytes). `.tmp-smoke/` (git-ignored) holds many earlier logs, none touched; the repository's own `npm run db:test:up` rewrites only its `disposable-cluster.env` inside it.

## 2. 03C-F2 [F2]: service-mode mutation restrictions: implemented and tested

**The defect (reproduced by the audit probe):** a service expiring another person's proposal could also set `domain_ref`, `failure_code`, `executed_at`, `superseded_by` and an arbitrary `version` in the same statement. The earlier comment and package claimed "exactly two things".

**The rule now in the update trigger `ai.assistant_proposal_guard()`** (working tree; applies only when a service mode is set and the row belongs to someone else):

| Operation     | Eligible                                                                                   | May change                                             | Must stay equal                                                                                                                                         |
| ------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Expire        | state PENDING or APPROVED **and `expires_at <= now()` by the database clock**              | `state` to EXPIRED; `version` to exactly old + 1       | `domain_ref`, `failure_code`, `superseded_by`, `approved_at`, `executed_at`, `redacted_at`, `payload`, `display`; identity columns by the existing rule |
| Redact        | closed state, `redacted_at` not set before and set now, **state unchanged**                | `payload`, `display`, `redacted_at`; `version` old + 1 | `domain_ref`, `failure_code`, `superseded_by`, `approved_at`, `executed_at`; identity and hash by the existing rule                                     |
| anything else | any other transition (approve, execute, fail, cancel, supersede, reopen), any other change | none                                                   | refused with SQLSTATE `23000`                                                                                                                           |

Insert and delete by a service were already refused by the policy and privileges (kept, re-tested). **Events:** a new BEFORE INSERT trigger `ai.assistant_proposal_event_guard()` lets a service write one kind of log row only: event `expire`, from PENDING or APPROVED to EXPIRED, for a proposal that is already EXPIRED; any other event, a missing or closed from-state, a wrong target state, a proposal that is not expired or not visible is refused (`23000`). A service still cannot update or delete log rows (`42501`). The owner's own statements are unchanged (the lifecycle trigger as before); the version rule is deliberately service-only, to keep this task inside its scope.

**Application.** `expireStaleAssistantProposals` now also requires `expires_at <= now()` in its query, so a row the database would refuse (an application clock ahead of the database clock) is skipped, not an error. It already wrote `state` and `version + 1` only.

**Migration comment and package** were corrected: they now describe the exact field sets, not "exactly two things".

**Tests (new file `tests/integration/m15-assistant-proposal-service-mode.test.ts`, 10 tests, all passing)** map to the required list: (1) legitimate expiry, pending and approved; (2) forged `domain_ref`, `failure_code`, `executed_at`, `approved_at`, `superseded_by`, `redacted_at`, payload, display, actor, tenant, id, origin, action, hash, `expires_at`, `created_at`, and arbitrary version (99, +2, unchanged, lowered, no step); (3) a live proposal cannot be expired, even when the application passes a clock an hour ahead; (4) legitimate redaction; (5) ten forged redactions (version, each outcome field, state, identity, hash), redaction of an open proposal, of an already redacted one and without `redacted_at`; (6) no approve, execute, fail, cancel, supersede, reopen, insert or delete; (7) log rules; (8) the application sweep end to end (two expired, one live untouched, versions +1/+1/0, one event each, second run 0); (9) normal person operations (propose, approve, execute with a stub port, cancel, supersede, the owner's own expiry); (10) tenant isolation (a service of another franchise sees nothing and matches no row), person isolation, an unknown service word, nothing bound. Other tests were adapted only where the stricter rule demands it: the sweep tests now create proposals whose time has passed by the database clock; the earlier RLS service test was shortened (its transition checks moved into the new file); function, trigger and rollback-statement counts were updated (six functions, four triggers, eight rollback statements).

**Reversible mutation checks (the migration was copied first and restored byte for byte, `cmp` clean, checksum re-read):** replacing the service rule by the previous weak one made tests 2, 3 and 5 fail; removing the log trigger made test 7 fail.

## 3. 03C-F1 [F3]: index versus working tree: verified and documented, not changed

- **Index version:** `git show :database/migrations/0100_m15_assistant_proposal.sql` has sha256 `e099e22efe86669013cfc47fb13ccbf78e6868dc9f9455753b9eaf93af95850a`, the first 0099 text (no policies, no insert guard, no service rules).
- **Working-tree version:** the hardened text with the F2 rule, `f4f8223c0ce2f3056c62b3f7a3c61612c0aa8cb49980737e5e79d518248b820b`.
- **Authoritative:** the working-tree text is the intended one (it carries the R-A, R-N, R-D hardening and the F2 rule; the index text is the superseded first draft). The decision of record is the session user's, and the independent reviewer must still read it.
- **Filename and numbering:** the file is `0100_m15_assistant_proposal.sql`, the highest migration in the directory; `0098_tax_gst_calculator_permission.sql` precedes it; no duplicate numeric prefix exists locally; `origin/main` (as last fetched, not re-fetched) ends at `0099_identity_username_rule.sql` and has no `0100`.
- **Bytes and line endings:** 19030 bytes, 0 carriage returns (read from the bytes), `git ls-files --eol`: `i/lf w/lf attr/text eol=lf`.
- **The current staged index is unsafe to commit.** `git commit` as it stands would record the first 0099 text under the name `0100` (a 100% rename of the old file), losing every hardening and the F2 fix, with the old checksum. It must be synchronized **after** the independent review of the final working-tree text. No index-changing command was run.
- **Command for a human to run later** (not run here):

```
git add database/migrations/0100_m15_assistant_proposal.sql
git show :database/migrations/0100_m15_assistant_proposal.sql | sha256sum      # must print f4f8223c0ce2f3056c62b3f7a3c61612c0aa8cb49980737e5e79d518248b820b
git diff --cached --stat -- database/migrations                                # must not show a 0-line rename
git diff -- database/migrations/0100_m15_assistant_proposal.sql                # must print nothing afterwards
```

## 4. 03C-F3 [F4]: deployment-order documentation: corrected

The claim "the application must be released with the migration, because the new policies make the old application code see no rows" is **withdrawn**. Evidence: `git grep` at HEAD `ae4c276` and at `origin/main` finds **no caller** of the proposal functions or of the tables under `apps`, `modules`, `packages` or `scripts` outside the module itself and tests; in the working tree the only caller is the new `ai-assistant-writes.controller.ts`. An older application version never touches the tables, so the policies cannot hide anything from it, and an atomic release is not technically required.

Corrected, in `WP-T3B_MIGRATION_0100_AUTHORIZATION_PACKAGE.md` section 11a (and its revision note, sections 1a, 2, 3, 4, 7, 9, 12): the sequence (backup and database-owner authorization; migration only after the required independent approvals; then the application that binds the actor; the switch OFF throughout; verify health, RLS and the recorded checksum; keep chat writes disabled until separate gates), why migration-first (additive, nothing running refers to it; a new instance before the migration refuses propose, approve and execute with the switch OFF, but `get` and `cancel` fail with a database error), the compatibility assumptions, mixed-version and rollback considerations, and why migration authorization stays mandatory (the order is a plan for a future authorized change, not permission to apply). The register carries a matching update. **Nothing was deployed or rehearsed and no production deployment is claimed to be tested.** The audit report keeps its own (already correct) statement as history.

## 5. Migration SHA-256 and size

`database/migrations/0100_m15_assistant_proposal.sql`: sha256 **`f4f8223c0ce2f3056c62b3f7a3c61612c0aa8cb49980737e5e79d518248b820b`**, **19030 bytes**, LF only. Superseded texts: `45f8b7e8…e3e0` (15422 bytes), `e099e22e…5850a`.

## 6. Test results (executed 2026-11-26, disposable PostgreSQL 16 only; the container was removed afterwards)

| Check                                                                                                                                                                                                                      | Result                                                                                                                                          |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`                                                                                                                                                                                                        | exit 0                                                                                                                                          |
| `npx eslint . --max-warnings 0`                                                                                                                                                                                            | exit 0                                                                                                                                          |
| Prettier over `apps/api tests modules packages docs/assistant .env.example`                                                                                                                                                | all my files clean; two pre-existing warnings (`apps/api/src/observability.controller.ts`, `modules/platform/src/application/observability.ts`) |
| Unit suite                                                                                                                                                                                                                 | 639 of 639                                                                                                                                      |
| Related set (14 files: proposal 7, RLS 7, hardening 8, db-review 10, rollback 1, **service-mode 10**, application 10, approval 7, HTTP approval 13 with the F1 matrix, step-up 3, guard, foundation, confirmation, stream) | **99 of 99**                                                                                                                                    |
| Full integration suite (`npm run test:integration`)                                                                                                                                                                        | 1075 tests, **1072 pass, 3 fail**, runner exit 1                                                                                                |
| Mutation checks run in this task (reverted byte for byte)                                                                                                                                                                  | 2 of 2 caught (weak service rule; removed log trigger)                                                                                          |

The three failures are the same three as before (`alerts over HTTP, and the generic CSV export connector …`, `cash outlook: payroll …`, `source files are valid JavaScript …`), which also fail on an untouched checkout of `ae4c276` (shown in an earlier session; not repeated here). Verified in this task through the suites above: actor-level RLS, service-mode restrictions, insert validation, hash verification, pinned `search_path` (six functions), F1 person-scoped idempotency (the HTTP matrix), rollback with data (eight statements) and re-apply, and the existing proposal lifecycle. **Not run:** build, browser and end-to-end tests, the Python AI service tests, real Keycloak, load tests, another PostgreSQL version, any persistent database, a deployment or rollback rehearsal.

## 7. Remaining non-blocking findings (unchanged, not fixed, severities not changed)

From the audit: 03C-F4 Low (the hash function is declared IMMUTABLE but calls the STABLE `to_json`); 03C-F5 Low (SQL and JavaScript order exotic keys differently, the database fails closed; the comment overstated equality); 03C-F6 Low (the controller builds the display before the switch and permission checks); 03C-F7 Low (no size limit on payload or display); 03C-F8 Info (the connection-reuse test asserts no backend pid); 03C-F9 Info (arbitrary SQL as the application role can set the person or service context, and mark a proposal executed); 03C-F10 Info (display content unvalidated beyond the row count); 03C-F11 Info (no lock or statement timeouts configured in the code; no retention job; stored idempotency answers hold personal data). Two small remarks from this task: the redaction rule fixes which columns may move, not which values may be written, because the retention policy is undecided; and the version-step rule is service-only.

## 8. Persistent migration status

**Not applied to any persistent or shared database. Not authorized.** Only throw-away databases created by the test helper were migrated. The repository state is not committed.

## 9. Human approvals still required (none recorded)

An independent database reviewer who did not write the SQL (final working-tree text, after the index is synchronized); the security approver (residual risk of GUC-based person and service context, the service mode as now limited, the non-blocking findings); the database owner (numbering at merge time, backup and rollback plan, deployment order, role ownership in the target); the final migration authorization (the signed block of the package). A re-audit of this remediation, by a human or by a further read-only pass, is also needed before anyone treats the blocking findings as closed.

## 10. Next safe Git commands (listed only, not executed)

1. Read the change: `git diff -- database/migrations/0100_m15_assistant_proposal.sql` (working tree against the stale index).
2. Only after the independent reviewer accepted the working-tree text: the three commands of section 3 (`git add` of that one path, checksum check, stat check).
3. Never use `git add -A` or `git add .`: `docs/sales/` and the PyYAML wheel are untracked user files. Add other files by explicit path, after review, and only on the user's instruction to commit.

## Final verdict

**BLOCKING FINDINGS RESOLVED — READY FOR RE-AUDIT.** One caveat belongs to the verdict: 03C-F1 [F3] is resolved in the sense the task defined (verified, documented, command given, index deliberately untouched); the index remains unsafe to commit until a human synchronizes it. Prompt 03 is not declared complete.
