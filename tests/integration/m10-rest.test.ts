import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { approveRun, calculateRun, createRun, payrollDue, recordPayment, listPayslips } from '#hr';
import type { HrAccess } from '#hr';
import { accountMovement, buildForecast, listAccounts, listExceptions, postJournal } from '#finance';
import {
  approveBranchTransfer,
  createBranchTransfer,
  dispatchBranchTransfer,
  inventoryReconciliation,
  receiveBranchTransfer,
  submitBranchTransfer,
} from '#inventory';
import { runCrmPass } from '../../apps/api/src/scheduler.ts';
import { returnsComparison } from '../../apps/api/src/finance-checks.ts';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M10 closing slice on real PostgreSQL: the cash-flow forecast reads approved payroll (UC-361), the exception checks run on the scheduler (UC-368), and an inter-branch transfer leaves the
// inventory-to-GL reconciliation unchanged with the two inter-branch accounts netting to zero (UC-181).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const preparer = uuidv7();
const approver = uuidv7();
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const as = (w: World, actorId: string): RequestContext => ({ ...w.ctx, actorId });
const acc = (userId: string): HrAccess => ({ scope: [], perms: ['hr.salary.view', 'hr.payroll.pay'], userId });
const q = (t: string, v: unknown[] = []) => db.admin.query(t, v);

async function staff(w: World, code: string, basic: string): Promise<void> {
  const id = uuidv7();
  await q(`INSERT INTO hr.employee (tenant_id, id, code, branch_id, name, join_date, user_id) VALUES ($1, $2, $3, $4, $5, '2020-01-01', $6)`, [
    w.tenantId,
    id,
    code,
    w.branchId,
    `Staff ${code}`,
    uuidv7(),
  ]);
  await q(`INSERT INTO hr.employee_salary (tenant_id, id, employee_id, effective_from, lines) VALUES ($1, $2, $3, '2020-01-01', $4::jsonb)`, [
    w.tenantId,
    uuidv7(),
    id,
    JSON.stringify([{ code: 'BASIC', name: 'Basic', kind: 'EARNING', calcType: 'FIXED', value: basic, prorate: true, sort: 1 }]),
  ]);
  for (let d = 1; d <= 30; d++)
    await q(`INSERT INTO hr.attendance (tenant_id, id, employee_id, att_date, status, method) VALUES ($1, $2, $3, $4::date, 'PRESENT', 'MANUAL')`, [
      w.tenantId,
      uuidv7(),
      id,
      `2026-06-${String(d).padStart(2, '0')}`,
    ]);
}

test('UC-361 the forecast subtracts salary still to be paid on approved runs only, and a payment reduces it', async () => {
  const w = await seedWorld(db, { code: 'f1' });
  await staff(w, 'EMP-00001', '20000');
  assert.equal(Number(await run(as(w, preparer), (tx) => payrollDue(tx))), 0, 'no run yet');
  const r = await run(as(w, preparer), (tx) => createRun(tx, acc(preparer), { period: '2026-06' }));
  await run(as(w, preparer), (tx) => calculateRun(tx, acc(preparer), r.id));
  assert.equal(Number(await run(as(w, preparer), (tx) => payrollDue(tx))), 0, 'a calculated run may still change, so it is not counted');
  await run(as(w, approver), (tx) => approveRun(tx, acc(approver), r.id));
  const due = Number(await run(as(w, preparer), (tx) => payrollDue(tx)));
  assert.ok(due > 0);
  const f = buildForecast({ openingCash: '100000', receivablesDue: '0', billsDue: '0', recurringExpenses: '0', payrollDue: String(due), days: 90 });
  const line = f.lines.find((l) => l.label === 'Salary to be paid')!;
  assert.equal(Number(line.amount), -due);
  assert.equal(Number(f.closing), 100000 - due);
  assert.equal(
    Number(buildForecast({ openingCash: '100000', receivablesDue: '0', billsDue: '0', recurringExpenses: '0', days: 90 }).closing),
    100000,
    'no payroll figure, no change',
  );
  const slip = (await run(as(w, approver), (tx) => listPayslips(tx, acc(approver), { runId: r.id })))[0]!;
  await run(as(w, approver), (tx) => recordPayment(tx, acc(approver), slip.id, { amount: '5000', mode: 'CASH' }));
  assert.equal(Number(await run(as(w, preparer), (tx) => payrollDue(tx))), due - 5000);
  const other = await seedWorld(db, { code: 'f2' });
  assert.equal(Number(await run(other.ctx, (tx) => payrollDue(tx))), 0, 'another franchise owes nothing here');
});

