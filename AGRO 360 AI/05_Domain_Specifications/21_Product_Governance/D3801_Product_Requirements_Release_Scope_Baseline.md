# D3801 — Product Requirements & Release Scope Baseline

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | **Proposed** scope baseline for Product Owner decision. Nothing here is committed scope until the owner approves it and records the date. |
| Owner / reviewers | Product owner (owner); Solution architect, Finance owner, Domain experts, Sales/Commercial |
| Sources | Use Case Spec V1.0; Matrix V1.1; Architecture V2.0 (releases R0–R8); Draft Use Cases V0.1; Audit report F-01, F-02, F-05 |
| Depends on | Discovery and market decisions |
| Required before | Every release |

## 1. Product statement
AGRO 360 AI is a multi-tenant ERP for agro-input retailers (fertilizer, seed, pesticide, equipment): fast POS billing with GST-ready invoices, batch/expiry-aware inventory, procurement, farmer credit (udhari), accounting, agri-compliance, with reporting, messaging and — later — AI assistance, offline operation and partner portals. Sold as SaaS to many shops without per-customer code changes.

## 2. Target users and outcomes (to validate — D3501)
Owner: see the business and control leakage. Manager: run the day with approvals. Cashier: bill fast, correct, compliant. Keeper: receive and count accurately. Accountant: close the books without re-keying. Farmer/dealer: transparent dues, orders and advice.
Outcome hypotheses (measure after launch): bill time, stock accuracy, expiry loss, overdue days, month-end close time, support tickets per shop. Targets are set by the owner after baseline measurement.

## 3. Proposed release scope
| Release | Contents | Entry gate |
|---|---|---|
| **MVP = R0 + R1 + R2 + R3 (+ R4 essentials)** | Tenant/identity/config; catalogue and inventory with batch/expiry; procure-to-stock; POS with GST invoice, payments, returns, shift; core accounting; credit sales and collections; licence enforcement; basic reports; notifications; backup/monitoring | Phase 2.6 accepted; tax/numbering/costing confirmed |
| GA (adds R4 completion + parts of R5) | Compliance registers, GST data preparation, bank reconciliation, quotations/orders, returns variants, transfers/counts | Pilot results; security test |
| Post-GA waves | R6 agriculture CRM, HR/payroll, logistics; R7 AI; R8 offline, gateway payments, portals, devices | Per-wave business case |
Counts in the coverage matrix: R0 28, R1 34, R2 16, R3 30, R4 16, R5 116, R6 63, R7 82, R8 60 rows. The 124 rows in R0–R4 are the proposed MVP/GA core; R5 needs re-slicing before commitment.

## 4. Explicit exclusions from MVP (proposal)
Offline POS; payment gateway/UPI collect; WhatsApp automation beyond templates; AI features; partner portals and farmer app; payroll; hardware beyond barcode scanner and thermal printer; e-invoice/e-way submission; multi-currency; marketplace integration; white-label. Each remains in the roadmap.

## 5. Constraints and non-negotiables
Tenant isolation; append-only stock and immutable journals; no last-write-wins for money/stock; AI advisory only; no compliance claims without qualified review; independent repository (`ganesh-agroshop` read-only); decisions listed in the Open Decisions Register are not assumed.

## 6. Dependencies on external decisions
Launch jurisdiction and tax rules; invoice numbering policy; costing method confirmation; cloud/region; identity details; payment provider; languages; pricing and packaging (D3802). Without these, R3 cannot process real tenant data.

## 7. Prioritisation method
MoSCoW from the catalogue (148 Must, 102 Should, 30 Could for V1) filtered by dependency order (architecture slices) and risk (HIGH-risk rows earlier for learning). P1 volume (132 UCs) is too large for one release; the slice plan (R0–R4) splits it. Rows without a driving feature (86 V1 UCs) are reviewed by the owner: keep as platform requirement, merge, or drop.

## 8. Change control
Any addition, removal, deferral or re-prioritisation: request → impact analysis (modules, tests, documents, schedule, risk) → decision by product owner (and architect for design impact) → update of D3701 matrix and this baseline → version bump. Scope freeze per release at design freeze; late additions need explicit trade-off (what leaves).

## 9. Success criteria for MVP acceptance (proposal)
A pilot shop completes real cash and credit sales end to end for an agreed period with reconciled stock and books; no Critical/High defects; security and backup/restore tests passed; day-end and month-end close completed by the accountant without workarounds; pilot users sign UAT.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| D3801-OD-01 | Approve the MVP/GA/post-GA split | Product owner |
| D3801-OD-02 | Pilot shop(s) and duration | Product owner |
| D3801-OD-03 | Which of the 86 driving-feature-less UCs are in MVP | Product owner |
| D3801-OD-04 | Re-slice of R5 | Product + Architect |
| D3801-OD-05 | Target customer size/segment for launch | Product + Commercial |

## 11. Acceptance criteria
- AC-D3801-01: Owner approves scope for each release in writing with date.
- AC-D3801-02: Every in-scope row has a reviewed mapping (D3701) and a specification.
- AC-D3801-03: Exclusions and dependencies are visible to all stakeholders.

## 12. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Proposed baseline authored |
