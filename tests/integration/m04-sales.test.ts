import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import type { FinalizeInvoiceCommand } from '#sales';
import { createPriceList, publishPriceList, setAssignments, setPriceItems, setUnits } from '#catalogue';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// The sale takes its units, prices and farmer identity rules from the product master (M04): UC-051 units, UC-057 price resolution, UC-063/064 farmer reference.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const onHand = async (w: World) => Number((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance`))[0]!.n);
const today = async (w: World) => (await q(w, `SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`))[0]!.d as string;
const sale = (
  w: World,
  key: string,
  date: string,
  over: Partial<FinalizeInvoiceCommand> = {},
  line: Partial<FinalizeInvoiceCommand['lines'][number]> = {},
): FinalizeInvoiceCommand => ({
  idempotencyKey: key,
  branchId: w.branchId,
  invoiceDate: date,
  tenderMode: 'CASH',
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', ...line }],
  ...over,
});
const price = (w: World, mrp = '300', selling = '250') =>
  db.admin.query(`INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, '2026-01-01', $4, $5)`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
    mrp,
    selling,
  ]);

test('quantity entered in another unit is converted to the base unit; a too-precise quantity is refused with nothing consumed (UC-051)', async () => {
  const w = await seedWorld(db, { code: 'm4u' });
  const pkt = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.uom (tenant_id, id, code, name, "precision") VALUES ($1, $2, 'PKT', 'Packet', 0)`, [w.tenantId, pkt]);
  await run(w, (tx) => setUnits(tx, w.skuId, { units: [{ uomId: pkt, factor: '2.5' }] }));
  const before = await onHand(w);
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'u-frac', '2026-06-15', {}, { qty: '1.5', uomId: pkt, unitPrice: '100' })), 'QUANTITY_PRECISION');
  assert.equal(await onHand(w), before);
  assert.equal((await q(w, `SELECT 1 FROM sales.invoice`)).length, 0);
  await finalizeInvoice(db.app, w.ctx, sale(w, 'u-ok', '2026-06-15', {}, { qty: '2', uomId: pkt, unitPrice: '100' }));
  assert.equal(await onHand(w), before - 5, '2 packets of 2.5 kg leave stock as 5 kg');
  const line = (await q(w, `SELECT qty_base::text AS q, line_total::text AS t FROM sales.invoice_line`))[0]!;
  assert.equal(Number(line.q), 5);
  assert.equal(Number(line.t), 500);
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'u-unknown', '2026-06-15', {}, { qty: '1', uomId: uuidv7(), unitPrice: '100' })), 'VALIDATION_FAILED');
});

test('a line without a typed price takes the resolved one - customer list, then category list, then the default - and remembers the list (UC-057)', async () => {
  const w = await seedWorld(db, { code: 'm4p', stockOld: '10', stockNew: '10' });
  await price(w);
  const d = await today(w);
  const customer = uuidv7();
  const category = uuidv7();
  const other = uuidv7();
  // customers are real records now (M08); the price lists reference them by id
  for (const [id, code, mobile] of [
    [customer, 'CUS-00001', '9000000001'],
    [other, 'CUS-00002', '9000000002'],
  ] as const)
    await db.admin.query(`INSERT INTO customer.customer (tenant_id, id, code, name, name_norm, mobile) VALUES ($1, $2, $3, $3, $3, $4)`, [
      w.tenantId,
      id,
      code,
      mobile,
    ]);
  const list = async (code: string, kind: 'DEALER' | 'WHOLESALE', fixed: string, scope: 'CUSTOMER' | 'CUSTOMER_CATEGORY', ref: string) => {
    let l = await run(w, (tx) => createPriceList(tx, { code, name: code, kind }));
    const items = await run(w, (tx) => setPriceItems(tx, l.id, { items: [{ skuId: w.skuId, price: fixed }] }, l.version));
    const asg = await run(w, (tx) => setAssignments(tx, l.id, { assignments: [{ scope, refId: ref }] }, items.version));
    l = await run(w, (tx) => publishPriceList(tx, l.id, { effectiveFrom: d }, asg.version));
    return l;
  };
  await list('DEALER', 'DEALER', '200', 'CUSTOMER', customer);
  await list('WHOLE', 'WHOLESALE', '220', 'CUSTOMER_CATEGORY', category);
  const lineOf = async (key: string, over: Partial<FinalizeInvoiceCommand>) => {
    await finalizeInvoice(db.app, w.ctx, sale(w, key, d, over));
    return (
      await q(
        w,
        `SELECT l.unit_price::text AS p, l.price_list_code AS c, l.price_list_revision AS r FROM sales.invoice_line l JOIN sales.invoice i ON i.id = l.invoice_id WHERE i.idempotency_key = $1`,
        [key],
      )
    )[0]!;
  };
  const dealer = await lineOf('p-dealer', { customerId: customer, customerCategoryId: category });
  assert.deepEqual([Number(dealer.p), dealer.c, dealer.r], [200, 'DEALER', 1], 'the customer list beats the category list');
  const cat = await lineOf('p-cat', { customerId: other, customerCategoryId: category });
  assert.deepEqual([Number(cat.p), cat.c], [220, 'WHOLE']);
  const def = await lineOf('p-def', { customerId: other });
  assert.deepEqual([Number(def.p), def.c], [250, null], 'no list -> the default selling price, no list remembered');
});

test('a typed price may not exceed the MRP of an MRP-controlled product; a product with no price cannot be sold without a typed one (UC-047/057)', async () => {
  const w = await seedWorld(db, { code: 'm4m' });
  const d = '2026-06-15';
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'm-noprice', d)), 'PRICE_NOT_FOUND');
  await price(w);
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'm-over', d, {}, { unitPrice: '350' }), FULL_SALES_ACCESS), 'PRICE_ABOVE_MRP');
  await finalizeInvoice(db.app, w.ctx, sale(w, 'm-at', d, {}, { unitPrice: '300' }), FULL_SALES_ACCESS);
  await db.admin.query(`UPDATE catalogue.sku SET mrp_controlled = false WHERE id = $1`, [w.skuId]);
  await finalizeInvoice(db.app, w.ctx, sale(w, 'm-free', d, {}, { unitPrice: '350' }), FULL_SALES_ACCESS); // a non-MRP item has no ceiling
  assert.equal((await q(w, `SELECT 1 FROM sales.invoice`)).length, 2);
});

test('a product that needs the farmer identity refuses the sale without a reference, and stores it when given (UC-063/064)', async () => {
  const w = await seedWorld(db, { code: 'm4f' });
  await db.admin.query(`UPDATE catalogue.sku SET requires_farmer_id = true WHERE id = $1`, [w.skuId]);
  const before = await onHand(w);
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'f-none', '2026-06-15', {}, { unitPrice: '250' })), 'VALIDATION_FAILED');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'f-blank', '2026-06-15', { farmerRef: '   ' }, { unitPrice: '250' })), 'VALIDATION_FAILED');
  assert.equal(await onHand(w), before);
  await finalizeInvoice(db.app, w.ctx, sale(w, 'f-ok', '2026-06-15', { farmerRef: 'AADHAAR-XXXX-1234' }, { unitPrice: '250' }));
  assert.equal((await q(w, `SELECT farmer_ref FROM sales.invoice`))[0]!.farmer_ref, 'AADHAAR-XXXX-1234');
});
