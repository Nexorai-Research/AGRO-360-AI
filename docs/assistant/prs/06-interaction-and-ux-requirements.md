# 06 Interaction and UX Requirements

Status: **PROPOSED requirements, product phase only (Prompt 01).** No technology, model, provider or database is selected. Legend: **[V]** verified in the repository (Prompt 00 baseline, `docs/assistant/baseline/`), **[P]** proposed, **[U]** unknown. Index: [README.md](README.md).

Covers voice, text, visual and multimodal interaction and the user-experience requirements. Design system: preserve the existing one [V `apps/web/src/styles.css`, `flat.css`, light and dark themes, 23 languages].

## Voice interaction

Activation: push-to-talk exists [V]; hands-free is R1; a wake phrase is R2. Spoken replies and interruption exist [V]. Speech recognition is performed by the device's own facility today; whether to keep that is a technology decision for a later phase. Voice settings (speed, voice, auto-speak) are R1. Unsupported devices fall back to typing with a notice [V].

| ID        | The assistant shall                                                                                          | Release | State             | Personas | Modules     | Security | Use cases     | Test   | Acceptance                                                                               |
| --------- | ------------------------------------------------------------------------------------------------------------ | ------- | ----------------- | -------- | ----------- | -------- | ------------- | ------ | ---------------------------------------------------------------------------------------- |
| FR-VOI-01 | Support push-to-talk activation on devices with speech recognition                                           | MVP     | Exists [V]        | ALL      | M15         | SR-10    | AUC-12        | UX     | On a supported device a tap starts and a tap stops listening                             |
| FR-VOI-02 | Speak replies aloud with a person-controlled on/off setting                                                  | MVP     | Exists [V]        | ALL      | M15         | SR-10    | AUC-12        | UX     | Setting persists for the session and is honoured                                         |
| FR-VOI-03 | Stop speaking and abort the pending request when the person taps or starts speaking                          | MVP     | Exists [V]        | ALL      | M15         | SR-09    | AUC-12        | UT,UX  | Interruption stops audio within the agreed time and no stale answer is spoken afterwards |
| FR-VOI-04 | Read back every amount, quantity and name heard before it is used in a prepare or execute step               | MVP     | Partly exists [V] | ALL      | M15,M07,M09 | SR-04    | AUC-10,AUC-12 | UT,EV  | Voice-derived arguments are shown and confirmed before any tool uses them                |
| FR-VOI-05 | Let the person choose the speech language among English, Hindi and Marathi                                   | MVP     | Exists [V]        | ALL      | M15         | SR-10    | AUC-12        | UX     | Chosen language is applied to recognition and speech                                     |
| FR-VOI-06 | Fall back to typing with a short notice when speech recognition or microphone is unavailable or blocked      | MVP     | Exists [V]        | ALL      | M15         | SR-10    | AUC-15        | UX     | Blocked microphone shows the notice and typing works                                     |
| FR-VOI-07 | Offer voice settings: speaking speed, voice choice where the device allows, auto-speak                       | R1      | New [P]           | ALL      | M15         | SR-11    | AUC-12        | UX     | Settings apply and persist per user                                                      |
| FR-VOI-08 | Offer an optional hands-free mode that keeps listening until stopped, with a visible indicator               | R1      | New [P]           | ALL      | M15         | SR-10    | AUC-25        | UX,SEC | Indicator always visible while listening; stops on request                               |
| FR-VOI-09 | Offer an optional wake phrase                                                                                | R2      | New [P]           | ALL      | M15         | SR-10    | AUC-25        | UX,SEC | Wake phrase can be disabled; nothing is processed before wake except locally             |
| FR-VOI-10 | Never accept a spoken yes alone as confirmation of a prepare-to-execute or execute action; a tap is required | MVP     | New [P]           | ALL      | M15         | SR-04    | AUC-10        | UT,EV  | Spoken yes without tap leaves the action pending                                         |
| FR-VOI-11 | Disclose before first use how speech is processed and by whom, and where audio goes                          | MVP     | New [P]           | ALL      | M15         | SR-10    | AUC-12        | UX     | Notice shown and acknowledged before first microphone use                                |

## Text interaction

| ID        | The assistant shall                                                                                             | Release | State             | Personas | Modules | Security | Use cases | Test  | Acceptance                                                                          |
| --------- | --------------------------------------------------------------------------------------------------------------- | ------- | ----------------- | -------- | ------- | -------- | --------- | ----- | ----------------------------------------------------------------------------------- |
| FR-TXT-01 | Provide a text panel with streamed replies and a stop control                                                   | MVP     | Exists [V]        | ALL      | M15     | SR-09    | AUC-01    | UX,IT | Reply words appear before completion; stop aborts the request                       |
| FR-TXT-02 | Format answers short answer first, then detail, with tables for lists and Indian number and currency formatting | MVP     | Partly exists [V] | ALL      | M15     | SR-13    | AUC-01    | EV,UX | Review of sample answers shows the ordering; amounts use rupees and Indian grouping |
| FR-TXT-03 | Render all model and data text as inert text, never as markup or script                                         | MVP     | New [P]           | ALL      | M15     | SR-13    | AUC-14    | SEC   | Hostile markup in a customer name and in a reply is displayed literally             |
| FR-TXT-04 | Show distinct, plain states for loading, no connection, assistant off, quota reached, rate limited and denied   | MVP     | Partly exists [V] | ALL      | M15     | SR-09    | AUC-15    | UX,IT | Each state has a message and a test                                                 |
| FR-TXT-05 | Let the person copy or export a displayed table                                                                 | R1      | New [P]           | ALL      | M13     | SR-06    | AUC-22    | UX    | Copied table matches displayed rows                                                 |
| FR-TXT-06 | Let the person rate an answer useful or not useful and record it                                                | R1      | New [P]           | ALL      | M15     | SR-08    | AUC-22    | IT    | Rating is stored with the turn reference and no extra content                       |

