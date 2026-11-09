# D3006 — Harvest, Farmer Procurement & Traceability

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for agriculture/finance review. Applies if the franchise buys produce from farmers or tracks produce lots. Not approved. |
| Owner / reviewers | Agriculture domain owner (owner); Inventory lead, Finance owner, Compliance owner |
| Sources | D3001, D3002, D2705, D2708; UC-323–324; features SRC-136, 231 |
| Depends on | D3001–D3002; inventory; finance |
| Required before | R6 |

## 1. Scope
Recording harvest lots, buying produce from farmers (weighment, grading, price, settlement), stock of produce, traceability from input sale/application to harvest lot and onward to buyer, quality records.

## 2. Model
| Entity | Key fields |
|---|---|
| HarvestLot | farmer, plot/crop cycle, crop/variety, harvest date, gross/tare/net weight, moisture/quality parameters, grade, lot code |
| ProcurementDocument (farmer purchase) | farmer, lots/lines, rate, deductions (moisture, charges), advances adjusted, net payable, status (DRAFT → WEIGHED → GRADED → APPROVED → SETTLED) |
| ProduceItem (SKU) | produce SKU with grades as variants, UOM (kg/quintal/tonne) |
| Settlement | payment mode, amount, receipt, adjustment of credit dues (offset) |
| TraceLink | lot ↔ input applications (D3005), ↔ sales/dispatches |

## 3. Rules
1. Weighment captured from scale adapter (UC-G15) or manual with reason; tare and net weight shown; weighment slip printed; edits after approval require reversal.
2. Grading rules (parameters, thresholds, price adjustments) are configuration owned by the franchise/regulator tables; the system applies them deterministically and shows the calculation.
3. Rate source: day rate list or negotiated rate; override needs approval; price history kept.
4. Settlement may offset customer credit dues with farmer consent and policy; remaining amount paid; both effects journalled (D2708: Dr Inventory-produce, Cr Payable; payment/offset entries).
5. Produce lots enter inventory as batches with lot codes so FEFO/expiry and traceability reuse inventory features; shelf-life where relevant.
6. Traceability: given a lot, show farmer, plot, cycle, inputs applied (with batches and sale invoices), harvest, grade, buyers; given an input batch (recall), list affected plots, lots and buyers (permission-limited).
7. Statutory market-fee/mandi rules are jurisdiction-specific and out of scope until a qualified reviewer defines them.

## 4. Reports
Daily procurement register, farmer statement, grade-wise stock, price trend, settlement pending, traceability report (forward/backward), recall impact (with D3103).

## 5. API and events
POST /agri/harvest-lots, /agri/procurements, :weigh|grade|approve|settle; GET /agri/traceability?lot= / ?batch=; events HarvestRecorded, ProduceReceived, FarmerSettled.

## 6. Security
Roles: weigher, grader, approver, cashier — separation of duties (approver ≠ weigher); farmer data privacy; settlement approval limits; audit of rate overrides and weighment edits.

## 7. Tests
Weight/tare arithmetic; grade deductions; offset of credit with consent; stock and journal entries; traceability forward/backward on seeded graph; recall impact; idempotent settlement; permission separation.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3006-OD-01 | Is produce procurement in launch scope? | Product owner |
| D3006-OD-02 | Market-fee, commission and tax treatment | Tax advisor + Legal |
| D3006-OD-03 | Grading parameters per crop | Agronomy lead |
| D3006-OD-04 | Offset of dues rules | Finance |

## 9. Acceptance criteria
- AC-D3006-01: Weighment-to-settlement flow reconciles stock and journals.
- AC-D3006-02: Traceability both directions proven on test data.
- AC-D3006-03: Reviewer records decision.

## 10. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
