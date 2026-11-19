> **SUPERSEDED** by the Prompt 00 to Prompt 05 sets (`baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `contracts/`). Kept for history only; where it recommends a technology that recommendation is withdrawn. See `README.md` and `decisions/README.md`.

# 03 Product Requirements

Vision (from the brief): a Siri/JARVIS-like business assistant inside AGRO 360 AI. Status of this document: **[P]**, derived from the brief, the existing assistant and M15 specs. Owner sign-off needed.

## 1. Users

Shop owner/franchise admin, branch manager, cashier, field officer (territory-scoped), accountant, purchase/stock staff, and later farmers via the portal (`apps/web/portal.html`, **[U]** whether in scope). Languages: English, Hindi, Marathi, Hinglish first; the UI has 23 **[V]**.

## 2. Functional requirements

IDs: AS-F-nn. "Today" shows the verified baseline.

| ID      | Requirement                                                                                               | Today                                                                                                                               |
| ------- | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| AS-F-01 | Text chat with streamed answers, in the user's language                                                   | **[V]** exists (`/assistant/chat/stream`)                                                                                           |
| AS-F-02 | Voice in and out, hands-free flow, barge-in                                                               | **[V]** browser Web Speech + `speechSynthesis`, barge-in built, not measured on devices                                             |
| AS-F-03 | Answer business questions grounded in the tenant's own data, each number traceable to its source          | partial: `get` tool over allow-listed GET paths; context engine exists but unwired                                                  |
| AS-F-04 | Navigate and operate the UI (navigate, search, fill, highlight), never submit                             | **[V]**                                                                                                                             |
| AS-F-05 | Perform business actions by tool, with risk tier and human approval                                       | partial: two browser-confirmed writes; M15 action registry separate                                                                 |
| AS-F-06 | Conversation continuity across turns and sessions                                                         | partial: 8 turns in browser only                                                                                                    |
| AS-F-07 | User/tenant memory (preferences, frequent entities), consent-based, deletable                             | **[P]** none                                                                                                                        |
| AS-F-08 | Knowledge answers (agronomy, product advice, policies) via RAG with citations and expert-reviewed sources | **[P]** none; agronomy knowledge workflow exists (`ai.agro_knowledge.*`) but no retrieval layer **[U]**                             |
| AS-F-09 | Multimodal: photo of invoice/label/shelf/crop, camera                                                     | partial: OCR, label, shelf, pest vision endpoints exist (`ai-ocr`, `shelf-vision`, `agro-vision`); not reachable from the assistant |
| AS-F-10 | Proactive: digests, alerts, reminders surfaced by the assistant                                           | partial: `ai.notification`, digests exist; not surfaced in the assistant                                                            |
| AS-F-11 | Per-turn provenance: model, prompt version, tools, sources                                                | partial: `ai.tool_invocation` row per turn (no source list)                                                                         |
| AS-F-12 | Admin controls: kill switch, quota, per-tool switch, audit view                                           | **[V]** (`ai.setting`, `assertAiAllowed`)                                                                                           |
| AS-F-13 | Graceful degradation when the model or network is down                                                    | **[V]** rule-based fallback (`assistant-nlu.js`)                                                                                    |

## 3. Non-functional requirements

| ID      | Requirement                                                                                            | Target                                        | Basis                 |
| ------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------- | --------------------- |
| AS-N-01 | Tenant isolation on every read, write, memory and retrieval                                            | zero cross-tenant leakage in tests            | README rule 1         |
| AS-N-02 | The assistant can do nothing the signed-in person cannot do                                            | enforced by API, not prompt                   | existing design       |
| AS-N-03 | Voice turn latency, end of speech to first spoken word                                                 | < 2.5 s (existing target); to be measured     | `web-ar-assistant.md` |
| AS-N-04 | Text first-token latency                                                                               | **[U]** set after first measurement           | none exists           |
| AS-N-05 | No secrets or personal data in logs or model prompts beyond need                                       | classification rules in `10`                  | PROMPT_12 s12         |
| AS-N-06 | Cost control per tenant                                                                                | plan quota (`ai_quota_units`) + per-user rate | **[V]** quota exists  |
| AS-N-07 | Accessibility: reduce-motion, keyboard, captions for speech                                            | avatar already respects reduce-motion         | `web-ar-assistant.md` |
| AS-N-08 | Works at 2G/3G rural connectivity with offline fallback                                                | **[U]** field measurements needed             | PWA shell exists      |
| AS-N-09 | Quality gate: eval pass rate not worse than baseline by more than 3 points; critical cases always pass | **[V]** rule exists                           | `assistant-evals.md`  |

## 4. Non-goals (proposed)

- No autonomous execution of T2/T3 actions (ADR 0018 rejects L4 "bounded automation").
- No model self-modification, no cross-tenant learning or benchmarking (conflicts with RLS rule; ADR 0018 item 7).
- No new frontend framework, bundler or monorepo tool.
- No replacement of the existing assistant path.
- No real payment, bank, tax-filing or messaging side effects from the assistant until their providers are real (M14, M16 are mock/sandbox, README).

## 5. Out of scope until decided

Farmer-facing assistant on the portal, telephony/IVR/WhatsApp voice, wake word ("Hey Agro"), on-device models.
