# M13 - Reports & Analytics

| | |
|---|---|
| Database schema | `reporting` |
| First release | R4 |
| Use cases owned | 20 |
| Features owned | 21 |
| Implementation status | NOT STARTED - no module code exists yet. |

## Purpose

Dashboards, sales/purchase/inventory/profit reports, tax summaries, saved views, scheduled delivery, exports, audit-trail report, multi-entity analytics.

## Aggregates / lifecycle

ReportDefinition
SavedView
Schedule
ExportJob
MetricDefinition

## Commands

RunReport, SaveView, Schedule, Export

## Events

ReportDelivered, ExportCompleted

## Queries / read models

Projections rebuilt from events, Dashboards (owner, branch, platform)

## Depends on (public ports only)

Reads projections/replica only

## Data classification

Mixed (inherits sensitivity of sources)

## Key invariants

Reports never read the OLTP primary at peak; every metric has a definition and source of truth; margin fields permission-gated.

## Domain documents

D2906, Doc 10, Doc 22

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
