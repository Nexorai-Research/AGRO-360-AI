# ADR 0013 - M10 Accounting & Finance (slice A: UC-176..184, 186, 188..195, 197, 199; slice B: UC-185, 187, 196, 198, 200 and the V2 use cases UC-355..370)

Status: **PROPOSED - implementation decisions awaiting owner approval.** Design record, not an approval. Sources: the M10 use-case document (UC-176..200), D2708 (posting and chart of accounts), D2905 (expenses, cash book, treasury-lite), D2713 (runbook), S03 (close and reconciliation), ADR 0005 (M03), ADR 0007 to 0012, and the code read before this work.

## Where it lives

`modules/finance` (migration `0026`, on top of `0004`), API `apps/api/src/finance.controller.ts`, web `apps/web/src/pages/finance.js`. M10 imports M03 only (module DAG unchanged). Leftovers of earlier modules that depended on M10 were completed where they belong: M05 `inventory/reconciliation.ts`, M06 `procurement/reconciliation.ts`, M09 `credit/reconciliation.ts`, M07 day-end (`cashDepositsOn`), M03 `unlockPeriod`, the payment-mode screen. The composed check is in the API layer (`GET /finance/reconciliation`), because only the API layer may see every module.

## Decisions

1. **Journals stay immutable; a correction is a LINKED new journal.** `journal.reverses_id` is now filled by every reversal (`reverseJournal` of M05 to M09 and the voucher reversal) and a unique index allows one reversal per journal. Old reversals made before this migration have no link (the journals cannot be edited); nothing reads the link for money, only for display and the "cannot reverse twice" rule.
2. **A voucher is a mutable DRAFT around an immutable journal.** `finance.voucher` / `voucher_line` hold the draft; posting creates one journal through the same `postJournal` every module uses (source `finance.voucher`, purpose `VOUCHER`). A database trigger freezes a voucher once posted (only POSTED to REVERSED may change) and its lines once it leaves DRAFT.
3. **Maker-checker is a franchise amount, not a role.** `finance.setting.journal_approval_amount` (empty = no approval). Above it a voucher goes DRAFT, PENDING_APPROVAL, POSTED; the approver must hold `finance.voucher.approve` and differ from the creator (service and database CHECK). The same rule covers every voucher kind. Opening balances are posted at once by the accountant.
4. **System accounts are the 23 codes the automatic postings write to** (`SYSTEM_POSTING_CODES`), not the whole default chart: they cannot be re-coded, re-typed or switched off, enforced by the service and by a trigger. Any account with postings keeps its code and type. The chart structure (11 standard groups, group of each account, cash / bank type of 1010 and 1020) is applied by a provisioner for new franchises and lazily (idempotently) the first time an existing franchise opens the chart.
5. **Report sections come from groups, not from account codes.** A franchise group sits under a standard group and inherits its section, so adding accounts or groups never changes how the profit and loss or balance sheet is built. Profit that is not yet closed to retained earnings (the year, and earlier years until year-end closing exists) is shown inside equity so assets equal liabilities plus equity by construction.
6. **Reports are queries; branch scope is applied in SQL.** A restricted user sees only lines of their branches (lines without a branch are not theirs). A trial balance or balance sheet that does not balance writes an audit entry and an event (`FinanceImbalanceDetected`); there is no logging port inside modules.
7. **Opening balances are one journal.** Control accounts are refused (customers, suppliers and stock open through their own modules); the difference goes to 3020 (made official by UC-177); only one live opening voucher; locked once any period is closed.
8. **Bank accounts own a ledger.** Each bank account creates a BANK ledger (codes 1021 to 1099) so it appears in payment modes and the books. The number is encrypted with the same key as KYC documents (`KYC_ENCRYPTION_KEY`, answer 503 without it) and is never returned.
9. **Period reopen is the only door out of a lock.** `unlockPeriod` (M03) reopens the LATEST locked month of an OPEN year with a reason, audited; the database allows exactly that change when the transaction names the period in `app.period_unlock`. The M03 test that a plain UPDATE is refused still passes.
10. **Documents of other modules are not reversed from the journal.** A journal whose source is a sales, purchase, stock or collections document answers `REVERSE_VIA_SOURCE`: reversing only the journal would leave the receivable, payable or stock disagreeing with the books.
11. **Voucher numbers** JV, PV, RV, CV, OB come from a franchise counter (as in M09), not from the M03 series, so a payment voucher does not use up supplier-payment numbers.
12. **Reconciliations never post.** Receivables against 1100, payables against 2010, unbilled receipts (GRNI) against 2100 and stock valuation against 1200 show the difference; correcting it is a reversal or an adjustment with a reason and an approver (D2713 section 4.3).

