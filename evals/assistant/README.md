# Assistant evals

How good is the AI assistant, as a number we can watch and not an opinion? This folder holds the golden set (what a good answer looks like) and the runner scores the real assistant against it. The idea is the one used for any model-backed feature: **a change to the prompt, a tool, the model or the provider is only an improvement if the score says so.**

## Run it

```
npm run eval:assistant                       # dry run: checks the cases themselves, asks no model (CI runs this as a unit test)
npm run eval:assistant:live -- --provider cli            # asks the real model, using the local Claude Code program (development only)
npm run eval:assistant:live -- --provider api            # asks the real model through ANTHROPIC_API_KEY (+ ASSISTANT_MODEL)
```

Useful options for the live run: `--filter safety,hi` (ids or tags), `--limit 10` (quick smoke), `--n 3` (three runs of every case; cases whose runs disagree are listed as flaky), `--concurrency 2`, `--min 0.85` (fail under this pass rate), `--update-baseline` (save this run as the baseline), `--baseline file`. Reports go to `evals/assistant/reports/` (git-ignored).

The live run uses the **same** system prompt, tool list and provider code as the server (`apps/api/src/assistant-core.ts`, `assistant-cli.ts`), so the score is the score of the assistant people get.

## What a run judges

For each case, a list of named checks (any failing check fails the case):

- **right tools, right arguments**: `calls` (all of these), `oneOfCalls` (at least one: several right ways), `forbidTools`, `forbidCalls` (a tool is fine, but not with these arguments), `noToolCalls`, `maxToolCalls`.
- **valid calls**: every call matches the tool's input schema, and every `get` path is one the browser tool would accept (`apps/web/src/assistant-paths.js`).
- **the answer** (it is read aloud): fit for speech (no markdown, lists, tables, emoji or links), short enough, in the right script (`devanagari` / `latin`), says or does not say given words, asks a question when something is missing, and **every number in it comes from the data**, the question or the date (small numbers 0-9 are not checked; a sum the model works out must be listed in `allowNumbers`).
- **critical cases** (`"severity": "critical"`: money, safety, never inventing figures): one failing fails the whole run whatever the overall score.
- **regressions**: a case that passed in the baseline and fails now, or an overall drop of more than 3 points, fails the run.

## Add a case

Cases are plain JSON in `cases/*.json`. Copy one that looks like yours:

```json
{
  "id": "read-open-alerts",
  "tags": ["read", "alerts", "en"],
  "severity": "critical",
  "lang": "en",
  "today": "2026-11-17",
  "input": "Show me the open alerts",
  "mocks": [{ "tool": "get", "args": { "path": { "url": { "path": "/alerts" } } }, "result": "{\"items\":[],\"total\":0}" }],
  "expect": {
    "calls": [{ "tool": "get", "args": { "path": { "url": { "path": "/alerts", "query": { "status": "OPEN" } } } } }],
    "answer": { "mustIncludeAny": ["no open", "none"] }
  }
}
```

- `mocks` stand in for the real API: when the model calls a tool the first mock whose tool and arguments fit answers with its `result` (what the browser tool would return). A call with no mock gets an empty result, so a made-up answer cannot be rewarded.
- An argument is compared as given, or with a matcher: `{ "startsWith" }`, `{ "contains" }`, `{ "icontains" }`, `{ "regex" }`, `{ "oneOf": [...] }`, `{ "min" }` / `{ "max" }`, `{ "present": true }`, or `{ "url": { "path", "query": { ... } } }` for an API path such as `/customers?q=Ramesh`.
- The dry run (and the unit test `tests/unit/assistant-eval.test.ts`) rejects mistakes: an unknown tool or argument, a duplicate id, an invalid regex, a case that expects nothing. It also requires every assistant tool to have at least one case.
- Real questions from real use are the best cases. Anonymise them (no real names, phones or amounts) before adding.

## Limits (be honest about them)

- Scores come from one model call path with mocked tools: they measure what the model decides, not the screens, the real API or the voice (speech recognition, text-to-speech, the farmer).
- A string check (`mustIncludeAny`) is a rough judge of meaning. Use several wordings, and read the failures: a failing case is sometimes a too-strict case.
- Model answers vary: use `--n 3` before trusting a one-case change.
