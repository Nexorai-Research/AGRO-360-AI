# 03 Component Architecture

Status: **PROPOSED architecture, Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

34 components. Existing - reuse: 8, Existing - extend: 17, New logical component: 6, External integration boundary: 1, Requires further investigation: 2.

Rule: **no duplicate service is created for a capability that exists.** Where a component is marked extend or new, the table `04` says which existing component it must not duplicate.

## L1 User Interaction

### CMP-01 Assistant Launcher and Conversation Panel

| Item                                                | Content                                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                           |
| Existing evidence                                   | `apps/web/src/assistant.js` (734 lines), `flat.css`                                         |
| 1-3 Purpose (business and technical responsibility) | Give every signed-in person one place to talk or type to the assistant                      |
| Technical responsibility                            | Launcher, panel, streamed text, errors, suggestions, history view hook, safe text rendering |
| Inputs                                              | Typed text, transcripts, answer events, status                                              |
| Outputs                                             | Rendered answers, user requests                                                             |
| Dependencies                                        | CMP-07, CMP-09, CMP-05, CMP-10                                                              |
| Integration interfaces                              | Browser to gateway (HTTP and event stream)                                                  |
| Data ownership                                      | None (presentation only)                                                                    |
| Security boundaries                                 | Renders all text inert; no secrets held                                                     |
| Failure scenarios                                   | Gateway unreachable; stream cut                                                             |
| Recovery behaviour                                  | Show state, keep typed text, offer retry                                                    |
| Observability requirements                          | Client error events, cycle timing marker                                                    |
| Testing requirements                                | Interaction tests, accessibility checklist, hostile-markup test                             |
| Acceptance criteria                                 | FR-TXT-_, FR-UX-_ acceptance statements                                                     |

### CMP-02 Voice Capture and Speech Output Adapter

| Item                                                | Content                                                                                                          |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                                                |
| Existing evidence                                   | `voice-capture.js`, `assistant-audio.js`, `assistant-env.js`                                                     |
| 1-3 Purpose (business and technical responsibility) | Let the person speak and hear replies, with device fallbacks                                                     |
| Technical responsibility                            | Capture, transcript with confidence, speech output, interruption, microphone permission, notice before first use |
| Inputs                                              | Audio from the device, speech language                                                                           |
| Outputs                                             | Transcript text, spoken reply, activity level                                                                    |
| Dependencies                                        | CMP-01, CMP-09                                                                                                   |
| Integration interfaces                              | Device speech facilities behind an adapter boundary; processing location is an open decision (ADR-AR-12)         |
| Data ownership                                      | None; audio not stored by the platform                                                                           |
| Security boundaries                                 | Consent and notice before microphone use; text fallback always                                                   |
| Failure scenarios                                   | No speech support; permission blocked; recognition error                                                         |
| Recovery behaviour                                  | Fall back to typing with notice                                                                                  |
| Observability requirements                          | Capture errors by class, cycle time                                                                              |
| Testing requirements                                | Pure-function tests exist; port contract tests with fakes; device matrix                                         |
| Acceptance criteria                                 | FR-VOI-* acceptance statements                                                                                   |

### CMP-03 Assistant Avatar and Interaction States

| Item                                                | Content                                                                |
| --------------------------------------------------- | ---------------------------------------------------------------------- |
| Classification                                      | Existing - reuse                                                       |
| Existing evidence                                   | `assistant-avatar.js`, avatar tests per `web-ar-assistant.md`          |
| 1-3 Purpose (business and technical responsibility) | Show listening, thinking and speaking states in the product's own look |
| Technical responsibility                            | State display, reduce-motion, plain mode                               |
| Inputs                                              | State and activity level                                               |
| Outputs                                             | Visual state                                                           |
| Dependencies                                        | CMP-01, CMP-02                                                         |
| Integration interfaces                              | In-page only                                                           |
| Data ownership                                      | None                                                                   |
| Security boundaries                                 | No data access                                                         |
| Failure scenarios                                   | Asset load failure                                                     |
| Recovery behaviour                                  | Plain mode                                                             |
| Observability requirements                          | Frame cost on low devices (measure)                                    |
| Testing requirements                                | Existing unit tests; reduce-motion test                                |
| Acceptance criteria                                 | FR-VIS-01..04                                                          |

### CMP-04 Optional Visual Experience (3D, camera overlay, AR)

| Item                                                | Content                                                                                                |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Classification                                      | New logical component                                                                                  |
| Existing evidence                                   | Camera permission allowed for own pages in proxy config; no 3D or AR component verified                |
| 1-3 Purpose (business and technical responsibility) | Optional richer visuals that never block the core                                                      |
| Technical responsibility                            | 3D appearance, camera preview, AR session                                                              |
| Inputs                                              | Assistant state, camera stream                                                                         |
| Outputs                                             | Visual output                                                                                          |
| Dependencies                                        | CMP-03                                                                                                 |
| Integration interfaces                              | In-page, lazily loaded after sign-in                                                                   |
| Data ownership                                      | None                                                                                                   |
| Security boundaries                                 | Camera only after explicit tap; stream never leaves the device unless a separate approved flow says so |
| Failure scenarios                                   | Permission denied; device too weak                                                                     |
| Recovery behaviour                                  | Plain assistant continues                                                                              |
| Observability requirements                          | Load time, frame cost                                                                                  |
| Testing requirements                                | Core flows pass with it disabled                                                                       |
| Acceptance criteria                                 | FR-VIS-07..09; core unaffected                                                                         |

