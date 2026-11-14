# Release note - Prompt 09 inventory, procurement and sales integration

Applies to migrations 0073 and 0074 (after 0071 and 0072 from Prompt 08, see `RELEASE_NOTE_P08.md`). Additive; no breaking API or event change.

## What changes for franchises

- **Old invoices keep the product name.** An invoice line now stores the product code and name it was sold under. Renaming a product no longer changes how an old invoice, or its credit notes, read. Existing lines were filled once with the names they showed at upgrade time.
- **Back-dated payables reports are now right.** Supplier ageing and the payables reconciliation as on an earlier date count only the payments, returns and credit notes up to that date. If someone saved a back-dated payables figure before this release, it can differ from the new figure: the new one agrees with the ledger of that date. Today's balances are unchanged.
- **Stock movement inquiry is much faster** on busy products (about 14 times at 200,000 movements of one product). Same results.
- **Sell from reserved stock.** The counter has a "Reserved stock" button (for users who may view inventory). The bill that names a reservation uses it up; a failed bill leaves it active. API: optional `reservationId` on the sale command.
- **Overdue-credit refusal reads in plain words.** The text of the `CREDIT_OVERDUE` and `CREDIT_OVERDUE_CONFIRM_REQUIRED` messages changed (rounded amount, no internal permission name); the error codes are the same and the response now also carries `amount` and `days`. Anything that matched the old message text needs to use the code instead.
- **Phones.** The counter tabs and the list search boxes no longer slide off the left edge of a small screen.
- **Server resilience.** A database connection that is ended while the server is using it (restart, failover, an administrator, the network) no longer stops the API or the worker, and a dead connection is no longer handed to the next request.

## Before and while upgrading

- Migration 0074 builds one index on the stock ledger (`stock_movement_sku_time`). On a very large ledger, build it first with `CREATE INDEX CONCURRENTLY` under the same name so the upgrade does not hold a write lock while it builds.
- Migration 0073 switches the append-only trigger of `sales.invoice_line` off for one statement inside its own transaction, to fill the two new columns, and switches it on again. It changes no existing value.

## Rollback

0074: `DROP INDEX inventory.stock_movement_sku_time`. 0073: drop the two columns and the check `invoice_line_sku_snapshot_pair` (the invoice view then reads the catalogue again, as before). No data is lost by either.
