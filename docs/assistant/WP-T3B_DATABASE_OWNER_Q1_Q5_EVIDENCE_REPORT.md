# WP-T3b: Database Owner Q1 to Q5 Evidence Report

Report version: 1 (2026-11-27). Prepared by: the AI assistant working in this repository (not a human Database Owner). Branch `145-ai-completion-01`, HEAD `ae4c276`.

**Result in one sentence:** one environment could be inspected (the developer-local PostgreSQL on this workstation) and it shows no WP-T3b migration and no WP-T3b table; **EC2 test, staging, production, shared/demo and every other developer's database were not accessible**, so Q1 to Q5 are **not verified for any persistent shared environment** and the in-place edit of `0100_m15_assistant_proposal.sql` remains unproven for them.

## 1. Executive summary

| Question                        | Developer-local `agro360` (this workstation)                                                                                                                           | EC2 test / staging / production / shared / other developers                                                        |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Q1 migration history            | **VERIFIED**: no row for `0088_m15_assistant_proposal.sql`, `0099_m15_assistant_proposal.sql` or `0100_m15_assistant_proposal.sql`                                     | NOT ACCESSIBLE                                                                                                     |
| Q2 table inventory              | **VERIFIED**: legacy `ai.assistant_proposal` exists (0 rows); `ai.assistant_proposal_event`, `ai.assistant_write_proposal`, `ai.assistant_write_proposal_event` do not | NOT ACCESSIBLE                                                                                                     |
| Q3 ownership, RLS, roles        | **VERIFIED** for the legacy table and the roles of this cluster                                                                                                        | NOT ACCESSIBLE                                                                                                     |
| Q4 login, pool, credentials     | Repository configuration: **VERIFIED** (section 8). Runtime login: **NOT VERIFIED AT RUNTIME**                                                                         | NOT ACCESSIBLE (repository defines EC2 only through the `.env` file on the server, which is not in the repository) |
| Q5 forged-looking expiry events | **NOT APPLICABLE**: no event table exists in this database (catalog query)                                                                                             | NOT ACCESSIBLE                                                                                                     |

