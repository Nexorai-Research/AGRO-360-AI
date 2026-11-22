// Franchise-scope M12 API: employees, attendance (mobile check-in), leave, salary structures, advances, payroll runs and payslips, salary payments, incentives, field visits and the performance report.
// Thin adapters over #hr: the tenant comes ONLY from the verified token, every route declares a permission, every mutation requires an Idempotency-Key and runs in one tenant transaction. Salary and
// bank figures need hr.salary.view; an employee sees only their own attendance, leave and payslips (the link is hr.employee.user_id = the signed-in user). Sales and collection facts for incentives
// are read here through the M07 / M09 ports and passed in as plain rows, because M12 may not import them.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import {
  adjustPayslip,
  approveIncentives,
  approveRun,
  bankFileCsv,
  calculateIncentives,
  calculateRun,
  createRule,
  createRun,
  getPayslip,
  getRun,
  listIncentives,
  listPayments,
  listPayslips,
  listRules,
  listRuns,
  payslipAccessLog,
  performanceReport,
  periodRange,
  publishRun,
  recordPayment,
  renderPayslipHtml,
  reopenRun,
  retireRule,
  reverseRun,
  runRegisterCsv,
  advanceSummary,
  applyLeave,
  approveAdvance,
  assignSalary,
  cancelAdvance,
  createComponent,
  createStructure,
  getAdvance,
  getStructure,
  listAdvances,
  listComponents,
  listStructures,
  repayAdvance,
  requestAdvance,
  salaryHistory,
  updateComponent,
  updateStructure,
  attendanceSheet,
  cancelBeat,
  cancelLeave,
  checkIn,
  checkOut,
  createBeat,
  createEmployee,
  createLeaveType,
  decideLeave,
  employeeOfUser,
  exitEmployee,
  getBeat,
  getEmployee,
  getHrSettings,
  getLeaveRequest,
  getVisit,
  leaveBalances,
  listAttendance,
  listBeats,
  listEmployees,
  listLeaveRequests,
  listLeaveTypes,
  listVisits,
  markAttendance,
  markMissedBeats,
  myBalances,
  myToday,
  plannedVsActual,
  recordVisit,
  setBalanceQuota,
  setGeoConsent,
  sheetCsv,
  updateEmployee,
  updateHrSettings,
  updateLeaveType,
  deleteEmployee,
  deleteRun,
  updateRun,
} from '#hr';
import type { HrAccess } from '#hr';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { KYC_CIPHER, PG_POOL } from './tokens.ts';
import type { CommissionFact, HrCipher } from '#hr';
import type { Tx } from '#kernel';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const badDate = (f: string): DomainError =>
  new DomainError('VALIDATION_FAILED', `${f}: must be a date (YYYY-MM-DD)`, { errors: [{ field: f, message: 'must be a date (YYYY-MM-DD)' }] });
const needRange = (q: { from?: string | undefined; to?: string | undefined }): { from: string; to: string } => {
  if (!isDate(q.from)) throw badDate('from');
  if (!isDate(q.to)) throw badDate('to');
  return { from: q.from, to: q.to };
};

