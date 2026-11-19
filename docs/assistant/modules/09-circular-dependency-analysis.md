# 09 Circular Dependency Analysis

Status: **PROPOSED module contracts, Prompt 03. Documentation only; no code, schema, API or configuration changed.** Scope is AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No programming technology, framework, model, provider or service is selected. Legend: **[V]** verified in the repository, **[P]** proposed, **[U]** unknown. Approved inputs used (not regenerated): `baseline/`, `prs/`, `arch/`, `decisions/`. Index: [README.md](README.md).

Method: the 30 contracts of `06` form a directed graph (source depends on destination); depth-first search with colouring was run when this document was generated. **Cycles found in the final graph: 0.**

## Candidate cycles found during design and how they were eliminated

| #   | Candidate cycle     | Cause                                                               | Resolution                                                                                                     |
| --- | ------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| 1   | MOD-001 and MOD-003 | Voice both feeds the interaction and is driven by it                | MOD-001 calls MOD-003; transcript is its return value (DD-10)                                                  |
| 2   | MOD-001 and MOD-006 | Orchestrator pushing answers to the interface                       | Answer stream is the return path of INT-01, not a dependency                                                   |
| 3   | MOD-001 and MOD-014 | Proactive module pushing notices into the interface                 | Interface pulls notices (INT-05)                                                                               |
| 4   | MOD-009 and MOD-010 | Approval then execution then approval check                         | Orchestrator sequences; MOD-009 depends on MOD-010 for verification only (INT-21); MOD-010 never calls MOD-009 |
| 5   | MOD-010 and MOD-008 | Policy needs tool risk, registry needs policy                       | MOD-010 reads MOD-008 metadata (INT-24); MOD-008 is a leaf                                                     |
| 6   | MOD-012 and MOD-016 | Retention policy pushed to memory while memory audits to governance | MOD-012 reads policy and emits events (INT-26); MOD-016 depends on nobody                                      |
| 7   | MOD-014 and MOD-015 | Outcomes tune proactive items; proactive items create outcomes      | MOD-014 reads outcomes (INT-28); MOD-015 never calls MOD-014                                                   |
| 8   | MOD-006 and MOD-002 | Prompt needs tool results, tool plan needs understanding            | Orchestrator calls MOD-002 each step; MOD-002 never calls MOD-006                                              |

## Result

Final graph: 18 modules, 30 edges (8 optional), maximum level 5, cycles: 0. Leaf modules (no assistant dependencies): MOD-004, MOD-005, MOD-008, MOD-011, MOD-016, MOD-017, MOD-018.

## Rules that keep the graph acyclic

1. Dependencies point toward policy, data and capability modules; sinks (MOD-016, MOD-017, MOD-008, MOD-015, MOD-018) depend on nothing assistant-internal.
2. Callbacks, streams and events are return paths of an existing contract, never new edges.
3. A new edge requires a cycle check in the review of the contract change (`15`); the check is automated by the dependency test proposed in `13`.
4. Business modules never depend on the assistant (M15 and M13 are consumers; core never calls them [V `module-dag.json` `consumersNeverCalledByCore`]).

## Correction (ACR-004, VF-05)

Applied 2026-11-19 on the owner's approval ("all recommended approved hai, apply karo"). Additive: no earlier row is changed; where this section differs from an earlier row, this section governs. Baseline AST-BL-001 version 1.1.0. Request: `closure/WP_T9_CHANGE_REQUEST_PACK.md`.

Event subscriptions are not dependency edges. The rule "sink modules depend on nothing" is read as applying to call dependencies. With this reading the nine producer-consumer pairs of the assistant events create no edge and no cycle. See `contracts/08`, section "Corrections".
