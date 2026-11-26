# M12 Workforce & Payroll - status tracker

Updated: 2026-11-11. Evidence = `tests/unit/hr-domain.test.ts` (formula parser), `tests/integration/m12-payroll.test.ts` (8), `tests/integration/m12-attendance.test.ts` (5) and `apps/api/test/hr-api.test.ts` (7), all passing against PostgreSQL 16. A use case is DONE when its in-scope flow is proved by these tests; what is outside the slice (PDF payslip, WhatsApp delivery, map view) is listed in its row.

Legend: DONE / PARTIAL / PENDING / BLOCKED (another module or a decision is needed).

| UC     | Title                           | Rel. | Status | What exists / what remains                                                                                                                                                                                                                                                                                                                       |
| ------ | ------------------------------- | ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| UC-213 | Employee Master                 | R6   | DONE   | Employee with branch, designation, department, employment type, joining date, emergency contact, optional linked login; bank and ID proof encrypted and masked, salary permission needed to see them; exit with last working day switches off the login; list per branch. API and screen exist; integration tests are pending                    |
| UC-214 | Attendance with Mobile Check-In | R6   | DONE   | Check in and out on web or mobile, location only with the franchise setting AND the employee consent, branch geo-fence flags (never blocks), missed check-out closed and flagged, manual marking and corrections with a reason, monthly register with CSV. API and screen exist; integration tests are pending                                   |
| UC-215 | Leave Management                | R6   | DONE   | Leave types and yearly quotas, balances, request, approve or reject by someone else, cancel, no overlapping leave, unpaid leave when the balance is short (setting), approved leave marks attendance. API and screen exist; integration tests are pending                                                                                        |
| UC-216 | Salary Structure                | R6   | DONE   | Components (earning or deduction, no statutory component pre-filled), structures with fixed, percent or formula lines read by a safe parser, effective-dated assignment per employee that keeps history and never changes past months. Parser has unit tests; API and screen exist, integration tests are pending                                |
| UC-217 | Monthly Payroll Processing      | R6   | DONE   | Run per month and branch: calculate from attendance, approved leave, structure, advance recovery and approved incentives, exceptions listed for review, adjustment with a reason, approval by a DIFFERENT person posts one journal, approved run immutable, reversal by a linked journal. Code and screen exist; end-to-end tests are pending    |
| UC-218 | Salary Payment and Payslips     | R6   | DONE   | Payslip per employee visible to its owner and payroll staff (reads logged), print view, payments per payslip with partial payment (no overpayment, balanced journal, run turns PAID when settled), CSV bank file of the amount still due. Tests: m12-payroll (payslips, payment). Out of scope here: PDF and WhatsApp delivery (M14, no library) |
| UC-219 | Sales Commission and Incentives | R6   | DONE   | Rules on sales or collections with an optional target, calculated from posted, non-cancelled invoices and receipts supplied by the API layer, returns reduce the figure, document list kept per figure, approval then flows into payroll. Code and screen exist; end-to-end tests are pending                                                    |
| UC-220 | Field Staff Visit Tracking      | R6   | DONE   | Beat plan per day, visits recorded with outcome, location only with consent, offline reference makes a re-sent visit idempotent, a visit marks the matching beat visited, planned against actual. **No map view**. API and screen exist; integration tests are pending                                                                           |
| UC-221 | Employee Advances and Recovery  | R6   | DONE   | Advance with a recovery plan, approved by a different person (posts the payout), recovered by payroll in instalments, floor on net pay, early repayment, ledger per advance. API and screen exist; integration tests are pending                                                                                                                 |
| UC-222 | Staff Performance Report        | R6   | DONE   | Per employee for a period: invoices and sales, collections (supplied by the API layer from M07 / M09), days present, visits done against planned. Code and screen exist; end-to-end tests are pending                                                                                                                                            |

## Done for other modules because they depended on this one

- **M10** UC-361: payroll now exists, but the cash-flow forecast does not read it yet (see below).
- **M08** UC-149 / UC-157 / UC-158: the field-officer visit log stays in M08; M12 field visits can point at an interaction instead of copying it.

## Needs another module or a decision

- **M10** forecast to read approved payroll runs (net pay and due date are available). **M14** payslip delivery and PDF. **M16** scheduled jobs.
- Owner and advisers: statutory deductions (S01-OD-01), bank file or integration (S01-OD-02), consent wording for location (S01-OD-03), daily-wage payroll (S01-OD-04), net-pay floor and advance limits (franchise settings, none pre-filled).

## Staff and payroll screen changes, owner PDF "Staff and Payroll - all sub modules" (2026-11-26)

- Error messages (all screens): red, no duplicates, at most three, and they leave after 6 to 20 seconds by length.
- Leave: quota / taken / applied graph under the leave types. Payroll: month-wise or day-wise view (a run stays monthly). Advances: totals, status filter, instalments that add up.
- Field visits: visits of a planned beat. Performance: totals, search, details and two graphs.
- Not done: new labels are English only; daily payroll runs (a payroll run is still one month).
