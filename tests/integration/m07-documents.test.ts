import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { accruePurchasePoints, createCustomer } from '#customer';
import {
  FULL_SALES_ACCESS,
  acceptQuotation,
  cancelChallan,
  cancelDocument,
  convertToInvoice,
  createChallan,
  createQuotation,
  createSalesOrder,
  getChallan,
  getDocument,
  getInvoice,
  listChallans,
  listDocuments,
  markDelivered,
  markReturned,
  quotationToOrder,
  rejectQuotation,
  sendQuotation,
} from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M07 quotation (UC-122), sales order (UC-123), conversion to an invoice (UC-125) and delivery challan (UC-126) on real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const rows = async (w: World, sql: string, v: unknown[] = []) => (await run(w.ctx, (tx) => tx.query(sql, v))).rows as Record<string, any>[];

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
  for (const t of ['QUOTATION', 'SALES_ORDER', 'CHALLAN'])
    await db.admin.query(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, $4, '2026-27', $5)`, [
      w.tenantId,
      uuidv7(),
      w.branchId,
      t,
      `${t.slice(0, 3)}/`,
    ]);
  return w;
}
const body = (w: World, over: Record<string, unknown> = {}) => ({
  branchId: w.branchId,
  partyName: 'Patil Farm',
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '3' }],
  ...over,
});
const onHand = async (w: World) =>
  Number((await rows(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1`, [w.warehouseId]))[0]!.n);
let k = 0;
const key = () => `doc-${++k}`;
const cash = [{ mode: 'CASH', amount: '5000' }];

