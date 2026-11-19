# 10 Voice and Multimodal Architecture

Status: **PROPOSED architecture, Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

Logical architecture only. Where speech is processed (on the device or elsewhere) is **undecided** (ADR-AR-12, PD-09, PD-10 of the PRS); the architecture isolates it behind an adapter.

## 1. Voice

```
mic permission -> capture (CMP-02) -> transcript + confidence + language
  -> read-back of amounts, names, quantities  -> normal text turn (same path as typing)
  -> reply text -> sentence units -> speech output (CMP-02) -> audio state
  interruption (tap or speech) -> stop output + abort pending request -> ready
  failure or unsupported -> text fallback (always available)
```

| Concern                      | Architecture rule                                                                                             | Existing [V]                                                     |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Speech input and recognition | Adapter behind CMP-02; the rest of the system sees only text, confidence and language                         | Browser capture, text only reaches server [V `voice-capture.js`] |
| Language detection           | Per message, from CMP-13; speech language selectable among English, Hindi, Marathi                            | Language tags per language [V]                                   |
| Interruption                 | Tap or speech clears the audio queue and aborts the request                                                   | Built [V], unmeasured on devices                                 |
| Spoken response              | Sentence-level speaking is allowed; numbers read as amounts                                                   | Speaks whole text [V `assistant.js:139`]; sentence-level [U]     |
| Audio state                  | idle, listening, thinking, speaking, error; one owner (CMP-02)                                                | Shared status in `assistant-audio.js` [V]                        |
| Permission handling          | Notice and consent before first microphone use; blocked permission leads to typing                            | Notices exist [V `assistant-env.js`]; consent record [P]         |
| Text fallback                | Every voice feature has a typed equivalent                                                                    | [V]                                                              |
| Safety                       | Voice-derived arguments are read back; a spoken yes is not confirmation of a write; transcripts are untrusted | [P]                                                              |
| Audio storage                | The platform stores no audio                                                                                  | [V comment: audio never reaches the server]                      |

The existing voice-to-cart parser (`modules/ai/src/domain/voice.ts`, `POST /ai/voice/parse`) is reused for billing speech; it is a pure text parser.

## 2. Visual

CMP-03 (avatar states, reduce-motion, plain mode) is existing [V]. CMP-04 (3D, camera overlay, AR) is optional, lazily loaded after sign-in, switchable, and the page works with it missing [V rule in `web-ar-assistant.md`]. Camera starts only on an explicit tap; denial leaves everything working; no frame leaves the device unless a separate approved multimodal flow says so. AR and advanced visuals are independent of the business assistant: no business component imports them.

## 3. Multimodal

```
attachment (image or document) + purpose -> size and type limits -> CMP-18 routes to the existing analysis
  -> structured extraction with confidence -> validation (format, arithmetic, duplicates) -> person reviews and edits
  -> confirmation -> DRAFT in the owning module (never posted)
```

| Input                         | Existing route [V]                                                  | Rule                                                            |
| ----------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------- |
| Supplier invoice photo or PDF | `ai-ocr.controller.ts` draft bill flow, validation, duplicate check | Draft only; confirmation required                               |
| Product label photo           | label scan in `ai-ocr.controller.ts`                                | Suggestion only                                                 |
| Shelf photo                   | `shelf-vision.ts`                                                   | Advisory; photo kept as hash only                               |
| Crop or pest photo            | `agro-vision.ts`                                                    | Guidance only from approved knowledge; qualified sign-off rules |
| Document classification       | `ai-ocr.controller.ts`                                              | Filed after confirmation                                        |
| Audio files, voice notes      | none                                                                | Future                                                          |

Rules: text inside images is untrusted; provider off means a clear refusal and never invented output [V per M15 notes]; retention follows existing rules; images inside chat requests are out of scope until decided (PRS D-15 in the baseline).
