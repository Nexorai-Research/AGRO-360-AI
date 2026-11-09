# D2708 — Finance Posting & Chart-of-Accounts Specification

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for finance-owner review. Account structure and tax accounts are proposals; tax treatment requires a qualified tax advisor. |
| Owner / reviewers | Finance owner (owner); Accountant/tax advisor, Solution architect, Inventory lead |
| Sources | D2701, D2702, D2705; Blueprint V1.0 §8.2, §9; ADR-A4, A8, A9; UC-176–200 |
| Depends on | D2701, D2702 |
| Required before | R3 (POS & finance) and R2 GRN accruals |
| Assumptions | Synchronous posting through PostingPort in the caller's transaction (ADR-A4); weighted-average costing (ADR-A8 pending) |

## 1. Purpose
Define the chart of accounts template, the posting rules that turn business events into balanced journals, period control, reversal rules and reconciliation.

## 2. Chart of accounts (default tenant template — editable)
| Range | Group | Examples (proposal) |
|---|---|---|
| 1000 | Current assets | 1010 Cash in hand, 1020 Bank, 1100 Accounts receivable (control), 1200 Inventory (control), 1300 Input tax receivable, 1500 Employee advances |
| 2000 | Current liabilities | 2010 Accounts payable (control), 2100 GRNI accrual, 2200 Output tax payable, 2300 Customer advances, 2400 Salary payable, 2500 TDS/TCS payable |
| 3000 | Equity | 3010 Owner capital, 3900 Retained earnings |
| 4000 | Income | 4010 Sales, 4020 Sales returns (contra), 4030 Discounts allowed (contra), 4900 Other income |
| 5000 | Cost of sales | 5010 Cost of goods sold, 5020 Inventory write-off/damage, 5030 Inventory adjustment, 5040 Purchase price variance |
| 6000 | Operating expenses | 6010 Rent, 6020 Salaries, 6030 Transport, 6040 Utilities, 6900 Rounding |
Control accounts (receivable, payable, inventory) accept postings only from their owning subledger rules, never from manual vouchers (configurable exception with approval). Dimensions on every line: branch, optional cost centre, party (customer/supplier/employee). Opening balances load through a controlled opening journal.
Tax accounts and rates are configured per jurisdiction by a qualified person; the system never hard-codes a tax rate.

## 3. Journal rules
1. A journal has ≥ 2 lines; each line is debit or credit, never both; Σ debit = Σ credit (deferred constraint).
2. Journal date must fall in an OPEN period; otherwise the whole business transaction fails.
3. POSTED journals are immutable. Correction = new journal with `reverses_id`; reversal posts in the current open period unless policy allows the original period.
4. Every journal carries source type/id, posting rule id and version, idempotency key, actor, correlation id.
5. Amounts are NUMERIC(19,4); line rounding differences go to the rounding account; the rounding rule per document type is explicit.
6. Manual vouchers follow the same rules and need permission; maker-checker above a configured amount.

## 4. Posting rules by event (default mapping)
| Event | Debit | Credit |
|---|---|---|
| GRN accepted (before bill) | 1200 Inventory (qty × cost) | 2100 GRNI |
| Purchase bill matched | 2100 GRNI; 1300 Input tax; 5040 Price variance (if any) | 2010 Accounts payable |
| Direct purchase bill (no GRN) | 1200 Inventory; 1300 Input tax | 2010 Accounts payable |
| Supplier payment | 2010 Accounts payable | 1010/1020 Cash/Bank |
| Sales invoice — cash/UPI | 1010/1020 Cash/Bank | 4010 Sales; 2200 Output tax |
| Sales invoice — credit | 1100 Receivable (customer) | 4010 Sales; 2200 Output tax |
| Sales invoice — cost of sale | 5010 COGS | 1200 Inventory |
| Discount on invoice | 4030 Discounts (or net into sales per policy) | — (reduces receivable/cash) |
| Customer receipt | 1010/1020 | 1100 Receivable (or 2300 Advance if unapplied) |
| Allocation of advance | 2300 Advance | 1100 Receivable |
| Sales return (restock) | 4020 Sales returns; 2200 Output tax | 1010/1020 or 1100; and 1200 Inventory / 5010 COGS reversal |
| Purchase return | 2010 Accounts payable | 1200 Inventory; 1300 Input tax |
| Stock adjustment (−) | 5030 Adjustment expense | 1200 Inventory |
| Stock adjustment (+) | 1200 Inventory | 5030 Adjustment |
| Damage write-off | 5020 | 1200 |
| Bad-debt write-off | 6xxx Bad debt expense | 1100 Receivable |
| Expense payment | 6xxx Expense; 1300 Input tax (if eligible) | 1010/1020 |
| Payroll approval | 6020 Salaries | 2400 Salary payable (and deductions payable) |
| Cash drawer difference | 6xxx Cash short/over | 1010 Cash |
Rules are versioned, effective-dated rows in `finance.posting_rule`; a change applies only to documents dated on or after its effective date.

## 5. Posting contract (PostingPort)
Input: event type, source ref, date, branch, amounts per component, party, idempotency key. Output: journal id or typed error (PERIOD_LOCKED, NO_RULE, UNBALANCED, ACCOUNT_INACTIVE). In synchronous mode an error aborts the caller's transaction, so a document is never committed without its journal. A repeated call with the same idempotency key returns the original journal id.

## 6. Periods and close
Periods are monthly (configurable) within a financial year. Lock sets status and blocks posting at service and DB level. Close checklist and year-end procedure are in S03. Reopen needs FA/AC role, reason and audit and is limited to the most recent locked period unless escalated.

## 7. Reconciliations
- Subledger to control: receivable ledger total = 1100; payable ledger = 2010; inventory valuation = 1200; GRNI list = 2100.
- Differences create exception items; no automatic balancing plug.
- Tax account totals reconcile to the tax transaction data set (S03).

## 8. Reversal rules
| Case | Treatment |
|---|---|
| Cancel finalised invoice | Credit note or reversal journal + stock reversal, per policy and time limit; needs BM/AC/FA approval |
| Wrong supplier bill | Reverse match; repost corrected bill |
| Wrong receipt allocation | Reverse allocation (not receipt) |
| Posting error | Linked reversal then correct journal; never edit |

## 9. Security and audit
Permissions: finance.journal.post (system), finance.voucher.create, finance.voucher.approve, finance.period.lock, finance.period.reopen, finance.rule.manage. Posting rule changes need maker-checker and are audited with before/after. Auditor role is read-only.

## 10. Test strategy
Balanced-journal constraint; period lock at service and DB; each event in §4 produces the expected lines for worked examples; replay returns same journal; rule change effective-date boundary; reversal links; subledger-control reconciliation zero on test data; rounding cases; tenant isolation.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2708-OD-01 | Confirm account template and numbering | Finance owner |
| D2708-OD-02 | Net vs gross presentation of discounts | Finance |
| D2708-OD-03 | Tax accounts, input credit eligibility treatment | Tax advisor |
| D2708-OD-04 | Reopen window and who may reopen | Finance |
| D2708-OD-05 | COGS timing (at invoice vs at dispatch challan) — linked to S02-OD-01 | Finance + Product |

## 12. Acceptance criteria
- AC-D2708-01: Every event in §4 has a rule, a worked example and a passing test.
- AC-D2708-02: No code path can create an unbalanced or period-violating journal.
- AC-D2708-03: Reconciliations in §7 return zero variance on the test dataset.
- AC-D2708-04: Finance owner signs the account template and rules.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold template |
| 0.2 | 2026-11-01 | Domain content authored |
