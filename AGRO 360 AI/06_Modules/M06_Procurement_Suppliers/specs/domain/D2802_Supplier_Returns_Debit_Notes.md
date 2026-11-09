# D2802 — Supplier Returns & Debit Notes

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for procurement/finance review. Tax treatment of debit notes needs qualified tax review. |
| Owner / reviewers | Procurement lead (owner); Finance owner, Inventory lead, Tax advisor |
| Sources | D2703–D2705, D2708; UC-080, 103, 298, 311; Blueprint V1.0 |
| Depends on | Phase 2.7 accepted; D2703–D2705, D2708 |
| Required before | R5 |

## 1. Scope
Return-to-supplier for defective, expired, wrong, excess or recalled goods; shortage and damage claims; supplier credit/debit note references; stock reversal; payable adjustment; replacement tracking.

## 2. Lifecycle
DRAFT → APPROVED → DISPATCHED (stock leaves) → ACKNOWLEDGED (supplier accepts) → SETTLED (credit note received / replacement received / refund) | DISPUTED → SETTLED / WRITTEN_OFF; DRAFT → CANCELLED.

## 3. Rules
1. Return references the GRN line and batch; quantity ≤ received − already returned − consumed.
2. Reasons: DEFECTIVE, EXPIRED, NEAR_EXPIRY_AGREEMENT, WRONG_ITEM, EXCESS, RECALL, PRICE_DISPUTE. Reason drives which claim documents are needed.
3. Source stock bucket: quarantine/vendor-return bucket preferred; direct from sellable stock allowed by permission.
4. Dispatch posts PURCHASE_RETURN_OUT at the original receipt cost of that batch (D2705). Payable adjustment: Dr Accounts payable, Cr Inventory (and input tax per tax rules) — the credit note from the supplier, when received, confirms or adjusts the amount; differences go to purchase price variance.
5. Debit note: our document to the supplier, numbered in a series, referencing the bill; it does not edit the bill.
6. Replacement flow: a replacement GRN links to the return; no payable effect if value-neutral.
7. Supplier claims (shortage/damage) track amount claimed, accepted, received; unresolved claims age and escalate; write-off needs approval.
8. A recall (D3103) can bulk-create returns for affected batches.

## 4. Actors
PO: purchase.return.create; BM: purchase.return.approve; IK: dispatch; AC: debit-note and settlement. Creator ≠ approver above a limit.

## 5. API and events
POST /procurement/returns; :approve|dispatch|acknowledge|settle|dispute|cancel. Events: PurchaseReturned, DebitNoteIssued, SupplierCreditReceived, ClaimRaised, ClaimSettled.

## 6. Tests
Quantity caps with partial returns; batch/cost used; journals for credit received equal/less/greater than expected; replacement flow; recall bulk creation; duplicate dispatch; permission and tenant isolation.

## 7. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2802-OD-01 | Debit-note numbering and tax treatment | Tax advisor |
| D2802-OD-02 | Claim ageing escalation days | Procurement |
| D2802-OD-03 | Return directly from sellable stock allowed? | Inventory |

## 8. Acceptance criteria
- AC-D2802-01: Each lifecycle path has stock and journal assertions.
- AC-D2802-02: Caps and cost basis proven by tests.
- AC-D2802-03: Reviewer records decision.

## 9. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
