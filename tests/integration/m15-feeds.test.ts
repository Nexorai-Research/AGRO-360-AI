import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { adjustmentSignals } from '#inventory';
import { salesSignals } from '#sales';
import { getSetting, listRisks, updateSetting } from '#ai';
import { runAiPass } from '../../apps/api/src/ai-jobs.ts';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M15 reads what was billed, refunded, adjusted and given on credit through read-only ports of M07 and M05, finds patterns with explainable rules, and puts them in the register where only the owner
// and the accountant can see them. These tests use real invoices, returns and adjustments in PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const system = (w: World): RequestContext => ({ ...w.ctx, actorId: null });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const a = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;

let n = 0;
/** One finalized invoice. `hourIst` places it in the day; `discountPct` is on a gross of 1000. */
async function invoice(
  w: World,
  o: { by: string; discountPct?: number; hourIst?: number; credit?: number; customer?: string | null; daysAgo?: number },
): Promise<string> {
  const id = uuidv7();
  n++;
  const disc = ((o.discountPct ?? 2) * 1000) / 100;
  await a(
    `INSERT INTO sales.invoice (tenant_id, id, branch_id, number, doc_type, status, invoice_date, subtotal, total, tender_mode, idempotency_key, finalized_at, finalized_by, customer_id, gross_total, discount_total, credit_amount)
     VALUES ($1, $2, $3, $4, 'TAX_INVOICE', 'FINALIZED', ${TODAY} - $5::int, $6, $6, $7, $8, (((${TODAY} - $5::int) + make_time($9, 10, 0)) AT TIME ZONE 'Asia/Kolkata'), $10, $11, 1000, $12, $13)`,
    [
      w.tenantId,
      id,
      w.branchId,
      `INV-T${n}`,
      o.daysAgo ?? 1,
      1000 - disc,
      o.credit ? 'CREDIT' : 'CASH',
      `idem-${id}`,
      o.hourIst ?? 13,
      o.by,
      o.customer ?? null,
      disc,
      o.credit ?? 0,
    ],
  );
  return id;
}
async function refund(w: World, invoiceId: string, o: { by: string; total: number; customer?: string | null; hourIst?: number }): Promise<void> {
  n++;
  await a(
    `INSERT INTO sales.sales_return (tenant_id, id, number, invoice_id, branch_id, customer_id, return_date, reason, refund_mode, taxable, total, created_by, created_at)
     VALUES ($1, gen_random_uuid(), $2, $3, $4, $5, ${TODAY} - 1, 'damaged bag', 'CASH', $6, $6, $7, (((${TODAY} - 1) + make_time($8, 5, 0)) AT TIME ZONE 'Asia/Kolkata'))`,
    [w.tenantId, `SR-T${n}`, invoiceId, w.branchId, o.customer ?? null, o.total, o.by, o.hourIst ?? 13],
  );
}
async function user(w: World, name: string, mobile: string): Promise<string> {
  const id = uuidv7();
  await a(`INSERT INTO identity.user_account (tenant_id, id, username, full_name, mobile, status) VALUES ($1, $2, $3, $4, $5, 'ACTIVE')`, [
    w.tenantId,
    id,
    name.toLowerCase(),
    name,
    mobile,
  ]);
  return id;
}

