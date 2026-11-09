# M12 - Workforce & Payroll

| | |
|---|---|
| Database schema | `hr` |
| First release | R6 |
| Use cases owned | 10 |
| Features owned | 3 |
| Implementation status | NOT STARTED - no module code exists yet. |

## Purpose

Employee master, attendance (mobile check-in), leave, salary structure, payroll, payslips, commissions, field-staff visits, advances and recovery, performance.

## Aggregates / lifecycle

Employee
AttendanceRecord
LeaveRequest
SalaryStructure
PayrollRun (DRAFT→APPROVED→PAID)
Payslip
CommissionRule
EmployeeAdvance

## Commands

RegisterEmployee, CheckIn, ApproveLeave, RunPayroll, ApprovePayroll, RecoverAdvance

## Events

PayrollApproved, LeaveApproved, AttendanceRecorded

## Queries / read models

Payslip, AttendanceSheet, StaffPerformance

## Depends on (public ports only)

Finance (M10) PostingPort; Identity (M02)

## Data classification

Personal and salary data (restricted)

## Key invariants

Payroll run cannot be approved by its preparer; salary data visible to HR/Admin only; statutory deductions need qualified review.

## Domain documents

NEW: Supplementary Spec S01 (HR & Payroll)

## Folder contents

- `01_Use_Cases.md` - use cases this module owns
- `02_Features.md` - features this module owns
- `specs/use_case_specs/` - detailed use-case specification documents (copies)
- `specs/engineering/` - engineering documents (Doc 04-28) that govern this module (copies)
- `specs/domain/` - domain specifications D2701-D3804 for this module (copies)
- `specs/supplementary/` - supplementary specs S01-S04, where they apply (copies)

> Copies are for convenience. The authoritative originals live in `02_Requirements`, `04_Engineering_Specifications` and `05_Domain_Specifications`; edit those, then regenerate this folder. Ownership comes from `03_Architecture/Feature_Architecture_Coverage_Matrix_V1.0.xlsx`.