Findings that matter for the decisions: no migration or table collision on the developer-local database; the three application roles are non-superuser; only the relay role has BYPASSRLS; the tables are owned by the cluster superuser `postgres` (so the `SECURITY DEFINER` option C of the R1 record cannot be assessed from the migration role as it stands); **no background job calls the assistant sweep today**, so no separate job login exists; the EC2 compose file supplies no database role or password variables (defaults apply unless the server's `.env` sets them: not verified). Section 12 has the details.

## 2. Scope and authorization boundary

Done: repository discovery; one read-only database session (`BEGIN READ ONLY`, `transaction_read_only = on` confirmed before the evidence queries, statement timeout 10 s, lock timeout 3 s, rolled back); two later read-only sessions of the same kind; read-only `git` and file inspection.

Not done: no migration, seed, `db:migrate`, `env:seed` or `env:reset`; no write of any kind to any database; no change to configuration or environment variables; no connection to any host other than `127.0.0.1:5433`; no guessed host or credential; no secret printed. The `.env` file (git-ignored) was read only for the **names** of its keys and, inside the probe script, for the development admin URL that the repository itself documents (`scripts/env/dev-constants.ts:38`, `.env.example:3`); its values are not reproduced here.

This report authorizes nothing: not a migration, not a schema change, not a deployment, not `ASSISTANT_ALLOW_CHAT_WRITES`.

## 3. Environment inventory

| #   | Environment                                                                                                    | Status                                                                 | Evidence for the status                                                                                                                                                                                                                                                                                                                                |
| --- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Developer-local, this workstation: container `agro360-db`, `postgres:16`, `127.0.0.1:5433`, database `agro360` | **ACCESSED** (read-only)                                               | Repository default connection (`scripts/env/dev-constants.ts:38`); container running ("Up 43 hours (healthy)" in `docker ps`)                                                                                                                                                                                                                          |
| 2   | Other developers' local databases                                                                              | NOT ACCESSIBLE                                                         | Only this workstation's Docker daemon is reachable; the repository lists no other host                                                                                                                                                                                                                                                                 |
| 3   | EC2 test database                                                                                              | NOT ACCESSIBLE                                                         | `infra/aws/compose.yml:31` binds the database to `127.0.0.1:5433` **of the EC2 host** only; the repository holds no host, address, key or credential (`docs/deploy.md:32` says the EC2 secrets are not stored in the repository; `ec2-bootstrap.sh:4` takes the address as an argument). Connecting would have needed a guessed or external credential |
| 4   | Staging                                                                                                        | NOT ACCESSIBLE                                                         | No staging definition, host or connection exists in the repository (search of `infra/`, `docs/deploy.md`, `.env*`)                                                                                                                                                                                                                                     |
| 5   | Production                                                                                                     | NOT ACCESSIBLE                                                         | Same: `docs/deploy.md:36` describes only the single EC2 test instance                                                                                                                                                                                                                                                                                  |
| 6   | Shared/demo database                                                                                           | NOT ACCESSIBLE                                                         | `scripts/env/seed-demo.ts` writes to whatever `PG.adminUrl` points to; no separate shared host is defined                                                                                                                                                                                                                                              |
| 7   | Disposable test cluster `agro360-pgtest`                                                                       | Not part of this evidence (removed after Prompt 03J; never persistent) | n/a                                                                                                                                                                                                                                                                                                                                                    |

## 4. Database connection verification (environment 1)

| Item                                                        | Value (as returned by the database)                                                                                                                                                                                                                        |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database / server                                           | `agro360`; `PostgreSQL 16.16 (Debian 16.16-1.pgdg13+1) on x86_64-pc-linux-gnu`; in-container port 5432 (host port 5433)                                                                                                                                    |
| Login used                                                  | `current_user = session_user = postgres` (**superuser**). The repository defines no dedicated read-only login; read-only mode was enforced per session with `BEGIN READ ONLY` and verified (`SHOW transaction_read_only` = `on`) before any evidence query |
| Server time zone                                            | `Etc/UTC`                                                                                                                                                                                                                                                  |
| Run 1 (Q1 to Q3, probe `q123.mjs`)                          | `2026-11-27T09:17:15.502Z` (14:47:15 +05:30)                                                                                                                                                                                                               |
| Run 2 (counts, event-table check, activity; probe `q5.mjs`) | `2026-11-27T09:18:00.609Z`                                                                                                                                                                                                                                 |
| Database owner                                              | `postgres`; schemas `ai` and `shared` owned by `postgres`; `public` by `pg_database_owner`                                                                                                                                                                 |
| Human operator                                              | **NOT VERIFIED**: the statements were run by the AI assistant on the workstation's behalf; no human operator identity is recorded in the database (`application_name = wp-t3b-evidence-readonly`)                                                          |

## 5. Q1: migration history (environment 1: VERIFIED)

Migration history table: `public.schema_migrations(version text PK, checksum text, applied_at timestamptz)` (`packages/db/src/index.ts:41-42`). The runner stores the **file name** as `version` and a checksum of the file; it sorts files by name and ignores recorded versions that have no file on disk (`index.ts:49-51`). The table holds 102 rows (first `0001_kernel_and_tenancy.sql`, last `0098_tax_gst_calculator_permission.sql`).

Query 1 (exact rows, `version LIKE ANY (0078%, 0079%, 0080%, 0081%, 0088%, 0099%, 0100%)`):

| version                                        | checksum (as stored)                                               | applied_at (UTC)         |
| ---------------------------------------------- | ------------------------------------------------------------------ | ------------------------ |
| `0078_m14_communications.sql`                  | `022fbc363ed1833091059439022e6138ba56899cf3cea0ca1c08d0569cdfb1e2` | 2026-11-25T14:00:30.510Z |
| `0078_m15_assistant_conversations.sql`         | `4989422e808d2947ed650e7a816d8ebf6b5142c2c8c0fe753544c005639b79bc` | 2026-11-16T17:55:46.479Z |
| `0079_m09_promise_installments.sql`            | `9cfbf66b7c7aaddcda23343ef6c30771eda383574f293a150ad2ed04759b210e` | 2026-11-25T14:00:31.016Z |
| `0079_m15_assistant_proposals_memory.sql`      | `52052cf0857cb94577a64d62d42de6dd05be5cd18b860a23dc40dcaf260387b4` | 2026-11-16T17:55:46.547Z |
| `0080_m08_interaction_corrections.sql`         | `fbc5f242bc5475f01e73d1b0a7e73c4cb1678edbbf727e78561d4c766e7ddbc2` | 2026-11-25T14:00:31.057Z |
| `0080_m15_usage_detach.sql`                    | `ff085ac91715bfe0b6a21165ca62795ddc6d09109974a4e3c43638026a1b2294` | 2026-11-16T17:55:46.593Z |
| `0081_m08_kyc_10mb.sql`                        | `e255ca70e0fcc571f749155d329d562d83326cd4c785cac0801a5f50e854c6ec` | 2026-11-25T14:00:31.135Z |
| `0081_m15_usage_conversation_index.sql`        | `781102bc0fbfb0040a99dded62f3336b73ac37f9e9e3007af9c60405a356dfb6` | 2026-11-16T17:55:46.603Z |
| `0088_m04_delete_unused_manufacturer_unit.sql` | `e100b766fe7f9c047493c37405e435487da41c286181368cf83dfffa31515ee3` | 2026-11-25T14:00:31.295Z |

Required WP-T3b versions: `0088_m15_assistant_proposal.sql`: **NO ROWS RETURNED**. `0099_m15_assistant_proposal.sql`: **NO ROWS RETURNED**. `0100_m15_assistant_proposal.sql`: **NO ROWS RETURNED**. (The `0088%` row above is a different, unrelated migration, `0088_m04_…`.)

Query 1b (`version ~* '(assistant|proposal|m15)'`): 16 rows, `0055_m15_ai_foundation.sql` to `0066_m15_training_vision.sql` and the four branch-92 files `0078_m15_assistant_conversations.sql`, `0079_m15_assistant_proposals_memory.sql`, `0080_m15_usage_detach.sql`, `0081_m15_usage_conversation_index.sql` (checksums as in the table above); **no WP-T3b row**.

Repository, working tree and index (separate from the database):

| Source                                                                                                                                                              | Text identity                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Database, 0088/0099/0100 WP-T3b                                                                                                                                     | No row                                                                                          |
| Working tree `database/migrations/0100_m15_assistant_proposal.sql`                                                                                                  | sha256 `bb495a12d5a6dd9cbf300eaaebb9997cec066403519073437b4068b5cfb18314`, 26388 bytes          |
| Git index (staged rename)                                                                                                                                           | sha256 `e099e22efe86669013cfc47fb13ccbf78e6868dc9f9455753b9eaf93af95850a` (the first 0099 text) |
| `HEAD` `0099_m15_assistant_proposal.sql`; commits `43814ac`, `4a697f5` (0088); `0e554de` (0099); remote `origin/107-wp-t3b-implementation-kickoff-readiness` (0088) | all sha256 `e099e22e…5850a`: **the same first text**                                            |
| Files for `0078` to `0081` m15 in the working tree                                                                                                                  | **absent** (they exist only on `92-unified-ai-assistant-engineering` and `origin/92-…`)         |
| `origin/main`                                                                                                                                                       | has no `*_m15_assistant_proposal.sql` file                                                      |

What a database that applied the branch-107 text would show: `version = '0088_m15_assistant_proposal.sql'` with checksum `e099e22e…5850a`. The checksum the runner stores is its own function of the file content (`index.ts`); the repository sha256 above is given for comparison only and was not substituted for any stored value. No stored WP-T3b checksum exists to compare.

**STOP condition:** none triggered in environment 1 (no WP-T3b row). It is not cleared for the other environments, which were not accessible.

## 6. Q2: proposal and event table inventory (environment 1: VERIFIED)

Catalog query over all relations named like `proposal` (all schemas), plus all tables of schema `ai`:

| Table                                        | Exists  | Owner      | Persistence | RLS | FORCE RLS | Rows                                                  |
| -------------------------------------------- | ------- | ---------- | ----------- | --- | --------- | ----------------------------------------------------- |
| `ai.assistant_proposal` (legacy, branch 92)  | **yes** | `postgres` | permanent   | on  | on        | **0** (exact `count(*)`, read-only)                   |
| `ai.assistant_proposal_event` (legacy name)  | **no**  | n/a        | n/a         | n/a | n/a       | n/a                                                   |
| `ai.assistant_write_proposal` (WP-T3b)       | **no**  | n/a        | n/a         | n/a | n/a       | n/a                                                   |
| `ai.assistant_write_proposal_event` (WP-T3b) | **no**  | n/a        | n/a         | n/a | n/a       | n/a                                                   |
| `ai.proposal_run` (similar name, unrelated)  | yes     | `postgres` | permanent   | on  | on        | not measured (statistics never gathered, estimate -1) |

Other similarly named relations: none (`pg_class` pattern `proposal.*event|write_proposal` returned nothing; no function named like `assistant_write*` or `proposal` exists in schema `ai`). No WP-T3b table exists, so no table needs migration-owner review in this environment.

Legacy `ai.assistant_proposal` columns (19): `tenant_id, id, owner_id, conversation_id, tool, tool_version, tier, params_hash, arg_names, status, created_at, expires_at, decided_at, approver_id, approved_at, outcome, result_ref, late, resulted_at`. It is a different design from the WP-T3b table and has no event table.

## 7. Q3: ownership, RLS, policies and role privileges (environment 1: VERIFIED)

Tables and policies:

| Table                   | Policy (all roles `public`)     | Command | Expression                                                   |
| ----------------------- | ------------------------------- | ------- | ------------------------------------------------------------ |
| `ai.assistant_proposal` | `tenant_isolation` (PERMISSIVE) | ALL     | `tenant_id = shared.current_tenant()` (using and with check) |
| `ai.proposal_run`       | `tenant_isolation` (PERMISSIVE) | ALL     | same                                                         |

No user triggers on either table. There are **no** actor or service policies on the legacy table (those exist only in the not-applied 0100 text).

Table privileges: `ai.assistant_proposal`: `agro_app` INSERT, SELECT, UPDATE; `postgres` all. `ai.proposal_run`: `agro_app` DELETE, INSERT, SELECT, UPDATE; `postgres` all.

Roles of the cluster (all non-`pg_*` roles, from `pg_roles`):

| Role                                                                     | LOGIN | SUPERUSER | BYPASSRLS                                                           | CREATEROLE | CREATEDB | Schema `ai` USAGE / CREATE | Owns proposal tables                                           |
| ------------------------------------------------------------------------ | ----- | --------- | ------------------------------------------------------------------- | ---------- | -------- | -------------------------- | -------------------------------------------------------------- |
| `agro_app` (application)                                                 | yes   | no        | no                                                                  | no         | no       | yes / no                   | no                                                             |
| `agro_platform` (platform tasks)                                         | yes   | no        | no                                                                  | no         | no       | no / no                    | no                                                             |
| `agro_relay` (outbox relay)                                              | yes   | no        | **yes** (by design: `database/migrations/0006_outbox_relay.sql:15`) | no         | no       | no / no                    | no                                                             |
| `postgres` (also the migration login by default, `scripts/migrate.ts:6`) | yes   | **yes**   | yes                                                                 | yes        | yes      | yes / yes                  | **yes** (owner of `ai`, `shared`, the database and the tables) |

No role memberships and no role-level or database-level `ALTER ROLE … SET` settings exist (both catalog queries returned no rows). The "database owner role" is `postgres` and is also the migration role: **owner = migration role = superuser** on this cluster. A separate application owner role does not exist here.

## 8. Q4: connection pool and credential arrangement

Evidence classes are kept apart. **Repository configuration (VERIFIED as written):**

| Path                                                          | Login / source                                                                                                                                                                                                                                                                                                                                                                                        | File and lines                                                                                                              |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| API request pool                                              | `DATABASE_URL`, else `PG_APP_USER` (default `agro_app`) with `PG_APP_PASSWORD`, host/port/database from `PG_HOST`, `PG_PORT`, `PG_DATABASE`; pool max 10                                                                                                                                                                                                                                              | `apps/api/src/config.ts:51-66`; `apps/api/src/main.ts:24`                                                                   |
| API platform pool                                             | `PLATFORM_DATABASE_URL`, else `agro_platform` with `PG_PLATFORM_PASSWORD`; max 4                                                                                                                                                                                                                                                                                                                      | `config.ts:56-68`; `main.ts:25`                                                                                             |
| API in-process CRM scheduler (background work inside the API) | uses the **same two pools** as requests                                                                                                                                                                                                                                                                                                                                                               | `main.ts:62`                                                                                                                |
| Worker outbox relay                                           | `RELAY_DATABASE_URL`, else `agro_relay` with `PG_RELAY_PASSWORD`; max 2                                                                                                                                                                                                                                                                                                                               | `apps/worker/src/main.ts:11-13,18`                                                                                          |
| Worker identity consumer                                      | `agro_app` (`PG_APP_USER`) with `PG_APP_PASSWORD`                                                                                                                                                                                                                                                                                                                                                     | `apps/worker/src/identity-consumer.ts:23-27`                                                                                |
| Migration runner                                              | `PG_URL`, else the superuser `postgres` default; max 1                                                                                                                                                                                                                                                                                                                                                | `scripts/migrate.ts:6-7`                                                                                                    |
| Local PgBouncer                                               | `agro_app`, transaction pooling, pool size 2, host port 6433 (not used by the application defaults, which target 5433)                                                                                                                                                                                                                                                                                | `infra/docker/compose.yml:22-39`                                                                                            |
| Local role bootstrap                                          | `agro_app` created non-superuser, no BYPASSRLS, with a development password                                                                                                                                                                                                                                                                                                                           | `infra/docker/initdb/01-roles.sql:6-8`; `0001_kernel_and_tenancy.sql:15`, `0006…:15`, `0008_platform_franchise_core.sql:13` |
| EC2 test (definition only)                                    | The compose file sets **no** `PG_*`, `DATABASE_URL` or role variable for `api-*`, `worker-*`, `tools` (`infra/aws/compose.yml:8-16`); values come from the server's `.env` through `--env-file` (`infra/aws/deploy.sh:18`). The database container uses the cluster superuser with a default password defined in the file (`compose.yml:29`; value not reproduced) and binds `127.0.0.1:5433` (`:31`) | file on the server: NOT VERIFIED                                                                                            |
| Credential mechanism                                          | Environment variables only. No Secrets Manager, Vault or other store is referenced in `infra/` or `apps/`                                                                                                                                                                                                                                                                                             | searches of `infra/`, `apps/`, `scripts/`                                                                                   |
| Assistant sweep job                                           | `expireStaleAssistantProposals` and `redactClosedAssistantProposal` are **defined but called by no application code** (only definitions: `modules/ai/src/application/assistant-proposals.ts:510,548`)                                                                                                                                                                                                 | grep of `apps`, `modules`, `scripts`                                                                                        |

**Runtime and session evidence (environment 1):** an API process (`node … apps/api/src/main.ts`, one process) was running on the workstation, but at both observation times `pg_stat_activity` for `agro360` showed **only the evidence session** (`postgres`, `wp-t3b-evidence-readonly`); no pooled connection of the API or worker was open, so **the login the running API uses is NOT VERIFIED AT RUNTIME**. The role names in the table above are configuration defaults, not observed logins. For EC2, staging and production: NOT ACCESSIBLE.

**Do the API and background jobs share a login?** From configuration: the API request path, the API's CRM scheduler and the worker identity consumer all use `agro_app`; the relay uses its own role `agro_relay`; **no code path performs the assistant sweep**, so no job login for it exists, shared or separate. Whether production would run the sweep under `agro_app` cannot be answered from the repository: it is a future decision (R1 option B). Verified at runtime: nothing.

## 9. Q5: legacy forged-looking expiry events

Environment 1: **NOT APPLICABLE** (proven by evidence). The catalog query returned no relation named like `proposal.*event` or `write_proposal`, and `ai.assistant_proposal` has no event column set (section 6). The Q5 statement of the request pack needs `ai.assistant_write_proposal_event` and `ai.assistant_write_proposal`, which do not exist here, so it was **not run** (it would fail, and there is nothing to read). The result is "N/A: relevant event table not present in this environment". All other environments: NOT ACCESSIBLE; Q5 is **NOT VERIFIED** for them. Nothing was altered, repaired or deleted.

## 10. Environment-wise evidence register

| Environment                        | Q1                                     | Q2                          | Q3             | Q4                                               | Q5             | Run by, when                                                                  |
| ---------------------------------- | -------------------------------------- | --------------------------- | -------------- | ------------------------------------------------ | -------------- | ----------------------------------------------------------------------------- |
| Developer-local (this workstation) | VERIFIED: no 0088/0099/0100 WP-T3b row | VERIFIED: legacy table only | VERIFIED       | config VERIFIED; runtime NOT VERIFIED AT RUNTIME | NOT APPLICABLE | AI assistant; 2026-11-27T09:17:15Z and 09:18:00Z; human operator NOT VERIFIED |
| Other developers' local            | NOT ACCESSIBLE                         | NOT ACCESSIBLE              | NOT ACCESSIBLE | NOT ACCESSIBLE                                   | NOT ACCESSIBLE | n/a                                                                           |
| EC2 test                           | NOT ACCESSIBLE                         | NOT ACCESSIBLE              | NOT ACCESSIBLE | config only; runtime NOT ACCESSIBLE              | NOT ACCESSIBLE | n/a                                                                           |
| Staging                            | NOT ACCESSIBLE                         | NOT ACCESSIBLE              | NOT ACCESSIBLE | NOT ACCESSIBLE                                   | NOT ACCESSIBLE | n/a                                                                           |
| Production                         | NOT ACCESSIBLE                         | NOT ACCESSIBLE              | NOT ACCESSIBLE | NOT ACCESSIBLE                                   | NOT ACCESSIBLE | n/a                                                                           |
| Shared/demo                        | NOT ACCESSIBLE                         | NOT ACCESSIBLE              | NOT ACCESSIBLE | NOT ACCESSIBLE                                   | NOT ACCESSIBLE | n/a                                                                           |

## 11. Exact queries run (read-only, environment 1)

All inside `BEGIN READ ONLY; SET LOCAL statement_timeout='10s'; SET LOCAL lock_timeout='3s'; … ROLLBACK;`.

```sql
SHOW transaction_read_only;
SELECT current_user, session_user, current_database(), version(), inet_server_port(), now(), current_setting('TimeZone');
SELECT column_name, data_type FROM information_schema.columns WHERE table_schema='public' AND table_name='schema_migrations' ORDER BY ordinal_position;
SELECT count(*), min(version), max(version) FROM public.schema_migrations;
SELECT version, checksum, applied_at FROM public.schema_migrations
  WHERE version LIKE ANY (ARRAY['0078%','0079%','0080%','0081%','0088%','0099%','0100%']) ORDER BY version;
SELECT version, checksum, applied_at FROM public.schema_migrations WHERE version ~* '(assistant|proposal|m15)' ORDER BY version;
SELECT n.nspname, c.relname, c.relkind, c.relpersistence, pg_get_userbyid(c.relowner), c.relrowsecurity, c.relforcerowsecurity, c.reltuples::bigint
  FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE c.relkind IN ('r','p','v','m','f') AND c.relname ~* 'proposal';
SELECT … FROM pg_policies WHERE tablename ~* 'proposal';           -- policies
SELECT … FROM pg_trigger t JOIN pg_class c … WHERE NOT t.tgisinternal AND c.relname ~* 'proposal';
SELECT … FROM information_schema.role_table_grants WHERE table_name ~* 'proposal';
SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolcanlogin, rolreplication, rolconnlimit FROM pg_roles WHERE rolname !~ '^pg_';
SELECT … FROM pg_db_role_setting …;  SELECT … FROM pg_auth_members …;
SELECT r.rolname, has_schema_privilege(r.rolname,'ai','USAGE'), has_schema_privilege(r.rolname,'ai','CREATE') FROM pg_roles r WHERE r.rolname IN ('agro_app','agro_platform','agro_relay','postgres');
SELECT count(*) FROM ai.assistant_proposal;                        -- exact, 0
SELECT … FROM pg_class … WHERE relname ~* 'proposal.*event|write_proposal';   -- none
SELECT … FROM pg_proc … WHERE nspname='ai' AND proname ~* 'assistant_write|proposal';   -- none
SELECT usename, application_name, state, count(*) FROM pg_stat_activity WHERE datname='agro360' GROUP BY 1,2,3;
```

## 12. Findings and security implications

| Id  | Finding                                                                                                                                                                                                                                      | Implication                                                                                                                                                                                                                                                                           |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| E1  | No WP-T3b migration row and no WP-T3b table on the developer-local database                                                                                                                                                                  | No collision there; this is the only database for which the in-place edit is shown to be safe                                                                                                                                                                                         |
| E2  | The same database holds the branch-92 migrations `0078` to `0081` (m15) and the legacy `ai.assistant_proposal` (0 rows), none of whose files are in this branch's `database/migrations`; the runner ignores recorded versions without a file | `0100` can apply here without a name clash (03G tested with a stand-in; this report did not apply anything). Branch 92 and this branch still use the same version numbers with different file names, so any shared database that applied one branch must be checked against the other |
| E3  | **Unproven for all shared environments** (EC2, staging, production, other developers)                                                                                                                                                        | In-place editing stays unjustified there; the evidence request must be answered by the database owner (section 14)                                                                                                                                                                    |
| E4  | Owner, migration login and cluster superuser are the same role (`postgres`) on this cluster                                                                                                                                                  | R1 option C (`SECURITY DEFINER` functions) would run with superuser rights on this layout and would bypass the forced RLS they are meant to respect; it needs a non-superuser owner role first. The EC2 layout is NOT VERIFIED                                                        |
| E5  | `agro_app`, `agro_platform`, `agro_relay` are non-superuser; only `agro_relay` has BYPASSRLS (by design, not an assistant table owner, no `ai` schema privileges); `agro_app` cannot create objects or roles here                            | Supports the "application role cannot create roles" condition of the R1 record for this cluster only                                                                                                                                                                                  |
| E6  | The assistant sweep is called by no code                                                                                                                                                                                                     | Either a job login is introduced when the sweep is scheduled (R1 option B would then be cheap), or it would run under `agro_app` and an `agro_app` spoof of the service setting stays possible; this must be decided before the sweep is scheduled                                    |
| E7  | EC2 compose passes no database role variables; the server's `.env` decides them, and the database container's superuser password is a default committed in the file                                                                          | If the server `.env` does not set role passwords, the committed development defaults apply (both for `agro_app` and the superuser). **NOT VERIFIED**; the database owner must report it (without the values)                                                                          |
| E8  | Runtime login of the running API not observed (no pooled connection at observation time)                                                                                                                                                     | Section 8 conclusions are configuration, not runtime                                                                                                                                                                                                                                  |

## 13. STOP conditions

- **Not triggered** in environment 1.
- **Not evaluable** for every other environment: if the owner finds any of `0088_m15_assistant_proposal.sql`, `0099_m15_assistant_proposal.sql`, `0100_m15_assistant_proposal.sql`, `ai.assistant_write_proposal*` or old-name `ai.assistant_proposal_event` there, stop, report, and do not run any migration; the old-text-under-old-names case needs an owner-planned migration (03I section 8).
- Any non-empty Q5 result there is a stop for enabling the feature (legacy forged events cannot be cleaned: the log is immutable).

## 14. Outstanding Database Owner decisions and actions

1. Run Q1 to Q5 (request pack section 3, with the corrected `LIKE ANY` Q1) on EC2 test, staging, production, shared/demo and every developer database that ever ran branch 92 or 107, with a **read-only login**, and add the results to the register of section 10.
2. State for each persistent environment: the role names for API, jobs, relay and migration; whether they are separate logins; where the secrets live (no values); whether the committed development passwords are in use.
3. State the table owner and whether the migration login is a superuser on EC2/staging/production (R1 option C prerequisite).
4. Confirm how `0078` to `0081` numbering of branch 92 versus `main` is to be reconciled for shared databases.
5. Decide, after the R1 record is signed, whether the sweep gets its own job login.
6. Separately, record the migration authorization on the current checksum only after the R1 decision, retention (SI-04), counsel and independent review (package section 12).

## 15. Approval record

### Database Owner Review (to be completed by the actual human Database Owner; not signed by the author)

- Database Owner Name: not recorded
- Role: not recorded
- Review Date: not recorded
- Evidence Report Version: 1 (2026-11-27)
- Environments Reviewed (evidence): developer-local `agro360` on the author's workstation only
- Q1 Status: VERIFIED (environment 1); NOT ACCESSIBLE (others)
- Q2 Status: VERIFIED (environment 1); NOT ACCESSIBLE (others)
- Q3 Status: VERIFIED (environment 1); NOT ACCESSIBLE (others)
- Q4 Status: configuration VERIFIED; NOT VERIFIED AT RUNTIME (environment 1); NOT ACCESSIBLE (others)
- Q5 Status: NOT APPLICABLE (environment 1); NOT ACCESSIBLE (others)

### Decision

- [ ] Evidence reviewed and accepted.
- [ ] Evidence accepted with documented exceptions.
- [ ] Evidence incomplete: additional investigation required. (The facts above point to this option; the choice is the owner's.)
- [ ] Migration-related STOP condition identified.

### Exceptions / Conditions

Recorded outstanding issues: E3 (no evidence for any shared or persistent environment), E4 and E7 (role layout and credentials of EC2 not verified), E8 (no runtime login observed), the unreconciled branch-92 numbering (E2).

### Authorization Boundary

This evidence report does not authorize migration execution, schema modification, production deployment or enabling assistant chat writes. Database Owner approval must be separately and explicitly recorded by the actual human Database Owner. The author did not sign, approve or impersonate anyone.

### Safety statement

No database was modified. No migration, seed or reset command was run. No environment variable or configuration was changed. No secret was printed. No file was staged or committed. `ASSISTANT_ALLOW_CHAT_WRITES` remains OFF. Prompt 04 was not started.
