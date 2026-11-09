# S02 — Sales Documents, Delivery & Promotions Specification (Modules M07, M04)

Version 0.1 DRAFT | 1 November 2026 | Releases R3 (core) and R5 | Status: proposed
Covers: UC-115, 122–126, 130, 134–135, 140, 281–284, 288–291, 294–295, UC-G02, G07, G08. Features: coupons/discounts, quotations, orders, delivery challan, loyalty, price tiers.

## 1. Scope
In: quotation, sales order and booking, advance receipt, partial fulfilment, delivery challan, trip planning and delivery tracking, customer-specific and tiered price lists, bundles, promotional schemes, discount approval matrix, loyalty points, rule-based cross-sell at POS.
Out: invoice finalization and POS commit (D2706), returns (D2801), payment lifecycle (D2707).

## 2. Documents and states
| Document | States | Effects |
|---|---|---|
| Quotation | DRAFT, SENT, ACCEPTED, EXPIRED, CONVERTED, CANCELLED | None on stock or ledger |
| SalesOrder | DRAFT, CONFIRMED, PART_FULFILLED, FULFILLED, CLOSED, CANCELLED | Optional reservation; advance posted separately |
| CustomerAdvance | RECEIVED, PART_APPLIED, APPLIED, REFUNDED | Journal: cash/bank Dr, customer advance Cr |
| DeliveryChallan | DRAFT, DISPATCHED, DELIVERED, PART_DELIVERED, CANCELLED | Stock issue per dispatch policy |
| Trip | PLANNED, PUBLISHED, IN_PROGRESS, COMPLETED | Groups challans; no stock effect |
| Invoice | per D2706 | Commits stock, payment allocation, journal |

## 3. Business rules
1. Quotation validity date mandatory; conversion re-checks current price, stock and credit; price differences shown, not silently applied.
2. A confirmed order may reserve stock; reservations expire (policy) and release automatically; reservations never create negative available stock.
3. Partial fulfilment creates one challan per dispatch; remaining quantity stays open; backorder rules per product.
4. Delivery and invoice are separable: either invoice at dispatch (stock issue at invoice) or issue at challan and invoice later — one policy per tenant (decision S02-OD-01). Stock must never be issued twice.
5. Advance applies to later invoices through allocation (UC-165 pattern); unapplied balance is refundable only with approval.
6. Price resolution order (highest wins): customer-specific price list → branch price list → tier price list → base price; all effective-dated; result and source are stored on the invoice line.
7. Bundles/kits expand to component lines at invoice time; stock moves per component; price is allocated across components proportionally.
8. Promotions: rule = scope (SKU/category/brand/segment), condition (quantity, value, period), benefit (percent, amount, free item, points). Stacking rules explicit: default is best-single-benefit unless the rule allows stacking.
9. Discount approval matrix: thresholds by role, product class and margin floor; approval bound to the exact line payload; changed payload voids approval.
10. Loyalty: append-only points ledger (earn, redeem, expire, adjust); redemption cannot exceed balance; points have a monetary liability policy decided by Finance.
11. Cross-sell suggestions are rule-based and advisory; they never change the bill.
12. Delivery confirmation (OTP/signature) updates challan status only; it never alters stock or ledger.

## 4. Flows
Quotation → (accepted) → Order (+advance) → Reserve → Challan(s) → Trip → Delivered → Invoice → Payment/allocation.
Direct sale: POS invoice (no quotation). Wholesale/B2B: order or invoice with tiered pricing and credit check.

## 5. API and events (illustrative)
POST /api/sales/quotations|orders; POST /api/sales/quotations/{id}/convert; POST /api/sales/orders/{id}/reserve|fulfil; POST /api/delivery/challans; POST /api/delivery/trips; POST /api/pricing/price-lists; POST /api/pricing/promotions; GET /api/loyalty/accounts/{customer}.
Events: QuotationConverted, OrderConfirmed, StockReserved/Released, ChallanDispatched, DeliveryCompleted, AdvanceReceived, PromotionApplied, LoyaltyPointsEarned/Redeemed.

## 6. Security and audit
Permissions: sales.quotation, sales.order, delivery.plan, pricing.manage, pricing.simulate, loyalty.adjust. Cost and margin hidden without reports.margin. Overrides and cancellations audited with reason.

## 7. Tests
Conversion price-change visibility; no double stock issue across challan+invoice; reservation expiry; partial fulfilment totals; price source precedence; bundle allocation sums to bundle price; stacking rules; replayed convert call creates one invoice; loyalty cannot go negative; cross-tenant isolation.

## 8. Open decisions
| ID | Question | Owner |
|---|---|---|
| S02-OD-01 | Stock issue at challan or at invoice (tenant policy options) | Product + Inventory |
| S02-OD-02 | Loyalty liability accounting and expiry | Finance |
| S02-OD-03 | Promotion stacking defaults | Product |
| S02-OD-04 | Coupon issuance model (codes, single-use) in scope? | Product |
