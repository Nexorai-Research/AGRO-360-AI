# D3303 — Agriculture AI Use-Case Catalogue

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored catalogue with proposed tiers, data needs and success measures. Targets are hypotheses to set after baselines. Not approved. |
| Owner / reviewers | AI lead (owner); Product owner, Agronomy lead, Finance owner, Security owner |
| Sources | D3301; UC-249–270, 371–390, UC-G09–G16; features SRC-111–120, 151–160, 171–200, 201–260 |
| Depends on | D3001–D3005; D3301 |
| Required before | AI use-case approval (R7) |

## 1. How to read
Each use case: ID, purpose, tier (D3301), users, inputs, method class, output, human control, success metrics, key risks, prerequisites, release. Methods are starting classes; evaluation (D3306) decides what ships. All outputs advisory.

## 2. Catalogue
| ID | Use case | Tier | Inputs | Method class | Human control | Success measure (hypothesis) | Prereqs |
|---|---|---|---|---|---|---|---|
| AI-01 | Business assistant (chat/NL questions) | T0 | Read APIs via typed tools | LLM + tools | Read-only; citations | Answer accuracy on test set; user ratings | Tools, authz |
| AI-02 | NL report drafting/filters | T0 | Metric registry (D2906) | LLM → structured query | User confirms report parameters | Correct report rate | D2906 |
| AI-03 | Demand forecast per SKU/branch | T1 | Sales history, season, events | Statistical + ML vs seasonal-naive | Display with interval; user decides | Beats baseline (e.g., WAPE) | Data sufficiency |
| AI-04 | Reorder suggestions | T2 | AI-03, stock, lead time (D2903) | Rules + forecast | Buyer reviews; creates draft only | Stock-out and overstock reduction vs baseline | D2903 |
| AI-05 | Expiry-risk & liquidation suggestions | T1/T2 | Batches, sales velocity | Rules + forecast | Manager decides | Expiry loss reduction | D2705 |
| AI-06 | Pricing suggestions | T2 | Costs, competitor prices (UC-G03), demand | Rules/optimisation within floor-margin and legal limits | Approval workflow | Margin without volume loss | Legal limits |
| AI-07 | Customer credit-risk scoring | T3 | Payment history, exposure | Transparent scorecard / simple model | Credit decision by person; explanation shown | Default prediction lift; no unfair bias | D3306 bias checks |
| AI-08 | Collection prioritisation | T1 | Ageing, promises | Rules/model | Collector decides | Recovery uplift | D2803 |
| AI-09 | Churn / inactivity detection | T1 | Purchase recency/frequency | Rules/model | Staff outreach with consent | Reactivation rate | Consent |
| AI-10 | Transaction anomaly / fraud signals | T1 | POS, discounts, cancellations | Rules + statistical | Investigation workspace (UC-389) | Precision of alerts | Audit data |
| AI-11 | Supplier invoice OCR → draft bill | T2 | Invoice images | OCR + extraction | Reviewer confirms fields | Field accuracy; time saved | UC-266 |
| AI-12 | Label scan, document classification | T2 | Images/docs | OCR/classifier | Confirm before apply | Accuracy per field/type | UC-G09/G10 |
| AI-13 | Pest/disease photo identification | T3 | Photos, crop, stage | Vision model | Candidates + expert confirmation; never auto-diagnose | Top-k accuracy on expert-labelled set | D3003, D3005 |
| AI-14 | Crop advisory retrieval | T3 | Published knowledge items | RAG with citations (D3304) | Staff/expert review; no generated doses | Citation correctness; expert audit pass rate | D3003 |
| AI-15 | Weather-based alerts | T1 | Forecast feeds + thresholds | Rules | Staff decides on outreach | Alert usefulness feedback | D3004 |
| AI-16 | Village demand & shortage maps | T1 | Sales, crop plans | Aggregation + model | Planner | Forecast error by village | UC-G11/G12 |
| AI-17 | Cash-flow forecast, scenarios | T1 | Ledgers, schedules | Deterministic + simple models | Owner | Forecast error | S03, UC-G14 |
| AI-18 | Staff training assistant | T0 | Approved content | RAG | Read-only | Helpfulness, "no source" rate | UC-G13 |
| AI-19 | Marketing message drafts | T2 | Segment, templates | LLM with templates | Human approval; consent check | Approval rate | D3403 consent |
| AI-20 | Voice input for billing/search | T1 | Speech | ASR + intent | User confirms transcript before action | Word error rate; task success | P5 |

## 3. Prioritisation criteria
Business value × data readiness × risk × effort. Suggested first wave: AI-01/02 (T0), AI-03/04/05 (inventory value), AI-11 (time saved). Safety-critical agronomy (AI-13/14) only after D3003/D3005 governance and expert engagement.

## 4. Success measurement
Each use case defines baseline (current process), metric, target, observation window, owner. Online A/B or before/after by branch where feasible; results reviewed monthly; failure to beat the baseline stops promotion.

## 5. Data readiness checklist
History length and sufficiency, quality of key fields, label availability, seasonality coverage, consent, tenant volume; minimum data thresholds below which the feature shows "insufficient data".

## 6. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3303-OD-01 | Tier assignment confirmation | AI lead + Product |
| D3303-OD-02 | First-wave selection | Product owner |
| D3303-OD-03 | Expert partners for agronomy use cases | Agronomy lead |
| D3303-OD-04 | Baseline measurement plan | Product + Data |

## 7. Acceptance criteria
- AC-D3303-01: Each approved use case has a card, baseline, metric and approver.
- AC-D3303-02: Reviewer records decision.

## 8. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
