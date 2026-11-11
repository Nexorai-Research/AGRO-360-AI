import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import type { FinalizeInvoiceCommand } from '#sales';
import {
  cancelLoading,
  completeLoading,
  createLoading,
  deleteReorderRule,
  getLoading,
  listAlerts,
  listLoading,
  lowStockRequisitionDraft,
  quickStock,
  runStockJobs,
  saveReorderRules,
  suggestReorder,
} from '#inventory';
import type { StockAccess } from '#inventory';
import { createRequisition, leadDaysForProduct, openLowStockRequisition } from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M05 leftovers on real PostgreSQL: batch chosen at the till (UC-069), POS quick stock (UC-068), requisition from a low-stock alert (UC-076), the scheduled stock job (UC-077),
// supplier lead time into the reorder suggestion (UC-302) and the loading / unloading record (UC-G06).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const ALL: StockAccess = { canSeeValue: true, scope: [] };
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const D = '2026-06-15';
const price = (w: World) =>
  db.admin.query(`INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, '2026-01-01', 300, 250)`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
  ]);
const sale = (w: World, key: string, line: Record<string, unknown> = {}): FinalizeInvoiceCommand => ({
  idempotencyKey: key,
  branchId: w.branchId,
  invoiceDate: D,
  tenderMode: 'CASH',
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', ...line }],
});
const batchOf = async (invoiceId: string) =>
  (await db.admin.query(`SELECT batch_id::text AS b FROM sales.invoice_line WHERE invoice_id = $1`, [invoiceId])).rows[0].b as string;

test('UC-069 the cashier picks the batch: it is taken from that batch only; with FEFO enforced a later batch needs a reason and the override right', async () => {
  const w = await seedWorld(db, { code: 'l1' });
  await price(w);
  const free = await finalizeInvoice(db.app, w.ctx, sale(w, 'b-1', { batchId: w.batchNew }), FULL_SALES_ACCESS);
  assert.equal(await batchOf(free.result.invoiceId), w.batchNew, 'FEFO not enforced: free choice');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'b-2', { batchId: uuidv7() }), FULL_SALES_ACCESS), 'BATCH_NOT_SELLABLE');
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'b-3', { batchId: w.batchOld, qty: '6' }), FULL_SALES_ACCESS), 'STOCK_INSUFFICIENT'); // the chosen batch has 5
  await db.admin.query(`INSERT INTO org.franchise_setting (tenant_id, key, value) VALUES ($1, 'inventory.fefo_enforced', 'true'::jsonb)`, [w.tenantId]);
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 'b-4', { batchId: w.batchNew }), FULL_SALES_ACCESS), 'FEFO_OVERRIDE_REASON_REQUIRED');
  const noRight = { ...FULL_SALES_ACCESS, fefoOverride: false };
  await refused(
    finalizeInvoice(db.app, w.ctx, sale(w, 'b-5', { batchId: w.batchNew, fefoOverrideReason: 'customer wants fresh stock' }), noRight),
    'FORBIDDEN',
  );
  const ok = await finalizeInvoice(db.app, w.ctx, sale(w, 'b-6', { batchId: w.batchNew, fefoOverrideReason: 'customer wants fresh stock' }), FULL_SALES_ACCESS);
  assert.equal(await batchOf(ok.result.invoiceId), w.batchNew);
  assert.equal(
    (await db.admin.query(`SELECT count(*)::int AS n FROM shared.audit_event WHERE tenant_id = $1 AND action = 'inventory.fefo.override'`, [w.tenantId]))
      .rows[0].n,
    1,
  );
  const earliest = await finalizeInvoice(db.app, w.ctx, sale(w, 'b-7', { batchId: w.batchOld }), FULL_SALES_ACCESS);
  assert.equal(await batchOf(earliest.result.invoiceId), w.batchOld, 'the earliest-expiring batch needs no reason');
  const auto = await finalizeInvoice(db.app, w.ctx, sale(w, 'b-8'), FULL_SALES_ACCESS);
  assert.equal(await batchOf(auto.result.invoiceId), w.batchOld, 'no batch named: FEFO as before');
});

