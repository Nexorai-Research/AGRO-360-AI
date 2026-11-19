# Engineering Ownership and Delivery Model

Status: **PLANNING DOCUMENT, Prompt 08. Documentation only: no application source, schema, migration, dependency, CI workflow, configuration or existing document was changed by this phase.** Scope: AGRO 360 AI Intelligent Business Assistant only; the three products excluded by Prompt 03 section 2 are outside every work package. No technology, provider or model is selected; unresolved items are recorded as decision dependencies. Baseline: AST-BL-001 v1.0.0 (`governance/`). Index: [IMPLEMENTATION_MASTER_PLAN.md](IMPLEMENTATION_MASTER_PLAN.md).

Roles only; the repository names no people for these roles (decision MD-01). R responsible, A accountable (owner of the outcome), C consulted, I informed. Exactly one A per activity is the Owner for decisions and release; delivery responsibility (R) is by role.

## 1. Responsibility matrix

| Role                                                                          | Product requirements | Architecture and baseline | Module implementation: browser units (MOD-001, 003, 005, 018) | Module implementation: API orchestration and gateway (MOD-006, 007, 009) | Module implementation: M15 logic (MOD-002, 008, 010, 015, 016) | Business integration (owner endpoints and ports) | Security and governance | Data protection and retention | Quality assurance and test engineering | CI/CD | Release approval |
| ----------------------------------------------------------------------------- | -------------------- | ------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------------------------- | ------------------------------------------------ | ----------------------- | ----------------------------- | -------------------------------------- | ----- | ---------------- |
| Owner                                                                         | A                    | A                         | I                                                             | I                                                                        | I                                                              | I                                                | A                       | A                             | I                                      | I     | A                |
| Product owner                                                                 | R                    | C                         | C                                                             | C                                                                        | C                                                              | C                                                | I                       | I                             | C                                      | I     | C                |
| Architecture owner                                                            | C                    | R                         | C                                                             | C                                                                        | C                                                              | C                                                | C                       | C                             | C                                      | C     | C                |
| Assistant Experience Lead                                                     | C                    | C                         | R                                                             | I                                                                        | I                                                              | I                                                | C                       | I                             | C                                      | I     | C                |
| Assistant Platform Lead                                                       | C                    | C                         | C                                                             | R                                                                        | C                                                              | C                                                | C                       | I                             | C                                      | C     | C                |
| Assistant Intelligence Lead                                                   | C                    | C                         | I                                                             | C                                                                        | R                                                              | I                                                | C                       | I                             | C                                      | I     | C                |
| M15 module owner                                                              | C                    | C                         | I                                                             | C                                                                        | R                                                              | C                                                | C                       | I                             | C                                      | I     | C                |
| Business module owners (M02, M05, M06, M07, M08, M09, M10, ...)               | I                    | C                         | I                                                             | C                                                                        | I                                                              | R                                                | C                       | C                             | C                                      | I     | C                |
| Security Lead                                                                 | C                    | C                         | C                                                             | C                                                                        | C                                                              | C                                                | R                       | C                             | C                                      | C     | C                |
| Data Protection Owner                                                         | C                    | C                         | C                                                             | C                                                                        | C                                                              | I                                                | C                       | R                             | I                                      | I     | C                |
| Quality Lead                                                                  | C                    | I                         | C                                                             | C                                                                        | C                                                              | C                                                | C                       | I                             | R                                      | C     | C                |
| Platform Operations Owner (CI/CD owner role not identified in the repository) | I                    | I                         | I                                                             | C                                                                        | I                                                              | I                                                | C                       | I                             | C                                      | R     | C                |

## 2. Work package ownership

