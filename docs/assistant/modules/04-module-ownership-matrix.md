# 04 Module Ownership Matrix

Status: **PROPOSED module contracts, Prompt 03. Documentation only; no code, schema, API or configuration changed.** Scope is AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No programming technology, framework, model, provider or service is selected. Legend: **[V]** verified in the repository, **[P]** proposed, **[U]** unknown. Approved inputs used (not regenerated): `baseline/`, `prs/`, `arch/`, `decisions/`. Index: [README.md](README.md).

Owners are **roles**; people are unnamed in the repository [U] (decision MD-01). Existing business modules keep their owners; the assistant never changes their rules.

| Module                                           | Module owner (role)                                    | Internal interface owner | External contract owner            | Change approval                                                                                             |
| ------------------------------------------------ | ------------------------------------------------------ | ------------------------ | ---------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| MOD-001 Assistant Interaction Management         | Assistant Experience Lead                              | Module owner             | Module owner                       | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-002 Conversational Intelligence              | Assistant Intelligence Lead                            | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-003 Voice Intelligence                       | Assistant Experience Lead                              | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-004 Business Context Intelligence            | M13 Reporting module owner (existing)                  | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-005 Application Awareness                    | Assistant Experience Lead                              | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-006 Assistant Orchestration                  | Assistant Platform Lead                                | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-007 AI Gateway and Provider Abstraction      | Assistant Platform Lead                                | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-008 Business Tool Registry                   | M15 module owner (existing)                            | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-009 Business Action Execution                | Assistant Platform Lead                                | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-010 Permission and Approval Management       | M15 module owner (existing) with Security Lead review  | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-011 Knowledge Intelligence                   | Knowledge Owner (to be named, PD-14)                   | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-012 Conversation and Memory Management       | Assistant Platform Lead with Data Protection Owner     | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-013 Multimodal Intelligence                  | M15 module owner (existing)                            | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-014 Proactive Business Intelligence          | M15 module owner (existing)                            | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-015 Outcome Intelligence                     | Quality Lead                                           | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-016 Audit and Governance                     | M15 module owner (existing) with Data Protection Owner | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-017 Assistant Observability                  | Platform Operations Owner                              | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |
| MOD-018 Assistant Experience and Personalization | Assistant Experience Lead                              | Module owner             | Module owner; consumers must agree | Module owner for internal; module owner plus every consumer owner for external; Security Lead if SR changes |

## Existing modules consumed (ownership preserved)

| Business area                                                | Owner                            | Rule                                                                                    |
| ------------------------------------------------------------ | -------------------------------- | --------------------------------------------------------------------------------------- |
| M01 to M13, M14, M16 business modules and their public ports | Existing module owners [U names] | Assistant requests interface changes through the owner; never edits their code or rules |
| M13 context service                                          | M13 owner                        | MOD-004 reuses; changes via M13 owner                                                   |
| M15 governance, approval, tiers                              | M15 owner                        | MOD-008, MOD-010, MOD-015, MOD-016 live here                                            |
| Identity, tenant, permissions                                | M01, M02 owners                  | Unchanged                                                                               |
| Module DAG                                                   | Architecture owner               | Any edge change needs the existing DAG change process                                   |

## Rules

1. One owner per module and per contract; a contract with several consumers needs every consumer owner's agreement to change.
2. Cross-module change requests are written against the contract (`06`), not against the other module's internals.
3. A module may not silently change another module's business rules or implementation (`15`).
