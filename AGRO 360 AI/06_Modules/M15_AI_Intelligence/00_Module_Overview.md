# M15 - AI & Intelligence

| | |
|---|---|
| Database schema | `ai` |
| First release | R7 |
| Use cases owned | 49 |
| Features owned | 102 |
| Implementation status | NOT STARTED - no module code exists yet. |

## Purpose

Assistant, NL reports, forecasting, recommendations, crop/pest advisory, risk and anomaly detection, pricing suggestions, OCR and document intelligence, decision provenance, governance, simulations.

## Aggregates / lifecycle

Recommendation
ForecastRun
AssistantSession & ToolInvocation
OCRJob & ExtractedField
ModelVersion & Evaluation
ApprovalToken
RiskSignal
Scenario

## Commands

Ask, Forecast, Recommend, OCRExtract, Approve/Execute (typed command), Simulate

## Events

RecommendationCreated, ApprovalGranted, DriftDetected, OCRCompleted

## Queries / read models

InsightFeed, ForecastAccuracy, DecisionAudit

## Depends on (public ports only)

Domain APIs only (never SQL); Read replicas / snapshots

## Data classification

Mixed; prompts and outputs may contain personal data

## Key invariants

Advisory by default; typed allowlisted tools; approval bound to payload; insufficient-data state; model/prompt version recorded.

## Domain documents

D3301–D3307, Doc 11, Doc 12, Doc 13

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
