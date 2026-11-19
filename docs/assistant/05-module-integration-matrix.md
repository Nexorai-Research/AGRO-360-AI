> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 05 Module Integration Matrix

"Verified" means the file or route was seen in the repository, not that it was run. Port names marked (R) were taken from the PROMPT_12 report and `context-ownership.md` and **were not re-opened in each module's `public/index.ts`**; confirm before Phase 5 **[U]**.

## 1. Integration boundaries

| Boundary          | Rule                                                                    | Source                                   |
| ----------------- | ----------------------------------------------------------------------- | ---------------------------------------- |
| Module to module  | only `#alias` public ports, only DAG edges                              | `module-dag.json`, `boundaries.test.ts`  |
| M15               | imports no module; API layer feeds it plain data                        | ADR 0018                                 |
| Browser to API    | the person's own token; no service token for the assistant              | `assistant.controller.ts` header         |
| API to model      | server only, key in env, never in browser                               | `config.ts`                              |
| Vendor SDKs       | none in modules; the Anthropic call is a plain `fetch` in the API layer | README rule 5, `assistant.controller.ts` |
| Outbound messages | via M14 port/queue (mock sender only today)                             | README                                   |
| External systems  | via M16 connector framework (`callConnector`, sandbox)                  | ADR 0021                                 |

## 2. Reusable capabilities

| Need                                                               | Existing capability **[V]**                                                                                   | Reuse note                                                                                     |
| ------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Auth, tenant, permissions                                          | `packages/auth`, `TenantGate`, `access-resolver.ts`, `@RequirePermission`, `withTenant`                       | reuse as is                                                                                    |
| AI on/off, quota                                                   | `assertAiAllowed`, `ai.setting`, plan limit `limit.ai_quota_units`                                            | reuse; add assistant sub-switches as `ai.setting` keys                                         |
| Decision log                                                       | `logInvocation`, `ai.tool_invocation`, `payloadHash`                                                          | extend with sources/tool names (columns exist: `summary`, hashes)                              |
| Risk tiers, approval token                                         | `TIERS`, `issueApproval`, `verifyApproval`, `ai.approval`                                                     | reuse for server-side write approval                                                           |
| Typed tool registry                                                | `ToolRegistry`, `validateArgs`, `validateDefinition`                                                          | unify with chat `TOOLS`                                                                        |
| Action registry                                                    | `ACTIONS` (7: reorder, price, discount, transfer, return, voucher, message), `actions.ts`                     | expose as assistant tools                                                                      |
| Business context                                                   | `GET /context/*`, `context-data.ts`, `context-projection.ts`, `reporting.context_projection`                  | `GET /context/ai` is the T0 view; feed ContextBuilder                                          |
| Search                                                             | `GET /ai/search/products` (multilingual, deterministic), invoice search `/ai/invoices/search`                 | tool: reuse, do not re-implement                                                               |
| Forecast, reorder, expiry, credit risk, churn, collection priority | `/ai/forecast/*`, `/ai/stock/expiry-risk`, `/ai/customers/*`                                                  | already reachable via `get`                                                                    |
| Voice to cart                                                      | `POST /ai/voice/parse` + `voice.ts` (pure)                                                                    | keep; text transcript only                                                                     |
| Vision                                                             | `ai-ocr.controller.ts`, `shelf-vision.ts`, `agro-vision.ts`, `vision-provider.ts`, `VISION_PROVIDER`          | expose via tool; images never stored beyond hash for pest/shelf/label (M15 pending-work notes) |
| Agronomy knowledge                                                 | `ai.agro_knowledge.*` permissions, `agro.ts`, import template `docs/modules/m15-agronomy-import-template.csv` | expert-reviewed source for RAG; sign-off doc `M15-agronomy-signoff.md`                         |
| Notifications, digests                                             | `ai.notification`, `digest.ts`, M14 port                                                                      | proactive phase                                                                                |
| Jobs                                                               | in-process `scheduler.ts`, `ai-jobs.ts`, `ai.job_run`                                                         | run memory expiry, projection etc. here                                                        |
| Observability                                                      | `packages/observability`, OTEL (Jaeger in dev), `metrics.ts`, `telemetry.ts`, `error-sink.ts`                 | add assistant spans/metrics                                                                    |
| i18n                                                               | 23 languages, `i18n.js`, `languages.ts` in kernel                                                             | reuse language codes                                                                           |
| Offline                                                            | encrypted journal, service worker policy                                                                      | assistant must not cache tool results offline **[P]** rule                                     |
| Evals                                                              | `scripts/evals/*`, `evals/assistant/*`, `tests/unit/assistant-eval.test.ts`                                   | extend, do not fork                                                                            |

## 3. Module by module (assistant read/write surface)

| Module          | Reads the assistant needs         | Writes the assistant may propose     | Notes                                                |
| --------------- | --------------------------------- | ------------------------------------ | ---------------------------------------------------- |
| M01 platform    | plan entitlements (quota)         | none                                 | via `loadEntitlements` **[V]** per M15-status UC-270 |
| M02 identity    | own permissions (`/me`), sessions | none                                 | chat permission today `identity.session.view`        |
| M03 org         | branches, warehouses              | none                                 | `/branches`, `/warehouses`                           |
| M04 catalogue   | products, prices                  | price revision draft (T2/T3)         | via action registry                                  |
| M05 inventory   | stock, batches, expiry            | transfer draft, reorder              |                                                      |
| M06 procurement | POs, payables aging               | requisition / purchase-return drafts | drafts only, never posted                            |
| M07 sales       | invoices, registers               | none initially                       | POS billing by assistant is **[P]** and high risk    |
| M08 customer    | customers, 360, ledger            | `add_customer` (exists)              | PII: masking rules apply                             |
| M09 credit      | receipts, aging, collections      | `record_payment` (exists)            | financial; keep T3 policy decision (R-07)            |
| M10 finance     | cash position, GL reads           | journal voucher draft                | accountant types the entry                           |
| M11 compliance  | alerts, tax summary               | none                                 |                                                      |
| M12 hr          | payroll outlook (R)               | none                                 | personal data withheld whole in AI view              |
| M13 reporting   | governed reports, context         | none                                 | the context engine lives here                        |
| M14 comms       | delivery summary (R)              | message draft                        | mock sender only                                     |
| M15 ai          | everything above                  | all AI actions                       | governance home                                      |
| M16 integration | feeds, connectors                 | none                                 | sandbox only                                         |

## 4. Missing integrations (verified absent)

| Missing                                        | Evidence                                           | Needed for               |
| ---------------------------------------------- | -------------------------------------------------- | ------------------------ |
| Context engine to assistant                    | PROMPT_12 s13                                      | AS-F-03                  |
| Server-side conversation store                 | no table                                           | AS-F-06                  |
| Memory store                                   | no table                                           | AS-F-07                  |
| Retrieval/vector store                         | no pgvector, `services/ai` placeholder             | AS-F-08                  |
| Server STT/TTS                                 | no route                                           | optional AS-F-02 upgrade |
| Purchase-order and goods-receipt context ports | PROMPT_12 s19                                      | richer answers           |
| Assistant calls to M15 action registry         | actions have their own controller                  | AS-F-05                  |
| Multi-instance rate limit/cache                | `Map` in controller; README "not production-grade" | AS-N-06                  |

## 5. Do-not-duplicate list

Do not add: another chat endpoint, another tool registry, another approval token, another decision log, another rate limiter, another product search, another context aggregator, another voice parser, another OCR path, another eval runner.
