# Release note - Prompt 08 core business workflows

Applies to migrations 0071 and 0072. Additive only; no breaking API or event change.

## What changes for franchises

- **Overdue customers (UC-117).** A customer with any past-due item can get new credit only through an override: the user needs the override right, must give a reason, and must confirm once (`confirmOverdue: true`). The override is audited as `credit.overdue.override`. Franchises that sold on credit to overdue customers will now see `CREDIT_OVERDUE` / `CREDIT_OVERDUE_CONFIRM_REQUIRED`.
- **Loyalty redemption (UC-135).** Off by default. Enable with `sales.loyalty_redeem_enabled`. Defaults: 1 point = Re 1 (`sales.loyalty_point_value_paise` = 100), at most 50 % of an invoice (`sales.loyalty_max_redeem_pct`). Values are proposals; the franchise sets its own.
- **Customer adjustments (UC-356).** `POST/GET /credit/adjustments`, permission `credit.adjustment`.
- **Supplier adjustments (UC-356).** `POST/GET /supplier-adjustments`, permission `purchase.supplier.adjustment` (Franchise Admin by default). Supplier outstanding is now one formula (`payables-sql.ts`): total - paid - returned - reduced.

## Before go-live (not code)

- Tax advisor to confirm: Section 34(2) credit-note time limit, status of Circular 212/6/2024, whether a price-reduction note should revalue inventory cost.
- Chartered accountant to confirm the loyalty accounting (contra revenue at redemption, no liability at earn).

## Rollback

Drop `procurement.supplier_adjustment`, `procurement.adjustment_counter`, the credit adjustment tables and the new loyalty columns; restore the previous bill-kind and entry-kind check constraints. No data exists before first use.
