# Foundation Implementation Report (Prompt 09)

Scope: AGRO 360 AI only. School, Pharma Store and Hotel Management were not touched. No technology, provider, dependency, schema, migration, configuration or CI change was made.

## Work packages

| WP                       | Status                 | What was done                                                                                                                                                                                                                                     |
| ------------------------ | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WP-F0                    | Implemented            | Test harness: real app, real database, fake reasoning provider on loopback (`apps/api/test/assistant-harness.ts`), scripted stand-in (`tests/helpers/reasoning-standin.ts`), architecture fitness tests (`tests/unit/assistant-fitness.test.ts`). |
| WP-T1a                   | Implemented            | Whole-answer route, per-person limit, refusals and codes, kill switch and quota, not-configured, tenant isolation, audit completeness pinned in `assistant-foundation-api.test.ts` (11 tests).                                                    |
| WP-T1b                   | Implemented            | Fitness: server tools equal browser executors; no SQL or business imports in assistant files; reasoning call only in the adapter; thin controller; no unsafe DOM APIs in browser files. Mutation-checked.                                         |
| WP-F1                    | Implemented            | `assistant-contract.ts`: shared types and limits, behaviour unchanged. No `contractVersion` (VF-06 open).                                                                                                                                         |
| WP-F2                    | Implemented            | Tests: tenant and user only from the verified token; body or header tenant ignored; RLS view of the decision log.                                                                                                                                 |
| WP-F3                    | Implemented            | Role matrix over all 9 system roles for the calls the tools make (403 exactly when the permission is missing).                                                                                                                                    |
| WP-F4                    | Implemented, not wired | Pure browser session model `apps/web/src/assistant-session.js` with 5 tests. Not wired: closing the panel would then drop the conversation, a visible change needing an owner decision.                                                           |
| WP-F5                    | Implemented            | Fixed-sentence failures tested: 502, 503 (not configured, kill switch), 429 (quota, rate), 400, 401; provider text and key never leave the adapter.                                                                                               |
| WP-T2a                   | Implemented            | Port in `modules/ai/src/domain/reasoning.ts`, exported through `#ai`; one conformance suite (11 tests) runs on the stand-in and the real adapter.                                                                                                 |
| WP-T2b                   | Implemented            | `assistant-orchestrator.ts` is the single turn; `assistant-reasoning.ts` is the only caller of the external capability; controller reduced to a thin edge.                                                                                        |
| WP-T3a                   | Implemented            | `assistant-catalogue.ts`: class and tier per tool; every offered tool catalogued (test).                                                                                                                                                          |
| WP-T3d                   | Implemented            | Server-side review of model tool requests (unknown, malformed, role-denied are removed and replaced by a fixed sentence); wired into both routes.                                                                                                 |
| WP-T10a                  | Implemented            | One decision row per turn, no text, append-only proven.                                                                                                                                                                                           |
| WP-T10b                  | Implemented            | Spans `assistant.guard/reasoning/record`; counters for turns, tool requests, refusals; no content in metrics (tested).                                                                                                                            |
| WP-T1c                   | Not done               | Not in the Prompt 09 authorisation.                                                                                                                                                                                                               |
| WP-T3b, T4, T5 and later | Blocked or not started | Depend on open decisions VF-01, VF-02, VF-04 or on later phases.                                                                                                                                                                                  |

## Behaviour changes disclosed

- Tool requests the platform review rejects no longer reach the browser (a new protective layer, WP-T3d).
- A failure of the local Claude Code program on the stream route is now recorded as an ERROR row, like the other providers (the old code did not).
- The 30 per minute per-person limit and all response shapes are unchanged.

## Modified existing files

`apps/api/src/assistant-core.ts` (types moved, `TOOL_NAMES` exported), `apps/api/src/assistant.controller.ts` (rewritten thin), `modules/ai/src/public/index.ts` (one export line).
