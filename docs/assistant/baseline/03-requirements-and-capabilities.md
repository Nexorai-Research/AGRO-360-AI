# 03 Product Requirements and Capability Decomposition

Technology-neutral. "Today" cites what exists **[V]**; everything else is a requirement **[A]** pending owner approval.

## 1. Assistant Product Requirements (D04)

IDs AR-nn. Priority proposals (M must, S should, C could) are **[A]**.

| ID    | Requirement                                                                                    | Pri | Today **[V]**                                                                                        |
| ----- | ---------------------------------------------------------------------------------------------- | --- | ---------------------------------------------------------------------------------------------------- |
| AR-01 | Natural conversation, multi-turn, follow-ups ("now only those under 2000")                     | M   | text chat with streaming; last 8 turns kept in the browser (`assistant-memory.js`)                   |
| AR-02 | Voice interaction in and out, interruptible                                                    | M   | browser speech capture and speech output, barge-in built, latency unmeasured (`web-ar-assistant.md`) |
| AR-03 | Multilingual: English, Hindi, Marathi, Hinglish first; UI has 23 languages                     | M   | prompt gets `lang`; evals in EN/HI/MR/Hinglish; UI i18n 23                                           |
| AR-04 | Application awareness: know the current screen, navigate, point, fill (never submit)           | M   | `see_screen`, `navigate`, `find_screen`, `fill_field`, `search_page`, `highlight`                    |
| AR-05 | Business context awareness with source and freshness for every figure                          | M   | context engine exists, unwired; chat reads via an allow-listed read tool                             |
| AR-06 | User context: role, permissions, branch scope, language, current screen                        | M   | permissions known to the browser shell; role/scope enforced by the API per call                      |
| AR-07 | Persistent memory (preferences, aliases, routines), consented, deletable                       | S   | none                                                                                                 |
| AR-08 | Business knowledge retrieval with citations (policy, product, agronomy)                        | S   | agronomy knowledge workflow exists; no retrieval facility                                            |
| AR-09 | Business tool execution with risk tiers and human approval                                     | M   | 2 confirmed writes in chat; 7-action registry elsewhere                                              |
| AR-10 | Image and document understanding                                                               | S   | OCR, label, shelf, crop vision endpoints; not reachable from chat                                    |
| AR-11 | Proactive intelligence (digests, alerts, reminders)                                            | S   | `ai.notification`, digests, risk signals exist; not surfaced in the assistant                        |
| AR-12 | Decision support (explain forecast, why stock moved, what to reorder)                          | M   | `/ai/forecast/explain`, `/ai/stock/investigate`, reorder and expiry advice                           |
| AR-13 | Action verification: read back values, show what will change, confirm, audit, outcome tracking | M   | confirm card with API-read values; `ai.outcome`, `ai.feedback` tables                                |
| AR-14 | Personalization (tone, verbosity, favourite screens, language)                                 | C   | theme and language tools only                                                                        |
| AR-15 | Graceful degradation (model or network down)                                                   | M   | rule-based offline mode                                                                              |
| AR-16 | Administration: on/off, quota, per-tool switch, audit view                                     | M   | exists (`ai.setting`, `ai.audit.view`)                                                               |
| AR-17 | Quality measurement (evals, regression gate)                                                   | M   | exists; CLI-only baseline                                                                            |

Non-functional (all **[A]**): tenant isolation and "can do nothing the user cannot do" (M), measurable latency targets (existing voice target 2.5 s unmeasured), cost control per franchise, accessibility (reduce-motion exists), low-bandwidth tolerance, privacy notices, retention rules.

Non-goals proposed: autonomous execution of regulated or financial actions (ADR 0018 rejects L4), cross-tenant learning, replacing the existing assistant, introducing a new frontend or build framework.

## 2. Assistant Capability Decomposition (D05)

Logical boundaries only. Each says what already lives where, so no duplicate is created. Common to all: tenant id only from the verified token; no capability may call another module except through the API layer using public ports.

### C1 Conversational Intelligence

- **Purpose:** understand a request and answer clearly in the user's language and style.
- **Responsibilities:** turn handling, follow-ups, clarifying questions, refusal wording, answer style rules.
- **Inputs:** user text/transcript, language, conversation so far, context bundle.
- **Outputs:** streamed text, tool requests.
- **Dependencies:** C5 orchestration, C3 context, C12 governance.
- **Boundaries:** existing `assistant.controller.ts`, `assistant-core.ts` (prompt and protocol), `assistant.js`.
- **Failure scenarios:** unavailable or slow reasoning service; malformed output; irrelevant or invented answer; wrong language.
- **Security:** user text and data are untrusted; no secrets in output; fixed error messages.
- **Testing:** golden-set evals (exist); stream framing and malformed-output tests.
- **Acceptance:** eval pass rate not below baseline minus 3 points, critical cases pass, errors never expose provider text.

