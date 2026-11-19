# 09 Producer-Consumer Matrix

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

## 1. Existing producers [V]

ai (M15), catalogue (M04), comms (M14), compliance (M11), credit (M09), customer (M08), finance (M10), hr (M12), identity (M02), integration (M16), inventory (M05), org (M03), platform (M01), procurement (M06), sales (M07). M13 (reporting) writes no outbox events. Event counts by module come from the `writeOutbox` and `emit` call sites (at least 174 distinct event names found at call sites by pattern search, a lower bound; among them the ones in `08`).

## 2. Existing consumers [V]

| Consumer          | Events                                                                             | Where                                  |
| ----------------- | ---------------------------------------------------------------------------------- | -------------------------------------- |
| Identity consumer | Identity directory events (user created, deactivated, reactivated, access changed) | `apps/worker/src/identity-consumer.ts` |

No other consumer exists. Events such as `InvoiceCommitted` or `LowStockRaised` are produced and relayed but have no consumer today (VERIFIED absence).

## 3. Assistant producers and consumers (proposed)

| Event                                  | Producer | Consumers                          | Consumer mechanism                                             |
| -------------------------------------- | -------- | ---------------------------------- | -------------------------------------------------------------- |
| EV-A01 AssistantConversationCreated    | MOD-012  | MOD-017                            | Internal read of the event row or scheduled pass; no new queue |
| EV-A02 AssistantInteractionCompleted   | MOD-006  | MOD-015, MOD-017                   | Internal read of the event row or scheduled pass; no new queue |
| EV-A03 AssistantToolExecutionRequested | MOD-009  | MOD-016, MOD-017                   | Internal read of the event row or scheduled pass; no new queue |
| EV-A04 AssistantApprovalRequested      | MOD-010  | MOD-014 (notify approver), MOD-016 | Internal read of the event row or scheduled pass; no new queue |
| EV-A05 AssistantApprovalCompleted      | MOD-010  | MOD-009, MOD-016                   | Internal read of the event row or scheduled pass; no new queue |
| EV-A06 AssistantToolExecutionCompleted | MOD-009  | MOD-015, MOD-016, MOD-017          | Internal read of the event row or scheduled pass; no new queue |
| EV-A07 AssistantToolExecutionFailed    | MOD-009  | MOD-015, MOD-016, MOD-017          | Internal read of the event row or scheduled pass; no new queue |
| EV-A08 AssistantInsightGenerated       | MOD-014  | MOD-001 (pull), MOD-017            | Internal read of the event row or scheduled pass; no new queue |
| EV-A09 AssistantFeedbackSubmitted      | MOD-015  | MOD-015, MOD-017                   | Internal read of the event row or scheduled pass; no new queue |

## 4. Business events and possible assistant consumers

| Business event                                                                                    | Verified producer            | Assistant use                  | Consumption approach                                                                             |
| ------------------------------------------------------------------------------------------------- | ---------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------ |
| EV-B01 InvoiceCommitted                                                                           | sales (M07)                  | Proactive scenarios (`prs/12`) | Scheduled pass reads the owner state; outbox consumer only if a freshness need is proved (KC-05) |
| EV-B02 PurchaseOrderSubmitted (also Approved, Sent, Closed, Cancelled)                            | procurement (M06)            | Proactive scenarios (`prs/12`) | Scheduled pass reads the owner state; outbox consumer only if a freshness need is proved (KC-05) |
| EV-B03 GoodsReceived (also GoodsReceiptReversed)                                                  | procurement (M06)            | Proactive scenarios (`prs/12`) | Scheduled pass reads the owner state; outbox consumer only if a freshness need is proved (KC-05) |
| EV-B04 StockMovementPosted (also TransferPosted, StockWrittenOff, AdjustmentApproved)             | inventory (M05)              | Proactive scenarios (`prs/12`) | Scheduled pass reads the owner state; outbox consumer only if a freshness need is proved (KC-05) |
| EV-B05 LowStockRaised, BatchNearExpiry, BatchExpired                                              | inventory (M05)              | Proactive scenarios (`prs/12`) | Scheduled pass reads the owner state; outbox consumer only if a freshness need is proved (KC-05) |
| EV-B06 CustomerPaymentReceived (also PaymentUnallocated)                                          | credit (M09)                 | Proactive scenarios (`prs/12`) | Scheduled pass reads the owner state; outbox consumer only if a freshness need is proved (KC-05) |
| EV-B07 Outstanding balance changed                                                                | none                         | Proactive scenarios (`prs/12`) | Scheduled pass reads the owner state; outbox consumer only if a freshness need is proved (KC-05) |
| EV-B08 CustomerAccountAdjusted, WriteOffProposed, DebtWrittenOff (approvals: M02 ApprovalDecided) | credit (M09), identity (M02) | Proactive scenarios (`prs/12`) | Scheduled pass reads the owner state; outbox consumer only if a freshness need is proved (KC-05) |
| EV-B09 Business transaction completed                                                             | none                         | Proactive scenarios (`prs/12`) | Scheduled pass reads the owner state; outbox consumer only if a freshness need is proved (KC-05) |

## 5. Rules

Every consumer enforces tenant and permission independently; no consumer trusts payload fields for authorization; duplicate and out-of-order deliveries are harmless because consumers re-read owner state (as the context projection does [V `PROMPT_12` s7]).

## Correction (ACR-004)

Applied 2026-11-19 on the owner's approval ("all recommended approved hai, apply karo"). Additive: no earlier row is changed; where this section differs from an earlier row, this section governs. Baseline AST-BL-001 version 1.1.0. Request: `closure/WP_T9_CHANGE_REQUEST_PACK.md`.

Consumers listed in this matrix are notified consumers, not dependents. See `08`, section "Corrections", for the rules on dependency, the audit path and EV-A09.
