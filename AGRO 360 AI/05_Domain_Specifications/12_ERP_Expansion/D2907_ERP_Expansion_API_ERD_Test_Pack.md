# D2907 — ERP Expansion API / ERD / Test Pack

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored contract/data/test summary for the ERP expansion wave (R5). Machine-readable files generated at implementation. |
| Owner / reviewers | Solution architect (owner); QA lead, Finance owner, Inventory lead |
| Sources | D2901–D2906; D2702, D2709, D2712, S02, S03 |
| Depends on | D2901–D2906 |
| Required before | ERP expansion exit |

## 1. Entities (additions to D2702)
| Table | Key columns |
|---|---|
| catalogue.attribute_set / attribute_value | set per product type; typed values per product |
| catalogue.bundle / bundle_line | bundle sku, component sku, qty, allocation rule |
| inventory.transfer / transfer_line | source/destination warehouse, status, dispatched_at, received_at, difference |
| inventory.count / count_line, inventory.handling_event | per D2902, UC-G06 |
| procurement.planning_parameter, procurement.suggestion | sku, warehouse, reorder, safety, max, multiple; suggestion with inputs jsonb |
| procurement.rfq / supplier_quote / rfq_award | per UC-G04/G05 |
| customer.customer, household, consent, complaint, visit, group | per D2904 |
| finance.expense, petty_cash, voucher, bank_statement, bank_match | per D2905, S03 |
| reporting.metric_definition, saved_view, schedule | per D2906 |
All follow D2702 conventions (tenant_id, composite FK, RLS, audit).

## 2. Endpoint families
| Family | Examples | Permission group |
|---|---|---|
| Catalogue | POST /catalogue/uom-conversions, /price-lists:publish, /bundles | catalogue.*, pricing.* |
| Warehouse | POST /inventory/transfers (:approve/:dispatch/:receive), /counts (:freeze/:submit/:approve) | inventory.* |
| Planning | GET /procurement/suggestions, :convert, PUT /planning-parameters | purchase.plan |
| RFQ | POST /procurement/rfqs (:send/:award) | purchase.rfq |
| CRM | POST /customers, :merge, :anonymize, /consents | crm.* |
| Finance | POST /finance/expenses, /vouchers, /bank/statements, /bank/reconcile | finance.* |
| Reporting | GET /reports/{id}, /metrics/{id}, POST exports/schedules | reports.* |
Standards, envelope and errors per D2709.

## 3. Events
TransferDispatched/Received, CountPosted, SuggestionGenerated/Converted, RFQAwarded, ConsentWithdrawn, ExpenseApproved, VoucherPosted, BankMatched, ReportDelivered, PriceListPublished.

## 4. Test pack
| ID | Scenario |
|---|---|
| CAT-T01 | UOM conversion round trip and precision rejection |
| CAT-T02 | Price precedence and effective dating across list types |
| CAT-T03 | Bulk import idempotency and error report |
| WH-T01 | Transfer conserves stock across source/in-transit/destination |
| WH-T02 | Count variance with movements during count |
| PLN-T01 | Reorder/safety formulas match worked examples |
| RFQ-T01 | Award is idempotent; non-lowest award requires reason |
| CRM-T01 | Merge keeps ledgers consistent; consent enforcement on all channels |
| FIN-T10 | Expense/voucher posting and period lock |
| FIN-T11 | Bank import idempotent; matching rules; exceptions |
| REP-T01 | Every metric reconciles to its source |
| SEC-T10 | Permission and cross-tenant tests on all endpoints above |

## 5. Regression
D2712 suites remain green; contract tests for changed schemas; migration test on populated database.

## 6. Open decisions
Inherited from D2901–D2906.

## 7. Acceptance criteria
- AC-D2907-01: Schemas and contract tests exist for each endpoint/event.
- AC-D2907-02: Test IDs implemented with archived evidence.
- AC-D2907-03: Reviewer records decision.

## 8. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
