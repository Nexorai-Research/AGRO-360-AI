import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { classifyDay, eachDay, istClock, minutesBetween, periodRange } from '../domain/hr.ts';
import { assertId, audit, emit, fieldError, notFound, requirePeriod, scopeSql, today } from './common.ts';
import type { HrAccess } from './common.ts';
import { getHrSettings } from './common.ts';
import { activeEmployees, employeeOfUser, getEmployee } from './employees.ts';

// UC-214 attendance. Staff check in and out from mobile or web; the location is stored ONLY at those two events and only when the franchise allows it AND the employee consented (S01-OD-03), otherwise
// the coordinates are dropped and the answer says so. A check-in left open is closed at the franchise's closing time and flagged. Corrections after payroll has used the month need the run reopened.

export interface AttendanceView {
  id: string;
  employeeId: string;
  employeeCode: string;
  employeeName: string;
  date: string;
  checkIn: string | null;
  checkOut: string | null;
  method: string;
  status: string;
  workedMinutes: number | null;
  autoClosed: boolean;
  flag: string | null;
  outsideFence: boolean;
  correctionReason: string | null;
  hasLocation: boolean;
}
const COLS = `a.id::text, a.employee_id::text, e.code, e.name, to_char(a.att_date,'YYYY-MM-DD') AS d, a.check_in, a.check_out, a.method, a.status, a.worked_minutes, a.auto_closed, a.flag,
  a.outside_fence, a.correction_reason, (a.in_lat IS NOT NULL OR a.out_lat IS NOT NULL) AS has_loc`;
const FROM = `FROM hr.attendance a JOIN hr.employee e ON e.tenant_id = a.tenant_id AND e.id = a.employee_id`;
const view = (r: Record<string, unknown>): AttendanceView => ({
  id: r.id as string,
  employeeId: r.employee_id as string,
  employeeCode: r.code as string,
  employeeName: r.name as string,
  date: r.d as string,
  checkIn: r.check_in ? (r.check_in as Date).toISOString() : null,
  checkOut: r.check_out ? (r.check_out as Date).toISOString() : null,
  method: r.method as string,
  status: r.status as string,
  workedMinutes: (r.worked_minutes as number | null) ?? null,
  autoClosed: r.auto_closed as boolean,
  flag: (r.flag as string | null) ?? null,
  outsideFence: r.outside_fence as boolean,
  correctionReason: (r.correction_reason as string | null) ?? null,
  hasLocation: r.has_loc as boolean,
});

function parsePunch(body: unknown) {
  const r = new Reader(body ?? {}, ['lat', 'lng', 'device', 'method']);
  const num = (k: string, lo: number, hi: number): number | undefined => {
    if (!r.has(k)) return undefined;
    const v = r.body[k];
    if (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi) return v;
    r.fail(k, `must be a number from ${lo} to ${hi}`);
    return undefined;
  };
  const lat = num('lat', -90, 90);
  const lng = num('lng', -180, 180);
  if ((lat === undefined) !== (lng === undefined)) r.fail('lat', 'latitude and longitude go together');
  const device = r.str('device', { max: 200, nullable: true });
  const method = r.oneOf('method', ['MOBILE', 'WEB'] as const);
  r.done();
  return { lat, lng, device: device ?? null, method: method ?? 'MOBILE' };
}

/** Coordinates are kept only with the franchise switch AND the employee's consent. */
async function locationFor(
  tx: Tx,
  employeeId: string,
  lat: number | undefined,
  lng: number | undefined,
): Promise<{ lat: number | null; lng: number | null; dropped: boolean }> {
  if (lat === undefined || lng === undefined) return { lat: null, lng: null, dropped: false };
  const s = await getHrSettings(tx);
  const e = await tx.query(`SELECT geo_consent FROM hr.employee WHERE id = $1`, [employeeId]);
  if (s.geoCaptureAllowed && e.rows[0]?.geo_consent === true) return { lat, lng, dropped: false };
  return { lat: null, lng: null, dropped: true };
}

