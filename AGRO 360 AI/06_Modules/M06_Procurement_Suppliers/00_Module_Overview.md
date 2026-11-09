# M06 - Procurement & Suppliers

| | |
|---|---|
| Database schema | `procurement` |
| First release | R2 |
| Use cases owned | 28 |
| Features owned | 29 |
| Implementation status | NOT STARTED - no module code exists yet. |

## Purpose

Supplier master, requisition, RFQ and quote comparison, PO, GRN, 3-way match, purchase bill, returns and debit notes, supplier payments and ledger, schemes, landed cost, lead-time history.

## Aggregates / lifecycle

Supplier
Requisition
RFQ & SupplierQuote
PurchaseOrder (DRAFT→APPROVED→PART_RECEIVED→CLOSED)
GoodsReceipt
PurchaseBill & MatchResult
PurchaseReturn
SupplierScheme/Claim
LandedCostAllocation

## Commands

CreatePO, ApprovePO, ReceiveGoods, MatchBill, ReturnToSupplier, AwardRFQ, AllocateLandedCost

## Events

PurchaseOrderApproved, GoodsReceived, BillMatched, PurchaseReturned, RFQAwarded

## Queries / read models

SupplierLedger, PurchaseRegister, PriceHistory, OpenPOs

## Depends on (public ports only)

Inventory (M05) PostMovement; Finance (M10) PostingPort; Messaging (M14)

## Data classification

Business-confidential; supplier bank details are sensitive

## Key invariants

Ordered/received/rejected/accepted quantities kept separate; GRN and PO approval are separate transitions; 3-way match gates payable recognition.

## Domain documents

D2703, D2704, D2802, D2903, D3402

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
