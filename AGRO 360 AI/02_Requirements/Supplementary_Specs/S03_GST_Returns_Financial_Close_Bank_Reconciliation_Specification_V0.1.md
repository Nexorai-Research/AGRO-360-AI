# S03 — GST Data, Financial Close & Bank Reconciliation Specification (Modules M10, M11)

Version 0.1 DRAFT | 1 November 2026 | Releases R4 (core), R5, R6 | Status: proposed; tax content needs a qualified tax advisor
Covers: UC-187, 195, 196, 201–206, 232, 351–370. Features: GST summary reports, bank reconciliation, cash-flow forecasting, accountant export.

## 1. Scope and boundary
In: preparing GST return data from posted tax transactions, HSN summary, input tax credit register, reverse-charge handling, TDS/TCS configuration, bank statement import and reconciliation, exception queue, period close and year-end close, budgets, cash-flow actual and forecast, branch consolidation, intercompany entries, accounting export (Tally and generic).
Out: filing returns with the government, e-invoice/e-way submission (adapter later, UC-137/138/417/418), and any claim of compliance. Output is data for a qualified person to review and file.

## 2. Tax data preparation
| Item | Definition |
|---|---|
| TaxTransaction | One row per taxable line from a posted invoice, return, credit/debit note or purchase bill: document, date, party, place of supply, HSN, taxable value, tax components, rate, effective rule version |
| Return data set | A frozen snapshot per period (state DRAFT → REVIEWED → LOCKED) built from TaxTransactions; later changes create amendments, never silent edits |
| ITC register | Purchase tax by supplier invoice with eligibility flag, reason and reversal tracking |
| Reverse charge | Flagged on purchase bill by supplier/product rule; posts liability and eligible credit per rule |
| TDS/TCS | Configuration of applicability, rate and thresholds, effective-dated; posting rules via PostingRule |
Rules: every rate and rule is effective-dated and versioned; each TaxTransaction stores the rule version used; mismatch reports compare the books (journal) with the tax data set; adjustments are explicit documents.

## 3. Bank reconciliation
1. Import statements (CSV/Excel/standard formats via adapter); each import has a checksum so the same file cannot post twice.
2. Matching rules in order: exact amount+reference, exact amount+date window, grouped (many-to-one), fuzzy narration suggestion. Suggestions are never auto-accepted below the configured confidence.
3. States: UNMATCHED → SUGGESTED → MATCHED → RECONCILED; mismatches go to the exception queue with reason.
4. Differences (bank charges, interest, unknown credits) post through approved journals; no balancing plug.
5. Reconciliation is signed per account and statement period; reopening requires permission and reason.

## 4. Period close and year-end
Period close checklist (all blocking unless waived with approval): unposted documents, unreconciled bank items beyond threshold, inventory-to-GL reconciliation, GST data set reviewed, pending approvals, depreciation/accruals if used. Locking sets period status LOCKED in service and database; posting into a locked period is rejected. Year-end close: lock all periods, generate closing entries to retained earnings through a normal journal, carry balances forward, lock the financial year (UC-040). Unlock requires FA/AC role, reason and audit.

## 5. Cash flow, budget, consolidation
- Cash-flow actual from the cash/bank books by category; forecast from open receivables, payables, scheduled payroll and recurring items; every forecast line shows its source and assumption. No statistical model without baseline comparison and sufficiency check.
- Budget versions by account/cost centre/branch; variance report; approval workflow for revisions.
- Branch consolidation: sum of branches with intercompany eliminations; intercompany transactions require both sides to post or be flagged.
- Accounting export maps accounts to external codes; export is idempotent and logged.

## 6. API and events (illustrative)
POST /api/finance/tax/return-sets; POST /api/finance/tax/return-sets/{id}/lock; GET /api/finance/tax/itc-register; POST /api/finance/bank/statements; POST /api/finance/bank/reconcile; POST /api/finance/periods/{id}/close|reopen; POST /api/finance/year-end/close; GET /api/finance/cash-flow; POST /api/finance/export.
Events: ReturnSetLocked, BankMatched, PeriodClosed, YearEndClosed, ExceptionRaised.

## 7. Security
Roles: AC for close, tax and reconciliation; AU read-only. Reopen/unlock separated from close approval. All lock/unlock/export actions audited.

## 8. Tests
Rate change on a date applies only to documents on/after it; same statement file imported twice posts once; fuzzy suggestion not auto-accepted; closed period rejects posting at service and DB level; year-end closing entries net P&L to zero; ITC register reconciles to purchase bills; tax data set matches journal totals; consolidation eliminates intercompany; export replay creates one export.

## 9. Open decisions
| ID | Question | Owner |
|---|---|---|
| S03-OD-01 | Launch jurisdiction and return formats | Product + Tax advisor |
| S03-OD-02 | ITC eligibility rules ownership (system rules vs accountant override) | Finance + Tax advisor |
| S03-OD-03 | Supported bank statement formats | Finance |
| S03-OD-04 | Accrual/depreciation in scope? | Finance |
| S03-OD-05 | E-invoice/e-way adapters and timing | Product + Tax advisor |
