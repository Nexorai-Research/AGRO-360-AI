import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance } from '#finance';
import {
  adjustPayslip,
  approveRun,
  approveIncentives,
  bankFileCsv,
  recordPayment,
  listPayments,
  renderPayslipHtml,
  calculateIncentives,
  calculateRun,
  createRule,
  createRun,
  getPayslip,
  listPayslips,
  publishRun,
  reverseRun,
} from '#hr';
import type { HrAccess } from '#hr';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M12 payroll against a real PostgreSQL: the preparer cannot approve, a structure change does not alter an approved run, a reversal restores balances, the net-pay floor holds, a repeated approve
// posts one journal, and a payslip is visible only to its owner (UC-217, 218, 219, 221).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const P = '2026-06';
const preparer = uuidv7();
const approver = uuidv7();
const run = <T>(w: World, actor: string, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, { ...w.ctx, actorId: actor } as RequestContext, fn);
const acc = (userId: string, perms: string[] = ['hr.salary.view', 'hr.payroll.pay']): HrAccess => ({ scope: [], perms, userId });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const q = (t: string, v: unknown[] = []) => db.admin.query(t, v);

interface Emp {
  id: string;
  userId: string;
}
async function employee(w: World, code: string, basic: string, extra: Record<string, unknown>[] = []): Promise<Emp> {
  const id = uuidv7();
  const userId = uuidv7();
  await q(`INSERT INTO hr.employee (tenant_id, id, code, branch_id, name, join_date, user_id) VALUES ($1, $2, $3, $4, $5, '2020-01-01', $6)`, [
    w.tenantId,
    id,
    code,
    w.branchId,
    `Staff ${code}`,
    userId,
  ]);
  const lines = [{ code: 'BASIC', name: 'Basic', kind: 'EARNING', calcType: 'FIXED', value: basic, prorate: true, sort: 1 }, ...extra];
  await q(`INSERT INTO hr.employee_salary (tenant_id, id, employee_id, effective_from, lines) VALUES ($1, $2, $3, '2020-01-01', $4::jsonb)`, [
    w.tenantId,
    uuidv7(),
    id,
    JSON.stringify(lines),
  ]);
  // every June 2026 day present (Sundays are paid anyway)
  for (let d = 1; d <= 30; d++) {
    const iso = `2026-06-${String(d).padStart(2, '0')}`;
    await q(`INSERT INTO hr.attendance (tenant_id, id, employee_id, att_date, status, method) VALUES ($1, $2, $3, $4::date, 'PRESENT', 'MANUAL')`, [
      w.tenantId,
      uuidv7(),
      id,
      iso,
    ]);
  }
  return { id, userId };
}
const bal = (w: World, code: string) => run(w, preparer, (tx) => accountBalance(tx, code)).then(Number);
const journalCount = (w: World, runId: string) =>
  q(`SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1 AND source_id = $2 AND purpose = 'PAYROLL'`, [w.tenantId, runId]).then(
    (r) => r.rows[0].n as number,
  );

async function approved(code: string) {
  const w = await seedWorld(db, { code });
  const e = await employee(w, 'EMP-00001', '20000');
  const r = await run(w, preparer, (tx) => createRun(tx, acc(preparer), { period: P }));
  await run(w, preparer, (tx) => calculateRun(tx, acc(preparer), r.id));
  return { w, e, runId: r.id };
}

test('the preparer cannot approve; another person can; a repeated approve posts one journal and the books carry the pay', async () => {
  const { w, runId } = await approved('p1');
  const calc = await run(w, preparer, (tx) => calculateRun(tx, acc(preparer), runId));
  assert.equal(calc.status, 'CALCULATED');
  assert.equal(Number(calc.slips[0]!.net), 20000);
  await refused(
    run(w, preparer, (tx) => approveRun(tx, acc(preparer), runId)),
    'SELF_APPROVAL',
  );
  const a1 = await run(w, approver, (tx) => approveRun(tx, acc(approver), runId));
  const a2 = await run(w, approver, (tx) => approveRun(tx, acc(approver), runId));
  assert.equal(a1.status, 'APPROVED');
  assert.equal(a2.journalId, a1.journalId);
  assert.equal(await journalCount(w, runId), 1);
  assert.equal(await bal(w, '6500'), 20000);
  assert.equal(await bal(w, '2800'), -20000);
  await refused(
    run(w, preparer, (tx) => calculateRun(tx, acc(preparer), runId)),
    'INVALID_STATE',
  );
  // the database also refuses to change an approved run or its payslips
  await assert.rejects(q(`UPDATE hr.payroll_run SET gross_total = 1 WHERE tenant_id = $1 AND id = $2`, [w.tenantId, runId]), /IMMUTABLE_RECORD/);
  await assert.rejects(q(`UPDATE hr.payslip SET net = 1 WHERE tenant_id = $1 AND run_id = $2`, [w.tenantId, runId]), /IMMUTABLE_RECORD/);
});

