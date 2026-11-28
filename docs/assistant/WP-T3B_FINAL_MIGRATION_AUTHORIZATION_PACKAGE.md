# WP-T3b: Final Migration Authorization Package (2026-11-27)

**Status: NOT AUTHORIZED.** This package is evidence and a form. No migration was applied to any persistent database and none is authorized by it. Every approval line is blank on purpose and must be completed by the named human. Earlier packages (`WP-T3B_MIGRATION_0100_AUTHORIZATION_PACKAGE.md`, `WP-T3B_APPROVAL_REGISTER_AND_TRACEABILITY.md`) still show earlier checksums and the earlier "migration first" release order: they are historical and superseded by this one.

## 1. Target

| Item                      | Value                                                                                                                                                                                    |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Target environment        | **not named**: to be chosen by the Database Owner (candidates: EC2 test, staging, production, shared/demo). Authorization is per environment                                             |
| Target database and login | to be stated in the manifest (`expectedDatabase`, `expectedRole`) and **checked by the tool** against what the database reports                                                          |
| What the tool refuses     | wrong environment name, wrong database, wrong login, a superuser login unless the manifest says so with a reason, a commit that differs from the working tree, unlisted or changed files |

## 2. Exact manifest (full checksums, recalculated 2026-11-27)

| Order | File                                                                            | sha256                                                             | Bytes |
| ----- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------ | ----- |
| 1     | `database/migrations/0100_m15_assistant_proposal.sql`                           | `bb495a12d5a6dd9cbf300eaaebb9997cec066403519073437b4068b5cfb18314` | 26388 |
| 2     | `database/migrations/0101_m15_assistant_write_proposal_lifecycle_hardening.sql` | `6efc1d3b38af151bf9146f8eac28f0f535ecde669f3adf1718ee65b4c1867c83` | 18184 |

Manifest form (`scripts/ops/migrate-approved.ts --propose --env <name> --commit <40-hex>` prints a candidate with `authorization: null`; the human completes it):

```json
{
  "schema": 1,
  "environment": "<named by the owner>",
  "expectedDatabase": "<database name>",
  "expectedRole": "<login the tool must connect as>",
  "commit": "<40-hex commit that contains exactly these two files>",
  "authorization": {
    "approvedBy": "<name>",
    "role": "Database Owner",
    "reference": "<ticket or email id>",
    "date": "<date>",
    "allowSuperuser": false,
    "superuserReason": "<only if true: why>"
  },
  "migrations": [
    { "file": "0100_m15_assistant_proposal.sql", "sha256": "bb495a12d5a6dd9cbf300eaaebb9997cec066403519073437b4068b5cfb18314" },
    { "file": "0101_m15_assistant_write_proposal_lifecycle_hardening.sql", "sha256": "6efc1d3b38af151bf9146f8eac28f0f535ecde669f3adf1718ee65b4c1867c83" }
  ]
}
```

The commit does not exist yet (nothing is committed). The manifest can be completed only after the path-specific commit of `WP-T3B_FINAL_PATH_SPECIFIC_GIT_STAGING_PLAN.md`; the tool then verifies the working tree is at that commit, that `database/migrations` has no local change, and that both files equal their blobs at the commit. On a server image without git metadata it reports the commit as **NOT VERIFIED** in the evidence and only the file checksums bind the content.

## 3. Current migration history (the only environment inspected)

Read-only, 2026-11-27, workstation database `agro360` (`docs/assistant/evidence/…LOCAL_DEV_MIGRATION_STATUS_2026-11-27.json`, produced by `migrate-approved.ts --status`, exit 3): 98 repository files recorded as applied with matching checksums, **0 problems**, pending exactly `0100` and `0101`; 4 warnings `APPLIED_WITHOUT_FILE` (the branch-92 versions `0078`/`0079`/`0080`/`0081` m15, applied by another branch). For EC2 test, staging, production, shared/demo: **NOT ACCESSIBLE**; the Database Owner runs `scripts/ops/collect-db-evidence.ts` and attaches the output (blocker C1 to C4 of the register).

## 4. Expected schema changes

