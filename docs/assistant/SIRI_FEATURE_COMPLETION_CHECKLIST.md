# Siri Feature Discovery and Completion Checklist

## Agro 360 AI: Evidence-Based Assistant Feature Audit

| Field             | Value                                                                                                                       |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Document          | `docs/assistant/SIRI_FEATURE_COMPLETION_CHECKLIST.md`                                                                      |
| Type              | Audit report (read-only discovery). Nothing here is an approval or a design decision.                                       |
| Audit date        | 2026-11-28                                                                                                                  |
| Repository HEAD   | `3b9f0cc` (detached `HEAD`, working tree in an unfinished merge: `UU` on 4 files, 37 files staged by the user)              |
| Scope             | The in-app AI assistant ("Ask AI" panel) and everything it relies on: browser, API, AI module, governance, tests, evals, docs |
| Catalogue         | 15 categories (A to O), 204 checklist items                                                                                 |
| Method            | Source reading, targeted search, execution of database-free unit tests only                                                 |
| Business writes   | `ASSISTANT_ALLOW_CHAT_WRITES` verified OFF (section 15.3). Not changed.                                                     |
| Verdict           | **SIRI FEATURE AUDIT COMPLETE** (section 19)                                                                                |

---

## 1. Executive Summary

Agro 360 AI already has a working **text and voice business assistant**. It is not a Siri-class system yet. It is a browser chat panel. The panel opens with a click or Ctrl+J and takes typed or spoken requests. A server-side model chooses from 14 tools, and the browser runs each tool with the signed-in person's own token. Replies can be read aloud. This audit verified these parts in code:

- Tap-to-talk speech-to-text and text-to-speech through the browser's built-in Web Speech API, with live transcription, barge-in and listening/thinking/speaking states.
- An LLM turn orchestrator (`POST /assistant/chat`, `/assistant/chat/stream`). It has a per-person rate limit, the franchise kill switch, a tool switch, a monthly quota, a decision log that stores no conversation text, and a server-side review of every tool request (unknown, invalid, denied and blocked requests are refused).
- A rule-based multilingual command parser (English, Hindi, Marathi, Hinglish). It takes over when no AI key is set.
- Business reads for sales, stock, low stock, expiry, receivables and the M15 AI advice endpoints. Screen help covers navigation, see/fill/search/highlight (it never submits) and theme/language/header.
- A client-side confirmation model for the two business writes (`add_customer`, `record_payment`). A spoken or typed "yes", "haan" or "ok" never confirms. Only the card's Confirm control does.

The main gaps for a Siri-like assistant are:

1. **There is no server-side proposal or approval for business writes (WP-T3b) in this tree.** Owner decisions VF-01, VF-02 and VF-04 are still pending, so chat writes are switched off on the server (they fail closed).
2. **A confirmation defect in the `sign_out` tool.** It treats a cancelled or blocked confirmation as consent (finding SF-01, P0).
3. **The confirmation expiry and the session lifecycle are written and unit-tested but never wired** into the panel. Proposals never expire, and there is no context reset.
4. **The voice stack depends entirely on the browser.** It has no wake word, no continuous listening, no voice or rate selection, no streaming speech, and no measured latency, accent or noise quality.
5. **There is no speech privacy notice or audio policy.** FR-VOI-11 is an MVP requirement and is not built. Whether external speech processing is acceptable (PD-09, VF-03) is still undecided.
6. **Release readiness is low.** There is no CI workflow directory, the API-level assistant tests were not run in this audit, there are no browser or device tests, and the only eval baseline comes from the development CLI provider.

| Status          | Count   |
| --------------- | ------- |
| IMPLEMENTED     | 59      |
| PARTIAL         | 95      |
| DOCUMENTED_ONLY | 0       |
| PLANNED         | 6       |
| MISSING         | 25      |
| BLOCKED         | 6       |
| NOT_VERIFIED    | 12      |
| NOT_APPLICABLE  | 1       |
| **Total**       | **204** |

---

## 2. Audit Scope and Methodology

### 2.1 Scope

Inspected: repository layout, `README.md`, `docs/assistant/**` (200 Markdown files), `apps/api/src/assistant*.ts`, `apps/api/src/config.ts`, `apps/web/src/assistant*.js`, `apps/web/src/voice-capture.js`, `modules/ai/**` (voice parser, governance, digest), `apps/api/src/ai-insights.controller.ts`, `apps/api/src/ai-jobs.ts`, `modules/comms` public surface, `evals/assistant/**`, `tests/unit/assistant-*.test.ts`, `apps/api/test/assistant-*.test.ts`, `e2e/specs`, `.env.example`, `infra/*/compose.yml`, `package.json` scripts.

### 2.2 Evidence rules applied

- An item is **IMPLEMENTED** only when source code doing it was read. A README line, a spec, a function name, a test that was not run, or a module that exists but is not wired was never enough.
- A feature that is built at **platform level but is not reachable or used by the assistant** is PARTIAL, and the missing assistant integration is named.
- **PLANNED** is used only when a repository document explicitly schedules the item (for example `docs/assistant/prs/16-release-roadmap.md`).
- **BLOCKED** means the item needs a platform capability the web app cannot have, or an owner decision that is recorded as pending.
- Quality claims (accent, noise, natural voice, latency) are **NOT_VERIFIED** unless there is a measurement in the repository.

### 2.3 What was executed

| Action                                                                                                                       | Result                                                    |
| ---------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| `node --import ./scripts/dev/register.mjs --test tests/unit/assistant-*.test.ts tests/unit/ai-voice.test.ts` (no database) | **124 tests, 124 pass, 0 fail** (14 files, ~7.9 s)        |
| API assistant tests (`apps/api/test/assistant-*.test.ts`, 23 tests)                                                          | **Not executed.** They need a disposable PostgreSQL and the audit forbids database operations |
| Live eval run (`npm run eval:assistant:live`)                                                                                | **Not executed.** It needs a model, and the runner writes a report file |
| E2E (`e2e/run.mjs`)                                                                                                          | Not executed. No spec covers the assistant                |

### 2.4 Legend for tables

