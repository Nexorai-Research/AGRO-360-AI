# 13 Implementation Entry Criteria

Status: **GOVERNANCE RECORD, Prompt 07. Documentation only: no application source, schema, migration, API, security implementation or approved baseline content was changed except the two non-destructive corrections recorded in `10` section 7 (ACR-001, ACR-002).** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 stay outside scope for every future prompt. No technology is prescribed. Index: [README.md](README.md).

## 1. Baseline-level conditions (Prompt 07 section 11)

| #     | Condition                            | Status                  | Evidence                                                                                         |
| ----- | ------------------------------------ | ----------------------- | ------------------------------------------------------------------------------------------------ |
| EC-1  | Architecture foundation accepted     | MET WITH CONDITIONS     | Actual status B (`validation/18`); stated as accepted in Prompt 07; discrepancy recorded in `01` |
| EC-2  | Product scope frozen                 | MET                     | `06`                                                                                             |
| EC-3  | Module responsibilities approved     | MET                     | Owner statement Prompt 07 s1; `07`                                                               |
| EC-4  | Integration contracts established    | MET WITH LIMITATIONS    | `08`; corrections pending (VF-06, 07, 09, 23)                                                    |
| EC-5  | Security baseline approved           | MET WITH CONDITIONS     | `09`; VF-01, VF-03, VF-04 open                                                                   |
| EC-6  | Data ownership defined               | MET WITH LIMITATIONS    | `contracts/02`, `modules/11`; VF-02, VF-07, VF-23                                                |
| EC-7  | Testing requirements established     | MET WITH LIMITATIONS    | `modules/12`, `13`, `security/14`, `contracts/18`; VF-08                                         |
| EC-8  | Change governance documented         | MET                     | `10`, `11`, `12`                                                                                 |
| EC-9  | Critical dependencies identified     | MET                     | `03`, `05`; critical list in `validation/15`                                                     |
| EC-10 | Work packages independently testable | MET FOR LISTED PACKAGES | `11` section 3; blocked packages named                                                           |

## 2. Work-package-level conditions

| #     | Condition                                                             |
| ----- | --------------------------------------------------------------------- |
| EC-W1 | Prerequisite work packages passed their acceptance                    |
| EC-W2 | Every decision named in its prerequisites is recorded in `decisions/` |
| EC-W3 | For any write: per-route idempotency coverage test exists (VF-11)     |
| EC-W4 | For any new store: isolation test planned and mechanism approved      |
| EC-W5 | For any external processing: approver, terms, notice recorded (VF-03) |
| EC-W6 | Change budget and approved directories written at kickoff             |
| EC-W7 | Owner instruction to start the package                                |

## 3. Entry readiness by work package

| Work package                                                                                                             | Entry status                | Blocking items                |
| ------------------------------------------------------------------------------------------------------------------------ | --------------------------- | ----------------------------- |
| WP-T1a Characterization tests of the existing chat behaviour (validation, stream framing, guard order, decision-log row) | READY                       | none                          |
| WP-T1b Rendering, tool-list parity and read-reach review (SI-07) tests                                                   | READY                       | WP-T1a                        |
| WP-T1c Connect the existing context service to the assistant with sources and freshness                                  | READY                       | WP-T1a                        |
| WP-T2a Reasoning stand-in and conformance suite (no provider selected)                                                   | READY                       | WP-T1a                        |
| WP-T2b Orchestrator extraction behind the existing gateway                                                               | READY (after prerequisites) | WP-T1a, WP-T2a                |
| WP-T2c Real reasoning adapter                                                                                            | BLOCKED (VF-03)             | WP-T2b, VF-03                 |
| WP-T3a Tool catalogue unification and parity test                                                                        | READY after VF-04           | WP-T1b, VF-04 decision        |
| WP-T3b Proposal, approval and execute step; cancel and revoke                                                            | BLOCKED (VF-01, VF-02)      | WP-T3a, VF-01, VF-02, VF-11   |
| WP-T3c Identity seed grant then chat permission change                                                                   | IMPLEMENTATION DEPENDENCY   | VF-10 approval by M02 owner   |
| WP-T4 Conversation history and memory                                                                                    | BLOCKED                     | ADR-AR-09, SI-03              |
| WP-T5 Knowledge retrieval                                                                                                | BLOCKED                     | ADR-AR-10, PD-14              |
| WP-T6a Voice measurement harness, read-back, device matrix                                                               | READY                       | WP-T1a                        |
| WP-T6b Speech processing disclosure and consent                                                                          | REQUIRES APPROVAL (SI-02)   | SI-02                         |
| WP-T7 Proactive in-app notices using existing notice kinds                                                               | READY after VF-05           | WP-T1c, VF-05 decision        |
| WP-T8 Multimodal routing to existing analyses                                                                            | BLOCKED                     | WP-T3b, SI-01, SI-02          |
| WP-T9 Contract correction pack (VF-05 to VF-09, VF-23, KC-03, KC-08)                                                     | REQUIRES APPROVAL           | owner approval of corrections |

Summary: 8 packages can start (after their package prerequisites), 3 need a decision or dependency, 5 are blocked. An unresolved item blocks only the packages that name it.

## 4. Final entry assessment

**B. BASELINE FROZEN, IMPLEMENTATION READY WITH CONDITIONS.** Implementation may begin with the READY work packages when the owner instructs; packages WP-T2c, WP-T3b, WP-T4, WP-T5 and WP-T8 may not begin until their named items are decided. Not A: the three HIGH findings are open and the validation status is B. Not C: nothing blocks the freeze or the independent work packages.
