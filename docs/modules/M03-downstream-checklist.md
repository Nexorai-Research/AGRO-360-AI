# M03 downstream checklist - what depends on Organisation & Configuration

Checked 2026-11-03. Evidence = `tests/integration/m03-adoption.test.ts` (5 tests), the existing golden-path / ledger suites (re-run against the new rules), and a live sale on the dev database. "Blocked" means the dependent module or a decision does not exist yet - nothing was faked.

Legend: DONE (implemented + tested) | PARTIAL | BLOCKED.

## Sales (M07)

| #   | Dependency                                                                              | Status  | Evidence                                                                                                                                                                                                                                                                      |
| --- | --------------------------------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Deactivated branch cannot sell (UC-038 "hidden from POS")                               | DONE    | `BRANCH_INACTIVE`, nothing consumed                                                                                                                                                                                                                                           |
| 2   | Sale only from an ACTIVE, **sellable** warehouse of the invoice's branch (UC-039)       | DONE    | `WAREHOUSE_NOT_SELLABLE` / `_INACTIVE` / `_BRANCH_MISMATCH`                                                                                                                                                                                                                   |
| 3   | Invoice date must fall in an OPEN period of a configured financial year (UC-040)        | DONE    | `NO_FINANCIAL_YEAR`, `PERIOD_LOCKED` raised before numbering and stock                                                                                                                                                                                                        |
| 4   | Numbering year comes from the M03 financial year, not a hard-coded April-March function | DONE    | allocator called with the M03 year label                                                                                                                                                                                                                                      |
| 5   | Composition dealer issues a bill of supply from its own series (UC-041)                 | DONE    | `BILL_OF_SUPPLY` number + `sales.invoice.doc_type`                                                                                                                                                                                                                            |
| 6   | Missing series refuses the whole sale and consumes nothing (UC-042)                     | DONE    | `SERIES_NOT_CONFIGURED`, stock unchanged                                                                                                                                                                                                                                      |
| 7   | Tender must be an enabled payment mode and **posts to its mapped ledger** (UC-044)      | DONE    | `PAYMENT_MODE_DISABLED`; debit lands on the configured account                                                                                                                                                                                                                |
| 8   | Tax computed from `org.tax_rate` by HSN and document date (UC-041)                      | DONE    | M07 calls `taxFor` for every line on the invoice date and the M11 engine splits CGST / SGST / IGST; a product without HSN is refused (`HSN_MISSING`); `tests/integration/m07-sales.test.ts`, `tests/unit/gst-engine.test.ts`. The engine awaits a tax-advisor review (CR-051) |
| 9   | Expired licence blocks a regulated category (UC-037/207)                                | DONE    | `finalizeInvoice` checks the licence for the product regulated type (m04-adoption test)                                                                                                                                                                                       |
| 10  | Licence numbers print on the invoice (UC-037/043)                                       | BLOCKED | M07 prints an HTML invoice now, but the licence numbers and the M03 print-template settings are not applied to it (CR-49)                                                                                                                                                     |
| 11  | Invoice edit window / round-to-rupee / price-includes-tax policies                      | PARTIAL | `sales.round_to_rupee` and `sales.price_includes_tax` are read by every invoice; the edit window is moot (invoices are never edited, only returned or cancelled)                                                                                                              |

## Stock (M05)

| #   | Dependency                                                                            | Status  | Evidence                                                                                                                   |
| --- | ------------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------- |
| 12  | Issue for sale refuses non-sellable / inactive warehouses (quarantine never sellable) | DONE    | enforced inside `issueForSale`, not only in sales                                                                          |
| 13  | Receipt refused into an inactive warehouse; allowed into quarantine                   | DONE    | test                                                                                                                       |
| 14  | A warehouse holding stock cannot be deactivated (UC-039)                              | DONE    | live `StockProbe` (M05 `warehouseHasStock`) wired in the API                                                               |
| 15  | Negative-stock policy (`inventory.allow_negative_stock`)                              | PARTIAL | default "No" is enforced by the database; turning it ON is not supported yet (needs an ADR-A7 decision: M05-OD-06 / CR-36) |
| 16  | Costing method from policy / FY start                                                 | BLOCKED | CR-020 (method not confirmed); `getCostingMethod` ready                                                                    |
| 17  | FEFO enforcement flag, near-expiry days                                               | DONE    | M05 reads both: FEFO override needs reason + permission, near-expiry alerts use the window (tested)                        |

