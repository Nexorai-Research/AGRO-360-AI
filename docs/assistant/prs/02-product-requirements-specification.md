# 02 Product Requirements Specification

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

## 1. Purpose and scope

This specification defines **what** the AGRO 360 AI Intelligent Assistant must accomplish, before deciding how it is built. It builds on the Prompt 00 baseline (`docs/assistant/baseline/`) and does not repeat repository discovery. No technology, framework, model, provider or database is selected or implied.

In scope: agro-retail business users of the existing web application (roles listed in `03`). Out of scope: autonomous high-impact execution, cross-tenant learning, replacement of the existing assistant.

## 2. Document map

See [README.md](README.md). Reading order: vision `01`, this document, personas `03`, requirement catalogues `04` and `05`, area documents `06` to `13`, use cases `14`, scope `15`, roadmap `16`, traceability `17`, acceptance `18`.

## 3. Requirement totals

| Kind                                         | Count                                       |
| -------------------------------------------- | ------------------------------------------- |
| Product objectives (PO)                      | 12                                          |
| Personas (PE)                                | 11 (verified roles 9, proposed or future 2) |
| Functional requirements (FR)                 | 141                                         |
| Non-functional requirements (NF)             | 15                                          |
| Security requirements (SR)                   | 15                                          |
| Use cases (AUC)                              | 26                                          |
| Business intelligence capabilities (BI)      | 11                                          |
| Catalogued actions (ACT)                     | 24                                          |
| Product decisions open (PD)                  | 20                                          |
| **Total identified requirements (FR+NF+SR)** | **171**                                     |

Functional requirements by release: MVP 80, R1 50, R2 7, ADV 2, FUT 2. By current state: exists and must be preserved 47, partly exists 50, new 44.

## 4. Existing functionality that must be preserved [V]

The `/assistant/chat` and `/assistant/chat/stream` behaviour; the 14 tools and their confirmation cards; the read allow-list; screen scanning and field filling without submitting; the rule-based offline mode; push-to-talk, spoken replies and interruption; the walking-farmer appearance with reduce-motion support; franchise switch, per-tool switch and quota; the decision log; the AI action registry and approval token; the evaluation set and its regression rule; row-level isolation and permission default-deny tests.

## 5. Assumptions

A1 Staff users of the current web application are the first audience. A2 English, Hindi, Marathi and Hinglish are the quality targets. A3 No real messaging or payment provider exists to test against. A4 Business modules remain the only source of business figures. A5 Release names MVP, R1, R2, ADV, FUT, OOS express priority, not dates.

## 6. Constraints

Technology neutrality in this phase. Existing module boundaries and permission model are binding. Documentation follows repository conventions and the module DAG is unchanged.

## 7. Dependencies on existing modules

| Need                                                        | Module                            | State [V]                                                   |
| ----------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------- |
| Sales, stock, customers, receivables, payables, cash, tax   | M07, M05, M08, M09, M06, M10, M11 | Exist with APIs and ports                                   |
| Governed reports and business context                       | M13                               | Context engine exists, not yet used by the assistant        |
| Governance, engines, actions, documents, knowledge workflow | M15                               | Exist                                                       |
| Outbound messaging                                          | M14                               | Mock only, so proactive messages beyond the app are blocked |
| Purchase order and goods-receipt aggregate                  | M06                               | Read port missing                                           |
| Interest on credit                                          | M09                               | Exposure to the assistant unverified                        |

## 8. Product risks

| ID    | Risk                                                                          | Mitigation direction                                             |
| ----- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| PR-01 | Wrong or invented figures damage trust                                        | Grounding, source and time on every figure, refusal when unknown |
| PR-02 | An unsafe write via voice or injected text                                    | Tap confirmation, server-side approval, untrusted-data rule      |
| PR-03 | Role defaults leave counter staff without the assistant or give it too widely | Decide PD-04, PD-05                                              |
| PR-04 | Privacy objections to speech and external processing                          | Notice and consent (PD-09) before release                        |
| PR-05 | Scope growth (AR, advanced visuals) delays the core                           | Release boundaries, ADV and FUT never block                      |
| PR-06 | Conversation and memory create new sensitive data                             | Opt-in, expiry, deletion, decision PD-07                         |
| PR-07 | Quality unmeasured in the field (devices, languages, networks)                | Measure before targets; evaluation set growth                    |
| PR-08 | Expectation gap: modules marked DONE are not accepted                         | State module status honestly in answers and docs                 |

