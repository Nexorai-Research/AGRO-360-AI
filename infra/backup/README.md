# Whole-database backup (UC-276)

The application makes encrypted per-franchise backups itself. The whole database is protected by pgBackRest (or the managed service's point-in-time recovery); these files are the starting configuration. Nothing here runs by itself: the platform team installs and schedules it, and the reporter below tells the application's status page what happened.

| File                                 | What it is                                                                                         |
| ------------------------------------ | -------------------------------------------------------------------------------------------------- |
| `pgbackrest.conf.example`            | Repository on another disk/region, WAL archiving, encryption, retention (14 full, 30 days of WAL)  |
| `postgresql.conf.snippet`            | The PostgreSQL settings that turn WAL archiving on                                                 |
| `backup-cron.example`                | A nightly full backup, an hourly differential, and the report to the application after each        |
| `../../scripts/ops/report-backup.ts` | Posts the result of a backup run to `POST /api/v1/platform/infra-backups` (needs a platform token) |

Targets from the specification, still to be confirmed by the client: RPO 15 minutes (WAL archived at least every 5 minutes), RTO 4 hours. Prove them with a restore drill and record it as a DR exercise.
