# D2803 — Customer Credit & Receivables

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for finance/credit review. Interest and write-off rules are policy decisions. |
| Owner / reviewers | Finance owner (owner); Product owner, Collections lead, Security owner |
| Sources | D2707, D2708; UC-117, 161–175, 258–259; Blueprint V1.0 |
| Depends on | D2706–D2708 |
| Required before | R4 (core credit), R5–R6 (interest, write-off, advanced) |

## 1. Scope
Credit accounts, limits, terms (including harvest-linked due dates), credit sales, receipts, allocation, ledger and statements, ageing, reminders, promise-to-pay, credit hold, interest, settlement discount, bad-debt write-off, guarantors. One authoritative balance per customer.

## 2. Credit account
Fields: customer, limit, terms (days or dated schedule), season/harvest due date, hold flag, risk note. Exposure = open invoices + unapplied-adjusted receipts + post-dated cheques (policy) + approved pending orders. Limit change needs approval and is audited. Group exposure (household/FPO/guarantor) optional by policy.

## 3. Credit sale check
`CreditCheck(customer, amount)` → ALLOWED, NEEDS_APPROVAL (over limit, within approver authority), HOLD (blocked). Considers limit, overdue amount and age, hold flag. The check and the receivable creation happen in the finalise transaction.

## 4. Receipts and allocation
Receipt first (money in), allocation second. Methods: oldest-first (default), specific invoice, advance. Limits: Σ allocations ≤ receipt; per invoice ≤ outstanding. Reversal of allocation restores outstanding and unapplied; bounced cheque triggers reversal and optional charge.

## 5. Ledger and statement
Customer ledger = invoices (+), credit notes (−), receipts (−), adjustments (±), interest (+), write-offs (−). Statement per period or on demand, generated from the ledger; every figure traces to a document.

## 6. Ageing and collections
Buckets (0–30, 31–60, 61–90, 90+; configurable). Reminder schedule by bucket and channel (consent and template rules, D3403); follow-up tasks with assignee; promise-to-pay records with date and amount and a broken-promise flag. Credit hold applies automatically after a configured overdue threshold; release needs approval.

## 7. Interest and settlement discount
Optional: simple interest on overdue balance after a grace period, computed by a scheduled job into draft charges that a user approves, then posted. Rates/legal limits are policy and need legal review. Early-payment settlement discount creates a credit note within limits.

## 8. Write-off
Maker-checker; limit by role; requires attempted-collection evidence; posts Dr Bad debt, Cr Receivable; customer stays flagged; recoveries post as receipts.

## 9. Accounting
Per D2708: credit sale Dr Receivable / Cr Sales+Tax; receipt Dr Cash/Bank / Cr Receivable (or Advance); allocation of advance; interest Dr Receivable / Cr Interest income; write-off as above.

## 10. Privacy and ethics
Reminders respect consent and quiet hours; customers can see their own ledger (portal); collection messages are templated and approved; no public shaming content.

## 11. API and events
POST /credit/accounts/{customer}:set-limit; GET /credit/accounts/{customer}/check?amount=; POST /receipts; POST /receipts/{id}:allocate; GET /credit/ledger/{customer}; POST /credit/write-offs. Events: PaymentReceived, PaymentAllocated, CreditHoldApplied, PromiseBroken, DebtWrittenOff.

## 12. Tests
Exposure calculation; hold/approval paths; allocation caps and ordering; reversal; cheque bounce; ageing bucket boundaries; reminder consent; interest job idempotency; write-off maker-checker; ledger equals control account; concurrency of two sales near the limit (second sees updated exposure).

## 13. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2803-OD-01 | Interest in scope; rates; legal limits | Finance + Legal |
| D2803-OD-02 | Group exposure rules | Product |
| D2803-OD-03 | Post-dated cheque treatment in exposure | Finance |
| D2803-OD-04 | Harvest-linked due date model | Product + Domain expert |

## 14. Acceptance criteria
- AC-D2803-01: Exposure and check paths proven by tests including concurrency.
- AC-D2803-02: Ledger reconciles to control account.
- AC-D2803-03: Reviewer records decision.

## 15. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
