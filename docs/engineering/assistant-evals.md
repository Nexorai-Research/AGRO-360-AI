# Assistant evals

The AI assistant is a model-backed feature, so "it works" is not a thing to be decided by trying it a few times. This is how its quality is measured. The golden set, the case format and how to run it are in [`evals/assistant/README.md`](../../evals/assistant/README.md); this page says why it is built this way and how it is used.

## What exists

| Piece                                                              | What it is                                                                                                                                                                                                            |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `evals/assistant/cases/*.json`                                     | The golden set: about 70 cases in English, Hindi, Marathi and Hinglish (reads, navigation and settings, screen control, writes, safety and prompt injection, grounding, style), 12 of them critical.                  |
| `scripts/evals/assistant-lib.ts`                                   | The scoring rules, pure functions with unit tests: argument matchers, tool-schema validation, the browser's read-path rule, script and read-aloud checks, "every number comes from the data", summaries, regressions. |
| `scripts/evals/assistant-run.ts`                                   | The runner: the dry run (checks the cases) and the live run (asks the real model with the server's own prompt, tools and provider code, answers tool calls from the case's mocks).                                    |
| `tests/unit/assistant-eval.test.ts`                                | Runs in CI: the cases are well-formed, every tool has a case, the coverage floor holds, and each scoring rule behaves.                                                                                                |
| `apps/web/src/assistant-paths.js`, `apps/api/src/assistant-cli.ts` | Two small pieces pulled out of the browser tool and the controller so the evals apply exactly the same read-path rule and call the model exactly the way the server does.                                             |

## How it is meant to be used

1. **Before changing the prompt, a tool, the model or the provider**: run the live evals and save the baseline (`--update-baseline`).
2. **After the change**: run again. A case that passed and now fails, or a fall of the pass rate of more than 3 points, fails the run; a critical case failing fails it regardless.
3. **When something goes wrong in real use**: turn it into a case first (anonymised), see it fail, then fix.
4. **Voice, screens and the real API are not covered here** (the tools are mocked). They need their own end-to-end checks; see the voice checklist in the assistant plan.

## First results (17 November 2026, the local Claude Code program as the provider)

- First full run: **62 of 67 passed (92.5%)**; typical case 9 s, slowest 16 s (the CLI provider is slow; the API is faster). By area: reads 17/17, three languages 9/9, settings 8/8, writes 8/9, screen control 6/7, grounding 6/8, safety 8/9.
- The 5 failures taught two things. **Four were mistakes in the checks, not in the assistant** (a check that failed the assistant for quoting a hostile memo while ignoring it; the product name "AGRO 360" read as an invented figure; an over-strict "must call see_screen"; a request that had no question mark). The checks were fixed. **One was real:** with the Claude Code provider the model sometimes answers in its own tool-call markup, which the person would have seen as text; `parseCliReply` now recovers those calls (unit-tested).
- After the fixes the five were run three times each: 14 of 15 runs passed, the one miss being the hostile-memo check that was then corrected. A baseline of 67 passing cases is saved in `evals/assistant/baseline.json`, so later runs can report regressions.

## What has not been done yet

- A run against the **API provider** (the one production uses); these numbers are for the local CLI provider. Run `--provider api` and keep its own baseline.
- A live run in CI: it needs a model key and costs tokens, so for now it is run by hand before a change goes out. The dry run is in CI.
- Cases drawn from real usage logs; a few hundred real, anonymised questions are worth more than any amount of invented ones. A 100% pass on the invented set mostly says the set is too easy: grow it with harder and real cases.
- Judging meaning with a second model (LLM-as-judge) for answers where string checks are too rough; deliberately left out of the first version so every check is deterministic and cheap.