### CMP-05 Action Confirmation Surface

| Item                                                | Content                                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                           |
| Existing evidence                                   | Confirm card in `assistant.js` / `assistant-tools.js`                                       |
| 1-3 Purpose (business and technical responsibility) | Show exactly what will change, using values read from the system, and take the person's tap |
| Technical responsibility                            | Card, execution indicator, result, denied state                                             |
| Inputs                                              | Proposal with display rows from CMP-24                                                      |
| Outputs                                             | Confirm or cancel                                                                           |
| Dependencies                                        | CMP-24, CMP-23                                                                              |
| Integration interfaces                              | Browser to gateway                                                                          |
| Data ownership                                      | None                                                                                        |
| Security boundaries                                 | A spoken yes is not a confirmation; values come from the system not the model               |
| Failure scenarios                                   | Proposal expired; permission lost                                                           |
| Recovery behaviour                                  | Show reason, offer new proposal                                                             |
| Observability requirements                          | Confirm and cancel counts                                                                   |
| Testing requirements                                | Card values equal API values; tap-only test                                                 |
| Acceptance criteria                                 | FR-ACT-04, FR-VOI-10, FR-UX-03                                                              |

### CMP-06 History and Privacy Settings Surface

| Item                                                | Content                                                                                  |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Classification                                      | New logical component                                                                    |
| Existing evidence                                   | None verified                                                                            |
| 1-3 Purpose (business and technical responsibility) | Let the person see, correct and delete history and memory and control sensitive features |
| Technical responsibility                            | List, delete, toggles for history, memory, voice, camera, proactive items                |
| Inputs                                              | Settings and records from CMP-17, CMP-31                                                 |
| Outputs                                             | Changes of setting, deletions                                                            |
| Dependencies                                        | CMP-17, CMP-31                                                                           |
| Integration interfaces                              | Browser to gateway                                                                       |
| Data ownership                                      | None                                                                                     |
| Security boundaries                                 | Only the person's own items                                                              |
| Failure scenarios                                   | Deletion fails                                                                           |
| Recovery behaviour                                  | Report, retry, never claim deleted                                                       |
| Observability requirements                          | Deletion requests and outcomes                                                           |
| Testing requirements                                | Delete-all test, isolation test                                                          |
| Acceptance criteria                                 | FR-CNV-11, FR-MEM-06, FR-UX-07                                                           |

## L2 Interaction Management

### CMP-07 Session and Conversation Manager

| Item                                                | Content                                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                           |
| Existing evidence                                   | Browser keeps latest turns (`assistant-memory.js`); no server-side session                  |
| 1-3 Purpose (business and technical responsibility) | Own the lifecycle of a conversation: start, continue, expire, resume                        |
| Technical responsibility                            | Turn buffer, whole-turn trimming, pending-proposal state, expiry, resume after interruption |
| Inputs                                              | Messages, session events                                                                    |
| Outputs                                             | Bounded conversation for each turn                                                          |
| Dependencies                                        | CMP-01, CMP-17                                                                              |
| Integration interfaces                              | Internal; browser and gateway                                                               |
| Data ownership                                      | Session state: temporary interaction state (browser); persistent only if enabled            |
| Security boundaries                                 | Per user and tenant; no sharing                                                             |
| Failure scenarios                                   | Browser closed mid-action                                                                   |
| Recovery behaviour                                  | Pending proposal expires; no execution without a fresh confirmation                         |
| Observability requirements                          | Session length, expiry events                                                               |
| Testing requirements                                | Whole-turn trimming test exists; expiry tests                                               |
| Acceptance criteria                                 | FR-CNV-05, FR-MEM-01                                                                        |

### CMP-08 Input Normalizer and Context Collector

| Item                                                | Content                                                                                   |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                         |
| Existing evidence                                   | `assistant-page.js` scanner, language and date handling in `validateConversation`         |
| 1-3 Purpose (business and technical responsibility) | Turn raw input and screen state into a clean, bounded request with untrusted hints marked |
| Technical responsibility                            | Normalise text, language, dates; gather screen hints; mark hints untrusted; size limits   |
| Inputs                                              | Text, transcript, DOM snapshot, route                                                     |
| Outputs                                             | Normalised request                                                                        |
| Dependencies                                        | CMP-01, CMP-15                                                                            |
| Integration interfaces                              | Browser to gateway                                                                        |
| Data ownership                                      | None                                                                                      |
| Security boundaries                                 | Protected fields excluded; hints cannot widen access                                      |
| Failure scenarios                                   | Oversized input; malformed                                                                |
| Recovery behaviour                                  | Reject with a clear message                                                               |
| Observability requirements                          | Rejection counts                                                                          |
| Testing requirements                                | Validation tests exist (message count, size, roles)                                       |
| Acceptance criteria                                 | FR-CTX-04, FR-CTX-06, FR-APP-01                                                           |

### CMP-09 Response Delivery and Interruption Manager

