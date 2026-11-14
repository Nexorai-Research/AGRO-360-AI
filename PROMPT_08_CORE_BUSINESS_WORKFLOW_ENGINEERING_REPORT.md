# PROMPT 08 - Core Business Workflow Engineering: Report

## 1. Executive summary

Preflight showed M03-M10 were already largely built and tested. Work therefore focused on (a) proving the money and stock invariants under real concurrency, and (b) closing the gaps the owner approved in this session: UC-117 overdue check, UC-135 loyalty redemption, UC-356 customer and supplier adjustments (with one standard payables formula).

Delivered and verified on a disposable PostgreSQL 16: 16 new integration tests across three files, 2 additive migrations, no breaking API or event change. Full regression after the last change: **1333 tests, 1333 pass, 0 fail**; lint, typecheck, format and docs checks all exit 0.

**Final status: CONDITIONALLY ACCEPTED.** Accepted for the delivered scope. Conditions: a tax advisor must confirm the points listed in section 13 before go-live; owner-decision items still open are listed in section 15.

## 2. Repository baseline

| Item                  | Value                                                                            |
| --------------------- | -------------------------------------------------------------------------------- |
| Branch / HEAD         | `80-core-business-workflow-engineering` / `6975625` (this work committed on top) |
| Working tree at start | clean                                                                            |
| Baseline              | typecheck 0; 502 unit tests pass; 242 core-module integration tests pass         |

## 3. Approved scope and change budget (as executed)

| Work package                                                  | Class                         | Approval                                              | Outcome                                |
| ------------------------------------------------------------- | ----------------------------- | ----------------------------------------------------- | -------------------------------------- |
| WP-D concurrency tests                                        | C1                            | scope freeze (M0)                                     | done                                   |
| UC-117 overdue check, confirm-once override                   | C2                            | owner, this session                                   | done                                   |
| UC-135 loyalty redemption                                     | C3 (migration 0071, settings) | owner delegated value and accounting to the assistant | done, defaults are assistant-proposed  |
| UC-356 customer adjustments (M09)                             | C3 (migration 0071)           | owner "haan, design note banao aur implement karo"    | done                                   |
| UC-356 supplier adjustments (M06) + standard payables formula | C3 (migration 0072)           | owner, this session                                   | done                                   |
| Sales return approval workflow                                | -                             | owner: "sirf permission se chalega"                   | no change (permission-gated, as built) |
| ADR 0009, ADR 0013                                            | -                             | owner: approved                                       | status set ACCEPTED                    |

## 4. Files

Created: `tests/integration/p08-concurrency.test.ts`, `p08-workflows.test.ts`, `p08-supplier-adjustments.test.ts`; `database/migrations/0071_p08_adjustments_loyalty_redemption.sql`, `0072_p08_supplier_adjustments.sql`; `modules/credit/src/application/adjustments.ts`; `modules/procurement/src/application/adjustments.ts`, `payables-sql.ts`; this report.

Modified: `modules/credit` (`credit.ts` overdue check, `common.ts`, public index), `modules/customer` (`loyalty.ts` redeem/restore, public index), `modules/sales` (`finalize-invoice.ts`, `returns.ts`), `modules/procurement` (`bills.ts`, `reports.ts`, `gst-data.ts`, `returns.ts`, `return-drafts.ts`, `payments.ts`, `reconciliation.ts`, `ai-feeds.ts`, public index), `modules/org/src/domain/org.ts` (3 settings), `modules/identity/src/domain/identity.ts` and `packages/authz/src/index.ts` (permissions), `apps/api` (`collections`, `procurement`, `sales` controllers), docs (ADR 0009, ADR 0013 addendum, M07 and M10 trackers, generated `PROGRESS.md`).

Deleted: none.

## 5. Module-wise status

M03 6/10 done (unchanged; 3 new settings added). M04 unchanged. M05 unchanged. M06 28/28 plus UC-356 supplier side. M07 UC-117 partial (overdue check added; role-limit approval still permission-based), UC-135 now done (API). M08 loyalty ledger gained redeem and restore. M09 15/15 plus customer adjustments. M10 UC-356 done (API); no UI.

## 6. Workflow evidence (all real PostgreSQL)

| Workflow / invariant                                                                                                               | Test file                | Result                                             |
| ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------ | -------------------------------------------------- |
| 5 parallel credit bills, limit fits 2                                                                                              | p08-concurrency          | 2 succeed, 3 refused, ledger = receivable = stock  |
| 6 parallel retries of one idempotency key                                                                                          | p08-concurrency          | one invoice, one stock deduction, journals balance |
| 4 parallel returns, sold qty 2                                                                                                     | p08-concurrency          | 2 accepted, credit notes add up to the invoice     |
| 3 parallel customer receipts                                                                                                       | p08-concurrency          | allocations exactly the invoice, rest is advance   |
| 2 parallel goods receipts on one order                                                                                             | p08-concurrency          | one posts, stock equals accepted receipt           |
| Overdue credit: refuse, reason + confirm, audit                                                                                    | p08-workflows            | pass                                               |
| Redemption: value, cap, balance, contra revenue, snapshot, cancel, partial and full return                                         | p08-workflows            | pass                                               |
| Customer credit/debit adjustment, retry, parallel                                                                                  | p08-workflows            | pass                                               |
| Supplier REDUCTION/INCREASE, GST document rules, limits, one truth across ledger/ageing/reconciliation, parallel, tenant isolation | p08-supplier-adjustments | pass                                               |

The supplier test also found and fixed a real defect: a purchase return could be created against an ADJUSTMENT bill.

## 7. API and database changes

