# 12 Event and Proactive Intelligence Architecture

Status: **PROPOSED architecture, Prompt 02. Documentation only; no code, schema or configuration changed.** No programming technology, framework, model, provider or third-party service is selected. Legend: **[V]** verified in the repository (evidence path given), **[P]** proposed, **[U]** unknown / to investigate. Prior baselines: `docs/assistant/baseline/` (Prompt 00), `docs/assistant/prs/` (Prompt 01). Index: [README.md](README.md).

## 1. What exists [V]

| Capability                                                                                                                                                                   | Evidence                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Transactional outbox and relay to a queue; consumers are added with their modules, only an identity consumer exists today                                                    | `packages/outbox/src/index.ts`, `apps/worker/src/main.ts`, `apps/worker/src/identity-consumer.ts` |
| In-process scheduler running per active franchise passes (collections, M05 expiry and low-stock alerts, CRM and communications, context projection refresh), each idempotent | `apps/api/src/scheduler.ts`                                                                       |
| AI jobs and run records                                                                                                                                                      | `apps/api/src/ai-jobs.ts`, `ai.job_run`                                                           |
| Risk signals with raise (created or refreshed), notes, status                                                                                                                | `modules/ai/src/application/risk-cases.ts`, `ai.risk_signal`                                      |
| Notifications, read marks, digest snooze                                                                                                                                     | `ai.notification`, `ai.notification_read`, `ai.digest_snooze` (migration 0055)                    |
| Digest and weekly insights engines                                                                                                                                           | `modules/ai/src/domain/digest.ts`                                                                 |
| Event names for AI                                                                                                                                                           | `AI_EVENTS` in `modules/ai/src/application/events.ts`                                             |
| Message drafts and delivery queue (mock sender)                                                                                                                              | `modules/comms`                                                                                   |
| Recommendation inbox with outcome tracking                                                                                                                                   | `ai.recommendation`, `ai.outcome`                                                                 |

## 2. Pipeline mapped to existing parts

| Stage                      | Architecture                                                                                               | Existing basis                       |
| -------------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------ |
| Business event consumption | Scheduled passes and projection refresh first; outbox consumer only if a pass cannot meet a freshness need | Scheduler, outbox [V]                |
| Event validation           | Typed events; reject unknown or malformed                                                                  | `AI_EVENTS` [V]                      |
| Event classification       | Map to proactive scenarios PS-01 to PS-08 (PRS)                                                            | Engines per scenario [V]             |
| Trigger evaluation         | Existing engines (reorder, expiry, collection priority, transaction patterns, risk)                        | `modules/ai/src/domain/*` [V]        |
| Proactive recommendation   | Recommendation with basis and tier                                                                         | `ai.recommendation` [V]              |
| Alert delivery             | In the assistant and application first; outbound messages only through M14 when a real provider exists     | `ai.notification` [V]; M14 mock      |
| User preferences           | Snooze, dismiss, per-type off                                                                              | `ai.digest_snooze` [V]; per-type [P] |
| Deduplication              | Same condition refreshes the existing signal instead of creating a new one                                 | `raiseRisks` created/refreshed [V]   |
| Outcome tracking           | Acted, dismissed, resolved, measured                                                                       | `ai.outcome`, `ai.feedback` [V]      |

## 3. Rules

1. **No new event system.** A new consumer or queue requires a documented need: a freshness requirement the scheduled pass cannot meet, measured, plus an owner approval (ADR-AR-11).
2. Audience by permission and branch scope; background items run under a stored scope re-validated at delivery; scope loss stops delivery.
3. Every item states trigger, severity, why now and how to dismiss.
4. Failure of one tenant or one pass never stops others (isolation per franchise already practised in the scheduler [V]).
5. Delivery limits and quiet rules set by the owner [U].
