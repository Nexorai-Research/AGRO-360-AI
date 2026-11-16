# PROMPT 13 — Unified AI Assistant Engineering: Report

Status: **CONDITIONALLY ACCEPTED** (the slice described below; see sections 21 to 24 for what is not done). Nothing is committed, pushed or merged.

## 1. Executive summary

The assistant already existed (`POST /assistant/chat`, streaming, a browser that runs tools with the person's own token, M15 tool registry, signed approval token, T0–T3/PROHIBITED tiers). Its gaps were **server-side**: nothing checked what the model asked for, nothing checked what it answered, nothing stored a conversation, no token or latency accounting, no retry or circuit breaker. This slice adds those controls **around** the model, outside the model, without changing the tier policy, the browser tools or any public route that existed.

Added: server-side screening of every tool call (allow-list, tier policy, `get` path guard, per-turn budget, "was an action actually asked for"), answer validation against the data really retrieved, redaction and "untrusted data" labelling of tool results, a context window that never splits a tool call from its result, intent classification used as a gate (never as authorization), language detection for en/hi/mr/ja, a strict model-reply parser, bounded retry, circuit breaker, per-franchise limits, token/latency usage rows, and tenant+owner-scoped conversations (migration `0078`, approved by the owner).

## 2. Repository baseline

- Branch `92-unified-ai-assistant-engineering`, HEAD `c4662d3` (Prompt 12 merged). Pre-existing untracked `docs/USE_CASE_CHECKLIST.md` was not touched.
- Prompt 12's Business Context Engine exists (`GET /context/ai`, T0 view, tenant-scoped, provenance). It was **not** wired into the assistant (see 8 and 21).
- No Prompt 12 or earlier result was assumed: existing assistant tests were re-run after the changes (section 18).

## 3. Approved scope and change budget

| Class                               | Items                                                                                                                                                                                                                                              |
| ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1 isolated additive                | eight pure domain files in `modules/ai/src/domain/assistant-*.ts`, `assistant-conversations.ts` (application), `assistant-harden.ts`, `assistant-conversations.controller.ts`, tests, this report                                                  |
| C2 in-scope change of existing code | `assistant.controller.ts` (pipeline), `assistant-core.ts` (stream usage only), `public/index.ts` (exports), `app.ts` (controller registered), `assistant-provider` strictness, two existing unit tests (new `usage` field in the assembler result) |
| C3 schema (approved by the owner)   | `database/migrations/0078_m15_assistant_conversations.sql`: `ai.conversation`, `ai.conversation_message`, `ai.assistant_usage`, all with row-level security, additive                                                                              |
| C4                                  | none                                                                                                                                                                                                                                               |
| Not added                           | no new model, provider, dependency, microservice, autonomy tier; no outbound data beyond the existing model call                                                                                                                                   |

## 4. Files

Created: `modules/ai/src/domain/assistant-{intent,guard,response,language,memory,provider,usage}.ts`, `modules/ai/src/application/assistant-conversations.ts`, `apps/api/src/assistant-harden.ts`, `apps/api/src/assistant-conversations.controller.ts`, `database/migrations/0078_m15_assistant_conversations.sql`, `tests/unit/assistant-{intent,guard,response,language,memory,provider,usage,harden}.test.ts`, `apps/api/test/assistant-conversations-api.test.ts`, this report.
Modified: `apps/api/src/assistant.controller.ts`, `apps/api/src/assistant-core.ts`, `apps/api/src/app.ts`, `modules/ai/src/public/index.ts`, `tests/unit/assistant-stream.test.ts`. Deleted: none.

## 5. Assistant architecture

`request → identity/permission (existing guard) → franchise switch + quota (existing) → conversation ownership → franchise rate limit and request size → intent + injection flags → window + redacted/labelled tool results → model (breaker, bounded retry, strict parse) → screen tool calls and validate the answer → usage + decision log → store turn → response (with tool policy)`.

The browser still executes tools with the person's token, so permissions, RLS and audit of the real action remain the API's. The server now additionally **refuses** a tool call before the browser sees it. Business modules use no provider SDK: the provider call stays in the controller behind `callApi`; the provider contract and error mapping are in the pure `assistant-provider.ts`.

## 6. Conversation management

Implemented and tested over HTTP on real PostgreSQL: create, list (active/archived), get, rename, archive, delete (messages cascade, usage rows deleted), message pagination (`afterSeq`, limit capped at 100), owner-only access (another person gets 404 on every route and on chat), unknown query parameters refused (a tenant id is not accepted), `Idempotent` client message id, eight concurrent submissions get eight different numbers (row lock), archived conversation refuses new messages, a client cannot write the assistant's side, 200 open conversations per person.
Not tested: cross-**franchise** access over HTTP (protected by RLS `tenant_isolation` and the shared helper; no second franchise was created in this test). Retention: **no approved retention period exists**; nothing expires automatically, deletion is by the owner only.

## 7. Intent routing

Deterministic classifier (en, Hindi/Hinglish, Marathi, Japanese keywords) into the 16 intents, with a ceiling tier per intent. Ambiguous or confidence < 0.6 gives `needsClarification`; unsupported is explicit. **Used as a gate only for command tools**: a command tool (`add_customer`, `record_payment`) is kept only if a person typed an action request in the last four typed turns. The classifier never grants anything; a typed or injected "approved" changes nothing (tested). An `unsupported` classification does **not** block ordinary answers (a keyword classifier must not refuse real conversation); this is a deliberate limit.

## 8. Business-context grounding

Grounding in this slice is **answer validation against retrieved data**: figures in an answer that are not in any tool result of the conversation are flagged and a notice is appended; success claims without a confirmed tool result are rewritten. **Not done:** the assistant is not yet connected to `GET /context/ai` (Prompt 12). The model still reads data through its `get` tool against the normal API under the person's access. Source/freshness lines exist (`provenanceLine`) but are not yet attached to answers.

## 9. LLM provider

One provider path (Anthropic Messages API, plus the existing local CLI provider), one approved model (the configured one; `selectModel` refuses any model not in the allowed list; no fallback is configured). Added: error normalization with fixed public sentences (provider text and keys never reach the browser), strict reply parsing (an invalid reply is a 502, never an answer; missing `usage` counts as 0, malformed `usage` is rejected), retry (max 2, only for timeouts/rate limit/outage, never after a consequential call — the call itself changes nothing), circuit breaker (5 failures in 60 s open it for 30 s), request size limit (60,000 tokens estimate), per-franchise limits (2,000,000 tokens/hour, 120 requests/minute, in memory). No price is configured, so **cost is stored as null, never invented**.

## 10. Tool registry and authorization

The browser tool list is unchanged. Server policy per tool: `get`, `navigate`, `open_customer`, `set_*`, `toggle_header` T0 without approval; `sign_out` T1 with approval; `add_customer` T2 and `record_payment` T3 with approval; anything else PROHIBITED and removed. `get` paths must be a relative path under the existing allow-list (no `..`, scheme, `//`, encoded traversal, control characters). The response now carries `toolPolicy` (tier, needsApproval). Tested over HTTP: command without request removed, traversal and `run_sql` removed, a ninth call in one turn refused. The existing M15 registry (`ToolRegistry`) and approval token were not changed; the assistant's tools are still the browser's, so they are not in that registry (see 21).

## 11. Human approval

Unchanged and preserved: the browser asks the person to confirm `add_customer`, `record_payment`, `sign_out` before they run; M15 recommendation approvals keep their signed, payload-bound, single-use token. New: the server marks those calls `needsApproval`, and rewrites any model sentence that says it approved or did something. **Limit:** the on-screen confirmation of assistant commands is still a browser step, not a server-side approval record bound to a payload hash (that would be a new proposal table and API; deferred).

## 12. Security and prompt injection

Tested: injection in the typed message and in a tool result is flagged and logged as a flag name only; tool results are redacted (keys, bearer tokens, JWTs) and wrapped as untrusted data with a delimiter that cannot occur inside; an "owner approved" text in the message or in a tool result does not change the policy; path traversal, unknown tool, excess tool calls, secret in stored text. Not tested: malicious uploaded documents (no assistant path reads documents), malicious web content (no web tool), cross-franchise retrieval through the assistant (inherited from the API and RLS, not re-tested here). **Streaming limitation:** the `text` preview events of the stream are not screened; only the final `done` event is, and it replaces the preview.

## 13. Memory and context window

Window: newest turns that fit (30 messages / 80,000 characters, newest 6 kept), a tool call is never separated from its result, a window never opens on a tool result. Memory admission rules exist as a tested pure function (no cross-user/tenant/conversation, stale refused, no permission keys, only language/currency_format/verbosity preferences). **Not wired:** no persistent preference or summary is stored or read yet; `ai.conversation.summary` exists as a column but nothing writes it. History is stored as redacted plain text only, never tool results.

## 14. Response quality

Implemented and tested: ungrounded-number flag, unconfirmed-success rewrite, approval notice, model "approved" claim rewrite, HTML/script/external-image stripping, secret removal, length cap. Known limits: derived figures (a sum, a percentage) are flagged because they are not literally in a tool result; the success-claim detector is a heuristic that can miss or over-flag; "3 lakh" style words are not parsed.

## 15. Multi-language

Detection and replies for English, Hindi (incl. Hinglish), Marathi, Japanese: script/marker based, fallback to English, the language instruction is added to the system prompt, identifiers are masked by `preserveIdentifiers`, money always in ₹ with Indian grouping. Limits: romanised Marathi is detected as English; `hi-IN`/`mr-IN` date formatting depends on Node's ICU data and is only asserted for en and ja. The existing web i18n was not changed.

## 16. Cost, latency, reliability evidence

Real numbers come from rows, not benchmarks: `GET /assistant/usage` (permission `ai.governance.manage`) returns turns, tokens, outcome counts and p50/p95 computed by PostgreSQL over `ai.assistant_usage`; tested for the right tokens from the provider, `cost_micros` null without a price, and 403 for a non-governance role. No performance or cost figures are claimed. Reliability tested at unit level: breaker transitions with a fake clock, retry rules, malformed replies. Not tested: a real provider outage or rate limit, worker crash, a tool timeout (tools run in the browser).

## 17. Audit and observability

Every turn writes the existing decision-log row (`ai.tool_invocation`, hashes and counts, intent, number of refused calls) and one `ai.assistant_usage` row (model, tokens, latency, outcome `OK/ERROR/REFUSED/BLOCKED`, error category, intent, security flag names). Refused tool calls are counted as `BLOCKED`. Never the text. Approval and execution of a business action are audited by the owning module as before. Retention of these rows: no approved policy (see 22).

## 18. Test commands and verified outcomes

Run on the disposable cluster (127.0.0.1:55433, project guard `SAFE`), development database not used.

- Unit (new): intent 7, guard 9, response 10, language 6, memory 10, provider 7, usage 7, harden 6 — all pass.
- `apps/api/test/assistant-conversations-api.test.ts`: 7 of 7 pass (real PostgreSQL, real app).
- Regression: `assistant-stream-api`, `ai-api`, `ai-reports-api`, `ai-feeds-api`, `ai-search-marketing-api`: 43 of 43 pass; `tests/unit/assistant-*.test.ts` all pass.
- `npm run lint`, `format:check`, `typecheck`, `docs:check`, `node scripts/ci/standards.ts`: pass (lint after fixing three unused names in the new test).
- Full `npm test`: **1540 of 1540 pass, 0 fail** (includes migration 0078, architecture tests and all earlier module suites; ran before two small lint-only edits to the new API test, which was re-run alone: 7 of 7).

## 19. Architecture conformance

M15 imports no other module (boundary test included in the full run); the controller reaches M15 only through `#ai`; new tables are in schema `ai`, tenant-scoped with RLS; no outbound call besides the existing model call; no change to the tier scheme, the approval token or the browser tools.

## 20. Safety gates

G0 repository integrity: pass (no pre-existing change touched). G1 scope: pass (owner approved migration 0078 before it was written). G2 module ownership: pass. G3 tenant/business-data safety: pass for conversations (RLS + owner check), cross-franchise HTTP test not run. G4 security/AI governance: pass for the tested controls, residual risks below. G5 external AI and side effects: pass (no new provider, no new data sent; tool results are now redacted before the model sees them). G6 database safety: pass (additive migration, run only on the disposable cluster). G7 validation: pass subject to the full run. G8 final diff review: self-review only; an independent `/code-review` was not run.

## 21. Unresolved dependencies and not done

1. Business Context Engine is not wired into the assistant (answers are grounded by validation, not by an injected context package with provenance).
2. Server-side approval records for assistant commands (payload-bound proposal table, expiry, approver identity) — deferred; the confirmation is still the browser's.
3. Assistant tools are not in the M15 `ToolRegistry` (versions, output schemas, per-tool timeouts and kill switch per assistant tool).
4. Persistent memory/summaries not wired; retention policy needs an owner decision.
5. Streaming preview text is not screened.
6. Meter and breaker are per API process (in memory); several API instances do not share them. Usage rows are shared.

## 22. Residual risks

Keyword intent classification is coarse (command gating can refuse a legitimate action phrased unusually; the model may then ask again). The number-grounding check can flag legitimate derived figures. A prompt-injection defence outside the model cannot stop the model from writing a misleading but harmless sentence; it can stop tools, secrets and unverified claims. No retention period for conversations or usage rows. Cross-franchise HTTP isolation of conversations is argued from RLS, not demonstrated in a test.

## 23. Deferred work

Items 1 to 6 of section 21; a second-franchise isolation test; per-franchise configurable limits and prices; abuse-signal enforcement (signals are computed but only counted); a web UI for conversation history.

## 24. Final acceptance recommendation

**CONDITIONALLY ACCEPTED**: the server-side controls, conversations and accounting listed above are implemented and tested; the conditions are the open items in section 21 (context wiring and server-side approval records) and a decision on retention. No commit, push or merge has been done; the owner decides.

## 25. Addendum: Siri-like voice mode and CI contract guard

**Before:** the assistant had a tap-to-talk mic (one utterance) and spoke replies. No wake word, no hands-free loop, no interrupting, no strict spoken confirmation, no screen-aware suggestions.

**Now (opt-in, web layer, no new dependency):** a Hands-free toggle (header of the panel) that listens for "Hey Agro" (English, Hindi, Japanese forms), takes a command in the same breath or asks "Yes?", answers aloud in short pieces (Chrome cuts long utterances), then listens for the next turn, returns to waiting after silence or eight turns. Esc or the mic button interrupts speech. Spoken confirmation of `add_customer`, `record_payment`, `sign_out` reads out the exact values, accepts only a short clear yes/no in en/hi/mr/ja ("no" wins, "yes but change it" is not a yes), cancels on silence or after 10 s counted from the end of the read-out, and ignores the assistant's own voice. Suggestion chips follow the current screen. Files: `apps/web/src/voice-core.js` (pure rules), `voice-mode.js` (browser layer), edits in `assistant.js`, `main.js`, `voice-capture.js`, `styles.css`.

**Existing problems fixed on the way:** every repaint added another Ctrl+J listener (now removed by `dispose`); a second confirmation card used to leave the first waiting forever (now answered No); a question left open when the panel closes is answered No; voice-only use no longer lets the 30-minute idle sign-out fire; the assistant and the voice cart no longer run two recognisers (`agro360:mic-request`).

**CI protection (`tests/architecture/assistant-contract.test.ts`, runs in `npm run test:unit`):** every assistant tool has a server policy and a browser handler and vice versa; every approval-needing tool still awaits the confirmation card before any write; the `get` allow-list and the prompt cannot drift; web code imports nothing from server code and makes no absolute fetch; model-provider URLs only in an allow-listed set of files; no new risk tier; migration `0078` keeps RLS on its tables; the prompt version stays derived from prompt and tools.

**Tests:** `voice-core` 8, `voice-mode` 9 (fake microphone, speaker and clock), contract 9; unit suite 615/615; `web-app` integration plus assistant API 14/14; lint, format, typecheck, standards pass. **Not tested:** real microphone/speech engines (no browser speech in automation) — the first real-device check by a person is still needed, especially Marathi (`mr-IN`), which is server-only and patchy in Chrome.

**Honest limits (a web app, not iOS Siri):** it listens only while the tab is open and in the foreground; Chrome sends the audio to its speech service (the toggle says so); no wake word with the screen locked or the tab closed, and Siri/"Hey Google" cannot start a PWA by voice; echo without headphones is reduced (mic closed while speaking, echo guard) but not eliminated. A true background wake word needs a native shell or an approved dependency (Picovoice is paid and its Hindi/Marathi/Japanese models were not confirmed; openWakeWord's models are non-commercial). New UI strings are English until the i18n extract/translate scripts are run (the fallback is safe). Hands-free is switched off by a language change (the assistant is remounted) and must be turned on again.

## 26. Addendum: Siri / Google Assistant entry through the phone's own assistant

Implemented (web only, no dependency): `?ask=` and `?listen=1` links (`apps/web/src/voice-link.js`), kept across sign-in for 5 minutes and used once; icon shortcuts in `manifest.webmanifest` (Android, desktop); a request that changes data or the session is never sent from a link (only placed in the box); the server refuses command tools for a turn marked `origin: "link"` (tested over HTTP). Setup guide for iPhone Shortcuts ("Hey Siri, Ask Agro") and Android routines: `docs/assistant-voice-shortcuts.md`. Tests: `voice-link` 4, API 1 more; unit suite 619/619, web-app plus assistant API 29/29; lint, format, typecheck, standards, docs pass.

Not done and why: an in-app wake word with the screen off needs a native app. This machine is Windows with no Android SDK and no Xcode, so a native shell could be neither built nor verified here; iPhone additionally needs a Mac, Xcode and an Apple developer account (App Intents). Not tested: the Shortcuts app and Google Assistant routines on real phones.

## 27. Addendum: the remaining list (context, history, reminders, drafts, briefing, chime, push-to-talk)

Full `npm test`: **1594 of 1594 pass, 0 fail**; lint, format, typecheck, standards, docs pass; a static check found every named import of the 89 web modules resolved.

- **Business Context wired:** `/context` is now an allowed read for the assistant (server allow-list, browser allow-list, tool description, kept in step by the contract test). The model is told to read `/context/ai` first for business questions and to state source and age; the answer check compares figures with what was read.
- **Conversation history in the UI:** the first turn creates a conversation, every turn sends `conversationId` and `clientMsgId`; a History panel lists, opens (rebuilds the model history as plain text), starts new, archives and deletes (through the Yes/No card). Any failure of the conversation API switches saving off and the assistant works as before.
- **Reminder tool (`create_reminder`, T2, approval card):** there is no `POST /crm/tasks`; it uses `POST /customers/:id/interactions` (permission `customer.interaction`) with a follow-up date, so the follow-up task is created by the CRM module's own rule. **Side effect to know:** it also records a CALL interaction whose note starts "Reminder (set by the assistant)". A clean task-create endpoint in the CRM module would be a separate decision. Customer and due date are required.
- **Message draft tool (`draft_customer_message`, T2, approval card):** uses `POST /crm/comms/drafts` (permission `crm.greeting.manage`), one customer, a DRAFT only; sending needs another person to queue it, and consent checks stay in that flow. Text limit 500, purpose `TRANSACTIONAL` for dues reminders, `PROMOTIONAL` default for greetings.
- **Briefing:** "good morning", "briefing", "aaj ka summary" (en/hi/mr/ja phrases) read `/context/ai`, `/alerts?status=OPEN`, `/ai/digest` (each only if the person has the permission), say what is missing or denied (never as zero) and how old the data is; hands-free offers it once a day.
- **Chime and push-to-talk:** WebAudio earcons (no audio files); hold Alt+V or hold the mic button to talk.
- **Not done, with reasons:** server-side approval records for assistant commands (tools run in the browser with the person's token, so a server record would not control the browser-side write; the real controls are the confirm card, the API's permissions and the server refusing tools nobody asked for); persistent personalization memory (rules exist, nothing reads or writes it); voice/speed picker; invoice or PO drafts by voice (the voice cart page exists separately); tests of the handlers after the confirm card (the `api()` helper cannot be injected without a network stub); real-device checks of microphone, chime, hold-to-talk, Shortcuts and Google routines.

## 28. Addendum: list C completed, live run, independent review

**List C (done):** server-side approval record (`ai.assistant_proposal`: propose, approve or reject bound to the argument hash, expiry 10 minutes, result once, audit of each step, args never stored); reply preferences memory (`ai.assistant_memory`: language, verbosity, currency format only); voice and speed picker; hands-free resumes after a repaint; screened streaming preview (sentence by sentence, secrets and markup removed); franchise limits counted from the shared usage table; per-person abuse cool-off; `open_voice_cart` tool; Hindi and Marathi strings for the assistant UI; research note `docs/assistant-security-research.md` (OWASP LLM Top 10, Spotlighting, CaMeL, design patterns); a provenance gate (`assistant-provenance.ts`) now wired into `screenReply`: an amount, a customer id or a mobile number of `record_payment` / `add_customer` that the person did not state (or that did not come from a lookup) refuses the call. Migrations `0079` and `0080` (usage rows survive deleting a conversation).
**Not done:** `draft_purchase_requisition` (the only M15 path needs a recommendation id and a single-use approval token the assistant cannot supply safely; `POST /procurement/requisitions` exists but bypasses M15: your decision); datamarking is written and tested but not wired (token cost, may hurt number grounding); injection classifier, dual-LLM and full CaMeL need a model or dependency; recovery of the circuit breaker after its 30 s open period is not tested (clock inside the controller); the 60 s provider timeout is not tested.

**Live run (this machine, real stack):** `npm run db:migrate` on the dev database applied 0076 to 0080 (additive); the API was restarted with `ASSISTANT_PROVIDER=claude-cli`; the dev web server (an old process that did not serve `sw.js` and the manifest) was restarted. With real Keycloak login (a.owner) and headless Chromium (fake microphone and speaker, everything else real): 16 UI checks pass (panel, one Ctrl+J per press, chips, hands-free waiting state and privacy note, wake phrase to a real briefing from live data, spoken reply, history panel, `?ask=` link opens and asks, a command in a link is only placed in the box); zero console errors, zero 5xx. Real model through the API: a read question uses `/reports/receivables/aging`; a command from a link turn is refused; the same command typed by the person yields `add_customer` (T2, approval needed). Two real bugs found by the live run and fixed: the briefing offer left the session listening (it now returns to waiting), and the wake phrase said while listening became part of the request. Test conversations and memory made in the dev database were deleted; a few proposal and usage rows remain (no text).

**Independent review** (separate agent, read-only): nine findings, all real ones fixed with tests: deleting a conversation reset the limits (usage rows now detached, not deleted), a failed half-open probe could block the breaker forever, client disconnects and local database errors counted as provider failures, every tool round stored the question again, "not sure" / "mat kar do" counted as a yes, a link turn re-enabled commands on the next message (marked `[via link]` and never treated as typed), `sign_out` skipped the "person asked" gate, a secret key and value could be split across preview pieces, and old injection matches kept re-flagging later turns. Left as known limits: ids inside attacker-written notes can count as lookup ids; the Yes button read as "no" after 60 s while a card waits (fails safe); the `before` cursor loses microseconds (can skip a row in a rare tie).
