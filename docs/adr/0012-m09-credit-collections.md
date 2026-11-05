# ADR 0012 - M09 Credit & Collections

Status: **PROPOSED - implementation decisions awaiting owner approval.** Design record, not an approval. Sources: the M09 use-case document (UC-161..175), D2803 Customer Credit & Receivables, ADR 0009 (M07 slice), ADR 0011 (M08), and the code read before this work.

## Where it lives

`modules/credit` (migration `0024`, on top of the slice in `0017`/`0019`), API `apps/api/src/collections.controller.ts` (+ the credit routes already in `sales.controller.ts`), job glue `apps/api/src/collections-jobs.ts`, web `apps/web/src/pages/collections.js` and the Credit tab of `customers.js`. M09 imports M03, M08 and M10 only (module DAG unchanged): M14 and M02 are reached through the API layer (a port for the reminder messages, the approver's limit passed in).

## Decisions

1. **Nothing is edited, everything is appended.** An allocation is taken back by a NEGATIVE `receivable_entry` (`UNALLOCATE`), guarded by a trigger so a receipt can never take back more than it gave; write-off and settlement are `WRITE_OFF` / `SETTLEMENT` entries. Outstanding of an item stays `amount - sum(entries)` in one SQL expression everywhere. Re-allocation is a new allocation.
2. **A bounced cheque cancels the receipt without touching it.** `receipt_void` marks it; its allocations are taken back, its journal is reversed (`RECEIPT_BOUNCE`), the cheque row moves to BOUNCED, and a bounce charge becomes an open item of type CHARGE. A voided receipt is not an advance and cannot be allocated. Ageing "as on a date" honours the void date and the entry dates.
3. **Interest.** Simple interest per annum on the overdue balance, per day, for days later than due date + grace days, on the balance still open at the START of the day (a payment stops interest from the next day). Interest and bounce charges are never charged interest. Rounded once per customer and branch to the paisa (half up), from the exact sum of daily balances. A run is a DRAFT; only a person posting it creates debit notes; a period is charged once (a live run per period end); waiver is a reason on the draft line. Off by default; the rate and grace are the franchise's.
4. **Season limit** = the open amount of that customer's credit invoices dated in the season (M08 `seasonWindow`) of the invoice being made, plus the new sale, against the limit; same override right and reason as the overall limit. (The source does not define the season measure; this is the reading.)
5. **Role limit on credit limits.** New M02 limit key `credit_limit_amount`. The API passes the approver's limit; above it the change is refused (`APPROVAL_REQUIRED`) unless the caller holds `credit.limit.unlimited`. No limit configured = nothing capped. "Approval" is a permission, as in CR-50, not a queue. The limit is looked up for the DIRECTORY user (`Subject.directoryUserId`), not the token subject (see CR-54).
6. **Hold rules.** The franchise sets overdue days and / or overdue amount (off by default). The daily job holds customers that breach it (source AUTO) and the credit check also refuses at once; a manual release while breached needs `credit.hold.override` and a reason and is recorded as source OVERRIDE, after which only dues that fall due later count towards the rule for that customer. Every hold and release is in `hold_history`.
7. **Write-off and settlement are two-person actions**, in the database (`decided_by <> proposed_by`) and the service. Items are closed oldest first (or the named ones); the journal is one per document with lines grouped by branch. A write-off puts the customer on hold; a recovery after a write-off is income (`4920`) and leaves the customer ledger alone. A settlement above the franchise limit needs `credit.settlement.unlimited`; it is refused as stale if the dues changed after it was recorded.
8. **Promises and tasks.** A promise counts receipts from the day it was made to the promised date, not cancelled by a bounce; it is flagged the day after the date. One OPEN task per customer (unique index), refreshed by the daily list, assigned to the officer of the customer's village; officers only see their own tasks.
9. **Reminders go through M14.** The job (in `credit`) decides who and what; the API layer supplies the `enqueue` port built on `enqueueMessage` (purpose TRANSACTIONAL, dedupe key per rule and item). A reminder is due on its day or up to two days late; it is logged once per rule and item; 9 PM to 8 AM India time moves the send time; a pending promise suppresses it. No provider exists, so nothing is marked sent.
10. **Statement** is printable HTML built from the books (ledger), with the document number of each line and labels in English, Hindi or Marathi. The share link is `<tenant>.<random>`; only a SHA-256 is stored; it opens one customer's statement until it expires.
11. **The daily pass** (`runCollectionsPass`) is idempotent, step by step: promises, hold rules, follow-up list, last month's interest draft, reminders. It runs for every active franchise inside the CRM scheduler (`CRM_SCHEDULE_MINUTES`) and on demand (`POST /credit/collections/run`). Functions that depend on "today" take an optional business date so tests use fixed dates.
12. **New chart accounts** (migration and `DEFAULT_CHART`): 4040 Settlement discount (contra), 4910 Interest on overdue dues, 4920 Bad debts recovered, 5050 Bad debts written off; bounce charges use 4900.

## Open decisions (owner)

- **D2803-OD-01** interest in scope, rates, legal limits; the "after the grace days" reading and daily-balance method here are PROPOSED.
- **D2803-OD-02** group exposure (household / FPO / guarantor) is not in the credit check.
- **D2803-OD-03** post-dated cheques reduce the customer's balance when received (the receipt is posted at once); whether they count in exposure until cleared is open.
- **D2803-OD-04** harvest-linked due date is built as expected harvest of the current crop plus grace days.
- **M07-OD-07** the hold thresholds; the code ships with the rule off.
- Approval limits by role for write-off and settlement; today a permission decides (CR-50).

## Not built (and why)

- **PDF** statement / receipt (no library chosen) and **delivery** of reminders and statements (no provider): CR-49.
- **Receipt printout** and the receipt by SMS / WhatsApp.
- **Group exposure**, **upload of guarantor documents** (M02-OD-14), **approval queue** (CR-50).
- A separate **worker** for the daily pass (M16).
