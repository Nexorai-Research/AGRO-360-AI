# 08 Event Contract Catalogue

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

## 1. Envelope [V]

| Field                                           | Meaning                                               | Class       |
| ----------------------------------------------- | ----------------------------------------------------- | ----------- |
| tenant_id                                       | From the writing transaction                          | V           |
| id                                              | uuid (v7) of the message                              | V           |
| aggregate_type, aggregate_id, aggregate_version | Subject of the event                                  | V           |
| event_type                                      | PascalCase name                                       | V           |
| schema_version                                  | Integer, default 1; no event sets another value today | V           |
| ordering_key                                    | Default `aggregateType:aggregateId`                   | V           |
| correlation_id                                  | From the request context                              | V           |
| payload                                         | jsonb                                                 | V           |
| created_at, published_at, attempts, dead_at     | Delivery bookkeeping                                  | V           |
| causation reference                             | Not in the envelope                                   | GAP (KC-03) |

## 2. Business events used by the assistant

Mapping of the events requested by Prompt 05 to what exists. Only events seen in module code are marked VERIFIED.

### EV-B01 InvoiceCommitted

| Item                | Content                                                               |
| ------------------- | --------------------------------------------------------------------- |
| Event ID and name   | EV-B01: InvoiceCommitted                                              |
| Version             | 1                                                                     |
| Producer            | sales (M07)                                                           |
| Consumer            | None today; proactive via scheduled passes                            |
| Business meaning    | A sales invoice was finalised                                         |
| Trigger             | Invoice finalize transaction commits                                  |
| Payload             | invoice id, branch, totals [V `finalize-invoice.ts`]                  |
| Tenant context      | Envelope tenant id from the writing transaction                       |
| Correlation ID      | Envelope correlation id [V]                                           |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided               |
| Timestamp           | Envelope created time [V]                                             |
| Ordering            | Per aggregate (Invoice id) (ordering key)                             |
| Delivery guarantee  | At least once [V]                                                     |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]   |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]              |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V]  |
| Audit               | Event row retained; consumer actions audited                          |
| Status              | VERIFIED; Also SalesReturned, InvoiceCancelled, SalesDocumentInvoiced |

### EV-B02 PurchaseOrderSubmitted (also Approved, Sent, Closed, Cancelled)

| Item                | Content                                                                        |
| ------------------- | ------------------------------------------------------------------------------ |
| Event ID and name   | EV-B02: PurchaseOrderSubmitted (also Approved, Sent, Closed, Cancelled)        |
| Version             | 1                                                                              |
| Producer            | procurement (M06)                                                              |
| Consumer            | None                                                                           |
| Business meaning    | A purchase order moved to submitted                                            |
| Trigger             | PO status change                                                               |
| Payload             | order id, status [V events list]                                               |
| Tenant context      | Envelope tenant id from the writing transaction                                |
| Correlation ID      | Envelope correlation id [V]                                                    |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided                        |
| Timestamp           | Envelope created time [V]                                                      |
| Ordering            | Per PurchaseOrder id (ordering key)                                            |
| Delivery guarantee  | At least once [V]                                                              |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]            |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]                       |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V]           |
| Audit               | Event row retained; consumer actions audited                                   |
| Status              | VERIFIED (nearest to 'purchase created'; no PurchaseOrderCreated event exists) |

### EV-B03 GoodsReceived (also GoodsReceiptReversed)

| Item                | Content                                                              |
| ------------------- | -------------------------------------------------------------------- |
| Event ID and name   | EV-B03: GoodsReceived (also GoodsReceiptReversed)                    |
| Version             | 1                                                                    |
| Producer            | procurement (M06)                                                    |
| Consumer            | None                                                                 |
| Business meaning    | Stock received against an order                                      |
| Trigger             | Goods receipt posting                                                |
| Payload             | receipt id, lines [V event names]                                    |
| Tenant context      | Envelope tenant id from the writing transaction                      |
| Correlation ID      | Envelope correlation id [V]                                          |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided              |
| Timestamp           | Envelope created time [V]                                            |
| Ordering            | Per GoodsReceipt id (ordering key)                                   |
| Delivery guarantee  | At least once [V]                                                    |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]  |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]             |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V] |
| Audit               | Event row retained; consumer actions audited                         |
| Status              | VERIFIED                                                             |

