# WP-T3b: R1 Architecture Decision Record and Database Environment Evidence Request (2026-11-27)

Status: **DRAFT, UNSIGNED. Nothing in this file is a decision or evidence.** The author is the assistant that wrote the code under review. All decision blocks and result tables below are blank on purpose and must be filled by the named humans. No code, migration, index, commit or database was touched to write this file.

Why this file exists: Prompt 03 cannot be closed defensibly while (a) R1 has no written owner decision and (b) nobody has shown which persistent databases hold which migration text. Both are facts or decisions outside the repository.

## 1. What the assistant can and cannot collect

| Item                                                                        | Can the assistant collect it?                                          | Who must                                                 |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------- |
| R1 options, trade-offs, a recommendation                                    | Yes (section 2)                                                        | n/a                                                      |
| R1 decision, risk acceptance                                                | **No**                                                                 | Product/platform owner and independent security approver |
| `schema_migrations` rows of EC2 test, staging, production, other developers | **No** (no access; the local `agro360-db` is deliberately not touched) | Database owner                                           |
| Table owner, role layout, pooling, credentials per environment              | **No**                                                                 | Database owner / DevOps                                  |
| Retention period (SI-04)                                                    | **No**                                                                 | Product owner and counsel                                |

## 2. R1 decision record (ADR-R1)

**Context.** `app.actor_id`, `app.assistant_service` and `app.tenant_id` are transaction-local settings that SQL under the application role can set freely (03I section 4, reproduced in 03J section 7). `shared.current_tenant()` is the same kind of setting, so franchise isolation across the platform has the same property; R1 is not specific to this feature.

**Question for the owner.** Is "arbitrary SQL under the application role can act as any person, service or franchise" acceptable for enabling server-side approval of assistant writes, and with which compensating conditions?

| Option                                                                                    | Removes                                              | Needs (new)                                                                                   | Does not address             |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------- |
| A. Accept R1 as a bounded, platform-wide residual, with conditions                        | nothing                                              | written risk acceptance, monitoring, SQL-injection and dependency controls                    | actor, service, tenant spoof |
| B. Separate login role and pool for background jobs; service identity from `session_user` | service spoof                                        | new DB credential, secret handling, second pool                                               | actor and tenant spoof       |
| C. `SECURITY DEFINER` functions for "expire due" and "redact one closed proposal"         | what a spoofed service can do (two fixed operations) | table-owner role layout known and not superuser, retention decision (SI-04), minimum age rule | actor and tenant spoof       |
| D. Database-verifiable actor (signed assertion, extension or per-person credentials)      | actor spoof                                          | new trust component, architecture and security design                                         | needs its own threat model   |
| E. Do not enable chat writes until D (or equivalent) exists                               | the exposure                                         | schedule delay                                                                                | n/a                          |

**Author's recommendation (advice only, not a decision):** A for now, with conditions, because the same weakness already applies to the whole tenant model and none of B to D can be shown to work before the role layout is known; then B and C as follow-up work once the evidence in section 3 exists; D tracked as a platform-level item. Chat writes stay OFF (`ASSISTANT_ALLOW_CHAT_WRITES`) until the decision is signed. Suggested conditions for A: the flag stays OFF in production until the independent review passes; the application role has no `SUPERUSER`/`BYPASSRLS` and cannot create roles; query-injection review of the assistant path; alerting on any `EXECUTED` row without an `execute_ok` event; legacy forged-event check (section 3, query Q5) clean before enabling.

Decision block (to be filled by the approvers, not the author):

```
Decision:      [ ] A accept with conditions   [ ] B   [ ] C   [ ] D   [ ] E block until D   [ ] other: ________
Scope:         [ ] this feature only   [ ] platform-wide (tenant setting included)
Conditions:    ______________________________________________________________
Review date:   ______________   Residual risk owner: ____________________
Product/platform owner (name, role, date):  ______________________________
Independent security approver (name, role, date): ______________________
```

## 3. Database environment evidence request

Send to the database owner. **Read-only statements only.** Run them with a read-only login; do not run any migration to "see what happens". Return results as text with the environment name and run time.

Environments to cover: local development databases of every developer who has run branch 92 or 107 migrations, EC2 test server, staging, production, any shared or demo database.

```sql
-- Q1: which of these migration versions are recorded, with checksum
SELECT version, checksum, applied_at
FROM public.schema_migrations
WHERE version LIKE ANY (ARRAY['0078%','0079%','0080%','0081%',
  '0088_m15_assistant_proposal.sql','0099_m15_assistant_proposal.sql',
  '0100_m15_assistant_proposal.sql']);

-- Q2: which assistant proposal tables exist (old names vs the 03G names)
SELECT table_schema, table_name FROM information_schema.tables
WHERE table_schema = 'ai' AND table_name LIKE 'assistant%proposal%' ORDER BY 2;

-- Q3: who owns them, and is the application role privileged
SELECT c.relname, pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity, c.relforcerowsecurity
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname = 'ai' AND c.relname LIKE 'assistant%proposal%';

SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcanlogin
FROM pg_roles WHERE rolname IN (current_user, session_user)
   OR rolname ~ 'agro|app|api|migrat';

-- Q4: does the connection pool or deployment use one login for API and for jobs?
-- (answer in words: role name(s), pool(s), where the secret lives)

-- Q5: only if the 0099/0100-style tables exist: forged-looking expire events
SELECT e.proposal_id, e.kind, e.at, e.actor_id, e.correlation_id
FROM ai.assistant_write_proposal_event e
JOIN ai.assistant_write_proposal p ON p.id = e.proposal_id
WHERE e.kind = 'expire' AND p.state <> 'EXPIRED';
```

If **any** row appears in Q1 or Q2 for a WP-T3b file or table: **STOP**. A changed file must become a forward migration (the runner refuses edits to applied files), and a database holding the old table names needs an owner-planned migration. The assistant must then be asked to re-plan; nothing is applied meanwhile.

Result register (to be filled by the database owner):

| Environment                | Q1 rows | Q2 tables | Q3 owner / superuser? | Q4 pool/credential note | Q5 rows | Run by, when |
| -------------------------- | ------- | --------- | --------------------- | ----------------------- | ------- | ------------ |
| Local dev (each developer) |         |           |                       |                         |         |              |
| EC2 test                   |         |           |                       |                         |         |              |
| Staging                    |         |           |                       |                         |         |              |
| Production                 |         |           |                       |                         |         |              |

## 4. Corrections the evidence will feed (to be made after, not now)

- **Release order (03J M1):** application first, migration second. The 03I text "migration first" is wrong: the new insert guard refuses the old application's `created_at`.
- **Forward plan (03J M2):** add a detection and a decision step for legacy forged `expire` rows (Q5) before any forward migration is run.
- Refresh the checksum (`bb495a12…8314`, 26388 bytes) in the authorization package and the register; synchronize the index only after review and with the owner's agreement.

## 5. Conditions for closing Prompt 03 (defensible, in order)

1. ADR-R1 decision block signed by both approvers, with scope and conditions.
2. Section 3 result register complete for every persistent environment, with no unexplained row; or an explicit written statement from the owner that an environment is out of scope.
3. Release order and forward plan corrected (section 4) and re-reviewed by someone other than the author.
4. Index synchronized and a path-specific commit plan agreed (03J N8), by a human.
5. Retention period (SI-04), counsel and database owner authorization recorded on the current checksum.

Until 1 to 5 are recorded, Prompt 03 is **not closed**, the migration is **not authorized**, `ASSISTANT_ALLOW_CHAT_WRITES` stays OFF and Prompt 04 does not start.