| Item                                                | Content                                                                           |
| --------------------------------------------------- | --------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                 |
| Existing evidence                                   | `stream.js`, `SseParser`, `StreamAssembler`, abort handling in controller         |
| 1-3 Purpose (business and technical responsibility) | Deliver partial and final answers and stop cleanly on interruption                |
| Technical responsibility                            | Streaming, final event as the authoritative answer, abort, partial-stream refusal |
| Inputs                                              | Provider output, abort signals                                                    |
| Outputs                                             | Text events and one final event                                                   |
| Dependencies                                        | CMP-10, CMP-11                                                                    |
| Integration interfaces                              | Gateway to browser event stream                                                   |
| Data ownership                                      | None                                                                              |
| Security boundaries                                 | Never forwards provider error text                                                |
| Failure scenarios                                   | Stream cut; client leaves                                                         |
| Recovery behaviour                                  | Incomplete answers are refused, never shown as complete                           |
| Observability requirements                          | Aborts, cut streams                                                               |
| Testing requirements                                | Stream assembler tests exist                                                      |
| Acceptance criteria                                 | FR-TXT-01, FR-VOI-03                                                              |

### CMP-34 Offline Fallback Engine

| Item                                                | Content                                                   |
| --------------------------------------------------- | --------------------------------------------------------- |
| Classification                                      | Existing - reuse                                          |
| Existing evidence                                   | `apps/web/src/assistant-nlu.js` (499 lines)               |
| 1-3 Purpose (business and technical responsibility) | Keep basic commands working without the reasoning service |
| Technical responsibility                            | Rule-based intents, navigation, simple reads              |
| Inputs                                              | Typed or spoken text                                      |
| Outputs                                             | UI actions                                                |
| Dependencies                                        | CMP-01                                                    |
| Integration interfaces                              | In browser                                                |
| Data ownership                                      | None                                                      |
| Security boundaries                                 | Same permissions; no writes without confirmation          |
| Failure scenarios                                   | Rule does not match                                       |
| Recovery behaviour                                  | Say what it cannot do offline                             |
| Observability requirements                          | Fallback usage                                            |
| Testing requirements                                | Existing rule tests                                       |
| Acceptance criteria                                 | FR-CNV-08, NF-01                                          |

## L3 Assistant Orchestration

### CMP-10 Assistant Gateway

| Item                                                | Content                                                                                              |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                                    |
| Existing evidence                                   | `apps/api/src/assistant.controller.ts`; `assistant/chat`, `assistant/chat/stream`                    |
| 1-3 Purpose (business and technical responsibility) | Single entry point for every assistant request                                                       |
| Technical responsibility                            | Authenticate, validate, per-user limit, guard (switch, quota), hand to orchestrator, record decision |
| Inputs                                              | Validated request                                                                                    |
| Outputs                                             | Answer or error                                                                                      |
| Dependencies                                        | CMP-29, CMP-30, CMP-11, CMP-25                                                                       |
| Integration interfaces                              | HTTP API under existing guards                                                                       |
| Data ownership                                      | None (stateless)                                                                                     |
| Security boundaries                                 | Tenant and user only from verified session; fail closed on guard outage                              |
| Failure scenarios                                   | Guard unavailable; limit reached                                                                     |
| Recovery behaviour                                  | Refuse with specific message                                                                         |
| Observability requirements                          | Request, latency, outcome                                                                            |
| Testing requirements                                | Existing controller behaviour pinned by tests before any change                                      |
| Acceptance criteria                                 | FR-GOV-01, FR-CNV-08; single entry rule                                                              |

### CMP-11 Assistant Orchestrator

| Item                                                | Content                                                                                                                    |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Classification                                      | New logical component                                                                                                      |
| Existing evidence                                   | Turn logic is currently inline in the gateway controller                                                                   |
| 1-3 Purpose (business and technical responsibility) | Run one turn end to end: context, intent, plan, route, authorize, execute, verify, respond, record                         |
| Technical responsibility                            | Lifecycle, task planning, routing, tool-call caps, timeouts, retries, cancellation, partial completion, ambiguity handling |
| Inputs                                              | Normalised request, context, memory, knowledge                                                                             |
| Outputs                                             | Answer blocks, proposals, audit events                                                                                     |
| Dependencies                                        | CMP-12, CMP-13, CMP-14, CMP-17, CMP-16, CMP-21, CMP-22, CMP-24                                                             |
| Integration interfaces                              | Internal; called by gateway                                                                                                |
| Data ownership                                      | None (stateless between turns)                                                                                             |
| Security boundaries                                 | Treats all model output and tool results as untrusted                                                                      |
| Failure scenarios                                   | Loop without end; tool storm; partial execution                                                                            |
| Recovery behaviour                                  | Caps, cancel, explicit no-change or partial statement                                                                      |
| Observability requirements                          | Turn trace with step timings and outcomes                                                                                  |
| Testing requirements                                | Scripted-reasoning tests of order, caps, cancel                                                                            |
| Acceptance criteria                                 | FR-CNV-02, FR-ACT-12, FR-VER-02                                                                                            |

### CMP-12 Reasoning Service Port

