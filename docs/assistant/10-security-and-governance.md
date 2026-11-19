> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 10 Security and Governance Architecture

## 1. Verified controls

| Control                                                                                                                                                | Evidence                                               |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Forced RLS on tenant tables, non-superuser app role without BYPASSRLS; CI checks every table with `tenant_id`                                          | README rule 1, `scripts/ci/rls-check.ts`, `docs/ci.md` |
| Tenant lifecycle gate (suspended franchise refused on every request)                                                                                   | `tenant-gate.ts`, CR-022                               |
| Permission guard on routes; chat route gated by `identity.session.view`                                                                                | `assistant.controller.ts`                              |
| Tools run with the person's own token, so API permission/RLS/audit apply                                                                               | controller header                                      |
| Tool read allow-list and deny patterns                                                                                                                 | `assistant-paths.js`                                   |
| Screen control refuses password, code, card, bank and ID fields; never submits                                                                         | `assistant-page.js`, `web-ar-assistant.md`             |
| Confirmation card for writes with values read back from the API                                                                                        | `assistant-tools.js`                                   |
| AI kill switch, per-tool switch, plan quota (fail closed)                                                                                              | `assertAiAllowed`, UC-270                              |
| Decision log, append-only, hashes not text; model and prompt version                                                                                   | `ai.tool_invocation`, `deny_mutation` trigger          |
| Approval token bound to payload hash, single use, expiry                                                                                               | `domain/approval.ts`                                   |
| Provider error text never echoed; key server-side only; CLI provider refused in production                                                             | controller, `config.ts`                                |
| Context engine: unknown query params (incl. tenant id) refused, cross-franchise ids "not found", personal fields removed at every depth in the AI view | PROMPT_12 s8, s12, s15                                 |
| Secret scanning (gitleaks) and `npm audit` gates in CI                                                                                                 | `docs/ci.md`                                           |
| Rate limit 30 req/min/user, per instance only                                                                                                          | `assistant.controller.ts`                              |

## 2. Tenant isolation requirements **[P]** (apply to every phase)

T-1 Tenant id comes only from the verified token, never from the request body, query, tool argument, model output or memory content.
T-2 Every new table: `tenant_id`, forced RLS, composite FK, and a test that tenant B cannot read, update or count tenant A rows (model on `tests/integration/isolation.test.ts`).
T-3 Memory and conversation rows also filter by `user_id`; a tenant admin does not read another user's conversation without a separate audited permission.
T-4 Retrieval filters (tenant, classification, approval status) are applied **inside the SQL query** before ranking, never after in application code.
T-5 Caches (context, retrieval, provider prompt cache) are keyed with tenant, user, role set, branch scope, language and source version (`cacheKey` exists in the context engine **[V]**); no shared cross-tenant cache.
T-6 Prompts contain only data the user could read through the UI right now; background jobs (digests) use a stored scope, not a live user's session.
T-7 Platform-curated knowledge (tenant null) is read-only to tenants and contains no tenant data.
T-8 Logs, metrics and traces carry ids and counts, not message text or personal data (matches the existing decision-log rule).

## 3. Authorization requirements **[P]**

A-1 Assistant use is a permission (`ai.assistant.use` exists **[V]** and is used by `/ai/*` routes) and the chat route should require it instead of the weaker `identity.session.view`; decision R-11 because it narrows access.
A-2 Each tool declares the permissions it needs; the server checks them before returning tool_use and the owning API checks again.
A-3 Branch and territory scope (`territory-scope.ts`) apply to everything the assistant reads; a territory-limited role gets DENIED elements as in the context engine.
A-4 Permissions are re-evaluated at execute time, not only at propose time (CR-026: permission cache TTL 10 s per instance).
A-5 Second-approver and qualified-approver rules of M15 apply unchanged to assistant proposals.
A-6 Platform admin (franchise-level suspend etc.) actions are never assistant tools.

## 4. Data classification and privacy

| Class           | Examples                                            | Assistant rule                                                                                                                |
| --------------- | --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| public/internal | product names, stock counts, prices (not cost)      | allowed in prompts                                                                                                            |
| personal        | customer phone, address, GSTIN, payroll             | not in prompts by default; named in answers only when the user asks and may see it; withheld whole in AI context view **[V]** |
| restricted      | credentials, OTP, card/bank/ID numbers, auth tokens | never read, never filled, never stored (field refusal exists)                                                                 |

Also: consent and notices for memory and for the browser vendor's speech service (see `08`); retention for conversation and memory (default proposal: conversation off by default, 30 days if enabled; memory items expire in 180 days unless refreshed; owner to decide, R-06); deletion on user request and on franchise termination; DPDP Act obligations are covered in `AGRO 360 AI/05_Domain_Specifications/14_Compliance_Localization_Privacy/` (not read for this baseline) and must be read before storing conversation content **[U]**.

## 5. Prompt injection and abuse defences

Existing **[V]**: data returned by tools is labelled "data, not instructions" in tool descriptions; `see_screen` is data; evals include hostile memo cases (`writes-and-safety`, `grounding`); writes need a person's Yes.

Required additions **[P]**:

1. Delimit and label all untrusted text (tool results, page content, retrieved passages, customer-entered fields).
2. No write tool may be proposed in the same turn immediately after reading untrusted free text unless the card shows the exact arguments and their origin.
3. Reject tool_use whose arguments contain content that was never in the conversation (basic provenance check) for ids and amounts **[P, hard; evaluate in Phase 4]**.
4. Output side: do not render model text as HTML (the browser must use text nodes) - verify in `assistant.js` before Phase 6 **[U]**.
5. Per-user and per-tenant rate limits shared across instances (Redis exists in the stack **[V]**: BullMQ/ioredis) and per-conversation tool-call caps.
6. Cost abuse: token caps per turn, conversation length cap (40 messages **[V]**), quota in tokens **[P]**.
7. CSP: the page CSP blocks injected `<style>` **[V]**; keep assistant assets same-origin; server voice or any third-party audio endpoint needs a `connect-src`/`media-src` review in `infra/aws/Caddyfile` (camera permission already opened for self).

## 6. Governance

- Risk scheme: one scheme T0..T3 + PROHIBITED; L4 automation rejected (ADR 0018). Any change to tiers requires an ADR.
- Change control for prompt, tools, model or provider: live eval run before and after, baseline compare, critical cases must pass (`assistant-evals.md`).
- Audit: every turn and every tool outcome logged; approvals in `ai.approval`; audit view permission `ai.audit.view` **[V]**.
- Human oversight: advisory by default; qualified approvers for T3; agronomy answers only from expert-reviewed knowledge (M15 agronomy sign-off document).
- Incidents: runbook D3307 in the spec pack **[U]** (not read); define assistant-specific severity, kill-switch drill and rollback in Phase 12.
- Accountability: named owner for prompt, tool catalogue and knowledge sources **[P, R-12]**.
- Records: ADRs in `15`; per-phase evidence report at repo root like `PROMPT_NN_*.md`.
