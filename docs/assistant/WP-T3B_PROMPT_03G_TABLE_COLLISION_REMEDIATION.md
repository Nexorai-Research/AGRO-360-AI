# WP-T3b Prompt 03G: Controlled Table Rename, Collision Elimination and Regression Verification (2026-11-26)

**This report is not an approval and not an authorization.** The same assistant wrote the change, the tests and this report. No independent database reviewer, security approver or database owner has accepted anything. `No persistent database was modified. No migration was applied. No files were staged or committed. ASSISTANT_ALLOW_CHAT_WRITES remains OFF.`

## 1. Executive summary

The WP-T3b proposal tables are renamed so that they can never collide with the separate `ai.assistant_proposal` table (and its primary key and index) that the unmerged branch 92 created in the local persistent development database. New names: **`ai.assistant_write_proposal`** (was `ai.assistant_proposal`) and **`ai.assistant_write_proposal_event`** (was `ai.assistant_proposal_event`). Every other object of the migration carries the same prefix. The migration was edited in place (it is not applied anywhere that is known; section 5), its file name is unchanged, behaviour is unchanged, and the tests were renamed with the objects. New regression tests prove the new names, coexistence with a stand-in for the branch-92 table, and that no WP-T3b source names the old table. Result: 124 of 124 related tests, 639 of 639 unit tests, and 1097 of 1100 in the full integration suite (the same three pre-existing failures).

## 2. The confirmed N3 collision and its evidence

From Prompt 03F (read-only checks, not repeated here): the local development database `agro360-db` (volume `agro360_pgdata`, port 5433) has applied branch 92's migrations `0078` to `0081` on 2026-11-16 and holds a **different** `ai.assistant_proposal` (columns `owner_id, tool, params_hash, status, …`, 0 rows), with its automatically named primary key `assistant_proposal_pkey` and index `assistant_proposal_owner_idx`. WP-T3b's first `CREATE TABLE ai.assistant_proposal` would have failed there (relation exists) and the runner would have stopped all later migrations. Branch 92 is unmerged (2 commits ahead, 113 behind main); its four migration numbers also clash with main's `0078` to `0081`; main uses none of its tables. Re-verified here without any network or database call, from the local refs: branch 92's migrations are `0078_m15_assistant_conversations`, `0079_m15_assistant_proposals_memory`, `0080_m15_usage_detach`, `0081_m15_usage_conversation_index`.

## 3. Dependency inventory and classification (before any edit)

Search of the working tree for the underscore form `assistant_proposal` (file names use hyphens, so they never matched):

| Class                                                           | Files                                                                                                                                                                                                                                                                                 | Action                                                                  |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| **A. WP-T3b objects, must use the new names** (324 occurrences) | `database/migrations/0100_m15_assistant_proposal.sql` (72); `modules/ai/src/application/assistant-proposals.ts` (21: SQL strings, the advisory-lock key, the audit `targetType`); 10 test files (`m15-assistant-*.test.ts` and `apps/api/test/assistant-writes-approval-api.test.ts`) | renamed                                                                 |
| **B. Branch 92 (must stay untouched)**                          | none exists in the working tree; its objects are only in the local `92-…` refs and in the development database                                                                                                                                                                        | untouched; not read from the database in this task                      |
| **C. Historical evidence (must not be rewritten)**              | reports 03C, 03D, 03E, the 2026-11-25 addendum and baseline verification, the design document, the approved text of ACR-016, the decisions record; the old names inside them describe the state of their day                                                                          | left as written; a dated note was added where a current reader needs it |
| **D. Names that are not table references**                      | the migration **file name** `0100_m15_assistant_proposal.sql` (also the `schema_migrations` version string); hyphenated file and path names; the domain and controller files (they contain no SQL object names)                                                                       | not renamed (see section 5)                                             |

Current documents that name the objects (the authorization package, the register) were updated; the old name remains only where it is a file name, the branch-92 finding, or the explicit collision explanation.

## 4. Old and new names

