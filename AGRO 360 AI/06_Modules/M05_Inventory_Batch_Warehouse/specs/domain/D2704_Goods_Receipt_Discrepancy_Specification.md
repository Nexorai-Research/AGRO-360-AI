# D2704 — Goods Receipt & Discrepancy Specification

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for inventory/procurement review. Over-receipt tolerance and expiry policy are configuration decisions. |
| Owner / reviewers | Inventory lead (owner); Procurement lead, Finance owner, Solution architect |
| Sources | D2701, D2702, D2703, D2705, D2708; UC-098–103, 296–298, 311 |
| Depends on | D2703, D2705 |
| Required before | R2 |
| Assumptions | Accepted quantity posts to sellable stock; rejected/damaged go to quarantine or vendor-return bucket |

## 1. Scope
GRN against a PO or direct, partial receipt, rejected/damaged quantities, over-receipt, UOM conversion, batch/lot/expiry capture, discrepancy handling, bill matching entry point, GRN cancellation/reversal.
Out: supplier return documents (D2802), bill posting accounts (D2708).

## 2. Actors and permissions
IK: grn.create, grn.receive; BM: grn.approve-exception; PO: grn.view; AC: bill.match. The receiver cannot approve their own over-receipt exception.

## 3. GRN lifecycle
| State | Meaning | Allowed next |
|---|---|---|
| DRAFT | Lines being entered; no stock effect | RECEIVED, CANCELLED |
| RECEIVED | Posted: stock movement and GRNI accrual created | PARTIALLY_BILLED, BILLED, REVERSED |
| PARTIALLY_BILLED / BILLED | Linked to purchase bill(s) | REVERSED only via bill reversal |
| REVERSED | Compensating movements and journal posted | final |
| CANCELLED | Draft discarded | final |

## 4. Line quantities
`received = accepted + rejected + damaged` (database check). Each quantity is entered in transaction UOM and stored in base UOM using the conversion valid on the receipt date. Ordered, received, accepted, rejected and damaged quantities are kept separately; open PO quantity reduces only by **accepted** quantity unless policy says received.
- Accepted → inventory movement GRN_RECEIPT into the sellable bucket.
- Rejected → movement into the quarantine/vendor-return bucket and a discrepancy item of type REJECTED.
- Damaged → quarantine bucket and discrepancy type DAMAGED, optional photo evidence.

## 5. Batch, lot and expiry
- Batch-tracked SKUs require batch number; expiry-tracked SKUs require expiry date; manufacturing date optional/required by SKU setting.
- Expiry earlier than the receipt date is refused; expiry within the minimum shelf-life setting needs exception approval.
- An existing batch for the same SKU and supplier is reused; a conflicting expiry for the same batch number raises a discrepancy.
- Label scan may pre-fill fields (UC-G09) but a person confirms.

## 6. Over- and under-receipt
Tolerance percent per SKU class (configuration). Within tolerance: allowed. Above: blocked unless exception approved by a different user; approval recorded on the GRN line. Under-receipt: PO remains open for the balance or is closed with reason. Substitution (different SKU) is not a receipt variation — it requires PO revision.

## 7. Posting
In one transaction: stock movements (D2705), GRNI journal (Dr Inventory, Cr GRNI at accepted qty × cost, D2708), PO line received quantities, outbox GoodsReceived. Unit cost = PO price net of discount (before bill); the bill match later posts variance to purchase price variance.

## 8. Discrepancy workflow
| Type | Cause | Next steps |
|---|---|---|
| SHORT | Received < invoiced/ordered | Claim to supplier, keep PO open or close |
| EXCESS | Received > allowed | Reject excess or approve exception |
| REJECTED / DAMAGED | Quality | Vendor return (D2802), scrap, or accept with discount |
| WRONG_ITEM | Different SKU | Reject; supplier replacement |
| BATCH_MISMATCH | Label vs paperwork | Verify; correct before bill match |
States: OPEN → CLAIMED → RESOLVED / WRITTEN_OFF. Each has owner, due date, evidence and audit.

## 9. Bill matching entry point
Three-way match compares PO, GRN accepted quantity and bill quantity/price within tolerance; outcomes MATCHED, VARIANCE (needs approval), BLOCKED. A bill cannot be posted payable before it is matched or overridden with approval.

## 10. Reversal
A posted GRN is reversed (not deleted) if no stock has been consumed beyond remaining quantity; otherwise correction is a purchase return. Reversal creates compensating movements and a reversing journal, linked to the original.

## 11. API (illustrative, under /api/v1)
POST /inventory/goods-receipts (draft); POST /inventory/goods-receipts/{id}:receive; POST /inventory/goods-receipts/{id}:reverse; POST /inventory/discrepancies/{id}:resolve; GET /inventory/goods-receipts. Errors: GRN_OVER_RECEIPT, GRN_BATCH_REQUIRED, GRN_EXPIRY_INVALID, GRN_PO_CLOSED, PERIOD_LOCKED.

## 12. Events
GoodsReceived, GoodsReceiptReversed, DiscrepancyRaised, DiscrepancyResolved.

## 13. Test strategy
Quantity identity; UOM conversion cases; tolerance edges; batch reuse and conflict; expiry rules; partial receipt then second receipt; reversal after partial consumption; idempotent receive (one movement set, one journal); tenant isolation; permissions and self-approval.

## 14. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2704-OD-01 | Over-receipt tolerance per class | Procurement |
| D2704-OD-02 | Minimum shelf-life at receipt per product class | Compliance + Inventory |
| D2704-OD-03 | Does open PO quantity reduce by received or accepted | Procurement + Finance |
| D2704-OD-04 | Photo evidence mandatory for damage? | Product |

## 15. Acceptance criteria
- AC-D2704-01: Every quantity case in §4–§6 has an automated test.
- AC-D2704-02: Receive is atomic and idempotent.
- AC-D2704-03: Discrepancy lifecycle traceable end to end.
- AC-D2704-04: Reviewer records decision.

## 16. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold template |
| 0.2 | 2026-11-01 | Domain content authored |