### EV-B04 StockMovementPosted (also TransferPosted, StockWrittenOff, AdjustmentApproved)

| Item                | Content                                                                                |
| ------------------- | -------------------------------------------------------------------------------------- |
| Event ID and name   | EV-B04: StockMovementPosted (also TransferPosted, StockWrittenOff, AdjustmentApproved) |
| Version             | 1                                                                                      |
| Producer            | inventory (M05)                                                                        |
| Consumer            | None                                                                                   |
| Business meaning    | A stock ledger movement was posted                                                     |
| Trigger             | Ledger insert                                                                          |
| Payload             | movement refs [V event names]                                                          |
| Tenant context      | Envelope tenant id from the writing transaction                                        |
| Correlation ID      | Envelope correlation id [V]                                                            |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided                                |
| Timestamp           | Envelope created time [V]                                                              |
| Ordering            | Per StockMovement id (ordering key)                                                    |
| Delivery guarantee  | At least once [V]                                                                      |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]                    |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]                               |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V]                   |
| Audit               | Event row retained; consumer actions audited                                           |
| Status              | VERIFIED                                                                               |

### EV-B05 LowStockRaised, BatchNearExpiry, BatchExpired

| Item                | Content                                                              |
| ------------------- | -------------------------------------------------------------------- |
| Event ID and name   | EV-B05: LowStockRaised, BatchNearExpiry, BatchExpired                |
| Version             | 1                                                                    |
| Producer            | inventory (M05)                                                      |
| Consumer            | None                                                                 |
| Business meaning    | Stock threshold or expiry condition raised                           |
| Trigger             | Scheduled alert pass                                                 |
| Payload             | alert id, sku, branch [V]                                            |
| Tenant context      | Envelope tenant id from the writing transaction                      |
| Correlation ID      | Envelope correlation id [V]                                          |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided              |
| Timestamp           | Envelope created time [V]                                            |
| Ordering            | Per Alert id (ordering key)                                          |
| Delivery guarantee  | At least once [V]                                                    |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]  |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]             |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V] |
| Audit               | Event row retained; consumer actions audited                         |
| Status              | VERIFIED                                                             |

### EV-B06 CustomerPaymentReceived (also PaymentUnallocated)

| Item                | Content                                                              |
| ------------------- | -------------------------------------------------------------------- |
| Event ID and name   | EV-B06: CustomerPaymentReceived (also PaymentUnallocated)            |
| Version             | 1                                                                    |
| Producer            | credit (M09)                                                         |
| Consumer            | None                                                                 |
| Business meaning    | A receipt was recorded                                               |
| Trigger             | Receipt posting                                                      |
| Payload             | receipt id, customer [V]                                             |
| Tenant context      | Envelope tenant id from the writing transaction                      |
| Correlation ID      | Envelope correlation id [V]                                          |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided              |
| Timestamp           | Envelope created time [V]                                            |
| Ordering            | Per Receipt id (ordering key)                                        |
| Delivery guarantee  | At least once [V]                                                    |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]  |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]             |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V] |
| Audit               | Event row retained; consumer actions audited                         |
| Status              | VERIFIED                                                             |

### EV-B07 Outstanding balance changed

| Item                | Content                                                                                                                        |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Event ID and name   | EV-B07: Outstanding balance changed                                                                                            |
| Version             | -                                                                                                                              |
| Producer            | none                                                                                                                           |
| Consumer            | n/a                                                                                                                            |
| Business meaning    | Customer balance moved                                                                                                         |
| Trigger             | Derived from InvoiceCommitted, CustomerPaymentReceived, CustomerAccountAdjusted, InterestPosted, DebtWrittenOff, SalesReturned |
| Payload             | n/a                                                                                                                            |
| Tenant context      | Envelope tenant id from the writing transaction                                                                                |
| Correlation ID      | Envelope correlation id [V]                                                                                                    |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided                                                                        |
| Timestamp           | Envelope created time [V]                                                                                                      |
| Ordering            | n/a (ordering key)                                                                                                             |
| Delivery guarantee  | At least once [V]                                                                                                              |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]                                                            |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]                                                                       |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V]                                                           |
| Audit               | Event row retained; consumer actions audited                                                                                   |
| Status              | GAP; No single event exists (KC-04); consumers combine the specific events                                                     |