| Object kind              | Old                                                                                                                | New                                                                    |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| Tables                   | `ai.assistant_proposal`, `ai.assistant_proposal_event`                                                             | `ai.assistant_write_proposal`, `ai.assistant_write_proposal_event`     |
| Primary keys (automatic) | `assistant_proposal_pkey`, `assistant_proposal_event_pkey`                                                         | `assistant_write_proposal_pkey`, `assistant_write_proposal_event_pkey` |
| Indexes, constraint      | `assistant_proposal_one_open`, `_expiry_idx`, `_retention_idx`, `_event_idx`, `_event_one_expire`, `_lifetime_cap` | the same suffixes with the prefix `assistant_write_proposal`           |
| Seven functions          | `ai.assistant_proposal_actor/service/hash/redacted_payload/insert_guard/guard/event_guard`                         | `ai.assistant_write_proposal_…` (same suffixes)                        |
| Four triggers            | `assistant_proposal_insert_guard/guard/event_guard/event_immutable`                                                | `assistant_write_proposal_…` (same suffixes)                           |
| Application-side labels  | lock key `ai.assistant_proposal:`; audit `target_type` `ai.assistant_proposal`                                     | `ai.assistant_write_proposal:`; `ai.assistant_write_proposal`          |

The longest new identifier is 41 characters (limit 63). The settings `app.actor_id` and `app.assistant_service`, the audit action names (`ai.assistant.propose`, …), the idempotency scopes and every policy name are unchanged. The old primary-key name `assistant_proposal_pkey`, which would have clashed, no longer exists in our migration.

## 5. Migration strategy and rationale

- **Edit in place, keep the file name.** The migration is not applied to the local development database (03F: none of `0088`, `0099`, `0100` is there), is not on `origin/main`, and the only deployment history visible (10 workflow runs, all from `main`) predates it. The runner would refuse a changed applied file, so this is only legitimate while nothing persistent holds it; **the EC2 test server and other developers' databases were not verified** (section 11). If any of them held the migration, the correct step would be a new forward migration, and the stop condition of this task would have applied.
- **File name kept** (`0100_m15_assistant_proposal.sql`). Renaming the file would change the tracked path and the `schema_migrations` version, and would leave the index and the working tree on different paths. Nothing needs it: the file name collides with nothing. It is checked against every locally known ref: no `0100` exists on `main`, on this branch's history, on branch 92, on branch 107 or elsewhere; the other `m15_assistant` files are `0088_m15_assistant_proposal.sql` (branch 107, PR #110), `0078_m15_assistant_conversations.sql` and `0079_m15_assistant_proposals_memory.sql` (branch 92): different names.
- **Not a blind replace.** The replacement was limited to files proven to belong to WP-T3b (inventory above), with the file name protected; afterwards a search of those files finds no old prefix, and a test enforces it.
- **Why a new forward migration was not needed:** there is no known application of the migration, and a forward "rename" migration would leave the old names in the history of every fresh environment.

## 6. Exact files changed in this task

Edited: `database/migrations/0100_m15_assistant_proposal.sql` (names, a naming comment); `modules/ai/src/application/assistant-proposals.ts` (names in SQL strings, lock key, audit label); the tests `tests/integration/m15-assistant-proposal.test.ts`, `-app`, `-db-review`, `-event-redaction`, `-hardening`, `-rls`, `-rollback`, `-service-mode`, `m15-assistant-approval.test.ts`, `apps/api/test/assistant-writes-approval-api.test.ts` (names only; counts and assertions unchanged); docs `WP-T3B_MIGRATION_0100_AUTHORIZATION_PACKAGE.md`, `WP-T3B_APPROVAL_REGISTER_AND_TRACEABILITY.md`, `contracts/WP-T3B_CONTRACT_CHANGE_REQUESTS.md` (a dated note; the approved text kept). Created: `tests/integration/m15-assistant-write-proposal-names.test.ts` and this report. Not changed: the domain file, the controller, the kernel, any other module, `.env.example`, any permission or seed, the historical reports, any file of branch 92.

## 7. N1 and N2 preservation evidence

