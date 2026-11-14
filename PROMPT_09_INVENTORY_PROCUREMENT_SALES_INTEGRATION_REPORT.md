# PROMPT 09 - Inventory, Procurement & Sales Integration: Report

## 1. Executive summary

M04 to M08 were already integrated and heavily tested. This pass did not rebuild anything. It re-ran the existing evidence, then wrote tests for every area of the prompt that had no direct proof, on a real PostgreSQL 16. The tests found **five real defects and two limits**; every one is now fixed or addressed. Two owner-approved migrations (0073, 0074), one additive API field, and three small code fixes were needed.

| Finding                                                                                                                                                                                                                                                                     | Status                                                                                                                     |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `redeemPoints` was missing from the invoice API field list, so loyalty redemption always returned 400                                                                                                                                                                       | **Fixed**, API test added (fails without the fix)                                                                          |
| Back-dated payables ageing and reconciliation counted payments, returns and credit notes of any date, so they disagreed with the ledger of that date                                                                                                                        | **Fixed** in `payables-sql.ts` and `reports.ts`; proven by `p09-procurement-returns`                                       |
| A posted invoice shows the product name and code live from the catalogue, so renaming a product changes an old invoice                                                                                                                                                      | **Fixed** with migration 0073 (owner-approved): the line stores code and name; existing lines were filled once; test added |
| The product movement inquiry computed a running balance over the whole product history on every call: 2.0 s median at 200,000 rows for one product                                                                                                                          | **Fixed**: 139 ms median at the same size (about 14 times faster), same results; migration 0074 adds one index             |
| The sale command could not name a reservation, so a hold protected stock from others but the holder's own invoice could not use it                                                                                                                                          | **Fixed**: optional `reservationId` on the sale command, tested                                                            |
| A database connection ended while a request or the outbox relay was using it (restart, failover, an administrator, the network) raised an error nobody was listening for, which in Node ends the whole server; the dead connection could also be handed to the next request | **Fixed** in the shared database pool, the unit of work and the relay; proven by killing real sessions (`p09-crash`)       |
| On a phone the left-hand tabs of the counter and the search box of every list were pushed off the screen, out of reach                                                                                                                                                      | **Fixed** in the stylesheet (two rules); checked at 360, 390 and 820 px in Chrome and Edge                                 |
| The overdue-credit dialog showed an amount like 1050.0000 and an internal permission name                                                                                                                                                                                   | **Fixed**: plain words, rupees with two decimals, tested                                                                   |

**Final status: CONDITIONALLY ACCEPTED.** All eight work packages now have direct tests; section 20 lists what was still not exercised. The conditions are the items not tested in section 20.

## 2. Repository baseline

