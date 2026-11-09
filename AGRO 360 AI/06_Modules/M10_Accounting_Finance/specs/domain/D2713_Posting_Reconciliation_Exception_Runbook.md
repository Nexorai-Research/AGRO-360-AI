# D2713 — Posting, Reconciliation & Exception Runbook

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for operations/finance review. Not exercised in any environment. |
| Owner / reviewers | Operations lead (owner); Finance owner, Inventory lead, Support lead, Security owner |
| Sources | D2705, D2707, D2708, D2710; Doc 16; Blueprint V1.0 §9.4 |
| Depends on | D2705–D2708, D2712 |
| Required before | R3 go-live |

## 1. Principles
Never fix data by manual database edits. Every correction is a business transaction (reversal, adjustment, re-run) with reason, approver and audit. Stop the bleeding first, then diagnose, then correct. Unknown outcomes stay unknown until evidence resolves them.

## 2. Severity
| Sev | Definition | Response |
|---|---|---|
| S1 | Money/stock/tenant breach, cannot sell, ledger imbalance | Immediate page; incident commander |
| S2 | Posting failures or reconciliation drift affecting some branches | Same day |
| S3 | Single document stuck, cosmetic projection error | Next business day |

## 3. Exception catalogue
| Code | Detection | Likely cause | Safe action |
|---|---|---|---|
| EX-01 Stock drift (Σ movements ≠ on_hand) | Nightly reconciliation | Bug, manual change, failed rebuild | Freeze affected SKU/warehouse; run rebuild dry-run; compare; approve rebuild; add test |
| EX-02 Inventory vs GL mismatch | Daily valuation check | Posting rule gap, backdated cost, rounding | Identify documents; post adjusting journal via approved voucher; fix rule |
| EX-03 Receivable ledger ≠ control account | Daily | Missing posting, allocation bug | Trace by party; reverse/replay posting; adjust with approval |
| EX-04 Unbalanced journal attempt | Constraint error alert | Posting rule defect | Transaction aborted; no data written; fix rule; replay original command with same key |
| EX-05 Period locked error on valid document | User report | Wrong document date or lock too early | Correct date by controlled amend-before-post, or reopen via procedure |
| EX-06 Outbox backlog / DLQ items | Lag metric | Consumer failure, provider outage | Check consumer; fix cause; replay DLQ (audited); idempotent consumers make replay safe |
| EX-07 Payment UNKNOWN beyond threshold | Dashboard | Provider timeout/webhook lost | Query provider status; resolve via adapter; if unresolved, treat per policy and contact provider; never auto-mark failed |
| EX-08 Webhook signature failures spike | Security alert | Misconfiguration or attack | Verify secret rotation; block source; investigate |
| EX-09 Duplicate document suspected | Report / unique violation | Retried command with different key | Compare payloads; reverse duplicate through controlled cancellation |
| EX-10 Negative stock exception | Alert | Policy exception or offline replay | Review within SLA; correct via receipt/adjustment; record cause |
| EX-11 Reservation leak (reserved > needed) | Reconciliation | Missed release | Release stale reservations by job; fix source |
| EX-12 Bank/provider settlement mismatch | Settlement reconciliation | Fees, timing, missing capture | Match manually; post fee journal; raise provider ticket |
| EX-13 Tenant isolation alert | RLS/authz anomaly | Bug or attack | S1; isolate, preserve evidence, notify per policy |
| EX-14 Migration failure | Deploy | Schema/data issue | Roll forward or restore per release plan; never partial manual fix |

## 4. Standard procedures
### 4.1 Triage
Capture correlation id, tenant, branch, document ids, time. Check dashboards (error rate, outbox lag, reconciliation counters). Classify severity. Open incident record.
### 4.2 Safe retry
Retrying a command uses the **same idempotency key**; the system returns the original result or completes the missing effects exactly once. Never create a new key for the same business intent.
### 4.3 Reversal and correction
Use the product's reversal/credit-note/adjustment flows. Finance approves value-affecting corrections. Both original and correcting records remain visible.
### 4.4 Balance rebuild
Admin tool: dry-run diff → review → approve → execute → rerun reconciliation. Executes inside a maintenance flag for the SKU/warehouse. Audited.
### 4.5 DLQ replay
Inspect payload and error; fix consumer or data cause; replay singly then in batch; confirm effects once.
### 4.6 Period reopen
Only AC/FA with reason; limited to the latest locked period; re-lock after correction; audit.

## 5. Daily and monthly controls
Daily: stock reconciliation, valuation-to-GL, receivable/payable control checks, outbox/DLQ review, UNKNOWN payments review, cancellation and discount reports, cash-drawer differences. Monthly: period close checklist, supplier/customer statement sampling, access review.

## 6. Roles and escalation
First line: support/branch manager. Second: finance/inventory owner. Third: engineering on-call. S1: incident commander + owner notification; post-incident review within 5 working days with action items.

## 7. Communication
Customer-facing messages (status page, tenant email) are drafted from templates and approved by the owner; no speculative root cause.

## 8. Tooling required (to be built or procured)
Reconciliation jobs and exception queue UI; rebuild tool; DLQ viewer/replay; provider status query; audit search; dashboards and alerts mapped to this catalogue.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2713-OD-01 | SLA per severity | Operations + Product |
| D2713-OD-02 | Who may run balance rebuild | Security + Finance |
| D2713-OD-03 | Threshold for UNKNOWN payment escalation | Finance |

## 10. Acceptance criteria
- AC-D2713-01: Each exception in §3 has a detection mechanism and a rehearsed procedure.
- AC-D2713-02: A game-day exercise runs EX-01, EX-06, EX-07 end to end and records timings.
- AC-D2713-03: Reviewer records decision.

## 11. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
