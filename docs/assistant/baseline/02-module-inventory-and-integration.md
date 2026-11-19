# 02 Business Module Inventory, Integration Matrix and API Inventory

Counts of routes were obtained by counting `@Get/@Post/@Put/@Patch/@Delete` decorators in each controller file (`apps/api/src/*.controller.ts`). "Write" here means non-GET; a few POST routes are computations without persistence (for example `POST /ai/voice/parse`, `POST /assistant/chat`), so write counts are an upper bound **[V method, U exactness]**. Nothing was executed.

## 1. Existing Business Module Inventory (D03)

Status columns come from `docs/PROGRESS.md` (generated from module trackers): use cases done / partial / pending / blocked.

| Module                   | Dir           | Use cases D/P/Pe/B | API controller files (routes: read/write)                                                                                                 | Reusable public port surface                                  |
| ------------------------ | ------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| M01 Platform & Franchise | `platform`    | 13/6/1/4 of 24     | `platform` (27: 8/19), `platform-tenant` (8), `platform-ops` (3)                                                                          | tenant status, entitlements, usage                            |
| M02 Identity & Security  | `identity`    | 13/6/0/0 of 19     | `identity` (16), `security` (25: 9/16)                                                                                                    | users, roles, permissions, sessions, devices, approvals       |
| M03 Organisation         | `org`         | 6/4/0/0 of 10      | `org` (56: 25/31)                                                                                                                         | branches, warehouses, series, tax rates, periods, config      |
| M04 Catalogue & Pricing  | `catalogue`   | 20/6/4/0 of 30     | `catalogue` (103: 47/56)                                                                                                                  | products, price lists, search list                            |
| M05 Inventory            | `inventory`   | 32/7/2/1 of 42     | `inventory` (97: 42/55)                                                                                                                   | stock position, batches, movements, transfers, counts         |
| M06 Procurement          | `procurement` | 28/0/0/0 of 28     | `procurement` (113: 48/65)                                                                                                                | POs, receipts, bills, requisition and return drafts, payables |
| M07 Sales/POS            | `sales`       | 17/11/0/2 of 30    | `sales` (84: 39/45)                                                                                                                       | invoices, quotations, orders, returns, `listInvoices`         |
| M08 Customer/CRM/Agri    | `customer`    | 30/5/0/0 of 35     | `crm` (71), `crm-admin` (61), `agri` (39), `portal` (11)                                                                                  | customers, 360, farms, crops, loyalty, portal                 |
| M09 Credit & Collections | `credit`      | 15/0/0/0 of 15     | `collections` (52: 24/28)                                                                                                                 | receipts, ledger, aging, collection plans                     |
| M10 Accounting           | `finance`     | 40/4/0/0 of 44     | `finance` (58), `finance-ops` (59)                                                                                                        | journals, books, cash position, drafts                        |
| M11 Compliance & Tax     | `compliance`  | 16/10/0/0 of 26    | `compliance` (30), `compliance-agri` (95)                                                                                                 | tax summary, returns, alerts, agri compliance                 |
| M12 Workforce            | `hr`          | 10/0/0/0 of 10     | `hr` (75: 35/40)                                                                                                                          | employees, attendance, payroll outlook                        |
| M13 Reports              | `reporting`   | 12/5/0/3 of 20     | `reporting` (29: 22/7), `context` (13: 12/1)                                                                                              | governed reports, context engine                              |
| M14 Communications       | `comms`       | no tracker         | no dedicated controller file; `#comms` is used from `collections`, `crm-admin`, `sales`, `portal`, `compliance-agri` and `ai-actions` [V] | templates, drafts, queue, mock sender                         |
| M15 AI                   | `ai`          | 49/0/0/0 of 49     | 15 `ai*`/`assistant` files, about 210 routes                                                                                              | governance, engines, actions                                  |
| M16 Integration          | `integration` | 25/8/6/0 of 39     | `integration` (52), `integration-ext` (53), `sync` (16), `public-api` (4)                                                                 | connectors, webhooks, offline sync, public API                |

Owners: module owners and approvers are not named anywhere I read **[U]** (see decision D-12).

## 2. Module Integration Matrix (D06)

Columns: **R** exposes read APIs [V], **W** exposes write APIs [V], **Appr** has approval/confirmation semantics [V where cited], **Port** public reusable business service [V = file exists in `modules/*/src/public`], **Gap** missing for an assistant.

