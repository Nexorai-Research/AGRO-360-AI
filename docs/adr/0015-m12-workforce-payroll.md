# ADR 0015 - M12 Workforce & Payroll (UC-213..222: employees, attendance, leave, salary structures, payroll, payslips, payments, incentives, field visits, advances, performance)

Status: **PROPOSED - implementation decisions awaiting owner approval.** Design record, not an approval. Sources: the M12 use-case document (UC-213..222), S01 (HR, attendance and payroll), D2708 (posting), D3105 (personal data), ADR 0013 (M10) and ADR 0014 (M11).

M12 contains no statement of labour or tax law. Statutory deductions (provident fund, insurance, professional tax, income tax) are ordinary salary components that a franchise and its adviser set up; nothing is pre-filled and nothing is filed from here (S01-OD-01).

## Where it lives

`modules/hr` (migration `0030`), API `apps/api/src/hr.controller.ts`, web `apps/web/src/pages/hr.js`, `hr-payroll.js` and `hr-ui.js`. M12 imports M02, M03 and M10 only (module DAG unchanged), so sales, collections and customer facts used by incentives and the performance report are read in the API layer and passed in, as M10 does for its reconciliations (CR-53, CR-70).

## Decisions

1. **Salary and bank data are restricted.** `hr.salary.view` is needed to see any salary figure or the bank block; the bank account number is encrypted with the same key as KYC documents and bank accounts (`KYC_ENCRYPTION_KEY`) and is only ever returned masked. Payslip reads are logged (`hr.payslip_access`). An employee sees only their own attendance, leave and payslips.
2. **Salary structures are effective-dated and copied, never shared.** Assigning a structure to an employee stores the lines as they were on that date; changing the structure later does not move past or present assignments, and a past run never recalculates (S01 rule 1).
3. **Formulas are read by a safe parser.** A line is FIXED, PERCENT of another component or a FORMULA over component codes (`BASIC * 0.4`); the parser knows numbers, codes, `+ - * /` and brackets and cannot run code (UC-216).
4. **Payroll is a state machine with a different approver.** DRAFT, CALCULATED, APPROVED, PAID or REVERSED. The person who prepared a run cannot approve it (service and database CHECK). A run can be reopened to DRAFT with a reason only before approval; an approved run is immutable.
5. **Approval posts ONE journal** through the M10 posting engine (expense by component, salary payable, advance recovery, deductions payable) with a unique purpose per run, so a repeated approve call cannot post twice. Reversal is a linked reversing journal; payment records are reopened. Accounts needed (salaries, salary payable, advances, deductions payable) are created on first use like the M11 accounts.
6. **Paid days come from attendance and approved leave.** Unpaid leave and absence reduce the components marked "reduce for unpaid days"; the calculation lists exceptions (no attendance, negative net, missing bank details) for review instead of guessing.
7. **Advances recover by plan, with a floor.** An advance is requested, approved by a different person (which pays it out) and recovered in monthly instalments by payroll. Recovery never takes net pay below the configured floor unless approved; early repayment is recorded as a recovery of its own kind.
8. **Incentives are calculated from documents.** Rules are a percentage of sales or collections (optionally above a target); the API layer hands in posted, non-cancelled invoices and receipts, returns reduce the figure in the month they occur, and each figure keeps the document list behind it. Approved incentives flow into payroll as an earning.
9. **Payment is a record, not a bank integration.** Salary payments are recorded per payslip (partial payments are tracked) and a CSV bank file can be downloaded; no bank API is called (S01-OD-02).
10. **Location is optional and consent-based.** Check-in and field visits store latitude and longitude only when the franchise setting allows it AND the employee has agreed; otherwise the location is dropped and the answer says so (S01-OD-03). A branch geo-fence only flags a check-in, it never blocks one.
11. **Field visits link to the plan.** A visit that matches a planned beat of that day (same customer, else the same village) marks the beat visited; an offline reference makes a re-sent visit idempotent. The M08 interaction log stays where it is (UC-149); a visit may point at an interaction instead of copying it.
12. **Exit switches off the login.** Exiting an employee sets the last working day and deactivates the linked user through the identity port.

## Open decisions (owner and advisers)

- **S01-OD-01** statutory deductions: manual components only, as built. Whether M12 should compute any of them is for finance and legal.
- **S01-OD-02** payment mode: CSV bank file and manual record, as built; a bank integration needs the finance decision.
- **S01-OD-03** geo-location on check-in: optional with consent, as built; the consent wording needs the privacy owner.
- **S01-OD-04** contract labour and daily-wage handling: an employment type exists, but a daily-wage payroll (pay by days worked with no monthly structure) is **not built**.
- The net-pay floor and the advance approval limits are franchise settings; none is pre-filled.

## Not built (and why)

- **Statutory returns and challans** (out of scope in S01).
- **Payslip PDF and WhatsApp delivery**: no PDF library and no delivery channel yet (M14); the payslip has a print view.
- **Biometric devices** (adapter later), **appraisal and recruitment** (out of scope).
- **Payroll as an input to the M10 cash-flow forecast (UC-361)**: the forecast does not read payroll yet; the approved run's net pay and due date are available for it, so wiring it is a small follow-up in the M10 forecast.
- **Scheduled jobs** (auto-close of missed check-outs, recurring recovery reminders) run on demand until M16.
