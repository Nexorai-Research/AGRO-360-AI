# Intelligent Assistant - Module Decomposition and Integration Contracts (Prompt 03)

Status: **APPROVED module contracts (owner, 2026-11-18), Prompt 03. Documentation only; no code, schema, API or configuration changed.** Scope is AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No programming technology, framework, model, provider or service is selected. Legend: **[V]** verified in the repository, **[P]** proposed, **[U]** unknown. Approved inputs used (not regenerated): `baseline/`, `prs/`, `arch/`, `decisions/`. Index: [README.md](README.md).

Central module index. Builds on, and does not regenerate, `docs/assistant/baseline/`, `prs/`, `arch/` and `decisions/`.

| #   | Document                                   | File                                                                                                 |
| --- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| 01  | Module decomposition specification         | [01-module-decomposition-specification.md](01-module-decomposition-specification.md)                 |
| 02  | Module catalogue                           | [02-module-catalogue.md](02-module-catalogue.md)                                                     |
| 03  | Module responsibility matrix               | [03-module-responsibility-matrix.md](03-module-responsibility-matrix.md)                             |
| 04  | Module ownership matrix                    | [04-module-ownership-matrix.md](04-module-ownership-matrix.md)                                       |
| 05  | Module interface contracts                 | [05-module-interface-contracts.md](05-module-interface-contracts.md)                                 |
| 06  | Module to module integration matrix        | [06-module-to-module-integration-matrix.md](06-module-to-module-integration-matrix.md)               |
| 07  | Business module integration matrix         | [07-business-module-integration-matrix.md](07-business-module-integration-matrix.md)                 |
| 08  | Dependency graph                           | [08-dependency-graph.md](08-dependency-graph.md)                                                     |
| 09  | Circular dependency analysis               | [09-circular-dependency-analysis.md](09-circular-dependency-analysis.md)                             |
| 10  | Module level security requirements         | [10-module-level-security-requirements.md](10-module-level-security-requirements.md)                 |
| 11  | Module data ownership matrix               | [11-module-data-ownership-matrix.md](11-module-data-ownership-matrix.md)                             |
| 12  | Independent testing strategy               | [12-independent-testing-strategy.md](12-independent-testing-strategy.md)                             |
| 13  | Integration testing strategy               | [13-integration-testing-strategy.md](13-integration-testing-strategy.md)                             |
| 14  | Module acceptance criteria                 | [14-module-acceptance-criteria.md](14-module-acceptance-criteria.md)                                 |
| 15  | Module change control specification        | [15-module-change-control-specification.md](15-module-change-control-specification.md)               |
| 16  | Module implementation sequence             | [16-module-implementation-sequence.md](16-module-implementation-sequence.md)                         |
| 17  | Module risk register                       | [17-module-risk-register.md](17-module-risk-register.md)                                             |
| 18  | Requirements to module traceability matrix | [18-requirements-to-module-traceability-matrix.md](18-requirements-to-module-traceability-matrix.md) |

## Module index

| Module  | Name                                     | Classification                                | Owner role                                             | Priority | Level |
| ------- | ---------------------------------------- | --------------------------------------------- | ------------------------------------------------------ | -------- | ----- |
| MOD-001 | Assistant Interaction Management         | Extend existing                               | Assistant Experience Lead                              | P1       | 5     |
| MOD-002 | Conversational Intelligence              | Extend existing                               | Assistant Intelligence Lead                            | P1       | 2     |
| MOD-003 | Voice Intelligence                       | Extend existing                               | Assistant Experience Lead                              | P1       | 1     |
| MOD-004 | Business Context Intelligence            | Reuse existing (thin policy adapter new)      | M13 Reporting module owner (existing)                  | P1       | 0     |
| MOD-005 | Application Awareness                    | Reuse existing                                | Assistant Experience Lead                              | P1       | 0     |
| MOD-006 | Assistant Orchestration                  | Extend existing + new part                    | Assistant Platform Lead                                | P1       | 4     |
| MOD-007 | AI Gateway and Provider Abstraction      | New port over existing configuration (extend) | Assistant Platform Lead                                | P3       | 1     |
| MOD-008 | Business Tool Registry                   | Extend existing                               | M15 module owner (existing)                            | P1       | 0     |
| MOD-009 | Business Action Execution                | Extend existing + new part                    | Assistant Platform Lead                                | P1       | 2     |
| MOD-010 | Permission and Approval Management       | Extend existing                               | M15 module owner (existing) with Security Lead review  | P1       | 1     |
| MOD-011 | Knowledge Intelligence                   | Requires investigation                        | Knowledge Owner (to be named, PD-14)                   | P2       | 0     |
| MOD-012 | Conversation and Memory Management       | New logical                                   | Assistant Platform Lead with Data Protection Owner     | P2       | 1     |
| MOD-013 | Multimodal Intelligence                  | Extend existing                               | M15 module owner (existing)                            | P2       | 3     |
| MOD-014 | Proactive Business Intelligence          | Extend existing                               | M15 module owner (existing)                            | P2       | 2     |
| MOD-015 | Outcome Intelligence                     | Extend existing                               | Quality Lead                                           | P1       | 1     |
| MOD-016 | Audit and Governance                     | Extend existing + new part                    | M15 module owner (existing) with Data Protection Owner | P1       | 0     |
| MOD-017 | Assistant Observability                  | Extend existing                               | Platform Operations Owner                              | P2       | 0     |
| MOD-018 | Assistant Experience and Personalization | Reuse existing + optional new visuals         | Assistant Experience Lead                              | P1       | 0     |

## At a glance

18 logical modules, 30 integration contracts, 30 dependency edges, cycles: 0, 17 business capabilities mapped, 15 module risks, 8 new unresolved decisions.

## Status

Approved by the owner on 2026-11-18 (see `../decisions/README.md`); decisions MD-01 to MD-08 stay open. Next phase (PROMPT 04) starts only on explicit approval.