test("sales feed: invoices carry the cashier, the discount share, the hour in the shop's time zone and the credit given; refunds carry who made them; scope and franchise are respected", async () => {
  const w = await seedWorld(db, { code: 'fd1' });
  const asha = await user(w, 'Asha', '9000000011');
  const inv = await invoice(w, { by: asha, discountPct: 4, hourIst: 23, credit: 300 });
  await refund(w, inv, { by: asha, total: 250 });
  const s = await run(w.ctx, (tx) => salesSignals(tx, [], 30));
  assert.equal(s.invoices.length, 1);
  const i = s.invoices[0]!;
  assert.deepEqual([i.byName, i.discountPct, i.hour, i.creditAmount, i.total], ['Asha', 4, 23, 300, 960]);
  assert.equal(s.refunds.length, 1);
  assert.deepEqual([s.refunds[0]!.byName, s.refunds[0]!.total, s.refunds[0]!.hour, s.refunds[0]!.mode], ['Asha', 250, 13, 'CASH']);
  assert.equal((await run(w.ctx, (tx) => salesSignals(tx, [uuidv7()], 30))).invoices.length, 0, "another branch's scope sees none");
  await refused(
    run(w.ctx, (tx) => salesSignals(tx, [], 0)),
    'VALIDATION_FAILED',
  );
  const other = await seedWorld(db, { code: 'fd1b' });
  assert.equal((await run(other.ctx, (tx) => salesSignals(tx, [], 30))).invoices.length, 0);
  // stock adjustments: value only for callers who may see values
  const adj = uuidv7();
  await a(
    `INSERT INTO inventory.stock_adjustment (tenant_id, id, number, branch_id, reason_code, status, total_value, adjustment_date, created_by, decided_by) VALUES ($1, $2, 'ADJ-T1', $3, 'THEFT', 'APPROVED', 4200, ${TODAY} - 2, $4, $5)`,
    [w.tenantId, adj, w.branchId, asha, uuidv7()],
  );
  const seen = await run(w.ctx, (tx) => adjustmentSignals(tx, { canSeeValue: true, scope: [] }, 30));
  assert.deepEqual([seen.items[0]!.reason, seen.items[0]!.value, seen.items[0]!.createdByName], ['THEFT', 4200, 'Asha']);
  assert.equal((await run(w.ctx, (tx) => adjustmentSignals(tx, { canSeeValue: false, scope: [] }, 30))).items[0]!.value, null);
});

test('the scheduled pass finds discount, after-hours, refund, stock-adjustment and credit patterns in real records and shows them only to people who may see staff behaviour or credit', async () => {
  const w = await seedWorld(db, { code: 'fd2' });
  const asha = await user(w, 'Asha', '9000000021');
  const ravi = await user(w, 'Ravi', '9000000022');
  // 30 ordinary invoices at about 2% discount by Asha and Ravi
  for (let k = 0; k < 30; k++) await invoice(w, { by: k % 2 ? asha : ravi, discountPct: 2 + (k % 3) * 0.5, daysAgo: 1 + (k % 6) });
  // one 35% discount and two late-night bills by Ravi
  await invoice(w, { by: ravi, discountPct: 35 });
  await invoice(w, { by: ravi, hourIst: 23, daysAgo: 2 });
  await invoice(w, { by: ravi, hourIst: 22, daysAgo: 2 });
  await invoice(w, { by: ravi, hourIst: 23, daysAgo: 2 });
  // the same refund twice for one customer
  const cust = uuidv7();
  await a(`INSERT INTO customer.customer (tenant_id, id, code, name, name_norm) VALUES ($1, $2, 'CUS-00001', 'Ramesh Patil', 'ramesh patil')`, [
    w.tenantId,
    cust,
  ]);
  const base = await invoice(w, { by: asha });
  await refund(w, base, { by: asha, total: 400, customer: cust, hourIst: 11 });
  await refund(w, base, { by: asha, total: 400, customer: cust, hourIst: 15 });
  // credit to a customer with a limit of 1000 who now owes 5000
  await a(`INSERT INTO credit.account (tenant_id, customer_id, credit_limit) VALUES ($1, $2, 1000)`, [w.tenantId, cust]);
  await a(
    `INSERT INTO credit.receivable (tenant_id, id, customer_id, branch_id, doc_type, doc_id, doc_date, due_date, amount) VALUES ($1, gen_random_uuid(), $2, $3, 'INVOICE', gen_random_uuid(), ${TODAY} - 5, ${TODAY} + 25, 5000)`,
    [w.tenantId, cust, w.branchId],
  );
  await invoice(w, { by: asha, credit: 5000, customer: cust });
  // three stock adjustments by one person within a week, one of them large against small ones
  for (const [k, v, d] of [
    [1, 900, 2],
    [2, 1000, 4],
    [3, 1100, 6],
    [4, 1000, 8],
    [5, 1000, 9],
    [6, 30_000, 1],
  ] as const)
    await a(
      `INSERT INTO inventory.stock_adjustment (tenant_id, id, number, branch_id, reason_code, status, total_value, adjustment_date, created_by, decided_by) VALUES ($1, gen_random_uuid(), $2, $3, 'DAMAGE', 'APPROVED', $4, ${TODAY} - $5::int, $6, $7)`,
      [w.tenantId, `ADJ-T${k}`, w.branchId, v, d, ravi, uuidv7()],
    );

  const pass = await run(system(w), (tx) => runAiPass(tx));
  const scan = pass.ran.find((r) => r.job === 'DAILY_SCAN')!;
  assert.equal(scan.outcome, 'OK', JSON.stringify(scan));
  const staff = await run(w.ctx, (tx) => listRisks(tx, { kind: 'TRANSACTION' }, { perms: ['reports.financial'] }));
  const titles = staff.map((r) => r.title);
  assert.ok(
    titles.some((t) => /35% discount/.test(t)),
    JSON.stringify(titles),
  );
  assert.ok(titles.some((t) => /Ravi: 3 bills or refunds outside 7:00-21:00/.test(t)));
  assert.ok(titles.some((t) => /repeats SR-/.test(t)));
  assert.ok(titles.some((t) => /Ravi raised 3 stock adjustments/.test(t)));
  assert.ok(titles.some((t) => /ADJ-T6: 30000/.test(t)));
  const credit = await run(w.ctx, (tx) => listRisks(tx, { kind: 'CREDIT_EXTENSION' }, { perms: ['reports.receivables'] }));
  assert.ok(
    credit.some((r) => /Ramesh Patil: owes 5000 against a limit of 1000/.test(r.title)),
    JSON.stringify(credit.map((r) => r.title)),
  );
  assert.equal(credit[0]!.severity, 'HIGH');
  // visibility: a keeper sees neither; the accountant (receivables only) sees credit but not what staff did; the owner sees both
  const keeper = { perms: ['inventory.view', 'ai.recommendation.view'] };
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, {}, keeper))).filter((r) => r.kind === 'TRANSACTION' || r.kind === 'CREDIT_EXTENSION').length, 0);
  const accountant = { perms: ['reports.receivables'] };
  assert.deepEqual([...new Set((await run(w.ctx, (tx) => listRisks(tx, {}, accountant))).map((r) => r.kind))].sort(), ['CREDIT_EXTENSION']);
  // a second pass the same day finds the same things and copies nothing
  const again = await run(system(w), (tx) => runAiPass(tx, { force: true }));
  assert.equal(again.ran.find((r) => r.job === 'DAILY_SCAN')!.detail!.created, 0);
});