| Module | R         | W                    | Approval or control semantics found                                            | Port | Gap / clarification needed                                                                |
| ------ | --------- | -------------------- | ------------------------------------------------------------------------------ | ---- | ----------------------------------------------------------------------------------------- |
| M01    | yes       | yes (platform admin) | franchise lifecycle (suspend, terminate)                                       | yes  | none for a tenant-level assistant; platform actions must never be assistant-reachable [A] |
| M02    | yes       | yes                  | permission model; approvals in `identity/application/approvals.ts` (scope [U]) | yes  | session list/revoke exist (`security.controller.ts`)                                      |
| M03    | yes       | yes                  | accounting period lock blocks postings (DB)                                    | yes  | none                                                                                      |
| M04    | yes       | yes                  | price-change approval threshold **not enforced** (CR-34)                       | yes  | owner decision pending on thresholds                                                      |
| M05    | yes       | yes                  | append-only stock ledger, negative stock blocked (CR-36)                       | yes  | PO/GRN context ports missing (`PROMPT_12` s19)                                            |
| M06    | yes       | yes                  | drafts for requisition and returns; claims                                     | yes  | aggregate read port for PO/GRN status missing                                             |
| M07    | yes       | yes                  | confirm-once credit override (UC-117), price-override permission (0033)        | yes  | tax stub (CR-17, CR-30); tax engine in M11 not yet applied to sales                       |
| M08    | yes       | yes                  | privacy/consent, territory scope                                               | yes  | personal data classification needed for prompts                                           |
| M09    | yes       | yes                  | receipts apply to oldest dues; adjustments (0071)                              | yes  | none found                                                                                |
| M10    | yes       | yes                  | periods locked, journals balance in DB; voucher drafts typed by a person       | yes  | duplicate period source CR-027                                                            |
| M11    | yes       | yes                  | alerts; filing is not automated                                                | yes  | several partial use cases                                                                 |
| M12    | yes       | yes                  | payroll outlook port per PROMPT_12; personal data                              | yes  | withheld whole in the AI context view                                                     |
| M13    | yes       | limited              | governed, masked reports; context projections                                  | yes  | historical snapshots not built                                                            |
| M14    | port only | drafts, queue        | message drafts need approval path (ai action `message`)                        | yes  | no real provider, no dedicated controller [V]; delivery status exists (0047, 0076)        |
| M15    | yes       | yes                  | tiers T0..T3, approval token, second approver                                  | yes  | home of governance; chat not connected to the action registry                             |
| M16    | yes       | yes                  | connector call is idempotent and rate limited (ADR 0021)                       | yes  | providers sandbox/mock                                                                    |

**Operations that modify records and are reachable by an assistant today [V]:** only `add_customer` and `record_payment` (browser tools, after a confirm card) plus UI-state tools. The M15 action registry (7 actions: reorder via requisition draft, price revision, discount, transfer, purchase-return draft, journal voucher draft, message draft) is reachable through `ai-actions.controller.ts` but not from chat.

**Missing integrations [V absence]:** context engine to chat; chat to action registry; any server-side conversation or memory facility; any knowledge retrieval facility; server-side speech facilities.

## 3. Existing API and Service Inventory (D07)

### 3.1 Route inventory by controller

| Controller file                       | Routes (R/W)            | Guard pattern                                                    |
| ------------------------------------- | ----------------------- | ---------------------------------------------------------------- |
| `catalogue`                           | 103 (47/56)             | `RequirePermission` on each route                                |
| `procurement`                         | 113 (48/65)             | same                                                             |
| `inventory`                           | 97 (42/55)              | same                                                             |
| `compliance-agri`                     | 95 (40/55)              | same                                                             |
| `sales`                               | 84 (39/45)              | same                                                             |
| `hr`                                  | 75 (35/40)              | same                                                             |
| `crm` / `crm-admin`                   | 71 (31/40) / 61 (30/31) | same                                                             |
| `finance` / `finance-ops`             | 58 (35/23) / 59 (21/38) | same                                                             |
| `org`                                 | 56 (25/31)              | same                                                             |
| `integration` / `integration-ext`     | 52 / 53                 | same                                                             |
| `collections`                         | 52 (24/28)              | same                                                             |
| `agri`                                | 39 (18/21)              | same                                                             |
| `ai.controller`                       | 29 (17/12)              | `RequirePermission`                                              |
| `compliance`, `reporting`, `platform` | 30, 29, 27              | same                                                             |
| other `ai-*` files                    | 2 to 26 each            | `ai.assistant.use` plus the owning module's permission           |
| `assistant`                           | 2 (chat, chat stream)   | `identity.session.view`                                          |
| `context`                             | 13 (12 read)            | permission per kind (`context-ownership.md`)                     |
| `portal`                              | 11                      | portal token of one customer; **not** the staff permission guard |
| `public-api`                          | 4 (read-only)           | per-franchise API key with scopes, per-key rate limit            |
| `ops`                                 | 1                       | bearer `METRICS_TOKEN`; absent without it                        |
| `app.ts`                              | `live`, `ready`         | public by design                                                 |

Total decorated routes counted: 1,466 across 43 controller files **[V method]** (the 15 `ai*`/`assistant` files hold 209 of them).

### 3.2 Contracts

- Error shape: problem-style via `ProblemFilter`; codes in `packages/kernel/src/errors.ts` (CR-023 notes divergence from D2709 names).
- Idempotency for mutating commands via kernel and `idempotency.ts`.
- OpenAPI served only when `API_DOCS=true` (`README.md`); not read for this baseline [U].
- Assistant contract: `{messages, today?, lang?}` in; blocks, stop reason, model and prompt versions out; SSE events `text`, `done`, `error` (`assistant.controller.ts`, `assistant-core.ts`).

### 3.3 Services and background work

In-process scheduler jobs (`scheduler.ts`, `ai-jobs.ts`, `collections-jobs.ts`, `ai-feeds-jobs.ts`, context projection refresh); worker relays outbox to a queue (`apps/worker`); connectors and webhooks under M16; Python service `services/ai` is a placeholder; `services/voice` empty.