Additive only. New endpoints: `POST/GET /credit/adjustments`, `POST/GET /supplier-adjustments`. New request fields: `confirmOverdue`, `redeemPoints` on `POST /sales/invoices`. New error codes: `CREDIT_OVERDUE`, `CREDIT_OVERDUE_CONFIRM_REQUIRED`, `REDEMPTION_DISABLED`, `REDEEM_EXCEEDS_LIMIT`, `INSUFFICIENT_POINTS`, `ADJUSTMENT_EXCEEDS_DUE`, `IDEMPOTENCY_CONFLICT`. New settings: `sales.loyalty_redeem_enabled` (default off), `sales.loyalty_point_value_paise` (default 100), `sales.loyalty_max_redeem_pct` (default 50). Behaviour change to be aware of: a customer with an overdue item now needs the two-step override to get new credit.

Migrations: 0071 (credit.adjustment, adjustment_item, entry kind ADJUSTMENT, counter kind, invoice and sales_return loyalty columns, permission), 0072 (procurement.supplier_adjustment, adjustment_counter, bill kind ADJUSTMENT, permission). Both have forced RLS, append-only triggers and DB CHECKs. Rollback = drop the new objects and restore the old check constraints (no data before first use).

## 8. Transaction and idempotency validation

Each operation is one tenant transaction: points spend, journal, receivable entries and outbox commit or roll back together (rollback tested: a refused sale spends no points). Idempotency: unique `(tenant, idempotency_key)` per adjustment table, replay returns the same document, a key reused for a different request is `IDEMPOTENCY_CONFLICT`. Locks: per-customer advisory lock (credit), per-supplier advisory lock plus bill `FOR UPDATE` (supplier; same lock payments take), loyalty account row lock.

## 9. Tenant-isolation evidence

All tests run through the forced-RLS `agro_app` role. Explicit cross-tenant test: another franchise cannot lower a supplier bill or list its notes. Existing isolation suites still pass.

## 10. Test commands and actual results

| Command                                                                                                                     | Result                                |
| --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| `npm run lint`                                                                                                              | exit 0                                |
| `npm run typecheck`                                                                                                         | exit 0                                |
| `npm test` (unit + all integration + API tests, real disposable PostgreSQL 16, cluster `agro360-pgtest` on 127.0.0.1:55433) | 1333 tests, 1333 pass, 0 fail, exit 0 |
| `npm run format:check`                                                                                                      | exit 0                                |
| `npm run docs:check`                                                                                                        | exit 0                                |

An earlier full run failed (about 269 API-level tests) because a new permission had been added in code but not in `packages/authz` and the identity seed. Fixed in the same session and re-verified; the failing file was confirmed to pass on HEAD, fail with the change, pass after the fix.

## 11. Architecture conformance

Modules call each other only through public entry points (`#credit`, `#customer`, `#finance`, `#org`). No new dependency edge was added beyond those already used by M07 (`#customer` was already imported by sales). One pre-existing direct cross-module read (M11 reads `procurement.purchase_bill`) was found and left as is.

## 12. Safety gates

G0 pass (branch/HEAD verified, no protected files touched). G1 pass (every C3 item approved by the owner in session). G2 pass. G3 pass (forced RLS, tenant UoW). G4 pass (new permissions, mandatory reasons, audit events, no secrets logged). G5 pass (nothing external). G6 pass (disposable cluster only, via the sanctioned `db:test:up`; dev database not touched). G7 pass (real runs, exit codes checked). G8 pass for the diff listed in section 4; committed at the owner's instruction after verification.

## 13. Known defects and unresolved dependencies

- **Tax advisor must confirm** before go-live: the current CGST Section 34(2) credit-note time limit, the status of CBIC Circular 212/6/2024 (one source says part was withdrawn), and whether a price-reduction note should revalue inventory cost (today the variance account takes it). The CBIC primary page could not be fetched (TLS certificate failure), so the statute text was **not verified**; sources read were secondary commentary (Motilal Oswal, TaxGuru, GST Gyaan, Tally, ClearTax). The design avoids depending on these: input tax moves only with the supplier's GST document and keyed amounts; the system never derives tax or ITC timing.
- **Loyalty accounting is a simplification:** redeemed points are contra revenue (4030) at redemption. Ind AS 115 would defer revenue when points are earned (separate performance obligation). No breakage estimate exists. The default point value (Re 1, 1 % cash-back with the earn rule of 1 point per Rs 100) and the 50 % cap are assistant-proposed, franchise-configurable, and off by default. A chartered accountant should confirm.
- No UI screens for adjustments or redemption.
- UC-117 "approval by role limit" and manager PIN (UC-114) remain permission-based.
- Allow-negative stock (UC-307), loyalty UI and others remain as listed in the trackers.

## 14. Residual risks

- The overdue rule is strict (any item past due); franchises that relied on selling on credit to overdue customers will now hit `CREDIT_OVERDUE`. Release note needed.
- Debit adjustments raise a customer's dues without a credit-limit check (permission is the gate).
- Notification, cache and read-model tenant-isolation tests were not added in this pass.
- Worker-crash and event-publication failure injection rely on the existing outbox tests.

## 15. Deferred work

Adjustment and redemption UI; return-approval queue and PIN (owner chose permissions); e-invoice / e-way bill (blocked on provider); M05 allow-negative mode (owner decision); per-franchise overdue grace days (not requested).

## 16. Final acceptance recommendation

**CONDITIONALLY ACCEPTED.** Release only after the tax-advisor confirmations in section 13. The release note is `docs/engineering/RELEASE_NOTE_P08.md`. Committed and pushed on branch `80-core-business-workflow-engineering` at the owner's instruction.
