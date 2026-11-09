# D2801 — Customer Returns, Refunds & Exchange

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for product/finance review. Tax treatment of credit notes needs qualified tax review. |
| Owner / reviewers | Product owner (owner); Finance owner, Inventory lead, Tax advisor, Security owner |
| Sources | D2705–D2708; UC-127, 128, 285, 286, 287, 294; Blueprint V1.0 §9 |
| Depends on | Phase 2.7 accepted; D2705–D2708 |
| Required before | Release R5 (returns); basic return in R3 |

## 1. Scope
Return of sold goods against an invoice, inspection outcome, refund or credit, exchange, credit note, partial returns, batch handling, tax and journal effects, abuse controls. Out of scope: supplier returns (D2802), invoice cancellation (D2706).

## 2. Actors and permissions
CA: sales.return.create (within limit and time window); BM: sales.return.approve, sales.return.override-window; IK: return.inspect; AC: credit-note view; FA: all. Creator cannot approve own over-limit return.

## 3. Return lifecycle
REQUESTED → APPROVED (or auto-approved within limits) → RECEIVED → INSPECTED → COMPLETED; REQUESTED/APPROVED → REJECTED / CANCELLED. Completion creates: credit note, stock movement (if restocked), refund or credit, journals — in one transaction.

## 4. Rules
1. A return references the original invoice line(s); quantity ≤ sold − already returned. No-invoice returns are disabled by default (permission + limit + reason if enabled).
2. Return window (days) is configuration by product class; outside the window needs BM approval. Regulated or non-returnable classes (opened pesticide, seeds after opening, perishables) are flagged non-returnable unless defect; the flag is configuration confirmed by the compliance owner.
3. Inspection outcomes per line: RESTOCK (back to sellable), QUARANTINE (hold pending supplier claim), SCRAP (write-off), SUPPLIER_CLAIM (defect).
4. Batch: the original batch is restocked into the same batch; if expired or quarantined → quarantine automatically.
5. Pricing: refund value = original net price paid (after discounts), tax reversed at the original rates and rule versions; restocking fee optional by policy.
6. Refund modes: original tender (cash, UPI, card via provider refund, D2707), store credit/advance, or reduce receivable for credit sales. Cash refund above a limit needs approval. A card/UPI refund cannot exceed the captured amount.
7. Exchange = return + new sale in a linked pair; price difference collected or refunded; stock movements for both; one combined settlement.
8. Credit note is its own numbered document in a series; it never edits the invoice.
9. Loyalty points earned on returned value are reversed; redeemed points restored per policy.

## 5. Accounting (via D2708)
Restock: Dr Sales returns, Dr Output tax; Cr Cash/Bank/Receivable/Advance; Dr Inventory, Cr COGS (at original issue cost). Scrap: Dr Sales returns/tax, Cr tender; Dr Inventory write-off, Cr COGS reversal not applied — scrap posts expense instead of inventory. Quarantine holds value in inventory-in-quarantine until resolved.

## 6. Abuse controls
Return-rate by cashier and customer dashboards, repeated returns alert, high-value cash refund approval, receipt required, returns outside shift hours flagged, serial/batch must match sold, audit of every override.

## 7. API (illustrative)
POST /sales/returns; POST /sales/returns/{id}:approve|receive|inspect|complete|reject; POST /sales/exchanges; GET /sales/credit-notes/{id}. Errors: RETURN_QTY_EXCEEDS_SOLD, RETURN_WINDOW_EXPIRED, NON_RETURNABLE, REFUND_EXCEEDS_CAPTURED, SELF_APPROVAL_FORBIDDEN.

## 8. Events
SaleReturned, ReturnInspected, CreditNoteIssued, RefundIssued, ExchangeCompleted.

## 9. Tests
Quantity cap across multiple partial returns; window and non-returnable rules; each inspection outcome's stock and journal; refund limits; exchange price difference both ways; batch expiry on restock; tax reversal at original rules; idempotent complete; concurrency of two returns for the same line; loyalty reversal.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2801-OD-01 | Return window and non-returnable classes | Product + Compliance |
| D2801-OD-02 | No-invoice returns allowed? limits | Product + Finance |
| D2801-OD-03 | Restocking fee | Product |
| D2801-OD-04 | Credit-note numbering and tax treatment | Tax advisor |

## 11. Acceptance criteria
- AC-D2801-01: All lifecycle and outcome paths tested with ledger and stock assertions.
- AC-D2801-02: Quantity and refund caps cannot be bypassed.
- AC-D2801-03: Tax reviewer signs credit-note treatment before real use.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