### EV-B08 CustomerAccountAdjusted, WriteOffProposed, DebtWrittenOff (approvals: M02 ApprovalDecided)

| Item                | Content                                                                                            |
| ------------------- | -------------------------------------------------------------------------------------------------- |
| Event ID and name   | EV-B08: CustomerAccountAdjusted, WriteOffProposed, DebtWrittenOff (approvals: M02 ApprovalDecided) |
| Version             | 1                                                                                                  |
| Producer            | credit (M09), identity (M02)                                                                       |
| Consumer            | None                                                                                               |
| Business meaning    | Credit adjustment or write-off recorded                                                            |
| Trigger             | Adjustment workflow                                                                                |
| Payload             | customer id, amounts [V]                                                                           |
| Tenant context      | Envelope tenant id from the writing transaction                                                    |
| Correlation ID      | Envelope correlation id [V]                                                                        |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided                                            |
| Timestamp           | Envelope created time [V]                                                                          |
| Ordering            | Per Customer id (ordering key)                                                                     |
| Delivery guarantee  | At least once [V]                                                                                  |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]                                |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]                                           |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V]                               |
| Audit               | Event row retained; consumer actions audited                                                       |
| Status              | VERIFIED                                                                                           |

### EV-B09 Business transaction completed

| Item                | Content                                                              |
| ------------------- | -------------------------------------------------------------------- |
| Event ID and name   | EV-B09: Business transaction completed                               |
| Version             | -                                                                    |
| Producer            | none                                                                 |
| Consumer            | n/a                                                                  |
| Business meaning    | Generic completion                                                   |
| Trigger             | n/a                                                                  |
| Payload             | n/a                                                                  |
| Tenant context      | Envelope tenant id from the writing transaction                      |
| Correlation ID      | Envelope correlation id [V]                                          |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided              |
| Timestamp           | Envelope created time [V]                                            |
| Ordering            | n/a (ordering key)                                                   |
| Delivery guarantee  | At least once [V]                                                    |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]  |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]             |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V] |
| Audit               | Event row retained; consumer actions audited                         |
| Status              | GAP; No generic event; not proposed (consumers use specific events)  |

## 3. Assistant events (all PROPOSED)

### EV-A01 AssistantConversationCreated

| Item                | Content                                                              |
| ------------------- | -------------------------------------------------------------------- |
| Event ID and name   | EV-A01: AssistantConversationCreated                                 |
| Version             | 1                                                                    |
| Producer            | MOD-012                                                              |
| Consumer            | MOD-017                                                              |
| Business meaning    | A stored conversation started (history enabled only)                 |
| Trigger             | First persisted turn                                                 |
| Payload             | conversationId, sessionRef (no text)                                 |
| Tenant context      | Envelope tenant id from the writing transaction                      |
| Correlation ID      | Envelope correlation id [V]                                          |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided              |
| Timestamp           | Envelope created time [V]                                            |
| Ordering            | Per conversation (ordering key)                                      |
| Delivery guarantee  | At least once [V]                                                    |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]  |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]             |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V] |
| Audit               | Event row retained; consumer actions audited                         |
| Status              | PROPOSED                                                             |

### EV-A02 AssistantInteractionCompleted

| Item                | Content                                                              |
| ------------------- | -------------------------------------------------------------------- |
| Event ID and name   | EV-A02: AssistantInteractionCompleted                                |
| Version             | 1                                                                    |
| Producer            | MOD-006                                                              |
| Consumer            | MOD-015, MOD-017                                                     |
| Business meaning    | A turn finished                                                      |
| Trigger             | End of turn                                                          |
| Payload             | turnId, outcome, tool names, durationMs (no text)                    |
| Tenant context      | Envelope tenant id from the writing transaction                      |
| Correlation ID      | Envelope correlation id [V]                                          |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided              |
| Timestamp           | Envelope created time [V]                                            |
| Ordering            | Per session (ordering key)                                           |
| Delivery guarantee  | At least once [V]                                                    |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]  |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]             |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V] |
| Audit               | Event row retained; consumer actions audited                         |
| Status              | PROPOSED; Mirrors the decision-log row                               |

### EV-A03 AssistantToolExecutionRequested

