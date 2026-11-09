# D2804 — Inventory Costing & Valuation Implementation

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for finance review. Method is ADR-A8: approved pending qualified finance/accountant review. |
| Owner / reviewers | Finance owner (owner); Accountant, Inventory lead, Solution architect |
| Sources | D2705, D2708; UC-079, 107, 306; Blueprint V1.0 §8.4 |
| Depends on | D2705, D2708; finance approval |
| Required before | R5 (full implementation); basic average cost in R1–R3 |

## 1. Scope
Costing strategy port, weighted-average implementation, batch cost layers, landed cost allocation, COGS, revaluation, returns, negative-stock valuation, period valuation and reconciliation. Strategy alternatives (FIFO, standard) described for later.

## 2. Strategy port
```
CostingStrategy {
  onInbound(key, qty, unitCost, ctx) -> newAvgCost
  onOutbound(key, qty, ctx) -> issueCost
  onRevalue(key, delta, ctx) -> adjustment
}
```
Default `WeightedAverage` keyed by (tenant, warehouse, SKU). Changing strategy for a SKU is a controlled event with an effective date and a one-time revaluation journal; history is not rewritten.

## 3. Weighted average
Inbound: `avg' = (q×avg + q_in×c_in) / (q + q_in)` to 6 decimals; outbound at current avg; value = qty × avg rounded per line at currency precision with differences to the rounding account. When on_hand is 0 the next inbound sets avg = inbound cost. Transfers move at source avg; destination blends it.

## 4. Batch layers
Each inbound creates a layer (batch, qty, unit cost, date). Outbound consumes quantity from the selected batch layer for traceability (cost of the batch is reportable), while the **posted** COGS uses the average method unless Finance selects batch-cost mode for the tenant (decision D2804-OD-01). Recall and expiry-loss reports use layer cost.

## 5. Landed cost
Freight, handling, duty and similar costs attach to a GRN or bill. Allocation basis: value (default) or quantity or weight. If goods remain on hand, avg is recalculated and inventory increases (Dr Inventory, Cr GRNI/Payable). If part is already sold, the portion for sold quantity goes to COGS adjustment (Dr COGS) and the remainder to Inventory — computed at allocation time, journalled once, idempotent.

## 6. Price variance
Bill price vs PO/GRN price: variance posts to purchase price variance (5040) if goods remain, per policy; large variances need approval at match.

## 7. Returns
Customer return restocks at the original issue cost (movement stores unit_cost); supplier return issues at the receipt cost of that batch. Differences between the original and current average do not distort the average (the restock does blend into avg at original cost).

## 8. Negative stock
If an exception allows negative on-hand, issue uses last known avg; when stock arrives, a catch-up revaluation adjusts COGS for the negative quantity (Dr/Cr COGS vs Inventory) and is flagged.

## 9. Period valuation and reconciliation
Valuation report: per warehouse/SKU/batch quantity, average and value; total must equal Inventory control account (D2708) within zero tolerance; differences listed. Month-end snapshot stored (immutable) for audit. Revaluation journals are explicit documents.

## 10. Adjustments
Stock adjustments and write-offs value at current avg; count variances likewise; revaluation (price correction) requires approval and posts Dr/Cr Inventory vs Revaluation account.

## 11. API and events
GET /inventory/valuation?asof=; POST /inventory/landed-costs; POST /inventory/revaluations; GET /inventory/cost-layers?sku=. Events: LandedCostAllocated, InventoryRevalued, CostingStrategyChanged.

## 12. Tests
Worked examples for sequences of inbound/outbound (hand-calculated, signed by Finance); landed cost before and after sale; returns; negative stock catch-up; strategy change; rounding; valuation = GL; idempotent allocation; precision and UOM conversion in cost; concurrency of inbound and outbound.

## 13. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2804-OD-01 | Average-only COGS vs batch-cost COGS | Finance |
| D2804-OD-02 | Landed cost allocation default | Finance |
| D2804-OD-03 | Treatment of large price variance | Finance |
| D2804-OD-04 | Confirm method suits statutory/tax valuation rules | Tax advisor |

## 14. Acceptance criteria
- AC-D2804-01: Finance signs worked examples; automated tests reproduce them.
- AC-D2804-02: Valuation equals inventory control account on the test dataset.
- AC-D2804-03: Reviewer records decision.

## 15. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
