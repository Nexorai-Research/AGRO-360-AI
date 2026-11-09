# D2707 — Payment Lifecycle & Provider Adapter Specification

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for finance/security review. Payment provider is not chosen; the adapter contract is provider-neutral. |
| Owner / reviewers | Finance owner (owner); Security owner, Solution architect, Legal |
| Sources | D2701, D2702, D2706, D2708; UC-044, 116, 164–165, 171, 271; Blueprint V1.0 §9.3 |
| Depends on | D2706, D2708 |
| Required before | R3 (cash/manual tenders), R8 (gateway) |
| Assumptions | R3 supports cash, manual UPI/card slip, cheque and credit; live gateway arrives later behind the same adapter interface |

## 1. Scope
Tender model, payment states, split payment, customer receipts and allocation, unknown-outcome handling, provider adapter interface, webhook verification, reconciliation, refunds boundary.

## 2. Tender types
| Tender | Immediate effect | Notes |
|---|---|---|
| CASH | Cash drawer increases | Counted at shift close |
| UPI_MANUAL / CARD_SLIP | Recorded with reference | Confirmed by cashier; reconciled to statement later |
| UPI_GATEWAY / CARD_GATEWAY | Payment intent via adapter | Needs captured status |
| CHEQUE | Pending until cleared | Cheque lifecycle in M09 |
| CREDIT | Creates receivable | Subject to credit check |
| ADVANCE | Applies customer advance | Reduces advance balance |
A sale may combine tenders; Σ tenders = invoice total (cash rounding tracked separately).

## 3. Payment lifecycle
```
INITIATED -> PENDING -> CAPTURED -> (SETTLED)
                    \-> FAILED
                    \-> UNKNOWN -> (CAPTURED | FAILED) via webhook or reconciliation
CAPTURED -> REFUND_PENDING -> REFUNDED | REFUND_FAILED
```
- UNKNOWN is a first-class state: timeout, lost response, ambiguous provider reply. It is never retried blindly and never treated as failure or success until resolved.
- An invoice can finalise only with CAPTURED (or non-gateway) tenders; for gateway tenders the invoice stays DRAFT until CAPTURED, or is finalised as credit-pending by policy.
- Each state change is an append-only `payment_event`; the payment row is derived.

## 4. Idempotency
Every payment command carries `Idempotency-Key`; the adapter call uses a deterministic provider reference (`tenant:payment_id:attempt`). A repeated call returns the original payment. Provider callbacks are deduplicated by provider event id.

## 5. Customer receipts and allocation (M09)
A receipt is money received, possibly unapplied. Allocation links receipt to invoices; `Σ allocations ≤ receipt.amount` and per invoice `≤ outstanding`. Allocation is its own command, idempotent, reversible by reversal (not delete). Journal: receipt Dr Cash/Bank, Cr Receivable (or Advance if unapplied); allocation of advance moves Advance to Receivable.

## 6. Cheques
RECEIVED → DEPOSITED → CLEARED | BOUNCED. Clearing posts to bank; bounce reverses allocation and may add charges and raise credit hold. Post-dated cheques stay off ageing relief until cleared.

## 7. Provider adapter interface
```
PaymentProvider {
  createIntent(amount, currency, reference, method, metadata, idempotencyKey) -> {providerRef, status, qrPayload?}
  getStatus(providerRef) -> status
  capture(providerRef) / cancel(providerRef)
  refund(providerRef, amount, reason, idempotencyKey) -> {refundRef, status}
  verifyWebhook(headers, rawBody) -> {valid, event}
  parseSettlementFile(file) -> settlementLines[]
}
```
Rules: provider-specific fields stay inside the adapter; timeouts and retry policy are explicit; secrets are referenced from the vault; raw card data is never stored or logged (tokenisation by provider); sandbox and production are separate configurations.

## 8. Webhooks
Verify signature over the raw body; check timestamp window; deduplicate by provider event id; process asynchronously; respond quickly; invalid signature → rejected and logged; unknown payment reference → quarantined for review.

## 9. Reconciliation
Daily job compares provider settlement/statement lines with CAPTURED payments by reference and amount: MATCHED, MISSING_IN_PROVIDER, MISSING_IN_SYSTEM, AMOUNT_MISMATCH. Differences go to an exception queue; fees and chargebacks post through approved journals (D2708). UNKNOWN payments older than a threshold escalate.

## 10. Refunds boundary
Refund of a captured payment is initiated from a return/credit note (D2801); amount ≤ captured − refunded; approval above limit; same lifecycle with idempotency.

## 11. Cash drawer
Shift open with opening float; cash tender increments expected cash; close compares counted vs expected; difference posts to cash short/over with approval; blind count option.

## 12. Security and audit
Permissions: payment.record, payment.refund, payment.reconcile, receipt.allocate, cheque.manage. Provider credentials in vault; webhook endpoints per tenant secret; PCI scope kept minimal by never touching card data. Every state change audited.

## 13. Test strategy
Lifecycle table tests; UNKNOWN resolution via webhook and via reconciliation; duplicate callback; replayed command; tampered webhook; allocation limits; cheque bounce reversal; split tender totals; refund limits; shift close difference; adapter contract tests with a fake provider (timeouts, 5xx, duplicate, out-of-order events).

## 14. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2707-OD-01 | Payment provider selection and fee model | Finance + Legal |
| D2707-OD-02 | Policy for invoices awaiting gateway confirmation | Product + Finance |
| D2707-OD-03 | UPI static QR vs dynamic QR per sale | Product |
| D2707-OD-04 | Cash rounding rule | Finance + Tax advisor |
| D2707-OD-05 | Chargeback handling | Finance |

## 15. Acceptance criteria
- AC-D2707-01: All lifecycle transitions and UNKNOWN paths tested with the fake provider.
- AC-D2707-02: No duplicate money effect under retry/replay.
- AC-D2707-03: Reconciliation categories detected with injected differences.
- AC-D2707-04: Reviewer records decision.

## 16. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold template |
| 0.2 | 2026-11-01 | Domain content authored |