@Controller()
export class HrController extends CrmBase {
  protected readonly cipher: HrCipher | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(KYC_CIPHER) cipher: HrCipher | null) {
    super(pool);
    this.cipher = cipher;
  }
  /** The user's id in the directory (hr.employee.user_id points at it), not the identity provider's subject. */
  protected uid(req: AuthedRequest): string | undefined {
    return req.subject!.directoryUserId ?? req.subject!.userId;
  }
  protected access(req: AuthedRequest): HrAccess {
    return { scope: req.subject!.branchScope, perms: req.subject!.permissions ?? [], ...(this.uid(req) ? { userId: this.uid(req)! } : {}) };
  }

  // ---- settings ------------------------------------------------------------------------------------------------------------------------------------
  @Get('hr/settings') @RequirePermission('hr.employee.manage') settings(@Req() req: AuthedRequest) {
    // secureStorage says whether bank account and ID numbers can be kept (the sealing key is configured), so the screen can say so before anyone fills the form
    return this.read(req, async (tx) => ({ ...(await getHrSettings(tx)), secureStorage: this.cipher !== null }));
  }
  @Put('hr/settings') @RequirePermission('hr.salary.manage') putSettings(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'hr.settings.update', (tx) => updateHrSettings(tx, this.clean(b), v, this.uid(req)), { v });
  }

  // ---- UC-213 employees ---------------------------------------------------------------------------------------------------------------------
  @Get('hr/employees') @RequirePermission('hr.employee.manage') employees(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branchId?: string; status?: string; q?: string; limit?: string }>(q, ['branchId', 'status', 'q', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listEmployees(tx, this.access(req), {
        ...(f.branchId ? { branchId: f.branchId } : {}),
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
        ...(f.q ? { q: f.q } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Post('hr/employees') @RequirePermission('hr.employee.manage') postEmployee(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'hr.employee.create', (tx) => createEmployee(tx, this.access(req), this.cipher, body));
  }
  @Get('hr/me') @RequirePermission('hr.attendance.self') me(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => employeeOfUser(tx, this.uid(req)));
  }
  @Get('hr/employees/:id') @RequirePermission('hr.employee.manage') employee(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getEmployee(tx, this.access(req), id));
  }
  @Patch('hr/employees/:id') @RequirePermission('hr.employee.manage') patchEmployee(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'hr.employee.update', (tx) => updateEmployee(tx, this.access(req), this.cipher, id, this.clean(b), v), { id, v });
  }
  @Delete('hr/employees/:id') @HttpCode(200) @RequirePermission('hr.employee.manage') removeEmployee(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.employee.delete', (tx) => deleteEmployee(tx, this.access(req), id), { id });
  }
  @Post('hr/employees/:id/exit') @HttpCode(200) @RequirePermission('hr.employee.manage') exit(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'hr.employee.exit', (tx) => exitEmployee(tx, this.access(req), id, this.clean(b), v), { id, v });
  }
  @Post('hr/me/geo-consent') @HttpCode(200) @RequirePermission('hr.attendance.self') geoConsent(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const consent = obj(body).consent;
    if (typeof consent !== 'boolean')
      throw new DomainError('VALIDATION_FAILED', 'consent: must be true or false', { errors: [{ field: 'consent', message: 'must be true or false' }] });
    return this.write(req, res, 'hr.employee.geo_consent', async (tx) => {
      const mine = await employeeOfUser(tx, this.uid(req));
      return setGeoConsent(tx, { ...this.access(req), perms: [...this.access(req).perms, 'hr.employee.manage'] }, mine.id, consent);
    });
  }

  // ---- UC-214 attendance ----------------------------------------------------------------------------------------------------------------------
  @Post('hr/attendance/check-in') @HttpCode(200) @RequirePermission('hr.attendance.self') in(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.attendance.check_in', (tx) => checkIn(tx, this.access(req), body));
  }
  @Post('hr/attendance/check-out') @HttpCode(200) @RequirePermission('hr.attendance.self') out(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.attendance.check_out', (tx) => checkOut(tx, this.access(req), body));
  }
  @Get('hr/attendance/today') @RequirePermission('hr.attendance.self') today(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => myToday(tx, this.access(req)));
  }
  @Get('hr/attendance/mine') @RequirePermission('hr.attendance.self') mineAttendance(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    return this.read(req, async (tx) => {
      const mine = await employeeOfUser(tx, this.uid(req));
      return { items: await listAttendance(tx, this.access(req), { employeeId: mine.id, ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}) }) };
    });
  }
  @Get('hr/attendance') @RequirePermission('hr.attendance.view') attendance(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; employeeId?: string; branchId?: string; status?: string }>(q, [
      'from',
      'to',
      'employeeId',
      'branchId',
      'status',
    ]);
    return this.read(req, async (tx) => ({
      items: await listAttendance(tx, this.access(req), {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.employeeId ? { employeeId: f.employeeId } : {}),
        ...(f.branchId ? { branchId: f.branchId } : {}),
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
      }),
    }));
  }
  @Get('hr/attendance/register') @RequirePermission('hr.attendance.view') register(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ period?: string; branchId?: string; format?: string }>(q, ['period', 'branchId', 'format']);
    return this.read(req, async (tx) => {
      const s = await attendanceSheet(tx, this.access(req), f.period ?? '', f.branchId ?? null);
      return f.format === 'csv' ? { fileName: `attendance-${s.period}.csv`, content: sheetCsv(s) } : s;
    });
  }
  @Post('hr/attendance/mark') @HttpCode(200) @RequirePermission('hr.attendance.manage') mark(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.attendance.mark', (tx) => markAttendance(tx, this.access(req), body));
  }

  // ---- UC-215 leave ------------------------------------------------------------------------------------------------------------------------------
  @Get('hr/leave-types') @RequirePermission('hr.leave.self') leaveTypes(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listLeaveTypes(tx) }));
  }
  @Post('hr/leave-types') @RequirePermission('hr.leave.approve') postLeaveType(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'hr.leave_type.create', (tx) => createLeaveType(tx, body));
  }
  @Patch('hr/leave-types/:id') @RequirePermission('hr.leave.approve') patchLeaveType(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.leave_type.update', (tx) => updateLeaveType(tx, id, body), { id });
  }
  @Get('hr/leave-balances') @RequirePermission('hr.leave.self') balances(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ employeeId?: string; year?: string }>(q, ['employeeId', 'year']);
    const year = f.year ? Number(f.year) : new Date(Date.now() + 5.5 * 3_600_000).getUTCFullYear();
    return this.read(req, async (tx) => ({
      items:
        f.employeeId && this.has(req, 'hr.leave.approve')
          ? await leaveBalances(tx, this.access(req), f.employeeId, year)
          : await myBalances(tx, this.access(req), year),
    }));
  }
  @Put('hr/leave-balances') @HttpCode(200) @RequirePermission('hr.leave.approve') putBalance(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    return this.write(req, res, 'hr.leave_balance.set', async (tx) => ({
      items: await setBalanceQuota(tx, this.access(req), String(b.employeeId ?? ''), String(b.leaveTypeId ?? ''), Number(b.year), String(b.quota ?? '')),
    }));
  }
  @Get('hr/leaves') @RequirePermission('hr.leave.self') leaves(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; employeeId?: string; from?: string; to?: string; mine?: string }>(q, [
      'status',
      'employeeId',
      'from',
      'to',
      'mine',
    ]);
    return this.read(req, async (tx) => ({
      items: await listLeaveRequests(tx, this.access(req), {
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
        ...(f.employeeId ? { employeeId: f.employeeId } : {}),
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.mine === 'true' || !this.has(req, 'hr.leave.approve') ? { mine: true } : {}),
      }),
    }));
  }
  @Post('hr/leaves') @RequirePermission('hr.leave.self') postLeave(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'hr.leave.apply', (tx) => applyLeave(tx, this.access(req), body));
  }
  @Get('hr/leaves/:id') @RequirePermission('hr.leave.self') leave(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getLeaveRequest(tx, this.access(req), id));
  }
  @Post('hr/leaves/:id/approve') @HttpCode(200) @RequirePermission('hr.leave.approve') approveLeave(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.leave.approve', (tx) => decideLeave(tx, this.access(req), id, 'APPROVED', body), { id });
  }
  @Post('hr/leaves/:id/reject') @HttpCode(200) @RequirePermission('hr.leave.approve') rejectLeave(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.leave.reject', (tx) => decideLeave(tx, this.access(req), id, 'REJECTED', body), { id });
  }
  @Post('hr/leaves/:id/cancel') @HttpCode(200) @RequirePermission('hr.leave.self') cancelLv(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.leave.cancel', (tx) => cancelLeave(tx, this.access(req), id), { id });
  }

  // ---- UC-220 field staff ------------------------------------------------------------------------------------------------------------------------
  @Get('hr/beat-plans') @RequirePermission('hr.field.self') beats(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; employeeId?: string; status?: string }>(q, ['from', 'to', 'employeeId', 'status']);
    return this.read(req, async (tx) => ({
      items: await listBeats(tx, this.access(req), {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.employeeId ? { employeeId: f.employeeId } : {}),
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
      }),
    }));
  }
  @Post('hr/beat-plans') @RequirePermission('hr.field.self') postBeat(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'hr.beat.create', (tx) => createBeat(tx, this.access(req), body));
  }
  @Get('hr/beat-plans/:id') @RequirePermission('hr.field.self') beat(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getBeat(tx, this.access(req), id));
  }
  @Post('hr/beat-plans/:id/cancel') @HttpCode(200) @RequirePermission('hr.field.self') cancelBt(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.beat.cancel', (tx) => cancelBeat(tx, this.access(req), id), { id });
  }
  @Post('hr/beat-plans/mark-missed') @HttpCode(200) @RequirePermission('hr.field.manage') missed(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.beat.mark_missed', (tx) => markMissedBeats(tx));
  }
  @Get('hr/field-visits') @RequirePermission('hr.field.self') visits(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; employeeId?: string; outcome?: string }>(q, ['from', 'to', 'employeeId', 'outcome']);
    return this.read(req, async (tx) => ({
      items: await listVisits(tx, this.access(req), {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.employeeId ? { employeeId: f.employeeId } : {}),
        ...(f.outcome ? { outcome: f.outcome.toUpperCase() } : {}),
      }),
    }));
  }
  @Post('hr/field-visits') @RequirePermission('hr.field.self') postVisit(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.field_visit.create', async (tx) => {
      const r = await recordVisit(tx, this.access(req), body);
      if (!r.replay) res.status(201);
      return r;
    });
  }
  @Get('hr/field-visits/summary') @RequirePermission('hr.field.manage') visitSummary(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; employeeId?: string }>(q, ['from', 'to', 'employeeId']);
    const r = needRange(f);
    return this.read(req, (tx) => plannedVsActual(tx, this.access(req), { ...r, ...(f.employeeId ? { employeeId: f.employeeId } : {}) }));
  }
  @Get('hr/field-visits/:id') @RequirePermission('hr.field.self') visit(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getVisit(tx, this.access(req), id));
  }

  // ---- UC-216 salary structure --------------------------------------------------------------------------------------------------------------------
  @Get('hr/salary-components') @RequirePermission('hr.salary.view') components(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listComponents(tx) }));
  }
  @Post('hr/salary-components') @RequirePermission('hr.salary.manage') postComponent(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'hr.salary_component.create', (tx) => createComponent(tx, body));
  }
  @Patch('hr/salary-components/:id') @RequirePermission('hr.salary.manage') patchComponent(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.salary_component.update', (tx) => updateComponent(tx, id, body), { id });
  }
  @Get('hr/salary-structures') @RequirePermission('hr.salary.view') structures(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listStructures(tx) }));
  }
  @Post('hr/salary-structures') @RequirePermission('hr.salary.manage') postStructure(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'hr.salary_structure.create', (tx) => createStructure(tx, body, this.uid(req)));
  }
  @Get('hr/salary-structures/:id') @RequirePermission('hr.salary.view') structure(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getStructure(tx, id));
  }
  @Put('hr/salary-structures/:id') @RequirePermission('hr.salary.manage') putStructure(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'hr.salary_structure.update', (tx) => updateStructure(tx, id, this.clean(b), v), { id, v });
  }
  @Get('hr/employees/:id/salary') @RequirePermission('hr.salary.view') salary(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await salaryHistory(tx, this.access(req), id) }));
  }
  @Post('hr/employees/:id/salary') @RequirePermission('hr.salary.manage') postSalary(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'hr.employee_salary.assign', (tx) => assignSalary(tx, this.access(req), id, body), { id });
  }

  // ---- UC-221 advances ------------------------------------------------------------------------------------------------------------------------------
  @Get('hr/advances') @RequirePermission('hr.advance.manage') advances(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ employeeId?: string; status?: string }>(q, ['employeeId', 'status']);
    return this.read(req, async (tx) => ({
      items: await listAdvances(tx, this.access(req), {
        ...(f.employeeId ? { employeeId: f.employeeId } : {}),
        ...(f.status ? { status: f.status.toUpperCase() } : {}),
      }),
      summary: await advanceSummary(tx, this.access(req)),
    }));
  }
  @Post('hr/advances') @RequirePermission('hr.advance.manage') postAdvance(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'hr.advance.request', (tx) => requestAdvance(tx, this.access(req), body));
  }
  @Get('hr/advances/:id') @RequirePermission('hr.advance.manage') advance(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getAdvance(tx, this.access(req), id));
  }
  @Post('hr/advances/:id/approve') @HttpCode(200) @RequirePermission('hr.payroll.approve') approveAdv(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.advance.approve', (tx) => approveAdvance(tx, this.access(req), id, body), { id });
  }
  @Post('hr/advances/:id/cancel') @HttpCode(200) @RequirePermission('hr.advance.manage') cancelAdv(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.advance.cancel', (tx) => cancelAdvance(tx, this.access(req), id), { id });
  }
  @Post('hr/advances/:id/repay') @HttpCode(200) @RequirePermission('hr.advance.manage') repayAdv(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.advance.repay', (tx) => repayAdvance(tx, this.access(req), id, body), { id });
  }
  // ---- facts for incentives and performance: read here from sales (M07) and collections (M09), because M12 may not import them ----------------------------------
  private async commissionFacts(tx: Tx, req: AuthedRequest, from: string, to: string): Promise<CommissionFact[]> {
    const sc = req.subject!.branchScope.length > 0 ? [...req.subject!.branchScope] : null;
    const out: CommissionFact[] = [];
    const sales = await tx.query(
      `SELECT e.id::text AS employee_id, i.number, to_char(i.invoice_date,'YYYY-MM-DD') AS d, s.category_id::text AS category_id, sum(l.taxable_value)::text AS amount
         FROM sales.invoice i JOIN hr.employee e ON e.tenant_id = i.tenant_id AND e.user_id = i.finalized_by
         JOIN sales.invoice_line l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id
        WHERE i.status <> 'CANCELLED' AND i.invoice_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR i.branch_id = ANY($3::uuid[]))
        GROUP BY e.id, i.id, i.number, i.invoice_date, s.category_id`,
      [from, to, sc],
    );
    for (const r of sales.rows)
      out.push({ employeeId: r.employee_id, kind: 'SALE', amount: r.amount, date: r.d, docNo: r.number, categoryId: r.category_id ?? null });
    const back = await tx.query(
      `SELECT e.id::text AS employee_id, r.number, to_char(r.return_date,'YYYY-MM-DD') AS d, s.category_id::text AS category_id, sum(rl.taxable)::text AS amount
         FROM sales.sales_return r JOIN sales.invoice i ON i.tenant_id = r.tenant_id AND i.id = r.invoice_id JOIN hr.employee e ON e.tenant_id = i.tenant_id AND e.user_id = i.finalized_by
         JOIN sales.sales_return_line rl ON rl.tenant_id = r.tenant_id AND rl.return_id = r.id JOIN catalogue.sku s ON s.tenant_id = rl.tenant_id AND s.id = rl.sku_id
        WHERE r.return_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR r.branch_id = ANY($3::uuid[]))
        GROUP BY e.id, r.id, r.number, r.return_date, s.category_id`,
      [from, to, sc],
    );
    for (const r of back.rows)
      out.push({ employeeId: r.employee_id, kind: 'RETURN', amount: r.amount, date: r.d, docNo: r.number, categoryId: r.category_id ?? null });
    const rec = await tx.query(
      `SELECT e.id::text AS employee_id, c.number, to_char(c.receipt_date,'YYYY-MM-DD') AS d, c.amount::text AS amount
         FROM credit.receipt c JOIN hr.employee e ON e.tenant_id = c.tenant_id AND e.user_id = c.created_by
        WHERE c.receipt_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR c.branch_id = ANY($3::uuid[]))
          AND NOT EXISTS (SELECT 1 FROM credit.receipt_void v WHERE v.tenant_id = c.tenant_id AND v.receipt_id = c.id)`,
      [from, to, sc],
    );
    for (const r of rec.rows) out.push({ employeeId: r.employee_id, kind: 'COLLECTION', amount: r.amount, date: r.d, docNo: r.number, categoryId: null });
    return out;
  }

  // ---- UC-217 payroll runs ------------------------------------------------------------------------------------------------------------------------
  @Get('hr/payroll-runs') @RequirePermission('hr.payroll.prepare') runs(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ period?: string; status?: string }>(q, ['period', 'status']);
    return this.read(req, async (tx) => ({
      items: await listRuns(tx, this.access(req), { ...(f.period ? { period: f.period } : {}), ...(f.status ? { status: f.status.toUpperCase() } : {}) }),
    }));
  }
  @Post('hr/payroll-runs') @RequirePermission('hr.payroll.prepare') postRun(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'hr.payroll_run.create', (tx) => createRun(tx, this.access(req), body));
  }
  @Get('hr/payroll-runs/:id') @RequirePermission('hr.payroll.prepare') run(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getRun(tx, this.access(req), id));
  }
  @Patch('hr/payroll-runs/:id') @RequirePermission('hr.payroll.prepare') patchRun(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.payroll_run.update', (tx) => updateRun(tx, this.access(req), id, this.clean(obj(body))), { id });
  }
  @Delete('hr/payroll-runs/:id') @HttpCode(200) @RequirePermission('hr.payroll.prepare') removeRun(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.payroll_run.delete', (tx) => deleteRun(tx, this.access(req), id), { id });
  }
  @Post('hr/payroll-runs/:id/calculate') @HttpCode(200) @RequirePermission('hr.payroll.prepare') calc(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.payroll_run.calculate', (tx) => calculateRun(tx, this.access(req), id), { id });
  }
  @Post('hr/payroll-runs/:id/payslips/:slipId/adjust') @HttpCode(200) @RequirePermission('hr.payroll.prepare') adjust(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('slipId') slipId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.payslip.adjust', (tx) => adjustPayslip(tx, this.access(req), id, slipId, body), { id, slipId });
  }
  @Post('hr/payroll-runs/:id/reopen') @HttpCode(200) @RequirePermission('hr.payroll.prepare') reopen(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.payroll_run.reopen', (tx) => reopenRun(tx, this.access(req), id, body), { id });
  }
  @Post('hr/payroll-runs/:id/approve') @HttpCode(200) @RequirePermission('hr.payroll.approve') approveRn(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.payroll_run.approve', (tx) => approveRun(tx, this.access(req), id), { id });
  }
  @Post('hr/payroll-runs/:id/reverse') @HttpCode(200) @RequirePermission('hr.payroll.approve') reverseRn(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.payroll_run.reverse', (tx) => reverseRun(tx, this.access(req), id, body), { id });
  }
  @Get('hr/payroll-runs/:id/register') @RequirePermission('hr.salary.view') runRegister(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ fileName: `payroll-${id}.csv`, content: await runRegisterCsv(tx, this.access(req), id) }));
  }
  @Post('hr/payroll-runs/:id/publish') @HttpCode(200) @RequirePermission('hr.payroll.pay') publish(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.payslip.publish', (tx) => publishRun(tx, this.access(req), id), { id });
  }

  // ---- UC-218 payslips and payments ----------------------------------------------------------------------------------------------------------------
  @Get('hr/payslips') @RequirePermission('hr.payslip.self') payslips(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ period?: string; employeeId?: string; runId?: string }>(q, ['period', 'employeeId', 'runId']);
    return this.read(req, async (tx) => ({
      items: await listPayslips(tx, this.access(req), {
        ...(f.period ? { period: f.period } : {}),
        ...(f.employeeId ? { employeeId: f.employeeId } : {}),
        ...(f.runId ? { runId: f.runId } : {}),
      }),
    }));
  }
  @Get('hr/payslips/:id') @RequirePermission('hr.payslip.self') payslip(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getPayslip(tx, this.access(req), id));
  }
  @Get('hr/payslips/:id/html') @RequirePermission('hr.payslip.self') payslipHtml(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ html: renderPayslipHtml(await getPayslip(tx, this.access(req), id)) }));
  }
  @Get('hr/payslips/:id/access-log') @RequirePermission('hr.salary.view') payslipLog(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await payslipAccessLog(tx, id) }));
  }
  @Get('hr/payments') @RequirePermission('hr.payroll.pay') payments(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ runId?: string; payslipId?: string }>(q, ['runId', 'payslipId']);
    return this.read(req, async (tx) => ({
      items: await listPayments(tx, { ...(f.runId ? { runId: f.runId } : {}), ...(f.payslipId ? { payslipId: f.payslipId } : {}) }),
    }));
  }
  @Post('hr/payslips/:id/payments') @RequirePermission('hr.payroll.pay') postPayment(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'hr.payment.record', (tx) => recordPayment(tx, this.access(req), id, body), { id });
  }
  @Get('hr/payroll-runs/:id/bank-file') @RequirePermission('hr.payroll.pay') bankFile(@Req() req: AuthedRequest, @Param('id') id: string) {
    const c = this.cipher as (HrCipher & { decrypt?(b: Buffer): Buffer }) | null;
    const decrypt = c?.decrypt && this.has(req, 'hr.salary.view') ? (b: Buffer): string => c.decrypt!(b).toString('utf8') : undefined;
    return this.read(req, async (tx) => ({ fileName: `salary-${id}.csv`, ...(await bankFileCsv(tx, this.access(req), id, decrypt)) }));
  }

  // ---- UC-219 incentives -------------------------------------------------------------------------------------------------------------------------
  @Get('hr/incentive-rules') @RequirePermission('hr.incentive.manage') rules(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listRules(tx) }));
  }
  @Post('hr/incentive-rules') @RequirePermission('hr.incentive.manage') postRule(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'hr.incentive_rule.create', (tx) => createRule(tx, body, this.uid(req)));
  }
  @Post('hr/incentive-rules/:id/retire') @HttpCode(200) @RequirePermission('hr.incentive.manage') retire(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'hr.incentive_rule.retire', (tx) => retireRule(tx, id), { id });
  }
  @Get('hr/incentives') @RequirePermission('hr.incentive.manage') incentives(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ period?: string; status?: string }>(q, ['period', 'status']);
    return this.read(req, async (tx) => ({
      items: await listIncentives(tx, this.access(req), { ...(f.period ? { period: f.period } : {}), ...(f.status ? { status: f.status.toUpperCase() } : {}) }),
    }));
  }
  @Post('hr/incentives/calculate') @HttpCode(200) @RequirePermission('hr.incentive.manage') calcIncentives(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const period = typeof b.period === 'string' ? b.period : '';
    const { from, to } = periodRange(period);
    return this.write(req, res, 'hr.incentive.calculate', async (tx) =>
      calculateIncentives(tx, this.access(req), period, await this.commissionFacts(tx, req, from, to), {
        save: b.save === true,
        ...(this.uid(req) ? { userId: this.uid(req)! } : {}),
      }),
    );
  }
  @Post('hr/incentives/approve') @HttpCode(200) @RequirePermission('hr.payroll.approve') approveInc(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    return this.write(req, res, 'hr.incentive.approve', (tx) =>
      approveIncentives(tx, this.access(req), typeof b.period === 'string' ? b.period : '', Array.isArray(b.ids) ? b.ids.map(String) : undefined),
    );
  }

  // ---- UC-222 performance -----------------------------------------------------------------------------------------------------------------------
  @Get('hr/performance') @RequirePermission('hr.performance.view') performance(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; branchId?: string }>(q, ['from', 'to', 'branchId']);
    const r = needRange(f);
    return this.read(req, async (tx) =>
      performanceReport(tx, this.access(req), { ...r, ...(f.branchId ? { branchId: f.branchId } : {}) }, await this.commissionFacts(tx, req, r.from, r.to)),
    );
  }
}
