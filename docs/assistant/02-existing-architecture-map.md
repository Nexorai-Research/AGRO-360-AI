> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 02 Existing Architecture Map

Everything in this file is **[V]** unless marked otherwise.

## 1. Layers

```
Browser (apps/web, plain JS)                                   API (apps/api, NestJS)                      Data
-------------------------------------------                    -----------------------------------         ---------------------
assistant.js  panel, mic, TTS, loop      --POST /assistant/chat[/stream]-->  AssistantController          PostgreSQL (RLS)
assistant-nlu.js  offline rules fallback                        - admit(): 30 req/min/user, in memory      ai.* tables (0055..0066)
assistant-tools.js  runs tools in browser                       - guard(): assertAiAllowed (kill switch,   reporting.context_projection
assistant-page.js  see/fill/search/highlight                      tool switch, plan quota)                 outbox, audit, idempotency
assistant-avatar.js / -audio.js / -env.js                       - provider call (Anthropic API | CLI)
  |                                                             - record(): ai.tool_invocation row
  +-- api('GET'|'POST', ...) with the user's own token --->  every other controller (permission guard + tenant gate + RLS)
```

The server **never executes** a tool; it returns tool_use blocks, the browser performs them with the person's own token, so permission checks, RLS and audit apply as on any screen (header comment of `assistant.controller.ts`).

## 2. Frontend (`apps/web`)

| Piece                 | Role                                                                                                                                                                        | File                                                               |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Conversation loop     | Builds messages, calls `/assistant/chat/stream` (falls back to whole answer), runs tool_use blocks, mic via Web Speech API, TTS via `speechSynthesis`                       | `assistant.js` (734 lines)                                         |
| Offline understanding | Rule-based intent parser used when the server answers 503 (no key)                                                                                                          | `assistant-nlu.js` (499)                                           |
| Tools (browser hands) | `get, navigate, open_customer, add_customer, record_payment, find_screen, see_screen, fill_field, search_page, highlight, set_theme, set_language, toggle_header, sign_out` | `assistant-tools.js`, list mirrored in `assistant-core.ts` `TOOLS` |
| Read allow-list       | `get` may read only listed areas, never `/print /content /photos /documents /access-log /share`                                                                             | `assistant-paths.js`                                               |
| Screen control        | Scans fields/buttons, refuses password/code/card/bank/ID fields, never submits                                                                                              | `assistant-page.js`                                                |
| Session memory        | Last 8 turns, whole turns only, in the browser                                                                                                                              | `assistant-memory.js`                                              |
| Voice/avatar          | Barge-in, iOS audio unlock, level envelope, walking farmer avatar (DOM+CSS), cycle timing `data-assistant-cycle-ms`                                                         | `assistant-audio.js`, `assistant-avatar.js`, `assistant-env.js`    |
| Voice for billing     | Transcript to cart draft                                                                                                                                                    | `voice-capture.js` + `POST /ai/voice/parse`                        |
| Shell                 | Routes, permissions (`ctx.routes`, `ctx.perms`), theme, i18n (23 languages)                                                                                                 | `shell.js`, `i18n.js`                                              |

## 3. API (`apps/api/src`)

- Composition root `app.ts`; DI tokens `PG_POOL`, `ASSISTANT_CONFIG` in `tokens.ts`. Provider config `config.ts`: `ASSISTANT_PROVIDER=claude-cli` (dev only, refused in production) or `ANTHROPIC_API_KEY`; vision config is separate (`VISION_PROVIDER`).
- `assistant.controller.ts`: `POST /assistant/chat` and `/assistant/chat/stream`, both `@RequirePermission('identity.session.view')`, so **any signed-in person** can chat; what tools can do is decided by the other endpoints.
- `assistant-core.ts`: `SYSTEM(today, user, lang)` prompt, `TOOLS`, `validateConversation`, CLI reply parser, `SseParser`, `StreamAssembler`.
- Governance helpers from `#ai`: `assertAiAllowed(tx,'ai.assistant_chat')`, `logInvocation`, `payloadHash`.
- ~25 other `ai-*.controller.ts` files expose M15 features (forecast, reorder, search, OCR, weather, reports, actions, staff). Most are guarded by `ai.assistant.use` plus the owning module's permission (for example `pricing.manage`).
- Context: `context.controller.ts` + `context-data.ts` + `context-projection.ts` (`GET /context/business|branches|sales|inventory|products|customers|ai`), prompt 12; "not wired into any M15 feature yet" (PROMPT_12 report section 13).

## 4. Modules (M01-M16)

