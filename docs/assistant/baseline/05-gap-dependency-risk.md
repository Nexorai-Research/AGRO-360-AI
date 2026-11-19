# 05 Engineering Gap Analysis, Dependency Map and Architecture Risk Register

## 1. Engineering Gap Analysis (D10)

Classes: **IMPL** already implemented; **PART** partially implemented; **MISS** missing; **MOD** requires modification; **INT** requires integration; **INV** requires further investigation. Every row cites evidence.

| #   | Capability / item                                         | Class      | Evidence (path)                                                            | Note                                                                    |
| --- | --------------------------------------------------------- | ---------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| 1   | Text conversation, streaming                              | IMPL       | `assistant.controller.ts` `chat`, `chatStream`                             |                                                                         |
| 2   | Multi-turn memory in session                              | PART       | `apps/web/src/assistant-memory.js`                                         | browser only, 8 turns                                                   |
| 3   | Multilingual (EN/HI/MR/Hinglish quality, 23 UI)           | PART       | `evals/assistant/cases/multilingual.json`, `apps/web/src/i18n/*`           | quality outside the four evaluated languages unknown                    |
| 4   | Voice capture and speech output                           | PART       | `voice-capture.js`, `assistant.js:139`                                     | latency, accuracy, disclosure unmeasured                                |
| 5   | Barge-in, avatar, level display                           | IMPL       | `assistant-audio.js`, `assistant-avatar.js`                                | checked in headless browser per `web-ar-assistant.md`, not on devices   |
| 6   | Screen awareness and control                              | IMPL       | `assistant-page.js`, `assistant-tools.js`                                  |                                                                         |
| 7   | Business context engine                                   | IMPL       | `context.controller.ts`, `modules/reporting/src/domain/context.ts`, `0077` | conditionally accepted slice only                                       |
| 8   | Context used by assistant                                 | INT        | `PROMPT_12` s13 "not wired into any M15 feature yet"                       |                                                                         |
| 9   | Server-side tool-call validation (arguments, permissions) | MOD        | `assistant-core.ts` validates names only                                   | browser validates arguments                                             |
| 10  | Tool execution with risk tiers and approval token         | PART       | `modules/ai/src/domain/approval.ts`, `ai-actions.controller.ts`            | not connected to chat                                                   |
| 11  | Chat writes (customer, payment)                           | MOD        | `assistant-tools.js` `add_customer`, `record_payment`                      | confirm is client-side                                                  |
| 12  | Governance switches, quota, decision log                  | IMPL       | `assertAiAllowed`, `ai.tool_invocation` (0055)                             |                                                                         |
| 13  | Decision log content (sources, usage, cost)               | PART       | columns in `0055`                                                          | no source list, tokens or cost                                          |
| 14  | Rate limiting multi-instance                              | MOD        | `hits` map in controller                                                   | README: multi-instance not production-grade                             |
| 15  | Persistent conversation                                   | MISS       | no table                                                                   |                                                                         |
| 16  | Persistent memory                                         | MISS       | no table                                                                   |                                                                         |
| 17  | Knowledge retrieval                                       | MISS       | no facility; `services/ai` placeholder                                     | approval workflow for agronomy content exists (`ai-agro.controller.ts`) |
| 18  | Knowledge content inventory                               | INV        | `docs/modules/M15-agronomy-signoff.md`, import template                    | which sources, what volume, who signs off                               |
| 19  | Image and document understanding                          | PART       | `ai-ocr.controller.ts`, `shelf-vision.ts`, `agro-vision.ts`                | exists as endpoints; no assistant path; provider-gated                  |
| 20  | Proactive intelligence                                    | PART       | `ai.notification`, digests, risk signals                                   | not surfaced in assistant; outbound messages mock only                  |
| 21  | Outcome intelligence                                      | PART       | `ai.outcome`, `ai.feedback`, `ai.accuracy_snapshot`, evals                 | no assistant-turn feedback capture [U]                                  |
| 22  | Eval baseline for production provider                     | MISS       | `docs/engineering/assistant-evals.md`                                      | CLI-only baseline                                                       |
| 23  | Evals in CI (live)                                        | MISS       | same                                                                       | dry run only                                                            |
| 24  | Chat permission model                                     | MOD        | `identity.session.view` on chat route                                      | `ai.assistant.use` exists                                               |
| 25  | External AI data-exposure notice and basis                | MISS       | none found                                                                 |                                                                         |
| 26  | Retention and deletion policy for new data classes        | MISS       | CR-024, none for conversation                                              |                                                                         |
| 27  | Output rendering safety                                   | INV        | `assistant.js`                                                             | not audited                                                             |
| 28  | Offline cache behaviour for assistant calls               | INV        | `apps/web/sw.js`, `offline/sw-policy.js`                                   | not audited                                                             |
| 29  | Measured performance (first token, full turn, cost)       | MISS       | no measurement                                                             |                                                                         |
| 30  | Notification provider reality (M14)                       | PART       | `modules/comms` mock sender                                                | real delivery not available                                             |
| 31  | PO/GRN context                                            | MISS       | `PROMPT_12` s19                                                            |                                                                         |
| 32  | Doc drift: voice service routes mentioned but absent      | MOD (docs) | `docs/engineering/web-ar-assistant.md`                                     | do not edit now (read-only phase)                                       |
| 33  | Roadmap of 12 phases                                      | INV        | not found in repo                                                          | supply                                                                  |
| 34  | Module ownership and contacts                             | INV        | none found                                                                 |                                                                         |
| 35  | Single enforcement point for branch scope                 | INV        | per-endpoint                                                               |                                                                         |