| Package | Owner role                    | Complexity (relative) | Justification (evidence)                                                                                           |
| ------- | ----------------------------- | --------------------- | ------------------------------------------------------------------------------------------------------------------ |
| WP-F0   | Quality Lead                  | Medium                | Medium: change class C1, 3 module(s), 0 existing lines in files to modify (0 verified files), 1 open decision(s)   |
| WP-T1a  | Quality Lead                  | Medium                | Medium: change class C1, 3 module(s), 0 existing lines in files to modify (0 verified files), 0 open decision(s)   |
| WP-T1b  | Security Lead                 | Medium                | Medium: change class C1, 3 module(s), 0 existing lines in files to modify (0 verified files), 0 open decision(s)   |
| WP-F1   | Assistant Platform Lead       | Medium                | Medium: change class C2, 2 module(s), 377 existing lines in files to modify (1 verified files), 1 open decision(s) |
| WP-F2   | Security Lead                 | Low                   | Low: change class C1, 2 module(s), 0 existing lines in files to modify (0 verified files), 0 open decision(s)      |
| WP-F3   | Security Lead                 | Low                   | Low: change class C1, 2 module(s), 0 existing lines in files to modify (0 verified files), 0 open decision(s)      |
| WP-F4   | Assistant Experience Lead     | Medium                | Medium: change class C2, 1 module(s), 752 existing lines in files to modify (2 verified files), 0 open decision(s) |
| WP-F5   | Assistant Platform Lead       | Medium                | Medium: change class C1, 3 module(s), 0 existing lines in files to modify (0 verified files), 1 open decision(s)   |
| WP-T2a  | Assistant Platform Lead       | Medium                | Medium: change class C2, 1 module(s), 0 existing lines in files to modify (0 verified files), 0 open decision(s)   |
| WP-T2b  | Assistant Platform Lead       | Medium                | Medium: change class C2, 1 module(s), 599 existing lines in files to modify (2 verified files), 1 open decision(s) |
| WP-T1c  | Assistant Intelligence Lead   | Medium                | Medium: change class C2, 3 module(s), 377 existing lines in files to modify (1 verified files), 1 open decision(s) |
| WP-T11a | Quality Lead                  | Medium                | Medium: change class C1, 2 module(s), 550 existing lines in files to modify (2 verified files), 0 open decision(s) |
| WP-T2c  | Assistant Platform Lead       | High                  | High: change class C2, 1 module(s), 342 existing lines in files to modify (2 verified files), 2 open decision(s)   |
| WP-T3a  | M15 module owner              | Medium                | Medium: change class C2, 1 module(s), 608 existing lines in files to modify (3 verified files), 1 open decision(s) |
| WP-T3d  | Security Lead                 | Medium                | Medium: change class C2, 2 module(s), 651 existing lines in files to modify (3 verified files), 0 open decision(s) |
| WP-T13a | Assistant Platform Lead       | Medium                | Medium: change class C2, 2 module(s), 524 existing lines in files to modify (3 verified files), 0 open decision(s) |
| WP-T3b  | Assistant Platform Lead       | High                  | High: change class C3, 2 module(s), 1430 existing lines in files to modify (3 verified files), 3 open decision(s)  |
| WP-T3c  | M02 module owner              | High                  | High: change class C3, 2 module(s), 222 existing lines in files to modify (1 verified files), 1 open decision(s)   |
| WP-T13b | Assistant Platform Lead       | Medium                | Medium: change class C2, 2 module(s), 510 existing lines in files to modify (2 verified files), 1 open decision(s) |
| WP-T13c | M15 module owner              | Medium                | Medium: change class C2, 2 module(s), 510 existing lines in files to modify (2 verified files), 1 open decision(s) |
| WP-T10a | Security Lead                 | Medium                | Medium: change class C2, 1 module(s), 580 existing lines in files to modify (2 verified files), 1 open decision(s) |
| WP-T10b | Platform Operations Owner     | Medium                | Medium: change class C2, 1 module(s), 448 existing lines in files to modify (3 verified files), 1 open decision(s) |
| WP-T10c | Platform Operations Owner     | High                  | High: change class C3, 1 module(s), 298 existing lines in files to modify (2 verified files), 3 open decision(s)   |
| WP-T6a  | Assistant Experience Lead     | Low                   | Low: change class C1, 2 module(s), 128 existing lines in files to modify (1 verified files), 1 open decision(s)    |
| WP-T6c  | Assistant Experience Lead     | Medium                | Medium: change class C2, 2 module(s), 868 existing lines in files to modify (2 verified files), 0 open decision(s) |
| WP-T6b  | Data Protection Owner         | High                  | High: change class C2, 2 module(s), 782 existing lines in files to modify (2 verified files), 2 open decision(s)   |
| WP-T6d  | Assistant Experience Lead     | Medium                | Medium: change class C2, 2 module(s), 128 existing lines in files to modify (1 verified files), 1 open decision(s) |
| WP-T12a | Assistant Experience Lead     | High                  | High: change class C2, 2 module(s), 1907 existing lines in files to modify (3 verified files), 1 open decision(s)  |
| WP-T12b | Data Protection Owner         | Medium                | Medium: change class C2, 2 module(s), 782 existing lines in files to modify (2 verified files), 1 open decision(s) |
| WP-T12c | Assistant Experience Lead     | High                  | High: change class C2, 2 module(s), 1172 existing lines in files to modify (2 verified files), 0 open decision(s)  |
| WP-T12e | Assistant Experience Lead     | High                  | High: change class C2, 2 module(s), 1509 existing lines in files to modify (2 verified files), 0 open decision(s)  |
| WP-T4   | Assistant Platform Lead       | High                  | High: change class C3, 1 module(s), 0 existing lines in files to modify (0 verified files), 2 open decision(s)     |
| WP-T5   | Knowledge Owner (to be named) | High                  | High: change class C3, 1 module(s), 0 existing lines in files to modify (0 verified files), 2 open decision(s)     |
| WP-T7   | M15 module owner              | Medium                | Medium: change class C2, 2 module(s), 735 existing lines in files to modify (1 verified files), 1 open decision(s) |
| WP-T8   | M15 module owner              | High                  | High: change class C2, 1 module(s), 0 existing lines in files to modify (0 verified files), 2 open decision(s)     |
| WP-T11b | Quality Lead                  | Low                   | Low: change class C1, 1 module(s), 76 existing lines in files to modify (1 verified files), 1 open decision(s)     |
| WP-T12d | Assistant Experience Lead     | Medium                | Medium: change class C2, 1 module(s), 398 existing lines in files to modify (1 verified files), 1 open decision(s) |
| WP-T9   | Architecture owner            | High                  | High: change class C1, 3 module(s), 0 existing lines in files to modify (0 verified files), 7 open decision(s)     |
| WP-T14a | Platform Operations Owner     | Low                   | Low: change class C1, 2 module(s), 0 existing lines in files to modify (0 verified files), 1 open decision(s)      |
| WP-T14b | Security Lead                 | Low                   | Low: change class C1, 2 module(s), 0 existing lines in files to modify (0 verified files), 0 open decision(s)      |
| WP-T14c | Owner (decision)              | Low                   | Low: change class C1, 2 module(s), 0 existing lines in files to modify (0 verified files), 1 open decision(s)      |