test('UC-068 quick stock: on hand and available at the branch by batch with expiry, sellable warehouses only, no cost; another franchise sees nothing', async () => {
  const w = await seedWorld(db, { code: 'l2' });
  const other = await seedWorld(db, { code: 'l3' });
  const q = await run(w.ctx, (tx) => quickStock(tx, [], w.skuId, w.branchId));
  assert.deepEqual([q.onHand, q.available], ['10.000000', '10.000000']);
  assert.equal(q.batches.length, 2);
  assert.deepEqual(q.batches.map((b) => b.expiryDate).sort(), ['2027-03-31', '2028-03-31']);
  assert.ok(!JSON.stringify(q).includes('avgCost') && !JSON.stringify(q).includes('value'));
  assert.equal((await run(w.ctx, (tx) => quickStock(tx, [uuidv7()], w.skuId, w.branchId))).batches.length, 0, 'outside the cashier scope');
  assert.equal((await run(other.ctx, (tx) => quickStock(tx, [], w.skuId, w.branchId))).batches.length, 0);
});

test('UC-076 a low-stock alert gives a requisition draft sized by the reorder rule; one is open per product and branch; a closed alert gives none', async () => {
  const w = await seedWorld(db, { code: 'l4' });
  await refused(
    run(w.ctx, (tx) => lowStockRequisitionDraft(tx, ALL, uuidv7())),
    'NOT_FOUND',
  );
  await run(w.ctx, (tx) =>
    saveReorderRules(tx, ALL, { rules: [{ skuId: w.skuId, branchId: w.branchId, minQty: '1', reorderLevel: '12', maxQty: '40', reorderQty: '20' }] }),
  );
  const alert = (await run(w.ctx, (tx) => listAlerts(tx, ALL, { type: 'LOW_STOCK', status: 'OPEN' }))).items[0]!;
  const d = await run(w.ctx, (tx) => lowStockRequisitionDraft(tx, ALL, alert.id));
  assert.deepEqual([d.skuId, d.branchId, d.qty], [w.skuId, w.branchId, '20']);
  assert.equal(await run(w.ctx, (tx) => openLowStockRequisition(tx, w.skuId, w.branchId)), null);
  const req = await run(w.ctx, (tx) =>
    createRequisition(tx, { branchId: d.branchId, source: 'LOW_STOCK', reason: d.basis, lines: [{ skuId: d.skuId, qty: d.qty }] }),
  );
  assert.equal(req.source, 'LOW_STOCK');
  assert.equal(
    (await run(w.ctx, (tx) => openLowStockRequisition(tx, w.skuId, w.branchId)))?.id,
    req.id,
    'the controller refuses a second one while this is open',
  );
  await refused(
    run(w.ctx, (tx) => lowStockRequisitionDraft(tx, { canSeeValue: false, scope: [uuidv7()] }, alert.id)),
    'NOT_FOUND',
  );
  await run(w.ctx, (tx) => deleteReorderRule(tx, ALL, w.skuId, w.branchId));
  await refused(
    run(w.ctx, (tx) => lowStockRequisitionDraft(tx, ALL, alert.id)),
    'INVALID_TRANSITION',
  );
});

test('UC-077 the scheduled stock job runs without a signed-in user and is safe to repeat', async () => {
  const w = await seedWorld(db, { code: 'l5' });
  await db.admin.query(`UPDATE inventory.batch SET expiry_date = '2020-01-01' WHERE id = $1`, [w.batchOld]);
  const system = { ...w.ctx, actorId: null } as RequestContext;
  const first = await run(system, (tx) => runStockJobs(tx));
  assert.equal(first.expired, 1);
  assert.equal((await run(system, (tx) => runStockJobs(tx))).expired, 0, 'a second pass changes nothing');
});

