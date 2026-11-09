# M03 - Organisation & Configuration

| | |
|---|---|
| Database schema | `org` |
| First release | R0 |
| Use cases owned | 10 |
| Features owned | 15 |
| Implementation status | PARTIAL - R0 walking-skeleton slice exists in the code repository (`agro360-ai/modules/org`). Only the R0 golden path is built; the module is not complete. |

## Purpose

Company profile, licence register, branches, warehouses, financial years, tax config, document series, print templates, payment modes, policies.

## Aggregates / lifecycle

Company/LegalEntity
Branch
Warehouse/Location
FinancialYear (OPEN→LOCKED)
TaxConfig (effective-dated)
DocumentSeries
PaymentMode
BusinessPolicy

## Commands

CreateBranch, CreateWarehouse, LockFinancialYear, ConfigureTax, DefineSeries, ConfigurePolicy

## Events

BranchCreated, FinancialYearLocked, TaxConfigChanged, PolicyChanged

## Queries / read models

BranchTree, SeriesStatus, EffectivePolicy

## Depends on (public ports only)

Tax rules (M11); Identity scope (M02)

## Data classification

Business-confidential; statutory identifiers (GSTIN, licence numbers)

## Key invariants

Gapless document series allocated in the commit transaction; effective-dated config; locked years immutable.

## Domain documents

Doc 25, Doc 27, D3102, D3104

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