### C2 Voice Intelligence

- **Purpose:** speak and listen safely and quickly.
- **Responsibilities:** capture, transcript confidence, read-back of numbers and names, spoken replies, interruption, device quirks.
- **Inputs:** audio from the device (today processed by the browser), language. **Outputs:** transcript, spoken reply, activity level for the avatar.
- **Dependencies:** C1, C6 (confirmation), device capabilities.
- **Boundaries:** existing `voice-capture.js`, `assistant-audio.js`, `assistant-env.js`, `domain/voice.ts`.
- **Failure:** no speech support, permission denied, noisy input, wrong transcription of amounts, offline.
- **Security:** audio retention and third-party processing disclosed; spoken confirmation of writes not trusted alone (decision D-09).
- **Testing:** pure functions (exist); device matrix with measured cycle time (missing); confirm-before-write test.
- **Acceptance:** measured p50/p95 against owner target; amounts echoed before use; typed fallback always available.

### C3 Business Context Intelligence

- **Purpose:** supply accurate, permission-filtered, dated facts.
- **Responsibilities:** compose owner-module facts, mark freshness and provenance, hide what the user may not see, bound size.
- **Inputs:** user scope, question topic. **Outputs:** context elements with source, time, status (AVAILABLE, DENIED, MISSING, ERROR).
- **Dependencies:** M13 context engine and owner ports; M01-M12 reads.
- **Boundaries:** existing `context.controller.ts`, `context-data.ts`, `context-projection.ts`, `docs/architecture/context-ownership.md`. Do not build a second aggregator.
- **Failure:** stale projection, missing port (PO/GRN), denied kind, slow report.
- **Security:** personal data withheld whole in the AI view; territory limits; no tenant parameter.
- **Testing:** existing context suites; add assistant-level grounding evals.
- **Acceptance:** every number in an answer traces to an element; stale is never worded as current.

### C4 Application Awareness

- **Purpose:** know what the person is looking at and help operate it.
- **Responsibilities:** screen snapshot as data, element targeting, navigation help, field filling without submission, route discovery respecting permissions.
- **Inputs:** DOM snapshot, route list, permission list. **Outputs:** UI actions, highlights.
- **Dependencies:** web shell.
- **Boundaries:** existing `assistant-page.js`, `assistant-help.js`, `assistant-tools.js`.
- **Failure:** screen changed since snapshot, element missing, protected field.
- **Security:** refuses password, code, card, bank, ID fields; never submits; snapshot is data not instructions.
- **Testing:** pure scanner/executor tests exist; screen-control evals exist.
- **Acceptance:** no protected field value ever leaves the page; no submit without the person.

### C5 Assistant Orchestration

- **Purpose:** run one turn end to end.
- **Responsibilities:** guards (rate, switch, quota), assemble inputs, call reasoning, validate requested tools, loop limits, record the decision, fall back.
- **Inputs:** validated conversation. **Outputs:** answer blocks and a decision-log row.
- **Dependencies:** C1, C3, C6, C7, C8, C12.
- **Boundaries:** today inline in `assistant.controller.ts`; any change keeps one entry point (no parallel path).
- **Failure:** loop without end, tool storm, partial stream, guard outage (must fail closed).
- **Security:** least privilege; same guards for every entry.
- **Testing:** scripted-response tests of guard order and caps (missing).
- **Acceptance:** one place makes the reasoning call; caps proven by tests.

### C6 Business Tool Execution

- **Purpose:** act on business data safely.
- **Responsibilities:** tool catalogue with risk tier and required permissions, proposal, confirmation, approval, idempotent execution through owner ports, result reporting.
- **Inputs:** tool request with arguments. **Outputs:** result or refusal, audit trail.
- **Dependencies:** M15 `ToolRegistry`, approval token, action registry, owner modules.
- **Boundaries:** existing `assistant-tools.js` (browser tools), `modules/ai` (`tools.ts`, `approval.ts`, `actions.ts`), `ai-actions.controller.ts`. Two mechanisms must be reconciled, not tripled.
- **Failure:** permission lost mid-flow, payload altered after approval, duplicate execution, owner module rejects.
- **Security:** tier rules, second approver, no posting/payment/filing by assistant unless owner decides.
- **Testing:** per-tool permission tests, replay and tamper tests, injection evals.
- **Acceptance:** each write tool has tier, permissions, schema, confirmation mode; tamper and replay fail.

