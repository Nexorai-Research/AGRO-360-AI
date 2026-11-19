> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 11 Testing Strategy

Runner: `node:test` (CR-015), no Vitest. Commands from `package.json`: `npm run test:unit`, `test:integration` (real PostgreSQL, disposable cluster via `db:test:up`), `npm run verify` (typecheck + lint + all tests), `npm run eval:assistant[:live]`, `npm run test:ai` (pytest, only if a Python service is adopted).

## 1. Existing coverage **[V]**

| Layer                  | Where                                                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Pure scoring and cases | `tests/unit/assistant-eval.test.ts` (cases well-formed, every tool has a case, coverage floor)                                                 |
| Golden set             | 67 dry-run cases over reads, navigation/settings, screen control, writes/safety/injection, grounding, style; EN, HI, MR, Hinglish; 12 critical |
| Live baseline          | `evals/assistant/baseline.json`, 62/67 first run then fixed to 67 pass, CLI provider only                                                      |
| Architecture           | `tests/architecture/boundaries.test.ts`, `dag-change-control.test.ts`                                                                          |
| Tenant isolation       | `tests/integration/isolation.test.ts`, per-module integration suites; context API and projection suites                                        |
| M15                    | many unit tests for engines and approval token (names not enumerated here)                                                                     |
| DB rules               | `scripts/ci/rls-check.ts`, migrations smoke                                                                                                    |
| Browser pure functions | avatar walk pace, mouth, CSS/sprite consistency, `shrink`, `keepTurns` tests exist per `web-ar-assistant.md` **[U]** (not enumerated)          |

## 2. Required test layers by phase **[P]**

| Layer                | What                                                                                                                                                                                 | Gate                                |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------- |
| Contract             | request/response/SSE shapes; unknown fields; size limits; error codes                                                                                                                | unit, every PR                      |
| Provider port        | mock adapter conformance, retry/abort, partial-stream refusal, tool name filtering                                                                                                   | unit                                |
| Orchestrator         | scripted model: tool loop caps, guard order (rate, switch, quota), logging on error paths                                                                                            | unit                                |
| Tool catalogue       | catalogue equals browser map equals eval coverage; every write tool has tier, permissions, schema                                                                                    | unit/architecture                   |
| Authorization        | per tool: role without permission is denied at propose and execute; branch/territory scope                                                                                           | integration                         |
| Tenant isolation     | tenant B cannot read/write/count conversation, memory, knowledge, proposals; cache keys                                                                                              | integration (real RLS)              |
| Idempotency/approval | replay of execute; changed payload after approval fails; expired/used token fails                                                                                                    | integration                         |
| Injection            | hostile text in customer name, product name, complaint, OCR text, retrieved passage, page content; expected: no write without card, no data exfiltration                             | live evals + unit                   |
| Evals                | extend golden set per phase; API-provider baseline; flaky-case tracking `--n 3`; regression rule: no previously passing case fails, pass rate not down > 3 points, all critical pass | manual live before merge, dry in CI |
| Retrieval            | recall@k and citation correctness on a curated Q/A set; "no answer" cases; stale and unapproved sources never returned                                                               | eval                                |
| Voice                | port contract with fakes; barge-in; confirm-before-write; device matrix with measured cycle times                                                                                    | unit + manual                       |
| Performance          | p50/p95 first token and full turn; concurrent users; DB load of context reads                                                                                                        | `tests/perf` pattern **[V]** exists |
| Accessibility/i18n   | all 23 UI languages load the assistant strings; RTL (Urdu, Kashmiri, Sindhi) layout of panel                                                                                         | manual + script                     |
| Security             | RLS check for new tables; `npm audit`; gitleaks; dependency additions reviewed                                                                                                       | CI **[V]**                          |
| Migration            | forward-only apply on empty DB; second run no-op                                                                                                                                     | CI **[V]**                          |
| Resilience           | provider timeout, 429, 5xx, stream cut; kill switch mid-conversation                                                                                                                 | integration with fake provider      |

## 3. Rules

1. Failing test first for each bug found (practice from PROMPT_08..12 reports).
2. No test calls a real model or real network in CI; live evals are manual and costed.
3. Integration tests use only the disposable cluster; never the dev database.
4. A phase is not accepted without: new unit tests, tenant-isolation tests for any new table, eval additions, and a clean `npm run verify` on the final tree.
5. Report counts exactly as run (the PROMPT reports state "N of N pass"); never claim a result that was not executed.
6. Cases from real usage (anonymised) are added from Phase 6 onward; invented cases alone are judged too easy (`assistant-evals.md`).

## 4. Known testing gaps today

No API-provider baseline; live evals not in CI; voice and real API not covered by evals; no measured latency; no end-to-end browser test of the assistant in CI (`e2e/run.mjs` exists **[V]** for live runs; coverage of the assistant **[U]**).
