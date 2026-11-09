# D2710 — Transaction State Machines & Sequence Diagrams

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for architect/domain review. Not approved. |
| Owner / reviewers | Solution architect (owner); Procurement, Inventory, Finance leads, QA lead |
| Sources | D2701–D2709; Blueprint V1.0 §9 |
| Depends on | D2703–D2708 |
| Required before | R1/R2 implementation (state tests derive from this) |

## 1. Conventions
Every transition is a command that: checks permission, checks the current state and `row_version`, runs in one transaction, writes an audit event and an outbox event, and is idempotent by key. A transition not listed is prohibited and returns 409 `INVALID_TRANSITION`. Terminal states are never left.

## 2. State machines
### 2.1 Purchase order
DRAFT → SUBMITTED → APPROVED → SENT → PART_RECEIVED → RECEIVED → CLOSED; SUBMITTED → REJECTED; any non-final → CANCELLED (guard: no posted GRN on open qty). APPROVED → (revise) → DRAFT revision n+1.
### 2.2 Goods receipt
DRAFT → RECEIVED → PARTIALLY_BILLED → BILLED; RECEIVED/…→ REVERSED; DRAFT → CANCELLED.
### 2.3 Purchase bill
DRAFT → SUBMITTED → MATCHED | VARIANCE → (approved) MATCHED_OVERRIDE → POSTED → PART_PAID → PAID; POSTED → REVERSED (before any payment).
### 2.4 Stock reservation
ACTIVE → CONSUMED | RELEASED | EXPIRED.
### 2.5 Transfer
DRAFT → DISPATCHED (OUT posted) → RECEIVED (IN posted) | RECEIVED_WITH_DIFFERENCE → CLOSED; DRAFT → CANCELLED.
### 2.6 Stock adjustment / count
Adjustment: DRAFT → PENDING_APPROVAL → APPROVED (posted) | REJECTED. Count: OPEN → COUNTING → SUBMITTED → APPROVED (posted) | RECOUNT.
### 2.7 Sales invoice
DRAFT (held or active) → FINALIZED → CANCELLED (controlled) ; DRAFT → CANCELLED (discard). FINALIZED has no edit transition.
### 2.8 Payment (gateway)
INITIATED → PENDING → CAPTURED → SETTLED; PENDING → FAILED; PENDING/INITIATED → UNKNOWN → CAPTURED | FAILED; CAPTURED → REFUND_PENDING → REFUNDED | REFUND_FAILED.
### 2.9 Receipt and allocation
Receipt: RECEIVED (unapplied) → PART_ALLOCATED → ALLOCATED; allocation reversal returns amount to unapplied. Cheque: RECEIVED → DEPOSITED → CLEARED | BOUNCED.
### 2.10 Journal and period
Journal: POSTED → REVERSED (by a new linked journal; original row unchanged). Period: OPEN → LOCKED → (REOPENED → LOCKED).
### 2.11 Outbox message
PENDING → PUBLISHED | FAILED (retry n times with backoff) → DEAD (DLQ) → REPLAYED (audited).

## 3. Guard matrix (who may do what)
| Transition | Role | Extra guard |
|---|---|---|
| PO approve | BM/FA | approver ≠ creator; within limit; payload hash |
| GRN over-tolerance accept | BM | ≠ receiver |
| Adjustment approve | BM/FA | ≠ requester |
| Invoice cancel | BM/AC/FA | reason; time limit; open period |
| Journal reverse | AC/FA | reason; open period for reversal date |
| Period lock/reopen | AC/FA | checklist; reopen needs reason |
| Write-off | AC/FA | ≠ requester; limit |

## 4. Sequence diagrams
### 4.1 Procure to pay
```
Buyer      Procurement     Inventory     Finance      Outbox/Workers
 | create PO ->|              |             |               |
 | submit ---->| approve(BM)  |             |               |
 |             |--PO approved event ------------------------>| notify supplier
 | receive --->| GRN receive  |             |               |
 |             |--postMovements---->|       |               |
 |             |--------------PostingPort (Dr Inv, Cr GRNI)->|  (same tx)
 |             |-- GoodsReceived event ---------------------->|
 | enter bill->| match (PO,GRN,bill)         |               |
 |             |--------------PostingPort (Dr GRNI, Dr Tax, Cr AP) (same tx)
 | pay ------->|--------------PostingPort (Dr AP, Cr Bank)
```
### 4.2 POS sale
```
POS -> Sales.finalize(key) -> [tx begin]
   validate -> price/tax snapshot -> compliance gate -> credit check -> allocate number
   -> Inventory.issue(FEFO) -> persist invoice -> Finance.post(sale, COGS) -> credit receivable
   -> audit + outbox -> [tx commit] -> response
async: PDF/print, message, loyalty, projections
```
### 4.3 Gateway payment with unknown outcome
```
Sales -> Payments.createIntent -> Provider (timeout)
Payments marks UNKNOWN -> invoice stays DRAFT
Provider webhook (CAPTURED) -> verify signature -> dedupe -> state CAPTURED -> Sales.finalize
or reconciliation job finds status -> resolves -> alert if still unknown after threshold
```
### 4.4 Invoice cancellation
```
BM requests cancel(reason) -> Sales: check state/time/period -> reverse stock (compensating movements)
-> Finance.reverse(journal) -> credit/receipt adjustment -> mark CANCELLED (number retained) -> audit + outbox
```
### 4.5 Period close
```
AC runs checklist -> blocking items resolved or waived(approval) -> Finance.lock(period)
-> posting attempts into period now rejected (service + DB) -> PeriodClosed event
```

## 5. Failure paths to test per flow
Crash after each step inside the transaction (nothing persisted); duplicate command; concurrent same-resource command (one wins, other gets 409/STALE_VERSION); downstream failure after commit (outbox retries, DLQ); stale approval; closed period; permission change mid-flow.

## 6. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2710-OD-01 | Is PO SENT a separate state or an event flag? | Procurement |
| D2710-OD-02 | Bill REVERSED allowed after partial payment? | Finance |
| D2710-OD-03 | Invoice cancel time limit | Finance + Tax advisor |

## 7. Acceptance criteria
- AC-D2710-01: A table-driven test enumerates every allowed and every prohibited transition above.
- AC-D2710-02: Each sequence in §4 has an end-to-end test including the failure paths in §5.
- AC-D2710-03: Reviewer records decision.

## 8. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