## Finance (M10)

| #   | Dependency                                              | Status  | Evidence                                                                                                             |
| --- | ------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------- |
| 18  | One authority for periods and locks (CR-027)            | DONE    | `postJournal` -> `assertPostingDateOpen`; journals reference the M03 period; `finance.fiscal_period` only mirrors it |
| 19  | Journal can post to a payment-mode ledger by account id | DONE    | `PostingLine.accountId`                                                                                              |
| 20  | Payment-mode ledger must be an active account           | DONE    | `allActiveAccounts` port (live)                                                                                      |
| 21  | Chart-of-accounts + fiscal defaults provisioner         | BLOCKED | D2708 CoA template decision                                                                                          |

## Platform / identity (M01, M02)

| #   | Dependency                                                              | Status  | Evidence                               |
| --- | ----------------------------------------------------------------------- | ------- | -------------------------------------- |
| 22  | New franchises get M03 defaults (UC-003)                                | DONE    | `org.defaults` provisioner, idempotent |
| 23  | Plan limit `limit.branches` enforced                                    | DONE    | race-tested                            |
| 24  | Branch scope on every M03 endpoint (UC-030)                             | DONE    | HTTP tests (404/403)                   |
| 25  | Branch manager must be an active user                                   | DONE    | `isActiveUser` port                    |
| 26  | System roles carry the org permissions; existing franchises back-filled | DONE    | migration 0012 + dev DB                |
| 27  | Branch/user counts on the platform console                              | BLOCKED | needs metering feed (M01 UC-005/423)   |

## Not yet existing (cannot depend on M03 yet)

M04 catalogue (regulated flags, HSN), M06 procurement (PO/GRN numbering, warehouses), M08/M09 (credit tender), M11 (tax engine), M14 (licence renewal reminders), M15 (warehouse location assistant), storage for logo/scans.

## Verification record

- `npm run verify`: typecheck, lint, format clean; all tests pass (see status report).
- Dev database: migration 0012 applied; demo tenants provisioned; payment modes seeded; a live sale (`INV/2627/000001`, UPI) posted through the new rules and replayed idempotently.
- Existing tests changed because the contract changed on purpose: ledger "no period" now reports `NO_FINANCIAL_YEAR`; the shared test world seeds an M03 financial year and payment modes.

## Purchasing (M06)

Checked 2026-11-03. Evidence = `tests/integration/procurement.test.ts` and `apps/api/test/procurement-api.test.ts`.

| #   | Dependency                                                                                            | Status | Evidence                                                                                                  |
| --- | ----------------------------------------------------------------------------------------------------- | ------ | --------------------------------------------------------------------------------------------------------- |
| 21  | Order, receipt, bill, debit note and payment are numbered from the M03 series of the document type    | DONE   | PURCHASE_ORDER / GRN / PURCHASE_BILL / DEBIT_NOTE / PAYMENT numbers in the tests; `SERIES_NOT_CONFIGURED` |
| 22  | A bill, receipt, return or payment dated in a locked period or outside a financial year is refused    | DONE   | `assertPostingDateOpen` before anything is posted                                                         |
| 23  | Duplicate supplier invoice is checked per financial year of the M03 year table                        | DONE   | `financialYearLabelFor` + unique index                                                                    |
| 24  | Supplier payment posts to the ledger of the enabled payment mode; a disabled mode is refused          | DONE   | `requireEnabledPaymentMode`; cash ledger credited in the test                                             |
| 25  | Intra / inter-state GST split uses the branch state, then the company profile state                   | DONE   | CGST+SGST vs IGST tests; `BRANCH_STATE_MISSING` when neither is set                                       |
| 26  | Inactive branch / warehouse cannot order or receive; receipts into quarantine only for rejected goods | DONE   | `assertBranchActive`, `assertWarehousesUsable`, `WAREHOUSE_SELLABLE`                                      |
| 27  | Tax rate and HSN come from M03 through M04 `taxFor` on the document date                              | DONE   | `HSN_MISSING` refuses an unmapped product; rate effective on the order / bill date                        |
