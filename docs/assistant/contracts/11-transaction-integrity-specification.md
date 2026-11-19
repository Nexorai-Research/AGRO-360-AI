# 11 Transaction Integrity Specification

Status: **PROPOSED contracts, Prompt 05. Documentation only; no code, schema, migration, API, event producer or business logic changed; nothing was executed.** Scope: AGRO 360 AI only; the three products excluded by Prompt 03 section 2 are not analysed. No technology, provider or model is selected. Finding classes: **VERIFIED** (seen in the repository, path given), **PROPOSED**, **GAP**, **BLOCKED**, **REQUIRES APPROVAL**. Approved inputs used, not regenerated: `baseline/`, `prs/`, `arch/`, `modules/`, `security/`, `decisions/`. Index: [README.md](README.md).

This is a critical requirement. The assistant implements **no** business rule of these areas; it calls the owner's service and verifies the result.

| Area                        | Existing invariants [V]                                                                                                                   | Assistant interaction                                                                                     | Evidence                                                                                                           |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Inventory ledger            | Append-only stock ledger; negative stock blocked by constraint; adjustments need approval; transfers and write-offs post movements        | Read via inventory routes; advice; no ledger mutation; adjustments are not assistant executions           | README rule 2; CR-36; `StockMovementPosted`, `AdjustmentApproved` events [V]                                       |
| Accounting and double entry | Journals balance at commit; posting into a locked period fails; vouchers can be reversed (`VoucherReversed`)                              | Read; voucher draft with entry typed by a person; no posting                                              | README rule 2; `PROMPT_10` report; events [V]                                                                      |
| Procurement lifecycle       | Requisition, order (submit, approve, send, close, cancel), receipt, bill match, return, debit note                                        | Read status; requisition and return drafts only                                                           | Events `RequisitionSubmitted`, `PurchaseOrderApproved`, `PurchaseReturned` [V]                                     |
| Goods receipt lifecycle     | Receipt posts stock and cost; reversal exists                                                                                             | Read only; aggregate read port missing (KC-06)                                                            | `GoodsReceived`, `GoodsReceiptReversed` [V]                                                                        |
| POS transaction lifecycle   | Invoice finalised with server recomputation of prices, tax, totals; idempotent; cancellation and returns exist; day close                 | None (assistant does not bill)                                                                            | `finalizeInvoice` with Idempotency-Key [V `sales.controller.ts`]; `InvoiceCancelled`, `SalesReturned`, `DayClosed` |
| Credit and interest         | Credit limits and holds; interest runs (off by default) post simple daily interest; write-offs, settlements and adjustments are workflows | Read exposure and runs; no run creation, waiver or write-off                                              | `CreditHoldSet`, `InterestPosted`, `DebtWrittenOff` [V]; routes in `06`                                            |
| Payment recording           | Receipt applies to oldest dues first; unallocation exists; cheques clear or bounce                                                        | Record receipt (Class C) with approval; re-read allocation                                                | `POST /receipts`; `CustomerPaymentReceived`, `PaymentUnallocated`, `ChequeBounced` [V]                             |
| Reversal and cancellation   | Each module offers its own: invoice cancel, sales return, goods receipt reversal, voucher reversal, payroll reversal, unallocation        | The assistant states a reversal path only if the module has one (list here); it never reverses on its own | Events above [V]                                                                                                   |

## Mandatory rules

1. **No direct database mutation by the model or by assistant code**; writes only through owner endpoints or public ports (SEC-ACT-06; fitness test).
2. **No bypass of business services**: every effect passes the owner's validation, permission, scope, period lock and numbering.
3. **No duplicate execution**: one confirmation yields one idempotency key; repeated calls return the first result (`12`).
4. **Transaction ownership**: the owner module's transaction holds the effect, the idempotency record and the outbox event [V]; the assistant never opens a business transaction of its own across modules and never spans modules in one transaction.
5. **Success is never inferred from submission.** A write is reported successful only when (a) the owner answered with success and a resource reference, (b) the idempotency replay header is read (a replay is reported as the earlier result), and (c) the assistant re-reads the resource through the owner's read route and the values match what was approved. Otherwise it reports failure, unknown or partial exactly.
6. **Timeouts**: after a timeout the outcome is read back before any statement is made; the write is not retried automatically.
7. **Auditability**: approval, execution request, execution result and verification are each recorded with the correlation id.
8. **Approval**: Class C needs approval bound to the payload (security docs); a changed field voids it.
9. **Partial completion** is stated with exactly what changed; the owner's reversal path is named if one exists.

## Verification reads for the approved chat writes

| Write          | Verification read    | Compared fields                                     |
| -------------- | -------------------- | --------------------------------------------------- |
| Add customer   | `GET /customers/:id` | name, mobile, village, tax id as approved           |
| Record payment | `GET /receipts/:id`  | customer, amount, mode, date, reference, allocation |
