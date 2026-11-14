import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { createCustomer } from '#customer';
import { createAdjustment, createReceipt, createTerm, getCreditAccount, receivablesAging, receivablesReconciliation, setCreditLimit } from '#credit';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 section 15: a back-dated receivables report must agree with the ledger of that date. The payables side had to be fixed for this (see p09-procurement-returns); the receivables side counts
// only settlements dated on or before the as-on date. This test proves it with a credit sale, a receipt, a credit adjustment and a debit adjustment on four different days.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const num = (s: unknown): number => Number(s);

test('receivables ageing and reconciliation as on each of four days show what was open then, and the sub-ledger equals the control account on every one', async () => {
  const w = await seedWorld(db, { code: 'p9ra', stockOld: '40', stockNew: '40' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  const c = await run(w, (tx) => createCustomer(tx, { name: 'As On Farmer', mobile: '9400000001', village: 'Wadgaon' }));
  const term = await run(w, (tx) => createTerm(tx, { name: 'Net 30', kind: 'NET_DAYS', days: 30 }));
  await run(w, async (tx) =>
    setCreditLimit(tx, c.id, { creditLimit: '100000', termId: term.id }, (await getCreditAccount(tx, c.id)).version, {
      canExceedRoleLimit: true,
      roleLimit: null,
    }),
  );

  const D1 = '2026-06-15'; // a credit sale of 2 x 1000 + 18 % = 2360
  const D2 = '2026-06-20'; // a receipt of 1000
  const D3 = '2026-06-25'; // a credit adjustment of 360
  const D4 = '2026-06-28'; // a debit adjustment of 100
  await finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: `p09-ra-${uuidv7()}`,
      branchId: w.branchId,
      invoiceDate: D1,
      tenders: [],
      customerId: c.id,
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
    },
    FULL_SALES_ACCESS,
  );
  await run(w, (tx) => createReceipt(tx, { customerId: c.id, branchId: w.branchId, receiptDate: D2, modeCode: 'UPI', amount: '1000', reference: 'U-RA' }));
  await run(w, (tx) =>
    createAdjustment(tx, {
      customerId: c.id,
      branchId: w.branchId,
      kind: 'CREDIT',
      amount: '360',
      reason: 'goodwill',
      adjustmentDate: D3,
      idempotencyKey: 'ra-1',
    }),
  );
  await run(w, (tx) =>
    createAdjustment(tx, {
      customerId: c.id,
      branchId: w.branchId,
      kind: 'DEBIT',
      amount: '100',
      reason: 'freight',
      adjustmentDate: D4,
      idempotencyKey: 'ra-2',
    }),
  );

  const expected: [string, number][] = [
    ['2026-06-10', 0], // before the sale
    [D1, 2360],
    [D2, 1360],
    [D3, 1000],
    [D4, 1100],
    ['2026-07-30', 1100],
  ];
  for (const [asOn, owing] of expected) {
    const aging = await run(w, (tx) => receivablesAging(tx, asOn, {}));
    const open = Object.values(aging.totals).reduce((a, v) => a + num(v), 0);
    assert.equal(open, owing, `ageing as on ${asOn}`);
    const rec = await run(w, (tx) => receivablesReconciliation(tx, { asOn }));
    assert.equal(num(rec.subLedger), owing, `sub-ledger as on ${asOn}`);
    assert.equal(num(rec.glBalance), owing, `control account as on ${asOn}`);
    assert.equal(rec.reconciled, true, `reconciled as on ${asOn}: variance ${rec.variance}`);
  }
});
