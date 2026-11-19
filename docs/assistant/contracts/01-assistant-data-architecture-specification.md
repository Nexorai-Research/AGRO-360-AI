# 01 Assistant Data Architecture Specification

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

## 1. Principles

1. **Business modules remain the authoritative owners of their records.** The assistant owns only its own state (sessions, conversation, memory, proposals, execution and approval records, usage, notices) and derived intelligence.
2. **No schema change in this phase.** Contracts below are logical; storage mechanisms for new state are undecided (ADR-AR-09, ADR-AR-10) and need separate approved migrations.
3. **Tenant and user isolation first**: tenant only from the verified session; forced row-level security; per-user filters for personal assistant data.
4. **Derived data is rebuildable and never authoritative** (projections, indexes, caches).
5. **Reuse before create**: existing M15 tables (`ai.*`) and shared tables (`shared.*`) are extended only where a contract cannot be met.

## 2. Analysis of the existing data architecture

Classes: 1 existing and reusable, 2 existing but requires extension, 3 missing, 4 conflicting, 5 requires further investigation.

| Finding                                                                                                                                                                                                                                                 | Class | Evidence [V]                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------ |
| One PostgreSQL database with 17 schemas: one per module (`platform`, `identity`, `org`, `catalogue`, `inventory`, `procurement`, `sales`, `customer`, `credit`, `finance`, `compliance`, `hr`, `reporting`, `comms`, `ai`, `integration`) plus `shared` | 1     | `grep CREATE SCHEMA database/migrations`                                       |
| Each business entity is owned by its module's schema; modules reach each other through `#module` public ports; API layer composes                                                                                                                       | 1     | `docs/architecture/module-dag.json`, `boundaries.test.ts`, ADR 0016 and 0018   |
| Every tenant table has `tenant_id`, forced RLS (`shared.apply_tenant_rls`), composite foreign keys; tenant set per transaction, unset gives no rows                                                                                                     | 1     | `0001_kernel_and_tenancy.sql`, `packages/kernel/src/tenant.ts`, README rule 1  |
| Transaction boundary: one `withTenant` transaction per request; idempotency record and outbox row are written in the same transaction as the business effect                                                                                            | 1     | `packages/kernel/src/platform-ports.ts` (`idempotent`, `writeOutbox`)          |
| Append-only ledgers: stock, journals, audit, AI decision log and approvals (`shared.deny_mutation`)                                                                                                                                                     | 1     | README rule 2, `0001`, `0055`                                                  |
| Audit: `shared.audit_event` with per-row hash; no chain; no general retention (CR-018, CR-024)                                                                                                                                                          | 2     | `0001`, conformance register                                                   |
| Migrations: forward-only, numbered `NNNN_name.sql`, checksum verified, current last `0077`; numbering enforced by CI (STD-001); widening of CHECK lists by drop and re-create                                                                           | 1     | `scripts/migrate.ts`, `docs/ci.md`, `0056`, `0060`, `PROMPT_12` report s2      |
| Data validation rules: database CHECK constraints (closed value lists, hash format, length limits) plus domain validators                                                                                                                               | 1     | `0055` (tool outcome list, hash pattern, notification title length)            |
| Cross-module data access in SQL along edges the DAG forbids (M05 to M02, M07 to M02, M08 to M14, M12 to M04, M15 to M02/M03/M04, M16 to M01/M05/M10) and views over other modules' tables                                                               | 4     | CR-53, CR-70, CR-75, CR-87                                                     |
| Duplicate period source `finance.fiscal_period` and `org.accounting_period`                                                                                                                                                                             | 4     | CR-027                                                                         |
| Assistant conversation, message, memory, proposal and knowledge stores                                                                                                                                                                                  | 3     | no such tables [V absence]                                                     |
| Approval record usable by chat proposals                                                                                                                                                                                                                | 3 / 2 | `ai.approval.recommendation_id` is a required foreign key (KC-02)              |
| Notification kinds beyond five, recommendation kinds beyond the registered ones                                                                                                                                                                         | 2     | `ai.notification` CHECK; `0056`, `0060` re-created `recommendation_kind_check` |
| Database and backup encryption at rest                                                                                                                                                                                                                  | 5     | not verified (SI-03)                                                           |
| Retention for conversation, memory, audit                                                                                                                                                                                                               | 3     | CR-024; decision values 30 and 180 days recorded for conversation and memory   |

## 3. Assistant data classes

| Class                       | Examples                                     | Rule                                                             |
| --------------------------- | -------------------------------------------- | ---------------------------------------------------------------- |
| Authoritative business data | Invoices, stock, receipts, customers         | Owner module only                                                |
| Derived intelligence        | Recommendations, projections, notices, usage | Rebuildable from owners; never overrides them                    |
| Temporary interaction state | Session buffer, proposals before execution   | Expires                                                          |
| Persistent assistant memory | Conversation, preferences, memory items      | Opt-in, per person, expiring                                     |
| Audit-grade records         | Decision log, approvals, executions          | Append-only, owner-decided retention                             |
| Cached information          | Context bundles                              | Keyed by tenant, user, role set, scope, language, source version |

## Correction (ACR-007)

Applied 2026-11-19 on the owner's approval ("all recommended approved hai, apply karo"). Additive: no earlier row is changed; where this section differs from an earlier row, this section governs. Baseline AST-BL-001 version 1.1.0. Request: `closure/WP_T9_CHANGE_REQUEST_PACK.md`.

Every data contract in `03` now carries an authority class (one of the five classes of section 3) and a branch scope. See `03`, section "Authority class and branch scope rows".
