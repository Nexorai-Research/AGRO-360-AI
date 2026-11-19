# Implementation Risks and Blockers

Status: **PLANNING DOCUMENT, Prompt 08. Documentation only: no application source, schema, migration, dependency, CI workflow, configuration or existing document was changed by this phase.** Scope: AGRO 360 AI Intelligent Business Assistant only; the three products excluded by Prompt 03 section 2 are outside every work package. No technology, provider or model is selected; unresolved items are recorded as decision dependencies. Baseline: AST-BL-001 v1.0.0 (`governance/`). Index: [IMPLEMENTATION_MASTER_PLAN.md](IMPLEMENTATION_MASTER_PLAN.md).

## 1. Blocked and gated packages

| Package                                                                 | Status                    | Waiting for                                              | Plan-level consequence              |
| ----------------------------------------------------------------------- | ------------------------- | -------------------------------------------------------- | ----------------------------------- |
| WP-T2c Real reasoning adapter                                           | BLOCKED                   | VF-03 / SI-01 (approver and terms); ADR-AR-03 (provider) | not planned in detail until decided |
| WP-T3b Proposal, approval and governed execution for class C actions    | BLOCKED                   | VF-01; VF-02; VF-04                                      | not planned in detail until decided |
| WP-T3c Identity seed grant, then chat permission change                 | IMPLEMENTATION DEPENDENCY | VF-10 (M02 owner approval)                               | not planned in detail until decided |
| WP-T13b Prepare tools: requisition and purchase-return drafts (class B) | BLOCKED                   | VF-01                                                    | not planned in detail until decided |
| WP-T13c Recommendation and action-registry tools from chat (class C)    | BLOCKED                   | VF-01                                                    | not planned in detail until decided |
| WP-T10c Rate limit and quota alignment across instances                 | REQUIRES APPROVAL         | VF-12; SI-05; PD-13                                      | not planned in detail until decided |
| WP-T6b Speech processing disclosure and consent                         | REQUIRES APPROVAL         | PD-09 remainder; SI-02                                   | not planned in detail until decided |
| WP-T12b First-use introduction and privacy notice                       | REQUIRES APPROVAL         | PD-09 remainder                                          | not planned in detail until decided |
| WP-T4 Conversation history and memory                                   | BLOCKED                   | ADR-AR-09; SI-03                                         | not planned in detail until decided |
| WP-T5 Knowledge retrieval                                               | BLOCKED                   | ADR-AR-10; PD-14                                         | not planned in detail until decided |
| WP-T7 Proactive in-app notices using existing notice kinds              | REQUIRES APPROVAL         | VF-05                                                    | not planned in detail until decided |
| WP-T8 Multimodal routing to existing analyses                           | BLOCKED                   | VF-03; SI-02                                             | not planned in detail until decided |
| WP-T11b Live baseline for the production reasoning configuration        | BLOCKED                   | VF-03                                                    | not planned in detail until decided |
| WP-T9 Contract correction pack (documentation)                          | REQUIRES APPROVAL         | VF-05; VF-06; VF-07; VF-09; VF-23; KC-03; KC-08          | not planned in detail until decided |
| WP-T14c Pilot and acceptance record                                     | REQUIRES APPROVAL         | MD-01                                                    | not planned in detail until decided |

## 2. Decision dependencies (each recorded once)

Existing IDs are reused; no new decision IDs were created by this plan.

