# 17 Architecture Approval Checklist

Status: **VALIDATION REPORT, Prompt 06. Controlled documentation only: no application source, schema, migration, API, workflow or approved architecture was changed. Independent checks were run by reading the approved documents and the repository; no application code was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology is prescribed. Finding classes use the Prompt 06 severities (CRITICAL, HIGH, MEDIUM, LOW, INFORMATIONAL). Index: [README.md](README.md).

For the owner. Items marked [ ] need a decision or confirmation; nothing here is approved by this document.

## A. Confirmations of inferred approvals

- [ ] A1 `modules/` (Prompt 03) is approved. Basis today: wording of Prompt 04.
- [ ] A2 `contracts/` (Prompt 05) is approved. Basis today: wording of Prompt 06.

## B. Decisions that unblock HIGH items

- [ ] B1 (VF-01) Where chat-write approval is enforced: assistant execute step in the API layer invoking the owner module's public port under the person's request context, or other. Recommended: execute step in the API layer.
- [ ] B2 (VF-02) Allow a later, separately approved migration for a proposal and approval record independent of recommendations.
- [ ] B3 (VF-03, SI-01, SI-02) Name the approver and record terms for the reasoning, vision and speech processors, or confirm that those features stay off.
- [ ] B4 (VF-04) `add_customer`: keep Class C with approval, or reclassify with confirmation only.

## C. Architecture decisions

- [ ] C1 (VF-05) Event consumption is not a dependency edge; one path for audit and outcome; remove the EV-A09 self-consumer.
- [ ] C2 (VF-12, ADR-AR-13) Deployment topology (one or several instances).
- [ ] C3 (ADR-AR-09, ADR-AR-10, SI-03) Storage mechanism for history and memory, and retrieval mechanism and sources for knowledge; encryption at rest.
- [ ] C4 (VF-10) Identity seed change for Cashier, HR Manager, Field Officer, Auditor before the chat permission is tightened.

## D. Corrections to approve (not applied)

- [ ] D1 (VF-06) Map proposed error codes to existing platform codes.
- [ ] D2 (VF-07) One owner per contract.
- [ ] D3 (VF-08, VF-23) Add per-contract acceptance, authority class and branch scope; add performance and accessibility tests (targets PD-12).
- [ ] D4 (VF-09) Adopt the consolidated failure matrix (`12`).
- [ ] D5 (VF-13, VF-16, VF-17, VF-18) Documentation pass.

## E. Still open from earlier phases

MD-01 (owner names), MD-02 to MD-08, PD-01 (roadmap), PD-10, PD-12 to PD-14, PD-16 to PD-20, SI-03 to SI-11, KC-03 to KC-15.
