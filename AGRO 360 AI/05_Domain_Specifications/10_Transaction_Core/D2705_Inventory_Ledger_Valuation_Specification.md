# D2705 — Inventory Ledger & Valuation Specification

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for inventory/finance review. Costing sections depend on ADR-A8 (approved pending qualified finance review). |
| Owner / reviewers | Inventory lead (owner); Finance owner, Solution architect, QA lead |
| Sources | D2701, D2702; Blueprint V1.0 §8.2, §8.4; ADR-A5, A6, A7, A8 |
| Depends on | D2701, D2702 |
| Required before | R1 implementation |
| Assumptions | Weighted-average cost per (warehouse, SKU) with batch cost layers recorded; negative stock blocked by default |

## 1. Purpose and boundary
Defines how stock changes: movement types, posting algorithm, balance projection, reservations, FEFO, concurrency, reconciliation and valuation. Inventory never writes the financial journal; it requests posting through PostingPort (D2708).

## 2. Movement catalogue
| Type | Sign | Source document | Needs batch | Notes |
|---|---|---|---|---|
| OPENING | + | opening stock entry | if tracked | One-time per warehouse/SKU; approval required |
| GRN_RECEIPT | + | grn_line (accepted qty) | if tracked | Unit cost from PO/bill landed cost |
| SALE_ISSUE | − | invoice_line | if tracked | FEFO-selected batch |
| SALE_RETURN_IN | + | sales return line | if tracked | Restock, quarantine or scrap decided at return (D2801) |
| PURCHASE_RETURN_OUT | − | purchase return line | if tracked | |
| TRANSFER_OUT / TRANSFER_IN | − / + | transfer line | if tracked | Two movements; in-transit state between |
| ADJUST_PLUS / ADJUST_MINUS | + / − | adjustment line | if tracked | Needs approval (maker-checker) |
| COUNT_VARIANCE | ± | count line | if tracked | After approved variance |
| QUARANTINE_OUT / QUARANTINE_IN | − / + | quarantine action | yes | Moves between sellable and quarantine bucket |
| DAMAGE_WRITEOFF | − | damage record | if tracked | Posts expense |
| REVERSAL | opposite | original movement | same as original | Links `reversal_of_id`; never edits |
Every movement stores source type/id/line id, txn qty, txn UOM, factor used, qty in base UOM, actor and idempotency key.

## 3. Posting algorithm (single transaction)
```
postMovements(lines[], ctx):
  sort lines by (warehouse, sku, batch)            -- fixed lock order, avoids deadlocks
  for each line:
     convert txn qty -> base qty using the conversion valid at posting date
     if sign < 0:
         UPDATE stock_balance SET on_hand = on_hand - :q
          WHERE key = :key AND (on_hand - reserved) >= :q          -- atomic guard
         rows = 0 -> policy: reject (default) | allow if negative-stock exception active
     else:
         INSERT ... ON CONFLICT (key) DO UPDATE SET on_hand = on_hand + :q
     INSERT stock_movement(...)                  -- unique (source_type, source_line_id, movement_type)
  call PostingPort.post(valuation events)         -- same transaction
  write outbox: StockMovementPosted
```
Balance and movement are written together; an async balance is not allowed (it would permit overselling).

## 4. Reservations
- Reserve increases `reserved`, never `on_hand`; fails if available < qty.
- Each reservation has `expires_at`; a worker releases expired ones and emits StockReleased.
- Consume at invoice/dispatch converts reservation into an issue movement in the same transaction.
- Reservations on the same document are replaced, not stacked (idempotent by source).

## 5. FEFO and batch rules
1. Candidate batches: ACTIVE, not expired, not quarantined, available > 0, same warehouse.
2. Order by expiry ascending, then received date, then batch id.
3. Allocate across batches until qty satisfied; if a batch expires within a configurable warning window, show a warning but allow when policy permits.
4. Expired or recalled batches cannot be sold; selling near-expiry stock can require approval (config).
5. Manual batch choice by the cashier is allowed only with permission and is audited.
6. Untracked SKUs use the zero batch.

