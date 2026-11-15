import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance } from '#finance';
import { approveRun, calculateRun, createRun, listPayslips, recordPayment } from '#hr';
import type { HrAccess } from '#hr';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 10 WP-10-11: the financial side of payroll under concurrency and period control. Nothing is paid: salary "payments" are records in the test database.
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
const q = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const code = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return e instanceof DomainError ? e.code : `RAW:${(e as Error).message}`;
  }
  return 'OK';
};

async function approvedWorld(c: string) {
  const w = await seedWorld(db, { code: c });
  const id = uuidv7();
  await q(`INSERT INTO hr.employee (tenant_id, id, code, branch_id, name, join_date, user_id) VALUES ($1, $2, 'EMP-00001', $3, 'Staff 1', '2020-01-01', $4)`, [
    w.tenantId,
    id,
    w.branchId,
    uuidv7(),
  ]);
  await q(`INSERT INTO hr.employee_salary (tenant_id, id, employee_id, effective_from, lines) VALUES ($1, $2, $3, '2020-01-01', $4::jsonb)`, [
    w.tenantId,
    uuidv7(),
    id,
    JSON.stringify([{ code: 'BASIC', name: 'Basic', kind: 'EARNING', calcType: 'FIXED', value: '20000', prorate: true, sort: 1 }]),
  ]);
  for (let d = 1; d <= 30; d++)
    await q(`INSERT INTO hr.attendance (tenant_id, id, employee_id, att_date, status, method) VALUES ($1, $2, $3, $4::date, 'PRESENT', 'MANUAL')`, [
      w.tenantId,
      uuidv7(),
      id,
      `2026-06-${String(d).padStart(2, '0')}`,
    ]);
  const r = await run(w, preparer, (tx) => createRun(tx, acc(preparer), { period: P }));
  await run(w, preparer, (tx) => calculateRun(tx, acc(preparer), r.id));
  return { w, runId: r.id };
}

test('parallel approvals post one payroll journal; parallel salary payments of the whole net pay never pay more than the net', async () => {
  const { w, runId } = await approvedWorld('p10pa');
  const ap = await Promise.all(Array.from({ length: 5 }, () => code(run(w, approver, (tx) => approveRun(tx, acc(approver), runId)))));
  assert.ok(
    ap.every((x) => x === 'OK'),
    JSON.stringify(ap),
  ); // a repeated approve returns the same approval
  const j = await q(`SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1 AND source_id = $2 AND purpose = 'PAYROLL'`, [w.tenantId, runId]);
  assert.equal(j.rows[0]!.n, 1);
  assert.equal(Number(await run(w, approver, (tx) => accountBalance(tx, '6500'))), 20000);
  const slip = (await run(w, approver, (tx) => listPayslips(tx, acc(approver), { runId })))[0]!;
  const pay = await Promise.all(
    Array.from({ length: 5 }, () =>
      code(run(w, approver, (tx) => recordPayment(tx, acc(approver), slip.id, { amount: String(Number(slip.net)), mode: 'CASH' }))),
    ),
  );
  assert.equal(pay.filter((x) => x === 'OK').length, 1, JSON.stringify(pay));
  assert.ok(
    pay.every((x) => x === 'OK' || x === 'OVERPAYMENT'),
    JSON.stringify(pay),
  );
  const paid = await q(`SELECT coalesce(sum(amount), 0)::text AS t FROM hr.salary_payment WHERE tenant_id = $1 AND payslip_id = $2`, [w.tenantId, slip.id]);
  assert.equal(Number(paid.rows[0]!.t), Number(slip.net));
  const unbalanced = await q(
    `SELECT j.id FROM finance.journal j JOIN finance.journal_line l ON l.journal_id = j.id WHERE j.tenant_id = $1 GROUP BY j.id HAVING sum(l.debit) <> sum(l.credit)`,
    [w.tenantId],
  );
  assert.equal(unbalanced.rowCount, 0);
});

test('approving payroll into a locked period is refused and the run stays unapproved with nothing posted', async () => {
  const { w, runId } = await approvedWorld('p10pb');
  await q(
    `UPDATE org.accounting_period SET status = 'LOCKED', locked_at = now(), lock_reason = 'closed for the audit test' WHERE tenant_id = $1 AND label = '2026-06'`,
    [w.tenantId],
  );
  const c = await code(run(w, approver, (tx) => approveRun(tx, acc(approver), runId)));
  assert.equal(c, 'PERIOD_LOCKED');
  assert.equal((await q(`SELECT status FROM hr.payroll_run WHERE tenant_id = $1 AND id = $2`, [w.tenantId, runId])).rows[0]!.status, 'CALCULATED');
  assert.equal((await q(`SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1 AND purpose = 'PAYROLL'`, [w.tenantId])).rows[0]!.n, 0);
});

test('retention: an approved payslip cannot be deleted or edited by the application role', async () => {
  const { w, runId } = await approvedWorld('p10pr');
  await run(w, approver, (tx) => approveRun(tx, acc(approver), runId));
  const n = async () => (await q(`SELECT count(*)::int AS n FROM hr.payslip WHERE tenant_id = $1 AND run_id = $2`, [w.tenantId, runId])).rows[0]!.n as number;
  const before = await n();
  for (const sql of [
    `DELETE FROM hr.payslip WHERE run_id = '${runId}'`,
    `UPDATE hr.payslip SET net = 1 WHERE run_id = '${runId}'`,
    `DELETE FROM hr.payroll_run WHERE id = '${runId}'`,
  ]) {
    const msg = await run(w, approver, (tx) => tx.query(sql)).then(
      () => 'OK',
      (e: Error) => e.message,
    );
    assert.notEqual(msg, 'OK', sql);
  }
  assert.equal(await n(), before);
});
