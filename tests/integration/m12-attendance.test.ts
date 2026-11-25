import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { attendanceSheet, closeMissedCheckouts, createRun, listAttendance, markAttendance, performanceReport } from '#hr';
import type { HrAccess } from '#hr';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M12 attendance and performance against a real PostgreSQL (UC-214, UC-222): a manual correction needs a reason and keeps who changed it, a missed check-out is closed and flagged,
// the monthly register counts each status, a month used by a payroll run cannot be corrected, and the performance report reads attendance and visits for its period only.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const actor = uuidv7();
const acc = (perms: string[] = ['hr.salary.view', 'hr.payroll.pay']): HrAccess => ({ scope: [], perms, userId: actor });
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, { ...w.ctx, actorId: actor } as RequestContext, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const q = (t: string, v: unknown[] = []) => db.admin.query(t, v);

async function employee(w: World, code: string): Promise<string> {
  const id = uuidv7();
  await q(`INSERT INTO hr.employee (tenant_id, id, code, branch_id, name, join_date) VALUES ($1, $2, $3, $4, $5, '2020-01-01')`, [
    w.tenantId,
    id,
    code,
    w.branchId,
    `Staff ${code}`,
  ]);
  return id;
}

test('a manual correction needs a reason, records who made it, and a second correction replaces the first', async () => {
  const w = await seedWorld(db, { code: 'att1' });
  const e = await employee(w, 'EMP-00001');
  await refused(
    run(w, (tx) => markAttendance(tx, acc(), { employeeId: e, date: '2026-05-04', status: 'PRESENT' })),
    'VALIDATION_FAILED',
  );
  const first = await run(w, (tx) => markAttendance(tx, acc(), { employeeId: e, date: '2026-05-04', status: 'ABSENT', reason: 'did not come' }));
  assert.equal(first.status, 'ABSENT');
  const second = await run(w, (tx) =>
    markAttendance(tx, acc(), { employeeId: e, date: '2026-05-04', status: 'PRESENT', checkIn: '09:00', checkOut: '18:00', reason: 'was on a site visit' }),
  );
  assert.equal(second.status, 'PRESENT');
  const rows = await q(`SELECT corrected_by::text, correction_reason, worked_minutes FROM hr.attendance WHERE employee_id = $1`, [e]);
  assert.equal(rows.rowCount, 1, 'one record per employee per day');
  assert.equal(rows.rows[0].corrected_by, actor);
  assert.equal(rows.rows[0].correction_reason, 'was on a site visit');
  assert.equal(rows.rows[0].worked_minutes, 540);
  await refused(
    run(w, (tx) => markAttendance(tx, acc(), { employeeId: e, date: '2099-01-01', status: 'PRESENT', reason: 'future day' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w, (tx) => markAttendance(tx, acc(), { employeeId: e, date: '2019-12-31', status: 'PRESENT', reason: 'before joining' })),
    'VALIDATION_FAILED',
  );
});

test('a check-in with no check-out is closed at the closing time and flagged by the daily sweep', async () => {
  const w = await seedWorld(db, { code: 'att2' });
  const e = await employee(w, 'EMP-00002');
  await q(
    `INSERT INTO hr.attendance (tenant_id, id, employee_id, att_date, check_in, method, status) VALUES ($1, $2, $3, '2026-05-05', '2026-05-05T09:00:00+05:30', 'WEB', 'PRESENT')`,
    [w.tenantId, uuidv7(), e],
  );
  const r = await run(w, (tx) => closeMissedCheckouts(tx, new Date('2026-05-06T10:00:00+05:30')));
  assert.equal(r.closed, 1);
  const row = (await q(`SELECT auto_closed, flag, check_out IS NOT NULL AS closed FROM hr.attendance WHERE employee_id = $1`, [e])).rows[0];
  assert.equal(row.auto_closed, true);
  assert.equal(row.closed, true);
  assert.match(row.flag, /no check-out/);
  assert.equal((await run(w, (tx) => closeMissedCheckouts(tx, new Date('2026-05-06T10:00:00+05:30')))).closed, 0, 'a second sweep closes nothing');
});

test('the monthly register counts each status per employee and is limited to that month', async () => {
  const w = await seedWorld(db, { code: 'att3' });
  const e = await employee(w, 'EMP-00003');
  for (const [d, s] of [
    ['2026-05-04', 'PRESENT'],
    ['2026-05-05', 'PRESENT'],
    ['2026-05-06', 'HALF_DAY'],
    ['2026-05-07', 'ABSENT'],
    ['2026-05-08', 'LEAVE'],
    ['2026-06-02', 'PRESENT'],
  ] as const)
    await run(w, (tx) => markAttendance(tx, acc(), { employeeId: e, date: d, status: s, reason: 'register test' }));
  const sheet = await run(w, (tx) => attendanceSheet(tx, acc(), '2026-05'));
  const row = sheet.rows.find((r) => r.employeeId === e)!;
  assert.equal(row.present, 2);
  assert.equal(row.half, 1);
  assert.equal(row.absent, 1);
  assert.equal(row.leave, 1);
  assert.equal(sheet.days.length, 31);
  const may = await run(w, (tx) => listAttendance(tx, acc(), { from: '2026-05-01', to: '2026-05-31', employeeId: e }));
  assert.equal(may.length, 5);
});

test('a month used by a payroll run cannot be corrected until the run is reopened', async () => {
  const w = await seedWorld(db, { code: 'att4' });
  const e = await employee(w, 'EMP-00004');
  await run(w, (tx) => createRun(tx, acc(), { period: '2026-04' }));
  await q(`UPDATE hr.payroll_run SET status = 'CALCULATED' WHERE tenant_id = $1`, [w.tenantId]);
  await refused(
    run(w, (tx) => markAttendance(tx, acc(), { employeeId: e, date: '2026-04-10', status: 'PRESENT', reason: 'late correction' })),
    'PAYROLL_RUN_EXISTS',
  );
});

test('the performance report counts days present and visits for the period only, per employee, and another franchise sees nothing', async () => {
  const w = await seedWorld(db, { code: 'att5' });
  const other = await seedWorld(db, { code: 'att6' });
  const e = await employee(w, 'EMP-00005');
  await employee(other, 'EMP-00091');
  for (const d of ['2026-05-04', '2026-05-05', '2026-05-06'])
    await run(w, (tx) => markAttendance(tx, acc(), { employeeId: e, date: d, status: 'PRESENT', reason: 'perf test' }));
  await run(w, (tx) => markAttendance(tx, acc(), { employeeId: e, date: '2026-06-02', status: 'PRESENT', reason: 'outside the period' }));
  const rep = await run(w, (tx) => performanceReport(tx, acc(), { from: '2026-05-01', to: '2026-05-31' }, []));
  assert.equal(rep.rows.length, 1, 'only this franchise');
  assert.equal(rep.rows[0]!.code, 'EMP-00005');
  assert.equal(rep.rows[0]!.presentDays, '3');
  await refused(
    run(w, (tx) => performanceReport(tx, acc(), { from: 'May', to: '2026-05-31' }, [])),
    'VALIDATION_FAILED',
  );
});

test('for one day the performance report counts that day only: its presence and the incentive earned on the documents dated that day; a whole month keeps the month figure', async () => {
  const w = await seedWorld(db, { code: 'att7' });
  const e = await employee(w, 'EMP-00007');
  await run(w, (tx) => markAttendance(tx, acc(), { employeeId: e, date: '2026-05-04', status: 'PRESENT', reason: 'day test' }));
  await run(w, (tx) => markAttendance(tx, acc(), { employeeId: e, date: '2026-05-05', status: 'HALF_DAY', reason: 'day test' }));
  const rule = uuidv7();
  await q(
    `INSERT INTO hr.incentive_rule (tenant_id, id, code, name, basis, rate_pct, effective_from) VALUES ($1, $2, 'DAYRULE', 'Day rule', 'SALES', 10, '2026-01-01')`,
    [w.tenantId, rule],
  );
  // sales of 1000 on the 4th and 500 on the 5th, a return of 200 on the 5th: net 1300 at 10 % = 130 for the month
  const detail = JSON.stringify([
    { docNo: 'INV-1', kind: 'SALE', date: '2026-05-04', amount: '1000' },
    { docNo: 'INV-2', kind: 'SALE', date: '2026-05-05', amount: '500' },
    { docNo: 'RET-1', kind: 'RETURN', date: '2026-05-05', amount: '200' },
  ]);
  await q(
    `INSERT INTO hr.incentive_calc (tenant_id, id, period, employee_id, rule_id, base_amount, returns_amount, net_base, rate_pct, amount, detail, status)
     VALUES ($1, $2, '2026-05', $3, $4, 1500, 200, 1300, 10, 130, $5::jsonb, 'APPROVED')`,
    [w.tenantId, uuidv7(), e, rule, detail],
  );
  const day = (d: string) => run(w, (tx) => performanceReport(tx, acc(), { from: d, to: d }, []));
  const d4 = (await day('2026-05-04')).rows[0]!;
  assert.equal(d4.presentDays, '1');
  assert.equal(d4.incentive, '100.00', 'only the invoice dated that day');
  const d5 = (await day('2026-05-05')).rows[0]!;
  assert.equal(d5.presentDays, '0.5');
  assert.equal(d5.incentive, '30.00', 'sale less the return of that day');
  const d6 = (await day('2026-05-06')).rows[0]!;
  assert.equal(d6.presentDays, '0');
  assert.equal(d6.incentive, '0.00', 'a day with no documents earns nothing');
  const month = (await run(w, (tx) => performanceReport(tx, acc(), { from: '2026-05-01', to: '2026-05-31' }, []))).rows[0]!;
  assert.equal(month.incentive, '130.00', 'the whole month keeps the month figure');
});