## 6. Negative stock (ADR-A7)
Default: blocked. Exception: a branch-level policy flag (approved by BM/FA) allows negative on-hand for named SKU classes for a limited period; every negative movement is tagged, creates an exception item, and valuation uses last known cost. Offline replay that would go negative becomes a review item, not a silent success.

## 7. Valuation and costing (pending finance confirmation)
- Method: weighted average per (tenant, warehouse, SKU): `new_avg = (on_hand×avg + in_qty×in_cost) / (on_hand + in_qty)` on each inbound; outbound issues at current average.
- Batch cost layers are recorded (batch id, unit cost, qty) for traceability, recall impact and batch profitability; they do not change the average method unless Finance changes the strategy.
- Landed cost (freight, duty, handling) is allocated to GRN lines by value or quantity (policy) when the bill is matched; an allocation after issues creates a revaluation entry, not a rewrite of past movements.
- Returns: customer return re-enters at the original issue cost; supplier return leaves at the original receipt cost of that batch.
- Rounding: cost stored to 6 decimals; extended value rounded to currency precision per line; difference carried by a rounding account (D2708).
- A `CostingStrategy` port allows FIFO or standard cost later without schema change.

## 8. Counts, adjustments, transfers
- Count: freeze (optional), capture counts, compute variance vs system at freeze time, approval, post COUNT_VARIANCE; movements after freeze are reconciled into the variance.
- Adjustment: request → approver (different user) → post; reason code mandatory.
- Transfer: OUT posts at source (to in-transit), IN posts at destination on receipt; difference at receipt creates a discrepancy item.

## 9. Reconciliation
Nightly: for each (warehouse, SKU, batch) `Σ movements = on_hand`; any mismatch creates an exception and an alert; inventory-to-GL reconciliation compares valuation total with inventory control account (UC-090). Rebuild tool recomputes balances from movements (admin, audited, dry-run first).

## 10. Events
StockMovementPosted, StockReserved, StockReleased, BatchQuarantined, BatchNearExpiry, CountPosted, TransferReceived, NegativeStockRaised. Payload excludes personal data; carries tenant, warehouse, sku, batch, qty_base, source reference.

## 11. Security and audit
Permissions: inventory.view, inventory.adjust.request, inventory.adjust.approve, inventory.count, inventory.value.view (cost). No API mutates balance directly. All adjustments, negative-stock exceptions and manual batch overrides audited.

## 12. Performance hypotheses
Posting a 20-line invoice: p95 < 120 ms inside the DB transaction (to be measured). Hot-row contention only on identical (warehouse, SKU, batch); scale test with concurrent sales of one SKU.

## 13. Test strategy
- Property test: random movement sequences keep `Σ movements = on_hand` and never exceed guard.
- Concurrency: N parallel sales of the last unit → exactly one succeeds.
- Replay: same source line posted twice → second rejected, one set of effects.
- FEFO ordering, expiry exclusion, quarantine exclusion.
- Reservation expiry and consume.
- Costing: worked examples including landed cost after issue, returns.
- Reversal restores balance and cost.
- Tenant isolation on every query.

## 14. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2705-OD-01 | Confirm weighted average (ADR-A8) with finance/accountant | Finance |
| D2705-OD-02 | Allocation basis for landed cost (value vs quantity) | Finance |
| D2705-OD-03 | Near-expiry sale policy (warn / approve / block) and window length | Product + Compliance |
| D2705-OD-04 | Which SKU classes may use negative-stock exceptions | Inventory lead |
| D2705-OD-05 | Reservation default expiry per document type | Product |

## 15. Acceptance criteria
- AC-D2705-01: All movement types implemented with source references and unique double-post guard.
- AC-D2705-02: Concurrency test proves no oversell.
- AC-D2705-03: Reconciliation job reports zero drift on the test dataset and detects an injected drift.
- AC-D2705-04: FEFO and expiry rules verified.
- AC-D2705-05: Costing examples approved by Finance.
- AC-D2705-06: Reviewer records decision.

## 16. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold template |
| 0.2 | 2026-11-01 | Domain content authored |
