# D3301 — AI Governance & Human Oversight

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored governance framework aligned to Docs 11–13. Thresholds and provider terms are owner/legal decisions (ADR-A14). Not approved. |
| Owner / reviewers | AI lead (owner); Product owner, Security owner, Legal, Agronomy lead, Finance owner |
| Sources | Doc 11, 12, 13; Blueprint V1.0 §11; UC-249–270, 371–390 |
| Depends on | Platform security; product governance |
| Required before | Any AI release (R7) |

## 1. Principles
AI is advisory by default; deterministic domain services stay authoritative for price, tax, stock, payment, accounting, credit and regulatory rules; no AI direct database writes; every output is attributable, versioned and explainable enough for its risk; humans can override, and the system fails safe.

## 2. Risk tiers
| Tier | Definition | Examples | Controls |
|---|---|---|---|
| T0 Informational | No decision impact | Summaries, search, report drafting, training Q&A | Citation/source, disclaimer, monitoring |
| T1 Reversible low-impact suggestion | User can ignore at no cost | Forecast display, reorder hints, insights | Confidence/uncertainty, baseline comparison, feedback |
| T2 Business-impacting draft | Creates a draft that influences money/stock/customers | PO draft, pricing suggestion, accounting entry draft, customer message draft | Human approval bound to payload, simulation/dry run, audit |
| T3 Regulated / financial / security-sensitive action | Legal, financial or safety consequences | Pesticide advice, credit decisions, compliance outcomes, releasing payments | Qualified human approval, no autonomous execution, extra review |
| Prohibited | Never executed | Direct SQL/ledger edits, autonomous payments, sensitive-attribute profiling, unreviewed agronomic advice | Blocked by design |

## 3. Lifecycle gates
Idea → use-case card (purpose, users, data, tier, success metric, risks) → data and legal review → build → offline evaluation (D3306) → safety/red-team review → limited pilot → release approval (named approvers per tier) → monitoring (D3307) → periodic review → retirement. No use case ships without a card and approval record.

## 4. Roles
AI lead (accountable), Model owner per use case, Domain expert reviewer (agronomy/finance), Security reviewer, Legal/privacy reviewer, Product owner (business approval), Incident owner (D3307). Separation: builder ≠ approver.

## 5. Provenance and records
Every AI output stores: use case id, tier, model + version, prompt/template version, tool calls, data/evidence references, tenant scope, timestamps, confidence/uncertainty, policy checks, user action. Immutable decision log (UC-390) retained per policy.

## 6. Human oversight
Approval UI shows inputs, evidence, uncertainty and impact; approver identity and decision recorded; approval expires; changed payload voids approval; users can report wrong outputs; stop/kill switch per use case and global.

## 7. Data and privacy
Training/evaluation data only from permitted sources; tenant data not used to train shared models without explicit contractual consent; PII minimised in prompts; provider retention/training terms reviewed; no cross-tenant leakage; aggregated benchmarks need consent and cohort limits.

## 8. Fairness and safety
No sensitive-attribute inference; credit-risk scoring is decision support with human decision, explanation and review path; agronomic content only from reviewed sources (D3003); regular bias and error analysis for scoring models (D3306).

## 9. Fallback
If AI is unavailable, uncertain or insufficient data: show "no suggestion" and the non-AI workflow; core POS/inventory/finance never depend on AI.

## 10. Incidents and retirement
Unsafe output → incident (D3307); retirement criteria: sustained quality below threshold, data/legal change, cost; retirement removes access and keeps records.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3301-OD-01 | Tier assignment for each catalogue use case | AI lead + Product |
| D3301-OD-02 | Approver roles per tier | Product + Security |
| D3301-OD-03 | Provider terms and hosting (ADR-A14) | Legal |
| D3301-OD-04 | Evaluation thresholds | AI lead |
| D3301-OD-05 | Incident ownership | Operations |

## 12. Acceptance criteria
- AC-D3301-01: Every deployed AI feature has an approved use-case card and tier.
- AC-D3301-02: Provenance and kill switch verified in tests.
- AC-D3301-03: Reviewer records decision.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Framework authored |