Totals (35 rows): IMPL 5, PART 9, MISS 9, MOD 5, INT 1, INV 6.

## 2. Dependency Map (D11)

```
Assistant (chat route)
  -> identity.session.view permission              (M02)       [V]
  -> assertAiAllowed / ai.setting / quota          (M15, M01)  [V]
  -> ai.tool_invocation decision log               (M15)       [V]
  -> reasoning service via server config           (external)  [V: config.ts] provider choice deferred
Browser tools
  -> shell routes and perms (shell.js)             [V]
  -> API with user token -> every module controller [V]
  -> page scanner, i18n, theme                      [V]
Context engine -> M13 reports + owner ports (M01..M12) + outbox events + scheduler  [V]
M15 actions -> approval token, policies, owner modules' draft ports (M06, M10, M14)  [V]
Vision -> vision provider config, document tables  [V]
Proactive -> M15 notification + jobs + M14 mock    [V]
Evals -> assistant-core prompt and tools, assistant-paths, assistant-cli  [V]
Absent: conversation store, memory store, retrieval, server speech
```

Undocumented or fragile dependencies are listed in `README.md` "Final review".

## 3. Architecture Risk Register (D12)

L likelihood, I impact (H/M/L). Mitigations are directions only; no technology is selected.

| ID     | Risk                                                                                        | L   | I   | Evidence              | Direction                                              |
| ------ | ------------------------------------------------------------------------------------------- | --- | --- | --------------------- | ------------------------------------------------------ |
| AR-R01 | Brief's assumed stack differs from the repository; plan built on it would fork the codebase | H   | H   | CR-013..015           | owner confirms real conventions are binding            |
| AR-R02 | A second assistant path bypasses guards, quota and logging                                  | M   | H   | `web-ar-assistant.md` | single entry rule                                      |
| AR-R03 | Two tool/approval mechanisms diverge                                                        | H   | H   | gap 10-11             | reconcile into one catalogue before adding write tools |
| AR-R04 | Prompt injection through data read by the assistant                                         | H   | H   | gap SG-7              | structural controls for writes, labelled data, evals   |
| AR-R05 | Over-broad access: chat open to every signed-in user, read allow-list broad                 | M   | M   | SG-1, DA-6            | per-tool permissions, investigate responses            |
| AR-R06 | Business and personal data sent to external services without documented basis               | M   | H   | SG-3                  | decide data classes and notices first                  |
| AR-R07 | Cross-tenant or cross-user leakage in any new store or cache                                | L   | H   | DA-2, DA-3            | isolation tests as acceptance gate                     |
| AR-R08 | Stale figures presented as current                                                          | M   | M   | `PROMPT_12` s20       | carry freshness into wording                           |
| AR-R09 | Scaling: in-process limiter, caches, scheduler                                              | M   | M   | README                | decide runtime topology (open)                         |
| AR-R10 | Wrong numbers or actions from the reasoning service; checks are string-based                | M   | H   | `assistant-evals.md`  | grounding rules, richer evals                          |
| AR-R11 | Eval evidence not representative of production                                              | H   | M   | gap 22                | baseline for the actual provider before relying on it  |
| AR-R12 | Voice quality and latency in rural networks and Indian languages unknown                    | H   | M   | gap 4                 | device measurements                                    |
| AR-R13 | Regulated advice (agronomy) answered without qualified approval                             | M   | H   | T3 tier               | approved sources only                                  |
| AR-R14 | New data classes create DPDP and retention obligations                                      | M   | H   | gap 26                | policy before storage                                  |
| AR-R15 | Documentation drift and "DONE but not ACCEPTED" confusion                                   | M   | L   | README, gap 32        | track by evidence, not status                          |
| AR-R16 | Large files (`assistant.js` 734 lines, `ai-actions.controller.ts` 1,129) raise change risk  | M   | M   | line counts           | characterization tests first                           |
| AR-R17 | Migration number collision between branches                                                 | M   | L   | `PROMPT_12` s2        | claim number after merging main                        |
| AR-R18 | Dependence on a single external reasoning service availability and terms                    | M   | M   | `config.ts`           | offline mode exists; terms unreviewed [U]              |
| AR-R19 | Stale authorization during long sessions                                                    | L   | M   | CR-026, DA-7          | recheck at execution                                   |
| AR-R20 | Operational immaturity of the target environment (AWS profile TEST, no PITR)                | M   | M   | README                | do not add stateful components until addressed         |
