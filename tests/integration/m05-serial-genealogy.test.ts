import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  batchGenealogy,
  getSerial,
  issueForSale,
  listSerials,
  movementGenealogy,
  receiveStock,
  registerSerials,
  returnSerial,
  scanBarcode,
  scrapSerial,
  sellSerial,
} from '#inventory';
import type { StockAccess } from '#inventory';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M05 serial numbers (UC-083), barcode scan (UC-089) and movement genealogy (UC-308) on real PostgreSQL.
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
const reg = (w: World, serials: string[], extra: Record<string, unknown> = {}) =>
  run(w.ctx, (tx) => registerSerials(tx, ALL, { skuId: w.skuId, warehouseId: w.warehouseId, batchId: w.batchOld, serials, ...extra }));

test('serials: unique per product, never more than the stock, IN_STOCK -> SOLD with the sale and buyer -> back on return, scrap needs a reason, every step is on the trail', async () => {
  const w = await seedWorld(db, { code: 'sn1' }); // old batch holds 5
  const r = await reg(w, ['SN-001', 'SN-002', 'SN-003'], { sourceType: 'grn', sourceId: uuidv7() });
  assert.equal(r.registered, 3);
  await refused(reg(w, ['SN-003']), 'DUPLICATE_SERIAL');
  await refused(reg(w, ['SN-010', 'SN-010']), 'VALIDATION_FAILED');
  await refused(reg(w, ['bad serial!']), 'VALIDATION_FAILED');
  await refused(reg(w, ['SN-004', 'SN-005', 'SN-006']), 'SERIAL_EXCEEDS_STOCK'); // 3 + 3 > 5
  await refused(
    run(w.ctx, (tx) => registerSerials(tx, ALL, { skuId: w.skuId, warehouseId: w.warehouseId, batchId: uuidv7(), serials: ['SN-X'] })),
    'STOCK_INSUFFICIENT',
  );
  const sale = uuidv7();
  const buyer = uuidv7();
  const sold = await run(w.ctx, (tx) =>
    sellSerial(tx, ALL, { skuId: w.skuId, serialNo: 'SN-001', sourceType: 'sales.invoice', sourceId: sale, partyId: buyer }),
  );
  assert.equal(sold.status, 'SOLD');
  assert.equal(sold.soldPartyId, buyer);
  await refused(
    run(w.ctx, (tx) => sellSerial(tx, ALL, { skuId: w.skuId, serialNo: 'SN-001', sourceType: 'sales.invoice', sourceId: uuidv7() })),
    'SERIAL_NOT_IN_STOCK',
  );
  await refused(
    run(w.ctx, (tx) => returnSerial(tx, ALL, { skuId: w.skuId, serialNo: 'SN-002', warehouseId: w.warehouseId })),
    'SERIAL_NOT_SOLD',
  );
  assert.equal((await run(w.ctx, (tx) => listSerials(tx, ALL, { soldSourceId: sale }))).length, 1, 'who bought which serial');
  const back = await run(w.ctx, (tx) => returnSerial(tx, ALL, { skuId: w.skuId, serialNo: 'SN-001', warehouseId: w.warehouseId, note: 'customer returned' }));
  assert.equal(back.status, 'IN_STOCK');
  assert.equal(back.soldSourceId, null);
  await refused(
    run(w.ctx, (tx) => scrapSerial(tx, ALL, { skuId: w.skuId, serialNo: 'SN-002', reason: 'x' })),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(w.ctx, (tx) => scrapSerial(tx, ALL, { skuId: w.skuId, serialNo: 'SN-002', reason: 'water damage' }))).status, 'SCRAPPED');
  const trail = (await run(w.ctx, (tx) => getSerial(tx, ALL, w.skuId, 'SN-001'))).history!.map((h) => h.event);
  assert.deepEqual(trail, ['RECEIVED', 'SOLD', 'RETURNED']);
  assert.equal((await run(w.ctx, (tx) => listSerials(tx, ALL, { status: 'IN_STOCK', skuId: w.skuId }))).length, 2);
  await assert.rejects(
    db.admin.query(`UPDATE inventory.serial_event SET note = 'x' WHERE tenant_id = $1`, [w.tenantId]),
    /IMMUTABLE|immutable|not allowed|denied/i,
  );
});