Complexity is a relative label from repository evidence (change class, modules, lines in files to modify, open decisions), **not** an estimate of time or effort.

## 3. Completion criteria of a work package

1. All acceptance criteria in the catalog met; exact test counts reported.
2. Diff contains only the permitted files; protected scope untouched.
3. Gates G0 to G8 recorded.
4. Traceability and findings updated; no unrecorded deviation.
5. Owner accepts; the author never accepts.

## 4. Review requirements

One reviewer from the owning module's role and one from Security Lead for any package touching authorization, approval, audit, tenant isolation or external processing (SECURITY-CRITICAL class). Reviewer cannot be the author.

## 5. Merge requirements [V from `docs/ci.md`]

Pull request required; status check `Gate: unit tests` must pass and the branch must be up to date; post-merge integration and end-to-end gate must be green (a red post-merge gate means the main branch is broken and is handled first). Commits and pushes happen only on the owner's instruction.

## 6. Release prerequisites

Acceptance of each included package; security acceptance criteria of `security/17`; no open Critical or High defect; switch-off drill done (WP-T14a); owner decisions for any external processing recorded; owner acceptance.

## 7. Evidence retention

Per package: completion report, test output, diff summary, gate results and approval record are retained with the baseline documents (location to be fixed by the owner; the plan does not create folders). Evidence of baseline integrity is the manifest hash (`governance/12`).
