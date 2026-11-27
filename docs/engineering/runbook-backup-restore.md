# Runbook: backup, restore and disaster recovery

Applies to M16 (UC-276, UC-401, UC-402). Two layers exist; do not confuse them.

| Layer                                | Who runs it                            | What it protects against                                           | Status                        |
| ------------------------------------ | -------------------------------------- | ------------------------------------------------------------------ | ----------------------------- |
| **Franchise backup** (application)   | Each franchise, nightly job or by hand | A franchise losing or damaging its own data; one-franchise restore | Built (UC-276, UC-401)        |
| **Database backup** (infrastructure) | The platform team                      | Loss of the whole database or server; point-in-time recovery       | **Not built here: configure** |

## 1. Franchise backup (built)

- Needs `INTEGRATION_SECRET` (32+ characters) and `BACKUP_DIR` (a directory on a volume that is itself backed up and is not on the database server). Without them `GET /integration/backups` says `configured: false` and a run answers 503.
- The nightly job `backup.run` makes the file, then verifies it. By hand: `POST /integration/backups` (franchise admin), then `POST /integration/backups/:id/verify`.
- The file is `BACKUP_DIR/<franchise id>/<backup id>.a360bk`: gzip, AES-256-GCM, key = HMAC(INTEGRATION_SECRET, franchise id). **Without the same `INTEGRATION_SECRET` the files cannot be opened.** Keep the secret in the vault, separate from the backup volume.
- Files and records older than the backup retention (default 30 days, setting `BACKUP_JOB` in `/integration/retention`) are deleted together by the nightly purge, except a backup a verification or a DR exercise points at.
- Rotating `INTEGRATION_SECRET` makes old backups unreadable and invalidates every webhook signing secret. Plan it: make a fresh backup after the change, keep the old secret until the old backups expire, re-issue webhook secrets (`rotate-secret`) to the receivers.

## 2. Restoring one franchise (tested in `tests/integration/m16-reliability.test.ts`)

Into an EMPTY database that has the same migrations, never into the live one.

1. Create the recovery database and run the migrations (a local recovery database: `PG_URL=… npm run db:migrate`; any shared or persistent recovery database: `scripts/ops/migrate-approved.ts` with an approved manifest, see docs/assistant/WP-T3B_DEPLOYMENT_SAFETY_REMEDIATION.md).
2. Provision the franchise record first: insert the row in `platform.tenant` with the same id (the backup holds the franchise's rows, not the platform's record of the franchise).
3. Run `node --import ./scripts/dev/register.mjs scripts/ops/restore-tenant.ts --file <path to .a360bk> --tenant <franchise id> --database-url <superuser url of the recovery database>`. It decrypts, checks the header, switches foreign-key triggers off for its own session, inserts every table, and prints the row counts. The role needs the right to set `session_replication_role` (a superuser).
4. Run the integrity checks on the restored copy (`POST /integration/integrity/run`) and compare the printed counts with the backup record.
5. Point the franchise at the recovered database only after the platform team has agreed; this tool does not do that.

## 3. Whole-database backup (to configure; not part of the application)

Targets from the source (to be confirmed by the client): RPO 15 minutes, RTO 4 hours. They need:

- daily full backup of PostgreSQL and continuous WAL archiving to a bucket in another region (pgBackRest or Barman, or the managed service's point-in-time recovery);
- versioning on the object-storage buckets (documents, exports, AI artefacts) and a lifecycle rule;
- an alert to the platform team when the last full backup is older than 26 hours or WAL archiving lags more than 5 minutes (the application cannot see this);
- a quarterly restore into a fresh environment followed by the smoke tests; record it as a DR exercise (`POST /integration/dr-exercises`, then `complete` with the measured times). The health view shows "no exercise in 6 months" as overdue.

## 4. Disaster scenarios and the first action

| Scenario                         | First action                                                                                                          |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| One franchise corrupted its data | Stop its writes (suspend the franchise), restore the last verified franchise backup into staging, compare, decide.    |
| Database lost                    | Restore the latest full backup, replay WAL to the target time (section 3).                                            |
| Backup volume lost               | Make a new franchise backup at once from the live data; check the volume's own backup.                                |
| `INTEGRATION_SECRET` lost        | Backups cannot be opened. Webhook secrets can be re-issued. Restore the secret from the vault; there is no other way. |
