# D3703 — Performance, Scale & Resilience Test Plan

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored plan. No test has been run; targets come from D3602 candidates. Not approved. |
| Owner / reviewers | Performance/QA lead (owner); SRE lead, Architect, Product owner |
| Sources | D3602, D3601, D3702, D2705, D2706 |
| Depends on | D3602; stable build |
| Required before | Release gate (R3 baseline; each major release) |

## 1. Objectives
Prove that the system meets the SLOs under expected and peak load, finds bottlenecks before customers do, degrades gracefully, and recovers from failures without data loss or duplicate money/stock effects.

## 2. Environments and data
Dedicated performance environment sized and configured like production (or a documented scale factor); synthetic multi-tenant dataset generated to realistic volumes (tenants S/M/L profiles; millions of stock movements and journal lines; 100k+ SKUs for large tenants); data distribution skew (hot SKUs, busy branches); anonymised distributions only. Isolated from other testing; test tooling outside the system under test.

## 3. Workload model
Journeys and mix (per tenant profile): POS finalise (cash, credit, split), lookups, stock queries, GRN posting, report runs, imports, notification bursts, sync pushes (later), AI jobs (separate). Arrival patterns: steady, daily peak (morning/evening), seasonal surges (sowing season), month-end reporting spike. Think times and concurrency derived from D3602 capacity model; multi-tenant mix includes noisy tenant.

## 4. Test types
| Type | Purpose | Pass criteria |
|---|---|---|
| Baseline | Single-user timings per endpoint | Within budgets |
| Load | Expected peak for N tenants | SLOs met; error rate < target |
| Stress | Find breaking point and failure mode | Graceful degradation, no data corruption |
| Spike | Sudden surges | Recovery within target |
| Soak | 8–24 h at steady load | No leaks/degradation; stable memory, connections, queue depth |
| Contention | Many concurrent sales of one SKU / one series | No oversell, no duplicate numbers, acceptable latency; deadlock count zero |
| Scalability | Add replicas/DB size | Near-linear where designed; identify limits |
| Data volume | Large ledgers, reports, exports | Query plans and partitions hold |
| Queue/backlog | Outbox and worker backlog build-up and drain | Drain time within budget; idempotent effects |
| Failover | DB failover, AZ loss, Redis loss, worker crash | RTO within target; no lost/duplicated commits |
| Dependency failure | Provider timeouts/outages | Circuit breakers, UNKNOWN handling, POS unaffected |
| Noisy neighbour | One tenant floods | Other tenants within SLO (quotas work) |
| Backup impact | Backup/restore during load | Within budget |

## 5. Method and tooling
k6 (or equivalent) scripted from OpenAPI plus recorded realistic flows; distributed load generators; observability during tests (traces, DB metrics, locks, slow queries); automatic collection of results; comparison against previous baselines (trend); profiling for hotspots; DB tuning with documented changes; chaos/fault injection tooling for failover and dependency tests.

## 6. Correctness under load
After each run: reconciliation jobs (stock Σ movements = balance; journals balance; numbering gapless; outbox drained; no duplicate effects) must pass; any violation fails the run regardless of speed.

## 7. Reporting
Results per journey vs SLO; saturation points; bottleneck analysis; capacity recommendations (replicas, DB size, connection pools); risks and fixes; sign-off record with commit SHA, environment config, dataset version.

## 8. Cadence
Per release: baseline + smoke load; per milestone: full suite; before launch and after major architecture changes: full soak/stress/failover; continuous synthetic probes in production.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3703-OD-01 | Performance environment scale and budget | DevOps + Finance |
| D3703-OD-02 | Final workload parameters from pilot data | Product + SRE |
| D3703-OD-03 | Chaos tooling approval and safety rules | Security + SRE |

## 10. Acceptance criteria
- AC-D3703-01: All SLOs in D3602 met at peak load with correctness checks passing.
- AC-D3703-02: Failover and dependency-failure tests meet recovery targets without data loss.
- AC-D3703-03: Reviewer records decision.

## 11. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
