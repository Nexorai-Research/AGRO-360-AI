# D2902 — Multi-Location Warehouse & Transfers

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for inventory/operations review. Not approved. |
| Owner / reviewers | Inventory lead (owner); Operations lead, Finance owner, Solution architect |
| Sources | D2705, D2710; UC-039, 071–074, 087–088, 299–300, 312–315, UC-G06, G17, G19 |
| Depends on | D2705; concurrency rules |
| Required before | R1 (warehouses, intra-branch), R5 (inter-branch, counts, in-transit) |

## 1. Scope
Branch/warehouse/location hierarchy, intra-branch and inter-branch transfers, in-transit stock, stock counts and cycle counts, freeze, capacity, handling records, reservations across sites. Storage monitoring and RFID are hardware extensions (UC-G17/G19).

## 2. Structure
Tenant → legal entity → branch → warehouse → (optional) zone → location/bin. Stock is held at warehouse level (bin optional). Warehouse kinds: SELLABLE, QUARANTINE, VENDOR_RETURN, IN_TRANSIT, DAMAGED. Transfers across legal entities are flagged intercompany (S03).

## 3. Transfer lifecycle
DRAFT → APPROVED (policy: value/qty thresholds) → DISPATCHED (TRANSFER_OUT posts; stock moves to the IN_TRANSIT bucket of the receiving warehouse) → RECEIVED (TRANSFER_IN posts from in-transit to destination) | RECEIVED_WITH_DIFFERENCE (shortage/excess/damage create discrepancy items) → CLOSED. Cancellation only before dispatch; after dispatch a return transfer is created.
Rules: batch and expiry travel with the stock; transfers need destination ≠ source; FEFO applies at dispatch; reservations at source reduce availability; difference resolution follows D2704 discrepancy workflow; value moves at source average cost (D2804).

## 4. Counts
Types: full, cycle (ABC or scheduled), spot. Steps: plan scope → optional freeze (blocks movements for scoped items) → count entry (blind option, multiple counters, recount rule on variance > tolerance) → variance computed against system stock at freeze time → approval (≠ counter) → post COUNT_VARIANCE → report. Movements during an unfrozen count are reconciled into the variance calculation. Mobile/barcode counting supported.

## 5. Handling and capacity
Loading/unloading records (UC-G06) link to GRN, transfer or challan and never change stock. Capacity per zone (volume/weight/pallets) used for warnings, not blocking, unless configured.

## 6. API and events
POST /inventory/transfers, :approve, :dispatch, :receive, :cancel; POST /inventory/counts, :freeze, :submit, :approve; events: TransferDispatched, TransferReceived, CountPosted, DiscrepancyRaised.

## 7. Security
inventory.transfer.create/approve, inventory.count, inventory.freeze; approver ≠ requester; branch scope enforced on both source and destination; audit of freezes and variances.

## 8. Tests
Dispatch/receive posts balanced movements and no stock created or lost; partial receipt; difference handling; transfer cancel rules; concurrent dispatch of same stock (no oversell); count variance with movements during count; freeze enforcement; cross-branch permission checks; tenant isolation.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2902-OD-01 | Approval thresholds for transfers | Inventory + Finance |
| D2902-OD-02 | Count tolerance and recount rule | Inventory |
| D2902-OD-03 | Bin-level stock in scope for R5? | Product |
| D2902-OD-04 | In-transit ownership (sender until receipt) | Finance |

## 10. Acceptance criteria
- AC-D2902-01: Transfer and count lifecycles tested with ledger assertions.
- AC-D2902-02: Σ stock across source, in-transit and destination is conserved.
- AC-D2902-03: Reviewer records decision.

## 11. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
