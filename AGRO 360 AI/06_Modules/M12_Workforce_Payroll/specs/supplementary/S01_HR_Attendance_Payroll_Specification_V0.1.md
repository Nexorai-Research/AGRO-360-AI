# S01 — HR, Attendance & Payroll Specification (Module M12)

Version 0.1 DRAFT | 1 November 2026 | Release R6 | Status: proposed; statutory rules need qualified review
Covers: UC-213 to UC-222; features SRC-091, 095, 096 (employee registration, attendance, sales performance). Owning module M12; posts via PostingPort (M10).

## 1. Scope
In: employee master, attendance with mobile check-in, leave, salary structure, monthly payroll, payslips, salary payment records, commissions/incentives, field-staff visit tracking, advances and recovery, performance report.
Out: recruitment, appraisal workflow, statutory filing, biometric hardware (adapter later).
Not decided here: statutory deductions and filings (ADR-B6, needs a qualified payroll/legal reviewer).

## 2. Actors and permissions
| Actor | Permissions |
|---|---|
| HR manager (HR) | hr.employee.manage, hr.attendance.manage, hr.leave.approve, hr.payroll.prepare |
| Franchise admin (FA) | hr.payroll.approve, hr.salary.view |
| Branch manager (BM) | hr.attendance.view (own branch), hr.leave.approve (own branch) |
| Employee | own attendance, leave request, own payslip |
| Accountant (AC) | read payroll journals |
Separation of duties: the user who prepares a payroll run cannot approve it; nobody approves their own leave or advance.

## 3. Domain model
| Entity | Key fields | States |
|---|---|---|
| Employee | tenant_id, branch_id, code, name, designation, join_date, status, user_id (optional) | ACTIVE, ON_LEAVE, EXITED |
| AttendanceRecord | employee_id, date, check_in, check_out, method (mobile/manual), geo (optional), status | PRESENT, ABSENT, HALF_DAY, LEAVE |
| LeaveType / LeaveBalance | type, accrual rule, balance | — |
| LeaveRequest | employee_id, from, to, type, reason | DRAFT, SUBMITTED, APPROVED, REJECTED, CANCELLED |
| SalaryStructure | employee_id, effective_from, components[{code, kind earning/deduction, amount or formula}] | versioned |
| PayrollRun | period, branch scope, totals | DRAFT, CALCULATED, APPROVED, PAID, REVERSED |
| Payslip | run_id, employee_id, earnings, deductions, net | GENERATED, PUBLISHED |
| CommissionRule | basis (sales/collection), slab, period | ACTIVE, RETIRED |
| EmployeeAdvance | employee_id, amount, recovery_schedule | OPEN, RECOVERING, CLOSED |
| FieldVisit | employee_id, customer/village, time, outcome | COMPLETED |

## 4. Business rules
1. Salary structures are effective-dated; past runs never recalculate when a structure changes.
2. Attendance corrections after payroll calculation require reopening the run (CALCULATED→DRAFT) with a reason and audit.
3. Mobile check-in records device, time and optional location; location capture is optional and consent-based (personal data).
4. Payroll run: select period and scope → calculate from attendance, leave, structure, commissions, advance recovery → review → approve (different user) → generate payslips → record payment.
5. Approval posts one journal: expense debits by component/cost centre, liabilities and cash/bank credits. Reversal creates a linked reversing journal and reopens payment records.
6. Commission is computed from posted, non-cancelled sales/collections only; returns reduce it in the period they occur.
7. Advances recover through scheduled deductions; recovery cannot take net pay below a configured floor without approval.
8. Employees see only their own attendance, leave and payslips.

## 5. Process flows
- Monthly payroll: Prepare → Calculate → Review exceptions (missing attendance, negative net) → Approve → Post → Publish payslips → Pay.
- Leave: Employee submits → manager approves/rejects → balance updates → attendance marked LEAVE.

## 6. API and events (illustrative)
POST /api/hr/employees; POST /api/hr/attendance/check-in; POST /api/hr/leave-requests; POST /api/hr/payroll-runs; POST /api/hr/payroll-runs/{id}/calculate|approve|reverse; GET /api/hr/payslips/{id}.
Events: AttendanceRecorded, LeaveApproved, PayrollApproved, PayrollReversed, AdvanceRecovered. Mutating calls carry idempotency keys.

## 7. Security and privacy
Salary and bank data restricted (hr.salary.view); masked elsewhere; payslip access logged. Personal data minimisation and retention per D3105. Exports require permission and are audited.

## 8. Non-functional
Payroll calculation for 500 employees completes asynchronously with progress; idempotent re-run. Payslip PDFs generated in a worker.

## 9. Test strategy
Preparer cannot approve; structure change does not alter past runs; reversal restores balances; net-pay floor enforced; cross-tenant and cross-branch access denied; duplicate approve call posts one journal; payslip visibility limited to owner.

## 10. Open decisions
| ID | Question | Owner |
|---|---|---|
| S01-OD-01 | Statutory deductions (provident fund, insurance, professional tax, income tax) — in scope or manual components only? | Finance + Legal |
| S01-OD-02 | Payment mode (bank file export vs manual record) | Finance |
| S01-OD-03 | Geo-location on check-in: allowed? consent text? | Privacy owner |
| S01-OD-04 | Contract labour and daily-wage handling | Product owner |