| Item                                                | Content                                                                                                                                              |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Classification                                      | External integration boundary                                                                                                                        |
| Existing evidence                                   | External reasoning call and configuration in `config.ts` and gateway; two interchangeable modes exist today (service key, local development program) |
| 1-3 Purpose (business and technical responsibility) | Boundary to whichever external reasoning capability the platform uses                                                                                |
| Technical responsibility                            | Send bounded request, receive text and tool requests, report usage, enforce timeouts, map errors                                                     |
| Inputs                                              | System instructions, messages, tool definitions                                                                                                      |
| Outputs                                             | Text and tool requests, usage                                                                                                                        |
| Dependencies                                        | CMP-11                                                                                                                                               |
| Integration interfaces                              | Outbound port; provider choice is out of scope for this phase (ADR-AR-03)                                                                            |
| Data ownership                                      | None; external                                                                                                                                       |
| Security boundaries                                 | Key server-side only; model output never authorizes anything; provider error text never shown                                                        |
| Failure scenarios                                   | Unavailable, slow, malformed, limited                                                                                                                |
| Recovery behaviour                                  | Offline rule-based mode (CMP-34); clear message                                                                                                      |
| Observability requirements                          | Latency, errors, usage units                                                                                                                         |
| Testing requirements                                | Conformance suite with a scripted stand-in; no network in CI                                                                                         |
| Acceptance criteria                                 | FR-CNV-08, FR-GOV-07                                                                                                                                 |

## L4 Intelligence Services

### CMP-13 Conversational Intelligence

| Item                                                | Content                                                                                    |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Classification                                      | Existing - extend                                                                          |
| Existing evidence                                   | `assistant-core.ts` system instructions, tool protocol; evals                              |
| 1-3 Purpose (business and technical responsibility) | Understand requests and phrase answers in the person's language and style                  |
| Technical responsibility                            | Instructions, intent classes, entity hints, clarification and refusal wording, style rules |
| Inputs                                              | Request, context, memory, passages                                                         |
| Outputs                                             | Answer text and tool requests                                                              |
| Dependencies                                        | CMP-12, CMP-14                                                                             |
| Integration interfaces                              | Internal                                                                                   |
| Data ownership                                      | Prompt version recorded; no data                                                           |
| Security boundaries                                 | Instructions never carry secrets; data blocks labelled as data                             |
| Failure scenarios                                   | Wrong language; invented figure                                                            |
| Recovery behaviour                                  | Grounding rules and evals; refuse when unknown                                             |
| Observability requirements                          | Prompt version, eval scores                                                                |
| Testing requirements                                | Golden-set evaluation, critical cases                                                      |
| Acceptance criteria                                 | FR-CNV-_, FR-LNG-_                                                                         |

### CMP-14 Business Context Service

| Item                                                | Content                                                                                                                                                  |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - reuse                                                                                                                                         |
| Existing evidence                                   | `context.controller.ts`, `context-data.ts`, `context-projection.ts`, `modules/reporting/src/domain/context.ts`, `docs/architecture/context-ownership.md` |
| 1-3 Purpose (business and technical responsibility) | Provide permission-filtered, dated facts with provenance                                                                                                 |
| Technical responsibility                            | Compose owner-module facts; mark freshness; withhold personal data; bounded size                                                                         |
| Inputs                                              | User scope, topic                                                                                                                                        |
| Outputs                                             | Context elements (available, denied, missing, error)                                                                                                     |
| Dependencies                                        | CMP-26                                                                                                                                                   |
| Integration interfaces                              | Existing `GET /context/*` routes                                                                                                                         |
| Data ownership                                      | Derived intelligence; projection table is derived and rebuildable                                                                                        |
| Security boundaries                                 | Tenant from session; unknown parameters refused; territory rules                                                                                         |
| Failure scenarios                                   | Projection stale or quarantined                                                                                                                          |
| Recovery behaviour                                  | Live read; element marked stale or error                                                                                                                 |
| Observability requirements                          | Projection lag, failures (exists)                                                                                                                        |
| Testing requirements                                | Existing context suites plus assistant grounding evals                                                                                                   |
| Acceptance criteria                                 | FR-CTX-05, FR-CTX-07, FR-CNV-06                                                                                                                          |

### CMP-15 Application Awareness Service

| Item                                                | Content                                                             |
| --------------------------------------------------- | ------------------------------------------------------------------- |
| Classification                                      | Existing - reuse                                                    |
| Existing evidence                                   | `assistant-page.js`, `assistant-help.js`, route list in shell       |
| 1-3 Purpose (business and technical responsibility) | Know the screen and help operate it without submitting              |
| Technical responsibility                            | Snapshot, field targeting, highlight, route discovery by permission |
| Inputs                                              | DOM, routes, permissions                                            |
| Outputs                                             | UI actions and snapshots                                            |
| Dependencies                                        | CMP-01                                                              |
| Integration interfaces                              | In browser                                                          |
| Data ownership                                      | None                                                                |
| Security boundaries                                 | Protected fields refused; snapshot is data not instructions         |
| Failure scenarios                                   | Screen changed                                                      |
| Recovery behaviour                                  | Re-scan before acting                                               |
| Observability requirements                          | Refusals counted                                                    |
| Testing requirements                                | Existing scanner and evals                                          |
| Acceptance criteria                                 | FR-APP-*, FR-MMD-07                                                 |

### CMP-16 Knowledge Service

| Item                                                | Content                                                                                                        |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Classification                                      | Requires further investigation                                                                                 |
| Existing evidence                                   | Agronomy knowledge approval workflow exists (`ai-agro.controller.ts`, `domain/agro.ts`); no retrieval facility |
| 1-3 Purpose (business and technical responsibility) | Answer from approved written knowledge with citations                                                          |
| Technical responsibility                            | Source registry, approval status, retrieval under access rules, citation, freshness                            |
| Inputs                                              | Question, language, user scope                                                                                 |
| Outputs                                             | Passages with source and version                                                                               |
| Dependencies                                        | CMP-11, existing agronomy workflow                                                                             |
| Integration interfaces                              | To be defined (ADR-AR-10)                                                                                      |
| Data ownership                                      | Knowledge sources owned by their approving role; derived index is rebuildable                                  |
| Security boundaries                                 | Only approved, unexpired sources; tenant and classification filters at the data layer                          |
| Failure scenarios                                   | No relevant passage; conflicting sources                                                                       |
| Recovery behaviour                                  | Say not known; never answer uncited                                                                            |
| Observability requirements                          | Retrieval hit rate, misses                                                                                     |
| Testing requirements                                | Curated Q and A, unapproved-source exclusion                                                                   |
| Acceptance criteria                                 | FR-BIZ-23, FR-MMD-04                                                                                           |

