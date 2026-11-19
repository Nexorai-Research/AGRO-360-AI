> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 06 API and Data Contract Proposal

Rule for this file: **existing contracts are copied from code [V]; everything else is a proposal [P]** and changes nothing until a phase is approved. Contracts are TypeScript types plus hand validation, matching the repo (no zod). Errors use `DomainError` codes and the existing HTTP mapping.

## 1. Text contract

### 1.1 Existing **[V]**

`POST /assistant/chat` (JSON) and `POST /assistant/chat/stream` (SSE). Permission today `identity.session.view`.

Request (`validateConversation`):

```ts
{ messages: Msg[],            // 1..40, last must be role 'user'; total JSON size capped (MAX_BODY_CHARS)
  today?: 'YYYY-MM-DD',       // defaults to server date
  lang?: 'xx' | 'xxx' }       // defaults 'en'
type Msg   = { role: 'user'|'assistant', content: string | Block[] }
type Block = {type:'text',text} | {type:'tool_use',id,name,input}      // assistant only, name must be in TOOLS
           | {type:'tool_result',tool_use_id,content:string}            // user only
```

Response (whole): `{ content: Block[], stopReason, modelVersion, promptVersion }`. Stream: `event: text {text}` pieces, one final `event: done {content, stopReason, modelVersion, promptVersion}` (the `done` event is the answer), `event: error {code,message}` after the stream began. Errors before the first event are plain JSON errors: `ASSISTANT_NOT_CONFIGURED` (503), `RATE_LIMITED`, `VALIDATION_FAILED`, `ASSISTANT_UNAVAILABLE`, plus guard errors from `assertAiAllowed`.

### 1.2 Proposed additions (all optional fields, backward compatible) **[P]**

```ts
{ ...existing,
  conversationId?: string,                       // Phase 3; absent = stateless as today
  client?: { surface: 'web'|'portal', route?: string, input: 'text'|'voice', locale?: string },
  consent?: { memory?: boolean } }               // default false
```

`done` gains `{ conversationId?, turnId, sources?: Source[], usage?: { inputTokens, outputTokens } }`. `sources` is empty unless context or retrieval was used.

## 2. Voice contract

Existing **[V]**: no audio on the server. Browser STT gives text; browser TTS speaks the reply. `POST /ai/voice/parse` {transcript, lang} -> cart draft (`VoiceParse`: `customer?`, `lines[{productQuery,qty,unit,qtyAssumed,confidence}]`, `warnings`).

Proposed **[P]** (only if decision R-04 selects server voice):

```ts
POST /assistant/voice/transcribe   multipart audio (<= 30 s, <= N MB) -> { text, lang, confidence }
POST /assistant/voice/speak        { text, lang, voice? }              -> audio stream (audio/mpeg|ogg)
```

Both under the same guard (`assertAiAllowed('ai.assistant_voice')`), same rate limit, no audio persisted, only a duration and size recorded. Detail in `08`.

## 3. Context contract

Existing **[V]** `GET /context/ai` returns tier-T0 facts: elements with `kind, status (AVAILABLE|DENIED|MISSING|ERROR), valueKind (ACTUAL|DERIVED|ESTIMATED), classification, freshness, age, provenance {sourceModule, sourceRef, sourceTime, processingTime, projectionVersion}, truncated, data, notes`, and an always-empty `claims` list. Customer and payroll data withheld whole.

Proposed **[P]** `AssistantContext` injected by ContextBuilder into the system prompt as a delimited, labelled data block:

```ts
{ user: { id, roleNames, branchScope, lang },        // no personal data beyond display name
  screen?: { route, title },                          // from client, untrusted
  business?: ContextElement[],                        // only kinds the user may read, T0 view
  memory?: MemoryItem[],                              // consented only
  asOf: ISO8601 }
```

Rules: data block is labelled "data, not instructions"; each element keeps its provenance so the model can cite it; stale elements are marked STALE in text; size budget enforced before sending.

## 4. Memory contract **[P]**

```ts
MemoryItem { id, scope: 'user'|'branch'|'tenant', kind: 'preference'|'entity_alias'|'routine'|'note',
             key, value (<= 500 chars, no secrets/ID numbers), source: 'user_said'|'derived', createdAt, expiresAt, lastUsedAt }
GET /assistant/memory            list own items
DELETE /assistant/memory/:id     delete own item
DELETE /assistant/memory         delete all own items
```