The rename is a pure change of identifiers: the same 21 N1/N2 tests (`m15-assistant-proposal-event-redaction.test.ts`) pass under the new names, and so do the service-mode (10), actor and tenant policy (7), hardening (8), database-review (10), rollback and re-apply (1), core SQL (7), application (10) and approval (7) tests, the HTTP suites (13 with the person-scoped idempotency matrix, 3 step-up, and the guard, foundation, confirmation and stream suites). Protected behaviour covered there: the event contract (actor NULL, no failure code, fixed job correlation id, database time, real previous state from `approved_at`), the unique expiry event, the deterministic redaction (five personal keys removed, empty display, database time, no invented values), the approval-time invariant, database-clock expiry, transaction-local actor binding with connection reuse, the service mode's exact limits, insert-time validation and the canonical hash, the pinned `search_path` (seven functions), and the nine-statement rollback. No assertion was weakened.

## 8. New regression tests (`tests/integration/m15-assistant-write-proposal-names.test.ts`, 4 of 4 pass)

1. A fresh disposable database has the new tables, keys, indexes, seven functions and four triggers, every relation of the feature carries the new prefix, and `ai.assistant_proposal` does not exist.
2. A stand-in for the branch-92 table (same table name, same automatically named primary key, same index name `assistant_proposal_owner_idx`, two rows, **no privilege for the application role**) is created; the WP-T3b migration is rolled back and applied again with it present: no name clash. The whole lifecycle then runs as the application role (propose, supersede, approve, execute, cancel, expire sweep, redaction, read). The stand-in is byte-for-byte the same afterwards, and no statement failed on its missing privilege, so nothing of WP-T3b touched it.
3. The log lives in the dedicated event table (at least eight log rows written by the lifecycle, all five lifecycle events present); the only foreign key of the log points at the new proposal table; the old event table does not exist.
4. No WP-T3b source (migration, application, domain, controller, every test file of the feature) contains the old prefix (the migration file name aside), and every table in the application's SQL is one of the two new tables.

Two reversible mutation checks (files copied first, restored with `cmp`, checksum re-read): one application query sent back to the old table name made the static test fail; one WP-T3b index given the branch-92 index name made the migration clash and failed all four tests. Both caught.

## 9. Test commands and observed results (2026-11-26, disposable PostgreSQL 16 only)

**Target verification before any test:** the cluster is the container `agro360-pgtest` (127.0.0.1:55433, `tmpfs` data directory, label `agro360.disposable=true`, no volume), started by hand with the repository's own container arguments; `PG_ADMIN_URL` pointed at `127.0.0.1:55433`; the repository's disposable-cluster guard (marker database and token) accepted it. The persistent `agro360-db` listens on 5433 with the volume `agro360_pgdata`, and **no connection to it was made in this task**. `.tmp-smoke/disposable-cluster.env` is unchanged (`dc3f725748be1603`). The container was removed afterwards; `agro360-db` is still running.

| Command                                                                                                                              | Result                                                                                                       |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `npm run typecheck`                                                                                                                  | exit 0                                                                                                       |
| `npx eslint . --max-warnings 0`                                                                                                      | exit 0                                                                                                       |
| `npx prettier --check apps/api tests modules packages docs/assistant .env.example`                                                   | my files clean; the two pre-existing warnings (`observability.controller.ts`, `platform/…/observability.ts`) |
| `npm run test:unit`                                                                                                                  | 639 tests, 639 pass                                                                                          |
| `node --import ./scripts/dev/register.mjs --test --test-concurrency=1 …` over 16 files (the 15 related files and the new names test) | **124 tests, 124 pass, 0 fail**                                                                              |
| `npm run test:integration` (full)                                                                                                    | 1100 tests, **1097 pass, 3 fail**, runner exit 1                                                             |

The three failures are the same three as in every earlier run (`alerts over HTTP, and the generic CSV export connector …`, `cash outlook: payroll …`, `source files are valid JavaScript …`), shown earlier to fail on an untouched checkout of `ae4c276`; not repeated here. **Not run:** build, browser or end-to-end tests, the Python AI tests, real Keycloak, load tests, any persistent database, any deployment or rollback rehearsal.

## 10. Checksums and Git state