| Decision ID | Subject                                                      | Owner role                               | Packages affected                | Impact if undecided   |
| ----------- | ------------------------------------------------------------ | ---------------------------------------- | -------------------------------- | --------------------- |
| ADR-AR-03   | Reasoning provider                                           | Owner                                    | WP-T2c                           | packages stay BLOCKED |
| ADR-AR-09   | Storage for history and memory                               | Architecture owner                       | WP-T4                            | packages stay BLOCKED |
| ADR-AR-10   | Retrieval mechanism                                          | Architecture owner                       | WP-T5                            | packages stay BLOCKED |
| KC-03       | KC-03                                                        | Owner                                    | WP-T9                            | packages stay gated   |
| KC-08       | KC-08                                                        | Owner                                    | WP-T9                            | packages stay gated   |
| MD-01       | Names for roles                                              | Owner                                    | WP-T14c                          | packages stay gated   |
| MD-03       | Numeric caps and timeouts after measurement                  | Assistant Platform Lead                  | WP-T2b                           | packages stay gated   |
| MD-08       | Which CI gate runs assistant tests                           | Engineering lead                         | WP-F0                            | packages stay gated   |
| PD-09       | Notice wording and processor terms                           | Owner; Data Protection Owner             | WP-T6b, WP-T12b                  | packages stay gated   |
| PD-12       | Numeric targets (latency, availability, accessibility level) | Owner                                    | WP-T1c, WP-T10b, WP-T6a, WP-T12a | packages stay gated   |
| PD-13       | Quota unit                                                   | Owner                                    | WP-T10c                          | packages stay gated   |
| PD-14       | Knowledge sources and owners                                 | Owner; Knowledge Owner                   | WP-T5                            | packages stay BLOCKED |
| PD-19       | Hands-free and wake phrase stance                            | Owner                                    | WP-T6d                           | packages stay gated   |
| PD-20       | Priority of optional visuals                                 | Owner                                    | WP-T12d                          | packages stay gated   |
| SI-02       | Speech and vision processor terms                            | Data Protection Owner                    | WP-T6b, WP-T8                    | packages stay BLOCKED |
| SI-03       | Encryption at rest                                           | Platform Operations Owner                | WP-T4                            | packages stay BLOCKED |
| SI-04       | Audit chain and retention                                    | Owner                                    | WP-T10a                          | packages stay gated   |
| SI-05       | Shared limits                                                | Platform Operations Owner                | WP-T10c                          | packages stay gated   |
| SI-08       | Alignment with the AI incident runbook                       | Security Lead                            | WP-T14a                          | packages stay gated   |
| VF-01       | Enforcement point for chat-write approval                    | Owner; Security Lead, Architecture owner | WP-T3b, WP-T13b, WP-T13c         | packages stay BLOCKED |
| VF-02       | Approval record for chat proposals (later migration)         | Owner; M15 owner                         | WP-T3b                           | packages stay BLOCKED |
| VF-03       | Approver and terms for external processing                   | Owner; Data Protection Owner             | WP-T2c, WP-T8, WP-T11b           | packages stay BLOCKED |
| VF-04       | add_customer control level                                   | Owner; Security Lead                     | WP-T3a, WP-T3b                   | packages stay BLOCKED |
| VF-05       | Event consumption semantics                                  | Architecture owner                       | WP-T7, WP-T9                     | packages stay gated   |
| VF-06       | Error code mapping                                           | Assistant Platform Lead                  | WP-F1, WP-T9                     | packages stay gated   |
| VF-07       | Single owner per contract                                    | Architecture owner                       | WP-T9                            | packages stay gated   |
| VF-09       | Adopt consolidated failure matrix                            | Architecture owner                       | WP-F5, WP-T9                     | packages stay gated   |
| VF-10       | Identity seed before permission change                       | M02 module owner                         | WP-T3c                           | packages stay gated   |
| VF-12       | Deployment topology                                          | Platform Operations Owner                | WP-T10c                          | packages stay gated   |
| VF-23       | Authority class and branch scope fields                      | Architecture owner                       | WP-T9                            | packages stay gated   |

## 3. Plan risks

| ID    | Risk                                                                              | Affects                | Mitigation                                                                  | Severity |
| ----- | --------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------- | -------- |
| PR-01 | Refactoring changes existing behaviour                                            | WP-T2b, WP-F1          | Pinned characterization suite first; single-commit rollback                 | Medium   |
| PR-02 | Shared files (`assistant.controller.ts`, `assistant-core.ts`) become a bottleneck | 46 serialization edges | Orchestrator extraction first; keep packages small                          | Medium   |
| PR-03 | Too many decisions block the valuable packages                                    | WP-T3b, T4, T5, T8     | Independent packages proceed; decisions recorded once and tracked           | High     |
| PR-04 | Test definitions missing for performance and accessibility                        | WP-T6a, T12a           | Measure first; targets DECISION REQUIRED (PD-12)                            | Medium   |
| PR-05 | Contract corrections pending approval leave contracts inconsistent                | WP-T9                  | Corrections are a package; contracts used as frozen with listed limitations | Medium   |
| PR-06 | Plan drift from the frozen baseline                                               | all                    | Traceability matrix and change control                                      | Medium   |
| PR-07 | Candidate file lists may miss files                                               | all                    | Coverage review at kickoff; new files only inside the package directory set | Low      |
| PR-08 | Reliance on stand-in hides integration defects                                    | WP-T2a, T2b            | Integration suites on real modules; only reasoning and delivery stubbed     | Medium   |

Baseline-level risks and findings are in `validation/15` and `governance/03`; they are cross-referenced, not repeated.

## 4. Conditions from the baseline that bound this plan

C2 (chat-write enforcement point), C3 (`add_customer` level), C4 (processor terms), C5 (contract corrections), C6 (identity seed ordering), C7 (idempotency coverage test), C8 (performance and accessibility tests), C9 (baseline committed and tagged; not done). Packages that depend on them are listed in section 1.