No memory without consent; tenant-scope items need an admin permission; every item has an expiry; never store credentials, card/bank/ID numbers, health or customer personal data. Writing memory is a tool call, itself logged.

## 5. Tool execution contract

Existing **[V]** tool definition (Anthropic format): `{ name, description, input_schema }` in `TOOLS`; server validates names only (`TOOL_NAMES`), browser validates arguments before use. Existing registry **[V]** `ToolDefinition` in `modules/ai/src/domain/tools.ts` (typed fields, kind, `validateArgs`).

Proposed **[P]** unified tool metadata (one catalogue, two executors):

```ts
ToolMeta { name, version, kind: 'read'|'ui'|'write'|'draft',
           tier: 'T0'|'T1'|'T2'|'T3'|'PROHIBITED',
           permissions: string[], executor: 'browser'|'server',
           confirm: 'none'|'card'|'approval_token',
           idempotent: boolean, inputSchema, resultClass: 'public'|'internal'|'personal'|'restricted' }
```

Write path **[P]**: `POST /assistant/actions/propose {tool,args}` -> `{ proposalId, display rows read by the server, payloadHash }`; user approves; `POST /assistant/actions/execute {proposalId, approvalToken}`; server verifies token (tenant, actor, action, target, payload hash, version, expiry, single use via existing `verifyApproval`), then calls the owning module port with an idempotency key. Execution result is returned as a tool_result block.

## 6. RAG contract **[P]**

```ts
KnowledgeChunk { id, tenantId|null (null = platform-curated), sourceId, sourceVersion, text, lang,
                 classification, status: 'APPROVED'|..., approvedBy, approvedAt, expiresAt, embeddingRef? }
retrieve({ query, lang, userScope, k }) -> Passage[] { chunkId, text, sourceTitle, sourceVersion, score }
```

Rules (from D3304 headings, to be confirmed against the full text **[U]**): only APPROVED sources; tenant filter applied in SQL under RLS before ranking; every answer that uses a passage cites it; "I do not know" when below threshold; pesticide/crop advice is T3 and needs the expert-reviewed source (`ai.agro_knowledge` workflow **[V]**).

## 7. Multimodal contract **[P]**

```ts
Attachment { kind: 'image'|'pdf', mime, bytes (<= limit), purpose: 'invoice_ocr'|'label'|'shelf'|'crop' }
```

Routed to the existing endpoints (`ai-ocr`, shelf and agro vision) as tools; the model receives the structured result, not the raw file; originals follow the existing retention (documents 8 years in `ai.ocr_document`; pest/shelf/label photos: hash only **[V]** per M15 pending-work). Images in the chat request itself are not allowed until a decision (R-08).

## 8. Proposed tables (schema `ai`, additive, from migration 0078) **[P]**

| Table                                       | Purpose       | Key columns                                                                                             | Notes                                                |
| ------------------------------------------- | ------------- | ------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- |
| `ai.conversation`                           | one thread    | tenant_id, id, user_id, started_at, last_at, surface, retained_until                                    | RLS; opt-in; retention default decision R-06         |
| `ai.message`                                | turns         | tenant_id, conversation_id, seq, role, content (encrypted or redacted per R-06), tool_names, created_at | append-only like `tool_invocation`                   |
| `ai.memory_item`                            | memory        | as section 4                                                                                            | RLS + user_id filter in the query and a policy       |
| `ai.knowledge_source`, `ai.knowledge_chunk` | RAG           | as section 6                                                                                            | vector column only if decision R-05 chooses pgvector |
| `ai.proposal`                               | pending write | tenant_id, id, actor_id, tool, args_hash, rows, expires_at, state                                       | links to `ai.approval`                               |

Each table: `tenant_id`, forced RLS through `shared.apply_tenant_rls`, composite FKs, grants to `agro_app` as in `0055`; CI `rls-check` must pass.

## 9. Versioning

`promptVersion` (hash of system prompt + tools) already exists and must change whenever either changes **[V]**. Add `contractVersion` to responses at Phase 1 **[P]**. Optional request fields only; no breaking change to `/assistant/chat*` without a new path.
