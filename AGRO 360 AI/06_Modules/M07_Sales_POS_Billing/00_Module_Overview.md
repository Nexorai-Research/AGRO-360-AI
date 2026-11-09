# M07 - Sales, POS & Billing

| | |
|---|---|
| Database schema | `sales` |
| First release | R3 |
| Use cases owned | 43 |
| Features owned | 36 |
| Implementation status | PARTIAL - R0 walking-skeleton slice exists in the code repository (`agro360-ai/modules/sales`). Only the R0 golden path is built; the module is not complete. |

## Purpose

POS billing, invoices, discounts and schemes, split payments, credit sales, GST invoices, quotations, sales orders, bookings, returns and credit notes, cancellations, shifts and cash drawer, delivery, wholesale/B2B, loyalty.

## Aggregates / lifecycle

Invoice (DRAFT→FINALIZED→CANCELLED)
InvoiceLine
Quotation
SalesOrder (+bookings/advance)
SalesReturn/CreditNote
Shift/CashDrawer
DeliveryChallan & Trip
LoyaltyAccount
PromotionScheme

## Commands

FinalizeInvoice, HoldBill, CreateQuotation, ConvertToInvoice, ReturnSale, CancelInvoice, OpenShift/CloseShift, PlanTrip

## Events

InvoiceCommitted, SaleReturned, InvoiceCancelled, ShiftClosed, DeliveryCompleted

## Queries / read models

SalesRegister, DayBook, OpenQuotations, DeliveryBoard

## Depends on (public ports only)

Catalogue price (M04); Inventory (M05); Credit (M09); Finance (M10); Compliance (M11)

## Data classification

Financial; customer personal data

## Key invariants

Invoice commit is one atomic transaction (number, stock issue, payment allocation, journal, outbox); idempotent finalization; finalized invoices never edited.

## Domain documents

D2706, D2707, D2801, D3204, D3404, D3102

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
