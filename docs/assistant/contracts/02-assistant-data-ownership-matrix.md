# 02 Assistant Data Ownership Matrix

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

## 1. Existing data (assistant never owns it)

| Data                                                                                                                 | Authoritative owner | Assistant role                      | Store                              | Class                |
| -------------------------------------------------------------------------------------------------------------------- | ------------------- | ----------------------------------- | ---------------------------------- | -------------------- |
| Branches, warehouses, tax, periods, configuration                                                                    | M03 org             | Read                                | `org.*`                            | Internal             |
| Products, prices, brands, tax mapping                                                                                | M04 catalogue       | Read; no price change               | `catalogue.*`                      | Internal             |
| Stock ledger, batches, alerts, transfers                                                                             | M05 inventory       | Read; advice                        | `inventory.*` (append-only ledger) | Internal             |
| Suppliers, orders, receipts, bills, requisitions, returns                                                            | M06 procurement     | Read; drafts (requisition, return)  | `procurement.*`                    | Internal             |
| Invoices, quotations, orders, POS                                                                                    | M07 sales           | Read                                | `sales.*`                          | Internal             |
| Customers, households, farms, complaints                                                                             | M08 customer        | Read; add customer                  | `customer.*`                       | Personal             |
| Receipts, ledger, ageing, interest, collections                                                                      | M09 credit          | Read; record receipt                | `credit.*`                         | Internal to personal |
| Journals, vouchers, banks, periods                                                                                   | M10 finance         | Read; voucher draft                 | `finance.*`                        | Internal             |
| Compliance registers, tax data                                                                                       | M11 compliance      | Read                                | `compliance.*`                     | Internal             |
| Employees, attendance, payroll                                                                                       | M12 hr              | Summaries only                      | `hr.*`                             | Personal             |
| Reports, context projection                                                                                          | M13 reporting       | Read                                | `reporting.*`                      | Derived              |
| Templates, message drafts, queue                                                                                     | M14 comms           | Drafts                              | `comms.*`                          | Personal             |
| Users, roles, permissions, sessions, approvals (M02)                                                                 | M02 identity        | Read own permissions                | `identity.*`                       | Internal to personal |
| Franchise, plan, entitlements                                                                                        | M01 platform        | Read entitlement for quota          | `platform.*`                       | Internal             |
| Connectors, webhooks, sync, alerts                                                                                   | M16 integration     | Read status                         | `integration.*`                    | Internal             |
| Recommendations, approvals, risk signals, notifications, jobs, documents, agronomy knowledge, settings, decision log | M15 ai              | Owner of its own tables             | `ai.*`                             | Mixed                |
| Outbox, processed events, idempotency records, audit events                                                          | shared (kernel)     | Written through kernel helpers only | `shared.*`                         | Audit-grade          |

## 2. Assistant-owned data

| Contract | Data                   | Owner module                                         | Class                                 | Existing store [V] or future [P]                                                                                                  |
| -------- | ---------------------- | ---------------------------------------------------- | ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| ADC-01   | Assistant session      | MOD-001 (client state), MOD-006 (server reference)   | Internal                              | None server-side today; browser memory only [V `assistant-memory.js`]                                                             |
| ADC-02   | Conversation           | MOD-012                                              | Personal                              | None [V absence]                                                                                                                  |
| ADC-03   | Message                | MOD-001 (wire), MOD-012 (stored)                     | Personal                              | Wire form exists: role, content text or blocks (text, tool_use, tool_result) [V `validateConversation`]; stored form none         |
| ADC-04   | Interaction context    | MOD-005 (hints), MOD-004 (facts), MOD-006 (assembly) | Internal (hints), per element (facts) | Transient; context service output exists [V `context-data.ts`]                                                                    |
| ADC-05   | User preferences       | MOD-018                                              | Internal                              | Language and theme in the app [V `set_language`, `set_theme` tools]; assistant preferences none                                   |
| ADC-06   | Memory reference       | MOD-012                                              | Personal                              | None [V absence]                                                                                                                  |
| ADC-07   | Tool definition        | MOD-008                                              | Internal                              | `TOOLS` (14) and `ToolRegistry`, `ACTIONS` (7) [V]                                                                                |
| ADC-08   | Tool execution request | MOD-009                                              | Per class                             | Chat tool arguments in the browser [V]; registry action payload in `ai.recommendation.payload` [V]                                |
| ADC-09   | Tool execution result  | MOD-009, MOD-015                                     | Audit                                 | `ai.tool_invocation` (outcome, hashes, summary, duration) [V]; `ai.outcome` [V]                                                   |
| ADC-10   | Approval reference     | MOD-010                                              | Audit                                 | `ai.approval`: nonce, recommendation id, actor, action, payload hash, tool version, policy version, approved time [V]             |
| ADC-11   | Audit reference        | MOD-016                                              | Audit                                 | `ai.tool_invocation`, `shared.audit_event` with per-row hash [V]                                                                  |
| ADC-12   | Knowledge reference    | MOD-011                                              | Internal                              | Agronomy knowledge workflow tables [V `ai.agro_knowledge*`]                                                                       |
| ADC-13   | AI usage record        | MOD-016, MOD-017, MOD-007                            | Internal                              | Calls counted against `ai.setting.monthly_quota` and decision log durations [V]; tokens none                                      |
| ADC-14   | Proactive notification | MOD-014                                              | Internal to personal                  | `ai.notification` with kind, severity, title (3-200), body (max 2000), link, branch, needs_permission, dedupe key, read marks [V] |

## 3. Ownership rules

1. A responsibility has one owner; a second module reads through a contract, never through the other's tables.
2. The assistant never copies business records as truth; projections and caches are derived.
3. A conflict (two owners, or an owner that cannot hold the needed data) is recorded in `15` and not resolved silently.

## Correction (ACR-005)

Applied 2026-11-19 on the owner's approval ("all recommended approved hai, apply karo"). Additive: no earlier row is changed; where this section differs from an earlier row, this section governs. Baseline AST-BL-001 version 1.1.0. Request: `closure/WP_T9_CHANGE_REQUEST_PACK.md`.

Where this matrix lists two modules for ADC-01, ADC-03, ADC-04, ADC-09 or ADC-13, the first module named in `03`, section "One owner per data contract", is the owner and the others are consumers or hosts.