test('UC-368 the scheduled pass raises an exception for a control account that disagrees and closes it when it agrees again', async () => {
  const w = await seedWorld(db, { code: 'x1' });
  const accounts = await run(w.ctx, (tx) => listAccounts(tx));
  const id = (code: string) => accounts.find((a) => a.code === code)!.id;
  // a manual entry on the receivables control account with no customer behind it: the books and the sub-ledger now disagree
  const bad = uuidv7();
  await run(w.ctx, (tx) =>
    postJournal(tx, {
      journalDate: '2026-06-10',
      sourceType: 't',
      sourceId: bad,
      purpose: 'T',
      lines: [
        { accountId: id('1100'), debit: '500' },
        { accountId: id('4010'), credit: '500' },
      ],
    }),
  );
  assert.equal((await run(w.ctx, (tx) => listExceptions(tx, { status: 'OPEN' }))).length, 0, 'nothing is raised until a check runs');
  assert.ok((await runCrmPass(db.app, db.platform, null)) >= 1);
  const open = await run(w.ctx, (tx) => listExceptions(tx, { status: 'OPEN' }));
  assert.ok(
    open.some((e) => e.code === 'EX-03'),
    'the receivables mismatch is raised by the timer',
  );
  await runCrmPass(db.app, db.platform, null);
  assert.equal(
    (await run(w.ctx, (tx) => listExceptions(tx, { code: 'EX-03', status: 'OPEN' }))).length,
    open.filter((e) => e.code === 'EX-03').length,
    'one open item per cause',
  );
  await run(w.ctx, (tx) =>
    postJournal(tx, {
      journalDate: '2026-06-11',
      sourceType: 't',
      sourceId: uuidv7(),
      purpose: 'T2',
      lines: [
        { accountId: id('4010'), debit: '500' },
        { accountId: id('1100'), credit: '500' },
      ],
    }),
  );
  await runCrmPass(db.app, db.platform, null);
  assert.equal((await run(w.ctx, (tx) => listExceptions(tx, { code: 'EX-03', status: 'OPEN' }))).length, 0, 'it closes itself once the books agree');
});

test('UC-181 an inter-branch transfer leaves the stock-to-books difference unchanged and the two inter-branch accounts net to zero', async () => {
  const w = await seedWorld(db, { code: 't1' });
  const branchB = uuidv7();
  const whB = uuidv7();
  const transit = uuidv7();
  await q(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'B2', 'Second branch')`, [w.tenantId, branchB]);
  await q(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, 'WHB', 'Branch B godown')`, [w.tenantId, whB, branchB]);
  await q(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'TRN', 'Transit', 'IN_TRANSIT')`, [
    w.tenantId,
    transit,
    w.branchId,
  ]);
  await q(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, 'TRANSFER', '2026-27', 'TRF/')`, [
    w.tenantId,
    uuidv7(),
    w.branchId,
  ]);
  const ALL = { canSeeValue: true, scope: [] };
  const before = await run(w.ctx, (tx) => inventoryReconciliation(tx, ALL, {}));
  const t = await run(w.ctx, (tx) =>
    createBranchTransfer(tx, ALL, { fromWarehouseId: w.warehouseId, toWarehouseId: whB, lines: [{ skuId: w.skuId, qty: '6' }] }),
  );
  await run(w.ctx, (tx) => submitBranchTransfer(tx, ALL, t.id));
  void approveBranchTransfer;
  await run(w.ctx, (tx) => dispatchBranchTransfer(tx, ALL, t.id));
  await run(w.ctx, (tx) => receiveBranchTransfer(tx, ALL, t.id, { lines: [{ skuId: w.skuId, qty: '6' }] }));
  const after = await run(w.ctx, (tx) => inventoryReconciliation(tx, ALL, {}));
  assert.equal(after.variance, before.variance, 'moving stock between branches changes neither the stock value nor the books in total');
  const ib = await q(
    `SELECT a.code, coalesce(sum(jl.debit - jl.credit), 0)::text AS net FROM finance.journal_line jl JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id
      WHERE jl.tenant_id = $1 AND a.code IN ('1610', '2610') GROUP BY a.code`,
    [w.tenantId],
  );
  const net = ib.rows.reduce((s, r) => s + Number(r.net), 0);
  assert.equal(ib.rows.length, 2);
  assert.equal(net, 0, '1610 and 2610 cancel out for the whole franchise');
  void DomainError;
});

test('UC-360 the GSTR-3B figures of M11 are compared with the output and input tax accounts, and a difference is shown and never adjusted', async () => {
  const w = await seedWorld(db, { code: 'g1' });
  const cmp = (to: string) =>
    run(w.ctx, (tx) =>
      returnsComparison(tx, { from: `${to.slice(0, 7)}-01`, to, movement: (code) => accountMovement(tx, { code, from: `${to.slice(0, 7)}-01`, to }) }),
    );
  const empty = await cmp('2026-06-30');
  assert.equal(empty.output.reconciled, true);
  assert.equal(empty.input.reconciled, true);
  assert.equal(empty.output.account, '2200');
  assert.equal(empty.input.account, '1300');
  // output tax booked by hand with no invoice behind it: the books hold 100 that the return data does not
  const accounts = await run(w.ctx, (tx) => listAccounts(tx));
  const id = (code: string) => accounts.find((a) => a.code === code)!.id;
  await run(w.ctx, (tx) =>
    postJournal(tx, {
      journalDate: '2026-06-10',
      sourceType: 't',
      sourceId: uuidv7(),
      purpose: 'T',
      lines: [
        { accountId: id('1010'), debit: '100' },
        { accountId: id('2200'), credit: '100' },
      ],
    }),
  );
  const off = await cmp('2026-06-30');
  assert.equal(Number(off.output.books), 100);
  assert.equal(Number(off.output.gstr3b), 0);
  assert.equal(Number(off.output.difference), -100);
  assert.equal(off.output.reconciled, false);
  assert.equal((await cmp('2026-07-31')).output.reconciled, true, 'another month is compared on its own');
  const stillThere = await run(w.ctx, (tx) => accountMovement(tx, { code: '2200', from: '2026-06-01', to: '2026-06-30' }));
  assert.equal(Number(stillThere), -100, 'nothing was adjusted');
});