### CMP-17 Memory Service

| Item                                                | Content                                                                    |
| --------------------------------------------------- | -------------------------------------------------------------------------- |
| Classification                                      | New logical component                                                      |
| Existing evidence                                   | Only browser session turns exist                                           |
| 1-3 Purpose (business and technical responsibility) | Keep permitted preferences and facts under the person's control            |
| Technical responsibility                            | Consent, scopes, expiry, view, correct, delete, restricted-content refusal |
| Inputs                                              | Explicit user statements                                                   |
| Outputs                                             | Memory items for context                                                   |
| Dependencies                                        | CMP-07, CMP-31, CMP-06                                                     |
| Integration interfaces                              | To be defined (ADR-AR-09)                                                  |
| Data ownership                                      | Assistant memory is owned by the person; never a business record           |
| Security boundaries                                 | Per user and tenant; no credentials or personal customer data              |
| Failure scenarios                                   | Retrieval fails; wrong item                                                |
| Recovery behaviour                                  | Continue without memory; let person correct                                |
| Observability requirements                          | Writes, deletions, expiries                                                |
| Testing requirements                                | Isolation, expiry, injection tests                                         |
| Acceptance criteria                                 | FR-MEM-*                                                                   |

### CMP-18 Multimodal Service Bridge

| Item                                                | Content                                                                                             |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                                   |
| Existing evidence                                   | `ai-ocr.controller.ts`, `shelf-vision.ts`, `agro-vision.ts`, `vision-provider.ts`                   |
| 1-3 Purpose (business and technical responsibility) | Route photos and documents to the existing analyses and return structured results for review        |
| Technical responsibility                            | Attachment limits, routing by purpose, validation before any business draft, untrusted-content rule |
| Inputs                                              | Image or document, purpose                                                                          |
| Outputs                                             | Structured suggestion with confidence                                                               |
| Dependencies                                        | CMP-26, CMP-12 (vision capability)                                                                  |
| Integration interfaces                              | Existing M15 endpoints                                                                              |
| Data ownership                                      | Documents per existing retention; some photos kept as hash only                                     |
| Security boundaries                                 | Text inside images is untrusted; provider-off returns a refusal                                     |
| Failure scenarios                                   | Unreadable; provider off                                                                            |
| Recovery behaviour                                  | Clear message; never invent output                                                                  |
| Observability requirements                          | Extraction counts, confidence                                                                       |
| Testing requirements                                | Existing OCR suites plus injection cases                                                            |
| Acceptance criteria                                 | FR-MMD-01..06                                                                                       |

### CMP-19 Proactive Intelligence Service

| Item                                                | Content                                                                                   |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                         |
| Existing evidence                                   | `ai.notification`, digests (`domain/digest.ts`), risk signals, `ai-jobs.ts`, scheduler    |
| 1-3 Purpose (business and technical responsibility) | Notice situations early and surface them by permission                                    |
| Technical responsibility                            | Trigger evaluation, severity, audience by permission and scope, dedupe, snooze, dismissal |
| Inputs                                              | Business events and scheduled scans                                                       |
| Outputs                                             | Notices in the assistant                                                                  |
| Dependencies                                        | CMP-26, CMP-27, CMP-29                                                                    |
| Integration interfaces                              | Existing job runner and notification records                                              |
| Data ownership                                      | Notices owned by the proactive service; underlying facts by owner modules                 |
| Security boundaries                                 | Stored scope re-validated; no live session                                                |
| Failure scenarios                                   | Job failure; delivery failure                                                             |
| Recovery behaviour                                  | Isolate per tenant; log; retry on next pass                                               |
| Observability requirements                          | Job runs, items raised, dismissals                                                        |
| Testing requirements                                | Audience and snooze tests                                                                 |
| Acceptance criteria                                 | FR-PRO-*                                                                                  |

### CMP-20 Outcome Intelligence

| Item                                                | Content                                                              |
| --------------------------------------------------- | -------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                    |
| Existing evidence                                   | `ai.outcome`, `ai.feedback`, `ai.accuracy_snapshot`, `scripts/evals` |
| 1-3 Purpose (business and technical responsibility) | Learn whether advice and actions worked                              |
| Technical responsibility                            | Outcome and feedback capture, quality reporting, eval case growth    |
| Inputs                                              | Feedback, outcomes, decision log                                     |
| Outputs                                             | Quality reports                                                      |
| Dependencies                                        | CMP-25, CMP-33                                                       |
| Integration interfaces                              | Existing tables and scripts                                          |
| Data ownership                                      | Derived intelligence                                                 |
| Security boundaries                                 | Anonymise before reuse                                               |
| Failure scenarios                                   | Skewed samples                                                       |
| Recovery behaviour                                  | Report limitations                                                   |
| Observability requirements                          | Pass rate, outcomes                                                  |
| Testing requirements                                | Metric definition tests                                              |
| Acceptance criteria                                 | FR-VER-03, FR-TXT-06                                                 |