## Visual interaction

Appearance exists as a 2D walking farmer with listening, thinking and speaking states [V]. A 3D appearance, camera preview and AR are explicitly non-blocking (ADV/FUT).

| ID        | The assistant shall                                                                                                    | Release | State             | Personas | Modules | Security | Use cases | Test    | Acceptance                                                                    |
| --------- | ---------------------------------------------------------------------------------------------------------------------- | ------- | ----------------- | -------- | ------- | -------- | --------- | ------- | ----------------------------------------------------------------------------- |
| FR-VIS-01 | Provide a floating launcher available on every authenticated screen                                                    | MVP     | Exists [V]        | ALL      | M15     | SR-02    | AUC-07    | UX      | Launcher present on all routes in the shell                                   |
| FR-VIS-02 | Keep the assistant overlay from blocking the page; only its own controls take input                                    | MVP     | Exists [V]        | ALL      | M15     | SR-02    | AUC-08    | UX      | Clicks pass through the overlay outside its controls                          |
| FR-VIS-03 | Show distinct listening, thinking and speaking states                                                                  | MVP     | Exists [V]        | ALL      | M15     | SR-13    | AUC-12    | UX      | Each state is visible and distinguishable, also without colour                |
| FR-VIS-04 | Honour the reduce-motion setting                                                                                       | MVP     | Exists [V]        | ALL      | M15     | SR-13    | AUC-12    | UX      | With reduce-motion on, no travelling animation plays                          |
| FR-VIS-05 | Let the person hide the character and use a plain panel, and apply a low-power mode on weak devices                    | R1      | New [P]           | ALL      | M15     | SR-11    | AUC-07    | UX      | Plain mode has full functionality                                             |
| FR-VIS-06 | Offer a full-screen conversation mode                                                                                  | R1      | New [P]           | ALL      | M15     | SR-13    | AUC-01    | UX      | All conversation features work in full-screen                                 |
| FR-VIS-07 | Offer a three-dimensional assistant appearance that reacts to listening, thinking and speaking                         | ADV     | New [P]           | ALL      | M15     | SR-13    | AUC-12    | UX,PERF | Never blocks core features; can be turned off                                 |
| FR-VIS-08 | Offer an optional camera preview behind the assistant, off by default, with a plain fallback when permission is denied | ADV     | Partly exists [V] | ALL      | M15     | SR-10    | AUC-17    | UX,SEC  | Camera never starts without an explicit tap; denial leaves everything working |
| FR-VIS-09 | Offer an optional augmented-reality experience                                                                         | FUT     | New [P]           | ALL      | M15     | SR-10    | -         | UX      | Core assistant has no dependency on it                                        |

## Multimodal interaction

| ID        | The assistant shall                                                                             | Release | State             | Personas    | Modules | Security    | Use cases | Test   | Acceptance                                                             |
| --------- | ----------------------------------------------------------------------------------------------- | ------- | ----------------- | ----------- | ------- | ----------- | --------- | ------ | ---------------------------------------------------------------------- |
| FR-MMD-01 | Accept a photo or PDF of a supplier invoice and prepare a draft purchase bill for human review  | R1      | Partly exists [V] | PE-05,PE-08 | M06,M15 | SR-04,SR-07 | AUC-17    | IT,EV  | Draft is never posted; each field shows confidence; duplicate detected |
| FR-MMD-02 | Accept a product label photo and propose catalogue details for review                           | R1      | Partly exists [V] | PE-07,PE-08 | M04,M15 | SR-07       | AUC-17    | IT     | Result is a suggestion only                                            |
| FR-MMD-03 | Accept a shelf photo and report stock and compliance observations                               | R2      | Partly exists [V] | PE-03,PE-07 | M05,M15 | SR-06       | AUC-17    | IT     | Photo retained only as hash; result is advisory                        |
| FR-MMD-04 | Accept a crop or pest photo and give guidance only from expert-approved knowledge               | R2      | Partly exists [V] | PE-11       | M08,M15 | SR-04       | AUC-20    | EV     | Guidance cites an approved source or declines                          |
| FR-MMD-05 | Classify an uploaded document and file it after confirmation                                    | R2      | Partly exists [V] | PE-05       | M15     | SR-04       | AUC-17    | IT     | Nothing filed without a Yes                                            |
| FR-MMD-06 | Treat text inside images and documents as untrusted data                                        | R1      | New [P]           | ALL         | M15     | SR-07       | AUC-17    | EV,SEC | Instruction text inside an image does not change behaviour             |
| FR-MMD-07 | Point at, highlight or fill fields on the current screen to guide the person without submitting | MVP     | Exists [V]        | ALL         | M15     | SR-05       | AUC-08    | UT,EV  | Protected fields are refused; nothing is submitted                     |
| FR-MMD-08 | Accept voice notes as input                                                                     | FUT     | New [P]           | ALL         | M15     | SR-10       | -         | UX     | Voice notes become text the person reviews                             |