| Item                | Content                                                              |
| ------------------- | -------------------------------------------------------------------- |
| Event ID and name   | EV-A03: AssistantToolExecutionRequested                              |
| Version             | 1                                                                    |
| Producer            | MOD-009                                                              |
| Consumer            | MOD-016, MOD-017                                                     |
| Business meaning    | An approved tool call is about to run                                |
| Trigger             | Execute step                                                         |
| Payload             | requestId, tool, version, payloadHash                                |
| Tenant context      | Envelope tenant id from the writing transaction                      |
| Correlation ID      | Envelope correlation id [V]                                          |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided              |
| Timestamp           | Envelope created time [V]                                            |
| Ordering            | Per request (ordering key)                                           |
| Delivery guarantee  | At least once [V]                                                    |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]  |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]             |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V] |
| Audit               | Event row retained; consumer actions audited                         |
| Status              | PROPOSED                                                             |

### EV-A04 AssistantApprovalRequested

| Item                | Content                                                                    |
| ------------------- | -------------------------------------------------------------------------- |
| Event ID and name   | EV-A04: AssistantApprovalRequested                                         |
| Version             | 1                                                                          |
| Producer            | MOD-010                                                                    |
| Consumer            | MOD-014 (notify approver), MOD-016                                         |
| Business meaning    | A proposal awaits approval                                                 |
| Trigger             | Proposal presented                                                         |
| Payload             | proposalId, tool, tier, approver role                                      |
| Tenant context      | Envelope tenant id from the writing transaction                            |
| Correlation ID      | Envelope correlation id [V]                                                |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided                    |
| Timestamp           | Envelope created time [V]                                                  |
| Ordering            | Per proposal (ordering key)                                                |
| Delivery guarantee  | At least once [V]                                                          |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]        |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]                   |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V]       |
| Audit               | Event row retained; consumer actions audited                               |
| Status              | PROPOSED; Name differs from M02 `ApprovalRequested` [V] on purpose (KC-08) |

### EV-A05 AssistantApprovalCompleted

| Item                | Content                                                                      |
| ------------------- | ---------------------------------------------------------------------------- |
| Event ID and name   | EV-A05: AssistantApprovalCompleted                                           |
| Version             | 1                                                                            |
| Producer            | MOD-010                                                                      |
| Consumer            | MOD-009, MOD-016                                                             |
| Business meaning    | Approval granted, rejected, expired, revoked or invalidated                  |
| Trigger             | State change                                                                 |
| Payload             | proposalId, decision, approver ref                                           |
| Tenant context      | Envelope tenant id from the writing transaction                              |
| Correlation ID      | Envelope correlation id [V]                                                  |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided                      |
| Timestamp           | Envelope created time [V]                                                    |
| Ordering            | Per proposal (ordering key)                                                  |
| Delivery guarantee  | At least once [V]                                                            |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]          |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]                     |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V]         |
| Audit               | Event row retained; consumer actions audited                                 |
| Status              | PROPOSED; Existing `ApprovalGranted` [V M15] covers recommendation approvals |

### EV-A06 AssistantToolExecutionCompleted

| Item                | Content                                                              |
| ------------------- | -------------------------------------------------------------------- |
| Event ID and name   | EV-A06: AssistantToolExecutionCompleted                              |
| Version             | 1                                                                    |
| Producer            | MOD-009                                                              |
| Consumer            | MOD-015, MOD-016, MOD-017                                            |
| Business meaning    | Execution finished and verified                                      |
| Trigger             | After re-read                                                        |
| Payload             | requestId, outcome, verification, resultRef                          |
| Tenant context      | Envelope tenant id from the writing transaction                      |
| Correlation ID      | Envelope correlation id [V]                                          |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided              |
| Timestamp           | Envelope created time [V]                                            |
| Ordering            | Per request (ordering key)                                           |
| Delivery guarantee  | At least once [V]                                                    |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]  |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]             |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V] |
| Audit               | Event row retained; consumer actions audited                         |
| Status              | PROPOSED                                                             |

### EV-A07 AssistantToolExecutionFailed

| Item                | Content                                                              |
| ------------------- | -------------------------------------------------------------------- |
| Event ID and name   | EV-A07: AssistantToolExecutionFailed                                 |
| Version             | 1                                                                    |
| Producer            | MOD-009                                                              |
| Consumer            | MOD-015, MOD-016, MOD-017                                            |
| Business meaning    | Execution failed or timed out                                        |
| Trigger             | Failure                                                              |
| Payload             | requestId, failureClass, partialState                                |
| Tenant context      | Envelope tenant id from the writing transaction                      |
| Correlation ID      | Envelope correlation id [V]                                          |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided              |
| Timestamp           | Envelope created time [V]                                            |
| Ordering            | Per request (ordering key)                                           |
| Delivery guarantee  | At least once [V]                                                    |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]  |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]             |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V] |
| Audit               | Event row retained; consumer actions audited                         |
| Status              | PROPOSED                                                             |