## L5 Business Action Governance

### CMP-21 Tool Catalogue and Registry

| Item                                                | Content                                                                                                                                  |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                                                                        |
| Existing evidence                                   | `TOOLS` in `assistant-core.ts`; `ToolRegistry` in `modules/ai/src/domain/tools.ts`; 7-action `ACTIONS`                                   |
| 1-3 Purpose (business and technical responsibility) | One authoritative list of tools with contracts and risk                                                                                  |
| Technical responsibility                            | Identifier, contracts, permissions, tenant scope, validation, risk class, approval policy, idempotency, timeout, audit, failure contract |
| Inputs                                              | Tool definitions                                                                                                                         |
| Outputs                                             | Validated tool metadata                                                                                                                  |
| Dependencies                                        | CMP-22, CMP-23                                                                                                                           |
| Integration interfaces                              | Internal                                                                                                                                 |
| Data ownership                                      | Tool definitions owned by M15                                                                                                            |
| Security boundaries                                 | Unknown tool names rejected                                                                                                              |
| Failure scenarios                                   | Divergence between lists                                                                                                                 |
| Recovery behaviour                                  | Build fails on divergence                                                                                                                |
| Observability requirements                          | Tool version in audit                                                                                                                    |
| Testing requirements                                | Catalogue equals browser map equals eval coverage                                                                                        |
| Acceptance criteria                                 | FR-ACT-01                                                                                                                                |

### CMP-22 Tool Authorization and Policy Engine

| Item                                                | Content                                                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                                 |
| Existing evidence                                   | Permission guards, `ai.approval_policy`, tiers in `domain/risk.ts`, `mayApprove`, territory scope |
| 1-3 Purpose (business and technical responsibility) | Decide allow, confirm, approve or refuse for each tool call                                       |
| Technical responsibility                            | Permission and scope checks at proposal and execution, business-rule validation, tier decision    |
| Inputs                                              | Tool request, session, policy                                                                     |
| Outputs                                             | Decision                                                                                          |
| Dependencies                                        | CMP-21, CMP-29                                                                                    |
| Integration interfaces                              | Internal                                                                                          |
| Data ownership                                      | Policies owned by M15 (`ai.approval_policy`)                                                      |
| Security boundaries                                 | Re-check at execution; model output never authorizes                                              |
| Failure scenarios                                   | Permission lost between steps                                                                     |
| Recovery behaviour                                  | Block and explain                                                                                 |
| Observability requirements                          | Decisions by outcome                                                                              |
| Testing requirements                                | Per-tool permission matrix tests                                                                  |
| Acceptance criteria                                 | FR-ACT-02, FR-ACT-06, FR-ACT-10                                                                   |

### CMP-23 Approval Manager

| Item                                                | Content                                                                                             |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                                   |
| Existing evidence                                   | `modules/ai/src/domain/approval.ts`, `ai.approval`, `needsSecondApprover`                           |
| 1-3 Purpose (business and technical responsibility) | Issue and verify single-use approvals bound to the exact action                                     |
| Technical responsibility                            | Token bound to tenant, actor, action, target, payload hash, versions, expiry; second-approver rules |
| Inputs                                              | Confirmed proposal                                                                                  |
| Outputs                                             | Approval or refusal                                                                                 |
| Dependencies                                        | CMP-22, CMP-24                                                                                      |
| Integration interfaces                              | Internal                                                                                            |
| Data ownership                                      | Approval records owned by M15, append-only                                                          |
| Security boundaries                                 | Replay, tamper and expiry rejected                                                                  |
| Failure scenarios                                   | Token expired; payload changed                                                                      |
| Recovery behaviour                                  | New proposal required                                                                               |
| Observability requirements                          | Approvals issued, rejected                                                                          |
| Testing requirements                                | Tamper, replay, expiry tests                                                                        |
| Acceptance criteria                                 | FR-ACT-05, FR-ACT-09                                                                                |

### CMP-24 Execution Supervisor

| Item                                                | Content                                                                                                                             |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Classification                                      | New logical component                                                                                                               |
| Existing evidence                                   | Idempotency exists for state-changing endpoints (`apps/api/src/idempotency.ts`); no assistant-level supervisor                      |
| 1-3 Purpose (business and technical responsibility) | Run approved actions once, through owning-module endpoints, and verify the result                                                   |
| Technical responsibility                            | Proposal state, idempotency key per confirmation, timeout, cancel before start, partial-state reporting, re-read of affected record |
| Inputs                                              | Approved proposal                                                                                                                   |
| Outputs                                             | Result and verification                                                                                                             |
| Dependencies                                        | CMP-26, CMP-23, CMP-25                                                                                                              |
| Integration interfaces                              | Calls existing module APIs with the person's authority                                                                              |
| Data ownership                                      | Execution records owned by M15; business results owned by modules                                                                   |
| Security boundaries                                 | Never writes business tables directly                                                                                               |
| Failure scenarios                                   | Timeout; module rejection; partial                                                                                                  |
| Recovery behaviour                                  | State what changed; do not retry blindly                                                                                            |
| Observability requirements                          | Executions by outcome and duration                                                                                                  |
| Testing requirements                                | Replay and partial-failure tests on a disposable database                                                                           |
| Acceptance criteria                                 | FR-ACT-07, FR-ACT-08, FR-VER-01, FR-VER-02                                                                                          |

