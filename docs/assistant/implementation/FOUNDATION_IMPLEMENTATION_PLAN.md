# Foundation Implementation Plan

Status: **PLANNING DOCUMENT, Prompt 08. Documentation only: no application source, schema, migration, dependency, CI workflow, configuration or existing document was changed by this phase.** Scope: AGRO 360 AI Intelligent Business Assistant only; the three products excluded by Prompt 03 section 2 are outside every work package. No technology, provider or model is selected; unresolved items are recorded as decision dependencies. Baseline: AST-BL-001 v1.0.0 (`governance/`). Index: [IMPLEMENTATION_MASTER_PLAN.md](IMPLEMENTATION_MASTER_PLAN.md).

Only foundation items supported by the approved baseline are planned. Each item states the work packages that deliver it, its prerequisites and the evidence that completes it. Nothing is implemented by this document.

| Foundation item                         | Delivered by                                                  | Content                                                                                            | Completion evidence                                          |
| --------------------------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Assistant application boundary          | WP-T1a (pin), WP-T2b (single orchestrator behind the gateway) | Existing gateway behaviour pinned; one place calls the reasoning port                              | WP-T1a suite green; fitness test of single call site         |
| Request and response contracts          | WP-T1a, WP-F1, WP-T9                                          | Typed and validated shapes of the existing chat contract; corrections only through approved change | Byte-identical outputs for pinned cases; contract tests      |
| Identity and tenant context propagation | WP-F2                                                         | Tenant, user and scope only from the verified token                                                | ST-01, ST-07, ST-09 pass                                     |
| Authorization enforcement               | WP-F3, WP-T3d, WP-T3c                                         | Role by tool matrix; server-side validation; chat permission after seed grant                      | Matrix passes for 9 roles; ST-03, ST-14, ST-22               |
| Conversation lifecycle                  | WP-F4 (browser session), WP-T4 (persistence, blocked)         | Session start, expiry, close; hints expire on navigation; no persistence yet                       | Transition tests; memory tests unchanged                     |
| Orchestration boundary                  | WP-T2b                                                        | Lifecycle steps, caps, cancellation in one unit                                                    | Integration IT-01, IT-02, IT-07                              |
| Governed tool invocation boundary       | WP-T3a, WP-T3d, then WP-T3b (blocked)                         | Catalogue with class and tier; server-side validation; class C only after decision                 | Parity test; ST-14; approval negative suite (when unblocked) |
| Audit and observability foundations     | WP-T10a, WP-T10b                                              | One audit row per turn and tool outcome; step spans and counters; no content                       | ST-21; telemetry content test                                |
| Error handling and recovery contracts   | WP-F5, WP-T9 (matrix adoption)                                | Fixed messages and tested recovery for implemented failures                                        | Failure tests per class; list of classes awaiting approval   |
| Test infrastructure and quality gates   | WP-F0, WP-T11a                                                | Helpers, dependency test, parity hook, idempotency coverage test, evaluation growth                | Seeded-defect tests detect; eval rule holds                  |

## Prerequisites and order

1. **WP-F0** and **WP-T1a** first (no prerequisites): they create the safety net.
2. **WP-T2a** (stand-in) after WP-F0; **WP-F1**, **WP-F4** after WP-T1a; **WP-F2**, **WP-F3** after WP-F0.
3. **WP-T2b** after WP-T1a, WP-T2a, WP-F0.
4. Then **WP-T10a**, **WP-T10b**, **WP-T1c** (all after WP-T2b).
5. **WP-F5** after WP-T1a and WP-T2a.

## Foundation exit condition

WP-F0, WP-T1a, WP-T1b, WP-F1 to WP-F5, WP-T2a, WP-T2b, WP-T10a and WP-T10b accepted by the owner, existing assistant suites unchanged, no change to existing business modules.

## What is not foundation

Provider adapter, persistence, knowledge, multimodal, proactive notices and class C execution are not foundation; they depend on decisions (see blocked list).
