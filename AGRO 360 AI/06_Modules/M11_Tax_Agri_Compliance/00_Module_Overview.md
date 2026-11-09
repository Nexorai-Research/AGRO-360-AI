# M11 - Tax & Agri Compliance

| | |
|---|---|
| Database schema | `compliance` |
| First release | R4 |
| Use cases owned | 26 |
| Features owned | 18 |
| Implementation status | NOT STARTED - no module code exists yet. |

## Purpose

GST data preparation and returns support, ITC, reverse charge, TDS/TCS, licence enforcement, pesticide/fertilizer/seed registers, restricted ingredients, recalls and traceability, regulatory evidence, jurisdiction rules.

## Aggregates / lifecycle

TaxTransaction
TaxReturnDraft
LicenceRule (effective-dated)
ComplianceRegisterEntry
RestrictedIngredient
RecallCase
EvidencePack
JurisdictionRule

## Commands

PrepareReturnData, EvaluateRestriction, OpenRecall, AttachEvidence

## Events

RestrictionEvaluated, RecallOpened, LicenceExpiring, ReturnDataPrepared

## Queries / read models

GSTR1Data, HSNSummary, ITCRegister, ComplianceRegister

## Depends on (public ports only)

Catalogue (M04); Sales (M07); Inventory (M05)

## Data classification

Regulated evidence; statutory data

## Key invariants

Every decision stores rule id, version, jurisdiction, effective date, reason, evidence; no compliance claim without qualified review.

## Domain documents

D3101, D3102, D3103

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
