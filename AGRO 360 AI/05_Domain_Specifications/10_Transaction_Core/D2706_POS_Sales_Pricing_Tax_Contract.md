# D2706 — POS Sales, Pricing & Tax Contract

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for product/finance review. Tax calculation content and invoice numbering depend on qualified tax review (ADR-A9) and jurisdiction decisions. |
| Owner / reviewers | Product owner (owner); Finance owner, Tax advisor, Inventory lead, Security owner, QA lead |
| Sources | D2701, D2702, D2705, D2708; UC-111–121, 127–133; Blueprint V1.0 §9.1 |
| Depends on | D2705, D2708; tax/invoice ADRs |
| Required before | R3 |
| Assumptions | Invoice finalise is one atomic transaction; prices and taxes are snapshotted on the lines |

## 1. Scope
POS billing flow, price resolution, discount rules, tax interface, invoice finalisation contract, hold/resume, cancellation, credit-sale check, stock validation and numbering. Payment details are in D2707; returns in D2801.

## 2. Actors and permissions
| Actor | Permissions |
|---|---|
| Cashier (CA) | sales.invoice.create, sales.hold, sales.discount (within limit) |
| Branch manager (BM) | sales.discount.approve, sales.price.override, sales.invoice.cancel |
| Accountant (AC) | sales.invoice.view, sales.register |
| Auditor | read only |
Shift must be open for cash-handling cashiers when shift control is enabled.

## 3. Sale states
| State | Meaning | Effects |
|---|---|---|
| DRAFT | Cart being built; may be held and resumed | none |
| FINALIZED | Committed and numbered | stock, receivable, journal, tax data |
| CANCELLED | Draft discarded, or finalized invoice cancelled by controlled reversal | reversal effects if previously finalized |
FINALIZED invoices are immutable; correction is a return/credit note (D2801) or controlled cancellation.

## 4. Price resolution
Order (first match wins): customer-specific price list → branch price list → tier/wholesale list → base price, each effective on the invoice date and quantity break. The invoice line stores `unit_price`, `price_source` and `price_list_version`. A manual price override needs permission, reason and optional approval and is audited. Prices below the floor-margin policy require approval.

## 5. Discounts
Line or bill discount in percent or amount; limits by role (approval limits); promotional schemes applied by rule (S02). Approval binds to the exact line payload. Discount allocation to lines for tax is proportional. All discounts are stored explicitly (no hidden price edits).

## 6. Tax interface
`TaxCalculator.calculate(lines, supplier_state, customer_state?, date)` returns per line: taxable value, tax components, rate, rule id and rule version, and the document type (TAX_INVOICE or BILL_OF_SUPPLY). Mixed baskets may split into two documents or one document with exempt lines, per jurisdiction rule. Calculation is deterministic and effective-dated; the rule version is stored on the line. Rounding rule (line vs invoice level) is configuration confirmed by the tax advisor. The system does not embed rates; rates are configured data.

## 7. Compliance gate
Before finalise: `RestrictionEvaluator` checks regulated/restricted products, licence validity, customer eligibility and quantity limits (UC-129, UC-207). A failure returns the rule id, version, reason and evidence reference; override requires an authorised role and is audited.

## 8. Stock validation and selection
For each stock-tracked line: select batches by FEFO (D2705) or accept the manual batch if permitted; verify availability (available = on_hand − reserved); block expired/quarantined batches. Insufficient stock → 409 with the available quantity.

## 9. Credit sale
For credit tender: `CreditCheck(customer, amount)` returns allowed/hold/over-limit with limit, outstanding and overdue; over-limit or on-hold requires approval within the approver's limit. A credit sale creates a receivable line in the same transaction.

## 10. Finalise contract (single transaction)
```
POST /sales/invoices:finalize  (Idempotency-Key, client_command_id, expected_version)
1 validate shift, permissions, customer, lines
2 resolve prices, discounts, taxes (snapshot)
3 compliance gate; credit check
4 allocate document number (series row lock)
5 StockPoster.issue(lines) with FEFO batches
6 persist invoice, lines, payment/tender rows
7 PostingPort.post(sale events) ; receivable via Credit port
8 audit event; outbox: InvoiceCommitted
COMMIT  -> response: invoice id, number, totals, stock/journal status
async: PDF, message, loyalty, projections
```
A repeat call with the same key returns the original response. A failure at any step rolls back the whole operation. Totals shown to the cashier are recomputed server-side and must equal the client preview or the call returns a price-changed error.

## 11. Hold, resume, cancel
Hold stores a draft with no stock effect (expires by policy). Resume rechecks prices and stock. Cancel before finalise discards the draft. Cancel after finalise: only by BM/AC/FA within the time limit, with reason, via reversal journal and compensating stock movements (or credit note), and it keeps the invoice number as CANCELLED (no reuse).

## 12. Numbering (pending ADR-A9)
Series per branch, document type and financial year; allocated inside the commit transaction; designed to be gapless. Gap, void and cancelled-number policy awaits the tax advisor. Offline blocks are reserved per device later.

## 13. Receipt and print
PDF and thermal print are generated asynchronously from the stored invoice; a failure to print never rolls back the sale; re-print is audited.

## 14. Error codes (selected)
STOCK_INSUFFICIENT, PRICE_CHANGED, DISCOUNT_EXCEEDS_LIMIT, CREDIT_LIMIT_EXCEEDED, RESTRICTED_PRODUCT, LICENCE_INVALID, SHIFT_CLOSED, PERIOD_LOCKED, SERIES_NOT_CONFIGURED, DUPLICATE_COMMAND (returns original).

## 15. Test strategy
Price precedence; discount limits and approval binding; tax examples from the tax advisor; restricted-product block; FEFO selection; credit-limit paths; atomicity (inject failure at each step → nothing persisted); idempotent finalise; concurrent sale of last unit; cancellation reversal; numbering uniqueness under concurrency; tenant isolation.

## 16. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2706-OD-01 | Jurisdiction, tax rules, rounding level | Product + Tax advisor |
| D2706-OD-02 | Cancellation time limit and number policy | Finance + Tax advisor |
| D2706-OD-03 | Mixed-basket handling (split vs single document) | Tax advisor |
| D2706-OD-04 | Hold expiry and resume rules | Product |
| D2706-OD-05 | Floor-margin policy scope | Product + Finance |

## 17. Acceptance criteria
- AC-D2706-01: Finalise is atomic, idempotent and passes failure-injection tests.
- AC-D2706-02: Price, discount, tax and compliance rules behave per examples signed by owners.
- AC-D2706-03: No oversell under concurrency.
- AC-D2706-04: Reviewer records decision; tax content signed by a qualified person before real invoicing.

## 18. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold template |
| 0.2 | 2026-11-01 | Domain content authored |