Path abbreviations: **W/** = `apps/web/src/`, **API/** = `apps/api/src/`, **AI/** = `modules/ai/src/`, **TU/** = `tests/unit/`, **TA/** = `apps/api/test/`, **DA/** = `docs/assistant/`.
Test markers: **U✔** = unit test run and passing in this audit. **A·** = API test exists but was not run in this audit. **EV** = eval case exists (its structure is checked by `TU/assistant-eval.test.ts`, but the model was not run). **—** = no automated test found.
Priority: **P0** foundation/security/core voice, **P1** core conversational and business assistant, **P2** personalization and proactive, **P3** platform-level. **—** = no work needed for the item as scoped.

---

## 3. Repository Architecture Overview

| Layer                   | Verified component                                                                                                                       |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Runtime                 | One npm package, Node ≥ 24, TypeScript by type stripping, NestJS API, framework-free browser JS, PostgreSQL with forced RLS, `node:test` |
| Assistant UI            | `W/assistant.js` (panel, voice, tool loop, confirmation cards), `W/assistant-avatar.js` (animated farmer, optional camera "AR")          |
| Voice                   | Browser `SpeechRecognition` / `speechSynthesis` only (`W/assistant.js:71-72`, `W/voice-capture.js`). No server speech service           |
| Understanding fallback  | `W/assistant-nlu.js` rule parser (EN/HI/MR/Hinglish); used when the model is not configured or not reachable (`W/assistant.js:619-640`)  |
| Tool execution          | `W/assistant-tools.js` in the browser, using the person's token; `get` limited by `W/assistant-paths.js`                                  |
| API edge                | `API/assistant.controller.ts`: `GET /assistant/capabilities`, `POST /assistant/chat`, `POST /assistant/chat/stream`                     |
| Orchestration           | `API/assistant-orchestrator.ts`: admit → validate → guard → reason → review → log                                                        |
| Reasoning adapters      | `API/assistant-reasoning.ts`: Anthropic Messages API (key) and local Claude Code CLI (development only)                                  |
| Tool catalogue/review   | `API/assistant-catalogue.ts`: classes A/C, permissions, `reviewToolRequests`                                                             |
| Governance              | `AI/application/recommendations.ts:140` `assertAiAllowed` (kill switch, disabled tools, monthly quota), `logInvocation` (hashes only)    |
| Proactive (platform)    | `GET /ai/digest` (`API/ai-insights.controller.ts:103`), scheduled AI pass and weekly insights to the inbox (`API/ai-jobs.ts:1,235`)       |
| Quality                 | `evals/assistant` (67 cases, 7 files), 14 unit-test files, 4 API test files                                                              |

How a request flows (described from code, not a diagram from the docs): the person types or speaks → the browser sends the conversation to `/assistant/chat/stream` → the server checks it and asks the model → the server removes any tool call that is not allowed → the browser runs the allowed tools through the normal API → it shows or speaks the answer. A write goes through a confirmation card in the browser first, and that path is switched off unless `ASSISTANT_ALLOW_CHAT_WRITES=true`.

---

## 4. Complete Siri Feature Catalogue (Summary by Category)

| Cat.      | Category                                | Items   | IMPL   | PART   | DOC   | PLAN  | MISS   | BLOCK | NV     | N/A   |
| --------- | --------------------------------------- | ------- | ------ | ------ | ----- | ----- | ------ | ----- | ------ | ----- |
| A         | Activation and accessibility            | 13      | 5      | 4      | 0     | 2     | 0      | 2     | 0      | 0     |
| B         | Voice recognition                       | 14      | 3      | 7      | 0     | 0     | 3      | 0     | 1      | 0     |
| C         | Voice response and synthesis            | 13      | 3      | 4      | 0     | 0     | 5      | 0     | 1      | 0     |
| D         | Multilingual intelligence               | 12      | 5      | 6      | 0     | 0     | 0      | 0     | 1      | 0     |
| E         | Conversational intelligence             | 15      | 6      | 6      | 0     | 0     | 3      | 0     | 0      | 0     |
| F         | Navigation and device actions           | 10      | 6      | 3      | 0     | 0     | 1      | 0     | 0      | 0     |
| G         | Business intelligence                   | 15      | 6      | 9      | 0     | 0     | 0      | 0     | 0      | 0     |
| H         | Proactive capabilities                  | 10      | 0      | 6      | 0     | 1     | 3      | 0     | 0      | 0     |
| I         | AI business actions                     | 16      | 5      | 10     | 0     | 1     | 0      | 0     | 0      | 0     |
| J         | Memory and personalization              | 10      | 1      | 4      | 0     | 2     | 2      | 0     | 1      | 0     |
| K         | External integrations                   | 10      | 2      | 5      | 0     | 0     | 0      | 2     | 0      | 1     |
| L         | Security and privacy                    | 17      | 4      | 11     | 0     | 0     | 1      | 1     | 0      | 0     |
| M         | Performance and reliability             | 13      | 1      | 6      | 0     | 0     | 0      | 0     | 6      | 0     |
| N         | UI/UX                                   | 17      | 11     | 4      | 0     | 0     | 2      | 0     | 0      | 0     |
| O         | Testing and release                     | 19      | 1      | 10     | 0     | 0     | 5      | 1     | 2      | 0     |
| **Total** |                                         | **204** | **59** | **95** | **0** | **6** | **25** | **6** | **12** | **1** |

---

## 5. Audit Findings Requiring Attention (Raised During Evidence Collection)

| ID    | Finding                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Evidence                                                                 | Severity |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------ | -------- |
| SF-01 | **Model-requested `sign_out` does not respect its confirmation.** `confirmAsk` resolves `true` only on Confirm. Otherwise it resolves a reason string (`'cancelled'`, `'blocked'`, ...), which is truthy. `sign_out` tests `if (!(await confirm(...)))`, so a cancelled card, and with chat writes OFF (the default) an immediate `'blocked'` with no card at all, both lead to sign-out. Business data is not affected. The confirmation contract (catalogue `confirm: 'card'`) is broken. No test covers the browser path. | `W/assistant-tools.js:145-148`, `W/assistant.js:256-268`, `API/assistant-catalogue.ts:35` | P0       |
| SF-02 | **Confirmation expiry is not wired.** `createConfirmations().expire()` is unit-tested but never called from the panel, so a pending proposal never expires on its own.                                                                                                                                                                                                                                                                                                   | `W/assistant-confirm.js:139-145`; no caller in `W/*.js`                  | P0       |
| SF-03 | **The session lifecycle model is not wired** (it says so itself). Closing the panel cancels a pending card, but the conversation history stays until the page reloads, and nothing resets context or ends the session on idle.                                                                                                                                                                                                                                            | `W/assistant-session.js:21`, `W/assistant.js:521,766-782`                | P1       |
| SF-04 | **Code comments contradict the approved confirmation policy.** They say a write runs "only after a Yes (button, typed or spoken)" and "runs only after a Yes", but the code (WP-I17) never accepts words. Documentation drift only.                                                                                                                                                                                                                                     | `W/assistant.js:5`, `W/assistant-tools.js:3`                             | P2       |
| SF-05 | **The rate limit is in process memory** (a `Map` per API process). It is not shared across instances and resets on restart.                                                                                                                                                                                                                                                                                                                                              | `API/assistant-orchestrator.ts:43,81-88`                                 | P1       |
| SF-06 | **Rule-path answers are English only.** When the model is unavailable, every reply string is hard-coded English, even for Hindi or Marathi requests.                                                                                                                                                                                                                                                                                                                     | `W/assistant.js:302-516`                                                 | P1       |
| SF-07 | **The `get` allow-list excludes `/finance/*`.** Finance summaries are reachable only through `/reports/*` (P&L, balance sheet, cash book).                                                                                                                                                                                                                                                                                                                               | `W/assistant-paths.js:5-7`                                               | P2       |
| SF-08 | **The eval baseline comes from the development CLI provider, not the production API configuration.**                                                                                                                                                                                                                                                                                                                                                                     | `evals/assistant/baseline.json` (`"provider": "cli"`, 2026-11-17)        | P1       |
| SF-09 | **There is no CI workflow directory** (`.github/` is absent). Which gate runs the assistant tests is undecided (MD-08).                                                                                                                                                                                                                                                                                                                                                   | repository root; `DA/closure/OWNER_DECISION_REGISTER.md:20`              | P0       |

These are observations. None was fixed, because this audit is read-only.

---

## 6. Category-wise Feature Checklist

Each row gives: ID · Feature (description) · Status · Evidence (file:line, symbol) · Tests · Missing work · Dependencies · Priority.

### 6.A Assistant Activation and Accessibility

| ID  | Feature (description)                                             | Status      | Evidence                                                                                              | Tests    | Missing work                                                                 | Dependencies            | P   |
| --- | ----------------------------------------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------------- | ----------------------- | --- |
| A01 | Manual activation: open the assistant by a visible control        | IMPLEMENTED | `W/assistant.js:128-134` "Ask AI" FAB, `open()` 766-784                                               | —        | UI test                                                                      | —                       | —   |
| A02 | Wake-word activation                                              | PLANNED     | `DA/08-voice-architecture.md:25` "No wake word; tap-to-talk"; `DA/prs/16-release-roadmap.md:11` (R2)  | —        | Whole feature                                                                | PD-19, privacy decision | P3  |
| A03 | Configurable wake phrase                                          | PLANNED     | `DA/prs/16-release-roadmap.md:22` (PD-19)                                                             | —        | Whole feature                                                                | A02                     | P3  |
| A04 | Background activation feasibility                                 | BLOCKED     | No repository evidence found; a web page cannot listen in the background                              | —        | Native shell or PWA decision                                                 | Platform choice         | P3  |
| A05 | Lock-screen activation feasibility                                | BLOCKED     | No repository evidence found; needs OS integration                                                    | —        | Native integration                                                           | Platform choice         | P3  |
| A06 | Global application activation (from every screen)                 | IMPLEMENTED | Mounted once on `document.body` (`W/assistant.js:134`), from `W/main.js:279`                          | —        | —                                                                            | —                       | —   |
| A07 | Keyboard activation                                               | IMPLEMENTED | Ctrl/⌘+J toggle, Esc closes (`W/assistant.js:789-794`)                                                | —        | Shortcut discoverability, UI test                                            | —                       | —   |
| A08 | Accessibility activation (screen reader, switch access)           | PARTIAL     | `aria-label`s, `role="dialog"`, `aria-live` (`W/assistant.js:63-133`)                                 | —        | Focus trap, screen-reader verification, accessible voice start               | Accessibility audit     | P1  |
| A09 | Microphone permission handling                                    | IMPLEMENTED | Error map `W/assistant.js:704-712`; `readiness`, `permissionNotice` (`W/assistant-env.js:86-103`)     | U✔ (`TU/assistant-phase4.test.ts`) | —                                                  | —                       | —   |
| A10 | Listening status indicator                                        | IMPLEMENTED | `voiceState` (`W/assistant-audio.js:44-92`), `aiState` label (`W/assistant.js:99-105`), `mic.on`       | U✔ (`TU/assistant-audio.test.ts`)  | —                                                  | —                       | —   |
| A11 | Mute and disable controls                                         | PARTIAL     | Speaker toggle (`W/assistant.js:731-736`); franchise kill switch for the model only (`AI/application/recommendations.ts:142`) | — | Persisted mute, per-user "assistant off", mic disable                | J04                     | P2  |
| A12 | Session termination                                               | PARTIAL     | Close cancels pending card and stops voice (`W/assistant.js:777-781`); session model unwired (`W/assistant-session.js:21`) | U✔ (`TU/assistant-session.test.ts`, model only) | Wire session end; clear history (SF-03) | Owner decision (WP-F4) | P1 |
| A13 | Device compatibility                                              | PARTIAL     | HTTPS/STT/TTS readiness notices (`W/assistant-env.js:86-96`); iOS audio unlock (`W/assistant-audio.js:113`) | —  | Device matrix and tests                                                      | O14                     | P1  |

### 6.B Voice Recognition

| ID  | Feature                                         | Status       | Evidence                                                                                                  | Tests    | Missing work                                                           | Dependencies               | P   |
| --- | ----------------------------------------------- | ------------ | --------------------------------------------------------------------------------------------------------- | -------- | ---------------------------------------------------------------------- | -------------------------- | --- |
| B01 | Speech-to-text                                  | IMPLEMENTED  | Browser `SpeechRecognition`, `listen()` (`W/assistant.js:676-725`); voice cart `captureSpeech` (`W/voice-capture.js:24`) | —   | Works only where the browser supports it (Chrome/Edge)                 | Browser vendor             | —   |
| B02 | Real-time transcription                         | IMPLEMENTED  | `interimResults = true`; live text into input and caption (`W/assistant.js:680,688-697`)                  | —        | —                                                                      | —                          | —   |
| B03 | Partial transcription                           | IMPLEMENTED  | Interim versus final results separated (`W/assistant.js:691-695`)                                         | —        | —                                                                      | —                          | —   |
| B04 | Continuous speech input                         | MISSING      | `continuous` never set; first final result submits (`W/assistant.js:698-702`)                             | —        | Continuous / hands-free mode                                           | A02, privacy decision      | P2  |
| B05 | Noise handling                                  | MISSING      | No repository evidence found (no app-level noise suppression)                                             | —        | Measure and handle noisy shops; possibly a server speech service       | K01 decision               | P2  |
| B06 | Silence detection                               | PARTIAL      | Engine end-pointing plus `no-speech` message (`W/assistant.js:707`); no VAD (`DA/08-voice-architecture.md:42`) | —   | Configurable end-of-speech, VAD                                        | B04                        | P2  |
| B07 | Speech interruption (barge-in)                  | PARTIAL      | `bargeIn` stops speech and aborts the turn (`W/assistant-audio.js:106-110`), triggered by a mic or avatar tap (`W/assistant.js:720,745`) | U✔ (`TU/assistant-audio.test.ts`) | Voice-activated barge-in while speaking | B06                 | P2  |
| B08 | Multiple-speaker handling                       | MISSING      | No repository evidence found                                                                              | —        | Whole feature                                                          | Server speech service      | P3  |
| B09 | Accent recognition                              | NOT_VERIFIED | Language tags only (`SPEECH_TAG`, `W/assistant-nlu.js:84-108`); no measurement                            | —        | Accent test set and measurement                                        | O06                        | P1  |
| B10 | Number and currency recognition                 | PARTIAL      | `NUMBER_WORDS`, `MULTIPLIERS` (lakh/hazar), Devanagari digits, `findAmount` (`W/assistant-nlu.js:110-190`); quantities in `AI/domain/voice.ts:295` | U✔ (`TU/assistant-nlu.test.ts`, `TU/ai-voice.test.ts`) | Rule path only, EN/HI/MR; spoken read-back of amounts before confirm | — | P1 |
| B11 | Product-name recognition                        | PARTIAL      | Text lookup of the heard phrase (`W/assistant.js:359-383`); voice cart `productQuery` (`AI/domain/voice.ts:6-12`) | U✔ (`TU/ai-voice.test.ts`) | No STT vocabulary biasing for product names                   | K01                        | P2  |
| B12 | Business terminology recognition                | PARTIAL      | Lexicon (udhaar, vasooli, bikri, …) in `SCREEN_WORDS` (`W/assistant-nlu.js:8-30`)                         | U✔ (`TU/assistant-nlu.test.ts`)  | Biasing at the STT layer; wider lexicon                               | K01                        | P2  |
| B13 | Speech confidence handling                      | PARTIAL      | Assistant ignores ASR confidence (`maxAlternatives = 1`, `W/assistant.js:681`); voice cart flags assumed quantities and confidence (`AI/domain/voice.ts:1-12`) | U✔ (`TU/ai-voice.test.ts`) | Use ASR confidence; ask again when it is low | — | P1 |
| B14 | Recognition error recovery                      | PARTIAL      | Plain error messages and typing fallback (`W/assistant.js:704-712`); card values read aloud (`W/assistant.js:252`) | —   | "Did you mean" retry; correction of a mis-heard name or amount         | B13                        | P1  |

### 6.C Voice Response and Speech Synthesis

| ID  | Feature                                     | Status       | Evidence                                                                                   | Tests  | Missing work                                              | Dependencies       | P   |
| --- | ------------------------------------------- | ------------ | ------------------------------------------------------------------------------------------ | ------ | --------------------------------------------------------- | ------------------ | --- |
| C01 | Text-to-speech                              | IMPLEMENTED  | `say()` with `SpeechSynthesisUtterance` (`W/assistant.js:138-157`); speaks only after a spoken request (`heard`) | — | —                                              | Browser voices     | —   |
| C02 | Natural voice responses                     | NOT_VERIFIED | System prompt asks for short speakable text (`API/assistant-core.ts:142`); voice quality depends on the OS | — | Listening evaluation                              | O04                | P2  |
| C03 | Multiple voice options                      | MISSING      | No `voice` selection in `say()`                                                            | —      | Voice picker                                              | J04                | P2  |
| C04 | Language-specific voices                    | PARTIAL      | `u.lang` from script detection (`W/assistant.js:23-39,142`)                                | —      | Check that a voice exists per language; fallback notice   | Browser/OS         | P1  |
| C05 | Speech speed controls                       | MISSING      | `u.rate = 1` fixed (`W/assistant.js:143`)                                                  | —      | Rate control and persistence                              | J04                | P2  |
| C06 | Voice pitch controls                        | MISSING      | No repository evidence found                                                               | —      | Optional pitch                                            | J04                | P3  |
| C07 | Pause and resume                            | MISSING      | No `pause`/`resume` calls                                                                  | —      | Controls                                                  | —                  | P2  |
| C08 | Stop speaking                               | IMPLEMENTED  | Speaker off → `bargeIn(toListening:false)` (`W/assistant.js:735`); close panel (`780`)     | U✔ (`TU/assistant-audio.test.ts`) | —                              | —                  | —   |
| C09 | Interrupt assistant response                | IMPLEMENTED  | `bargeIn` cancels synthesis and aborts the request (`W/assistant-audio.js:106-110`)        | U✔ (`TU/assistant-audio.test.ts`) | —                              | —                  | —   |
| C10 | Pronunciation handling                      | PARTIAL      | Only "₹" → "rupees" (`W/assistant.js:141`)                                                 | —      | Indian number reading, names, units, Hindi currency words | D09                | P1  |
| C11 | Long-response handling                      | PARTIAL      | Short answers by prompt; `MAX_ANSWER_TOKENS = 1024` (`API/assistant-contract.ts:33`)        | —      | Chunked utterances; "say more"                            | —                  | P2  |
| C12 | Streaming voice responses                   | MISSING      | Text streams (`W/assistant.js:534-567`) but speech starts only after the whole answer (`bot()` → `say()`) | — | Speak sentence by sentence as text arrives           | —                  | P2  |
| C13 | Audio playback error handling               | PARTIAL      | `u.onerror` resets state silently (`W/assistant.js:150-152`); iOS unlock (`W/assistant-audio.js:113`) | U✔ (unlock only) | Tell the person when speech failed                 | —                  | P2  |

### 6.D Multilingual Intelligence

| ID  | Feature                                     | Status       | Evidence                                                                                                                      | Tests                                       | Missing work                                                        | Dependencies     | P   |
| --- | ------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------- | ---------------- | --- |
| D01 | English                                     | IMPLEMENTED  | Rules, model, `en-IN` tag                                                                                                     | U✔ (`TU/assistant-nlu.test.ts`), EV        | —                                                                   | —                | —   |
| D02 | Hindi                                       | IMPLEMENTED  | Devanagari lexicon (`W/assistant-nlu.js`), `hi-IN`, prompt rule (`API/assistant-core.ts:142`)                                 | U✔ (`TU/assistant-nlu.test.ts`), EV (hi)   | Voice quality not measured                                          | —                | —   |
| D03 | Marathi                                     | PARTIAL      | Some lexicon (नाही, नको), `mr-IN`; voice cart Marathi (`AI/domain/voice.ts:369`)                                              | U✔ (`TU/ai-voice.test.ts`), EV (1 case)    | Wider Marathi lexicon and eval cases                                | O05              | P1  |
| D04 | Hinglish                                    | IMPLEMENTED  | Latin-script Hindi lexicon (`W/assistant-nlu.js:8-30`, intents 231-476)                                                       | U✔ (`TU/assistant-nlu.test.ts`), EV        | —                                                                   | —                | —   |
| D05 | Automatic language detection                | PARTIAL      | Reply voice by script (`W/assistant.js:35-39`); STT language is fixed to the screen language (`W/assistant.js:679`)          | —                                           | Detect the spoken language; choose the STT language                 | K01              | P1  |
| D06 | Language switching                          | IMPLEMENTED  | `set_language` tool (`API/assistant-core.ts`), `language` intent (`W/assistant-nlu.js:260`)                                   | U✔ (`TU/assistant-nlu.test.ts` "settings commands") | —                                                           | —                | —   |
| D07 | Mixed-language conversation                 | PARTIAL      | Eval `mixed-sales-and-theme`; one STT language per utterance                                                                  | EV                                          | Code-mixed STT                                                      | D05              | P1  |
| D08 | Regional accent handling                    | NOT_VERIFIED | No measurement                                                                                                                | —                                           | Accent tests                                                        | O06              | P1  |
| D09 | Language-specific pronunciation             | PARTIAL      | Script → voice tag only (`W/assistant.js:23-39`)                                                                              | —                                           | Per-language pronunciation rules                                    | C10              | P2  |
| D10 | Multilingual response generation            | PARTIAL      | Model replies in the user's language (prompt); rule-path replies are English only (SF-06)                                     | EV                                          | Localize rule-path replies                                          | i18n source      | P1  |
| D11 | Language fallback                           | PARTIAL      | Unsupported codes mapped to `hi-IN`/`ur-IN`/`bn-IN` (`W/assistant-nlu.js:84-108`); default `en-IN`                            | —                                           | Tell the person when a fallback voice or recognizer is used         | —                | P2  |
| D12 | 23 application languages preserved          | IMPLEMENTED  | 22 locale files in `W/i18n/` + English; `set_language` lists 23 codes. Equal voice quality across the 23 is **not** claimed.  | —                                           | Assistant panel strings are hard-coded English (`W/assistant.js:46-55,67`) | —          | —   |

### 6.E Conversational Intelligence

| ID  | Feature                         | Status      | Evidence                                                                                                    | Tests                                         | Missing work                                                        | Dependencies     | P   |
| --- | ------------------------------- | ----------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------- | ------------------------------------------------------------------- | ---------------- | --- |
| E01 | Natural-language understanding  | IMPLEMENTED | Model with tools (`API/assistant-orchestrator.ts:110-128`); rules `parseCommand` (`W/assistant-nlu.js:231`) | U✔ (`TU/assistant-nlu.test.ts`), EV         | —                                                                   | Model key        | —   |
| E02 | Intent detection                | IMPLEMENTED | 20+ rule intents (`W/assistant-nlu.js:234-476`); model tool choice                                          | U✔ (`TU/assistant-nlu.test.ts`)             | —                                                                   | —                | —   |
| E03 | Entity extraction               | PARTIAL     | Name, mobile, village, amount, mode, days (`W/assistant-nlu.js:298,335,344`); model resolves ids via `get`   | U✔ (`TU/assistant-nlu.test.ts`)             | Formal entity resolution against permitted data (FR-CNV-03)         | —                | P1  |
| E04 | Context retention               | IMPLEMENTED | `history` and `keepTurns` (8 turns) (`W/assistant.js:521-528`, `W/assistant-memory.js:4-16`)                  | U✔ (`TU/assistant-phase4.test.ts`)          | —                                                                   | —                | —   |
| E05 | Multi-turn conversation         | IMPLEMENTED | Tool loop, up to 8 steps (`W/assistant.js:569-608`)                                                         | U✔ (`TU/assistant-phase4.test.ts`)          | —                                                                   | —                | —   |
| E06 | Follow-up questions             | IMPLEMENTED | Same history ("now only those under 2000", `W/assistant-memory.js:1`)                                       | U✔ (`TU/assistant-phase4.test.ts`)          | —                                                                   | —                | —   |
| E07 | Conversation history            | PARTIAL     | Kept in page memory only; lost on reload; nothing stored on the server                                       | —                                             | Persistent, opt-in history                                          | J06, R1          | P2  |
| E08 | Context reset                   | MISSING     | No "new conversation" control; closing the panel keeps `history`                                             | —                                             | Reset control; wire session (SF-03)                                 | WP-F4 decision   | P1  |
| E09 | Ambiguity resolution            | PARTIAL     | `oneCustomer` lists matches (`W/assistant.js:283-300`); prompt rule (`API/assistant-core.ts:136`)           | EV                                            | Same for products, branches, invoices                               | —                | P1  |
| E10 | Clarification questions         | PARTIAL     | Missing-field prompts (`W/assistant.js:459-466`); prompt "ask in one short question"                        | EV                                            | Measured coverage                                                   | —                | P1  |
| E11 | User preference handling        | MISSING     | No repository evidence found (beyond theme/language)                                                        | —                                             | Preference store                                                    | J02              | P2  |
| E12 | Conversational summarization    | MISSING     | No repository evidence found                                                                                | —                                             | Summaries                                                           | E07              | P2  |
| E13 | Hallucination prevention        | PARTIAL     | Prompt "never invent numbers" (`API/assistant-core.ts:135`); 6 grounding eval cases; INSUFFICIENT_DATA rule | EV                                            | Runtime check that the figures match tool results; source and as-of (FR-CNV-06) | O08, O09 | P1  |
| E14 | Confidence-aware responses      | PARTIAL     | AI advice worded as a suggestion; INSUFFICIENT_DATA (`API/assistant-core.ts:141`)                           | EV                                            | Confidence wording on chat answers                                  | —                | P2  |
| E15 | Unsupported-request handling    | IMPLEMENTED | `unknown` intent (`W/assistant.js:305`); `REFUSED_TEXT` (`API/assistant-catalogue.ts:41`)                   | U✔ (`TU/assistant-nlu.test.ts`, `TU/assistant-catalogue.test.ts`), EV | —                                         | —                | —   |

### 6.F Application Navigation and Device Actions

Browser navigation exists. **There is no device-level or operating-system control**, and none is claimed.

| ID  | Feature                                      | Status      | Evidence                                                                                           | Tests                                    | Missing work                               | Dependencies | P   |
| --- | -------------------------------------------- | ----------- | -------------------------------------------------------------------------------------------------- | ---------------------------------------- | ------------------------------------------ | ------------ | --- |
| F01 | Open application modules                     | IMPLEMENTED | `navigate` tool (`W/assistant-tools.js:55-60`); `SCREEN_WORDS` (`W/assistant-nlu.js:8`)             | U✔ (`TU/assistant-nlu.test.ts`), EV    | —                                          | —            | —   |
| F02 | Navigate between screens                     | IMPLEMENTED | Same as F01; `find_screen` (`W/assistant-help.js:32`)                                              | U✔ (`TU/assistant-phase4.test.ts`)     | —                                          | —            | —   |
| F03 | Search records                               | IMPLEMENTED | `get` with `q=`, `/ai/invoices/search`, `search_page` (`W/assistant-page.js:127`)                   | U✔ (`TU/assistant-page.test.ts`), EV   | —                                          | —            | —   |
| F04 | Open specific records                        | PARTIAL     | `open_customer` only (`W/assistant-tools.js:61-65`)                                                | EV                                       | Invoices, products, POs                    | —            | P1  |
| F05 | Navigate back                                | MISSING     | No repository evidence found                                                                       | —                                        | Back intent/tool                           | —            | P2  |
| F06 | Show dashboard                               | IMPLEMENTED | `home` screen word (`W/assistant-nlu.js:9`)                                                        | U✔ (`TU/assistant-nlu.test.ts`)        | —                                          | —            | —   |
| F07 | Show notifications                           | PARTIAL     | `get /alerts`; no notifications/inbox screen in the `navigate` list (`API/assistant-core.ts`)      | EV                                       | Inbox navigation and summary               | H06          | P2  |
| F08 | Control assistant settings                   | PARTIAL     | Speaker toggle, theme, language, header                                                            | U✔ (`TU/assistant-nlu.test.ts`)        | Assistant settings screen                  | J02          | P2  |
| F09 | User-authorized application actions          | IMPLEMENTED | `fill_field` never submits and refuses secret fields (`W/assistant-page.js:60-66,107-125`); `highlight` | U✔ (`TU/assistant-page.test.ts`)   | —                                          | —            | —   |
| F10 | Navigation permission enforcement            | IMPLEMENTED | Only permitted routes (`ctx.routes`), `findScreens` among given routes; the API still checks       | U✔ (`TU/assistant-phase4.test.ts`)     | —                                          | —            | —   |

### 6.G Business Intelligence

| ID  | Feature                        | Status      | Evidence                                                                                                       | Tests | Missing work                                         | Dependencies | P   |
| --- | ------------------------------ | ----------- | -------------------------------------------------------------------------------------------------------------- | ----- | ---------------------------------------------------- | ------------ | --- |
| G01 | Sales information              | IMPLEMENTED | `sales` skill (`W/assistant.js:337-357`); `/reports/sales-register`                                            | EV    | Source and as-of time on answers (FR-CNV-06)         | —            | —   |
| G02 | Purchase information           | PARTIAL     | `/procurement/purchase-orders` named in the tool description; `/reports/purchase-register` exists               | —     | Eval cases; rule-path skill                          | —            | P1  |
| G03 | Inventory information          | IMPLEMENTED | `stock` skill (`W/assistant.js:359-383`); `/inventory/stock`                                                   | EV    | —                                                    | —            | —   |
| G04 | Stock alerts                   | IMPLEMENTED | `low_stock` (`W/assistant.js:385-396`); `/alerts?type=LOW_STOCK`                                               | EV    | —                                                    | —            | —   |
| G05 | Expiry information             | IMPLEMENTED | `expiring` (`W/assistant.js:398-410`); `/ai/stock/expiry-risk`                                                 | EV    | —                                                    | —            | —   |
| G06 | Customer balances              | IMPLEMENTED | `dues`, `customer_dues` (`W/assistant.js:412-440`); receivables aging; ledger                                  | EV    | —                                                    | —            | —   |
| G07 | Supplier balances              | PARTIAL     | `payables-aging` path in the tool description only                                                             | —     | Eval and skill                                       | —            | P1  |
| G08 | Payment information            | PARTIAL     | `/receipts` readable                                                                                           | —     | Eval; payments-made view                             | —            | P1  |
| G09 | Finance summaries              | PARTIAL     | `/reports/cash-book`, `/reports/balance-sheet` readable; `/finance/*` refused by `READ_OK` (SF-07)              | —     | Owner decision on finance read scope                 | Owner        | P2  |
| G10 | Profit and loss                | PARTIAL     | `/reports/profit-loss` exists and is readable; not described to the model                                      | —     | Tool description and eval                            | —            | P1  |
| G11 | Product performance            | PARTIAL     | `/reports/sales/analysis`, `/reports/profitability` readable; not described                                    | —     | Description and eval                                 | —            | P2  |
| G12 | Business reports               | PARTIAL     | `/reports/*` readable; no report rendering in the panel                                                        | —     | Report cards (N12)                                   | N12          | P2  |
| G13 | Trend analysis                 | PARTIAL     | `/ai/forecast/explain`, `/ai/planning/seasonal` in the tool description                                        | —     | Week-on-week comparison via assistant                | —            | P2  |
| G14 | Forecasting                    | IMPLEMENTED | `/ai/forecast/*` endpoints readable and described to the model; M15 forecast module                            | A· (`TA/ai-forecast-api.test.ts`) | —                        | —            | —   |
| G15 | Data-grounded recommendations  | PARTIAL     | `/ai/recommendations` readable; prompt forbids claiming approval (`API/assistant-core.ts:141`)                 | EV    | Show the evidence behind a recommendation in chat    | —            | P2  |

### 6.H Proactive Assistant Capabilities

The platform has a digest, alerts, weekly insights and a scheduler. The **assistant itself is pull-only**: it never starts a conversation or speaks unprompted.

| ID  | Feature                                     | Status   | Evidence                                                                                             | Tests | Missing work                                    | Dependencies            | P   |
| --- | ------------------------------------------- | -------- | ---------------------------------------------------------------------------------------------------- | ----- | ----------------------------------------------- | ----------------------- | --- |
| H01 | Low-stock reminders                         | PARTIAL  | Platform alerts `/alerts`; digest (`AI/domain/digest.ts:1-6`)                                        | —     | Assistant-initiated notice                      | R1 proactive notices    | P2  |
| H02 | Expiry reminders                            | PARTIAL  | Digest includes expiry risk (`AI/domain/digest.ts:5`)                                                | —     | Same                                            | R1                      | P2  |
| H03 | Pending payment reminders                   | PARTIAL  | `/ai/customers/collection-priority`; comms campaigns                                                 | —     | Same                                            | R1                      | P2  |
| H04 | Daily business summaries                    | PARTIAL  | `GET /ai/digest` (`API/ai-insights.controller.ts:103`); scheduled pass (`API/ai-jobs.ts:1`)          | A·    | Spoken or panel briefing                        | R1                      | P2  |
| H05 | Scheduled briefings                         | PARTIAL  | Weekly insights to the inbox (`API/ai-jobs.ts:235`)                                                  | A·    | Assistant briefing                              | R1                      | P2  |
| H06 | Notification summaries                      | MISSING  | No repository evidence found (assistant)                                                             | —     | Whole feature                                   | F07                     | P2  |
| H07 | Anomaly detection                           | PARTIAL  | `AI/domain/anomaly.ts`; seasonal anomaly (UC-375) in `API/ai-insights.controller.ts:1`               | A·    | Surface it through the assistant                | R1                      | P2  |
| H08 | Contextual suggestions                      | MISSING  | Chips are static (`W/assistant.js:107-113`)                                                          | —     | Screen- and role-aware suggestions              | —                       | P2  |
| H09 | Follow-up reminders                         | MISSING  | No repository evidence found (CRM tasks are readable only)                                           | —     | Whole feature (would be a write → class B/C)    | I03                     | P3  |
| H10 | User-controlled proactive notifications     | PLANNED  | `DA/prs/16-release-roadmap.md:10` (R1 proactive notices); digest snooze exists (`API/ai-insights.controller.ts:138`) | — | Opt-in controls                          | R1                      | P2  |

### 6.I AI Business Actions

Critical rules checked: a spoken or typed "yes", "haan" or "ok" never runs a business write (verified, `W/assistant.js:663-670`, `W/assistant-confirm.js:57-63`). `ASSISTANT_ALLOW_CHAT_WRITES` is OFF (section 15.3). No security control was weakened by this audit.

| ID  | Feature                              | Status      | Evidence                                                                                                                        | Tests                                                  | Missing work                                                                   | Dependencies              | P   |
| --- | ------------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------------- | --- |
| I01 | Business tool/function calling       | IMPLEMENTED | 14 tools (`API/assistant-core.ts:16-125`); browser executors (`W/assistant-tools.js:44-151`)                                     | U✔ (`TU/assistant-validate.test.ts`, `TU/assistant-catalogue.test.ts`) | —                                                    | —                         | —   |
| I02 | Tool permission enforcement          | IMPLEMENTED | `reviewToolRequests` DENIED/BLOCKED (`API/assistant-catalogue.ts:84-113`); browser `ctx.perms`; API `RequirePermission`          | U✔ (`TU/assistant-catalogue.test.ts`), A·            | —                                                                              | —                         | —   |
| I03 | Proposal generation                  | PARTIAL     | Client-side `propose` (`W/assistant-confirm.js:95-107`); **no server-side proposal in this tree** (WP-T3b)                        | U✔ (`TU/assistant-confirm.test.ts`)                  | Server proposal record                                                         | VF-01, VF-02, VF-04       | P0  |
| I04 | Immutable proposal details           | PARTIAL     | Snapshot deep-frozen (`W/assistant-confirm.js:73-79,103`); the executed closure captures its own values; not bound on the server  | U✔ (`TU/assistant-confirm.test.ts`)                  | Server-bound hash of action and arguments                                      | I03                       | P0  |
| I05 | Explicit confirmation control        | PARTIAL     | Only the card's Confirm runs a write (`W/assistant.js:215-228`); words never confirm. **Defect SF-01** on `sign_out`              | U✔ (`TU/assistant-confirm.test.ts`)                  | Fix SF-01; server-side confirmation                                            | I03                       | P0  |
| I06 | Permission revalidation              | PARTIAL     | The API checks permission again when the write is executed (`/receipts`, `/customers`)                                           | A· (`TA/assistant-confirmation-api.test.ts`)         | Recheck bound to the proposal at confirm time                                  | I03                       | P0  |
| I07 | Tenant isolation                     | IMPLEMENTED | Inherited: person's token, forced RLS, `withTenant` (`API/assistant-orchestrator.ts:53,66`)                                      | A· (`tests/integration/isolation.test.ts`, not run)  | Assistant-specific cross-tenant test                                           | O11                       | —   |
| I08 | Transactional execution              | PARTIAL     | One API call per action; the API transaction applies                                                                             | A·                                                     | Server execution of a proposal in one transaction                              | I03                       | P0  |
| I09 | Idempotency                          | IMPLEMENTED | `Idempotency-Key` per proposal (`W/assistant-tools.js:75,100`; `W/assistant.js:468,497`); `API/idempotency.ts`                   | U✔ (`TU/assistant-confirm.test.ts`, key format)      | —                                                                              | —                         | —   |
| I10 | Replay protection                    | PARTIAL     | `activate` only from PENDING, once (`W/assistant-confirm.js:109-115`); idempotency key                                           | U✔ (`TU/assistant-confirm.test.ts`)                  | Server nonce bound to the proposal                                             | I03                       | P0  |
| I11 | Cancellation                         | IMPLEMENTED | Cancel button, exact negatives, close, abort (`W/assistant-confirm.js:7-9,124-138`; `W/assistant.js:229-232`)                    | U✔ (`TU/assistant-confirm.test.ts`)                  | —                                                                              | —                         | —   |
| I12 | Proposal expiry                      | PARTIAL     | `expire()` exists but is never called (SF-02)                                                                                    | U✔ (model only)                                      | Wire a timer (D-I03: 30 min is proposed)                                       | MD-03                     | P0  |
| I13 | Persistence verification             | PLANNED     | Success is reported from the HTTP result only (`W/assistant-tools.js:79-81,111-113`); FR-VER-01 is MVP (`DA/prs/15-mvp-scope-definition.md:12`) | — | Read back the record after the write                                 | —                         | P1  |
| I14 | Execution result verification        | PARTIAL     | EXECUTED/FAILED states (`W/assistant-confirm.js:117-122`); error shown (`W/assistant.js:224-227`)                                 | U✔ (`TU/assistant-confirm.test.ts`)                  | Outcome read-back to the model and person                                      | I13                       | P1  |
| I15 | Audit trail                          | PARTIAL     | Decision log per turn (tools asked, no text) (`API/assistant-orchestrator.ts:63-78`); the write is audited by the API              | A·                                                     | Audit of proposal, confirm and cancel                                          | I03                       | P0  |
| I16 | Failure recovery                     | PARTIAL     | FAILED state, error message; a new proposal gets a new key                                                                       | U✔ (`TU/assistant-confirm.test.ts`)                  | Safe retry of the same proposal                                                | I03                       | P1  |

### 6.J Memory and Personalization

| ID  | Feature                                    | Status       | Evidence                                                                                     | Tests                               | Missing work                                      | Dependencies          | P   |
| --- | ------------------------------------------ | ------------ | -------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------- | --------------------- | --- |
| J01 | Conversation context                       | IMPLEMENTED  | `keepTurns` 8 whole turns (`W/assistant-memory.js:4-16`)                                     | U✔ (`TU/assistant-phase4.test.ts`) | —                                                 | —                     | —   |
| J02 | User preferences                           | MISSING      | No repository evidence found                                                                 | —                                   | Preference model                                  | Privacy policy        | P2  |
| J03 | Language preferences                       | PARTIAL      | Follows the screen language (`getLang()`)                                                    | —                                   | Separate assistant language                       | —                     | P2  |
| J04 | Voice preferences                          | PARTIAL      | Speaker on/off, not persisted (`W/assistant.js:73,731`)                                      | —                                   | Persist voice, rate, mute                         | C03, C05              | P2  |
| J05 | Session memory                             | PARTIAL      | Page memory only; the session model is not wired (SF-03)                                     | U✔ (model only)                    | Wire the session                                  | WP-F4                 | P1  |
| J06 | Long-term memory feasibility               | PLANNED      | R1 "memory and history (opt-in)", R2 "business-context memory" (`DA/prs/16-release-roadmap.md:10-11`) | —                          | Whole feature                                     | History policy        | P2  |
| J07 | User-controlled memory settings            | PLANNED      | R1 (same)                                                                                     | —                                   | Whole feature                                     | J06                   | P2  |
| J08 | Context deletion                           | MISSING      | No repository evidence found                                                                 | —                                   | "Forget this"                                     | E08                   | P1  |
| J09 | Privacy controls                           | PARTIAL      | Decision log keeps no text; see_screen hides protected values; **no first-use speech notice** (FR-VOI-11) | —                    | Notice and consent                                | PD-09                 | P0  |
| J10 | Memory isolation by tenant and user        | NOT_VERIFIED | No server memory exists; whether page history is cleared on a user change was not verified   | —                                   | Test that sign-out or user change clears history  | —                     | P1  |

### 6.K External Integrations

No provider is recommended here. Only providers already in the repository are listed.

| ID  | Feature                         | Status         | Evidence                                                                                                   | Tests                                     | Missing work                                    | Dependencies              | P   |
| --- | ------------------------------- | -------------- | ---------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ----------------------------------------------- | ------------------------- | --- |
| K01 | Speech service integration      | PARTIAL        | Browser Web Speech only; server speech proposals withdrawn (`DA/README.md:3`)                              | —                                         | Decision on whether a server service is needed  | Owner, privacy            | P1  |
| K02 | AI model integration            | IMPLEMENTED    | API adapter (`API/assistant-reasoning.ts:17-34`), CLI dev adapter, `ReasoningPort`                         | U✔ (`TU/assistant-reasoning-port.test.ts`) | —                                              | VF-03 (terms, residency)  | —   |
| K03 | Notification integration        | PARTIAL        | `modules/comms` outbox, templates, channels (`modules/comms/src/public/index.ts:24-45`); not used by assistant | —                                     | Assistant link (R1/FUT)                         | R1                        | P2  |
| K04 | WhatsApp integration            | BLOCKED        | Mentions in comms/AI code; outbound messaging by the assistant is FUT and "needs a real provider" (`DA/prs/16-release-roadmap.md:13,24`) | — | —                                       | Provider approval         | P3  |
| K05 | Email integration               | BLOCKED        | Same as K04                                                                                                | —                                         | —                                               | Provider approval         | P3  |
| K06 | Calendar integration            | NOT_APPLICABLE | No requirement found in `DA/prs`                                                                            | —                                         | —                                               | —                         | —   |
| K07 | External API integration        | PARTIAL        | Weather (`API/ai-weather.controller.ts`) is readable via `/ai/*`                                           | A·                                        | Description and eval                            | —                         | P3  |
| K08 | Webhook handling                | PARTIAL        | Platform webhooks (`INTEGRATION_SECRET`, `API/integration-ext.controller.ts`); no assistant events         | —                                         | —                                               | —                         | P3  |
| K09 | Integration retry mechanisms    | PARTIAL        | Outbox delivery attempts; stream → whole-answer fallback (`W/assistant.js:561`); no retry to the model     | —                                         | Bounded retry policy                            | MD-03                     | P2  |
| K10 | Provider failure handling       | IMPLEMENTED    | 503 → rule fallback (`W/assistant.js:624-637`); fixed error text (`API/assistant-orchestrator.ts:179-180`); timeouts (`API/assistant-reasoning.ts:11-12`) | U✔ (`TU/assistant-stream.test.ts`, `TU/assistant-reasoning-port.test.ts`) | — | — | — |

### 6.L Security and Privacy

| ID  | Feature                           | Status      | Evidence                                                                                                                  | Tests                                                                 | Missing work                                              | Dependencies       | P   |
| --- | --------------------------------- | ----------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- | --------------------------------------------------------- | ------------------ | --- |
| L01 | Microphone privacy                | PARTIAL     | Tap-to-talk only; mic used only after a click (`W/assistant.js:726-730`)                                                  | —                                                                     | First-use notice (FR-VOI-11)                              | PD-09              | P0  |
| L02 | Audio data handling               | BLOCKED     | The app records and sends no audio (`W/voice-capture.js:2`); browser speech recognition may be processed by the browser vendor's service, which the repository cannot control | — | Decision on external speech processing | PD-09, VF-03 | P0  |
| L03 | Audio retention policy            | MISSING     | No repository evidence found                                                                                              | —                                                                     | Written policy                                            | L02                | P0  |
| L04 | Conversation data protection      | PARTIAL     | Logs keep hashes and sizes, never text (`API/assistant-orchestrator.ts:62-77`); conversation and business data go to the external model (`.env.example`) | U✔ (`TU/assistant-fitness.test.ts`) | Approval of external processing                | VF-03              | P0  |
| L05 | Authentication                    | IMPLEMENTED | OIDC; every route needs `identity.session.view` (`API/assistant.controller.ts:31-46`)                                     | A· (`TA/assistant-foundation-api.test.ts`)                           | —                                                         | —                  | —   |
| L06 | RBAC                              | PARTIAL     | Tool permission review; there is no dedicated chat permission, so any signed-in person can chat (VF-10)                   | U✔ (`TU/assistant-catalogue.test.ts`)                               | `ai.assistant.use` after the seed grants it               | VF-10              | P1  |
| L07 | Tenant isolation                  | IMPLEMENTED | As I07                                                                                                                    | A· (not run)                                                          | Assistant cross-tenant test                               | —                  | —   |
| L08 | API authorization                 | IMPLEMENTED | Tools call the normal API with the person's token (`W/assistant-tools.js:1-3`)                                            | A·                                                                    | —                                                         | —                  | —   |
| L09 | Prompt injection protection       | PARTIAL     | Prompt rule (`API/assistant-core.ts:140`); server tool review; injection eval case (`evals/assistant/cases/writes-and-safety.json:261`) | EV                                            | Measured adversarial suite                                | O10                | P1  |
| L10 | Tool execution restrictions       | IMPLEMENTED | UNKNOWN/INVALID/DENIED/BLOCKED (`API/assistant-catalogue.ts:84-113`); `READ_OK`/`READ_NO` (`W/assistant-paths.js:5-13`); no submit | U✔ (`TU/assistant-catalogue.test.ts`, `TU/assistant-eval.test.ts`, `TU/assistant-page.test.ts`) | — | — | —   |
| L11 | Sensitive data masking            | PARTIAL     | Secret fields hidden in see_screen (`W/assistant-page.js:60-66`); names and mobiles in tool results go to the model unmasked | U✔ (`TU/assistant-page.test.ts`)                                    | Masking policy for the model                              | VF-03              | P1  |
| L12 | Audit logs                        | PARTIAL     | As I15                                                                                                                    | A·                                                                    | Proposal audit                                            | I03                | P0  |
| L13 | Rate limiting                     | PARTIAL     | 30 per minute per person, in process memory (SF-05); monthly quota (`AI/application/recommendations.ts:144-145`)          | A·                                                                    | Shared limiter                                            | MD-03              | P1  |
| L14 | Session expiry                    | PARTIAL     | OIDC token expiry (platform); assistant idle expiry not wired                                                             | U✔ (session model)                                                   | Wire idle expiry                                          | WP-F4, MD-03       | P1  |
| L15 | Replay protection                 | PARTIAL     | As I10                                                                                                                    | U✔                                                                   | Server binding                                            | I03                | P0  |
| L16 | Security monitoring               | PARTIAL     | Counters `agro360_assistant_tool_refusals_total`, `…turns_total` (`API/assistant-orchestrator.ts:37,58`)                  | —                                                                     | Alert rules                                               | M12                | P1  |
| L17 | Independent security review       | PARTIAL     | ACR-010 approved by the owner "acting in all three roles … by declaration" (`DA/interaction/15-acr-010-review-and-approval-status.md:3-14`) | — | Review by a genuinely independent person       | Owner              | P0  |

### 6.M Performance and Reliability

| ID  | Feature                          | Status       | Evidence                                                                                                 | Tests                               | Missing work                         | Dependencies | P   |
| --- | -------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------ | ------------ | --- |
| M01 | Speech recognition latency       | NOT_VERIFIED | No measurement                                                                                           | —                                   | Measure                              | O15          | P1  |
| M02 | Response latency                 | PARTIAL      | `cycleTimer` heard → speaking, target < 2.5 s (`W/assistant-audio.js:8-38`); tracing spans               | U✔ (`TU/assistant-phase4.test.ts`) | Recorded measurements                | O15          | P1  |
| M03 | Voice playback latency           | NOT_VERIFIED | No measurement                                                                                           | —                                   | Measure                              | O15          | P2  |
| M04 | Concurrent sessions              | NOT_VERIFIED | `tests/perf/p09-measure.ts` does not cover the assistant                                                 | —                                   | Load test                            | SF-05        | P1  |
| M05 | Resource utilization             | PARTIAL      | Avatar lazily loaded; animation loop only while speaking (`W/assistant.js:738-749`, `W/assistant-audio.js:5-6`) | U✔ (`TU/assistant-audio.test.ts`) | Measured CPU and memory        | —            | P2  |
| M06 | Network failure recovery         | PARTIAL      | Stream → whole fallback; rule fallback; abort on barge-in                                                | U✔ (`TU/assistant-stream.test.ts`) | Retry and offline message            | —            | P2  |
| M07 | Offline behaviour assessment     | NOT_VERIFIED | `W/offline/sw-policy.js` has no assistant rule                                                           | —                                   | Assessment                           | —            | P2  |
| M08 | Battery usage                    | NOT_VERIFIED | No measurement                                                                                           | —                                   | Measure on mobile                    | O14          | P3  |
| M09 | Browser compatibility            | PARTIAL      | Feature detection; STT needs Chrome or Edge (`W/assistant-env.js:92`)                                    | —                                   | Browser matrix tests                 | O13          | P1  |
| M10 | Mobile compatibility             | PARTIAL      | iOS unlock; media query for the panel (`W/styles.css` near 3206-3211)                                   | —                                   | Device tests                         | O14          | P1  |
| M11 | Audio device compatibility       | NOT_VERIFIED | No repository evidence found                                                                             | —                                   | Headset/Bluetooth tests              | O14          | P2  |
| M12 | Availability monitoring          | PARTIAL      | Metrics counters; `METRICS_TOKEN`; no alert rules found                                                   | —                                   | Alerts and SLO                       | —            | P1  |
| M13 | Graceful degradation             | IMPLEMENTED  | No key → rules; no STT → typing; no TTS → text; readiness notices                                        | U✔ (`TU/assistant-phase4.test.ts`) | —                                    | —            | —   |

### 6.N UI/UX

| ID  | Feature                        | Status      | Evidence                                                                                               | Tests                               | Missing work                         | Dependencies | P   |
| --- | ------------------------------ | ----------- | ------------------------------------------------------------------------------------------------------ | ----------------------------------- | ------------------------------------ | ------------ | --- |
| N01 | Assistant entry point          | IMPLEMENTED | "Ask AI" FAB (`W/assistant.js:128-133`)                                                                 | —                                   | —                                    | —            | —   |
| N02 | Floating assistant UI          | IMPLEMENTED | `.ai-panel` dialog (`W/assistant.js:114-127`; `W/flat.css:625`)                                         | —                                   | —                                    | —            | —   |
| N03 | Voice waveform                 | MISSING     | A simulated level drives the avatar; no waveform (`W/assistant-audio.js:4-6`)                           | —                                   | Waveform                             | —            | P3  |
| N04 | Listening animation            | IMPLEMENTED | `mic.on`, `ai-state`, avatar listening                                                                  | U✔ (`TU/assistant-avatar.test.ts`) | —                                    | —            | —   |
| N05 | Processing animation           | IMPLEMENTED | Typing dots (`W/assistant.js:615`), "Thinking"                                                         | —                                   | —                                    | —            | —   |
| N06 | Speaking animation             | IMPLEMENTED | Avatar mouth from `amp` (`W/assistant-avatar.js:1-8`)                                                   | U✔ (`TU/assistant-avatar.test.ts`) | —                                    | —            | —   |
| N07 | Conversation interface         | IMPLEMENTED | `role="log"` with `aria-live` (`W/assistant.js:63`)                                                     | —                                   | —                                    | —            | —   |
| N08 | Transcription preview          | IMPLEMENTED | Input and caption while speaking (`W/assistant.js:696-697`)                                             | —                                   | —                                    | —            | —   |
| N09 | Text fallback                  | IMPLEMENTED | Typing always available                                                                                 | —                                   | —                                    | —            | —   |
| N10 | Voice playback controls        | PARTIAL     | On/off only                                                                                             | —                                   | Pause, replay, rate                  | C05, C07     | P2  |
| N11 | Business data cards            | PARTIAL     | `rows` (up to 8) on the rule path (`W/assistant.js:165-175`); model path is text only ("no tables")     | —                                   | Structured cards from model answers  | —            | P1  |
| N12 | Charts and reports             | MISSING     | No repository evidence found (assistant)                                                               | —                                   | Charts in the panel                  | —            | P2  |
| N13 | Action proposal cards          | IMPLEMENTED | `ask()` card with values (`W/assistant.js:233-253`)                                                     | U✔ (logic: `TU/assistant-confirm.test.ts`) | —                             | —            | —   |
| N14 | Confirmation interface         | IMPLEMENTED | Confirm/Cancel, final notes (`W/assistant.js:191-213,245-247`); see SF-01 for `sign_out`               | U✔ (logic)                         | DOM test                             | —            | —   |
| N15 | Error states                   | IMPLEMENTED | `warn`/`err` kinds, voice errors, status line                                                           | —                                   | —                                    | —            | —   |
| N16 | Mobile responsive layout       | PARTIAL     | Media query rules for `.ai-panel` (`W/styles.css`)                                                      | —                                   | Device verification                  | O14          | P1  |
| N17 | Accessibility                  | PARTIAL     | ARIA, reduced motion (`W/flat.css:764`, `W/assistant-avatar.js:139`)                                     | —                                   | WCAG audit; focus management         | A08          | P1  |

### 6.O Testing and Release

| ID  | Feature                         | Status       | Evidence                                                                                                       | Tests                     | Missing work                                    | Dependencies     | P   |
| --- | ------------------------------- | ------------ | -------------------------------------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------- | ---------------- | --- |
| O01 | Unit tests                      | IMPLEMENTED  | 14 files; **124/124 passed in this audit**                                                                     | U✔                       | Browser path of `sign_out` (SF-01)              | —                | —   |
| O02 | API tests                       | NOT_VERIFIED | 4 files, 23 tests (`TA/assistant-*.test.ts`); not run (database needed)                                         | A·                        | Run in CI against the disposable database        | MD-08            | P0  |
| O03 | Voice recognition tests         | PARTIAL      | Text-parser tests only                                                                                          | U✔                       | Recorded-audio tests                            | —                | P1  |
| O04 | Text-to-speech tests            | PARTIAL      | Voice state and barge-in only                                                                                   | U✔                       | Synthesis checks per language                   | —                | P2  |
| O05 | Multilingual tests              | PARTIAL      | 9 multilingual eval cases (hi, Hinglish, 1 mr); NLU unit tests; none for the other 20 languages                 | U✔, EV                   | Per-language suites                             | —                | P1  |
| O06 | Accent tests                    | MISSING      | No repository evidence found                                                                                    | —                         | Accent corpus                                   | O03              | P1  |
| O07 | Conversation tests              | PARTIAL      | `keepTurns` tests; eval cases are mostly single-turn with mocks                                                 | U✔, EV                   | Multi-turn evals                                | —                | P1  |
| O08 | AI evaluation                   | PARTIAL      | Harness and 67 cases; baseline 67/67 with the CLI provider (SF-08)                                              | EV                        | Live run on the production configuration         | API key          | P0  |
| O09 | Hallucination tests             | PARTIAL      | 6 grounding cases                                                                                               | EV                        | Larger set                                      | O08              | P1  |
| O10 | Security tests                  | PARTIAL      | Catalogue review and fitness unit tests; writes guard API test; 14 safety evals                                 | U✔, A·, EV               | Adversarial / red-team suite                    | —                | P0  |
| O11 | Tenant isolation tests          | NOT_VERIFIED | `tests/integration/isolation.test.ts` exists, not run; nothing assistant-specific                              | A·                        | Assistant cross-tenant test                     | —                | P0  |
| O12 | Business-action safety tests    | PARTIAL      | Exhaustive confirmation model tests (U✔); confirmation API test (A·)                                           | U✔, A·                   | DOM-level tests including `sign_out`            | —                | P0  |
| O13 | Browser tests                   | MISSING      | `e2e/specs` has 3 specs, none for the assistant                                                                 | —                         | Assistant E2E                                   | —                | P1  |
| O14 | Real-device tests               | MISSING      | No repository evidence found                                                                                    | —                         | Device matrix                                   | —                | P1  |
| O15 | Performance tests               | MISSING      | No repository evidence found (assistant)                                                                        | —                         | Latency and load                                | —                | P1  |
| O16 | Regression tests                | PARTIAL      | Eval regression gate (`evals/assistant/README.md`); `npm test`                                                  | U✔                       | Gate wired in CI                                | MD-08            | P0  |
| O17 | UAT                             | MISSING      | No repository evidence found                                                                                    | —                         | UAT plan and sign-off                           | —                | P1  |
| O18 | Monitoring                      | PARTIAL      | As M12                                                                                                          | —                         | Alerts                                          | —                | P1  |
| O19 | Production release approval     | BLOCKED      | Pending: VF-01, VF-02, VF-03, VF-04, VF-06, VF-10, MD-03, MD-08 (`DA/closure/OWNER_DECISION_REGISTER.md:13-20`) | —                         | Owner decisions                                 | Owner            | P0  |

---

## 7. Existing Implementation Evidence (Index)

| Area                         | File (clickable)                                                                                              | Key symbols                                                      |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Panel, voice, tool loop      | [apps/web/src/assistant.js](../../apps/web/src/assistant.js)                                                  | `mountAssistant`, `say`, `listen`, `think`, `askModel`, `ask`    |
| Confirmation model           | [apps/web/src/assistant-confirm.js](../../apps/web/src/assistant-confirm.js)                                  | `classifyReply`, `NEGATIVE_EXACT`, `createConfirmations`         |
| Browser tools                | [apps/web/src/assistant-tools.js](../../apps/web/src/assistant-tools.js)                                      | `makeTools`, `shrink`                                            |
| Read allow-list              | [apps/web/src/assistant-paths.js](../../apps/web/src/assistant-paths.js)                                      | `READ_OK`, `READ_NO`, `readAllowed`                              |
| Screen control               | [apps/web/src/assistant-page.js](../../apps/web/src/assistant-page.js)                                        | `scanPage`, `fillField`, `searchPage`, `highlight`, `isSecret`   |
| Rule NLU                     | [apps/web/src/assistant-nlu.js](../../apps/web/src/assistant-nlu.js)                                          | `parseCommand`, `normalize`, `findAmount`, `SPEECH_TAG`          |
| Voice state                  | [apps/web/src/assistant-audio.js](../../apps/web/src/assistant-audio.js)                                      | `createVoiceState`, `bargeIn`, `unlockAudio`, `createCycleTimer` |
| Memory / session             | [assistant-memory.js](../../apps/web/src/assistant-memory.js), [assistant-session.js](../../apps/web/src/assistant-session.js) | `keepTurns`; `createSession` (unwired)              |
| Environment notices          | [apps/web/src/assistant-env.js](../../apps/web/src/assistant-env.js)                                          | `readiness`, `permissionNotice`                                  |
| Voice cart                   | [voice-capture.js](../../apps/web/src/voice-capture.js), [modules/ai/src/domain/voice.ts](../../modules/ai/src/domain/voice.ts) | `captureSpeech`, `parseVoiceOrder`                    |
| API edge                     | [apps/api/src/assistant.controller.ts](../../apps/api/src/assistant.controller.ts)                            | `capabilities`, `chat`, `chatStream`                             |
| Orchestrator                 | [apps/api/src/assistant-orchestrator.ts](../../apps/api/src/assistant-orchestrator.ts)                        | `admit`, `guard`, `review`, `record`                             |
| Tools and prompt             | [apps/api/src/assistant-core.ts](../../apps/api/src/assistant-core.ts)                                        | `TOOLS`, `SYSTEM`, `validateConversation`, `StreamAssembler`     |
| Tool catalogue               | [apps/api/src/assistant-catalogue.ts](../../apps/api/src/assistant-catalogue.ts)                              | `TOOL_META`, `reviewToolRequests`, `normaliseArgs`               |
| Reasoning adapters           | [apps/api/src/assistant-reasoning.ts](../../apps/api/src/assistant-reasoning.ts)                              | `createApiReasoning`, timeouts                                   |
| Configuration                | [apps/api/src/config.ts](../../apps/api/src/config.ts)                                                        | `allowWrites` (line 52)                                          |
| Governance                   | [modules/ai/src/application/recommendations.ts](../../modules/ai/src/application/recommendations.ts)          | `assertAiAllowed` (140), `logInvocation` (148)                   |
| Digest / insights            | [apps/api/src/ai-insights.controller.ts](../../apps/api/src/ai-insights.controller.ts), [apps/api/src/ai-jobs.ts](../../apps/api/src/ai-jobs.ts) | `digest`, weekly insights                       |
| Evals                        | [evals/assistant/README.md](../../evals/assistant/README.md), [baseline.json](../../evals/assistant/baseline.json) | 67 cases, CLI baseline                                       |

---

## 8. Missing and Partially Implemented Features

**MISSING (25):** B04 continuous input, B05 noise handling, B08 multiple speakers, C03 voice options, C05 speed, C06 pitch, C07 pause/resume, C12 streaming voice, E08 context reset, E11 preferences, E12 summarization, F05 navigate back, H06 notification summaries, H08 contextual suggestions, H09 follow-up reminders, J02 user preferences, J08 context deletion, L03 audio retention policy, N03 waveform, N12 charts, O06 accent tests, O13 browser tests, O14 real-device tests, O15 performance tests, O17 UAT.

**PARTIAL (95), the ones that matter most:** I03/I04/I05/I06/I08/I10/I12/I15 (no server-side proposal; SF-01; SF-02), J09/L01/L04 (privacy notice and external processing), L06 (no chat permission), L13 (in-memory limiter), D03/D05/D10 (Marathi depth, spoken-language detection, English-only rule replies), E13 (no runtime grounding check), G02/G07/G10 (purchase, supplier, P&L not described or evaluated), O05/O08/O10/O12 (test depth). Every PARTIAL item and its missing work is listed in section 6.

---

## 9. Documentation-Only Features

**Count: 0.** No feature is described in the documents as **existing** without code behind it. The assistant documents use `[V]/[P]/[U]` marks, and their `[P]` items are counted above as PLANNED or MISSING. Two kinds of documentation drift were found instead:

- Code comments say a spoken or typed "Yes" confirms (`W/assistant.js:5`, `W/assistant-tools.js:3`), which contradicts the implemented policy (SF-04).
- The server-side approval work (WP-T3b) appears only in planning documents and in an untracked scratch file (`.tmp-smoke/wp-t3b-demo.ts`). It is not in the audited source tree and is **not** counted as implemented.

---

## 10. Security and Privacy Gaps

| #  | Gap                                                                                       | Items                 | P  |
| -- | ----------------------------------------------------------------------------------------- | --------------------- | -- |
| 1  | No server-side proposal, binding, audit or expiry for chat writes                         | I03-I06, I08, I10, I12, I15 | P0 |
| 2  | The `sign_out` tool treats a cancel or a block as consent                                  | SF-01, I05            | P0 |
| 3  | No speech privacy notice; external speech and model processing not approved               | J09, L01, L02, L04, VF-03, PD-09 | P0 |
| 4  | No audio retention policy                                                                  | L03                   | P0 |
| 5  | The security review was not independent (owner acting in all roles, by declaration)      | L17                   | P0 |
| 6  | Any signed-in person can chat (no `ai.assistant.use`)                                     | L06, VF-10            | P1 |
| 7  | Per-process rate limiter                                                                   | L13, SF-05            | P1 |
| 8  | Personal data in tool results reaches the external model unmasked                         | L11                   | P1 |
| 9  | No adversarial prompt-injection suite                                                     | L09, O10              | P1 |
| 10 | Assistant idle expiry not wired                                                            | L14, SF-03            | P1 |

Existing controls that this audit confirms and that **must not be weakened**: fail-closed `chatWrites` (`API/assistant-orchestrator.ts:105-107`, `W/assistant.js:182-188`), the server-side tool review, the read allow-list, fields that are never submitted or filled when secret, the decision log without text, and fixed error sentences.

---

## 11. UI/UX Gaps

N03 waveform, N10 playback controls, N11 structured cards from model answers, N12 charts, N16/N17 device and accessibility verification, A08 focus management, H08 contextual suggestions, E08 "new conversation" control, D12 the assistant panel's own strings are not translated.

---

## 12. Voice and Multilingual Gaps

- **Recognition:** browser only. No continuous mode, wake word, VAD, noise handling, vocabulary biasing or ASR confidence (B04-B06, B11-B13).
- **Synthesis:** no voice, rate, pitch or pause choice, no streaming speech, and minimal pronunciation (C03-C07, C10, C12).
- **Languages:** STT uses the screen language rather than the spoken one (D05). Rule-path replies are English only (SF-06). Marathi coverage is thin (D03). There are no tests for 20 of the 23 languages (O05). Equal voice quality across the 23 languages is **not verified and not claimed**.

---

## 13. AI Capability Gaps

No runtime check of figures against tool results (E13). No source or as-of time on answers (FR-CNV-06). No structured entity resolution (E03). No conversation summaries (E12). No preferences or long-term memory (J02, J06). Several report endpoints are not described to the model (G02, G07, G10, G11). The model cannot read the finance area (SF-07, owner decision). Not proactive (H01-H10).

---

## 14. Testing Gaps

API tests were not run in this audit (O02). No CI workflow (SF-09). Eval baseline from the CLI provider only (SF-08). No audio, accent, browser, device, performance or UAT tests (O03, O06, O13-O15, O17). No DOM-level test of the confirmation cards (this is how SF-01 went unnoticed). No assistant-specific tenant isolation test (O11).

---

## 15. Platform Feasibility Dependencies

### 15.1 Browser platform limits (verified from code)

| Capability                                   | Status in a web app                                                                     |
| -------------------------------------------- | --------------------------------------------------------------------------------------- |
| Background or lock-screen listening          | Not possible in a browser tab: needs a native shell (A04, A05)                         |
| Speech recognition                           | Chrome/Edge only (`W/assistant-env.js:92`); HTTPS required (`W/assistant-env.js:88-90`) |
| Speech recognition processing location       | Decided by the browser vendor, outside repository control (L02)                         |
| Audio autoplay on iOS                        | Needs a tap to unlock (`W/assistant-audio.js:112-127`)                                  |
| OS-level device actions                      | Not available and not implemented (section 6.F)                                         |

### 15.2 Owner decisions that gate work

PD-09 (speech notice, external processing), PD-19 (wake phrase), VF-01 (where server-side approval is enforced), VF-02 (approval record), VF-03 (external reasoning service terms and residency), VF-04 (control level of `add_customer`), VF-06 (error codes), VF-10 (chat permission), MD-03 (numeric limits), MD-08 (CI gate). Sources: `DA/closure/OWNER_DECISION_REGISTER.md:13-20`, `DA/prs/15-mvp-scope-definition.md:23`, `DA/prs/16-release-roadmap.md:22`.

### 15.3 `ASSISTANT_ALLOW_CHAT_WRITES` verification

| Location                         | Finding                                                                      |
| -------------------------------- | ---------------------------------------------------------------------------- |
| `apps/api/src/config.ts:52`      | `allowWrites = env.ASSISTANT_ALLOW_CHAT_WRITES === 'true'`: default OFF       |
| `.env.example:39`                | Commented out                                                                |
| `.env`, `.env.assistant`, `.env.assistant.example` (local, ignored) | Key not present (only this key was searched) → OFF |
| `infra/docker/compose.yml`, `infra/aws/compose.yml` | Key not present → OFF                                         |
| Browser                          | Asks `/assistant/capabilities` before every write proposal; fails closed (`W/assistant.js:182-188`) |

---

## 16. Prioritized Implementation Roadmap (Proposed, Not Started)

Every work package below is a **proposal**. None was started. Each one needs approval through the change control in `DA/governance/10-engineering-change-control-policy.md`.

### P0: Foundation, security and core voice

**WP-S0-1: Repair the `sign_out` confirmation (SF-01)**
- Objective: model-requested sign-out runs only after its own Confirm control.
- Functional requirements: `sign_out` proceeds only on `=== true`. It does not depend on the business-write switch, or, if it does, it is refused rather than run.
- Technical dependencies: none.
- Documentation: update the comment drift (SF-04).
- Implementation scope: `W/assistant-tools.js` (one condition); possibly how `confirmAsk` treats class-A confirmations.
- Testing: unit test of `makeTools().sign_out` with a stub `confirm` returning each reason; DOM test of cancel.
- Security: restores the contract in `TOOL_META.sign_out.confirm = 'card'`.
- Acceptance: cancelled, blocked, closed, expired and replaced never sign out.
- Approvals: change class per the governance policy.

**WP-S0-2: Server-side proposal and governed execution (WP-T3b)**
- Objective: a business write runs only from a server-stored, immutable proposal that the same person confirms.
- Functional requirements: a proposal record (action, arguments hash, actor, tenant, expiry); a confirm endpoint that rechecks permission; execution in one transaction; idempotency; audit of propose, confirm, cancel and expire.
- Technical dependencies: VF-01, VF-02, VF-04; database migration (separately approved).
- Documentation: contract updates in `DA/contracts`.
- Implementation scope: API, `modules/ai` approval, browser card.
- Testing: API tests for replay, expiry, cross-tenant access, changed arguments, revoked permission.
- Security: spoken or typed words never confirm; the flag stays OFF until the package is accepted.
- Acceptance: all of I03-I06, I08, I10, I12 and I15 IMPLEMENTED with executed tests.
- Approvals: owner (VF-01, VF-02, VF-04), migration approval, security review.

**WP-S0-3: Wire proposal expiry and the session lifecycle (SF-02, SF-03)**
- Objective: pending proposals expire; sessions end and reset.
- Requirements: a timer calls `confirmations.expire()`; `createSession` is wired; a "new conversation" control; history cleared on close or sign-out (as decided).
- Dependencies: WP-F4 decision, MD-03 values.
- Testing: unit and DOM tests. Security: smaller replay window. Acceptance: I12, E08, J05, L14.
- Approvals: owner (visible behaviour change).

**WP-S0-4: Speech privacy notice and audio policy**
- Objective: FR-VOI-11 first-use disclosure and a written audio and conversation policy.
- Dependencies: PD-09, VF-03. Documentation: privacy text in all supported UI languages.
- Testing: the notice is shown once and before the first mic use; consent is recorded.
- Acceptance: J09, L01, L03 IMPLEMENTED; L02 and L04 unblocked by a recorded decision.
- Approvals: Data Protection Owner.

**WP-S0-5: Test and release gates**
- Objective: assistant tests and evals run automatically.
- Scope: CI workflow (MD-08); run the API tests against the disposable database; live eval on the production provider configuration; an assistant-specific tenant isolation test.
- Acceptance: O02, O08, O11 and O16 have executed results; the release checklist references them.
- Approvals: engineering lead; independent security review (L17).

### P1: Core conversational and business assistant

| WP      | Objective                                         | Key requirements                                                                    | Dependencies     | Testing                         | Acceptance           |
| ------- | ------------------------------------------------- | ----------------------------------------------------------------------------------- | ---------------- | ------------------------------- | -------------------- |
| WP-P1-1 | Spoken read-back and low-confidence re-ask        | Use ASR confidence; read back amounts and names before the card                     | B13              | Unit and recorded-audio tests   | B10, B13, B14        |
| WP-P1-2 | Localized rule-path replies                       | Reply strings through i18n; at least EN/HI/MR                                       | i18n source      | Unit and eval                   | D10, SF-06           |
| WP-P1-3 | Spoken-language detection for STT                 | Choose the recognizer language from the person or a setting                         | K01 decision     | Per-language eval               | D05, D07             |
| WP-P1-4 | Grounded answers with source and as-of time       | Tool results carry source and time; figures checked against results                 | —                | Grounding evals                 | E13, FR-CNV-06       |
| WP-P1-5 | Wider business reads                              | Describe and evaluate purchase, supplier, P&L, product performance                  | SF-07 decision   | Evals                           | G02, G07, G10, G11   |
| WP-P1-6 | Shared rate limiter and chat permission           | Limiter shared across instances; `ai.assistant.use`                                  | VF-10, MD-03     | API tests                       | L06, L13             |
| WP-P1-7 | Browser, device, accessibility and performance    | E2E for the assistant, device matrix, WCAG check, latency measurement               | —                | E2E, perf                       | O13-O15, A08, N17, M01-M04 |
| WP-P1-8 | Persistence verification                          | Read back after every write and report the outcome                                  | WP-S0-2          | API tests                       | I13, I14             |

### P2: Personalization and proactive intelligence

Opt-in conversation history and memory with deletion (E07, J02-J08; R1, history policy). Voice preferences: voice, rate, pause (C03, C05, C07, J04). Streaming speech (C12). Structured data cards and charts (N11, N12). Proactive digest and briefings in the panel, opt-in (H01-H08, H10; R1). Contextual suggestions (H08). Masking policy for the model (L11). Testing: per-feature evals, a privacy review for memory. Approvals: history policy and privacy owner.

### P3: Platform-level capabilities

Wake phrase and hands-free listening (A02, A03, B04; PD-19). Background or lock-screen activation through a native shell (A04, A05). Multiple speakers (B08). WhatsApp or email outbound through the assistant (K04, K05; provider approval). Waveform (N03). Battery measurement (M08). Each needs a separate platform and provider approval. **No provider is recommended by this audit.**

---

## 17. Final Completion Scorecard

### 17.1 Status counts

| Status          | Count | Share of 204 |
| --------------- | ----- | ------------ |
| IMPLEMENTED     | 59    | 28.9 %       |
| PARTIAL         | 95    | 46.6 %       |
| DOCUMENTED_ONLY | 0     | 0.0 %        |
| PLANNED         | 6     | 2.9 %        |
| MISSING         | 25    | 12.3 %       |
| BLOCKED         | 6     | 2.9 %        |
| NOT_VERIFIED    | 12    | 5.9 %        |
| NOT_APPLICABLE  | 1     | 0.5 %        |

### 17.2 Separate metrics

| Metric                            | Value                                                                                                                                                                                                                                                                       |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Implementation coverage (strict)  | 59 / 203 applicable = **29.1 %** IMPLEMENTED. With partial work counted as *started* (not complete): 154 / 203 = 75.9 %. Only the strict figure means "done".                                                                                                             |
| Test coverage                     | IMPLEMENTED or PARTIAL items with at least one **executed and passing** unit test in this audit: see section 17.3. API tests (A·) and evals (EV) were not run and are **not** counted.                                                                                    |
| Security verification coverage    | Category L: items with an executed test: L04, L06, L10, L11, L14, L15 = 6 / 17 = **35.3 %**. Only L10 is both IMPLEMENTED and verified by an executed test. Server-side tests that would raise this (L05, L07, L08, L12, L13) were not run.                               |
| Release readiness coverage        | Category O: 1 / 19 IMPLEMENTED (unit tests). The release approval (O19) is BLOCKED. **Not release-ready** as a Siri-class assistant.                                                                                                                                       |
| Documentation coverage            | **Cannot be reliably calculated per item.** 200 Markdown files exist under `docs/assistant`, but they are proposals and governance records, not a per-feature catalogue that matches this checklist. Counting them as coverage would mistake documentation for implementation. |

### 17.3 Test-coverage detail

Items with an executed unit test (marker U✔ in section 6): A09, A10, A12, B07, B10, B11, B12, B13, C08, C09, C13, D01, D02, D03, D04, D06, E01, E02, E03, E04, E05, E06, E15, F01, F02, F03, F06, F08, F09, F10, I01, I02, I03, I04, I05, I09, I10, I11, I12, I14, I16, J01, J05, K02, K10, L04, L06, L10, L11, L14, L15, M02, M05, M06, M13, N04, N06, N13, N14, O01, O03, O04, O05, O07, O10, O12, O16 = **67 items, 32.8 % of 204**. For several of them (A12, I12, J05, L14, N13, N14) the test covers a pure model or logic only, not the wired user interface.

---

## 18. Blockers and Owner Decisions

| #  | Blocker                                                       | Blocks                                   | Owner                                 |
| -- | ------------------------------------------------------------- | ---------------------------------------- | ------------------------------------- |
| 1  | VF-01 enforcement point of server-side approval               | WP-S0-2, chat writes                     | Owner (security, architecture)        |
| 2  | VF-02 approval record for chat proposals                      | WP-S0-2                                  | Owner (data design), migration review |
| 3  | VF-04 control level of `add_customer`                         | WP-S0-2                                  | Owner                                 |
| 4  | VF-03 / PD-09 external reasoning and speech processing        | L02, L04, WP-S0-4, K01                   | Business owner, Data Protection Owner |
| 5  | VF-10 dedicated chat permission                               | L06                                      | M02 module owner                      |
| 6  | MD-03 numeric limits (idle, expiry, rate, answer size)        | WP-S0-3, L13                             | Assistant Platform Lead               |
| 7  | MD-08 CI gate                                                 | O02, O16, release                        | Engineering lead                      |
| 8  | WP-F4 session lifecycle behaviour (history on close)          | SF-03, E08                               | Owner                                 |
| 9  | PD-19 wake phrase                                             | A02, A03                                 | Owner                                 |
| 10 | Independent security reviewer                                 | L17, release                             | Owner                                 |
| 11 | Finance read scope for the assistant                          | G09, SF-07                               | Owner                                 |
| 12 | Native or PWA platform decision                               | A04, A05, M08                            | Owner                                 |

---

## 19. Final Audit Verdict

### **SIRI FEATURE AUDIT COMPLETE**

All 15 categories and all 204 catalogue items were audited and each has exactly one status backed by evidence. Where the evidence could not settle a question (quality, latency, accents, device behaviour, the API tests that need a database), the item is marked NOT_VERIFIED with the reason, so nothing is left unclassified. The verdict applies to the **audit**, not the product.

**Product verdict:** Agro 360 AI has a real, well-guarded text and voice business assistant. It is **not a complete Siri-like assistant**: 29.1 % of the applicable items are fully implemented. Business writes through the assistant are correctly OFF. Before business writes can be switched on, these P0 items need to be done: the `sign_out` confirmation defect, the missing server-side proposal and approval, unwired proposal expiry, the speech privacy notice and audio policy, the CI and test gate, and an independent security review.

---

*End of report. Produced by a read-only audit. No source, configuration, database, dependency or Git state was changed; this file is the only artifact.*