### CMP-25 Audit and Decision Log

| Item                                                | Content                                                                                        |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                              |
| Existing evidence                                   | `ai.tool_invocation` (append-only), `logInvocation`, `ai.approval`                             |
| 1-3 Purpose (business and technical responsibility) | Record who did what with which tool, version and outcome                                       |
| Technical responsibility                            | One record per turn and per tool outcome, hashes and counts, no text unless history is enabled |
| Inputs                                              | Turn and tool events                                                                           |
| Outputs                                             | Audit records                                                                                  |
| Dependencies                                        | CMP-10, CMP-24                                                                                 |
| Integration interfaces                              | `logInvocation`                                                                                |
| Data ownership                                      | Owned by M15, append-only                                                                      |
| Security boundaries                                 | Cannot be edited or deleted by the application role                                            |
| Failure scenarios                                   | Log write fails                                                                                |
| Recovery behaviour                                  | Fail closed for writes; report for reads                                                       |
| Observability requirements                          | Completeness checks                                                                            |
| Testing requirements                                | Audit completeness test                                                                        |
| Acceptance criteria                                 | FR-GOV-02, FR-ACT-13                                                                           |

## L6 Existing Business Integration

### CMP-26 Business Module Integration Adapters

| Item                                                | Content                                                                                                 |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - reuse                                                                                        |
| Existing evidence                                   | API-layer composition over `#module` public ports (`context-data.ts`, `ai-*.controller.ts`); module DAG |
| 1-3 Purpose (business and technical responsibility) | Reach business data and workflows only through owning modules                                           |
| Technical responsibility                            | Read and draft calls through public ports or existing endpoints                                         |
| Inputs                                              | Tool or context request                                                                                 |
| Outputs                                             | Owner-module results                                                                                    |
| Dependencies                                        | Owning modules                                                                                          |
| Integration interfaces                              | Public ports; `module-dag.json`                                                                         |
| Data ownership                                      | Business data owned by the modules (never copied as truth)                                              |
| Security boundaries                                 | Same permission and RLS as any caller                                                                   |
| Failure scenarios                                   | Module error                                                                                            |
| Recovery behaviour                                  | Report plainly                                                                                          |
| Observability requirements                          | Per-module latency and errors                                                                           |
| Testing requirements                                | Boundary tests exist                                                                                    |
| Acceptance criteria                                 | Integration boundaries in `07`                                                                          |

### CMP-27 Notification and Message Port

| Item                                                | Content                                                 |
| --------------------------------------------------- | ------------------------------------------------------- |
| Classification                                      | Existing - reuse                                        |
| Existing evidence                                   | `modules/comms` (templates, drafts, queue, mock sender) |
| 1-3 Purpose (business and technical responsibility) | Draft and queue messages; delivery is mock only today   |
| Technical responsibility                            | Drafts, consent checks, queue                           |
| Inputs                                              | Message draft                                           |
| Outputs                                             | Queued message record                                   |
| Dependencies                                        | M14                                                     |
| Integration interfaces                              | `#comms` public port                                    |
| Data ownership                                      | Owned by M14                                            |
| Security boundaries                                 | No real send until a real provider exists               |
| Failure scenarios                                   | Delivery failure                                        |
| Recovery behaviour                                  | Existing retry and status                               |
| Observability requirements                          | Delivery status                                         |
| Testing requirements                                | Existing comms tests                                    |
| Acceptance criteria                                 | FR-PRO-* (in-app only until real provider)              |

### CMP-28 External Integration Gateway

| Item                                                | Content                                                                   |
| --------------------------------------------------- | ------------------------------------------------------------------------- |
| Classification                                      | Requires further investigation                                            |
| Existing evidence                                   | M16 connector framework (`callConnector`, ADR 0021), sandbox grade        |
| 1-3 Purpose (business and technical responsibility) | Any call to outside systems goes through the governed connector framework |
| Technical responsibility                            | Manifests, idempotency, rate limits, circuit breaking                     |
| Inputs                                              | Connector call                                                            |
| Outputs                                             | Result                                                                    |
| Dependencies                                        | M16                                                                       |
| Integration interfaces                              | Existing M16 interfaces                                                   |
| Data ownership                                      | Owned by M16                                                              |
| Security boundaries                                 | Per-connection credentials never visible to the assistant                 |
| Failure scenarios                                   | Provider down                                                             |
| Recovery behaviour                                  | Circuit open message                                                      |
| Observability requirements                          | Connector metrics                                                         |
| Testing requirements                                | Existing M16 tests                                                        |
| Acceptance criteria                                 | Applies only if an assistant feature needs an outside system [U]          |

## L7 Governance and Operations

### CMP-29 Identity, Authorization and Tenant Context

| Item                                                | Content                                                                                     |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - reuse                                                                            |
| Existing evidence                                   | `packages/auth`, `tenant-gate.ts`, `access-resolver.ts`, `territory-scope.ts`, `withTenant` |
| 1-3 Purpose (business and technical responsibility) | Establish who is acting, for which tenant, with which permissions and scope                 |
| Technical responsibility                            | Token verification, permission set, branch and territory scope, franchise status gate       |
| Inputs                                              | Bearer token                                                                                |
| Outputs                                             | Request context                                                                             |
| Dependencies                                        | M01, M02                                                                                    |
| Integration interfaces                              | Existing guards                                                                             |
| Data ownership                                      | Owned by M02 and platform                                                                   |
| Security boundaries                                 | Tenant only from the verified token                                                         |
| Failure scenarios                                   | Identity provider down                                                                      |
| Recovery behaviour                                  | Fail closed                                                                                 |
| Observability requirements                          | Auth failures (logged)                                                                      |
| Testing requirements                                | Existing permission coverage and isolation tests                                            |
| Acceptance criteria                                 | FR-CTX-01, FR-ACT-02                                                                        |

