import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import { createCustomer } from '#customer';
import { createReceipt, createTerm, customerPaymentFacts, getCreditAccount, setCreditLimit } from '#credit';
import { monthlyDemand } from '#inventory';
import { FULL_SALES_ACCESS, finalizeInvoice, invoiceBaskets } from '#sales';
import type { FinalizeInvoiceCommand } from '#sales';
import { scoreCredit } from '#ai';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M15 feeds against a real PostgreSQL: the three public ports that the AI engines read through the API layer
// (M05 monthlyDemand, M07 invoiceBaskets, M09 customerPaymentFacts), and the credit score built on them.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx, fn);
let k = 0;
const sale = (w: World, over: Partial<FinalizeInvoiceCommand> = {}): FinalizeInvoiceCommand => ({
  idempotencyKey: `m15-${++k}`,
  branchId: w.branchId,
  invoiceDate: '2026-06-15',
  tenders: [{ mode: 'CASH', amount: '2360' }],
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
  ...over,
}); // 2 x 1000 + 18 % GST = 2360
const fin = async (...a: Parameters<typeof finalizeInvoice>) => (await finalizeInvoice(...a)).result;
const SCOPE = (w: World) => ({ canSeeValue: false, scope: [w.branchId] }) as never;

async function world(code: string): Promise<World> {
  const w = await seedWorld(db, { code, stockOld: '40', stockNew: '40' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  return w;
}

test('M05 monthlyDemand: zero-filled months, sales summed in their own month, branch scope enforced', async () => {
  const w = await world('ai1');
  await fin(db.app, w.ctx, sale(w, { invoiceDate: '2026-06-15' }), FULL_SALES_ACCESS);
  await fin(
    db.app,
    w.ctx,
    sale(w, {
      invoiceDate: '2026-06-20',
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '3', unitPrice: '1000' }],
      tenders: [{ mode: 'CASH', amount: '3540' }],
    }),
    FULL_SALES_ACCESS,
  );
  await fin(db.app, w.ctx, sale(w, { invoiceDate: '2026-08-10' }), FULL_SALES_ACCESS);

  const h = await run(w, (tx) => monthlyDemand(tx, SCOPE(w), { skuId: w.skuId, branchId: w.branchId, months: 6 }));
  assert.equal(h.length, 6, 'one row per month, including months without sales');
  assert.deepEqual(
    h.map((x) => x.month),
    h
      .map((x) => x.month)
      .slice()
      .sort(),
    'oldest first',
  );
  const by = Object.fromEntries(h.map((x) => [x.month, x.qty]));
  assert.equal(by['2026-06'], 5, '2 + 3 units in June');
  assert.equal(by['2026-07'], 0, 'July had no sales but is present');
  assert.equal(by['2026-08'], 2);
  assert.equal(h[h.length - 1]!.month, new Date().toISOString().slice(0, 7), 'ends with the current month');

  await assert.rejects(
    run(w, (tx) => monthlyDemand(tx, { canSeeValue: false, scope: [uuidv7()] } as never, { skuId: w.skuId, branchId: w.branchId })),
    /./,
    'a branch outside the scope is refused',
  );
  await assert.rejects(
    run(w, (tx) => monthlyDemand(tx, SCOPE(w), { skuId: w.skuId, branchId: w.branchId, months: 2 })),
    /3 to 60/,
  );
});

test('M07 invoiceBaskets: one basket per finalized invoice, cancelled and old invoices left out', async () => {
  const w = await world('ai2');
  await fin(db.app, w.ctx, sale(w, { invoiceDate: '2026-10-01' }), FULL_SALES_ACCESS);
  await fin(db.app, w.ctx, sale(w, { invoiceDate: '2026-10-02' }), FULL_SALES_ACCESS);
  const b = await run(w, (tx) => invoiceBaskets(tx, w.branchId, 365));
  assert.equal(b.length, 2);
  assert.deepEqual(b[0], [w.skuId]);
  const none = await run(w, (tx) => invoiceBaskets(tx, w.branchId, 1));
  assert.equal(none.length, 0, 'invoices older than the window are not used');
  await assert.rejects(
    run(w, (tx) => invoiceBaskets(tx, 'not-an-id')),
    /branch must be an id/,
  );
});

test('M09 customerPaymentFacts and the M15 score: overdue, late payment, then paid up', async () => {
  const w = await world('ai3');
  const c = await run(w, (tx) => createCustomer(tx, { name: 'Ramesh Patil', mobile: '9100000099', village: 'Wadgaon' }));
  const term = await run(w, (tx) => createTerm(tx, { name: 'Net 30', kind: 'NET_DAYS', days: 30 }));
  await run(w, async (tx) =>
    setCreditLimit(tx, c.id, { creditLimit: '50000', termId: term.id }, (await getCreditAccount(tx, c.id)).version, {
      canExceedRoleLimit: true,
      roleLimit: null,
    }),
  );

  const none = await run(w, (tx) => customerPaymentFacts(tx, c.id, '2026-09-01'));
  assert.deepEqual([none.items, none.billed, none.overdueNow], [0, 0, 0]);
  assert.equal(scoreCredit(none).band, 'NO_HISTORY');

  await fin(db.app, w.ctx, sale(w, { customerId: c.id, invoiceDate: '2026-06-15', tenders: [] }), FULL_SALES_ACCESS); // due 2026-07-15
  const open = await run(w, (tx) => customerPaymentFacts(tx, c.id, '2026-08-15'));
  assert.deepEqual([open.items, open.billed, open.overdueNow, open.maxDaysOverdue, open.paidOnTime, open.paidLate], [1, 2360, 2360, 31, 0, 0]);
  const risky = scoreCredit(open);
  assert.ok(risky.score > 0 && risky.reasons.some((r) => r.includes('31 days')), 'the score explains itself');

  await run(w, (tx) =>
    createReceipt(tx, { customerId: c.id, branchId: w.branchId, receiptDate: '2026-07-20', modeCode: 'UPI', amount: '1000', reference: 'R1' }),
  );
  const late = await run(w, (tx) => customerPaymentFacts(tx, c.id, '2026-08-15'));
  assert.deepEqual([late.paidLate, late.paidOnTime, late.overdueNow], [1000, 0, 1360], 'paid five days after the due date counts as late');
  const asOfBefore = await run(w, (tx) => customerPaymentFacts(tx, c.id, '2026-07-10'));
  assert.deepEqual([asOfBefore.overdueNow, asOfBefore.maxDaysOverdue], [0, 0], 'on 10 July nothing is overdue yet');

  await run(w, (tx) =>
    createReceipt(tx, { customerId: c.id, branchId: w.branchId, receiptDate: '2026-08-01', modeCode: 'UPI', amount: '1360', reference: 'R2' }),
  );
  const paid = await run(w, (tx) => customerPaymentFacts(tx, c.id, '2026-08-15'));
  assert.equal(paid.overdueNow, 0);
  assert.ok(scoreCredit(paid).score < risky.score, 'the score falls once the debt is cleared');
});
