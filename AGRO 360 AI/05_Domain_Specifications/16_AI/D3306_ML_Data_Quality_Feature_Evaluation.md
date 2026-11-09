# D3306 — ML Data Quality, Features & Evaluation

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored methodology. Thresholds are proposals until baselines exist. Not approved. |
| Owner / reviewers | AI lead / data scientist (owner); Data architect, Product owner, Agronomy and Finance experts |
| Sources | Doc 12, Doc 23; D3301, D3302, D3303 |
| Depends on | Data governance; D3301–D3302 |
| Required before | Model release (R7) |

## 1. Data readiness
Per dataset: owner, source tables/events, grain, completeness, validity rules, duplicates, outliers, unit consistency, timezone handling, backfill history, privacy class. Data-quality scores (UC-381) computed by rules; minimum quality gates block training/serving; "insufficient data" thresholds per use case (e.g., minimum weeks of history per SKU).

## 2. Lineage and snapshots
Datasets are immutable snapshots with hash, query/code version and time range; features reference snapshot ids; models reference feature sets; any prediction can be traced back to data and code.

## 3. Feature engineering
Point-in-time correctness (features use only data available at prediction time); documented transformations; shared feature definitions between training and serving; handling of stock-outs (censored demand), price changes, promotions, returns, calendar/season/festival effects, weather covariates (when licensed), trading-day effects; hierarchical aggregation (SKU → category → branch) to handle sparse series.

## 4. Leakage controls
Time-based splits (train < validation < test), no random shuffles for time series; blocked columns list (future-derived fields); group-aware splits (tenant, customer) for scoring models; automated leakage checks (feature importance anomalies, perfect scores alarm).

## 5. Baselines and metrics
| Task | Baselines | Metrics |
|---|---|---|
| Demand forecast | Seasonal-naive, moving average, exponential smoothing | WAPE/MAE by segment, bias, interval coverage, stock-out/overstock impact |
| Classification/scoring (credit, churn, anomaly) | Rules/logistic regression | ROC-AUC, PR-AUC, precision@k, calibration (Brier, reliability curves), cost-weighted error |
| OCR/extraction | Manual entry | Field-level accuracy, confidence calibration, time saved |
| Retrieval | Keyword search | recall@k, groundedness (D3304) |
A model ships only if it beats the baseline on out-of-time test data with a margin set per use case, across key segments (not only on average).

## 6. Calibration and thresholds
Probability calibration checked; decision thresholds chosen from business costs and reviewed by domain owners; thresholds versioned with the model; uncertainty displayed (intervals, confidence bands).

## 7. Fairness and bias
Check performance by relevant groups that are legitimately available (branch, village size, customer segment) and ensure no use of sensitive attributes or proxies in scoring; document limitations; human review path for adverse decisions (credit).

## 8. Reproducibility
Pinned environments, random seeds, config in version control, experiment tracking (parameters, metrics, artefacts), deterministic data extraction; independent re-run before release.

## 9. Drift and re-evaluation
Monitor input distribution (PSI/KS), missingness, prediction distribution, performance on delayed ground truth; triggers for retraining or rollback; seasonal drift handled with year-over-year comparisons; champion–challenger evaluation (UC-387).

## 10. Documentation
Model card per release: purpose, tier, data, features, method, metrics, segments, limits, ethical considerations, owners, approval, monitoring plan.

## 11. Tests
Data validators in CI; leakage checks; reproducibility test; calibration assertions; segment metric regression; feature parity (training vs serving); insufficient-data behaviour.

## 12. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3306-OD-01 | Minimum margins over baseline per use case | AI lead + Product |
| D3306-OD-02 | Minimum data volumes per use case | AI lead |
| D3306-OD-03 | Experiment tracking tooling | AI lead |
| D3306-OD-04 | Segments for fairness analysis | Product + Privacy |

## 13. Acceptance criteria
- AC-D3306-01: Each model has a model card, immutable snapshots and a baseline comparison.
- AC-D3306-02: Leakage and reproducibility checks pass.
- AC-D3306-03: Reviewer records decision.

## 14. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