test("the shop's opening hours are the franchise's own setting: a shop open until midnight has no after-hours bills; the hours are validated", async () => {
  const w = await seedWorld(db, { code: 'fd3' });
  const ravi = await user(w, 'Ravi', '9000000031');
  for (let k = 0; k < 3; k++) await invoice(w, { by: ravi, hourIst: 22, daysAgo: 2 });
  const s0 = await run(w.ctx, (tx) => getSetting(tx));
  assert.deepEqual([s0.openHour, s0.closeHour], [null, null]);
  await run(system(w), (tx) => runAiPass(tx));
  assert.equal(
    (await run(w.ctx, (tx) => listRisks(tx, { kind: 'TRANSACTION' }))).filter((r) => /outside 7:00-21:00/.test(r.title)).length,
    1,
    'with no hours set, 7 to 21 is used and the title says so',
  );
  await refused(
    run(w.ctx, (tx) => updateSetting(tx, { openHour: 25 }, s0.version)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => updateSetting(tx, { openHour: 9, closeHour: 8 }, s0.version)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => updateSetting(tx, { closeHour: 'late' }, s0.version)),
    'VALIDATION_FAILED',
  );
  const s1 = await run(w.ctx, (tx) => updateSetting(tx, { openHour: 6, closeHour: 24 }, s0.version));
  assert.deepEqual([s1.openHour, s1.closeHour], [6, 24]);
  await a(`DELETE FROM ai.risk_signal WHERE tenant_id = $1`, [w.tenantId]);
  await run(system(w), (tx) => runAiPass(tx, { force: true }));
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, { kind: 'TRANSACTION' }))).length, 0, 'open until midnight: nothing after hours');
});