## 9. Product decisions register

Owner decisions of 2026-11-18 are recorded in [`../decisions/README.md`](../decisions/README.md).

Technology choices are not decisions of this phase. Open product decisions:

| ID    | Decision                                                                                                                      | Affects                          | Note                                                          |
| ----- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------- |
| PD-01 | Supply the approved 12-phase roadmap or accept the proposed release plan                                                      | Release roadmap alignment        | [U]                                                           |
| PD-02 | Product scope: agro-retail only (school, pharmacy and hotel are not part of this product)                                     | Personas, scope                  | DECIDED by owner 2026-11-18                                   |
| PD-03 | Are farmers (portal users) assistant users? Separate portal identity exists                                                   | Persona PE-11, privacy, language | [U]                                                           |
| PD-04 | Which roles get the assistant by default (Cashier, HR Manager, Field Officer, Auditor lack `ai.assistant.use` today)          | FR-GOV-05, personas              | DECIDED 2026-11-18                                            |
| PD-05 | Should chat require `ai.assistant.use` instead of any signed-in session                                                       | FR-GOV-05, SR-02                 | DECIDED 2026-11-18                                            |
| PD-06 | Which writes stay in chat and at what risk tier (`add_customer`, `record_payment`)                                            | ACT-E-01, ACT-E-02               | DECIDED 2026-11-18                                            |
| PD-07 | Retention, redaction and deletion for conversation history and memory                                                         | FR-CNV-11, FR-MEM-*, NF-15       | DECIDED 2026-11-18                                            |
| PD-08 | Confirm that a spoken yes never confirms a write (tap required)                                                               | FR-VOI-10                        | DECIDED 2026-11-18                                            |
| PD-09 | Basis, notice and consent for processing business data outside the platform and for speech processing by the device vendor    | SR-10, NF-06, FR-VOI-11          | DECIDED in part 2026-11-18 (approver and provider terms open) |
| PD-10 | Is a tamper-evident audit chain required for assistant records                                                                | NF-09                            | [U]                                                           |
| PD-11 | Confirm the list of actions the assistant must never execute (posting, supplier payments, payroll, tax filing, price changes) | FR-ACT-10, ACT-X-*               | DECIDED 2026-11-18                                            |
| PD-12 | Availability and latency objectives (voice, text) after measurement                                                           | NF-02, NF-03                     | [U]                                                           |
| PD-13 | Quota unit: calls or units of work; per user and per franchise limits                                                         | NF-13, FR-GOV-06                 | [U]                                                           |
| PD-14 | Knowledge sources, owners and sign-off for business and agronomy answers                                                      | FR-BIZ-23, FR-MMD-04             | [U]                                                           |
| PD-15 | Does M09 expose interest accrual for the assistant to read                                                                    | FR-BIZ-17                        | VERIFIED 2026-11-18: read exposure exists (M09 port)          |
| PD-16 | Proactive delivery channels: in-assistant only, or also messages (real provider needed)                                       | FR-PRO-*, ACT-E-05               | Proposed: in-assistant only until a real provider exists      |
| PD-17 | Languages beyond English, Hindi, Marathi, Hinglish for assistant answers (UI has 23)                                          | FR-LNG-05                        | [U]                                                           |
| PD-18 | Should Shop Manager and Sales Executive become distinct roles                                                                 | PE-04, PE-06                     | [U]                                                           |
| PD-19 | Position on hands-free listening and wake phrase privacy                                                                      | FR-VOI-08, FR-VOI-09             | [U]                                                           |
| PD-20 | Priority of camera, 3D and AR relative to the core                                                                            | FR-VIS-07..09                    | Proposed: after core                                          |
