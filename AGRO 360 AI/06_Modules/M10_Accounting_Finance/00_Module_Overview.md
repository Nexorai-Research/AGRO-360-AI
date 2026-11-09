# M10 - Accounting & Finance

| | |
|---|---|
| Database schema | `finance` |
| First release | R3 |
| Use cases owned | 44 |
| Features owned | 29 |
| Implementation status | PARTIAL - R0 walking-skeleton slice exists in the code repository (`agro360-ai/modules/finance`). Only the R0 golden path is built; the module is not complete. |

## Purpose

Chart of accounts, double-entry journal engine, auto-posting, vouchers, bank and cash books, reconciliation, statements, cost centres, period and year-end close, reversals, budgets, cash-flow, consolidation.

## Aggregates / lifecycle

Account
Journal (DRAFT→POSTED, immutable)
JournalLine
FiscalPeriod (OPEN→LOCKED)
BankStatement & Match
PostingRule
Budget
ExceptionItem

## Commands

PostJournal, ReverseJournal, LockPeriod, ImportBankStatement, ReconcileBank, DefinePostingRule

## Events

JournalPosted, PeriodClosed, BankMatched, PostingFailed

## Queries / read models

TrialBalance, P&L, BalanceSheet, GeneralLedger, CashBook, DayBook

## Depends on (public ports only)

PostingPort consumed by M05/M06/M07/M09

## Data classification

Financial; auditor access read-only

## Key invariants

Debits equal credits (constraint); posted rows immutable; corrections are linked reversals; period lock enforced in service and DB.

## Domain documents

D2708, D2905, D2804, D2713

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
