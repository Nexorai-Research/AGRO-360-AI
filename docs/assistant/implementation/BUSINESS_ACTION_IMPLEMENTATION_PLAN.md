# Business Action Implementation Plan

Status: **PLANNING DOCUMENT, Prompt 08. Documentation only: no application source, schema, migration, dependency, CI workflow, configuration or existing document was changed by this phase.** Scope: AGRO 360 AI Intelligent Business Assistant only; the three products excluded by Prompt 03 section 2 are outside every work package. No technology, provider or model is selected; unresolved items are recorded as decision dependencies. Baseline: AST-BL-001 v1.0.0 (`governance/`). Index: [IMPLEMENTATION_MASTER_PLAN.md](IMPLEMENTATION_MASTER_PLAN.md).

Action classes are the approved ones (A read, B prepare or draft, C approved execution, D restricted or prohibited). Workflows are planned **only** where a route was verified in the repository; permissions were read from the route decorators on 2026-11-18. The assistant never calls a model-chosen data operation: every step goes through an owner route or public port under the person's authority.

## 1. Sequence

| Order | Work package   | Class   | Content                                                               | Status                        |
| ----- | -------------- | ------- | --------------------------------------------------------------------- | ----------------------------- |
| 1     | WP-T3a, WP-T3d | A, B, D | Catalogue with classes; server-side validation and refusal of class D | READY AFTER PREREQUISITES     |
| 2     | WP-T13a        | A       | Read tools over verified routes                                       | READY AFTER PREREQUISITES     |
| 3     | WP-F3          | A, C    | Role by tool authorization matrix                                     | READY AFTER PREREQUISITES     |
| 4     | WP-T10a        | all     | Audit completeness                                                    | READY AFTER PREREQUISITES     |
| 5     | WP-T3b         | C       | Proposal, approval, governed execution, verification                  | BLOCKED (VF-01, VF-02, VF-04) |
| 6     | WP-T13b        | B       | Requisition and purchase-return drafts                                | BLOCKED (follows WP-T3b)      |
| 7     | WP-T13c        | B, C    | Registry actions and recommendations                                  | BLOCKED (follows WP-T3b)      |

Class D is implemented as **refusal** in WP-T3d and tested in WP-T14b; nothing executes it.

## 2. Plannable workflows (verified routes)