test('UC-302 the reorder suggestion uses the product lead time from the supplier history when none is given; a stated one wins', async () => {
  const w = await seedWorld(db, { code: 'l6' });
  const port = async () => ({ days: 10, source: 'OBSERVED' as const });
  const q = { skuId: w.skuId, branchId: w.branchId };
  const none = await run(w.ctx, (tx) => suggestReorder(tx, ALL, q));
  assert.deepEqual([none.leadTimeDays, none.leadTimeSource], [7, 'DEFAULT']);
  const fromHistory = await run(w.ctx, (tx) => suggestReorder(tx, ALL, q, port));
  assert.deepEqual([fromHistory.leadTimeDays, fromHistory.leadTimeSource], [10, 'OBSERVED']);
  const stated = await run(w.ctx, (tx) => suggestReorder(tx, ALL, { ...q, leadTimeDays: 4 }, port));
  assert.deepEqual([stated.leadTimeDays, stated.leadTimeSource], [4, 'REQUESTED']);
  assert.equal(await run(w.ctx, (tx) => leadDaysForProduct(tx, w.skuId)), null, 'a product never ordered has no history');
});

test('UC-G06 a loading record names the vehicle, driver, workers and goods; it is completed or cancelled once; it moves no stock; another franchise cannot see it', async () => {
  const w = await seedWorld(db, { code: 'l7' });
  const other = await seedWorld(db, { code: 'l8' });
  const body = {
    warehouseId: w.warehouseId,
    direction: 'UNLOADING',
    vehicleNo: 'mh 12 ab 1234',
    driverName: 'Ramesh',
    workers: ['Suresh', 'Mahesh'],
    sourceType: 'GRN',
    sourceId: uuidv7(),
    lines: [{ skuId: w.skuId, qty: '40', packages: 40 }],
  };
  await refused(
    run(w.ctx, (tx) => createLoading(tx, ALL, { ...body, vehicleNo: '' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createLoading(tx, ALL, { ...body, direction: 'MOVING' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createLoading(tx, ALL, { ...body, sourceId: undefined })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createLoading(tx, ALL, { ...body, lines: [{ skuId: uuidv7(), qty: '1' }] })),
    'VALIDATION_FAILED',
  );
  const before = (await db.admin.query(`SELECT sum(on_hand)::text AS n FROM inventory.stock_balance WHERE tenant_id = $1`, [w.tenantId])).rows[0].n;
  const r = await run(w.ctx, (tx) => createLoading(tx, ALL, body));
  assert.equal(r.status, 'OPEN');
  assert.equal(r.vehicleNo, 'MH12AB1234');
  assert.deepEqual(r.workers, ['Suresh', 'Mahesh']);
  assert.equal(r.lines![0]!.qty, '40.000000');
  const done = await run(w.ctx, (tx) => completeLoading(tx, ALL, r.id));
  assert.equal(done.status, 'COMPLETED');
  assert.ok(done.finishedAt);
  await refused(
    run(w.ctx, (tx) => cancelLoading(tx, ALL, r.id)),
    'INVALID_TRANSITION',
  );
  assert.equal((await run(w.ctx, (tx) => completeLoading(tx, ALL, r.id))).status, 'COMPLETED', 'repeating is safe');
  assert.equal(
    (await db.admin.query(`SELECT sum(on_hand)::text AS n FROM inventory.stock_balance WHERE tenant_id = $1`, [w.tenantId])).rows[0].n,
    before,
    'no stock moved',
  );
  assert.equal((await run(w.ctx, (tx) => listLoading(tx, ALL, { sourceId: body.sourceId }))).length, 1);
  await refused(
    run(other.ctx, (tx) => getLoading(tx, ALL, r.id)),
    'NOT_FOUND',
  );
  assert.equal((await run(other.ctx, (tx) => listLoading(tx, ALL, {}))).length, 0);
});