export async function checkIn(tx: Tx, a: HrAccess, body: unknown): Promise<AttendanceView & { locationIgnored: boolean }> {
  const emp = await employeeOfUser(tx, a.userId);
  if (emp.status === 'EXITED') throw new DomainError('EMPLOYEE_EXITED', 'an exited employee cannot check in');
  const p = parsePunch(body);
  const d = await today(tx);
  const loc = await locationFor(tx, emp.id, p.lat, p.lng);
  const have = await tx.query(`SELECT id::text, check_in FROM hr.attendance WHERE employee_id = $1 AND att_date = $2::date`, [emp.id, d]);
  if (have.rows[0]?.check_in) throw new DomainError('ALREADY_CHECKED_IN', 'you have already checked in today');
  const onLeave = await tx.query(`SELECT 1 FROM hr.leave_request WHERE employee_id = $1 AND status = 'APPROVED' AND $2::date BETWEEN from_date AND to_date`, [
    emp.id,
    d,
  ]);
  const id = have.rows[0]?.id ?? uuidv7();
  if (have.rows[0])
    await tx.query(
      `UPDATE hr.attendance SET check_in = now(), method = $2, device = $3, in_lat = $4, in_lng = $5, status = 'PRESENT', flag = NULL, updated_at = now() WHERE id = $1`,
      [id, p.method, p.device, loc.lat, loc.lng],
    );
  else
    await tx.query(
      `INSERT INTO hr.attendance (tenant_id, id, employee_id, att_date, check_in, method, device, in_lat, in_lng, status, flag, created_by)
       VALUES (shared.current_tenant(), $1, $2, $3::date, now(), $4, $5, $6, $7, 'PRESENT', $8, $9)`,
      [id, emp.id, d, p.method, p.device, loc.lat, loc.lng, onLeave.rows[0] ? 'checked in on an approved leave day' : null, a.userId ?? null],
    );
  await emit(tx, 'hr.attendance', id, 'AttendanceRecorded', { employeeId: emp.id, date: d, kind: 'IN' });
  return { ...(await one(tx, id)), locationIgnored: loc.dropped };
}

export async function checkOut(tx: Tx, a: HrAccess, body: unknown): Promise<AttendanceView & { locationIgnored: boolean }> {
  const emp = await employeeOfUser(tx, a.userId);
  const p = parsePunch(body);
  const d = await today(tx);
  const row = await tx.query(`SELECT id::text, check_in, check_out FROM hr.attendance WHERE employee_id = $1 AND att_date = $2::date`, [emp.id, d]);
  if (!row.rows[0]?.check_in) throw new DomainError('NOT_CHECKED_IN', 'you have not checked in today');
  if (row.rows[0].check_out) throw new DomainError('ALREADY_CHECKED_OUT', 'you have already checked out today');
  const s = await getHrSettings(tx);
  const loc = await locationFor(tx, emp.id, p.lat, p.lng);
  const worked = minutesBetween(row.rows[0].check_in as Date, new Date());
  const status = classifyDay(worked, s.halfDayMinutes, s.absentMinutes);
  await tx.query(`UPDATE hr.attendance SET check_out = now(), out_lat = $2, out_lng = $3, worked_minutes = $4, status = $5, updated_at = now() WHERE id = $1`, [
    row.rows[0].id,
    loc.lat,
    loc.lng,
    worked,
    status,
  ]);
  await emit(tx, 'hr.attendance', row.rows[0].id, 'AttendanceRecorded', { employeeId: emp.id, date: d, kind: 'OUT' });
  return { ...(await one(tx, row.rows[0].id)), locationIgnored: loc.dropped };
}