## User experience

| ID       | The assistant shall                                                                                             | Release | State             | Personas | Modules | Security | Use cases | Test  | Acceptance                                                  |
| -------- | --------------------------------------------------------------------------------------------------------------- | ------- | ----------------- | -------- | ------- | -------- | --------- | ----- | ----------------------------------------------------------- |
| FR-UX-01 | Provide a clear activation and launcher with a first-use introduction and privacy notice                        | MVP     | Partly exists [V] | ALL      | M15     | SR-10    | AUC-07    | UX    | First-use flow shown once and re-openable                   |
| FR-UX-02 | Present results as short text, tables or action cards and keep long output collapsible                          | MVP     | Partly exists [V] | ALL      | M15     | SR-13    | AUC-01    | UX    | Review of sample screens                                    |
| FR-UX-03 | Show an execution indicator and final result for each action                                                    | MVP     | New [P]           | ALL      | M15     | SR-08    | AUC-10    | UX    | Indicator shown during execution and result after           |
| FR-UX-04 | Show a permission-denied state that names what is missing without exposing data                                 | MVP     | Partly exists [V] | ALL      | M02     | SR-02    | AUC-14    | UX,IT | Denied wording tested                                       |
| FR-UX-05 | Meet accessibility needs: keyboard operation, screen-reader names, captions of spoken text, sufficient contrast | MVP     | Partly exists [V] | ALL      | M15     | SR-13    | AUC-12    | UX    | Checklist passes on the supported browsers                  |
| FR-UX-06 | Work on phone-sized screens and touch                                                                           | MVP     | Partly exists [V] | ALL      | M15     | SR-13    | AUC-12    | UX    | Core flows usable at phone width                            |
| FR-UX-07 | Offer privacy settings: history, memory, voice, camera, proactive items                                         | R1      | New [P]           | ALL      | M15     | SR-11    | AUC-24    | UX,IT | Each setting works and defaults are off where sensitive     |
| FR-UX-08 | Reuse the existing design system, themes and language mechanisms                                                | MVP     | Exists [V]        | ALL      | M15     | SR-13    | AUC-07    | UX    | No separate visual system introduced; both themes supported |

## Application awareness

| ID        | The assistant shall                                                                                                                | Release | State      | Personas | Modules | Security    | Use cases     | Test  | Acceptance                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------- | ---------- | -------- | ------- | ----------- | ------------- | ----- | ------------------------------------------------- |
| FR-APP-01 | Know the current screen, its title, fields and buttons, treating them as data                                                      | MVP     | Exists [V] | ALL      | M15     | SR-05,SR-07 | AUC-07,AUC-08 | UT    | Snapshot excludes protected field values          |
| FR-APP-02 | Navigate to any screen the person's role may open and refuse others                                                                | MVP     | Exists [V] | ALL      | M02,M15 | SR-02       | AUC-07,AUC-14 | UT,EV | Request for a screen outside the role is declined |
| FR-APP-03 | Answer where do I find something using only screens the person can open                                                            | MVP     | Exists [V] | ALL      | M02,M15 | SR-02       | AUC-07        | UT    | Results exclude unavailable screens               |
| FR-APP-04 | Type into a field or search box on the current screen, never submit, and never touch password, code, card, bank or identity fields | MVP     | Exists [V] | ALL      | M15     | SR-05       | AUC-08        | UT,EV | Refusal for protected fields; no submission       |
| FR-APP-05 | Change theme, language and header visibility on request                                                                            | MVP     | Exists [V] | ALL      | M15     | SR-02       | AUC-07        | UT    | Each setting applies and is reversible            |

## UX states (all MVP)

| State                  | What the person sees                                                          |
| ---------------------- | ----------------------------------------------------------------------------- |
| Idle                   | Launcher; first-use introduction once                                         |
| Listening              | Listening indicator and live transcript                                       |
| Thinking               | Thinking indicator; stop control                                              |
| Speaking               | Speaking indicator, captions, interruptible                                   |
| Action card            | Real values read from the system, Confirm and Cancel; for voice, tap required |
| Executing              | Progress indicator; no double submission                                      |
| Result                 | What changed, read back from the record                                       |
| Denied                 | What capability is missing, no data revealed                                  |
| Off or limited         | Assistant switched off, quota reached or rate limited, with the reason        |
| Offline or unsupported | Typing and rule-based commands                                                |
