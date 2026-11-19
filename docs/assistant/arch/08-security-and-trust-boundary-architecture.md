# 08 Security and Trust Boundary Architecture

Status: **PROPOSED architecture, Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

## 1. Trust boundaries

| Boundary                               | Crosses                                                           | Trust                                                                   | Controls                                                                                                          |
| -------------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| User to Assistant                      | Person's words, voice, clicks                                     | Untrusted input; person is the authority only for their own permissions | Validation, size limits, no secrets accepted into memory                                                          |
| Assistant to Model (reasoning service) | Prompts, context, tool definitions out; text and tool requests in | External and untrusted; model output is **never** authorization         | Minimised, classified context; data labelled as data; output validated against catalogue; provider text not shown |
| Assistant to Tool registry             | Tool name and arguments                                           | Registry is trusted code; arguments are untrusted                       | Schema validation, permission and scope check, tier decision, caps                                                |
| Tool registry to Business services     | Calls through owner interfaces                                    | Business services are authoritative and enforce their own rules         | Person's authority, idempotency key, no direct writes                                                             |
| Business services to Database          | Module-owned access                                               | Database enforces RLS and ledger rules                                  | Existing forced RLS, append-only triggers                                                                         |
| Assistant to External provider         | Reasoning, vision, speech where used                              | Third party; data leaves platform                                       | Notice and consent (PD-09), minimisation, zero or approved retention terms [U], per-feature switch                |
| Assistant to Third-party integrations  | Connectors via M16                                                | Governed by connector framework                                         | Manifest, rate limit, idempotency; no credentials visible to assistant                                            |
| Browser to Server                      | HTTP with the person's token                                      | Browser is untrusted for authority; trusted only as the person's UI     | Server re-checks everything; tenant from token                                                                    |

**Rule: model-generated instructions are never treated as authorization.** A tool request from the model is a suggestion; authorization comes only from the verified session, permission and scope checks, tier policy and, where required, a person's confirmation and an approval bound to the exact payload.

## 2. Controls by topic

| Topic                       | Architecture control                                                                                                                     | Existing [V] / New [P]                          |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Authentication              | Verified token on every request; token expiry required and capped                                                                        | V (`packages/auth`)                             |
| Role-based authorization    | Permission per route; default-deny coverage test                                                                                         | V (`m02-permission-coverage.test.ts`)           |
| Tenant isolation            | Tenant from token; forced RLS; franchise status gate                                                                                     | V                                               |
| Branch-level access         | Scope applied per endpoint and in context                                                                                                | V per endpoint; single enforcement point is [U] |
| Tool-level authorization    | Catalogue declares permissions; policy engine checks at proposal and execution                                                           | P                                               |
| Sensitive data access       | Classification (public, internal, personal, restricted); personal withheld from model-visible context by default                         | V for context view; P for all tools             |
| Conversation privacy        | History off by default; per user; deletion                                                                                               | P                                               |
| Memory privacy              | Opt-in, expiry, view, delete, restricted content refused                                                                                 | P                                               |
| Prompt injection protection | Untrusted-data labelling; no write chained after untrusted read without argument and origin display; injection evals; hostile-text tests | Partly V (evals), P (structural)                |
| Tool invocation protection  | Catalogue check on the server before a tool request leaves the server; caps; schema validation on the server                             | P (today names only on server)                  |
| User confirmation           | Card with system-read values; tap required                                                                                               | V for two writes in browser; P server-side      |
| Human approval              | Tier-based approval token, second and qualified approver                                                                                 | V (registry), P (chat)                          |
| Audit trails                | One record per turn and tool outcome, append-only                                                                                        | V                                               |
| Data retention              | Per data class, owner-decided                                                                                                            | V for documents and photos; P for the rest      |
| Session expiration          | Token lifetime cap; assistant session expires pending proposals                                                                          | V token; P proposals                            |
| Output safety               | All output inert text; assistant never emits executable content                                                                          | P (unverified today)                            |
| Cost and abuse              | Quota, per-user limits, caps                                                                                                             | V partial                                       |

## 3. Threats considered

Prompt injection through records, documents, images, retrieved text and screen content; confused-deputy (model asks a tool to act beyond the person's intent); replay and tamper of approvals; cross-tenant leakage through caches, memory or retrieval; excessive data sent to external services; voice misrecognition changing amounts; stale authorization; denial of wallet through repeated calls; exposure of secrets through screen capture. Each maps to a control above and to a verification in `17`.
