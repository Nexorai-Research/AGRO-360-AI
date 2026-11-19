> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 04 Target System Architecture and Component Decomposition

All **[P]** except where an existing file is cited **[V]**.

## 1. Principles

1. **One assistant path.** Extend `/assistant/*`; no second brain, no client-side direct call to a model provider (ADR-AS-001).
2. **The API remains the authority.** The model proposes; permission guards, RLS, validation and approval decide. The browser keeps executing tools with the user's token (existing, ADR-AS-003).
3. **Orchestration lives in the API layer, pure logic in `modules/ai`.** M15 imports no other module (DAG); the API composes ports (ADR 0016/0018 pattern).
4. **Every capability behind a port** with a mock for tests (provider, STT, TTS, embeddings, vision, memory store).
5. **Additive and switchable.** Each phase is behind a per-franchise setting in `ai.setting` and the kill switch.

## 2. Component view

```
 apps/web (plain JS)                         apps/api (NestJS)                              modules/ai (pure)                 other modules
 ------------------------------------        -------------------------------------------    ------------------------------    -----------------
 Assistant shell (assistant.js)  ---HTTP/SSE-->  AssistantController (thin)                  ToolRegistry, risk tiers,         via #ports only
  |- InputPort: text | voice(STT)               |- AssistantOrchestrator [P]                  approval token, policies
  |- OutputPort: text | TTS | avatar            |   |- ConversationService [P]  --> ai.conversation/message [P]
  |- Tool Runner (assistant-tools.js)            |   |- ContextBuilder [P]  --> context.controller read composition [V]
  |- Page Control (assistant-page.js)            |   |- ToolPolicy [P] (tier, perms, confirm)
  |- Confirm UI (Yes/No card)                    |   |- MemoryService [P]  --> ai.memory_item [P]
  |- Offline NLU fallback [V]                    |   |- RetrievalService [P] --> knowledge store [P]
                                                 |   |- ProviderPort [P] --> AnthropicAdapter [V logic in controller], CliAdapter [V], Mock [P]
                                                 |- GovernanceGuard [V assertAiAllowed, logInvocation]
                                                 |- Voice endpoints [P, optional] STT/TTS ports
```

## 3. Components

| Component               | Responsibility                                                                            | Exists                     | Home                                                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------- | -------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| AssistantController     | HTTP/SSE edge, auth, validation, rate limit                                               | **[V]**                    | `apps/api/src/assistant.controller.ts` (refactor: thin)                                                                    |
| AssistantOrchestrator   | One turn: guard, build context, call provider, validate tool_use, record                  | logic inline in controller | **[P]** `apps/api/src/assistant-orchestrator.ts`                                                                           |
| ProviderPort + adapters | Model abstraction, streaming, usage                                                       | inline `fetch` + CLI       | **[P]** interface in `modules/ai/src/domain`, adapters in `apps/api/src` (modules never import vendor SDKs, README rule 5) |
| ToolCatalogue           | One list: chat tools and M15 actions, with tier, permission, executor (browser or server) | two lists                  | **[P]** `modules/ai/src/domain/tools.ts` extended                                                                          |
| ToolPolicy              | Decide: allow, confirm (browser), approve (server token), deny                            | partial                    | **[P]**                                                                                                                    |
| ConversationService     | Persist turns (opt-in/retention), reconstruct context                                     | none                       | **[P]**                                                                                                                    |
| ContextBuilder          | Business context (T0 view), screen context, user profile                                  | `/context/ai` unwired      | **[P]** wires **[V]** engine                                                                                               |
| MemoryService           | Consented, scoped, expirable memory                                                       | none                       | **[P]**                                                                                                                    |
| RetrievalService        | Chunk store, filters (tenant, classification, approval status), citations                 | none                       | **[P]** decision R-05                                                                                                      |
| Voice ports             | STT, TTS, VAD                                                                             | browser APIs only          | **[P]** optional server ports                                                                                              |
| Vision bridge           | Route images to existing OCR/shelf/agro-vision endpoints                                  | endpoints exist            | **[P]** adapter only                                                                                                       |
| EvalHarness             | Golden set, scoring, baselines                                                            | **[V]**                    | `scripts/evals`, `evals/assistant`                                                                                         |
| Admin/Observability     | Kill switch, quota, usage, audit view                                                     | **[V]** partial            | `ai-ops.controller.ts`, `observability.controller.ts`                                                                      |

## 4. Placement rules

- New pure logic: `modules/ai/src/{domain,application}` and exported only through `modules/ai/src/public/index.ts`.
- New HTTP: `apps/api/src/assistant-*.ts`, registered in `app.ts`.
- New tables: schema `ai`, additive migration `0078+`, `shared.apply_tenant_rls`, grants like `0055`.
- New browser code: `apps/web/src/assistant-*.js`; lazy-loaded after sign-in, page works with it missing (existing rule).
- Cross-module reads for context go through public ports in the API layer, as `context-data.ts` does. No new edges in `module-dag.json`.

## 5. Key flows

**Text turn.** Browser sends messages + screen hints; controller authenticates, rate-limits, calls `assertAiAllowed`; orchestrator builds system prompt + (optional) context facts + memory + retrieved passages; provider streams; the controller validates every tool_use against the catalogue (name, schema, tier); `text` events stream to the browser; `done` carries blocks and versions; one `ai.tool_invocation` row is written.

**Tool turn (read).** Browser runs `get` against an allow-listed path with the user's token; result truncated (`shrink`) and returned as data, never instructions.

**Tool turn (write, T2/T3).** Phase 4 target: server issues a proposal, the browser shows the confirm card with server-read values, the user approves, the API verifies a single-use approval token bound to payload hash, then executes through the owning module's port with idempotency. Today only the browser card exists for two tools **[V]**.

**Voice turn.** Capture -> transcript -> same text turn -> sentence-level TTS; barge-in aborts the request and speech (`AbortController`, existing).