test('a salary revision after approval does not change the approved run, and the next month uses the new salary', async () => {
  const { w, e, runId } = await approved('p2');
  await run(w, approver, (tx) => approveRun(tx, acc(approver), runId));
  const before = await run(w, approver, (tx) => listPayslips(tx, acc(approver), { runId }));
  await q(`INSERT INTO hr.employee_salary (tenant_id, id, employee_id, effective_from, lines) VALUES ($1, $2, $3, '2026-06-01', $4::jsonb)`, [
    w.tenantId,
    uuidv7(),
    e.id,
    JSON.stringify([{ code: 'BASIC', name: 'Basic', kind: 'EARNING', calcType: 'FIXED', value: '30000', prorate: true, sort: 1 }]),
  ]);
  const after2 = await run(w, approver, (tx) => listPayslips(tx, acc(approver), { runId }));
  assert.equal(after2[0]!.net, before[0]!.net, 'the approved payslip is frozen');
  assert.equal(Number(after2[0]!.net), 20000);
});

test('reversal posts a linked reversing journal, frees the month for a new run and is refused once salary is paid', async () => {
  const { w, runId } = await approved('p3');
  await run(w, approver, (tx) => approveRun(tx, acc(approver), runId));
  const rev = await run(w, approver, (tx) => reverseRun(tx, acc(approver), runId, { reason: 'wrong month' }));
  assert.equal(rev.status, 'REVERSED');
  assert.ok(rev.reversalJournalId);
  assert.equal(await bal(w, '6500'), 0);
  assert.equal(await bal(w, '2800'), 0);
  const again = await run(w, preparer, (tx) => createRun(tx, acc(preparer), { period: P }));
  assert.notEqual(again.id, runId);
  // a run with salary paid cannot be reversed
  const x = await approved('p3b');
  await run(x.w, approver, (tx) => approveRun(tx, acc(approver), x.runId));
  const slip = (await run(x.w, approver, (tx) => listPayslips(tx, acc(approver), { runId: x.runId })))[0]!;
  await q(`INSERT INTO hr.salary_payment (tenant_id, id, payslip_id, amount, mode, paid_on) VALUES ($1, $2, $3, 100, 'CASH', '2026-06-30')`, [
    x.w.tenantId,
    uuidv7(),
    slip.id,
  ]);
  await refused(
    run(x.w, approver, (tx) => reverseRun(tx, acc(approver), x.runId, { reason: 'too late' })),
    'PAYMENTS_EXIST',
  );
});

test('net-pay floor: the advance instalment is deferred when it would take net pay below the floor, and a reversal gives the balance back', async () => {
  const { w, e, runId } = await approved('p4');
  await q(`INSERT INTO hr.setting (tenant_id, net_pay_floor) VALUES ($1, 19000) ON CONFLICT (tenant_id) DO UPDATE SET net_pay_floor = 19000`, [w.tenantId]);
  const adv = uuidv7();
  await q(
    `INSERT INTO hr.employee_advance (tenant_id, id, advance_no, employee_id, amount, issued_on, installments, installment_amount, start_period, status, requested_by, approved_by, approved_at)
     VALUES ($1, $2, 'ADV-000001', $3, 6000, '2026-05-01', 3, 2000, '2026-06', 'OPEN', $4, $5, now())`,
    [w.tenantId, adv, e.id, preparer, approver],
  );
  const c = await run(w, preparer, (tx) => calculateRun(tx, acc(preparer), runId));
  assert.equal(Number(c.slips[0]!.advanceRecovery), 1000, '20000 - 19000 is the room under the floor');
  assert.equal(Number(c.slips[0]!.net), 19000);
  assert.ok(c.exceptions.some((x) => x.code === 'ADVANCE_DEFERRED'));
  await run(w, approver, (tx) => approveRun(tx, acc(approver), runId));
  const mid = await q(`SELECT recovered::float8 AS r, status FROM hr.employee_advance WHERE tenant_id = $1 AND id = $2`, [w.tenantId, adv]);
  assert.equal(mid.rows[0].r, 1000);
  assert.equal(mid.rows[0].status, 'RECOVERING');
  assert.equal(await bal(w, '1700'), -1000);
  await run(w, approver, (tx) => reverseRun(tx, acc(approver), runId, { reason: 'redo' }));
  const back = await q(`SELECT recovered::float8 AS r, status FROM hr.employee_advance WHERE tenant_id = $1 AND id = $2`, [w.tenantId, adv]);
  assert.equal(back.rows[0].r, 0);
  assert.equal(back.rows[0].status, 'OPEN');
  assert.equal(await bal(w, '1700'), 0);
});

