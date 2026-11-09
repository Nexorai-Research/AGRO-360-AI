# M09 - Credit & Collections

| | |
|---|---|
| Database schema | `credit` |
| First release | R4 |
| Use cases owned | 18 |
| Features owned | 16 |
| Implementation status | NOT STARTED - no module code exists yet. |

## Purpose

Credit limits and terms (harvest-linked due dates), customer receipts, allocation, ledger and statements, ageing, reminders, promise-to-pay, cheques, credit hold, interest, bad-debt write-off.

## Aggregates / lifecycle

CreditAccount
Receipt (UNAPPLIED→ALLOCATED)
Allocation
CollectionTask
PromiseToPay
Cheque (RECEIVED→DEPOSITED→CLEARED/BOUNCED)
WriteOff

## Commands

SetCreditLimit, ReceivePayment, AllocatePayment, PutOnHold, WriteOffDebt, RecordCheque

## Events

PaymentReceived, PaymentAllocated, CreditHoldApplied, DebtWrittenOff

## Queries / read models

CustomerLedger, ReceivablesAgeing, Overdue

## Depends on (public ports only)

Finance (M10); Communications (M14); Customer (M08)

## Data classification

Financial; customer personal data

## Key invariants

Allocations never exceed unapplied amount; duplicate payment cannot double-post; write-offs need maker-checker.

## Domain documents

D2803, D2707

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
