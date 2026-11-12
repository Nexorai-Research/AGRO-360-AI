// Public surface of M12 Workforce & Payroll (#hr): employees, attendance, leave, salary structures and advances. Payroll, incentives, field visits and the performance report are added by the
// other M12 slices (see docs/modules/M12-status.md). M12 imports only M02 (#identity), M03 (#org), M10 (#finance) and the kernel.
export * from '../application/common.ts';
export * from '../application/employees.ts';
export * from '../application/attendance.ts';
export * from '../application/leave.ts';
export * from '../application/salary.ts';
export * from '../application/advances.ts';
export { parseFormula, evaluate, formulaRefs, checkFormula, checkStructure, computeMonthly, lineExpression, FormulaError } from '../domain/formula.ts';
export type { StructureLine, MonthlyAmount, Node } from '../domain/formula.ts';
export {
  leaveDays,
  rangesOverlap,
  classifyDay,
  distanceMeters,
  withinFence,
  periodRange,
  eachDay,
  addDays,
  weekdayOf,
  daysBetween,
  PERIOD_RE,
  ISO_RE,
  WEEKDAYS,
  maskTail,
  istClock,
} from '../domain/hr.ts';
export type { DayStatus } from '../domain/hr.ts';
export * from '../application/field.ts';
export * from '../application/payroll.ts';
export * from '../application/payslips.ts';
export * from '../application/payments.ts';
export * from '../application/incentives.ts';
export * from '../application/performance.ts';
export { paidDays, computeSlip, applyAdjustment, payrollJournal, incentiveFor, slabRate } from '../domain/payroll.ts';
export type { AttendanceStatus, LeaveFact, PaidDays, Slip, SlipLine, AdvanceDue, CommissionFact, Slab, IncentiveResult } from '../domain/payroll.ts';
export * from '../application/forecast.ts';
export { payrollOutlook } from '../application/ai-feeds.ts';
export type { PayrollOutlook } from '../application/ai-feeds.ts';