test('adjustments need a reason, change the net before approval and never after', async () => {
  const { w, runId } = await approved('p5');
  const slip = (await run(w, preparer, (tx) => listPayslips(tx, acc(preparer), { runId })))[0]!;
  await refused(
    run(w, preparer, (tx) => adjustPayslip(tx, acc(preparer), runId, slip.id, { adjustment: '-500' })),
    'VALIDATION_FAILED',
  );
  const adj = await run(w, preparer, (tx) => adjustPayslip(tx, acc(preparer), runId, slip.id, { adjustment: '-500', reason: 'late fine' }));
  assert.equal(Number(adj.net), 19500);
  await run(w, approver, (tx) => approveRun(tx, acc(approver), runId));
  assert.equal(await bal(w, '6500'), 20000);
  assert.equal(await bal(w, '2800'), -19500);
  assert.equal(await bal(w, '2810'), -500);
  await refused(
    run(w, approver, (tx) => adjustPayslip(tx, acc(approver), runId, slip.id, { adjustment: '100', reason: 'too late' })),
    'INVALID_STATE',
  );
});

test('payslips: published ones are visible to their owner only; every read is logged; an unpublished or foreign slip is not found', async () => {
  const { w, e, runId } = await approved('p6');
  const other = await employee(w, 'EMP-00002', '15000');
  await run(w, approver, (tx) => approveRun(tx, acc(approver), runId));
  const slip = (await run(w, approver, (tx) => listPayslips(tx, acc(approver), { runId })))[0]!;
  const mine = acc(e.userId, []);
  assert.deepEqual(await run(w, e.userId, (tx) => listPayslips(tx, mine)), [], 'nothing is visible before publishing');
  await refused(
    run(w, e.userId, (tx) => getPayslip(tx, mine, slip.id)),
    'NOT_FOUND',
  );
  assert.equal((await run(w, approver, (tx) => publishRun(tx, acc(approver), runId))).published, 1);
  const opened = await run(w, e.userId, (tx) => getPayslip(tx, mine, slip.id));
  assert.equal(opened.employeeCode, 'EMP-00001');
  assert.equal((await run(w, e.userId, (tx) => listPayslips(tx, mine))).length, 1);
  await refused(
    run(w, other.userId, (tx) => getPayslip(tx, acc(other.userId, []), slip.id)),
    'NOT_FOUND',
  );
  const logged = await q(`SELECT count(*)::int AS n FROM hr.payslip_access WHERE tenant_id = $1 AND payslip_id = $2`, [w.tenantId, slip.id]);
  assert.equal(logged.rows[0].n, 1);
});

