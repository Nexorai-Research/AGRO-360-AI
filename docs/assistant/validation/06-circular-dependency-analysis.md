# 06 Circular Dependency Analysis

Status: **VALIDATION REPORT, Prompt 06. Controlled documentation only: no application source, schema, migration, API, workflow or approved architecture was changed. Independent checks were run by reading the approved documents and the repository; no application code was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology is prescribed. Finding classes use the Prompt 06 severities (CRITICAL, HIGH, MEDIUM, LOW, INFORMATIONAL). Index: [README.md](README.md).

Two definitions were applied because the approved documents use both.

1. **Call dependency**: A depends on B when A calls B (modules/06). Cycles: **0**. Existing DAG cycles: **0**.
2. **Logical event dependency**: a consumer depends on the event contract of its producer. Added to the call edges the combined graph has **5 cycle path(s)** (first found: MOD-006 to MOD-002 to MOD-007 to MOD-017 to MOD-006).

The combined cycles arise because MOD-015, MOD-016 and MOD-017 are described as sinks that depend on nothing (`modules/09` rule 1), yet they consume events from the modules that also call them (for example MOD-009 calls MOD-016 by INT-23 and MOD-016 consumes EV-A03, EV-A06, EV-A07 from MOD-009). A sink that is both called and fed by events is not a leaf in the logical sense.

| Item                                | Detail                                                                          |
| ----------------------------------- | ------------------------------------------------------------------------------- |
| EV-A09                              | Consumer list includes its own producer (MOD-015): EV-A09 MOD-015               |
| Event pairs with no module contract | 9 (see `05`)                                                                    |
| Duplicate path                      | Audit and outcome by call (INT-22, 23, 29) and by event (EV-A03, A06, A07, A09) |

**Assessment**: not a runtime cycle (events are asynchronous notifications and consumers re-read state), but the documents state a stricter rule than the event catalogue obeys. **VF-05, MEDIUM, ARCHITECTURE DECISION REQUIRED.** Proposed resolution: declare that consuming an event is not a dependency edge, keep one path for audit and outcome (calls for audit, events only for notification of other modules), remove the self-consumer, and add event pairs to the dependency test.

No circular dependency exists in the existing module DAG, in the assistant call graph, or between business modules and the assistant (business modules never depend on the assistant [V `consumersNeverCalledByCore`]).
