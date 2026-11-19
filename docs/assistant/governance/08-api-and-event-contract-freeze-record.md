# 08 API and Event Contract Freeze Record

Status: **GOVERNANCE RECORD, Prompt 07. Documentation only: no application source, schema, migration, API, security implementation or approved baseline content was changed except the two non-destructive corrections recorded in `10` section 7 (ACR-001, ACR-002).** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 stay outside scope for every future prompt. No technology is prescribed. Index: [README.md](README.md).

Frozen from `contracts/` (not regenerated). Controlled version for every contract: **1.0**. Versioning rules: `contracts/16` and `12` of this set. Status words: EXISTING (verified in the repository), PROPOSED, GAP (no implementation).

## 1. Counts

| Contract kind           | Count                                          | Existing           | Proposed or gap                           |
| ----------------------- | ---------------------------------------------- | ------------------ | ----------------------------------------- |
| API contracts           | 29                                             | 15                 | 14                                        |
| Data contracts          | 14                                             | 6 (shape verified) | 8                                         |
| Business event mappings | 9                                              | 7                  | 2                                         |
| Assistant events        | 9                                              | 0                  | 9                                         |
| Error contract          | 1 (problem body, platform code map)            | existing           | 15 proposed codes pending mapping (VF-06) |
| Module interfaces       | 30 integration contracts and 18 operation sets | n/a                | all proposed                              |

## 2. Frozen contract list