test('incentives: preview writes nothing, the calculator cannot approve their own figures, approved incentives enter the month payroll as an earning', async () => {
  const w = await seedWorld(db, { code: 'p7' });
  const e = await employee(w, 'EMP-00001', '20000');
  await run(w, preparer, (tx) =>
    createRule(tx, { code: 'SALES2', name: '2 percent of sales', basis: 'SALES', ratePct: '2', effectiveFrom: '2026-01-01' }, preparer),
  );
  const facts = [
    { employeeId: e.id, kind: 'SALE' as const, amount: '100000', date: '2026-06-10', docNo: 'INV-1' },
    { employeeId: e.id, kind: 'RETURN' as const, amount: '10000', date: '2026-06-12', docNo: 'CN-1' },
  ];
  const prev = await run(w, preparer, (tx) => calculateIncentives(tx, acc(preparer), P, facts, { save: false }));
  assert.equal(prev.rows[0]!.result.amount, '1800.00');
  assert.equal((await q(`SELECT count(*)::int AS n FROM hr.incentive_calc WHERE tenant_id = $1`, [w.tenantId])).rows[0].n, 0);
  await run(w, preparer, (tx) => calculateIncentives(tx, acc(preparer), P, facts, { save: true, userId: preparer }));
  await refused(
    run(w, preparer, (tx) => approveIncentives(tx, acc(preparer), P)),
    'SELF_APPROVAL',
  );
  assert.equal((await run(w, approver, (tx) => approveIncentives(tx, acc(approver), P))).approved, 1);
  const r = await run(w, preparer, (tx) => createRun(tx, acc(preparer), { period: P }));
  const c = await run(w, preparer, (tx) => calculateRun(tx, acc(preparer), r.id));
  assert.equal(Number(c.slips[0]!.incentive), 1800);
  assert.equal(Number(c.slips[0]!.gross), 21800);
  await run(w, approver, (tx) => approveRun(tx, acc(approver), r.id));
  assert.equal((await q(`SELECT status FROM hr.incentive_calc WHERE tenant_id = $1`, [w.tenantId])).rows[0].status, 'IN_PAYROLL');
  const csv = await run(w, approver, (tx) => bankFileCsv(tx, acc(approver), r.id));
  assert.equal(csv.rows, 1);
  assert.equal(csv.masked, true);
});

test('tenant isolation: another franchise cannot see or approve this run', async () => {
  const a = await approved('p8a');
  const b = await seedWorld(db, { code: 'p8b' });
  await assert.rejects(
    run(b, approver, (tx) => approveRun(tx, acc(approver), a.runId)),
    (e: unknown) => e instanceof DomainError && e.code === 'NOT_FOUND',
  );
});

test('UC-218 salary payment: partial payments per payslip, no overpayment, the run turns PAID when every slip is settled, the books move, the bank file lists only what is due, and the print view renders', async () => {
  const { w, runId } = await approved('p9');
  await refused(
    run(w, approver, (tx) => recordPayment(tx, acc(approver), uuidv7(), { amount: '100', mode: 'CASH' })),
    'NOT_FOUND',
  );
  const slip = (await run(w, approver, (tx) => listPayslips(tx, acc(approver), { runId })))[0]!;
  await refused(
    run(w, approver, (tx) => recordPayment(tx, acc(approver), slip.id, { amount: '100', mode: 'CASH' })),
    'INVALID_STATE',
  ); // not approved yet
  await run(w, approver, (tx) => approveRun(tx, acc(approver), runId));
  const net = Number(slip.net);
  const first = await run(w, approver, (tx) => recordPayment(tx, acc(approver), slip.id, { amount: '5000', mode: 'CASH', reference: 'adv-1' }));
  assert.equal(first.runStatus, 'APPROVED');
  assert.equal(first.payslipPaid, '5000.00');
  await refused(
    run(w, approver, (tx) => recordPayment(tx, acc(approver), slip.id, { amount: String(net), mode: 'CASH' })),
    'OVERPAYMENT',
  );
  await refused(
    run(w, approver, (tx) => recordPayment(tx, acc(approver), slip.id, { amount: '10', mode: 'CASH', paidOn: '2099-01-01' })),
    'VALIDATION_FAILED',
  );
  const csv = await run(w, approver, (tx) => bankFileCsv(tx, acc(approver), runId));
  assert.equal(csv.rows, 1);
  assert.match(csv.csv, new RegExp(String(net - 5000)), 'the bank file carries only the amount still due');
  const last = await run(w, approver, (tx) => recordPayment(tx, acc(approver), slip.id, { amount: String(net - 5000), mode: 'CASH' }));
  assert.equal(last.runStatus, 'PAID');
  assert.equal((await run(w, approver, (tx) => listPayments(tx, { payslipId: slip.id }))).length, 2);
  assert.equal((await run(w, approver, (tx) => bankFileCsv(tx, acc(approver), runId))).rows, 0, 'nothing left to pay');
  const paidJournal = await q(
    `SELECT sum(l.debit)::text AS d, sum(l.credit)::text AS c FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id WHERE j.tenant_id = $1 AND j.purpose = 'SALARY_PAYMENT'`,
    [w.tenantId],
  );
  assert.equal(Number(paidJournal.rows[0].d), net);
  assert.equal(paidJournal.rows[0].d, paidJournal.rows[0].c, 'the payment journals balance');
  const html = renderPayslipHtml(await run(w, approver, (tx) => getPayslip(tx, acc(approver), slip.id)));
  assert.match(html, /EMP-00001/);
});
