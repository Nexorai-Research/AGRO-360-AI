# 11 Implementation Governance Specification

Status: **GOVERNANCE RECORD, Prompt 07. Documentation only: no application source, schema, migration, API, security implementation or approved baseline content was changed except the two non-destructive corrections recorded in `10` section 7 (ACR-001, ACR-002).** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 stay outside scope for every future prompt. No technology is prescribed. Index: [README.md](README.md).

## 1. Mandatory content of every implementation phase (work package)

| #   | Item                                                                                                                         |
| --- | ---------------------------------------------------------------------------------------------------------------------------- |
| 1   | Objective                                                                                                                    |
| 2   | Scope                                                                                                                        |
| 3   | Explicit exclusions (always including the three excluded products and any technology selection)                              |
| 4   | Prerequisites (work packages, decisions, approvals)                                                                          |
| 5   | Approved modules (IDs)                                                                                                       |
| 6   | Approved files or directories                                                                                                |
| 7   | Dependencies                                                                                                                 |
| 8   | Change budget (class C1, C2, C3 of the repository reports; file ceilings set at kickoff; exceeding a ceiling stops the work) |
| 9   | Implementation sequence                                                                                                      |
| 10  | Testing strategy (unit, contract, integration, security, regression)                                                         |
| 11  | Security checks (SEC and ST IDs)                                                                                             |
| 12  | Regression requirements (named existing suites)                                                                              |
| 13  | Acceptance criteria                                                                                                          |
| 14  | Completion evidence (exact test counts, diff against the budget, status of the gates G0 to G8)                               |

## 2. Rules

1. **Modular**: one work package implements one module or one contract slice. Unrelated modules are never combined.
2. **Independent verification**: dependent modules are not implemented in the same work package when that would stop each from being verified alone; a dependent work package starts only after its prerequisite passes its acceptance.
3. **Approved paths only**: a work package edits only the directories it lists; any other edit needs a change request.
4. **No technology or provider selection** inside a work package unless the owner has approved an ARCHITECTURAL CHANGE.
5. **Business modules**: changes to a business module are made by that module's owner under its own process; the assistant files requests.
6. **Gates**: G0 repository integrity, G1 scope and budget, G2 architecture and ownership, G3 data and tenant integrity, G4 security and authorization, G5 external side effects, G6 database safety, G7 validation and testing, G8 final diff (as used in the earlier engineering reports). Definitions follow the repository's Execution Governance material, which is not re-read here.
7. **Commit and push only on the owner's instruction.**
8. **Evidence**: each work package ends with a report listing documents and files changed, tests run with exact counts, findings, and the gate results; nothing is marked accepted by the author.

## 3. Initial work package catalogue (proposed)

Sequence number groups packages that may run in parallel when their prerequisites pass. Status is the entry readiness at freeze (`13`).

| WP     | Objective                                                                                                         | Modules                   | Track | Approved directories                                               | Prerequisites                 | Entry status                | Seq |
| ------ | ----------------------------------------------------------------------------------------------------------------- | ------------------------- | ----- | ------------------------------------------------------------------ | ----------------------------- | --------------------------- | --- |
| WP-T1a | Characterization tests of the existing chat behaviour (validation, stream framing, guard order, decision-log row) | MOD-006, MOD-001, MOD-002 | T1    | `tests/`, `apps/api/test/`                                         | none                          | READY                       | 1   |
| WP-T1b | Rendering, tool-list parity and read-reach review (SI-07) tests                                                   | MOD-001, MOD-005, MOD-008 | T1    | `tests/`, `apps/web` tests, `evals/assistant`                      | WP-T1a                        | READY                       | 2   |
| WP-T1c | Connect the existing context service to the assistant with sources and freshness                                  | MOD-004, MOD-006, MOD-002 | T1    | `apps/api/src/assistant*.ts`, `modules/ai`                         | WP-T1a                        | READY                       | 3   |
| WP-T2a | Reasoning stand-in and conformance suite (no provider selected)                                                   | MOD-007                   | T2    | `modules/ai/src/domain`, `tests/unit`                              | WP-T1a                        | READY                       | 2   |
| WP-T2b | Orchestrator extraction behind the existing gateway                                                               | MOD-006                   | T2    | `apps/api/src/assistant*.ts`                                       | WP-T1a, WP-T2a                | READY (after prerequisites) | 4   |
| WP-T2c | Real reasoning adapter                                                                                            | MOD-007                   | T2    | `apps/api/src`                                                     | WP-T2b, VF-03                 | BLOCKED (VF-03)             | 5   |
| WP-T3a | Tool catalogue unification and parity test                                                                        | MOD-008                   | T3    | `modules/ai/src/domain/tools.ts`, `apps/api/src/assistant-core.ts` | WP-T1b, VF-04 decision        | READY after VF-04           | 5   |
| WP-T3b | Proposal, approval and execute step; cancel and revoke                                                            | MOD-009, MOD-010          | T3    | `apps/api/src`, `modules/ai`, later migration                      | WP-T3a, VF-01, VF-02, VF-11   | BLOCKED (VF-01, VF-02)      | 6   |
| WP-T3c | Identity seed grant then chat permission change                                                                   | MOD-006, MOD-016          | T3    | `modules/identity` seed (M02 owner), `assistant.controller.ts`     | VF-10 approval by M02 owner   | IMPLEMENTATION DEPENDENCY   | 5   |
| WP-T4  | Conversation history and memory                                                                                   | MOD-012                   | T4    | to be defined                                                      | ADR-AR-09, SI-03              | BLOCKED                     | 7   |
| WP-T5  | Knowledge retrieval                                                                                               | MOD-011                   | T5    | to be defined                                                      | ADR-AR-10, PD-14              | BLOCKED                     | 7   |
| WP-T6a | Voice measurement harness, read-back, device matrix                                                               | MOD-003, MOD-001          | T6    | `apps/web/src`, `tests/`                                           | WP-T1a                        | READY                       | 3   |
| WP-T6b | Speech processing disclosure and consent                                                                          | MOD-003, MOD-018          | T6    | `apps/web/src`                                                     | SI-02                         | REQUIRES APPROVAL (SI-02)   | 5   |
| WP-T7  | Proactive in-app notices using existing notice kinds                                                              | MOD-014, MOD-001          | T7    | `apps/api/src/ai-*`, `apps/web/src`                                | WP-T1c, VF-05 decision        | READY after VF-05           | 5   |
| WP-T8  | Multimodal routing to existing analyses                                                                           | MOD-013                   | T8    | `apps/api/src/ai-ocr*`, bridge                                     | WP-T3b, SI-01, SI-02          | BLOCKED                     | 8   |
| WP-T9  | Contract correction pack (VF-05 to VF-09, VF-23, KC-03, KC-08)                                                    | documentation only        | T9    | `docs/assistant/contracts/`                                        | owner approval of corrections | REQUIRES APPROVAL           | 1   |

Work package budgets and test lists are fixed at each kickoff from `modules/12`, `modules/13`, `security/14` and `contracts/18`; none is started by this document.
