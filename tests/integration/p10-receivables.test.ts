import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { createCustomer } from '#customer';
import { createReceipt, createTerm, getCreditAccount, receivablesAging, receivablesReconciliation, setCreditLimit } from '#credit';
import { partyBalance } from '#finance';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 10 WP-10-03: a customer who has paid MORE than the dues holds an on-account advance. The receivables control account must still reconcile with the sub-ledger, and the ageing must
// show that customer, as it does for the supplier side.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);

test('a customer who paid more than the dues: the advance is in the ageing and the receivables reconcile with the control account', async () => {
  const w = await seedWorld(db, { code: 'p10r', stockOld: '40', stockNew: '40' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  const c = await run(w, (tx) => createCustomer(tx, { name: 'Overpaying Farmer', mobile: '9400000077', village: 'Wadgaon' }));
  const term = await run(w, (tx) => createTerm(tx, { name: 'Net 30', kind: 'NET_DAYS', days: 30 }));
  await run(w, async (tx) =>
    setCreditLimit(tx, c.id, { creditLimit: '50000', termId: term.id }, (await getCreditAccount(tx, c.id)).version, {
      canExceedRoleLimit: true,
      roleLimit: null,
    }),
  );
  await finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: `p10r-${uuidv7()}`,
      branchId: w.branchId,
      invoiceDate: '2026-06-15',
      tenders: [],
      customerId: c.id,
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
    },
    FULL_SALES_ACCESS,
  ); // 2360 on credit
  await run(w, (tx) =>
    createReceipt(tx, { customerId: c.id, branchId: w.branchId, receiptDate: '2026-06-20', modeCode: 'UPI', amount: '5000', reference: 'ADV-1' }),
  ); // 2360 settles, 2640 stays on account
  assert.equal(Number(await run(w, (tx) => partyBalance(tx, 'CUSTOMER', c.id))), -2640);
  const ag = await run(w, (tx) => receivablesAging(tx, '2026-06-30', {}));
  const mine = ag.rows.find((r) => r.customerId === c.id);
  assert.ok(mine, 'the customer with an on-account advance is listed');
  assert.equal(Number(mine!.onAccount), 2640);
  const rec = await run(w, (tx) => receivablesReconciliation(tx, { asOn: '2026-06-30' }));
  assert.equal(rec.reconciled, true, JSON.stringify(rec));
});
