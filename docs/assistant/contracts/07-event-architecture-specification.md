# 07 Event Architecture Specification

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

## 1. Existing event infrastructure [V]

| Element                     | Fact                                                                                                                                                                                                                                        | Evidence                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Transactional outbox        | A row in `shared.outbox_message` is written in the same transaction as the business change                                                                                                                                                  | `writeOutbox` in `packages/kernel/src/platform-ports.ts` |
| Envelope                    | tenant id, message id, aggregate type, aggregate id, aggregate version, event type, schema version, ordering key, correlation id, payload, created time, attempts                                                                           | `packages/outbox/src/index.ts`                           |
| Relay                       | Publishes committed rows to a queue named `domain-events`, **at least once**, ordered per ordering key; exponential backoff (2 s base, 300 s cap); after 10 failed attempts the message is parked (`dead_at`) and stops blocking later ones | `relayOnce`                                              |
| Consumer duplicate handling | Consumers must be idempotent through `shared.processed_event` (tenant, consumer, event id)                                                                                                                                                  | `0001`, relay header comment                             |
| Consumers today             | One: the identity consumer in the worker                                                                                                                                                                                                    | `apps/worker/src/main.ts`, `identity-consumer.ts`        |
| Producers                   | 15 modules write outbox events (all except M13)                                                                                                                                                                                             | grep of `writeOutbox` and module `emit` helpers          |
| Event naming                | PascalCase past-tense names (`InvoiceCommitted`)                                                                                                                                                                                            | ADR 0018 item 5                                          |
| Schema versions             | Default 1; no producer sets another value                                                                                                                                                                                                   | grep `schemaVersion:` found none                         |

## 2. Assistant event principles

1. **No new event system.** Assistant events are written through the same outbox helper in the transaction of the state change they describe; consumers are added only on a proved need (ADR-AR-11).
2. **Prefix `Assistant`** for assistant-owned events to avoid collision with existing names (`ApprovalRequested`, `ApprovalDecided` already belong to M02) (KC-08).
3. **Payloads carry ids and counts only**: never conversation text, prompts, tokens or personal data (as `emitAi` already states [V `events.ts`]).
4. **Tenant context is the envelope's**; consumers run under the event's tenant and must not widen it.
5. **Causation**: the envelope has no causation reference (KC-03); until decided, assistant events carry `causationId` in the payload as an additive field.
6. **Existing M15 events** (`RecommendationCreated`, `ApprovalGranted`, `RiskSignalRaised`, `DriftDetected`) are reused for recommendations and signals.
7. Consumption by the assistant is scheduler-first: scheduled passes already evaluate alerts and projections [V `scheduler.ts`]; an outbox consumer is added only when a freshness need cannot be met (ADR-AR-11, KC-05).

## 3. Contract rules

Each event has a unique ID, name, version (integer in `schema_version`), producer, consumers, meaning, trigger, payload, tenant context, correlation id, causation reference, timestamp, ordering, delivery guarantee, duplicate handling, retry, dead-letter handling and audit (catalogue in `08`).
