> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 07 AI Provider Architecture

## 1. Verified today

| Fact                                                                                                                                                                                                                            | Evidence                                      |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| Two providers: `api` (Anthropic Messages API over `fetch`, key in `ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL` overridable, model `ASSISTANT_MODEL`) and `claude-cli` (local Claude Code program, dev only, refused in production) | `config.ts`, `assistant-core.ts` `Cfg`        |
| Provider code is inline in the controller; the CLI adapter was pulled into `assistant-cli.ts` so evals use the same code                                                                                                        | `assistant.controller.ts`, `assistant-cli.ts` |
| Fixed limits: `max_tokens` 1024, timeout 60 s (whole) / 90 s (stream), no retry, no fallback model                                                                                                                              | `assistant.controller.ts`                     |
| Streaming: provider SSE is re-assembled (`SseParser`, `StreamAssembler`); incomplete streams are refused; the CLI cannot stream                                                                                                 | `assistant-core.ts`                           |
| Only `text` and `tool_use` blocks are passed on; provider error text is never echoed to the browser                                                                                                                             | controller comments                           |
| Vision uses a separate provider config (`VISION_PROVIDER`, same key)                                                                                                                                                            | `config.ts`, `vision-provider.ts`             |
| Model version and prompt version are logged per turn                                                                                                                                                                            | `modelVersionOf`, `PROMPT_VERSION`            |
| Weather uses Open-Meteo behind a port                                                                                                                                                                                           | `weather-provider.ts`                         |
| No token usage, cost, or latency per tenant is recorded beyond `duration_ms`                                                                                                                                                    | `ai.tool_invocation` columns                  |

## 2. Proposed abstraction **[P]**

Interface in `modules/ai/src/domain/provider.ts` (pure types, no SDK); adapters in `apps/api/src/providers/*` (HTTP only, consistent with README rule 5).

```ts
interface ModelProvider {
  id: string; // 'anthropic' | 'claude-cli' | 'mock' | ...
  capabilities: { streaming: boolean; toolUse: boolean; vision: boolean; maxContextTokens: number };
  complete(req: ModelRequest, signal: AbortSignal): Promise<ModelResult>;
  stream(req: ModelRequest, signal: AbortSignal, onText: (s: string) => void): Promise<ModelResult>;
}
type ModelRequest = { system: string; messages: Msg[]; tools: ToolSpec[]; maxTokens: number; temperature?: number; purpose: 'chat' | 'summarize' | 'classify' };
type ModelResult = { content: Block[]; stopReason: string; usage?: { inputTokens: number; outputTokens: number }; modelVersion: string };
```

The Anthropic block format is already the internal format (`Block`), so the Anthropic adapter is a move, not a rewrite. A second vendor adapter would translate to and from `Block`.

## 3. Requirements on every adapter

1. Key never leaves the server; errors are mapped to fixed `ASSISTANT_UNAVAILABLE`-class messages.
2. Timeouts, abort on client disconnect (exists), bounded retries with jitter only for idempotent failures (429/5xx), never after a tool_use was streamed.
3. Output filtered to allowed block kinds; tool_use names checked against the catalogue before they leave the server **[P]** (today only checked in conversation input and in CLI parsing).
4. Usage recorded per turn (tokens, model, latency) into the decision log or a sibling table, so quota can count tokens and not only calls **[P]**.
5. A deterministic `mock` adapter for tests and CI; no network in unit tests.
6. Capability flags drive behavior: no tools means no tool calls; no streaming means a single `done` event (already how the CLI behaves).

## 4. Selection and policy **[P]**

- Per purpose routing: chat uses the best configured model; classification/summaries (memory, titles) use a cheaper one.
- Per tenant overrides only for model choice within an allow-list in `ai.setting`; no tenant-supplied keys until a decision (R-03).
- Fallback chain: configured provider, then the offline rule-based mode in the browser (exists, `assistant-nlu.js`). A second paid provider as fallback is a cost and data-residency decision, not assumed.
- Model name `claude-*` ids are config values, never hard-coded in modules.

## 5. Prompt and tool-spec management **[P]**

System prompt stays in `assistant-core.ts` or moves to `modules/ai` as a pure function; its hash is the `promptVersion`. Any change requires a live eval run and baseline comparison (existing policy, `assistant-evals.md`). Context, memory and passages are inserted in delimited data blocks after the instructions, never concatenated into instruction text.

## 6. Open points

Data-processing agreement and residency for the model vendor **[U]**; whether prompts may contain customer names at all (today the model sees tool results that contain them); production model choice (`web-ar-assistant.md` lists it as open).