## Slice B decisions

13. **Expenses reach the books on a franchise choice.** CASH basis (default): at payment, Dr expense (plus the tax that is not claimable) and Dr 1300 for claimable input tax, Cr the cash or bank ledger. ACCRUAL basis: at approval Dr expense, Dr 1300, Cr 2600 Accrued expenses; payment clears 2600. Both are built because D2905-OD-01 is open. Approval is a franchise amount (empty = approved by rule on submit) and the approver always differs from the creator (service and database). A duplicate (payee, amount, date, bill number) is refused unless confirmed.
14. **Petty cash is a CASH ledger per branch.** The fund owns its own ledger (1060..1099), so the cash book, vouchers and reversal already work on it; spending is a payment voucher blocked beyond the balance, a top-up is a contra voucher to the float, and a count difference goes to 6910 only after a different person approves.
15. **Bank statements are data, never ledger entries.** A line is matched to an entry on the bank's own ledger (one match per entry, a unique index); a charge or interest that is only on the statement becomes a voucher. Matching follows S03 section 3 and only exact matches are accepted by themselves. A reconciliation is signed only when the adjusted bank balance equals the adjusted book balance; otherwise EX-12 is raised and the answer is "not signed" (an error would roll back the item that records the difference).
16. **Year-end is one normal journal.** Profit or loss moves to 3900 by account and branch on the last day of the year (purpose `YEAR_END_CLOSE`), then the year and its months are locked and the next year is created. Reports leave that purpose out of the profit and loss so the year still shows its profit; the trial balance and balance sheet include it. Reopening a closed year is not built (M03 locks a year for good).
17. **Exceptions are raised once per cause.** A partial unique index on the dedupe key keeps one open item per cause; the control-account checks (composed in the API layer) raise or close them, and a person resolves with a written note.
18. **Budgets are frozen when approved.** A trigger refuses a change to the lines of a budget that is not a DRAFT; a change is a new version. Variance has one sign convention: positive is favourable.
19. **Export is idempotent by checksum.** The same period and content finds the first export in the log. The journals are immutable, so the content of a closed period never changes; a mapping change legitimately makes a new export.
20. **Analysis reads the books.** Cash flow classifies each journal on cash and bank ledgers by the section of its largest other line; the forecast is arithmetic over open receivables and bills falling due and recurring templates, with a source and an assumption on every line; consolidation and the inter-branch transaction (one journal, both sides) never keep a balance of their own.

## Open decisions (owner)

- **D2708-OD-01..05** account template and numbering, discount presentation, tax accounts and input credit, reopen window, COGS timing. The code ships with the template as written.
- **D2905-OD-01 / 02** accrual or cash basis for expenses, approval limits and attachment threshold: the code ships with NO limits (settings empty).
- Who may reopen an older month than the latest locked one (escalation).
- Whether head-office expenses are allocated to branches by a rule (UC-199).

## Not built (and why)

- **Posting rules table** (`finance.posting_rule`, effective-dated, versioned; D2708 section 4): modules still post with codes in their own code. Changing a mapping needs a release (CR-59).
- **PDF and Excel** exports, **printable vouchers**, **attachments** (no library, no storage decision): CR-42, CR-49.
- **Credit and debit adjustments against a party (UC-356)**, the M11 return data sets behind UC-360, payroll as an input to the cash-flow forecast (M12), scheduled runs of the exception checks (M16), reopening a closed year, and a real-Tally check of the export.
