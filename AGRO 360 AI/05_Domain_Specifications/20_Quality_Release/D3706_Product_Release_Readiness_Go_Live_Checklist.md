# D3706 — Product Release Readiness & Go-Live Checklist

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored checklist. Every item is **unchecked**; nothing has been verified. Not approved. |
| Owner / reviewers | Product owner / release manager (owner); Engineering lead, Security owner, Finance owner, Support lead, Legal |
| Sources | D3701, D3702, D3605, D3603, D3602, D3801; all launch-critical acceptance records |
| Depends on | All launch-critical acceptance records |
| Required before | General availability and each customer go-live |

## 1. How to use
Two levels: **Product GA gate** (once per major release) and **Customer go-live gate** (per tenant). Each item has an owner, evidence link, status (NOT STARTED / IN PROGRESS / DONE / WAIVED with approver and expiry). A single NO-GO item in a Critical row blocks release.

## 2. Product GA gate
| # | Area | Gate item | Evidence | Critical |
|---|---|---|---|---|
| G1 | Scope | Release scope approved (D3801); open scope changes resolved | Signed baseline | Yes |
| G2 | Requirements | In-scope rows reviewed; coverage report (D3701) | Matrix export | Yes |
| G3 | Functional | All in-scope journeys pass E2E; no open Critical/High defects | Test report | Yes |
| G4 | Correctness | Ledger/stock invariants, reconciliation, idempotency suites green | CI evidence | Yes |
| G5 | Tax & legal | Tax rules, invoice formats, numbering, regulated-product rules signed by qualified reviewers (D3101–D3103) | Sign-offs | Yes |
| G6 | Privacy | Data inventory, retention, DSR process, consent flows (D3105) | Review record | Yes |
| G7 | Security | Pen test done, no open Critical/High; scans clean (D3605) | Report | Yes |
| G8 | Performance | SLOs met in load test; capacity plan (D3602/D3703) | Test report | Yes |
| G9 | Resilience | Backup restore and failover drills passed (D3603) | Drill logs | Yes |
| G10 | Operations | Monitoring, alerts, runbooks, on-call ready (D3606) | Game-day record | Yes |
| G11 | Support | Support model, knowledge base, escalation tested (D3705) | Readiness review | Yes |
| G12 | Training | Role guides and training delivered (D3707) | Materials, attendance | No |
| G13 | Usability | Core journeys meet targets; accessibility issues triaged (D3505) | Test report | Yes |
| G14 | Migration | Onboarding runbook rehearsed (D3704) | Pilot record | Yes |
| G15 | Release mgmt | Rollout and rollback rehearsed; release notes ready (D3608, D3708) | Rehearsal log | Yes |
| G16 | Commercial | Plans, pricing, contracts, SLAs approved (D3802) | Approvals | Yes |
| G17 | Data exit | Export and exit procedures tested (D3803) | Test record | No |
| G18 | Conformance | No expired waivers; debt register reviewed (D3804) | Register | Yes |
| G19 | Documentation | Approved specs for shipped scope; no scaffold documents behind shipped features | Doc register | Yes |
| G20 | Open decisions | All release-blocking decisions closed (Open Decisions Register) | Register | Yes |

## 3. Customer go-live gate
Tenant provisioned and configured; users/roles/approval limits set; branches, series, tax and templates verified by the customer; data migration reconciled and signed (D3704); hardware tested; staff trained; paper fallback plan; support contacts and hypercare schedule; backup/DR expectations communicated; legal documents accepted; go/no-go meeting with customer owner; first-day monitoring plan.

## 4. Rollback and abort criteria
Defined before launch: triggers (reconciliation mismatch, Sev-1 defect, security finding, unsafe data), decision owner, time-box, procedure (revert to previous release or return to prior system), communication plan.

## 5. Go/No-Go meeting
Participants: product owner, engineering lead, security owner, finance owner, support lead, legal/compliance, customer success. Agenda: gate review, risks, waivers, decision, communication. Decision recorded (GO / GO WITH CONDITIONS / NO-GO) with names, date, conditions and review dates.

## 6. Post-launch
Hypercare period with daily review; defect and incident triage; success metrics review at 2 and 6 weeks; retrospective; backlog updates; waivers closed.

## 7. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3706-OD-01 | Which gate items are Critical (final list) | Product + Engineering |
| D3706-OD-02 | Waiver authority and maximum duration | Product + Security |
| D3706-OD-03 | Pilot customers and success criteria | Product |

## 8. Acceptance criteria
- AC-D3706-01: Checklist completed with evidence for every Critical item before GA.
- AC-D3706-02: Go/No-Go decision recorded with named approvers.

## 9. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