`0100` (new objects only, no existing table altered): tables `ai.assistant_write_proposal` and `ai.assistant_write_proposal_event`; seven functions (`…_actor`, `…_service`, `…_hash`, `…_redacted_payload`, `…_insert_guard`, `…_guard`, `…_event_guard`); triggers on both tables; tenant RLS (forced) plus restrictive actor policies; grants SELECT, INSERT, UPDATE (proposal) and SELECT, INSERT (event) to `agro_app`; no DELETE. `0101`: replaces two functions, adds three partial unique indexes on the event table, one function and one deferred constraint trigger, one `security_invoker` view with SELECT for `agro_app`; **its first step refuses to run if the log holds a forged, unknown or duplicated row**. No data change. Manual rollback notes sit at the end of each file; `0101` must be rolled back first.

## 5. Preflight results

| Where                                                                                       | Result                                                                        |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Disposable PostgreSQL 16.16, clean install of all 100 files in one approved batch           | passes; history equals the plain runner's (`ops-approved-migrations.test.ts`) |
| Upgrade from the state before `0099`, then `0100`, then `0101` as separate approved batches | passes                                                                        |
| `0101` over a log with a lookalike event                                                    | refused with the row count (M2 test)                                          |
| Workstation database (read-only `--status`)                                                 | pending `0100`, `0101`; 0 problems                                            |
| Any shared or persistent environment                                                        | **not run**: NOT ACCESSIBLE                                                   |

## 6. Role verification (to be attached by the Database Owner)

For the target: output of the collector (`q3_roles`, `q3_schema_owners`, `q3_database_owner`, `q3_grants`), showing the application role without SUPERUSER, BYPASSRLS, CREATEROLE; the login the migration will use (a non-superuser if the layout allows; `0001`, `0006` and `0008` create roles, so a **first install** may need the documented superuser exception); and whether the committed development passwords are still in use (blocker C5).

## 7. Backup and recovery requirements (the tool cannot do these)

A file existing is not proof of recoverability. Required, with evidence attached for the target:

| Requirement         | Evidence the Database Owner attaches                                                                                                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Backup identity     | tool or job name, backup id/label                                                                                                                              |
| Backup timestamp    | taken **after** the last application write window the owner accepts, **before** `--apply`                                                                      |
| Backup verification | the backup's own integrity check output (for example `pg_verifybackup` for a base backup, or a successful `pg_restore --list` of a dump)                       |
| Restore test        | a restore of that backup to a **separate, disposable** instance, then the collector run against the restored copy showing the same migration history as before |
| Time to restore     | measured, so the owner knows the outage if rollback is needed                                                                                                  |

## 8. Rollback limitations (stated plainly)

An approved batch is atomic: if anything fails, nothing is applied (tested). After a **successful** commit there is no automatic rollback. The manual rollback notes drop only the new objects and **lose all proposal and log rows**; the general audit rows and any business record already created stay. Rolling the database back while the new application runs makes `get` and `cancel` fail; keep the flag OFF, roll the application back first. The only full recovery is the restore of section 7.

## 9. Order of operations (corrected: application first, migration after)

1. New application released with `ASSISTANT_ALLOW_CHAT_WRITES` OFF (it works on the old schema; chat writes are off, so the proposal tables are not used).
2. Backup, verification, restore test (section 7).
3. `--status`, then `--dry-run --manifest …`, attach both outputs.
4. `--apply --manifest … --evidence-out …`; attach the evidence.
5. Post-migration verification: the collector shows both versions with the checksums above, the view `ai.assistant_write_proposal_executed_without_event` returns no rows, `q5_suspicious_events` is empty, `migration_governance` exists.
6. Only then may separate decisions (security review, SI-04, release authority) consider enabling writes. Nothing here enables them.

## 10. Approvals (blank: to be completed by the actual people)

```
Database Owner
  Decision: [ ] AUTHORIZED  [ ] NOT AUTHORIZED  [ ] AUTHORIZED WITH CONDITIONS
  Environment / database / login: ______________________________________
  Backup id and time: ____________   Restore test evidence id: ____________
  Collector output attached (role layout, history, Q5): [ ] yes
  Name, role, date: ____________________________________________

Release Authority
  Decision: [ ] APPROVED  [ ] NOT APPROVED      Conditions: ______________________
  Name, role, date: ____________________________________________

Residual risk R1 accepted by (single accountable risk owner, after reconciliation): ____________
```

Until both blocks are completed for a named environment, **no migration is authorized**.