| ID     | Name                                                         | Kind  | Version | Freeze state                                                       |
| ------ | ------------------------------------------------------------ | ----- | ------- | ------------------------------------------------------------------ |
| API-A1 | Create session                                               | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-A2 | Submit user message                                          | API   | 1.0     | EXISTING + PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07) |
| API-A3 | Retrieve conversation                                        | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-A4 | Retrieve conversation history                                | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-A5 | Cancel interaction                                           | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-A6 | Close session                                                | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-B1 | Retrieve authorized user context                             | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-B2 | Retrieve current application context                         | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-B3 | Retrieve authorized business context                         | API   | 1.0     | EXISTING; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-B4 | Validate context freshness                                   | API   | 1.0     | EXISTING; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-B5 | Resolve contextual references                                | API   | 1.0     | EXISTING + PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07) |
| API-C1 | Intent processing                                            | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-C2 | Contextual response generation                               | API   | 1.0     | EXISTING; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-C3 | Knowledge retrieval                                          | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-C4 | Memory retrieval                                             | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-C5 | Memory updates                                               | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-C6 | Recommendation retrieval                                     | API   | 1.0     | EXISTING; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-D1 | Retrieve available tools                                     | API   | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-D2 | Validate tool request                                        | API   | 1.0     | EXISTING + PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07) |
| API-D3 | Request action approval                                      | API   | 1.0     | EXISTING + PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07) |
| API-D4 | Execute approved action                                      | API   | 1.0     | EXISTING + PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07) |
| API-D5 | Retrieve execution status                                    | API   | 1.0     | EXISTING + PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07) |
| API-D6 | Cancel eligible execution                                    | API   | 1.0     | GAP; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)                 |
| API-D7 | Verify execution outcome                                     | API   | 1.0     | EXISTING + PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07) |
| API-E1 | Retrieve approval status                                     | API   | 1.0     | EXISTING + PROPOSED; FROZEN WITH PENDING CORRECTION (VF-06, VF-07) |
| API-E2 | Submit approval                                              | API   | 1.0     | EXISTING; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-E3 | Reject approval                                              | API   | 1.0     | EXISTING; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| API-E4 | Revoke eligible approval                                     | API   | 1.0     | GAP; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)                 |
| API-E5 | Retrieve audit references                                    | API   | 1.0     | EXISTING; FROZEN WITH PENDING CORRECTION (VF-06, VF-07)            |
| ADC-01 | Assistant session                                            | Data  | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-07, VF-23)            |
| ADC-02 | Conversation                                                 | Data  | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-23)                   |
| ADC-03 | Message                                                      | Data  | 1.0     | EXISTING (shape); FROZEN WITH PENDING CORRECTION (VF-07, VF-23)    |
| ADC-04 | Interaction context                                          | Data  | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-07, VF-23)            |
| ADC-05 | User preferences                                             | Data  | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-23)                   |
| ADC-06 | Memory reference                                             | Data  | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-23)                   |
| ADC-07 | Tool definition                                              | Data  | 1.0     | EXISTING (shape); FROZEN WITH PENDING CORRECTION (VF-23)           |
| ADC-08 | Tool execution request                                       | Data  | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-23)                   |
| ADC-09 | Tool execution result                                        | Data  | 1.0     | EXISTING (shape); FROZEN WITH PENDING CORRECTION (VF-07, VF-23)    |
| ADC-10 | Approval reference                                           | Data  | 1.0     | EXISTING (shape); FROZEN WITH PENDING CORRECTION (VF-23)           |
| ADC-11 | Audit reference                                              | Data  | 1.0     | EXISTING (shape); FROZEN WITH PENDING CORRECTION (VF-23)           |
| ADC-12 | Knowledge reference                                          | Data  | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-23)                   |
| ADC-13 | AI usage record                                              | Data  | 1.0     | PROPOSED; FROZEN WITH PENDING CORRECTION (VF-07, VF-23)            |
| ADC-14 | Proactive notification                                       | Data  | 1.0     | EXISTING (shape); FROZEN WITH PENDING CORRECTION (VF-23)           |
| EV-B01 | InvoiceCommitted                                             | Event | 1       | VERIFIED; FROZEN                                                   |
| EV-B02 | PurchaseOrderSubmitted (also Approved, Sent, Closed, Cancell | Event | 1       | VERIFIED; FROZEN                                                   |
| EV-B03 | GoodsReceived (also GoodsReceiptReversed)                    | Event | 1       | VERIFIED; FROZEN                                                   |
| EV-B04 | StockMovementPosted (also TransferPosted, StockWrittenOff, A | Event | 1       | VERIFIED; FROZEN                                                   |
| EV-B05 | LowStockRaised, BatchNearExpiry, BatchExpired                | Event | 1       | VERIFIED; FROZEN                                                   |
| EV-B06 | CustomerPaymentReceived (also PaymentUnallocated)            | Event | 1       | VERIFIED; FROZEN                                                   |
| EV-B07 | Outstanding balance changed                                  | Event | 1       | GAP; FROZEN                                                        |
| EV-B08 | CustomerAccountAdjusted, WriteOffProposed, DebtWrittenOff (a | Event | 1       | VERIFIED; FROZEN                                                   |
| EV-B09 | Business transaction completed                               | Event | 1       | GAP; FROZEN                                                        |
| EV-A01 | AssistantConversationCreated                                 | Event | 1       | PROPOSED; FROZEN                                                   |
| EV-A02 | AssistantInteractionCompleted                                | Event | 1       | PROPOSED; FROZEN                                                   |
| EV-A03 | AssistantToolExecutionRequested                              | Event | 1       | PROPOSED; FROZEN                                                   |
| EV-A04 | AssistantApprovalRequested                                   | Event | 1       | PROPOSED; FROZEN                                                   |
| EV-A05 | AssistantApprovalCompleted                                   | Event | 1       | PROPOSED; FROZEN                                                   |
| EV-A06 | AssistantToolExecutionCompleted                              | Event | 1       | PROPOSED; FROZEN                                                   |
| EV-A07 | AssistantToolExecutionFailed                                 | Event | 1       | PROPOSED; FROZEN                                                   |
| EV-A08 | AssistantInsightGenerated                                    | Event | 1       | PROPOSED; FROZEN                                                   |
| EV-A09 | AssistantFeedbackSubmitted                                   | Event | 1       | PROPOSED; FROZEN                                                   |

## 3. Freeze rules

1. Existing business endpoints, events and permissions are **never** altered by assistant work (`contracts/16`, `10`).
2. A contract changes only by a change request: additive = NON-BREAKING CONTRACT CHANGE (minor); removal or meaning change = BREAKING CHANGE (major, consumer approval).
3. The pending corrections (VF-06 error codes, VF-07 single owner, VF-09 failure matrix, VF-23 authority class and branch scope, KC-03 causation, KC-08 naming) are **approval items**; until approved the contracts are frozen as listed, with these limitations.
4. The existing `/assistant/chat` and `/assistant/chat/stream` contract is pinned by characterization tests before any change (WP-T1a).
