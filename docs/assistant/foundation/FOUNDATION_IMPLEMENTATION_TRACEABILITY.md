# Foundation Implementation Traceability

| Foundation area                   | WP                 | Code                                                              | Tests                                                                                         |
| --------------------------------- | ------------------ | ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Application boundary              | T1a, T2b           | `assistant-orchestrator.ts`, `assistant.controller.ts`            | `assistant-foundation-api.test.ts`, `assistant-stream-api.test.ts`, fitness (thin controller) |
| Contracts                         | F1                 | `assistant-contract.ts`                                           | whole-answer shape test                                                                       |
| Identity and tenant               | F2                 | existing auth; orchestrator reads only `req.subject`              | tenant isolation test, 401 test                                                               |
| Authorization                     | F3, T3d            | `assistant-catalogue.ts`, existing `RequirePermission`            | role matrix (9 roles x 5 calls), T3d test, `assistant-catalogue.test.ts`                      |
| Conversation lifecycle            | F4                 | `apps/web/src/assistant-session.js` (not wired)                   | `assistant-session.test.ts` (5)                                                               |
| Orchestration and tool boundaries | T2a, T2b, T3a, T3d | `reasoning.ts`, `assistant-reasoning.ts`, orchestrator, catalogue | `assistant-reasoning-port.test.ts` (11), fitness (9), catalogue (6)                           |
| Audit and observability           | T10a, T10b         | `record`, `withSpan`, counters                                    | audit completeness, append-only, metrics tests                                                |
| Error handling                    | F5                 | existing error mapping                                            | 502, 503, 429, 400, 401 tests                                                                 |
| Test infrastructure               | F0, T1b            | harness, stand-in                                                 | mutation check on fitness tests                                                               |

Deferred with reason: T3b (class C server approval: VF-01, VF-02, VF-04), T4 persistence (no schema change allowed), T1c, T9 (VF-06).