async function one(tx: Tx, id: string): Promise<AttendanceView> {
  const r = await tx.query(`SELECT ${COLS} ${FROM} WHERE a.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('attendance record');
  return view(r.rows[0]);
}

/** Today's record of the signed-in employee (the check-in button needs it). */
export async function myToday(
  tx: Tx,
  a: HrAccess,
): Promise<{ employeeId: string; date: string; record: AttendanceView | null; geoConsent: boolean; geoCaptureAllowed: boolean }> {
  const emp = await employeeOfUser(tx, a.userId);
  const d = await today(tx);
  const r = await tx.query(`SELECT ${COLS} ${FROM} WHERE a.employee_id = $1 AND a.att_date = $2::date`, [emp.id, d]);
  return {
    employeeId: emp.id,
    date: d,
    record: r.rows[0] ? view(r.rows[0]) : null,
    geoConsent: emp.geoConsent,
    geoCaptureAllowed: (await getHrSettings(tx)).geoCaptureAllowed,
  };
}

export async function listAttendance(
  tx: Tx,
  a: HrAccess,
  f: { from?: string; to?: string; employeeId?: string; branchId?: string; status?: string } = {},
): Promise<AttendanceView[]> {
  const sc = scopeSql('e.branch_id', 6, a.scope);
  const r = await tx.query(
    `SELECT ${COLS} ${FROM} WHERE ($1::date IS NULL OR a.att_date >= $1) AND ($2::date IS NULL OR a.att_date <= $2) AND ($3::uuid IS NULL OR a.employee_id = $3)
       AND ($4::uuid IS NULL OR e.branch_id = $4) AND ($5::text IS NULL OR a.status = $5)${sc.sql} ORDER BY a.att_date DESC, e.code LIMIT 1000`,
    [f.from ?? null, f.to ?? null, f.employeeId ?? null, f.branchId ?? null, f.status?.toUpperCase() ?? null, ...sc.params],
  );
  return r.rows.map(view);
}

/** Has a payroll run already used this month for the employee's branch? Then a correction needs the run reopened (S01 rule 2). */
async function monthLocked(tx: Tx, branchId: string, date: string): Promise<string | null> {
  const r = await tx.query(
    `SELECT run_no FROM hr.payroll_run WHERE period = $1 AND status IN ('CALCULATED','APPROVED','PAID') AND (branch_id IS NULL OR branch_id = $2) ORDER BY created_at LIMIT 1`,
    [date.slice(0, 7), branchId],
  );
  return (r.rows[0]?.run_no as string | undefined) ?? null;
}

/** HR marks or corrects a day by hand, with a reason. */
export async function markAttendance(tx: Tx, a: HrAccess, body: unknown): Promise<AttendanceView> {
  const r = new Reader(body, ['employeeId', 'date', 'status', 'checkIn', 'checkOut', 'reason']);
  const employeeId = r.uuid('employeeId', { required: true });
  const date = r.date('date', { required: true });
  const status = r.oneOf('status', ['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE'] as const, true);
  const inT = r.str('checkIn', { min: 5, max: 5, nullable: true, pattern: /^([01][0-9]|2[0-3]):[0-5][0-9]$/, msg: 'must be a time as HH:MM' });
  const outT = r.str('checkOut', { min: 5, max: 5, nullable: true, pattern: /^([01][0-9]|2[0-3]):[0-5][0-9]$/, msg: 'must be a time as HH:MM' });
  const reason = r.str('reason', { min: 3, max: 300, required: true });
  if (inT && outT && outT < inT) r.fail('checkOut', 'is before the check-in');
  r.done();
  const emp = await getEmployee(tx, a, employeeId!);
  const t = await today(tx);
  if (date! > t) throw fieldError('date', 'cannot be in the future');
  if (date! < emp.joinDate || (emp.exitDate && date! > emp.exitDate)) throw fieldError('date', "is outside the employee's service dates");
  const lockedBy = await monthLocked(tx, emp.branchId, date!);
  if (lockedBy)
    throw new DomainError('PAYROLL_RUN_EXISTS', `payroll run ${lockedBy} has used this month; reopen it (with a reason) before correcting attendance`, {
      runNo: lockedBy,
    });
  const ts = (hm: string | null | undefined): string | null => (hm ? `${date}T${hm}:00+05:30` : null);
  const worked = inT && outT ? minutesBetween(new Date(ts(inT)!), new Date(ts(outT)!)) : null;
  const have = await tx.query(`SELECT id::text FROM hr.attendance WHERE employee_id = $1 AND att_date = $2::date`, [employeeId, date]);
  const id = have.rows[0]?.id ?? uuidv7();
  if (have.rows[0])
    await tx.query(
      `UPDATE hr.attendance SET status = $2, check_in = coalesce($3::timestamptz, check_in), check_out = coalesce($4::timestamptz, check_out), worked_minutes = coalesce($5, worked_minutes),
              method = 'MANUAL', corrected_by = $6, correction_reason = $7, auto_closed = false, flag = NULL, updated_at = now() WHERE id = $1`,
      [id, status, ts(inT), ts(outT), worked, a.userId ?? null, reason],
    );
  else
    await tx.query(
      `INSERT INTO hr.attendance (tenant_id, id, employee_id, att_date, check_in, check_out, method, status, worked_minutes, corrected_by, correction_reason, created_by)
       VALUES (shared.current_tenant(), $1, $2, $3::date, $4::timestamptz, $5::timestamptz, 'MANUAL', $6, $7, $8, $9, $8)`,
      [id, employeeId, date, ts(inT), ts(outT), status, worked, a.userId ?? null, reason],
    );
  await audit(tx, 'hr.attendance.mark', 'hr.attendance', id, { employeeId, date, status });
  return one(tx, id);
}

/** The daily sweep: a check-in with no check-out is closed at the franchise's closing time and flagged. Runs for yesterday and earlier, and for today once the closing time has passed. */
export async function closeMissedCheckouts(tx: Tx, now: Date = new Date()): Promise<{ closed: number }> {
  const s = await getHrSettings(tx);
  const { date, hm } = istClock(now);
  const open = await tx.query(
    `SELECT id::text, to_char(att_date,'YYYY-MM-DD') AS d, check_in FROM hr.attendance WHERE check_in IS NOT NULL AND check_out IS NULL AND (att_date < $1::date OR ($1::date = att_date AND $2 >= $3))`,
    [date, hm, s.autoCloseTime],
  );
  let closed = 0;
  for (const x of open.rows) {
    const end = new Date(`${x.d}T${s.autoCloseTime}:00+05:30`);
    const checkIn = x.check_in as Date;
    const out = end > checkIn ? end : checkIn;
    const worked = minutesBetween(checkIn, out);
    await tx.query(
      `UPDATE hr.attendance SET check_out = $2, worked_minutes = $3, status = $4, auto_closed = true, flag = 'no check-out; closed automatically', updated_at = now() WHERE id = $1`,
      [x.id, out, worked, classifyDay(worked, s.halfDayMinutes, s.absentMinutes)],
    );
    closed++;
  }
  if (closed) await audit(tx, 'hr.attendance.auto_close', 'hr.attendance', undefined, { closed });
  return { closed };
}

export interface SheetRow {
  employeeId: string;
  code: string;
  name: string;
  days: Record<string, string>;
  present: number;
  half: number;
  leave: number;
  absent: number;
  weeklyOff: number;
  unmarked: number;
}
/** The monthly register: one row per employee, one status per day (P present, H half day, L leave, A absent, W weekly off, "-" not marked yet). Exportable as CSV. */
export async function attendanceSheet(
  tx: Tx,
  a: HrAccess,
  period: string,
  branchId?: string | null,
): Promise<{ period: string; days: string[]; rows: SheetRow[] }> {
  requirePeriod(period);
  const { from, to } = periodRange(period);
  const days = eachDay(from, to);
  const s = await getHrSettings(tx);
  const emps = (await activeEmployees(tx, a, { branchId: branchId ?? null, onDate: to })).concat(await endedIn(tx, a, from, to, branchId));
  const sc = scopeSql('e.branch_id', 4, a.scope);
  const rec = await tx.query(
    `SELECT a.employee_id::text, to_char(a.att_date,'YYYY-MM-DD') AS d, a.status FROM hr.attendance a JOIN hr.employee e ON e.tenant_id = a.tenant_id AND e.id = a.employee_id
      WHERE a.att_date BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR e.branch_id = $3)${sc.sql}`,
    [from, to, branchId ?? null, ...sc.params],
  );
  const by = new Map<string, Map<string, string>>();
  for (const x of rec.rows) {
    const m = by.get(x.employee_id) ?? new Map<string, string>();
    m.set(x.d, x.status);
    by.set(x.employee_id, m);
  }
  const code: Record<string, string> = { PRESENT: 'P', HALF_DAY: 'H', LEAVE: 'L', ABSENT: 'A' };
  const seen = new Set<string>();
  const rows: SheetRow[] = [];
  for (const e of emps) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    const row: SheetRow = { employeeId: e.id, code: e.code, name: e.name, days: {}, present: 0, half: 0, leave: 0, absent: 0, weeklyOff: 0, unmarked: 0 };
    for (const d of days) {
      if (d < e.joinDate || (e.exitDate && d > e.exitDate)) {
        row.days[d] = '';
        continue;
      }
      const st = by.get(e.id)?.get(d);
      const wd = new Date(`${d}T00:00:00Z`).getUTCDay();
      const off = s.weeklyOff.includes(['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'][wd]!);
      if (st) {
        row.days[d] = code[st]!;
        if (st === 'PRESENT') row.present++;
        else if (st === 'HALF_DAY') row.half++;
        else if (st === 'LEAVE') row.leave++;
        else row.absent++;
      } else if (off) {
        row.days[d] = 'W';
        row.weeklyOff++;
      } else {
        row.days[d] = '-';
        row.unmarked++;
      }
    }
    rows.push(row);
  }
  return { period, days, rows };
}
async function endedIn(
  tx: Tx,
  a: HrAccess,
  from: string,
  to: string,
  branchId?: string | null,
): Promise<{ id: string; code: string; name: string; branchId: string; joinDate: string; exitDate: string | null }[]> {
  const sc = scopeSql('e.branch_id', 4, a.scope);
  const r = await tx.query(
    `SELECT e.id::text, e.code, e.name, e.branch_id::text, to_char(e.join_date,'YYYY-MM-DD') AS jd, to_char(e.exit_date,'YYYY-MM-DD') AS ed FROM hr.employee e
      WHERE e.exit_date BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR e.branch_id = $3)${sc.sql}`,
    [from, to, branchId ?? null, ...sc.params],
  );
  return r.rows.map((x) => ({ id: x.id, code: x.code, name: x.name, branchId: x.branch_id, joinDate: x.jd, exitDate: x.ed ?? null }));
}

export function sheetCsv(s: { days: string[]; rows: SheetRow[] }): string {
  const cell = (v: string | number): string => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
  const head = ['Code', 'Name', ...s.days.map((d) => d.slice(8)), 'Present', 'Half days', 'Leave', 'Absent', 'Weekly off', 'Not marked'];
  const lines = s.rows.map((r) => [r.code, r.name, ...s.days.map((d) => r.days[d] ?? ''), r.present, r.half, r.leave, r.absent, r.weeklyOff, r.unmarked]);
  return [head, ...lines].map((l) => l.map(cell).join(',')).join('\n');
}
export const assertAttendanceId = (id: string): void => assertId(id, 'attendance record');
