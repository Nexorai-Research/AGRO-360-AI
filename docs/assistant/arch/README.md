# Intelligent Assistant - System Architecture (Prompt 02)

Status: **APPROVED architecture (owner, 2026-11-18; see `../decisions/README.md`), Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

Central architecture index. Extends, does not duplicate, `docs/assistant/baseline/` and `docs/assistant/prs/`. Existing approved architecture documents it builds on: `docs/adr/0016`, `0017`, `0018`, `0019` to `0021`, `docs/architecture/module-dag.json`, `docs/architecture/context-ownership.md`, `docs/architecture/conformance-register.md`.

| #   | Document                                      | File                                                                                                       |
| --- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| 01  | Intelligent Assistant System Architecture     | [01-intelligent-assistant-system-architecture.md](01-intelligent-assistant-system-architecture.md)         |
| 02  | Logical Architecture                          | [02-logical-architecture.md](02-logical-architecture.md)                                                   |
| 03  | Component Architecture                        | [03-component-architecture.md](03-component-architecture.md)                                               |
| 04  | Component Responsibility Matrix               | [04-component-responsibility-matrix.md](04-component-responsibility-matrix.md)                             |
| 05  | Assistant Orchestration Architecture          | [05-assistant-orchestration-architecture.md](05-assistant-orchestration-architecture.md)                   |
| 06  | Business Tool Execution Architecture          | [06-business-tool-execution-architecture.md](06-business-tool-execution-architecture.md)                   |
| 07  | Business Integration Architecture             | [07-business-integration-architecture.md](07-business-integration-architecture.md)                         |
| 08  | Security and Trust Boundary Architecture      | [08-security-and-trust-boundary-architecture.md](08-security-and-trust-boundary-architecture.md)           |
| 09  | Data Ownership and State Architecture         | [09-data-ownership-and-state-architecture.md](09-data-ownership-and-state-architecture.md)                 |
| 10  | Voice and Multimodal Architecture             | [10-voice-and-multimodal-architecture.md](10-voice-and-multimodal-architecture.md)                         |
| 11  | Knowledge and Memory Architecture             | [11-knowledge-and-memory-architecture.md](11-knowledge-and-memory-architecture.md)                         |
| 12  | Event and Proactive Intelligence Architecture | [12-event-and-proactive-intelligence-architecture.md](12-event-and-proactive-intelligence-architecture.md) |
| 13  | Reliability and Failure Architecture          | [13-reliability-and-failure-architecture.md](13-reliability-and-failure-architecture.md)                   |
| 14  | Architecture Decision Records                 | [14-architecture-decision-records.md](14-architecture-decision-records.md)                                 |
| 15  | Architecture Risk Register                    | [15-architecture-risk-register.md](15-architecture-risk-register.md)                                       |
| 16  | Architectural Traceability Matrix             | [16-architectural-traceability-matrix.md](16-architectural-traceability-matrix.md)                         |
| 17  | Architecture Verification Plan                | [17-architecture-verification-plan.md](17-architecture-verification-plan.md)                               |

## At a glance

- 34 components in 7 layers: 8 reused, 17 extended, 6 new logical, 1 external boundary, 2 under investigation.
- 15 architecture decision records: 2 decided by the owner (ADR-AR-07 option A, ADR-AR-15 scope), 8 approved, 5 approved in boundary with an unresolved mechanism or provider. Owner decisions: [`../decisions/README.md`](../decisions/README.md).
- 20 architecture risks.
- 141 functional requirements mapped; verification gate in `17`.

## Status

Approved by the owner on 2026-11-18 (see `../decisions/README.md`); unresolved items stay open. No technology is selected. Next phase (PROMPT 03) starts only on explicit approval.
