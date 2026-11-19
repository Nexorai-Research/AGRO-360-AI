# 11 Audit and Accountability Specification

Status: **PROPOSED security architecture, Prompt 04. Documentation only; no code, schema, configuration, authentication or authorization logic changed; no security test was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider, model or third-party security service is selected. Legend: **[V]** verified in the repository (path given), **[P]** proposed control (not implemented), **[U]** unknown. Approved inputs reused, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `decisions/`. Index: [README.md](README.md).

## 1. Verified basis

- `ai.tool_invocation`: tenant, actor (null for scheduled system runs), tool, tool version, outcome (OK, DENIED, INVALID, ERROR, TIMEOUT), input hash, output hash, summary, duration, correlation id, model version, prompt version, created time; row-level security; insert and select only for the application role; update and delete blocked by trigger [V `0055_m15_ai_foundation.sql`].
- `ai.approval` append-only [V]. `shared.audit_event`: tenant, actor, action, target, outcome, correlation, detail, time, **per-row hash**, immutability trigger, row-level security [V `0001_kernel_and_tenancy.sql`].
- No hash chain over rows and no general retention or export policy for platform audit [V CR-018, CR-024].
- The decision log stores sizes, tool names and hashes, never conversation text [V `assistant.controller.ts`].

## 2. Required capture versus existing

| Required field                      | Existing                                                     | Status                                                       |
| ----------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------ |
| User identity                       | `actor_id` in `ai.tool_invocation`, `shared.audit_event` [V] | Exists                                                       |
| Tenant identity                     | `tenant_id` on every audit row [V]                           | Exists                                                       |
| Session reference                   | Not recorded in the decision log [V columns]                 | Gap: add reference (session id or hash) [P]                  |
| Request correlation                 | `correlation_id` [V]                                         | Exists                                                       |
| Requested action and tool           | `tool`, `tool_version`, summary [V]                          | Exists for turn level; per-tool-call rows [P]                |
| Permission decision                 | `outcome` includes OK, DENIED, INVALID, ERROR, TIMEOUT [V]   | Partly: reason code [P]                                      |
| Approval reference                  | `ai.approval` rows [V] not linked from decision rows [U]     | Link [P]                                                     |
| Execution result and failure reason | `outcome`, `summary`, hashes [V]                             | Failure reason class [P]                                     |
| Outcome verification                | `ai.outcome` [V]                                             | Link to execution [P]                                        |
| Timestamps                          | `created_at`, `at` [V]                                       | Exists; request, approval and execution times separately [P] |

## 3. Approach appropriate to the existing architecture

Tamper evidence today is: append-only enforcement in the database, restricted grants and a per-row hash computed by trigger. That detects edits of a row only if the hash is recomputed; it does not detect deletion of rows by a privileged database user. The owner decision on a chain or equivalent (PD-10, SI-04) is open; until then compensating controls are restricted database privileges, backups and the audit-completeness test (ST-21). No integrity mechanism is prescribed here.

## 4. Requirements

| ID     | Requirement                                                                                                                                 |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| AUD-R1 | Record every turn and tool outcome with the fields above (SEC-AUD-01)                                                                       |
| AUD-R2 | Records are append-only and hold no conversation text unless history is enabled (SEC-AUD-02)                                                |
| AUD-R3 | Audit write failure blocks writes and approvals (SEC-AUD-03)                                                                                |
| AUD-R4 | Access to audit is limited to `ai.audit.view` and platform roles and is logged (SEC-AUD-04)                                                 |
| AUD-R5 | Integrity: per-row hash retained; chain or equivalent per owner decision (SEC-AUD-05)                                                       |
| AUD-R6 | Retention defined by the owner and applied; the application role cannot delete (SEC-AUD-06)                                                 |
| AUD-R7 | Audit tables keep row-level isolation per tenant (SEC-TEN-08)                                                                               |
| AUD-R8 | Security events (denied, tampered, replayed, injection suspected) also go to the existing security event and incident facility (SEC-INC-02) |
