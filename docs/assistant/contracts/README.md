# Intelligent Assistant - Data, API and Event Contracts (Prompt 05)

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

Central contract index. Does not duplicate `baseline/`, `prs/`, `arch/`, `modules/` or `security/`.

| #   | Document                                           | File                                                                                                                 |
| --- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 01  | Assistant data architecture specification          | [01-assistant-data-architecture-specification.md](01-assistant-data-architecture-specification.md)                   |
| 02  | Assistant data ownership matrix                    | [02-assistant-data-ownership-matrix.md](02-assistant-data-ownership-matrix.md)                                       |
| 03  | Assistant data contract catalogue                  | [03-assistant-data-contract-catalogue.md](03-assistant-data-contract-catalogue.md)                                   |
| 04  | Api architecture specification                     | [04-api-architecture-specification.md](04-api-architecture-specification.md)                                         |
| 05  | Api contract catalogue                             | [05-api-contract-catalogue.md](05-api-contract-catalogue.md)                                                         |
| 06  | Business api integration matrix                    | [06-business-api-integration-matrix.md](06-business-api-integration-matrix.md)                                       |
| 07  | Event architecture specification                   | [07-event-architecture-specification.md](07-event-architecture-specification.md)                                     |
| 08  | Event contract catalogue                           | [08-event-contract-catalogue.md](08-event-contract-catalogue.md)                                                     |
| 09  | Producer consumer matrix                           | [09-producer-consumer-matrix.md](09-producer-consumer-matrix.md)                                                     |
| 10  | Asynchronous workflow contracts                    | [10-asynchronous-workflow-contracts.md](10-asynchronous-workflow-contracts.md)                                       |
| 11  | Transaction integrity specification                | [11-transaction-integrity-specification.md](11-transaction-integrity-specification.md)                               |
| 12  | Idempotency and duplicate prevention specification | [12-idempotency-and-duplicate-prevention-specification.md](12-idempotency-and-duplicate-prevention-specification.md) |
| 13  | Api and event security contracts                   | [13-api-and-event-security-contracts.md](13-api-and-event-security-contracts.md)                                     |
| 14  | Module dependency validation report                | [14-module-dependency-validation-report.md](14-module-dependency-validation-report.md)                               |
| 15  | Data ownership conflict report                     | [15-data-ownership-conflict-report.md](15-data-ownership-conflict-report.md)                                         |
| 16  | Contract versioning and compatibility policy       | [16-contract-versioning-and-compatibility-policy.md](16-contract-versioning-and-compatibility-policy.md)             |
| 17  | Contract failure and recovery specification        | [17-contract-failure-and-recovery-specification.md](17-contract-failure-and-recovery-specification.md)               |
| 18  | Contract testing strategy                          | [18-contract-testing-strategy.md](18-contract-testing-strategy.md)                                                   |
| 19  | Requirements to contract traceability matrix       | [19-requirements-to-contract-traceability-matrix.md](19-requirements-to-contract-traceability-matrix.md)             |
| 20  | Integration risk register                          | [20-integration-risk-register.md](20-integration-risk-register.md)                                                   |

## At a glance

- Data contracts: 14. API contracts: 29 (15 verified, 12 proposed, 2 gap). Business integration areas: 13. Business event mappings: 9; assistant events: 9. Asynchronous workflows: 7. Failure scenarios: 14.
- Repository facts: 1466 decorated routes, 779 state-changing, in 43 controllers; 16 modules, 32 DAG edges, no cycle; 15 event-producing modules, 1 consumer.
- Unresolved contract issues: 15 (KC-01 to KC-15), consolidated in `20`.

## Status

Proposed; not yet approved. Next phase (PROMPT 06) starts only on explicit approval.