test('serials: another franchise or a branch outside the scope sees nothing; the same number may exist on another product', async () => {
  const a = await seedWorld(db, { code: 'sn2' });
  const b = await seedWorld(db, { code: 'sn3' });
  await reg(a, ['SN-A1']);
  await refused(
    run(b.ctx, (tx) => getSerial(tx, ALL, a.skuId, 'SN-A1')),
    'NOT_FOUND',
  );
  await refused(
    run(a.ctx, (tx) => getSerial(tx, { canSeeValue: false, scope: [uuidv7()] }, a.skuId, 'SN-A1')),
    'NOT_FOUND',
  );
  assert.equal((await run(b.ctx, (tx) => listSerials(tx, ALL, {}))).length, 0);
  await reg(b, ['SN-A1']); // same text, different franchise and product: fine
});

test('UC-089 scan: a product barcode, a batch number and a serial number each resolve; FEFO suggests the first batch; unknown or empty codes are refused', async () => {
  const w = await seedWorld(db, { code: 'sc1' });
  await db.admin.query(
    `INSERT INTO catalogue.sku_barcode (tenant_id, id, sku_id, barcode, kind, is_primary) VALUES ($1, $2, $3, 'BAR-FERT-0001', 'OTHER', true)`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  const p = await run(w.ctx, (tx) => scanBarcode(tx, ALL, { code: 'BAR-FERT-0001' }));
  assert.equal(p.kind, 'PRODUCT');
  assert.equal(p.skuCode, 'FERT-1');
  assert.deepEqual(
    p.stock.map((s) => [s.batchNo, s.suggested]),
    [
      ['B-OLD', true],
      ['B-NEW', false],
    ],
    'earliest expiry is the suggested batch',
  );
  const b = await run(w.ctx, (tx) => scanBarcode(tx, ALL, { code: 'B-NEW' }));
  assert.deepEqual([b.kind, b.batchId, b.stock.length], ['BATCH', w.batchNew, 1]);
  await reg(w, ['SN-S1']);
  const s = await run(w.ctx, (tx) => scanBarcode(tx, ALL, { code: 'SN-S1', warehouseId: w.warehouseId }));
  assert.equal(s.kind, 'SERIAL');
  assert.equal(s.serial!.status, 'IN_STOCK');
  await refused(
    run(w.ctx, (tx) => scanBarcode(tx, ALL, { code: 'NOPE-0000' })),
    'NOT_FOUND',
  );
  await refused(
    run(w.ctx, (tx) => scanBarcode(tx, ALL, { code: '  ' })),
    'VALIDATION_FAILED',
  );
  const other = await seedWorld(db, { code: 'sc2' });
  await refused(
    run(other.ctx, (tx) => scanBarcode(tx, ALL, { code: 'BAR-FERT-0001' })),
    'NOT_FOUND',
  );
  // a batch number that exists on two products is never guessed
  await db.admin.query(`INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id) VALUES ($1, $2, 'SEED-1', 'Seed', $3)`, [
    w.tenantId,
    uuidv7(),
    (await db.admin.query(`SELECT id FROM catalogue.uom WHERE tenant_id = $1`, [w.tenantId])).rows[0].id,
  ]);
  const second = (await db.admin.query(`SELECT id FROM catalogue.sku WHERE tenant_id = $1 AND code = 'SEED-1'`, [w.tenantId])).rows[0].id;
  await db.admin.query(`INSERT INTO inventory.batch (tenant_id, id, sku_id, batch_no) VALUES ($1, $2, $3, 'B-NEW')`, [w.tenantId, uuidv7(), second]);
  await refused(
    run(w.ctx, (tx) => scanBarcode(tx, ALL, { code: 'B-NEW' })),
    'AMBIGUOUS_CODE',
  );
});

test('UC-308 genealogy: a sale traces back to its batch, receipt and sibling lines; a batch traces forward to what it was sold on', async () => {
  const w = await seedWorld(db, { code: 'g1' });
  const grn = uuidv7();
  await run(w.ctx, (tx) =>
    receiveStock(tx, {
      warehouseId: w.warehouseId,
      skuId: w.skuId,
      batchId: w.batchOld,
      qty: '4',
      unitCost: '105',
      movementType: 'GRN_RECEIPT',
      sourceType: 'procurement.grn',
      sourceId: grn,
      sourceLineId: uuidv7(),
    }),
  );
  const inv = uuidv7();
  const alloc = await run(w.ctx, (tx) =>
    issueForSale(tx, {
      lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty: '12' }],
      sourceType: 'sales.invoice',
      sourceId: inv,
      asOf: '2026-06-15',
    }),
  );
  assert.equal(alloc.length, 2, 'the sale was split across two batches (9 in the old batch, 3 from the new)');
  const m = (
    await db.admin.query(`SELECT id FROM inventory.stock_movement WHERE tenant_id = $1 AND source_id = $2 AND batch_id = $3`, [w.tenantId, inv, w.batchOld])
  ).rows[0].id;
  const g = await run(w.ctx, (tx) => movementGenealogy(tx, ALL, m));
  assert.equal(g.movement.type, 'SALE_ISSUE');
  assert.equal(g.movement.sourceId, inv);
  assert.equal(g.sameSource.length, 1, 'the other batch of the same invoice');
  assert.ok(
    g.earlierInBatch.some((x) => x.type === 'OPENING' || x.type === 'GRN_RECEIPT'),
    'the batch history before the sale is shown',
  );
  const batch = await run(w.ctx, (tx) => batchGenealogy(tx, ALL, w.batchOld));
  assert.deepEqual(batch.origin.map((x) => x.type).sort(), ['GRN_RECEIPT', 'OPENING']);
  assert.equal(batch.outflow.length, 1);
  assert.equal(batch.soldOn[0]!.sourceId, inv);
  assert.equal(batch.soldOn[0]!.qty, '9.000000');
  assert.equal(batch.totals.net, batch.onHand.reduce((n, o) => n + Number(o.onHand), 0).toFixed(6), 'the ledger leaves exactly what is on hand');
  assert.ok(batch.origin.every((x) => x.unitCost !== null));
  // a reversal links back to what it reverses
  const rev = uuidv7();
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, reversal_of_id) VALUES ($1, $2, $3, $4, $5, 'REVERSAL', 1, 100, $6)`,
    [w.tenantId, rev, w.warehouseId, w.skuId, w.batchOld, m],
  );
  const back = await run(w.ctx, (tx) => movementGenealogy(tx, ALL, rev));
  assert.equal(back.reverses!.id, m);
  assert.equal((await run(w.ctx, (tx) => movementGenealogy(tx, ALL, m))).reversedBy[0]!.id, rev);
  await refused(
    run(w.ctx, (tx) => movementGenealogy(tx, ALL, 'not-an-id')),
    'NOT_FOUND',
  );
  await refused(
    run(w.ctx, (tx) => movementGenealogy(tx, { canSeeValue: false, scope: [uuidv7()] }, m)),
    'NOT_FOUND',
  );
  await refused(
    run(w.ctx, (tx) => batchGenealogy(tx, { canSeeValue: false, scope: [uuidv7()] }, w.batchOld)),
    'NOT_FOUND',
  );
  const other = await seedWorld(db, { code: 'g2' });
  await refused(
    run(other.ctx, (tx) => movementGenealogy(tx, ALL, m)),
    'NOT_FOUND',
  );
  await refused(
    run(other.ctx, (tx) => batchGenealogy(tx, ALL, w.batchOld)),
    'NOT_FOUND',
  );
});