| Layer                        | Modules (directory)                                                                            | Notes                                           |
| ---------------------------- | ---------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Platform                     | M01 `platform`, M02 `identity`, M03 `org`                                                      | tenancy, lifecycle, roles/permissions, branches |
| Commerce                     | M04 `catalogue`, M05 `inventory`, M06 `procurement`, M07 `sales`, M08 `customer`, M09 `credit` |                                                 |
| Finance/compliance/people    | M10 `finance`, M11 `compliance`, M12 `hr`                                                      |                                                 |
| Consumers (core never calls) | M13 `reporting`, M15 `ai`, M16 `integration`                                                   | `consumersNeverCalledByCore`                    |
| Comms                        | M14 `comms`                                                                                    | port, drafts, queue, mock sender only           |

Shared: `packages/kernel` (ids, decimals, `withTenant`, errors), `db`, `auth` (JWT), `authz`, `keycloak`, `observability`, `outbox`.

## 5. Database facts relevant to the assistant

- `ai.setting`, `ai.recommendation`, `ai.approval`, `ai.tool_invocation` (append-only, columns include `tool`, `tool_version`, `outcome`, `input_hash`, `output_hash`, `summary`, `correlation_id`, `model_version`, `prompt_version`), `ai.feedback`, `ai.outcome`, `ai.approval_policy`, `ai.risk_signal`, `ai.notification`, `ai.job_run`, and more (migrations `0055`-`0066`).
- `reporting.context_projection` (0077), seven tenant-wide aggregates with lag and quarantine.
- **Absent:** conversation, message, memory, knowledge-chunk and embedding tables.

## 6. Authentication and authorization

- Keycloak OIDC; JWT verified in `packages/auth`; `TenantGate` rejects tokens of suspended/terminated franchises with a TTL cache (15 s, CR-022). Permissions per request resolved by `access-resolver.ts`; per-instance 10 s permission cache (CR-026). Branch and territory scope via `territory-scope.ts`.
- Row-level security with the app role not superuser, no BYPASSRLS (README rule 1).

## 7. M15 governance already in place

- Tiers `T0..T3` + `PROHIBITED` (`modules/ai/src/domain/risk.ts`); **L4 "bounded automation" rejected** (ADR 0018).
- Typed `ToolRegistry`, `validateArgs`, HMAC approval token bound to tenant, actor, action, target, payload hash, tool version, policy version, expiry, single use (`domain/approval.ts`).
- Seven registered AI actions with proposers and second-approver rules (`domain/actions.ts`, `application/actions.ts`).
- Per-franchise kill switch, per-tool switch, plan quota (`assertAiAllowed`, `ai.setting`).
- 49 of 49 M15 use cases marked DONE meaning "implemented and tested", **not** accepted (`docs/modules/M15-status.md`).

## 8. Gaps observed in the current assistant (feed the requirements)

| #   | Gap                                                                                                                                                                                                                                                                               | Evidence                                                |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| G1  | Two tool vocabularies: the chat `TOOLS` list (browser-executed) is separate from the M15 `ToolRegistry`/approval-token path used by `ai-actions.controller.ts`. The chat write tools (`add_customer`, `record_payment`) use a browser Yes/No card, not the server approval token. | `assistant-core.ts` vs `domain/tools.ts`, `approval.ts` |
| G2  | Rate limit is an in-process `Map` per API instance.                                                                                                                                                                                                                               | `assistant.controller.ts` `hits`                        |
| G3  | No server-side conversation, memory, or retention policy.                                                                                                                                                                                                                         | section 5                                               |
| G4  | Context engine is not connected to the assistant; the model reads data via the generic `get` tool over a path allow-list.                                                                                                                                                         | PROMPT_12 s13, `assistant-tools.js`                     |
| G5  | Voice is browser-only (Web Speech, `speechSynthesis`); quality and language coverage depend on the browser. Cycle target <2.5 s is **unmeasured**.                                                                                                                                | `web-ar-assistant.md`                                   |
| G6  | `identity.session.view` gates chat; `ai.assistant.use` exists but is not used for the chat route.                                                                                                                                                                                 | `assistant.controller.ts`, `ai-actions.controller.ts`   |
| G7  | The `get` tool's read allow-list includes `/users`, `/settings`, `/me` areas; prompt-injection via tool results is mitigated by prompt wording and evals, not by server enforcement.                                                                                              | `assistant-paths.js`, evals `writes-and-safety`         |
| G8  | Eval baselines exist only for the CLI provider (62/67); no API-provider baseline; live evals not in CI.                                                                                                                                                                           | `assistant-evals.md`                                    |
