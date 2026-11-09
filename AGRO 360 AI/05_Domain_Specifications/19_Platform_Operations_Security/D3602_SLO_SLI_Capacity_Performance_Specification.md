# D3602 — SLO / SLI, Capacity & Performance Specification

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored framework with **candidate** targets. All numbers are hypotheses until workload evidence exists and the owner approves them. Not approved. |
| Owner / reviewers | SRE/DevOps lead (owner); Product owner, Architect, Finance (cost) |
| Sources | Doc 18, Doc 16; D3601; Blueprint V1.0 §10.5; ADR-A3 |
| Depends on | Workload evidence; approved targets |
| Required before | Production readiness |

## 1. Method
Define user-centred SLIs → set SLOs with error budgets → measure in staging/production → alert on budget burn → review monthly. SLAs (contractual) are separate and derived later (D3802).

## 2. Critical journeys and SLIs (candidate)
| Journey | SLI | Candidate SLO |
|---|---|---|
| POS invoice finalise | Success rate (excluding client errors); server latency p95 | ≥ 99.9% / p95 < 300 ms |
| Product/barcode lookup | p95 latency | < 80 ms |
| Stock availability query | p95 | < 100 ms |
| Login / token refresh | success rate; p95 | ≥ 99.9% / < 500 ms |
| Goods receipt post | success; p95 | ≥ 99.5% / < 800 ms |
| Standard report (month, 1 branch) | p95 completion | < 3 s (replica/projection) |
| Outbox-to-consumer lag | p95 lag | < 60 s |
| Notification delivery start | p95 queue delay | < 2 min |
| API availability (core endpoints) | monthly availability | ≥ 99.9% (candidate; decision) |
| Reconciliation freshness | jobs completed on schedule | 100% daily |
Business-hours weighting (shops operate extended hours; maintenance windows outside peak) is an owner decision.

## 3. Error budgets and policy
Budget = 1 − SLO over a 30-day window. Burn-rate alerts (fast and slow). When a budget is exhausted: freeze feature releases for the affected service, prioritise reliability work, review at the next planning. Exceptions need owner approval.

## 4. Capacity model
Unit of load: tenant profile (S: 1 branch/2 counters; M: 5 branches/25 counters; L: 20+ branches). Drivers: invoices/day, lines/invoice, peak concurrent counters, report runs, sync pushes, notification volume, AI jobs. Assumptions are recorded with sources (customer interviews, pilot data); capacity plan translates to API replicas, DB size/IOPS, connections, queue throughput, storage growth, backup size. Headroom policy (e.g., 40% at peak) and growth review quarterly. Data growth estimates per ledger table (partitioning triggers).

## 5. Performance engineering
Budgets per endpoint in CI (regression gates); query plans reviewed for hot paths; index strategy; connection pool sizing; caching rules (what may be cached: catalogue, price; never stock balance for posting); batching for bulk operations; async for heavy work; load shedding and backpressure; tenant fairness limits.

## 6. Recovery objectives (RPO/RTO) — owner decisions
Candidates for discussion: transactional data RPO of minutes (PITR) and RTO of hours for regional failure; branch continuity via offline mode. Final values, cost trade-offs and customer commitments to be decided with D3603 and D3802.

## 7. Alerting
Alert on symptoms (SLO burn, queue lag, error rate) rather than only causes; each alert has owner, severity, runbook link; paging only for user-impacting issues; weekly review of noise; dashboards per journey.

## 8. Measurement
OpenTelemetry traces and metrics; synthetic probes for login and POS finalise in staging/production (test tenant); real-user monitoring for web (without personal data); load test results feed baselines (D3703).

## 9. Reporting
Monthly SLO report: attainment, budget use, incidents, capacity utilisation, cost per tenant tier, forecast; shared with product owner.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3602-OD-01 | Approve SLO targets and measurement windows | Product owner + SRE |
| D3602-OD-02 | Business-hours definition and maintenance windows | Product + Ops |
| D3602-OD-03 | RPO/RTO | Product + Ops (with D3603) |
| D3602-OD-04 | Tenant size profiles and pilot data | Product |

## 11. Acceptance criteria
- AC-D3602-01: SLIs are measurable in staging with dashboards before the first production tenant.
- AC-D3602-02: Targets approved by the owner and linked to alerts and release gates.
- AC-D3602-03: Reviewer records decision.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