### CMP-30 Assistant Control Plane

| Item                                                | Content                                                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                                     |
| Existing evidence                                   | `assertAiAllowed`, `ai.setting`, plan limit `limit.ai_quota_units`, per-user limit in gateway         |
| 1-3 Purpose (business and technical responsibility) | Switch, limit and meter the assistant                                                                 |
| Technical responsibility                            | Franchise switch, per-tool switches, quota, request limits shared across instances (open), usage view |
| Inputs                                              | Settings, usage                                                                                       |
| Outputs                                             | Allow or refuse                                                                                       |
| Dependencies                                        | M01, M15                                                                                              |
| Integration interfaces                              | Existing helpers                                                                                      |
| Data ownership                                      | Owned by M15 settings                                                                                 |
| Security boundaries                                 | Fail closed                                                                                           |
| Failure scenarios                                   | Setting store unavailable                                                                             |
| Recovery behaviour                                  | Refuse; message                                                                                       |
| Observability requirements                          | Usage by franchise                                                                                    |
| Testing requirements                                | Switch and quota tests                                                                                |
| Acceptance criteria                                 | FR-GOV-01, FR-GOV-06                                                                                  |

### CMP-31 Privacy and Retention Manager

| Item                                                | Content                                                                            |
| --------------------------------------------------- | ---------------------------------------------------------------------------------- |
| Classification                                      | New logical component                                                              |
| Existing evidence                                   | Retention exists for AI documents and photos only; none for conversation or memory |
| 1-3 Purpose (business and technical responsibility) | Apply consent, retention and deletion to assistant data                            |
| Technical responsibility                            | Consent records, retention rules, deletion jobs, deletion on termination           |
| Inputs                                              | Policy, requests                                                                   |
| Outputs                                             | Deletions, reports                                                                 |
| Dependencies                                        | CMP-06, CMP-17, CMP-07                                                             |
| Integration interfaces                              | To be defined (ADR-AR-09, PD-07)                                                   |
| Data ownership                                      | Policy owned by the franchise owner                                                |
| Security boundaries                                 | Deletion complete and verifiable                                                   |
| Failure scenarios                                   | Deletion fails                                                                     |
| Recovery behaviour                                  | Retry; report                                                                      |
| Observability requirements                          | Deletions, backlog                                                                 |
| Testing requirements                                | Delete-all and termination tests                                                   |
| Acceptance criteria                                 | FR-MEM-06, NF-15                                                                   |

### CMP-32 Observability and Cost Governance

| Item                                                | Content                                                                                                               |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Classification                                      | Existing - extend                                                                                                     |
| Existing evidence                                   | `packages/observability`, `telemetry.ts`, `metrics.ts`, `/ops/metrics` token-protected, `observability.controller.ts` |
| 1-3 Purpose (business and technical responsibility) | See the health, latency, tool outcomes and cost units of the assistant                                                |
| Technical responsibility                            | Traces, metrics, usage by tenant, alerts                                                                              |
| Inputs                                              | Events                                                                                                                |
| Outputs                                             | Dashboards, alerts                                                                                                    |
| Dependencies                                        | CMP-10, CMP-11, CMP-12                                                                                                |
| Integration interfaces                              | Existing telemetry                                                                                                    |
| Data ownership                                      | Operational data                                                                                                      |
| Security boundaries                                 | No conversation text or personal data in telemetry                                                                    |
| Failure scenarios                                   | Telemetry down                                                                                                        |
| Recovery behaviour                                  | Assistant continues                                                                                                   |
| Observability requirements                          | Self                                                                                                                  |
| Testing requirements                                | Metric presence checks                                                                                                |
| Acceptance criteria                                 | NF-12, NF-13                                                                                                          |

### CMP-33 Evaluation and Quality Harness

| Item                                                | Content                                                                                  |
| --------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Classification                                      | Existing - reuse                                                                         |
| Existing evidence                                   | `evals/assistant`, `scripts/evals/*`, `tests/unit/assistant-eval.test.ts`, baseline file |
| 1-3 Purpose (business and technical responsibility) | Measure quality and block regressions                                                    |
| Technical responsibility                            | Golden set, scoring, baseline compare                                                    |
| Inputs                                              | Cases, assistant under test                                                              |
| Outputs                                             | Scores                                                                                   |
| Dependencies                                        | CMP-13                                                                                   |
| Integration interfaces                              | npm scripts                                                                              |
| Data ownership                                      | Owned by the assistant team                                                              |
| Security boundaries                                 | No real data in cases                                                                    |
| Failure scenarios                                   | Flaky cases                                                                              |
| Recovery behaviour                                  | Repeat runs                                                                              |
| Observability requirements                          | Pass rate by area                                                                        |
| Testing requirements                                | The harness itself is tested                                                             |
| Acceptance criteria                                 | NF-14, FR-GOV-07                                                                         |
