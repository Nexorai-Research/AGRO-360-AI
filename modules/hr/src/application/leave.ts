import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { eachDay, leaveDays, rangesOverlap, weekdayOf } from '../domain/hr.ts';
import { assertId, audit, can, emit, fieldError, nextNo, notFound, scopeSql, staleVersion } from './common.ts';
import type { HrAccess } from './common.ts';
import { getHrSettings } from './common.ts';
import { employeeOfUser, getEmployee } from './employees.ts';

// UC-215 leave. HR defines leave types and yearly quotas; staff apply; a DIFFERENT person (manager of the branch or HR) approves. Leaves never overlap. A paid leave beyond the balance becomes unpaid
// leave when the franchise allows it (payroll deducts those days), otherwise it is refused. Approval marks the days LEAVE in the attendance register and uses the balance; a cancel gives both back.

export interface LeaveTypeView {
  id: string;
  code: string;
  name: string;
  yearlyQuota: string;
  paid: boolean;
  carryForward: boolean;
  active: boolean;
}
const tview = (r: Record<string, unknown>): LeaveTypeView => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  yearlyQuota: r.yearly_quota as string,
  paid: r.paid as boolean,
  carryForward: r.carry_forward as boolean,
  active: r.active as boolean,
});
const T_COLS = `id::text, code, name, yearly_quota::text, paid, carry_forward, active`;
export async function listLeaveTypes(tx: Tx): Promise<LeaveTypeView[]> {
  return (await tx.query(`SELECT ${T_COLS} FROM hr.leave_type ORDER BY code`)).rows.map(tview);
}
export async function createLeaveType(tx: Tx, body: unknown): Promise<LeaveTypeView> {
  const r = new Reader(body, ['code', 'name', 'yearlyQuota', 'paid', 'carryForward']);
  const code = r.str('code', {
    min: 2,
    max: 20,
    required: true,
    upper: true,
    pattern: /^[A-Z0-9_]{2,20}$/,
    msg: 'capital letters, digits and underscore only',
  });
  const name = r.str('name', { min: 2, max: 80, required: true });
  const quota = r.decimal('yearlyQuota', { dp: 2, max: '366' });
  const paid = r.bool('paid');
  const carry = r.bool('carryForward');
  r.done();
  const dup = await tx.query(`SELECT 1 FROM hr.leave_type WHERE code = $1`, [code]);
  if (dup.rows[0]) throw new DomainError('DUPLICATE', `leave type ${code} already exists`);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO hr.leave_type (tenant_id, id, code, name, yearly_quota, paid, carry_forward) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5, $6)`,
    [id, code, name, quota ?? '0', paid ?? true, carry ?? false],
  );
  await audit(tx, 'hr.leave_type.create', 'hr.leave_type', id, { code });
  return tview((await tx.query(`SELECT ${T_COLS} FROM hr.leave_type WHERE id = $1`, [id])).rows[0]!);
}
/** A change of the quota applies from the next balance created; balances already opened keep their quota (adjust them with the balance call). */
export async function updateLeaveType(tx: Tx, id: string, body: unknown): Promise<LeaveTypeView> {
  assertId(id, 'leave type');
  const r = new Reader(body, ['name', 'yearlyQuota', 'paid', 'carryForward', 'active']);
  const name = r.str('name', { min: 2, max: 80 });
  const quota = r.decimal('yearlyQuota', { dp: 2, max: '366' });
  const paid = r.bool('paid');
  const carry = r.bool('carryForward');
  const active = r.bool('active');
  r.done();
  const u = await tx.query(
    `UPDATE hr.leave_type SET name = coalesce($2, name), yearly_quota = coalesce($3::numeric, yearly_quota), paid = coalesce($4, paid), carry_forward = coalesce($5, carry_forward), active = coalesce($6, active)
      WHERE id = $1 RETURNING ${T_COLS}`,
    [id, name ?? null, quota ?? null, paid ?? null, carry ?? null, active ?? null],
  );
  if (!u.rows[0]) throw notFound('leave type');
  await audit(tx, 'hr.leave_type.update', 'hr.leave_type', id);
  return tview(u.rows[0]);
}

// ---- balances -----------------------------------------------------------------------------------------------------------------------------------
export interface BalanceView {
  leaveTypeId: string;
  code: string;
  name: string;
  paid: boolean;
  year: number;
  quota: string;
  used: string;
  remaining: string;
}
async function ensureBalance(tx: Tx, employeeId: string, typeId: string, year: number): Promise<{ quota: number; used: number }> {
  await tx.query(
    `INSERT INTO hr.leave_balance (tenant_id, employee_id, leave_type_id, year, quota) SELECT shared.current_tenant(), $1, t.id, $3, t.yearly_quota FROM hr.leave_type t WHERE t.id = $2
     ON CONFLICT DO NOTHING`,
    [employeeId, typeId, year],
  );
  const r = await tx.query(
    `SELECT quota::float8 AS quota, used::float8 AS used FROM hr.leave_balance WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3`,
    [employeeId, typeId, year],
  );
  if (!r.rows[0]) throw notFound('leave type');
  return { quota: r.rows[0].quota, used: r.rows[0].used };
}
export async function leaveBalances(tx: Tx, a: HrAccess, employeeId: string, year: number): Promise<BalanceView[]> {
  const emp = await getEmployee(tx, a, employeeId);
  const types = (await listLeaveTypes(tx)).filter((t) => t.active);
  const out: BalanceView[] = [];
  for (const t of types) {
    const b = await ensureBalance(tx, emp.id, t.id, year);
    out.push({
      leaveTypeId: t.id,
      code: t.code,
      name: t.name,
      paid: t.paid,
      year,
      quota: b.quota.toFixed(2),
      used: b.used.toFixed(2),
      remaining: (b.quota - b.used).toFixed(2),
    });
  }
  return out;
}
export async function myBalances(tx: Tx, a: HrAccess, year: number): Promise<BalanceView[]> {
  const emp = await employeeOfUser(tx, a.userId);
  return leaveBalances(tx, { ...a, scope: [] }, emp.id, year);
}
/** HR sets an employee's quota for a year (opening balance, carry-forward, a grant). */
export async function setBalanceQuota(tx: Tx, a: HrAccess, employeeId: string, leaveTypeId: string, year: number, quota: string): Promise<BalanceView[]> {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(quota)) throw fieldError('quota', 'must be a number of days, e.g. 12 or 7.5');
  const emp = await getEmployee(tx, a, employeeId);
  await ensureBalance(tx, emp.id, leaveTypeId, year);
  const u = await tx.query(
    `UPDATE hr.leave_balance SET quota = $4::numeric, updated_at = now() WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3 AND used <= $4::numeric RETURNING 1`,
    [emp.id, leaveTypeId, year, quota],
  );
  if (!u.rows[0]) throw fieldError('quota', 'is less than the days already used');
  await audit(tx, 'hr.leave_balance.set', 'hr.leave_balance', emp.id, { leaveTypeId, year, quota });
  return leaveBalances(tx, a, employeeId, year);
}

// ---- requests -----------------------------------------------------------------------------------------------------------------------------------
export interface LeaveRequestView {
  id: string;
  requestNo: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  branchId: string;
  leaveTypeId: string;
  leaveType: string;
  fromDate: string;
  toDate: string;
  halfDay: boolean;
  days: string;
  unpaidDays: string;
  reason: string | null;
  status: string;
  decisionNote: string | null;
  requestedBy: string | null;
  decidedBy: string | null;
}
const R_COLS = `r.id::text, r.request_no, r.employee_id::text, e.code, e.name, e.branch_id::text, r.leave_type_id::text, t.name AS type_name, to_char(r.from_date,'YYYY-MM-DD') AS f, to_char(r.to_date,'YYYY-MM-DD') AS t,
  r.half_day, r.days::text, r.unpaid_days::text, r.reason, r.status, r.decision_note, r.requested_by::text, r.decided_by::text`;
const R_FROM = `FROM hr.leave_request r JOIN hr.employee e ON e.tenant_id = r.tenant_id AND e.id = r.employee_id JOIN hr.leave_type t ON t.tenant_id = r.tenant_id AND t.id = r.leave_type_id`;
const rview = (r: Record<string, unknown>): LeaveRequestView => ({
  id: r.id as string,
  requestNo: r.request_no as string,
  employeeId: r.employee_id as string,
  employeeCode: r.code as string,
  employeeName: r.name as string,
  branchId: r.branch_id as string,
  leaveTypeId: r.leave_type_id as string,
  leaveType: r.type_name as string,
  fromDate: r.f as string,
  toDate: r.t as string,
  halfDay: r.half_day as boolean,
  days: r.days as string,
  unpaidDays: r.unpaid_days as string,
  reason: (r.reason as string | null) ?? null,
  status: r.status as string,
  decisionNote: (r.decision_note as string | null) ?? null,
  requestedBy: (r.requested_by as string | null) ?? null,
  decidedBy: (r.decided_by as string | null) ?? null,
});

export async function listLeaveRequests(
  tx: Tx,
  a: HrAccess,
  f: { status?: string; employeeId?: string; from?: string; to?: string; mine?: boolean } = {},
): Promise<LeaveRequestView[]> {
  const sc = scopeSql('e.branch_id', 6, a.scope);
  let emp = f.employeeId ?? null;
  if (f.mine) emp = (await employeeOfUser(tx, a.userId)).id;
  const r = await tx.query(
    `SELECT ${R_COLS} ${R_FROM} WHERE ($1::text IS NULL OR r.status = $1) AND ($2::uuid IS NULL OR r.employee_id = $2) AND ($3::date IS NULL OR r.to_date >= $3) AND ($4::date IS NULL OR r.from_date <= $4)
       AND ($5::boolean OR true)${sc.sql} ORDER BY r.from_date DESC, r.request_no DESC LIMIT 500`,
    [f.status?.toUpperCase() ?? null, emp, f.from ?? null, f.to ?? null, !!f.mine, ...sc.params],
  );
  return r.rows.map(rview);
}
export async function getLeaveRequest(tx: Tx, a: HrAccess, id: string): Promise<LeaveRequestView> {
  assertId(id, 'leave request');
  const r = await tx.query(`SELECT ${R_COLS} ${R_FROM} WHERE r.id = $1`, [id]);
  if (!r.rows[0] || (a.scope.length > 0 && !a.scope.includes(r.rows[0].branch_id as string))) throw notFound('leave request');
  return rview(r.rows[0]);
}

/**
 * Apply for leave. Staff apply for themselves; HR (hr.employee.manage) may name an employee. The range must not overlap another submitted or approved leave of the same person.
 */
export async function applyLeave(tx: Tx, a: HrAccess, body: unknown): Promise<LeaveRequestView> {
  const r = new Reader(body, ['employeeId', 'leaveTypeId', 'fromDate', 'toDate', 'halfDay', 'reason']);
  const employeeId = r.uuid('employeeId');
  const typeId = r.uuid('leaveTypeId', { required: true });
  const from = r.date('fromDate', { required: true });
  const to = r.date('toDate', { required: true });
  const half = r.bool('halfDay') ?? false;
  const reason = r.str('reason', { max: 500, nullable: true });
  if (from && to && to < from) r.fail('toDate', 'is before the from date');
  if (from && to && from.slice(0, 4) !== to.slice(0, 4)) r.fail('toDate', 'must be in the same calendar year; apply separately for each year');
  if (half && from && to && from !== to) r.fail('halfDay', 'a half day is a single date');
  r.done();
  const emp = employeeId && can(a, 'hr.employee.manage') ? await getEmployee(tx, a, employeeId) : await employeeOfUser(tx, a.userId);
  if (employeeId && !can(a, 'hr.employee.manage') && emp.id !== employeeId) throw new DomainError('FORBIDDEN', 'you can apply only for yourself');
  if (emp.status === 'EXITED') throw new DomainError('EMPLOYEE_EXITED', 'an exited employee cannot apply for leave');
  if (from! < emp.joinDate) throw fieldError('fromDate', 'is before the joining date');
  const type = (await tx.query(`SELECT paid, active FROM hr.leave_type WHERE id = $1`, [typeId])).rows[0];
  if (!type || !type.active) throw fieldError('leaveTypeId', 'leave type not found or not active');
  const s = await getHrSettings(tx);
  const days = leaveDays(from!, to!, half, s.weeklyOff);
  if (days <= 0) throw fieldError('fromDate', 'every day in the range is a weekly off; there is nothing to apply for');
  const clash = await tx.query(
    `SELECT request_no, to_char(from_date,'YYYY-MM-DD') AS f, to_char(to_date,'YYYY-MM-DD') AS t FROM hr.leave_request WHERE employee_id = $1 AND status IN ('SUBMITTED','APPROVED') AND from_date <= $3::date AND to_date >= $2::date`,
    [emp.id, from, to],
  );
  for (const c of clash.rows)
    if (rangesOverlap(from!, to!, c.f, c.t))
      throw new DomainError('LEAVE_OVERLAP', `this overlaps leave ${c.request_no} (${c.f} to ${c.t})`, { requestNo: c.request_no });
  let unpaid = 0;
  if (!type.paid) unpaid = days;
  else {
    const b = await ensureBalance(tx, emp.id, typeId!, Number(from!.slice(0, 4)));
    const pending = await tx.query(
      `SELECT coalesce(sum(days - unpaid_days), 0)::float8 AS d FROM hr.leave_request WHERE employee_id = $1 AND leave_type_id = $2 AND status = 'SUBMITTED' AND extract(year FROM from_date) = $3`,
      [emp.id, typeId, Number(from!.slice(0, 4))],
    );
    const remaining = b.quota - b.used - (pending.rows[0]!.d as number);
    if (days > remaining) {
      if (!s.unpaidLeaveAllowed)
        throw new DomainError(
          'INSUFFICIENT_BALANCE',
          `only ${Math.max(remaining, 0).toFixed(2)} day(s) left of this leave type and unpaid leave is not allowed`,
          { remaining },
        );
      unpaid = Math.round((days - Math.max(remaining, 0)) * 100) / 100;
    }
  }
  const id = uuidv7();
  const no = await nextNo(tx, 'LEAVE', 'LV');
  await tx.query(
    `INSERT INTO hr.leave_request (tenant_id, id, request_no, employee_id, leave_type_id, from_date, to_date, half_day, days, reason, status, unpaid_days, requested_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::date, $6::date, $7, $8, $9, 'SUBMITTED', $10, $11)`,
    [id, no, emp.id, typeId, from, to, half, days, reason ?? null, unpaid, a.userId ?? null],
  );
  await audit(tx, 'hr.leave.apply', 'hr.leave_request', id, { requestNo: no, days, unpaid });
  return getLeaveRequest(tx, a, id);
}

/** Approver may not be the person who asked (service and database); a manager is limited to their branches. */
export async function decideLeave(tx: Tx, a: HrAccess, id: string, decision: 'APPROVED' | 'REJECTED', body: unknown): Promise<LeaveRequestView> {
  const cur = await getLeaveRequest(tx, a, id);
  const r = new Reader(body ?? {}, ['note']);
  const note = r.str('note', { max: 300, nullable: true, ...(decision === 'REJECTED' ? { min: 3, required: true } : {}) });
  r.done();
  if (cur.status !== 'SUBMITTED') throw new DomainError('INVALID_STATE', `the request is ${cur.status.toLowerCase()}`);
  if (a.userId && cur.requestedBy === a.userId) throw new DomainError('SELF_APPROVAL', 'you cannot decide your own leave request');
  const emp = await tx.query(`SELECT user_id::text FROM hr.employee WHERE id = $1`, [cur.employeeId]);
  if (a.userId && emp.rows[0]?.user_id === a.userId) throw new DomainError('SELF_APPROVAL', 'you cannot decide your own leave request');
  if (decision === 'APPROVED') {
    const s = await getHrSettings(tx);
    const locked = await tx.query(
      `SELECT run_no FROM hr.payroll_run WHERE period = ANY($1::text[]) AND status IN ('CALCULATED','APPROVED','PAID') AND (branch_id IS NULL OR branch_id = $2) LIMIT 1`,
      [[...new Set(eachDay(cur.fromDate, cur.toDate).map((d) => d.slice(0, 7)))], cur.branchId],
    );
    if (locked.rows[0])
      throw new DomainError('PAYROLL_RUN_EXISTS', `payroll run ${locked.rows[0].run_no} has used this month; reopen it before approving leave in it`, {
        runNo: locked.rows[0].run_no,
      });
    const paid = (await tx.query(`SELECT paid FROM hr.leave_type WHERE id = $1`, [cur.leaveTypeId])).rows[0]?.paid as boolean;
    const usedDays = Number(cur.days) - Number(cur.unpaidDays);
    if (paid && usedDays > 0) {
      const year = Number(cur.fromDate.slice(0, 4));
      const b = await ensureBalance(tx, cur.employeeId, cur.leaveTypeId, year);
      if (b.used + usedDays > b.quota + 1e-9)
        throw new DomainError('INSUFFICIENT_BALANCE', 'the balance no longer covers this leave; reject it or ask for unpaid leave');
      await tx.query(`UPDATE hr.leave_balance SET used = used + $4::numeric, updated_at = now() WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3`, [
        cur.employeeId,
        cur.leaveTypeId,
        year,
        usedDays,
      ]);
    }
    for (const d of eachDay(cur.fromDate, cur.toDate)) {
      if (s.weeklyOff.includes(weekdayOf(d))) continue;
      await tx.query(
        `INSERT INTO hr.attendance (tenant_id, id, employee_id, att_date, method, status, flag, created_by) VALUES (shared.current_tenant(), $1, $2, $3::date, 'MANUAL', 'LEAVE', $4, $5)
         ON CONFLICT (tenant_id, employee_id, att_date) DO UPDATE SET status = 'LEAVE', flag = $4, updated_at = now() WHERE hr.attendance.check_in IS NULL`,
        [uuidv7(), cur.employeeId, d, `leave ${cur.requestNo}`, a.userId ?? null],
      );
    }
  }
  const u = await tx.query(
    `UPDATE hr.leave_request SET status = $2, decided_by = $3, decided_at = now(), decision_note = $4 WHERE id = $1 AND status = 'SUBMITTED' RETURNING id`,
    [id, decision, a.userId ?? null, note ?? null],
  );
  if (!u.rows[0]) throw staleVersion(0);
  await audit(tx, decision === 'APPROVED' ? 'hr.leave.approve' : 'hr.leave.reject', 'hr.leave_request', id, { requestNo: cur.requestNo });
  if (decision === 'APPROVED') await emit(tx, 'hr.leave_request', id, 'LeaveApproved', { employeeId: cur.employeeId, from: cur.fromDate, to: cur.toDate });
  return getLeaveRequest(tx, a, id);
}

/** The requester (or HR) withdraws a request. An approved leave gives its balance back and clears the LEAVE days it marked (days with a real check-in are left alone). */
export async function cancelLeave(tx: Tx, a: HrAccess, id: string): Promise<LeaveRequestView> {
  const cur = await getLeaveRequest(tx, a, id);
  if (!['SUBMITTED', 'APPROVED'].includes(cur.status)) throw new DomainError('INVALID_STATE', `the request is ${cur.status.toLowerCase()}`);
  if (!can(a, 'hr.employee.manage') && cur.requestedBy !== a.userId)
    throw new DomainError('FORBIDDEN', 'only the person who applied, or HR, can cancel a leave');
  if (cur.status === 'APPROVED') {
    const locked = await tx.query(
      `SELECT run_no FROM hr.payroll_run WHERE period = ANY($1::text[]) AND status IN ('CALCULATED','APPROVED','PAID') AND (branch_id IS NULL OR branch_id = $2) LIMIT 1`,
      [[...new Set(eachDay(cur.fromDate, cur.toDate).map((d) => d.slice(0, 7)))], cur.branchId],
    );
    if (locked.rows[0])
      throw new DomainError('PAYROLL_RUN_EXISTS', `payroll run ${locked.rows[0].run_no} has used this month; reopen it before cancelling leave in it`, {
        runNo: locked.rows[0].run_no,
      });
    const usedDays = Number(cur.days) - Number(cur.unpaidDays);
    const paid = (await tx.query(`SELECT paid FROM hr.leave_type WHERE id = $1`, [cur.leaveTypeId])).rows[0]?.paid as boolean;
    if (paid && usedDays > 0)
      await tx.query(
        `UPDATE hr.leave_balance SET used = greatest(used - $4::numeric, 0), updated_at = now() WHERE employee_id = $1 AND leave_type_id = $2 AND year = $3`,
        [cur.employeeId, cur.leaveTypeId, Number(cur.fromDate.slice(0, 4)), usedDays],
      );
    await tx.query(
      `DELETE FROM hr.attendance WHERE employee_id = $1 AND att_date BETWEEN $2::date AND $3::date AND status = 'LEAVE' AND check_in IS NULL AND flag = $4`,
      [cur.employeeId, cur.fromDate, cur.toDate, `leave ${cur.requestNo}`],
    );
  }
  await tx.query(`UPDATE hr.leave_request SET status = 'CANCELLED', decided_at = now() WHERE id = $1`, [id]);
  await audit(tx, 'hr.leave.cancel', 'hr.leave_request', id, { requestNo: cur.requestNo });
  return getLeaveRequest(tx, a, id);
}

/** Unpaid leave days of an employee inside a month, for payroll (UC-215 acceptance: "payroll reads unpaid leave"). */
export async function unpaidLeaveDays(tx: Tx, employeeId: string, from: string, to: string): Promise<number> {
  const r = await tx.query(
    `SELECT from_date::text AS f, to_date::text AS t, days::float8 AS days, unpaid_days::float8 AS unpaid, half_day FROM hr.leave_request WHERE employee_id = $1 AND status = 'APPROVED' AND from_date <= $3::date AND to_date >= $2::date`,
    [employeeId, from, to],
  );
  const s = await getHrSettings(tx);
  let total = 0;
  for (const x of r.rows) {
    if (x.unpaid <= 0) continue;
    // leaves are applied inside one year but may straddle months: the unpaid days sit at the END of the range, so count the days of the range that fall in the month
    const all = eachDay(x.f.slice(0, 10), x.t.slice(0, 10)).filter((d) => !s.weeklyOff.includes(weekdayOf(d)));
    const unpaidSet = all.slice(Math.max(0, all.length - Math.ceil(x.unpaid)));
    const inMonth = unpaidSet.filter((d) => d >= from && d <= to).length;
    total += x.half_day ? x.unpaid : Math.min(inMonth, x.unpaid);
  }
  return Math.round(total * 100) / 100;
}
