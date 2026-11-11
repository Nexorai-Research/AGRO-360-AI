import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { createCustomer, customerOpenDocuments } from '#customer';
import type { OpenDocumentsPort } from '#customer';
import { cancelDocument, createQuotation, createSalesOrder, listDocuments, rejectQuotation, sendQuotation } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M08 Customer 360 (UC-145): the open orders and quotations of one customer, read through a port wired from M07, own franchise only.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);

const port: OpenDocumentsPort = {
  list: async (tx, kind, customerId) =>
    (await listDocuments(tx, kind, { customerId })).map((d) => ({
      id: d.id,
      kind: d.kind,
      number: d.number,
      status: d.status,
      total: d.total,
      validUntil: d.validUntil,
      expectedDate: d.expectedDate,
      expired: d.expired,
    })),
};
async function world(code: string): Promise<World> {
  const w = await seedWorld(db, { code, stockOld: '20', stockNew: '20' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, '2026-01-01', '1200', '1000')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  for (const t of ['QUOTATION', 'SALES_ORDER'])
    await db.admin.query(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, $4, '2026-27', $5)`, [
      w.tenantId,
      uuidv7(),
      w.branchId,
      t,
      `${t.slice(0, 3)}/`,
    ]);
  return w;
}
const doc = (w: World, customerId: string, qty: string) => ({ branchId: w.branchId, customerId, lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty }] });

test('the 360 view lists the customer open orders and quotations; converted, cancelled and rejected ones drop out; the total adds the open orders', async () => {
  const w = await world('o1');
  const c = await run(w.ctx, (tx) => createCustomer(tx, { name: 'Patil Farmer', mobile: '9876500001', village: 'Baramati' }, 'quick'));
  const other = await run(w.ctx, (tx) => createCustomer(tx, { name: 'Other Farmer', mobile: '9876500002', village: 'Baramati' }, 'quick'));
  const none = await run(w.ctx, (tx) => customerOpenDocuments(tx, c.id, port));
  assert.deepEqual([none.available, none.orders.length, none.quotations.length, none.openOrderValue], [true, 0, 0, '0.00']);
  assert.equal((await run(w.ctx, (tx) => customerOpenDocuments(tx, c.id))).available, false, 'without the port the section says it is not available');

  const o1 = await run(w.ctx, (tx) => createSalesOrder(tx, doc(w, c.id, '2')));
  const o2 = await run(w.ctx, (tx) => createSalesOrder(tx, doc(w, c.id, '1')));
  await run(w.ctx, (tx) => createSalesOrder(tx, doc(w, other.id, '5'))); // another customer
  const q1 = await run(w.ctx, (tx) => createQuotation(tx, doc(w, c.id, '1')));
  const q2 = await run(w.ctx, (tx) => createQuotation(tx, doc(w, c.id, '1')));
  await run(w.ctx, (tx) => sendQuotation(tx, q2.id));
  await run(w.ctx, (tx) => rejectQuotation(tx, q2.id, 'price too high for the buyer'));

  const v = await run(w.ctx, (tx) => customerOpenDocuments(tx, c.id, port));
  assert.deepEqual(v.orders.map((d) => d.id).sort(), [o1.id, o2.id].sort());
  assert.deepEqual(
    v.quotations.map((d) => d.id),
    [q1.id],
    'a rejected quotation is not open',
  );
  assert.equal(v.openOrderValue, (Number(o1.total) + Number(o2.total)).toFixed(2));

  await run(w.ctx, (tx) => cancelDocument(tx, o2.id, 'ORDER'));
  const after = await run(w.ctx, (tx) => customerOpenDocuments(tx, c.id, port));
  assert.deepEqual(
    after.orders.map((d) => d.id),
    [o1.id],
    'a cancelled order is not open',
  );
  assert.equal(after.openOrderValue, Number(o1.total).toFixed(2));
});

test('another franchise cannot see the customer or its documents', async () => {
  const a = await world('o2');
  const b = await world('o3');
  const c = await run(a.ctx, (tx) => createCustomer(tx, { name: 'Shinde Farmer', mobile: '9876500003', village: 'Baramati' }, 'quick'));
  await run(a.ctx, (tx) => createSalesOrder(tx, doc(a, c.id, '1')));
  await refused(
    run(b.ctx, (tx) => customerOpenDocuments(tx, c.id, port)),
    'NOT_FOUND',
  );
});