### C7 Knowledge Intelligence

- **Purpose:** answer from approved written knowledge with citations.
- **Responsibilities:** manage approved sources, find relevant passages under the user's access, cite, say "not known".
- **Inputs:** question, language. **Outputs:** passages with source and version.
- **Dependencies:** agronomy workflow (`ai.agro_knowledge.*`), product/policy documents [U which sources].
- **Boundaries:** nothing exists for retrieval; approval workflow exists. Mechanism not chosen here.
- **Failure:** stale or unapproved source, no relevant passage, conflicting sources.
- **Security:** only approved, unexpired sources; tenant and classification filtering at the data layer; regulated advice needs qualified sign-off (`M15-agronomy-signoff.md`).
- **Testing:** curated question set with expected citations; unapproved-source exclusion test.
- **Acceptance:** every knowledge answer cites an approved source or declines.

### C8 Persistent Memory

- **Purpose:** remember useful preferences and facts across sessions.
- **Responsibilities:** consent, scope (user, branch, franchise), expiry, viewing, deletion.
- **Inputs:** explicit user statements. **Outputs:** items injected into context.
- **Dependencies:** C12 retention policy. **Boundaries:** none exists; browser keeps 8 turns only.
- **Failure:** wrong or stale memory, memory poisoning by untrusted text, leakage across users.
- **Security:** no credentials, ID, bank, card, health or customer personal data; per-user isolation.
- **Testing:** isolation, expiry, injection cases. **Acceptance:** user can list and delete all memory; nothing stored without consent.

### C9 Multimodal Intelligence

- **Purpose:** understand photos and documents.
- **Responsibilities:** route an attachment to the right existing analysis, return structured, validated results for human review.
- **Inputs:** image or PDF, purpose. **Outputs:** structured suggestion with confidence.
- **Dependencies:** `ai-ocr`, `shelf-vision`, `agro-vision`, `vision-provider.ts` (provider-gated: 503 when off).
- **Boundaries:** reuse; do not add a second OCR path.
- **Failure:** unreadable file, low confidence, duplicate document.
- **Security:** retention follows existing rules (hash only for pest/shelf/label photos; documents 8 years per M15 notes); injection through text inside images.
- **Testing:** existing OCR suites; add injection-in-image cases. **Acceptance:** nothing is created without human confirmation; provider-off is a clear refusal.

### C10 Proactive Intelligence

- **Purpose:** surface what matters without being asked.
- **Responsibilities:** choose items (digest, risk signals, alerts), rank, deliver in-assistant, respect snooze and permissions.
- **Inputs:** `ai.notification`, risk signals, schedules. **Outputs:** prompts and summaries.
- **Dependencies:** M15 jobs, M14 for outbound messages (mock only today).
- **Failure:** noisy alerts, stale items, wrong audience.
- **Security:** audience limited by permission and scope; background jobs run with stored scope.
- **Testing:** audience and snooze tests. **Acceptance:** no item shown that the viewer could not open elsewhere.

### C11 Outcome Intelligence

- **Purpose:** learn whether advice and actions worked.
- **Responsibilities:** record feedback and outcomes, measure quality and cost, feed eval cases.
- **Inputs:** feedback, outcomes, decision log. **Outputs:** quality reports, regression alerts.
- **Dependencies:** `ai.feedback`, `ai.outcome`, `ai.accuracy_snapshot`, eval harness.
- **Failure:** thumbs-up mistaken for proof (existing design separates them), skewed samples.
- **Security:** anonymise before reuse. **Testing:** metric definition tests. **Acceptance:** each phase reports eval deltas against baseline.

### C12 Security and Governance

- **Purpose:** keep the assistant inside the rules.
- **Responsibilities:** authentication context, permission checks, tenant isolation, tiers, approvals, switches, quota, audit, privacy, retention, incident response.
- **Dependencies:** all modules. **Boundaries:** `assertAiAllowed`, `ai.setting`, `ai.tool_invocation`, `ai.approval*`, RLS, CI gates.
- **Failure:** guard outage, stale permissions (10 s cache), log gaps.
- **Security:** fail closed; append-only logs.
- **Testing:** isolation, permission, audit completeness. **Acceptance:** every turn and every tool outcome is logged; kill switch tested.