Branch `82-inventory-procurement-sales-integration-engineering`, HEAD `5d69fdc` (after PR #81). Working tree clean at start. Nothing is committed by this work.

## 3. Existing implementation assessment

The M04 to M08 integration was already in place: ledger-based stock, FEFO batches, reservations, transfers, receipts with over-receipt approval, bills with three-way match, sales and purchase returns, outbox. Baseline run before any change: 178 of 178 pass (M04 to M07, ledgers, isolation, outbox relay, Prompt 08 files). Module dependency DAG is pinned by `tests/architecture` (502 unit tests pass).

Design facts established by reading the code: modules call each other in process inside one tenant transaction; stock is deducted by one conditional `UPDATE`; the ledger has a unique key on `(source_type, source_line_id, movement_type, batch)` and an immutability trigger; the sale command does not take a reservation id. Details are in `docs/engineering/inventory-procurement-sales-transaction-boundaries.md`.

## 4. Change budget (as executed)

| Work package                                                                      | Class                                           | Files                                                                                                                                                                            |
| --------------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tests: mixed-operation concurrency (WP-09-03/04)                                  | C1                                              | `tests/integration/p09-stock-concurrency.test.ts`                                                                                                                                |
| Tests: purchase returns (WP-09-06)                                                | C1                                              | `tests/integration/p09-procurement-returns.test.ts`                                                                                                                              |
| Tests: receipts (WP-09-02)                                                        | C1                                              | `tests/integration/p09-receipts.test.ts`                                                                                                                                         |
| Tests: sales returns (WP-09-05)                                                   | C1                                              | `tests/integration/p09-sales-returns.test.ts`                                                                                                                                    |
| Tests: failed checkout (WP-09-04)                                                 | C1                                              | `tests/integration/p09-pos-failures.test.ts`                                                                                                                                     |
| Tests: ledger, snapshots, isolation (WP-09-01/03, 14)                             | C1                                              | `tests/integration/p09-integrity.test.ts`                                                                                                                                        |
| Tests: outbox and consumers (WP-09-07)                                            | C1                                              | `tests/integration/p09-events.test.ts`                                                                                                                                           |
| Measurements (section 16)                                                         | C1                                              | `tests/perf/p09-measure.ts` (run by hand, not part of `npm test`)                                                                                                                |
| Fix: invoice field whitelist                                                      | C2                                              | `apps/api/src/sales.controller.ts`; tests in `apps/api/test/sales-api.test.ts`                                                                                                   |
| Fix: as-of date for payables                                                      | C2                                              | `modules/procurement/src/application/payables-sql.ts`, `reports.ts`                                                                                                              |
| UI for the Prompt 08 features (requested separately)                              | C1 (web only)                                   | `apps/web/src/pages/collections.js`, `purchase.js`, `sales.js` (including the reserved-stock button), `customers.js`                                                             |
| Fix: product code and name kept on the invoice line                               | **C3, owner-approved**                          | `database/migrations/0073_p09_invoice_line_product_snapshot.sql`, `finalize-invoice.ts`, `documents.ts`, `credit-note-pdf.ts`                                                    |
| Faster stock ledger inquiry                                                       | **C3 (migration), owner-approved**              | `database/migrations/0074_p09_stock_movement_sku_time_index.sql`, `modules/inventory/src/application/ledger.ts`; test `tests/integration/p09-ledger-inquiry.test.ts`             |
| Reservation id on the sale command                                                | **C3 (API contract, additive), owner-approved** | `modules/sales/src/application/finalize-invoice.ts`, `apps/api/src/sales.controller.ts`; tests in `p09-pos-failures` and `sales-api.test.ts`                                     |
| Fix: a lost database connection must not stop the server or poison the pool       | C2                                              | `packages/db/src/index.ts`, `packages/kernel/src/tenant.ts`, `packages/outbox/src/index.ts`; test `tests/integration/p09-crash.test.ts`                                          |
| Fix: action rows and table toolbars wrap on a phone                               | C1                                              | `apps/web/src/styles.css` (two rules)                                                                                                                                            |
| Fix: plain wording for the overdue-credit refusal, figures exposed to the counter | C2                                              | `modules/credit/src/application/credit.ts` (message), `apps/api/src/http.ts` (amount and days in the error body), `apps/web/src/pages/sales.js`; test in `p08-workflows.test.ts` |
| Tests: price change in a cart, product lifecycle, receivables as-on               | C1                                              | `tests/integration/p09-cart-price.test.ts`, `p09-product-lifecycle.test.ts`, `p09-receivables-asof.test.ts`                                                                      |
| Documentation                                                                     | C1                                              | `docs/engineering/inventory-procurement-sales-transaction-boundaries.md`, this report                                                                                            |

Two migrations (0073 and 0074, both additive, both approved by the owner). 0074 is one index. 0073: two nullable columns on `sales.invoice_line` and a one-time fill of existing lines with the catalogue's current code and name (the append-only trigger is off for that single statement inside the migration and on again after it; no existing value is changed). No event or API contract change, no dependency change, nothing deleted. The budget was not exceeded.

## 5. Files

Created: the eight test and measurement files above, the boundaries document and this report. Modified: the four web pages, `sales.controller.ts`, `sales-api.test.ts`, `payables-sql.ts`, `reports.ts`, `finalize-invoice.ts`, `documents.ts`, `credit-note-pdf.ts`. Also created: migration 0073. Deleted: none.

## 6. Procurement to inventory (WP-09-02) - tested, `p09-receipts` 8 of 8

Partial receipts leave the order open and the second one completes it; links to the order are kept. Rejected goods: only the accepted quantity is sellable, the rejected unit is held in the quarantine warehouse. Over-receipt is refused until a different person approves, and the approver cannot post. Duplicate submission, and five parallel submissions, add stock once. A posted receipt line cannot be updated or deleted. Reversal writes a compensating movement and keeps the original; a second reversal is refused; sold stock blocks the reversal. A batch-tracked line without a batch and an expiry before manufacture are refused. Another franchise cannot see, receive, reverse or order against this franchise's order or receipt.

## 7. Inventory ledger (WP-09-03) - tested, `p09-integrity`

After sale, return, transfer and a second sale, every balance equals the ledger at batch, product plus warehouse, and organisation level; the total is 40 - 3 + 1 - 2. Every non-opening movement has a source; a transfer is a pair that nets to zero. The application role and a trigger block updating or deleting a ledger row. A repeated posting of one source line is refused by the database.

## 8. POS and stock (WP-09-04) - tested, `p09-pos-failures` 4 of 4, `p09-stock-concurrency`

A walk-in bill not paid in full, a bill whose second line has no stock, and a product switched off at the counter are each refused and change nothing (stock, reservations, invoices, journals, movements, balance integrity). Stock held for someone else is not available to the counter; the hold stays and the free part can be sold. Not tested: price change during an active cart (no price list was set up in these worlds).

## 9. Sales return (WP-09-05) - tested, `p09-sales-returns` 6 of 6

A sellable return goes back to the original batch at the original cost. Damaged goods go to the damaged warehouse; goods from an expired batch go there even if marked sellable. The returnable quantity is sold less returned across returns. The return window needs the unlimited-refund right when exceeded. A return before the invoice date is refused; another franchise gets NOT FOUND. A posted return, its lines and its ledger rows cannot be edited or deleted. The model has two outcomes (shelf or damaged); the prompt's QUARANTINED and SUPPLIER_RETURN outcomes do not exist as return dispositions and were not invented.

## 10. Procurement return (WP-09-06) - tested, `p09-procurement-returns` 2 of 2

Five parallel returns of 4 from a bill of 10: exactly two are accepted. Stock, supplier balance, control account and payables reconciliation agree, as of the bill date and as of a later date. A purchase return and a sale racing for the same stock never take more than exists.

## 11. API and event contract changes

One additive API field: `reservationId` (optional, uuid) on the sale command, validated and passed to the existing stock reservation logic; clients that do not send it see no change. The invoice command already documented `redeemPoints`; the field list now accepts it. Database: migration 0073 adds `sku_code` and `sku_name` to `sales.invoice_line` (nullable, both or neither). The invoice view returns the same fields as before, now from the stored values. No event name or schema was added or changed.

## 12. Transaction and idempotency evidence

See `docs/engineering/inventory-procurement-sales-transaction-boundaries.md`. Idempotency: unique `(tenant, idempotency_key)` for sales, state machines for receipts, ledger unique key per source line. Rollback: a failed checkout leaves stock, reservations, invoices, journals, movements and outbox rows unchanged.

## 13. Concurrency (prompt section 13)

| #   | Scenario                               | Proof                                                                                                   |
| --- | -------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | Two buy the last unit                  | `m05-inventory` (20 parallel, one wins)                                                                 |
| 2   | Two GRNs on one order                  | `p08-concurrency`; `p09-receipts` (5 parallel submissions of one receipt)                               |
| 3   | Several cashiers, same batch           | `p09-stock-concurrency`; measured in section 16 (8 cashiers, 200 bills)                                 |
| 4   | Same invoice submitted at once         | `p08-concurrency`                                                                                       |
| 5   | Duplicate returns                      | `p08-concurrency` (sales), `p09-procurement-returns` (purchase)                                         |
| 6   | Reservation expires during checkout    | `p09-stock-concurrency`                                                                                 |
| 7   | Worker crash after posting, before ack | outbox relay tests (retry, poison, order). **Not** crash-injected in a business flow                    |
| 8   | Consumer processes an event twice      | `p09-events`: the consumer key refuses a second delivery. The group has no async cross-module consumers |
| 9   | Transfer overlaps a sale               | `p09-stock-concurrency`                                                                                 |
| 10  | Two adjustments, same product          | `p09-stock-concurrency`                                                                                 |

## 14. Tenant isolation

`p09-receipts`: order, receipt, reversal and receipt creation across franchises. `p09-sales-returns`: return against another franchise's invoice. `p09-integrity`: invoice, product movements and stock issue across franchises, no tenant context returns no rows for five core tables, a malformed tenant is refused, and another franchise's expiry job leaves this franchise's reservation alone. Existing: RLS introspection, forged tenant on insert, composite foreign keys.

## 15. Reconciliation

Ledger to balance at batch, product, warehouse and organisation level (`p09-integrity`). Supplier sub-ledger to the payables control account, now correct as of any date (`p09-procurement-returns`). Customer receivables were not re-reconciled in this pass.

## 16. Performance measurements (`tests/perf/p09-measure.ts`)

Single machine, one Node process, memory-backed PostgreSQL 16 in Docker. These show relative behaviour and hot spots, not production capacity.

| Measurement                                                                       | Result                                                                          |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Checkout, one line, one cashier, 200 bills                                        | p50 91 ms, p95 108 ms, max 128 ms                                               |
| Checkout, ten lines, 50 bills                                                     | p50 241 ms, p95 300 ms                                                          |
| 8 cashiers selling the same product, 200 bills                                    | 19.1 bills per second, p50 238 ms, p95 1,032 ms, max 2,368 ms (stock row waits) |
| Availability lookup (balance row)                                                 | p50 3.7 ms, p95 5.7 ms                                                          |
| Product movement inquiry, 200,912 ledger rows, **before**                         | p50 2,010 ms, p95 3,983 ms                                                      |
| Product movement inquiry, same data, **after** (migration 0074 and the new query) | **p50 147 ms, p95 213 ms** (earlier round: 139 and 174 ms)                      |
| Checkout with 200,912 ledger rows in the tenant                                   | p50 84 ms (the sale path does not scan the ledger)                              |
| Goods receipt, create and post, one line, 100 receipts one after another          | p50 83 ms, p95 114 ms, about 11.8 receipts per second                           |
| Outbox relay with a do-nothing publisher, 713 waiting events                      | 856 ms in all, about 833 events per second                                      |
| A consumer that records a dedupe key and applies the effect, 300 events           | 1.6 s in all, about 187 events per second (one transaction per event)           |
| Outbox rows waiting at the end of the run                                         | 0 (the relay drained them)                                                      |

Reading: the sale path stays flat as the ledger grows, and availability is an indexed row. Same-product selling serialises on the stock row, which is the price of never overselling. The movement inquiry used to window the whole history on each call; it now reads the newest rows from an index and adds one index-only aggregate for the count and the total, so a first page no longer depends on how old the ledger is, only the aggregate still grows linearly. The checkout figures differ between the two measurement rounds (153 ms then, 90 ms now) because the machine was busier the first time; the checkout code path was not changed. The new index costs some write time and space on the largest table; the effect on checkout was not separately isolated. The table is vacuumed before the inquiry is timed, as a real server would have done. Not measured: parallel goods receipts, several relays at once, a consumer that does real work, behaviour on a production-sized server. No scalability claim is made.

## 17. Test commands and results

| Command                                                                       | Result                                                    |
| ----------------------------------------------------------------------------- | --------------------------------------------------------- |
| Baseline integration files for M04 to M07 before changes (disposable cluster) | 178 of 178 pass                                           |
| `p09-*.test.ts` (12 files, 51 tests)                                          | all pass                                                  |
| `apps/api/test/sales-api.test.ts` (2 new tests)                               | 7 of 7 pass; the new whitelist test fails without the fix |
| Procurement files after the as-of fix                                         | 49 of 49 pass                                             |

17a. Final run after the last change, on the disposable PostgreSQL 16 cluster: `npm run lint` exit 0; `npm run format:check` exit 0; `npm run typecheck` exit 0; `npm run docs:check` exit 0; `npm run test:unit` 502 of 502 pass; `npm test` (unit, integration and API tests) **1,386 tests, 1,386 pass, 0 fail, 0 skipped, 0 todo**.

## 18. Architecture conformance

Tests use public entry points (`#inventory`, `#procurement`, `#sales`, `#finance`, `#kernel`). No new dependency edge. `tests/architecture` passes.

## 19. Safety gates

G0 pass. G1 pass: the budget was kept; the three C3 items (migrations 0073 and 0074, the additive `reservationId` field) were approved by the owner before they were done. G2 pass. G3 pass (forced-RLS application role). G4 pass. G5 pass (nothing external; a local headless browser against the local dev stack for the UI checks). G6: the disposable cluster `agro360-pgtest` was started and stopped with the owner's approval; the dev database received migrations 0067 to 0074 and demo data with the owner's approval. G7: see 17a. G8: nothing is committed.

## 20. Unresolved defects, not tested, not done

- **Fixed (was open):** the product code and name are now stored on the invoice line (migration 0073). Verified: an old invoice keeps its name after a rename, a new invoice carries the new name, a line without a stored name falls back to the catalogue, and the database refuses a code without a name. The migration was applied to the dev database: 1,691 existing lines filled, 0 left empty, trigger enabled. Credit notes read the name from the invoice line too. Not changed: the quotation, sales order and challan documents still read the catalogue.
- **Fixed (was a design limit):** the movement inquiry. The new query returns exactly what the old one did: `p09-ledger-inquiry` compares 600 movements over two products, two warehouses and two batches against a plain cumulative sum for nine page, filter and scope combinations, and passed on the old query first. The count and total still scan the product's index entries, so the inquiry still grows with the ledger, about 14 times more slowly. Not done: a stored running balance.
- **Now tested (were not tested in the first pass):** a price changed while a cart is open (`p09-cart-price`: the server bills at the price in force, a typed price that differs needs the override right); crash injection (`p09-crash`: a database session killed after stock was taken and an event written leaves nothing; a relay worker that dies after delivering is delivered to again and a deduplicating consumer applies once; a worker dying on one message loses nothing and keeps order; the relay's own session killed mid-pass); receivables as-on reports (`p09-receivables-asof`: ageing and reconciliation agree with the ledger on six dates, no fix was needed); goods receipt, relay and consumer throughput (section 16); product archival and variants (`p09-product-lifecycle`: warning with the ledger's quantity, stock and old invoices untouched, base unit frozen after movements, variants are separate stock); phone, tablet and desktop sizes in Chrome and Edge (see below).
- **Still not tested:** killing the API or worker operating-system process in the middle of a request (only database sessions were killed); Firefox and Safari (Firefox is not installed here; Edge is the same engine as Chrome, so it adds little); real phones; goods receipts in parallel; behaviour on production-sized hardware.
- **Screens at other sizes:** the new and changed screens (counter, payment dialog, adjustments, supplier notes, customers) were opened at 360 x 640, 390 x 844 and 820 x 1180 (touch emulation) and at 1280 x 800, in Chrome 157 and Edge 157. No page scrolled sideways and every dialog fitted. Two layout defects were found and fixed: on a phone the left-hand tabs of the counter (including Counter itself) and the search box of every list were pushed off the screen, because two flex rows could not wrap. Seen before the fix in a screenshot, absent after it in the measurements.
- **Not in the model:** QUARANTINED and SUPPLIER_RETURN sales-return dispositions; stock reservation and release events with their own names.
- The UI was exercised in a real headless Chrome on the dev stack (login, adjustments, supplier notes, POS payment with points, loyalty tab, invoices). The overdue-override flow was also run in the browser: the reason dialog, then the single confirmation. The counter screen now has a "Reserved stock" button (shown to users who may view inventory): it lists the branch's active, unexpired reservations, puts the held product and quantity on the bill and sends `reservationId` on finalize; it drops the reservation if the held product is removed from the bill or the branch is changed. Run in the browser on the dev stack: reservation RSV-75D34A71 (3 units) was used by a bill of 4,252.50 and became FULFILLED. A bill parked with "Hold" does not remember its reservation. No other browser or screen size was tried.

## 21. Residual risks

Concurrency is proven for the listed races, not every interleaving. Crash behaviour is proven for database sessions and the relay, not for a killed operating-system process. Contention on a hot product serialises sales (about 15 bills per second for one product in this setup). The movement inquiry count and total still grow linearly with one product's ledger (about 0.14 s at 200,000 rows).

## 22. Deferred work

A stored running balance for the movement inquiry (only if the index-based count and total become slow). Throughput measurements on production-like hardware, and with parallel receipts and several relays.

## 23. Final acceptance recommendation

**CONDITIONALLY ACCEPTED.** The integration is correct under the tested races, failures and crashes; five real defects found by running things were fixed and the two limits were addressed. What remains is listed in section 20 under "Still not tested". Nothing is committed or pushed; that needs the owner's instruction.
