# WP-T3b: Migration Integrity and Authorization (2026-11-27)

Every value below was recalculated from the current files on 2026-11-27. Historical checksums in older reports are history, not state.

## 1. Manifest of the WP-T3b migrations in the working tree

| Order | File                                                        | sha256                                                             | Bytes | Role                                                                                                                                                         | Frozen?                          |
| ----- | ----------------------------------------------------------- | ------------------------------------------------------------------ | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------- |
| 1     | `0100_m15_assistant_proposal.sql`                           | `bb495a12d5a6dd9cbf300eaaebb9997cec066403519073437b4068b5cfb18314` | 26388 | creates `ai.assistant_write_proposal`, `ai.assistant_write_proposal_event`, seven functions, four triggers, policies                                         | **yes**: not edited in this task |
| 2     | `0101_m15_assistant_write_proposal_lifecycle_hardening.sql` | `6efc1d3b38af151bf9146f8eac28f0f535ecde669f3adf1718ee65b4c1867c83` | 18184 | forward hardening: replaces two functions, adds three indexes, one function, one deferred constraint trigger, one view; **refuses to run over a forged log** | new                              |

Total migration files in the tree: 100 (`0001` to `0098`, `0100`, `0101`). The checksum the runner stores is `sha256` of the file as UTF-8 text (`packages/db/src/index.ts:54`), the value above.

## 2. Index and history reconciliation (finding N8)

| Source                                                            | State                                                                                                                                 |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Working tree                                                      | `0100` (`bb495a12…`) and `0101` as above                                                                                              |
| Git index                                                         | staged rename `0099_…` to `0100_…` with the **first** text, sha256 `e099e22efe86669013cfc47fb13ccbf78e6868dc9f9455753b9eaf93af95850a` |
| `HEAD` `ae4c276`                                                  | `0099_m15_assistant_proposal.sql` with the same first text (old table names `ai.assistant_proposal…`)                                 |
| Branch 107 (`origin/107-wp-t3b-implementation-kickoff-readiness`) | `0088_m15_assistant_proposal.sql` with the same first text                                                                            |
| Branch 92                                                         | `0078` to `0081` m15 files and the table `ai.assistant_proposal` (a different design)                                                 |
| `origin/main`                                                     | no assistant proposal migration                                                                                                       |

**Nothing was staged or committed** (standing rule: a human decides). Deterministic plan for the human, after review:

1. `git add database/migrations/0100_m15_assistant_proposal.sql database/migrations/0101_m15_assistant_write_proposal_lifecycle_hardening.sql` and the other WP-T3b paths, **path by path**, never `git add -A` or `git add .`.
2. Check: `git show :database/migrations/0100_m15_assistant_proposal.sql | sha256sum` prints `bb495a12…8314`; the same for `0101` prints `6efc1d3b…7c83`.
3. Commit only then. The history will still contain `0088`/`0099` with the old names (branch 107 on the remote already carries the first text). **Do not rewrite history.** Whether any persistent database ever applied that first text is the Q1/Q2 question for each environment.

## 3. Collision and duplicate detection

| Check                                                | Result                                                                                                                                                                                                                     |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Duplicate numeric prefixes among files to be applied | none in this tree (the preflight of the new tool reports `DUPLICATE_VERSION_PREFIX` as a stop)                                                                                                                             |
| Old and new table names                              | WP-T3b objects all carry `assistant_write_proposal…`; the legacy `ai.assistant_proposal` of branch 92 is not touched (03G test with a stand-in, still passing)                                                             |
| Stale references after the rename                    | the full M15 suite (103 tests) and the names test (4) pass; no object of 0100 or 0101 uses the old names                                                                                                                   |
| Branch-92 versions in a database                     | `APPLIED_WITHOUT_FILE` is a **warning** in the tool: a database that applied `0078` to `0081` m15 files has rows without files here; it is not a stop. Local workstation database shows exactly this (Q1 report section 5) |
| Applied file changed afterwards                      | `CHECKSUM_MISMATCH` is a **stop** in the tool and in `deploy.sh`                                                                                                                                                           |

## 4. Disposable-database verification (PostgreSQL 16.16, throw-away databases on `agro360-pgtest`)

| Scenario                                                                                                     | Result                                                                                                                                       |
| ------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Clean install of all 100 files through the approved path (one batch)                                         | passes; the recorded history equals the plain runner's (same versions, same checksums)                                                       |
| Upgrade from the state before `0099` (files `< 0099`), then `0100`, then `0101` as separate approved batches | passes; before `0101` the new view does not exist, after it does                                                                             |
| Whole directory visible but only `0100` approved                                                             | **refused**: `UNAPPROVED_PENDING: 0101_…` and nothing applied                                                                                |
| Second approved file invalid                                                                                 | **whole batch rolled back** (first file's table absent, no history row); the plain runner leaves the first file applied (documented by test) |
| 0101 over a database whose log holds a lookalike `Expire` row                                                | **refused** with "migration 0101 refused: 1 assistant_write_proposal_event row(s) are forged…"                                               |
| Manual rollback of 0100 with 0101 present                                                                    | requires 0101's three dependent objects to go first (tested); re-applying 0100 then 0101 works                                               |
| Rollback of the batch after a committed apply                                                                | not automatic: backup restore or the migrations' rollback notes                                                                              |
| Recovery behaviour                                                                                           | `ROLLBACK` on any error inside the batch; an advisory lock serializes concurrent runs                                                        |

## 5. Forward-only requirements

- `0100` must not be edited again if **any** persistent database may hold it. Whether any does is **NOT VERIFIED** outside one workstation. Every change after `0100` is a new file (`0101` is the first).
- A database that applied the **first text** under the old table names (`ai.assistant_proposal…` from `0088`/`0099`) would need an owner-planned migration: the objects themselves carry the old names. Q1/Q2 evidence from each persistent environment decides whether that case exists.
- The two 0100/0101 files must be authorized **together** or in two approved batches, in this order.

## 6. Authorization record (to be completed by the actual Database Owner; blank on purpose)

```
Decision:               [ ] AUTHORIZED   [ ] NOT AUTHORIZED   [ ] AUTHORIZED WITH CONDITIONS
Files and checksums:    0100 bb495a12…8314 | 0101 6efc1d3b…7c83 (confirm against the committed files)
Environment / database: ______________________ / ______________________
Backup verified (id, time): ______________________
Residual risk R1 accepted by: see WP-T3B_R1_APPROVAL_DECISIONS_ADDENDUM.md (reported decisions, risk-owner names unreconciled)
Manifest reference:     ______________________   Commit id (40 hex): ______________________
Approver (name, role, date): ______________________________________
```

Until a human completes this block for a named environment, **no migration is authorized**. Merge is not authorization; a clean commit is not authorization; a passing test is not authorization. `WP-T3B_MIGRATION_0100_AUTHORIZATION_PACKAGE.md` and `WP-T3B_APPROVAL_REGISTER_AND_TRACEABILITY.md` still show earlier checksums and the earlier release order; they are historical and must be refreshed by whoever submits the package.
