# 02 Target Architecture and Interaction Flows

Status: **PLANNING, Prompt 11. Documentation only: no source, test, dependency, schema, migration, workflow or configuration was changed. Nothing is approved by this document; owner decisions are listed in `09`.** Baseline AST-BL-001 version 1.1.0 is preserved. Scope: AGRO 360 AI only; School, Pharma Store and Hotel Management are excluded.

## Principle

Text and voice are two ways to produce the same thing: one message into one turn pipeline. The browser owns the mode; the server stays channel-agnostic (API-A2 unchanged). Everything the server decides (permission, tenant, quota, tool review, audit) is the same for both modes.

## Layers

| Layer                         | Responsibility                                                                                                                       | Existing home                                  |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------- |
| Interaction model (new, pure) | States, transitions, single submit path, input source tag                                                                            | new pure module beside `assistant-session.js`  |
| Language layer                | Detect, normalise, choose reply language                                                                                             | `assistant-nlu.js`, `voice.ts`, `i18n.js`      |
| Voice adapters                | Recognition and speech output through the browser-native capability (D-I04 approved baseline; no new provider, no server-side audio) | `assistant.js`, `assistant-audio.js`           |
| Session model                 | Lifecycle, hints expiry, pending confirmations                                                                                       | `assistant-session.js` (unconnected)           |
| Turn pipeline (server)        | Limit, validate, guard, reason, review tools, record                                                                                 | `assistant-orchestrator.ts`                    |
| Tool boundary                 | Browser tools with the person's token; control level table                                                                           | `assistant-tools.js`, `assistant-catalogue.ts` |

## Flow A: typed turn

1. Person types and submits. 2. Interaction model: composing to thinking. 3. Browser sends the conversation (API-A2). 4. Server: rate limit, validation, guard, reasoning, tool review, one decision row. 5. Answer streams back; the final answer replaces the preview. 6. Tool requests run in the browser under the control level table (WP-I12). 7. State returns to idle.

## Flow B: spoken turn

1. Person taps the microphone (disclosure acknowledged, WP-I13). 2. Recognition in the chosen language (WP-I03, WP-I04). 3. Recognised text is normalised (digits, number words, units; WP-I05). 4. Any amount, quantity or name is read back and shown (WP-I06); nothing is used before the person confirms. 5. From here the turn is identical to Flow A. 6. Reply is spoken if read-aloud is on.

## Flow C: action with mixed autonomy

| Class                         | Examples today                                                                     | Control (D-I01 APPROVED)                                                                                                                                                   |
| ----------------------------- | ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A read, navigate, screen-only | get, navigate, find_screen, set_theme                                              | automatic when the person is authorised (as today)                                                                                                                         |
| B prepare or draft            | none in chat today (requisition and purchase-return drafts are planned in WP-T13b) | automatic; a draft is shown for review, is not posted and has no effect on ledgers, stock, balances, payments or approvals                                                 |
| C execute (business write)    | add_customer, record_payment                                                       | confirmation card always; explicit confirmation for financial, approval and irreversible actions; server-side approval when WP-T3b exists; never by a typed or spoken word |
| D prohibited                  | none offered                                                                       | refused                                                                                                                                                                    |

Current behaviour (verified in code, see `13`): a typed or spoken yes, and even phrases that contain a negation such as "nahi karo", execute a pending action today. That is a discrepancy with this flow and is corrected first by WP-I17.

Confirmation steps for a class C action: (1) authorization is checked and the card is built from system values; (2) the person taps or activates the confirm control (explicit confirmation adds the read-back and no default focus); (3) authorization is checked again and the approval is verified; (4) the action runs once with an idempotency key; (5) the result is read back and verified before success is reported; (6) cancel, panel close or session expiry at any earlier point means nothing runs and a new proposal is needed.

## Flow G: speech processing boundary (D-I04)

1. The browser-native recognition object listens after a person tap and returns text; only the recognised text reaches the platform server (verified in code: `/assistant/chat` receives text; `voice.ts` states audio never reaches the server).
2. What the browser or its vendor does with the audio (local or remote processing, transmission, retention) is NOT established by the repository. The code itself shows an error text "Voice input needs an internet connection", which suggests a network is involved in the browsers it was written for, but this is not verified and no local-only claim is made.
3. Speech output uses the browser-native synthesis object; text is spoken on the device and nothing is sent to the server for it.
4. No provider abstraction, server audio endpoint or audio storage is added; any such change needs separate owner approval and a change request.
5. Anything that depends on unverified vendor behaviour (first-use wording about where speech goes, hands-free listening, wake phrase, per-language voice quality statements) stays gated (see `06`, gate conditions).

## Flow F: language handling (D-I02)

1. The person's language setting and the language of the message are known (setting through the existing language setting or the `set_language` tool; identification among English, Hindi, Marathi and Hinglish per message, FR-LNG-01).
2. Committed language or Hinglish: the turn proceeds normally; the reply is in the chosen language, otherwise the language used last (FR-CNV-10, verified before it is relied on: no automatic switching is assumed).
3. Language not committed: the assistant says in plain words that assistant-quality support is not available for it, replies in English and offers English, Hindi or Marathi; typed text is kept and the interface stays in the person's language (FR-LNG-05).
4. Voice: recognition uses the selected language; if the recognised text appears to be in another language the person sees a short notice with an offer to switch; nothing switches automatically; typing is always available.
5. Confirmation cards and safety messages use the application's existing localisation where present, otherwise English, and are fixed text (never model-written), so language cannot weaken them.

## Flow D: interruption and failure

Tap or speech start cancels speech, aborts the request, drops any late answer and any tool call of the cancelled turn (WP-I08). Any voice failure shows a fixed notice and enables typing with the typed text and conversation kept (WP-I09). Pending confirmations are never confirmed by a failure.

## Flow E: session

Option C (approved): the conversation is kept when the panel closes; pending confirmations are cancelled on close; screen hints drop on navigation; the session ends on sign-out or change of person. D-I03 (approved): a session idle for more than 30 minutes expires. Expiry only ends the session and cancels pending confirmations; it never executes, approves or retries an interrupted action, and it is separate from request, voice and execution timeouts. WP-F4 stays unconnected until WP-I07 is explicitly authorised.

## Compatibility with the frozen architecture

ADR-AR-01 (one path), ADR-AR-02 (orchestration in the API layer), ADR-AR-04 (model output is never authorization), ADR-AR-07 option A, ADR-AR-12 (voice as adapters): preserved, with the speech processing location settled by D-I04 as the browser-native baseline; where the browser or its vendor processes audio is not verified (see `06`, V3). No new component, deployable or store is introduced.
