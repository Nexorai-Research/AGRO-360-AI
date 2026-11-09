# D3307 — AI Monitoring & Incident Runbook

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored runbook. No AI system exists yet; procedures untested. Not approved. |
| Owner / reviewers | AI lead (owner); Operations lead, Security owner, Agronomy lead, Support lead |
| Sources | D3301–D3306, D2713, D3606 |
| Depends on | D3301–D3306 |
| Required before | AI operations (R7) |

## 1. Monitoring
| Area | Signals | Alert examples |
|---|---|---|
| Quality | Accuracy vs outcomes, calibration, user feedback, correction rates | Error above threshold for N days |
| Drift | Input/prediction distribution shifts, missingness | PSI above limit |
| Safety | Unsafe/blocked outputs, policy violations, prompt-injection detections, refusal rate | Any T3 policy violation = page |
| Reliability | Latency, errors, timeouts, queue depth | p95 breach |
| Cost | Tokens/requests per tenant, GPU/OCR usage | Budget at 80% |
| Security | Cross-tenant retrieval attempts, tool denials, unusual tool patterns | Spike in denials |
| Business | Acceptance rate, outcome KPIs vs baseline | Below baseline |

## 2. Incident classes and severity
| Class | Example | Default severity |
|---|---|---|
| UNSAFE_ADVICE | Wrong agronomic/pesticide guidance shown | S1 |
| DATA_LEAK | Cross-tenant data in output | S1 |
| HARMFUL_ACTION | Tool executed unintended command | S1 |
| QUALITY_DEGRADATION | Forecast/scoring accuracy drop | S2 |
| DRIFT | Significant distribution shift | S2–S3 |
| OUTAGE | AI service unavailable | S3 (core system unaffected) |
| COST_SPIKE | Runaway usage | S2 |

## 3. Response procedures
1. **Detect/report** (monitor alert, user report, expert audit). Record in incident tracker with use case id, model/prompt versions, examples (redacted).
2. **Contain**: activate kill switch for the use case or tool (feature flag); for DATA_LEAK also disable retrieval index/provider path; preserve evidence (logs, inputs, outputs, versions).
3. **Assess**: scope (tenants, users, time window), root-cause hypotheses (data, model, prompt, retrieval source, tool bug, provider change), impact on decisions already taken.
4. **Mitigate**: roll back to previous champion/prompt/index; remove offending source (D3304); patch tool; adjust thresholds; add guardrail.
5. **Communicate**: affected users/tenants via approved templates; legal decision on notification for data leaks (D3105); corrective guidance to farmers/shops when unsafe advice reached them, with expert-authored correction.
6. **Recover & verify**: re-run evaluation and safety suites; staged re-enable (shadow/canary).
7. **Review**: post-incident review within 5 working days; actions tracked; update tests, monitors, guardrails and the use-case card.

## 4. Human escalation
First line: support/branch manager → AI on-call → agronomy/finance expert for domain questions → security for leaks → product owner for business decisions. For T3 domains an expert must sign the correction.

## 5. Kill switches and rollback
Global AI off, per-use-case off, per-tool off, per-tenant off, per-source off; effective within minutes without deployment; fallback UX shows non-AI workflow; rollback of model/prompt/index versions scripted and rehearsed.

## 6. Retirement
Criteria: persistent underperformance, legal change, unacceptable risk, cost. Steps: stop serving, notify, archive model/data/logs per retention, remove access, update catalogue.

## 7. Drills
Quarterly: unsafe-advice response, cross-tenant leak response, rollback of a model, kill-switch exercise. Record timings and findings.

## 8. Reports
Monthly AI health report: usage, quality vs baseline, incidents, cost, drift, open actions; shared with product owner and governance forum.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3307-OD-01 | On-call model for AI | Operations |
| D3307-OD-02 | Notification obligations and templates | Legal |
| D3307-OD-03 | Alert thresholds | AI lead |
| D3307-OD-04 | Expert panel for T3 corrections | Agronomy lead |

## 10. Acceptance criteria
- AC-D3307-01: Kill switch and rollback drills completed with timings.
- AC-D3307-02: Each incident class has a tested runbook path.
- AC-D3307-03: Reviewer records decision.

## 11. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
