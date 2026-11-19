# 01 Product Capability Decomposition

Status: **PLANNING, Prompt 11. Documentation only: no source, test, dependency, schema, migration, workflow or configuration was changed. Nothing is approved by this document; owner decisions are listed in `09`.** Baseline AST-BL-001 version 1.1.0 is preserved. Scope: AGRO 360 AI only; School, Pharma Store and Hotel Management are excluded.

## Frozen product decisions applied

| Decision           | Value                                                                                                                                                                                                                                                                                                                                     | Source or note                                                           |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Interaction modes  | Text and Voice                                                                                                                                                                                                                                                                                                                            | Prompt 11                                                                |
| Languages          | D-I02 APPROVED: English, Hindi and Marathi are committed assistant-quality languages; Hinglish input understanding and testing are mandatory; all existing application languages are preserved; a clear fallback wherever assistant capability is unavailable for a language; no assistant-quality claim for unverified languages         | Prompt 11; D-I02                                                         |
| Autonomy           | Mixed. D-I01 APPROVED: reads, navigation and draft preparation may run automatically when authorised; every business write needs confirmation; financial, approval and irreversible actions need explicit confirmation; a draft is not an executed transaction                                                                            | Prompt 11; D-I01 (consistent with owner decisions 4 and 5 and FR-VOI-10) |
| Voice confirmation | A spoken yes is never enough; a tap is required                                                                                                                                                                                                                                                                                           | Owner decision 5 (decisions/README.md), FR-VOI-10                        |
| Technology         | None newly selected; existing repository capabilities only. D-I04 APPROVED: the existing browser-native speech capability is the planning baseline; no new speech provider and no server-side audio processing without separate owner approval; browser and vendor processing, privacy, retention and terms must be verified and are OPEN | Prompt 11, ADR-AR-03, ADR-AR-12, D-I04                                   |

## Thirteen capabilities mapped to work packages

Each capability was checked against the existing architecture. None needs a new module: all sit in the browser assistant (`apps/web/src/assistant*.js`), the assistant API boundary (`apps/api/src/assistant-*.ts`) and the M15 domain (`modules/ai`).

| #   | Capability                                        | Work packages  | Architecture finding                                                                                           |
| --- | ------------------------------------------------- | -------------- | -------------------------------------------------------------------------------------------------------------- |
| 1   | Dual-mode interaction architecture                | WP-I01         | New pure model over existing panel; no new module                                                              |
| 2   | Text conversation experience                      | WP-I02         | Exists in assistant.js; gap review                                                                             |
| 3   | Voice interaction lifecycle                       | WP-I03         | Exists (push-to-talk, read-aloud); make explicit and test                                                      |
| 4   | Multilingual input and response handling          | WP-I04         | Partly exists (nlu, i18n); language status register, fallback and tests (D-I02 approved)                       |
| 5   | Hinglish understanding and normalization          | WP-I05         | Exists in nlu and voice.ts; grow and normalise                                                                 |
| 6   | Speech recognition and speech response quality    | WP-I06         | Browser-native capability (D-I04 approved baseline); vendor processing and terms unverified; measurement first |
| 7   | Conversation continuity and session lifecycle     | WP-I07         | WP-F4 built, unconnected; idle limit approved (D-I03: 30 minutes); wiring needs an explicit start              |
| 8   | Interrupt, resume and cancellation                | WP-I08         | Barge-in exists; resume undefined (D-I05)                                                                      |
| 9   | Voice failure and text fallback                   | WP-I09         | Exists in part; complete and test                                                                              |
| 10  | Current application, page and user-role context   | WP-I10         | Token facts exist; hints and bundle gated                                                                      |
| 11  | Accessibility and interaction-state feedback      | WP-I11         | Partly exists (aria, Ctrl+J); levels open (D-I07)                                                              |
| 12  | Security, privacy, authorization and auditability | WP-I12, WP-I13 | Existing controls; consent and control-level table (D-I01 approved) new                                        |
| 13  | Observability and operational failure handling    | WP-I14         | Metrics exist server-side; browser events need a decision                                                      |

## Language status register (D-I02 APPROVED)

| Group                       | Languages                                                                                                                  | Assistant commitment                                                                                                    | Evidence needed to change                                          |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Committed assistant-quality | English, Hindi (Devanagari), Marathi (Devanagari)                                                                          | Yes: acceptance cases must pass                                                                                         | n/a                                                                |
| Mandatory input form        | Hinglish (Hindi in Latin letters), including mixed-language sentences                                                      | Understanding and testing mandatory; not a separate reply language unless the owner decides so                          | n/a                                                                |
| Preserved, not committed    | Every other existing application language (23 listed in `apps/web/src/i18n-data.js`, 23 speech tags in `assistant-nlu.js`) | No removal; interface and device speech tags keep working; assistant capability falls back (see `02`); no quality claim | Passing cases for the language and owner approval of its promotion |

## Already existing in the repository [V]

| Area                         | Evidence                                                                                                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Push-to-talk and read-aloud  | `apps/web/src/assistant.js` uses the browser recognition and speech synthesis objects when present (listen function, speak function, `SPEECH_TAG`)                                           |
| Voice state and cycle timing | `apps/web/src/assistant-audio.js` (`createCycleTimer`, voice state, barge-in)                                                                                                                |
| Language and Hinglish rules  | `apps/web/src/assistant-nlu.js` (English, Hinglish, Devanagari Hindi and Marathi; 48 language words), `modules/ai/src/domain/voice.ts` (voice to cart draft; audio never reaches the server) |
| Interface languages          | `apps/web/src/i18n.js`, `i18n-data.js`: 23 languages listed                                                                                                                                  |
| Evaluation set               | `tests/unit/assistant-eval.test.ts` with tags `hi`, `mr`, `hinglish`, `safety`, `injection` and minimum counts                                                                               |
| Accessibility basics         | live regions, dialog role, labelled buttons, Ctrl+J and Escape in `assistant.js`                                                                                                             |
| Session model (WP-F4)        | `apps/web/src/assistant-session.js`, 5 tests, unconnected                                                                                                                                    |
| Foundation controls          | orchestrator, tool catalogue and review, reasoning port (Prompt 09)                                                                                                                          |

## Not existing [V]

Server-side speech services (`services/voice` is empty), conversation persistence, a consent notice before first microphone use, a stated device matrix, measured voice targets.
