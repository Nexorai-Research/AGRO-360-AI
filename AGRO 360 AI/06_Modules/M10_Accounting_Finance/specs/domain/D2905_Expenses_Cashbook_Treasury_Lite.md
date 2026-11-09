# D2905 — Expenses, Cashbook & Treasury-Lite

| Field | Value |
|---|---|
| Version | 0.2 DRAFT (domain content authored; replaces scaffold v0.1) |
| Status | Authored for finance review. Not approved. |
| Owner / reviewers | Finance owner (owner); Accountant, Branch manager, Security owner |
| Sources | D2707, D2708, S03; UC-183–189, 198, 367 |
| Depends on | D2708; COA and periods |
| Required before | R4 (cash/bank books, expenses), R5 (approvals, forecasting inputs) |

## 1. Scope
Expense capture and approval, petty cash/imprest, cash and bank books, contra entries, payment and receipt vouchers, cash movements between branches/banks, payment allocation to bills, treasury-lite visibility (balances, upcoming payments).

## 2. Expense
Fields: date, branch, category (account), amount, tax (eligible input credit flag per tax rules), payee, payment mode, attachment (receipt/bill), cost centre, notes. States: DRAFT → SUBMITTED → APPROVED → PAID → (REVERSED). Rules: approval thresholds by amount/category; submitter ≠ approver; duplicate detection (payee + amount + date + document no.); recurring expenses via templates; attachment required above a threshold; posting on approval (accrual) or payment (cash) per tenant policy; reversal creates linked journal.

## 3. Petty cash
Imprest per branch with float, custodian, replenishment request; vouchers consume the float; reconciliation at period end with counted cash; shortages/excesses go to cash short/over with approval.

## 4. Books
Cash book and bank book are views over journals on cash/bank accounts with running balance and filters; day book lists all vouchers of a day. Contra voucher moves between cash and bank accounts. Bank balance per statement compared in reconciliation (S03).

## 5. Payment allocation (payables)
Supplier payments allocate to bills: oldest-first default or specific; partial payments; advances to suppliers tracked as debit balance; payments cannot exceed bill outstanding without creating an advance explicitly; allocation reversible by reversal; idempotent commands.

## 6. Treasury-lite
Dashboard: cash/bank balances by account, expected inflows (receivables due), outflows (bills due, payroll, recurring expenses), minimum balance alerts, upcoming cheque clearings. No investments, loans or FX in scope.

## 7. Posting (D2708)
Expense: Dr Expense (+ input tax), Cr Payable or Cash/Bank. Petty cash replenishment: Dr Petty cash, Cr Bank. Contra: Dr one cash/bank account, Cr another. Supplier payment: Dr Payable, Cr Bank/Cash.

## 8. Security and audit
Permissions: expense.create, expense.approve, cash.voucher, bank.voucher, petty.manage. Maker-checker above limits; attachments protected; every voucher audited; period lock applies.

## 9. API and events
POST /finance/expenses, :submit, :approve, :pay; POST /finance/vouchers; POST /finance/payments/{id}:allocate; events ExpenseApproved, VoucherPosted, PaymentAllocated.

## 10. Tests
Approval limits and self-approval; duplicate detection; accrual vs cash posting; petty cash reconciliation; allocation caps and advances; contra balances; period lock; idempotent pay; tenant isolation.

## 11. Open decisions
| ID | Question | Owner |
|---|---|---|
| D2905-OD-01 | Accrual vs cash basis default | Finance |
| D2905-OD-02 | Attachment threshold and approval limits | Finance |
| D2905-OD-03 | Input tax eligibility rules for expenses | Tax advisor |

## 12. Acceptance criteria
- AC-D2905-01: Cash/bank books reconcile to journals.
- AC-D2905-02: Expense and payment flows tested with posting assertions.
- AC-D2905-03: Reviewer records decision.

## 13. Change history
| Version | Date | Change |
|---|---|---|
| 0.1 | 2026-11-01 | Scaffold |
| 0.2 | 2026-11-01 | Domain content authored |
