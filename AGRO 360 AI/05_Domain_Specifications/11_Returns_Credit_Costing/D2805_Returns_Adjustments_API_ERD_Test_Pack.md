# D2805 — Returns & Adjustments API, ERD & Test Pack

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored contract/data/test summary for Phase 2.8. Machine-readable files generated at implementation. |
| Owner / reviewers | Solution architect (owner); QA lead, Finance owner, Inventory lead |
| Sources | D2801–D2804; D2702, D2709, D2712 |
| Depends on | D2801–D2804 |
| Required before | Phase 2.8 exit |

## 1. Entities (additions to D2702)
| Table | Key columns | Constraints |
|---|---|---|
| sales.return | id, tenant_id, branch_id, invoice_id?, customer_id?, number, status, reason, requested_by, approved_by, completed_at | status per D2801 |
| sales.return_line | id, return_id, invoice_line_id?, sku_id, batch_id, qty_base, outcome (RESTOCK/QUARANTINE/SCRAP/SUPPLIER_CLAIM), refund_amount | Σ returned per invoice_line ≤ sold (trigger/check in tx) |
| sales.credit_note | id, return_id?, number, customer_id, amount, tax breakdown, status | numbered series; immutable |
| sales.refund | id, return_id, mode, amount, payment_ref | ≤ captured for provider modes |
| procurement.supplier_return / _line | return: supplier_id, grn_id, status, reason; line: grn_line_id, batch_id, qty_base, unit_cost | Σ ≤ received − consumed |
| procurement.debit_note | id, supplier_return_id, number, amount, status | immutable |
| procurement.supplier_claim | id, supplier_id, type, amount_claimed, amount_accepted, amount_received, status, aging_date | |
| credit.write_off | id, customer_id, amount, reason, requested_by, approved_by | maker-checker |
| inventory.landed_cost / cost_layer | landed: grn_id/bill_id, basis, amount; layer: batch_id, qty, unit_cost | |
All tables follow the conventions in D2702 (tenant_id, RLS, composite FKs).

## 2. Endpoints
| ID | Method + path | Permission | Idempotent |
|---|---|---|---|
| RET-01 | POST /sales/returns | sales.return.create | yes |
| RET-02 | POST /sales/returns/{id}:approve / :receive / :inspect / :complete / :reject | role-specific | yes |
| RET-03 | POST /sales/exchanges | sales.return.create | yes |
| RET-04 | GET /sales/credit-notes/{id} | sales.invoice.view | — |
| SUP-01 | POST /procurement/returns | purchase.return.create | yes |
| SUP-02 | POST /procurement/returns/{id}:approve / :dispatch / :acknowledge / :settle | role-specific | yes |
| SUP-03 | POST /procurement/claims | purchase.claim | yes |
| CRD-01 | GET /credit/accounts/{customer}/check | sales.invoice.create | — |
| CRD-02 | POST /credit/write-offs / :approve | credit.writeoff | yes |
| CST-01 | POST /inventory/landed-costs | inventory.cost.manage | yes |
| CST-02 | GET /inventory/valuation | inventory.value.view | — |
Errors: RETURN_QTY_EXCEEDS_SOLD, RETURN_WINDOW_EXPIRED, NON_RETURNABLE, REFUND_EXCEEDS_CAPTURED, SUPPLIER_RETURN_EXCEEDS_RECEIVED, WRITE_OFF_LIMIT_EXCEEDED, SELF_APPROVAL_FORBIDDEN.

## 3. Events
SaleReturned, CreditNoteIssued, RefundIssued, PurchaseReturned, DebitNoteIssued, ClaimRaised, ClaimSettled, DebtWrittenOff, LandedCostAllocated, InventoryRevalued — envelope per D2709.

## 4. Lifecycle diagrams
Customer return: REQUESTED → APPROVED → RECEIVED → INSPECTED → COMPLETED. Supplier return: DRAFT → APPROVED → DISPATCHED → ACKNOWLEDGED → SETTLED. Write-off: REQUESTED → APPROVED/REJECTED → POSTED.

## 5. Test pack (IDs)
| ID | Scenario |
|---|---|
| RTN-01 | Partial returns never exceed sold quantity (sequential and concurrent) |
| RTN-02 | Each outcome (restock, quarantine, scrap, claim) produces expected movements and journals |
| RTN-03 | Refund caps for provider modes |
| RTN-04 | Exchange price difference both ways |
| RTN-05 | Batch expiry on restock → quarantine |
| SRT-01 | Supplier return caps and original batch cost |
| SRT-02 | Credit note equal / less / greater than expected |
| SRT-03 | Recall bulk return creation |
| CRD-01 | Exposure and hold paths; concurrent near-limit sales |
| CRD-02 | Allocation caps, reversal, cheque bounce |
| CRD-03 | Write-off maker-checker and journal |
| CST-01 | Worked costing examples signed by Finance |
| CST-02 | Landed cost after sale |
| CST-03 | Valuation equals GL |
| SEC-01 | Permission and cross-tenant tests on all endpoints above |
| IDM-01 | Replay of every command creates no second effect |

## 6. Regression
Phase 2.7 suites (D2712) must stay green; contract tests for changed schemas; migration test on populated database.

## 7. Open decisions
Inherited from D2801–D2804.

## 8. Acceptance criteria
- AC-D2805-01: Every endpoint and event above has schema files and contract tests.
- AC-D2805-02: Test IDs in §5 implemented and passing with archived evidence.
- AC-D2805-03: Reviewer records decision.

## 9. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
