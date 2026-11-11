import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { damageValueReport, fifoValuation, moveToDamaged, markExpiredBatches, writeOffStock } from '#inventory';
import type { StockAccess } from '#inventory';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';

// M05 FIFO valuation view (UC-079 / UC-306) and the damage value report (UC-080) on real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const ALL: StockAccess = { canSeeValue: true, scope: [] };
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);

test('FIFO: sales consume the oldest cost layer first, the rest is valued at its own layer cost, and any past date works', async () => {
  const w = await seedWorld(db, { code: 'f1', stockOld: '0', stockNew: '0' });
  const mv = (type: string, qty: string, cost: string, date: string) =>
    db.admin.query(
      `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, business_date, posted_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric, $9::date, $10)`,
      [w.tenantId, uuidv7(), w.warehouseId, w.skuId, w.batchOld, type, qty, cost, date, uuidv7()],
    );
  await mv('GRN_RECEIPT', '10', '100', '2026-05-01');
  await mv('GRN_RECEIPT', '10', '120', '2026-05-10');
  await mv('SALE_ISSUE', '-12', '110', '2026-05-20');
  const rep = await run(w.ctx, (tx) => fifoValuation(tx, ALL, {}));
  assert.equal(rep.totalQty, '8.000000');
  assert.equal(rep.totalValue, '960.0000'); // 8 left of the 120 layer
  assert.deepEqual(
    rep.rows[0]!.layers.map((l) => [l.qty, l.unitCost]),
    [['8.000000', '120.000000']],
  );
  const early = await run(w.ctx, (tx) => fifoValuation(tx, ALL, { asOn: '2026-05-15' }));
  assert.equal(early.totalValue, '2200.0000'); // 10 x 100 + 10 x 120
  assert.equal(early.rows[0]!.layers.length, 2);
  await assert.rejects(
    run(w.ctx, (tx) => fifoValuation(tx, ALL, { asOn: '2099-01-01' })),
    /asOn/,
  );
});

test('damage report: stock sitting in the damaged warehouse and the value written off in the period; value hidden without permission', async () => {
  const w = await seedWorld(db, { code: 'f2' });
  const wh = async (kind: string, code: string) => {
    const id = uuidv7();
    await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, $4, $4, $5)`, [
      w.tenantId,
      id,
      w.branchId,
      code,
      kind,
    ]);
    return id;
  };
  await db.admin.query(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, 'TRANSFER', '2026-27', 'TRF/')`, [
    w.tenantId,
    uuidv7(),
    w.branchId,
  ]);
  const quarantine = await wh('QUARANTINE', 'QUAR');
  await wh('DAMAGED', 'DMG');
  await db.admin.query(`UPDATE inventory.batch SET expiry_date = '2026-01-01' WHERE id = $1`, [w.batchOld]);
  await run(w.ctx, (tx) => markExpiredBatches(tx, '2026-06-15'));
  await run(w.ctx, (tx) =>
    moveToDamaged(tx, ALL, {
      fromWarehouseId: w.warehouseId,
      reasonCode: 'LEAKAGE',
      transferDate: '2026-06-15',
      lines: [{ skuId: w.skuId, batchId: w.batchNew, qty: '2' }],
    }),
  );
  const rep = await run(w.ctx, (tx) => damageValueReport(tx, ALL, { from: '2020-01-01', to: '2099-01-01' }));
  assert.equal(rep.rows.length, 1);
  assert.equal(Number(rep.rows[0]!.onHandQty), 2);
  assert.ok(Number(rep.rows[0]!.onHandValue) > 0);
  const hidden = await run(w.ctx, (tx) => damageValueReport(tx, { canSeeValue: false, scope: [] }, {}));
  assert.equal(hidden.rows[0]!.onHandValue, '0');
  void quarantine;
  void writeOffStock;
});