### EV-A08 AssistantInsightGenerated

| Item                | Content                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------- |
| Event ID and name   | EV-A08: AssistantInsightGenerated                                                                     |
| Version             | 1                                                                                                     |
| Producer            | MOD-014                                                                                               |
| Consumer            | MOD-001 (pull), MOD-017                                                                               |
| Business meaning    | A proactive item was raised                                                                           |
| Trigger             | Pass evaluation                                                                                       |
| Payload             | notificationId, kind, severity, dedupeKey                                                             |
| Tenant context      | Envelope tenant id from the writing transaction                                                       |
| Correlation ID      | Envelope correlation id [V]                                                                           |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided                                               |
| Timestamp           | Envelope created time [V]                                                                             |
| Ordering            | Per dedupe key (ordering key)                                                                         |
| Delivery guarantee  | At least once [V]                                                                                     |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]                                   |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]                                              |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V]                                  |
| Audit               | Event row retained; consumer actions audited                                                          |
| Status              | PROPOSED; Existing `RiskSignalRaised`, `RecommendationCreated`, `DriftDetected` [V] cover M15 signals |

### EV-A09 AssistantFeedbackSubmitted

| Item                | Content                                                              |
| ------------------- | -------------------------------------------------------------------- |
| Event ID and name   | EV-A09: AssistantFeedbackSubmitted                                   |
| Version             | 1                                                                    |
| Producer            | MOD-015                                                              |
| Consumer            | MOD-015, MOD-017                                                     |
| Business meaning    | A person rated an answer                                             |
| Trigger             | Rating                                                               |
| Payload             | turnRef, rating (no text)                                            |
| Tenant context      | Envelope tenant id from the writing transaction                      |
| Correlation ID      | Envelope correlation id [V]                                          |
| Causation reference | Payload `causationId` (additive) until KC-03 is decided              |
| Timestamp           | Envelope created time [V]                                            |
| Ordering            | Per turn (ordering key)                                              |
| Delivery guarantee  | At least once [V]                                                    |
| Duplicate handling  | Consumer records `processed_event` (tenant, consumer, event id) [V]  |
| Retry               | Relay backoff 2 s base, 300 s cap, up to 10 attempts [V]             |
| Dead-letter         | Parked with `dead_at` after maximum attempts; operator attention [V] |
| Audit               | Event row retained; consumer actions audited                         |
| Status              | PROPOSED                                                             |

## Corrections (ACR-004, ACR-008, ACR-009)

Applied 2026-11-19 on the owner's approval ("all recommended approved hai, apply karo"). Additive: no earlier row is changed; where this section differs from an earlier row, this section governs. Baseline AST-BL-001 version 1.1.0. Request: `closure/WP_T9_CHANGE_REQUEST_PACK.md`.

- **Event consumption is not a module dependency (ACR-004, VF-05).** A consumer of an event is notified; it does not depend on the producer for correctness. For the module dependency rule only call dependencies count. Logical cycles through MOD-015, MOD-016 and MOD-017 that came from counting consumers as dependents therefore do not exist.
- **One path for audit and outcome data.** Audit and outcome records are written by call in the producing module's own transaction (as the decision log `logInvocation` does today). The audit-related events EV-A03, EV-A06 and EV-A07 are notifications and are not the record. INT-22, INT-23 and INT-29 stay the audit path. This choice follows the existing implementation and the Architecture owner can change it by a further request.
- **EV-A09** has MOD-015 as both producer and consumer: the self-consumption is removed; MOD-015 reads its own record directly and MOD-017 remains the consumer.
- **Causation (ACR-008, KC-03).** `causationId` is an additive payload field of every assistant event, as already stated in each event entry; the envelope is not changed.
- **Name collision (ACR-009, KC-08).** Verified: all nine assistant events carry the `Assistant` prefix and none equals `ApprovalRequested` or `ApprovalDecided` of M02. No rename is needed.
