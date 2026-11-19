# 05 Module Dependency Validation

Status: **VALIDATION REPORT, Prompt 06. Controlled documentation only: no application source, schema, migration, API, workflow or approved architecture was changed. Independent checks were run by reading the approved documents and the repository; no application code was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology is prescribed. Finding classes use the Prompt 06 severities (CRITICAL, HIGH, MEDIUM, LOW, INFORMATIONAL). Index: [README.md](README.md).

The dependency graph was **rebuilt from `modules/06` text** and compared with the data file and with `modules/08` and `modules/02`; all agree (30 contracts, 30 edges, 0 differences). Every dependency has a documented purpose in `modules/06` (item 'Business purpose').

## 1. Module checks

| Module                                           | 20-field contract | Owner role                                             | Primary FR | Fan-out | Fan-in | Acceptance | Independent tests |
| ------------------------------------------------ | ----------------- | ------------------------------------------------------ | ---------- | ------- | ------ | ---------- | ----------------- |
| MOD-001 Assistant Interaction Management         | 0 of 20           | Assistant Experience Lead                              | 14         | 6       | 0      | present    | 6 contracts       |
| MOD-002 Conversational Intelligence              | 0 of 20           | Assistant Intelligence Lead                            | 17         | 1       | 1      | present    | 2 contracts       |
| MOD-003 Voice Intelligence                       | 0 of 20           | Assistant Experience Lead                              | 10         | 1       | 1      | present    | 2 contracts       |
| MOD-004 Business Context Intelligence            | 0 of 20           | M13 Reporting module owner (existing)                  | 6          | 0       | 2      | present    | 2 contracts       |
| MOD-005 Application Awareness                    | 0 of 20           | Assistant Experience Lead                              | 6          | 0       | 1      | present    | 1 contracts       |
| MOD-006 Assistant Orchestration                  | 0 of 20           | Assistant Platform Lead                                | 3          | 9       | 1      | present    | 10 contracts      |
| MOD-007 AI Gateway and Provider Abstraction      | 0 of 20           | Assistant Platform Lead                                | 0          | 1       | 2      | present    | 3 contracts       |
| MOD-008 Business Tool Registry                   | 0 of 20           | M15 module owner (existing)                            | 7          | 0       | 3      | present    | 3 contracts       |
| MOD-009 Business Action Execution                | 0 of 20           | Assistant Platform Lead                                | 25         | 4       | 2      | present    | 6 contracts       |
| MOD-010 Permission and Approval Management       | 0 of 20           | M15 module owner (existing) with Security Lead review  | 5          | 2       | 2      | present    | 4 contracts       |
| MOD-011 Knowledge Intelligence                   | 0 of 20           | Knowledge Owner (to be named, PD-14)                   | 1          | 0       | 1      | present    | 1 contracts       |
| MOD-012 Conversation and Memory Management       | 0 of 20           | Assistant Platform Lead with Data Protection Owner     | 10         | 1       | 2      | present    | 3 contracts       |
| MOD-013 Multimodal Intelligence                  | 0 of 20           | M15 module owner (existing)                            | 7          | 2       | 1      | present    | 3 contracts       |
| MOD-014 Proactive Business Intelligence          | 0 of 20           | M15 module owner (existing)                            | 10         | 2       | 1      | present    | 3 contracts       |
| MOD-015 Outcome Intelligence                     | 0 of 20           | Quality Lead                                           | 3          | 1       | 2      | present    | 3 contracts       |
| MOD-016 Audit and Governance                     | 0 of 20           | M15 module owner (existing) with Data Protection Owner | 6          | 0       | 5      | present    | 5 contracts       |
| MOD-017 Assistant Observability                  | 0 of 20           | Platform Operations Owner                              | 2          | 0       | 1      | present    | 1 contracts       |
| MOD-018 Assistant Experience and Personalization | 0 of 20           | Assistant Experience Lead                              | 9          | 0       | 2      | present    | 2 contracts       |

## 2. Graphs

| Graph                                                   | Nodes                    | Edges           | Cycles                            | Source         |
| ------------------------------------------------------- | ------------------------ | --------------- | --------------------------------- | -------------- |
| Module dependency (call)                                | 18                       | 30              | 0                                 | `modules/06`   |
| Integration (incl. optional)                            | 18                       | 30 (8 optional) | 0                                 | `modules/06`   |
| Data ownership (module to contract)                     | 18 modules, 14 contracts | 21              | 0 (ownership is not a dependency) | `contracts/03` |
| API dependency (owner module to contract)               | 18 modules, 29 APIs      | 39              | 0                                 | `contracts/05` |
| Event dependency (consumer on producer)                 | 18                       | 12              | 0 (self-consumption of EV-A09: 1) | `contracts/08` |
| Security dependency (calls to policy, audit, catalogue) | 18                       | 10              | 0                                 | `modules/06`   |
| Combined call plus event                                | 18                       | 40              | 5 (logical, see `06`)             | both           |

## 3. Findings

- **Circular dependencies**: none in the call graph; event semantics add logical cycles (VF-05, see `06`).
- **Hidden dependencies**: 9 assistant event producer-consumer pairs have no module contract: EV-A01 MOD-012 to MOD-017, EV-A02 MOD-006 to MOD-015, EV-A02 MOD-006 to MOD-017, EV-A03 MOD-009 to MOD-017, EV-A04 MOD-010 to MOD-014, EV-A06 MOD-009 to MOD-017, EV-A07 MOD-009 to MOD-017, EV-A08 MOD-014 to MOD-017, EV-A09 MOD-015 to MOD-017 (VF-05).
- **Excessive coupling**: MOD-006 has fan-out 9 (an orchestrator, by design); highest fan-in: MOD-016 (5), MOD-008 (3), MOD-015 (2), MOD-018 (2) (sinks and the catalogue; expected).
- **Duplicate responsibility**: none; touching boundaries have single owners (`modules/03`). Audit and outcome have a call path and an event path (VF-05).
- **Conflicting ownership**: contracts name several owners (VF-07); modules own components uniquely (34 components, no component in two modules).
- **Missing interfaces**: none among modules; business-side gaps are KC items.
- **Unnecessary cross-module access**: none introduced; inherited SQL cross-schema reads are KC-11.
- **Existing DAG**: 16 modules, 32 edges, cycles 0 (computed from `docs/architecture/module-dag.json`).
