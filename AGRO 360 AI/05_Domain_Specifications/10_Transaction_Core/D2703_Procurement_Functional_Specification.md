# D2703 — Procurement Functional Specification

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for procurement-owner review. Approval thresholds are configuration, not decided here. |
| Owner / reviewers | Procurement lead (owner); Finance owner, Inventory lead, Solution architect, Security owner |
| Sources | D2701, D2702, D2705; UC-091–110, UC-G04/G05; Blueprint V1.0 §9.2 |
| Depends on | D2701, D2702 |
| Required before | R2 |
| Assumptions | Separate transitions for PO approval and goods receipt; PO value thresholds are tenant configuration |

## 1. Scope
In: supplier master, requisition, RFQ and quote award (UC-G04/G05), purchase order lifecycle, approval, revision, cancellation, direct purchase, supplier ledger and payments (view), purchase price history, purchase register.
Out: goods receipt and discrepancies (D2704), bill matching posting (D2708), supplier returns (D2802), planning/reorder (D2903).

## 2. Actors and permissions
| Actor | Permissions |
|---|---|
| Purchase officer (PO) | purchase.supplier.manage, purchase.requisition.create, purchase.rfq, purchase.order.create, purchase.order.send |
| Branch manager (BM) | purchase.requisition.approve, purchase.order.approve (up to limit) |
| Franchise admin (FA) | purchase.order.approve (unlimited), purchase.threshold.manage |
| Inventory keeper (IK) | purchase.order.view (own branch) |
| Accountant (AC) | purchase.order.view, purchase.bill.* (D2704/D2708) |
| Auditor (AU) | read only |
Rule: the creator of a PO or requisition can never approve it.

## 3. Supplier master
Fields: code, name, contacts, GSTIN (optional), bank reference (sensitive), payment terms, default lead time, status ACTIVE/INACTIVE/BLOCKED. Rules: duplicate detection on GSTIN and normalised name; a BLOCKED supplier cannot receive new POs; bank changes need approval and are audited. Inactive suppliers keep history.

## 4. Purchase order lifecycle
| From | To | Trigger | Guard |
|---|---|---|---|
| — | DRAFT | create | at least one line; supplier ACTIVE |
| DRAFT | SUBMITTED | submit | total computed; lines valid |
| SUBMITTED | APPROVED | approve | approver ≠ creator; within approver limit; payload hash matches |
| SUBMITTED | REJECTED | reject | reason required |
| APPROVED | SENT | send to supplier | channel configured; logged |
| APPROVED / SENT | PART_RECEIVED | GRN posted for part of quantity | from D2704 |
| PART_RECEIVED | RECEIVED | all lines fully received | |
| any non-final | CANCELLED | cancel | no posted GRN on open qty; reason; approval above threshold |
| RECEIVED / PART_RECEIVED | CLOSED | close (manual or auto after tolerance) | remaining qty cancelled with reason |
Revision: changing an APPROVED PO creates revision n+1 in DRAFT; it needs re-approval; receipts continue against the last approved revision until the new one is approved.
No other transition is allowed; the API returns 409 for invalid or stale transitions (row_version check).

## 5. Approval
Thresholds are tenant configuration: ranges by PO total (and optionally by product class) mapped to approver roles. No monetary default is hard-coded. Approval binds to the exact PO payload hash, approver, amount and policy version; any later change invalidates it. Delegation allowed with expiry (Doc 27). Escalation on timeout is configurable.

## 6. Quantity and price rules
- Each line stores ordered quantity in transaction UOM and in base UOM (conversion valid at order date).
- Unit price decimal(19,4); tax computed by tax rules effective on order date; discounts per line.
- Price variance against last price or price list beyond a tolerance is flagged, not blocked.
- Lines can be closed individually; closed quantity is excluded from open-PO reports.
- Direct purchase (no PO) is allowed by permission; it creates GRN and bill in one flow with the same controls.

## 7. Requisition and RFQ (summary)
Requisition → approval → convert to PO or RFQ. RFQ lines to chosen suppliers, quotes captured as versions, comparison normalised to base UOM and landed cost, award creates draft POs referencing RFQ and quote (UC-G04/G05).

## 8. API (illustrative, versioned under /api/v1)
| Operation | Method / path | Permission | Idempotent |
|---|---|---|---|
| Create supplier | POST /procurement/suppliers | purchase.supplier.manage | key |
| Create PO | POST /procurement/purchase-orders | purchase.order.create | key |
| Submit / approve / reject / send / cancel / close | POST /procurement/purchase-orders/{id}:{action} | action-specific | key + expected_version |
| Revise | POST /procurement/purchase-orders/{id}:revise | purchase.order.create | key |
| List / get | GET /procurement/purchase-orders | purchase.order.view | — |
Errors: PO_INVALID_TRANSITION, PO_SELF_APPROVAL, PO_APPROVAL_STALE, SUPPLIER_BLOCKED, PERIOD_LOCKED (if applicable), VALIDATION_FAILED.

## 9. Events
PurchaseOrderSubmitted, PurchaseOrderApproved, PurchaseOrderCancelled, PurchaseOrderClosed, SupplierBlocked. Consumers: notifications, reporting, planning.

## 10. Audit, security, privacy
Audit each transition with actor, before/after hash. Supplier bank details visible only with purchase.supplier.bank.view. Tenant and branch scope on every query. Documents (quotes, PDFs) stored as protected files.

## 11. Failure and edge cases
Duplicate submit (idempotency); stale approval; supplier blocked after approval; partial receipt then cancel; price change between order and bill; currency absent; concurrent edit.

## 12. Test strategy
State machine table-driven tests (every allowed and every prohibited transition); self-approval denial; threshold selection; payload-change invalidates approval; revision flow with receipts; idempotent approve; permission and tenant isolation; UOM conversion on lines; RFQ award creates one PO set on replay.

## 13. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2703-OD-01 | Approval thresholds and escalation timing | Procurement + Finance |
| D2703-OD-02 | Whether POs above a value need two approvers | Finance |
| D2703-OD-03 | Currency: single vs multi-currency POs | Finance |
| D2703-OD-04 | Auto-close tolerance for under-delivery | Procurement |

## 14. Acceptance criteria
- AC-D2703-01: Every transition in §4 implemented and tested, including prohibited ones.
- AC-D2703-02: Self-approval and stale approval are rejected.
- AC-D2703-03: Revision rules proven with receipts in flight.
- AC-D2703-04: Idempotent retries produce one effect.
- AC-D2703-05: Reviewer records decision.

## 15. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold template |
| 0.2 | 2026-11-01 | Domain content authored |