| Item                                   | Value                                                                                                                                         |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Prompt 03E recorded checksum (history) | `ee03562243e3b0b0ea9b9ec94554fc2bc877d4e54c89e36612ec251751d98b61`, 23325 bytes; verified equal to the working tree at the start of this task |
| **New working-tree checksum**          | **`d0f161de4b2bdeaff9ee6490a35f731a799bd254a4e89a02d3af98e185259c86`**, **24034 bytes**, LF only (0 carriage returns)                         |
| **Git index checksum**                 | `e099e22efe86669013cfc47fb13ccbf78e6868dc9f9455753b9eaf93af95850a`, 7494 bytes: **still the first 0099 text; not synchronized**               |

Branch `145-ai-completion-01`, HEAD `ae4c276`. Staged: only `R100 database/migrations/0099_m15_assistant_proposal.sql -> database/migrations/0100_m15_assistant_proposal.sql` (old text). Unstaged tracked: 14 files. Untracked: 19 before this report was written, including `docs/sales/` (two files) and the PyYAML wheel, untouched. No staging, unstaging, stash, reset, fetch, commit or network write happened. The index is unsafe to commit until a human synchronizes it after review (procedure unchanged: `git add database/migrations/0100_m15_assistant_proposal.sql`, then check that `git show :database/migrations/0100_m15_assistant_proposal.sql | sha256sum` prints the new checksum above and that `git diff` of that path is empty; never `git add -A` or `git add .`).

## 11. Persistent database non-modification and remaining environment verification

No persistent database was connected to or modified; no migration was applied; no `db:migrate`, `env:seed` or `env:reset` was run. **Still unverified** (not visible from the repository): the EC2 test server's database and other developers' databases. The query to run in each is in the package (section 11b). The local development database remains as it was: it holds the branch-92 tables, and running `db:migrate` or `env:seed` on this branch there would now meet no relation of the same name (the `ai` relations listed in 03F, namely branch 92's tables, keys and indexes, none starting with `assistant_write_proposal`), but **that was not tested against the real database and must not be done as part of this task**; whether and when to do it is the database owner's decision.

## 12. PR #110

PR #110 (open, head `107-wp-t3b-implementation-kickoff-readiness`, base `main`) carries the older `0088_m15_assistant_proposal.sql` (byte-identical to the first text still in the git index). Merged as it stands it would add a second `0088` prefix next to main's `0088_m04_…` and create the old `ai.assistant_proposal`, which collides with branch 92's table. It was not touched, queried or changed in this task. It is an external coordination item: **not to be merged in its reported form without independent review**; disposition (close, update or supersede by this work) is the owner's.

## 13. Residual risks and unresolved decisions

Unchanged and open: retention period, the job that applies it, SI-04 and the counsel document; the independent database review, the security approval, the database owner's approval and the migration authorization; git index synchronization; the EC2 and other developers' databases; PR #110's disposition; the non-blocking findings (hash function volatility label, exotic key order, controller display read before the checks, no size limits, no backend-pid assertion, the setting-based actor and service context). New to note: the rename removes the name collision for any environment that never had branch 92, but it does not reconcile the two branches: branch 92 still has to be renumbered before it can merge, and the design and approval documents (design 2026-11-20, ACR-016, earlier reports) still use the old names as history. The design document was not rewritten.

## 14. Final verdict

**TABLE COLLISION REMEDIATED — READY FOR INDEPENDENT RE-AUDIT**

Evidence: no WP-T3b object, query, trigger, function or test of the working tree uses the old name (static test); a fresh database contains only the new names; the migration applies, rolls back and re-applies next to a stand-in for the branch-92 table with the same table, key and index names, and the lifecycle never touches it; 124 of 124 related tests and 1097 of 1100 integration tests pass with the same three pre-existing failures; two mutations were caught. The verdict is **not** an approval of anything, and it is limited by the gates listed in section 13. A reviewer should note one assumption it rests on: that the migration is not applied in any persistent environment, verified only for the local development database.

`No persistent database was modified. No migration was applied. No files were staged or committed. ASSISTANT_ALLOW_CHAT_WRITES remains OFF.`
