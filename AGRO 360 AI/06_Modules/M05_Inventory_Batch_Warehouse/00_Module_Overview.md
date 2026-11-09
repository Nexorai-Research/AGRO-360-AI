# M05 - Inventory, Batch & Warehouse

| | |
|---|---|
| Database schema | `inventory` |
| First release | R1 |
| Use cases owned | 42 |
| Features owned | 44 |
| Implementation status | R1 SLICE BUILT, NOT ACCEPTED - 5 use cases DONE, 11 PARTIAL, 1 BLOCKED, remaining R5/R6/R8 not started; see agro360-ai docs/modules/M05-status.md and ADR 0007 (2026-11-03). |

## Purpose

Append-only stock movement ledger, balances, batch/expiry/FEFO, reservations, transfers, counts, adjustments, quarantine, valuation, warehouse structure and capacity, storage monitoring.

## Aggregates / lifecycle

StockMovement (append-only)
StockBalance (transactional projection)
Batch/Lot
Reservation (ACTIVE→CONSUMED/EXPIRED)
Transfer (DRAFT→IN_TRANSIT→RECEIVED)
StockCount
Adjustment (PENDING→APPROVED)
ValuationLayer
StorageZone

## Commands

PostMovement, Reserve/Release, Adjust(with approval), Transfer/Receive, StartCount/PostVariance, Quarantine/Release

## Events

StockMovementPosted, StockReserved, BatchQuarantined, BatchNearExpiry, CountPosted, TransferReceived

## Queries / read models

Availability(sku,warehouse,batch), StockLedger, LowStock, NearExpiry, Ageing

## Depends on (public ports only)

Catalogue (M04); Finance posting port (M10) for valuation events

## Data classification

Business-confidential; valuation permission-gated

## Key invariants

No direct balance edit; atomic guard prevents negative stock unless policy allows; corrections are compensating movements; lock order (sku,batch).

## Domain documents

D2705, D2902, D2804, D2704, D3205

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
