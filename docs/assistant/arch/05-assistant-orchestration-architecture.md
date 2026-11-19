# 05 Assistant Orchestration Architecture

Status: **PROPOSED architecture, Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

## 1. Request lifecycle

| #   | Step                            | Components             | Mode                                                                               | Failure handling                                                                         |
| --- | ------------------------------- | ---------------------- | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| 1   | User input                      | CMP-01, CMP-02         | Sync                                                                               | Empty or oversized input rejected                                                        |
| 2   | Input processing                | CMP-08                 | Sync                                                                               | Language, dates, hints normalised; hints marked untrusted                                |
| 3   | Identity and permission context | CMP-29, CMP-10         | Sync                                                                               | No valid session: refuse; franchise not active: refuse                                   |
| 4   | Guards                          | CMP-30                 | Sync                                                                               | Switch off, quota reached, rate limited: specific message; guard store down: fail closed |
| 5   | Business context resolution     | CMP-14, CMP-17, CMP-16 | Sync, bounded                                                                      | Missing or denied element: carry as missing or denied; never fill with guesses           |
| 6   | Intent understanding            | CMP-13 via CMP-12      | Sync, streamed                                                                     | Reasoning unavailable: offline rules and message                                         |
| 7   | Task planning                   | CMP-11                 | Sync                                                                               | Plan limited by tool-call cap per turn and per conversation                              |
| 8   | Capability routing              | CMP-11                 | Sync                                                                               | Unsupported capability: say so and offer an alternative                                  |
| 9   | Tool authorization              | CMP-21, CMP-22         | Sync                                                                               | Permission, scope, tier decision; refuse prohibited                                      |
| 10  | Approval where required         | CMP-05, CMP-23         | Sync wait on the person                                                            | Proposal expires; altered payload fails; cancel leaves no effect                         |
| 11  | Execution                       | CMP-24, CMP-26         | Sync for short operations; long operations are reported as started and followed up | Timeout: state unknown outcome and re-read; never blind retry                            |
| 12  | Outcome verification            | CMP-24                 | Sync                                                                               | Re-read the record; report what changed, or no change, or partial                        |
| 13  | Response generation             | CMP-13, CMP-09         | Streamed                                                                           | Cut stream: answer refused, not shown as complete                                        |
| 14  | Audit recording                 | CMP-25                 | Sync, same turn                                                                    | Log failure: writes blocked, reads reported                                              |

## 2. Workflow modes

**Synchronous:** reads, explanations, navigation, drafts, short executions. **Asynchronous [P]:** only where the owning workflow is already asynchronous (for example scheduled passes, document extraction); the assistant reports started and reads the status later; it does not invent a new queue (`ADR-AR-11`). **Multi-step requests:** the orchestrator plans at most the allowed number of tool calls; every write step needs its own confirmation; a plan never chains a write after reading untrusted text without showing the person the exact arguments and where each came from.

## 3. Failure, cancellation, timeout, retry, duplicates, partial, recovery

| Topic                  | Rule                                                                                                                                                                                                             |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cancellation           | Person can cancel until execution starts; stop control aborts the pending request; a cancelled proposal cannot be executed                                                                                       |
| Timeout                | Every external call has a timeout; a read timing out is retried at most once if idempotent; an execution timing out is never retried automatically: the outcome is read back and reported                        |
| Retry                  | Only idempotent reads; never a write; backoff limits set per tool contract                                                                                                                                       |
| Duplicate prevention   | Each confirmation carries one idempotency key; existing endpoint idempotency applies [V `apps/api/src/idempotency.ts`: every state-changing endpoint must call it]; repeat confirmations return the first result |
| Partial completion     | Report exactly what was done and not done; provide the existing reversal path; no automatic compensation by the assistant                                                                                        |
| Interrupted session    | Pending proposals expire with the session; on return the assistant lists unfinished drafts (drafts live in the owning module) and asks again                                                                     |
| Loop and storm control | Per-turn and per-conversation tool-call caps; repeated identical failing calls stop the plan                                                                                                                     |
| Unsupported requests   | Say it is not supported, say why in plain words, offer the nearest supported capability                                                                                                                          |
| Ambiguous requests     | One clarifying question with candidates; no tool call until resolved; after two failed clarifications offer to open the relevant screen                                                                          |
