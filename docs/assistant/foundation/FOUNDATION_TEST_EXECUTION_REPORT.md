# Foundation Test Execution Report

Date 2026-11-19. Integration tests ran only against the disposable cluster `agro360-pgtest` (port 55433), never the development database.

| Command                                                              | Result                                                    |
| -------------------------------------------------------------------- | --------------------------------------------------------- |
| `npm run typecheck`                                                  | 0 errors (root and `apps/api`)                            |
| `npm run lint`                                                       | 0 problems, `--max-warnings 0`                            |
| `npm run format:check`                                               | all files formatted                                       |
| `npm run test:unit`                                                  | 604 tests, 604 passed, 0 failed, 0 skipped                |
| `npm test` (full, incl. integration and architecture, disposable DB) | 1559 tests, 1559 passed, 0 failed, 0 cancelled, 0 skipped |

Baseline before Prompt 09: 573 unit tests passing. New unit tests: 31 (reasoning port 11, fitness 9, session 5, catalogue 6). New integration tests: 11 (`assistant-foundation-api.test.ts`). No existing test was changed, skipped or deleted.

Mutation check: injecting a `fetch`, a `.query(` and an `innerHTML` into assistant files made 3 fitness tests fail; the injections were reverted and all passed again.

An earlier full run, before the last 7 tests were added, passed 1552 of 1552.

Not tested: a real provider, the real browser UI, CI workflow runs (not executed locally).