test('a quotation is priced by the POS engine, moves no stock, and goes DRAFT -> SENT -> ACCEPTED; a rejection needs a reason', async () => {
  const w = await world('q1');
  await refused(
    run(w.ctx, (tx) => createQuotation(tx, { branchId: w.branchId, lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1' }] })),
    'VALIDATION_FAILED',
  ); // no party
  await refused(
    run(w.ctx, (tx) => createQuotation(tx, body(w, { lines: [] }))),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createQuotation(tx, body(w, { validUntil: '2020-01-01' }))),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createQuotation(tx, body(w, { surprise: 1 }))),
    'VALIDATION_FAILED',
  );
  const q = await run(w.ctx, (tx) => createQuotation(tx, body(w, { validUntil: '2099-01-01' })));
  assert.equal(q.status, 'DRAFT');
  assert.match(q.number, /^QUO\//);
  assert.equal(q.total, '3540.00'); // 3 x 1000 + 18 % GST
  assert.equal(q.lines![0]!.unitPrice, '1000.0000');
  assert.equal(await onHand(w), 40, 'a quotation moves no stock');
  await refused(
    run(w.ctx, (tx) => acceptQuotation(tx, q.id)),
    'INVALID_TRANSITION',
  ); // not sent yet
  assert.equal((await run(w.ctx, (tx) => sendQuotation(tx, q.id))).status, 'SENT');
  assert.equal((await run(w.ctx, (tx) => acceptQuotation(tx, q.id))).status, 'ACCEPTED');
  assert.equal((await run(w.ctx, (tx) => acceptQuotation(tx, q.id))).status, 'ACCEPTED', 'accepting again is safe');
  const r = await run(w.ctx, (tx) => createQuotation(tx, body(w)));
  await refused(
    run(w.ctx, (tx) => rejectQuotation(tx, r.id, 'x')),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(w.ctx, (tx) => rejectQuotation(tx, r.id, 'price too high'))).reason, 'price too high');
  assert.equal((await run(w.ctx, (tx) => listDocuments(tx, 'QUOTATION', { status: 'REJECTED' }))).length, 1);
});

test('a quotation past its valid-until date is shown expired and can no longer be accepted or invoiced', async () => {
  const w = await world('q2');
  const q = await run(w.ctx, (tx) => createQuotation(tx, body(w, { validUntil: '2099-01-01' })));
  await run(w.ctx, (tx) => sendQuotation(tx, q.id));
  await db.admin.query(`UPDATE sales.sales_document SET valid_until = '2026-01-01' WHERE id = $1`, [q.id]);
  assert.equal((await run(w.ctx, (tx) => getDocument(tx, q.id, 'QUOTATION'))).expired, true);
  await refused(
    run(w.ctx, (tx) => acceptQuotation(tx, q.id)),
    'QUOTATION_EXPIRED',
  );
  await refused(
    run(w.ctx, (tx) => convertToInvoice(tx, q.id, 'QUOTATION', key(), { tenders: cash }, FULL_SALES_ACCESS)),
    'QUOTATION_EXPIRED',
  );
  await refused(
    run(w.ctx, (tx) => quotationToOrder(tx, q.id)),
    'QUOTATION_EXPIRED',
  );
});

test('an accepted quotation becomes an order, and an order is invoiced once: stock and books move at the invoice, the link is kept, a repeat is refused', async () => {
  const w = await world('q3');
  const q = await run(w.ctx, (tx) => createQuotation(tx, body(w, { validUntil: '2099-01-01' })));
  await run(w.ctx, (tx) => sendQuotation(tx, q.id));
  await run(w.ctx, (tx) => acceptQuotation(tx, q.id));
  const order = await run(w.ctx, (tx) => quotationToOrder(tx, q.id));
  assert.equal(order.status, 'OPEN');
  assert.equal(order.fromQuotationId, q.id);
  assert.equal((await run(w.ctx, (tx) => quotationToOrder(tx, q.id))).id, order.id, 'converting twice returns the same order');
  const after = await run(w.ctx, (tx) => getDocument(tx, q.id, 'QUOTATION'));
  assert.deepEqual([after.status, after.convertedType, after.convertedId], ['CONVERTED', 'ORDER', order.id]);
  assert.equal(await onHand(w), 40);
  const r = await run(w.ctx, (tx) => convertToInvoice(tx, order.id, 'ORDER', key(), { tenders: cash }, FULL_SALES_ACCESS));
  assert.equal(r.invoice.total, '3540.00');
  assert.equal(r.document.status, 'CONVERTED');
  assert.equal(r.document.convertedId, r.invoice.invoiceId);
  assert.equal(await onHand(w), 37, 'the invoice issued the stock');
  const inv = await run(w.ctx, (tx) => getInvoice(tx, r.invoice.invoiceId));
  assert.equal(inv.status, 'FINALIZED');
  const src = await rows(w, `SELECT source_type, source_id::text FROM sales.invoice WHERE id = $1`, [r.invoice.invoiceId]);
  assert.deepEqual([src[0]!.source_type, src[0]!.source_id], ['sales_order', order.id]);
  await refused(
    run(w.ctx, (tx) => convertToInvoice(tx, order.id, 'ORDER', key(), { tenders: cash }, FULL_SALES_ACCESS)),
    'ALREADY_CONVERTED',
  );
  assert.equal(await onHand(w), 37, 'no second issue');
});

test('a conversion that fails leaves the order open and moves nothing; a quotation can be invoiced directly; a cancelled order cannot', async () => {
  const w = await world('q4');
  const big = await run(w.ctx, (tx) => createSalesOrder(tx, body(w, { lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '500' }] })));
  await refused(
    run(w.ctx, (tx) => convertToInvoice(tx, big.id, 'ORDER', key(), { tenders: [{ mode: 'CASH', amount: '1000000' }] }, FULL_SALES_ACCESS)),
    'STOCK_INSUFFICIENT',
  );
  assert.equal((await run(w.ctx, (tx) => getDocument(tx, big.id, 'ORDER'))).status, 'OPEN');
  assert.equal(await onHand(w), 40);
  assert.equal((await run(w.ctx, (tx) => cancelDocument(tx, big.id, 'ORDER'))).status, 'CANCELLED');
  await refused(
    run(w.ctx, (tx) => convertToInvoice(tx, big.id, 'ORDER', key(), { tenders: cash }, FULL_SALES_ACCESS)),
    'INVALID_TRANSITION',
  );
  const q = await run(w.ctx, (tx) => createQuotation(tx, body(w, { lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1' }] })));
  await refused(
    run(w.ctx, (tx) => convertToInvoice(tx, q.id, 'QUOTATION', key(), { tenders: cash }, FULL_SALES_ACCESS)),
    'INVALID_TRANSITION',
  ); // a draft is not yet offered
  await run(w.ctx, (tx) => sendQuotation(tx, q.id));
  const r = await run(w.ctx, (tx) => convertToInvoice(tx, q.id, 'QUOTATION', key(), { tenders: cash }, FULL_SALES_ACCESS));
  assert.equal(r.invoice.total, '1180.00');
  const src = await rows(w, `SELECT source_type FROM sales.invoice WHERE id = $1`, [r.invoice.invoiceId]);
  assert.equal(src[0]!.source_type, 'quotation');
});

test('a registered customer is kept on the document and the invoice; the list filters by customer', async () => {
  const w = await world('q5');
  const c = await run(w.ctx, (tx) => createCustomer(tx, { name: 'Shinde Agro', mobile: '9000000555', village: 'Wadgaon' }));
  const o = await run(w.ctx, (tx) =>
    createSalesOrder(tx, {
      branchId: w.branchId,
      customerId: c.id,
      expectedDate: '2026-12-01',
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2' }],
    }),
  );
  assert.equal(o.customerId, c.id);
  assert.equal((await run(w.ctx, (tx) => listDocuments(tx, 'ORDER', { customerId: c.id }))).length, 1);
  assert.equal((await run(w.ctx, (tx) => listDocuments(tx, 'ORDER', { customerId: uuidv7() }))).length, 0);
  const r = await run(w.ctx, (tx) => convertToInvoice(tx, o.id, 'ORDER', key(), { tenders: cash }, FULL_SALES_ACCESS));
  assert.equal((await run(w.ctx, (tx) => getInvoice(tx, r.invoice.invoiceId))).customerId, c.id);
});

test('delivery challan: raised for an invoice, delivered with a receiver, one live challan per document, return frees it again', async () => {
  const w = await world('d1');
  const o = await run(w.ctx, (tx) => createSalesOrder(tx, body(w)));
  const inv = (await run(w.ctx, (tx) => convertToInvoice(tx, o.id, 'ORDER', key(), { tenders: cash }, FULL_SALES_ACCESS))).invoice.invoiceId;
  await refused(
    run(w.ctx, (tx) => createChallan(tx, { sourceType: 'INVOICE', sourceId: inv })),
    'VALIDATION_FAILED',
  ); // vehicle is required
  await refused(
    run(w.ctx, (tx) => createChallan(tx, { sourceType: 'INVOICE', sourceId: uuidv7(), vehicleNo: 'MH12AB1234' })),
    'NOT_FOUND',
  );
  const c = await run(w.ctx, (tx) =>
    createChallan(tx, { sourceType: 'INVOICE', sourceId: inv, vehicleNo: 'MH12AB1234', transporter: 'Sai Transport', driverName: 'Ravi' }),
  );
  assert.equal(c.status, 'DISPATCHED');
  assert.match(c.number, /^CHA\//);
  assert.equal(c.lines![0]!.qty, '3.000000');
  await refused(
    run(w.ctx, (tx) => createChallan(tx, { sourceType: 'INVOICE', sourceId: inv, vehicleNo: 'MH12AB1234' })),
    'CHALLAN_EXISTS',
  );
  await refused(
    run(w.ctx, (tx) => markDelivered(tx, c.id, {})),
    'VALIDATION_FAILED',
  );
  const done = await run(w.ctx, (tx) => markDelivered(tx, c.id, { receivedByName: 'Suresh Patil' }));
  assert.deepEqual([done.status, done.receivedByName], ['DELIVERED', 'Suresh Patil']);
  assert.ok(done.deliveredAt);
  assert.equal((await run(w.ctx, (tx) => markDelivered(tx, c.id, { receivedByName: 'Suresh Patil' }))).status, 'DELIVERED', 'repeat is safe');
  await refused(
    run(w.ctx, (tx) => cancelChallan(tx, c.id)),
    'INVALID_TRANSITION',
  ); // after delivery use a return
  await refused(
    run(w.ctx, (tx) => markReturned(tx, c.id, 'x')),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(w.ctx, (tx) => markReturned(tx, c.id, 'wrong product delivered'))).status, 'RETURNED');
  const again = await run(w.ctx, (tx) => createChallan(tx, { sourceType: 'INVOICE', sourceId: inv, vehicleNo: 'MH12CD5678' }));
  assert.equal((await run(w.ctx, (tx) => cancelChallan(tx, again.id))).status, 'CANCELLED');
  assert.equal((await run(w.ctx, (tx) => listChallans(tx, { sourceId: inv }))).length, 2);
});

test('a challan can be raised for an open order before it is invoiced; a cancelled invoice or order is refused', async () => {
  const w = await world('d2');
  const o = await run(w.ctx, (tx) => createSalesOrder(tx, body(w)));
  const c = await run(w.ctx, (tx) => createChallan(tx, { sourceType: 'ORDER', sourceId: o.id, vehicleNo: 'MH14XY0001' }));
  assert.equal(c.sourceType, 'ORDER');
  assert.equal(c.sourceNumber, o.number);
  await run(w.ctx, (tx) => cancelDocument(tx, o.id, 'ORDER'));
  const o2 = await run(w.ctx, (tx) => createSalesOrder(tx, body(w)));
  await run(w.ctx, (tx) => cancelDocument(tx, o2.id, 'ORDER'));
  await refused(
    run(w.ctx, (tx) => createChallan(tx, { sourceType: 'ORDER', sourceId: o2.id, vehicleNo: 'MH14XY0002' })),
    'INVALID_TRANSITION',
  );
});

test('tenant isolation and branch scope: another franchise, or a user outside the branch, gets not found', async () => {
  const a = await world('i1');
  const b = await world('i2');
  const q = await run(a.ctx, (tx) => createQuotation(tx, body(a)));
  const o = await run(a.ctx, (tx) => createSalesOrder(tx, body(a)));
  const c = await run(a.ctx, (tx) => createChallan(tx, { sourceType: 'ORDER', sourceId: o.id, vehicleNo: 'MH14XY0003' }));
  await refused(
    run(b.ctx, (tx) => getDocument(tx, q.id, 'QUOTATION')),
    'NOT_FOUND',
  );
  await refused(
    run(b.ctx, (tx) => getChallan(tx, c.id)),
    'NOT_FOUND',
  );
  await refused(
    run(a.ctx, (tx) => getDocument(tx, q.id, 'QUOTATION', [uuidv7()])),
    'NOT_FOUND',
  );
  await refused(
    run(a.ctx, (tx) => getDocument(tx, q.id, 'ORDER')),
    'NOT_FOUND',
  ); // a quotation is not an order
  await refused(
    run(a.ctx, (tx) => createQuotation(tx, body(a), FULL_SALES_ACCESS, undefined, [uuidv7()])),
    'NOT_FOUND',
  );
  assert.equal((await run(b.ctx, (tx) => listDocuments(tx, 'QUOTATION', {}))).length, 0);
});

// ---- UC-134 loyalty points earned at the sale -----------------------------------------------------------------------------------------------------
test('UC-134: with the setting on, the sale credits 1 point per 100 rupees at once; the recompute adds nothing; off, no points; a walk-in sale is unaffected', async () => {
  const w = await world('l1');
  const c = await run(w.ctx, (tx) => createCustomer(tx, { name: 'Jadhav Agro', mobile: '9000000777', village: 'Wadgaon' }));
  const points = async () =>
    Number((await rows(w, `SELECT coalesce(max(points),0)::text AS p FROM customer.loyalty_account WHERE customer_id = $1`, [c.id]))[0]!.p);
  const sell = async (qty: string, customerId?: string) => {
    const o = await run(w.ctx, (tx) =>
      createSalesOrder(tx, {
        branchId: w.branchId,
        ...(customerId ? { customerId } : { partyName: 'Walk-in' }),
        lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty }],
      }),
    );
    return run(w.ctx, (tx) => convertToInvoice(tx, o.id, 'ORDER', key(), { tenders: [{ mode: 'CASH', amount: '100000' }] }, FULL_SALES_ACCESS));
  };
  await sell('10', c.id); // setting off: 11800 spent, nothing credited at the sale
  assert.equal(await points(), 0);
  await db.admin.query(`INSERT INTO org.franchise_setting (tenant_id, key, value) VALUES ($1, 'sales.loyalty_earn_on_sale', 'true')`, [w.tenantId]);
  await sell('5', c.id); // lifetime 17700 -> 177 points, credited by this sale
  assert.equal(await points(), 177);
  await sell('1', c.id); // +1180 -> 188 in total (floor of 188.8)
  assert.equal(await points(), 188);
  const again = await run(w.ctx, (tx) => accruePurchasePoints(tx, c.id, '18880'));
  assert.equal(again, 0, 'the recompute finds nothing left to credit');
  await sell('2'); // a walk-in sale has no points and no error
  assert.equal(await points(), 188);
  const led = await rows(w, `SELECT sum(points)::int AS p FROM customer.loyalty_ledger WHERE customer_id = $1`, [c.id]);
  assert.equal(led[0]!.p, 188, 'the ledger agrees with the account');
});