| Class                | Workflow                                                                                                      | Verified route(s)                                                                                                                        | Permission(s) read from the route             | Work package           | Status                        |
| -------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------- | ----------------------------- |
| A READ               | Sales and invoices                                                                                            | GET /sales/invoices; GET /reports/sales-register                                                                                         | `sales.view`, `reports.sales`                 | WP-T13a                | READY AFTER PREREQUISITES     |
| A READ               | Stock, batches, alerts                                                                                        | GET /inventory/stock; GET /inventory/batches; GET /alerts                                                                                | `inventory.view`                              | WP-T13a                | READY AFTER PREREQUISITES     |
| A READ               | Customers and ledger                                                                                          | GET /customers; GET /customers/:id/ledger                                                                                                | `customer.view`, `customer.ledger.view`       | WP-T13a                | READY AFTER PREREQUISITES     |
| A READ               | Receivables ageing                                                                                            | GET /reports/receivables/aging                                                                                                           | `reports.receivables`                         | WP-T13a                | READY AFTER PREREQUISITES     |
| A READ               | Payables ageing                                                                                               | GET /procurement/reports/payables-aging                                                                                                  | `purchase.supplier.ledger.view`               | WP-T13a                | READY AFTER PREREQUISITES     |
| A READ               | Expiry risk and reorder advice                                                                                | GET /ai/stock/expiry-risk; GET /ai/forecast/explain                                                                                      | `ai.assistant.use`                            | WP-T13a                | READY AFTER PREREQUISITES     |
| A READ               | Cash position and finance context                                                                             | GET /context/finance                                                                                                                     | `reports.financial`                           | WP-T13a                | READY AFTER PREREQUISITES     |
| A READ               | Interest runs (read only)                                                                                     | GET /credit/interest-runs                                                                                                                | `credit.interest`                             | WP-T13a (R1 extension) | TO BE CONFIRMED (R1)          |
| B PREPARE            | Purchase requisition draft                                                                                    | POST /procurement/requisitions                                                                                                           | `purchase.order.create`                       | WP-T13b                | BLOCKED (VF-01)               |
| B PREPARE            | Purchase return draft                                                                                         | POST /procurement/purchase-return-drafts                                                                                                 | `purchase.return.create`                      | WP-T13b                | BLOCKED (VF-01)               |
| B PREPARE            | Registry drafts (price revision, expiry discount, transfer, return, accounting entry draft, campaign message) | POST /ai/recommendations/{price-revision, expiry-discount, expiry-transfer, expiry-return, accounting-entry, campaign-message, transfer} | `ai.assistant.use` (registry creation routes) | WP-T13c                | BLOCKED (VF-01)               |
| C APPROVED EXECUTION | Add customer                                                                                                  | POST /customers                                                                                                                          | `customer.create`                             | WP-T3b                 | BLOCKED (VF-01, VF-02, VF-04) |
| C APPROVED EXECUTION | Record customer payment                                                                                       | POST /receipts                                                                                                                           | `receipt.create`                              | WP-T3b                 | BLOCKED (VF-01, VF-02)        |
| C APPROVED EXECUTION | Decide and execute a recommendation or action                                                                 | POST /ai/recommendations/:id/approve, /execute; POST /ai/actions/:id/approve, /execute                                                   | `TO BE CONFIRMED`                             | WP-T13c                | BLOCKED (VF-01)               |

## 3. Not planned (no verified capability or owner decision)

| Item                                                                                                               | Reason                                                                                                  |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| POS billing by the assistant                                                                                       | Class D by owner decision (excluded)                                                                    |
| Posting journals, supplier payments, payroll, tax filing, price changes taking effect, direct stock-ledger changes | Class D (never executed)                                                                                |
| Quotation or order drafts                                                                                          | Module supports them (migration 0036) but no verified assistant route or contract; TO BE CONFIRMED      |
| Customer statement as a tool                                                                                       | Statement routes exist (`GET /customers/:id/statement`); tool contract not yet defined; TO BE CONFIRMED |
| Goods-receipt aggregate answers                                                                                    | Read port missing (KC-06, MD-04)                                                                        |
| Real outbound messages                                                                                             | Mock provider; not available                                                                            |

## 4. Mandatory controls and where each is delivered

| Control                              | Delivered by                                                       | Verification                  |
| ------------------------------------ | ------------------------------------------------------------------ | ----------------------------- |
| Existing business authorization      | Owner endpoints (unchanged); WP-F3 matrix                          | ST-03                         |
| User and tenant isolation            | WP-F2; tenant from token only                                      | ST-04 to ST-07                |
| Explicit confirmation                | Card with system-read values; WP-T6c for voice                     | ST-24                         |
| Approval for high-impact operations  | WP-T3b (blocked)                                                   | ST-15                         |
| Financial and accounting integrity   | No assistant posting; owner services only                          | `validation/10`; fitness test |
| Inventory and credit integrity       | Reads only; no ledger or credit mutation                           | fitness test                  |
| Idempotency and duplicate prevention | Key per confirmation; WP-F0 coverage test                          | ST-16                         |
| Audit trail                          | WP-T10a                                                            | ST-21                         |
| Authoritative outcome verification   | Re-read after execution in WP-T3b                                  | `contracts/11` rule 5         |
| Failure recovery and reconciliation  | WP-F5, timeout read-back; reconciliation uses owner module reports | ST-25                         |
| No direct mutation by a model        | Single caller MOD-009; no direct data access in assistant code     | fitness test (WP-F0)          |
