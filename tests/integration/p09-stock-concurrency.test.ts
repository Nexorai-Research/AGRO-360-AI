import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  approveAdjustment,
  checkBalanceIntegrity,
  createAdjustment,
  createTransfer,
  expireReservations,
  getReservation,
  issueForSale,
  releaseReservation,
  reserveStock,
  submitAdjustment,
} from '#inventory';
import type { StockAccess } from '#inventory';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 (section 13, scenarios 3, 6, 9, 10): stock contention between DIFFERENT kinds of operation, on real PostgreSQL.
// Single-kind races (20 sales of the last unit, parallel GRNs, parallel invoices and returns) are already proven in m05-inventory and p08-concurrency.
// Here the stock is 10 units (batch B-OLD 5 + B-NEW 5). Each test fires operations at once and checks the books, not the call order.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const ALL: StockAccess = { canSeeValue: true, scope: [] };
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w.ctx, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const num = (s: unknown): number => Number(s);
const ok = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'fulfilled').length;
const codes = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'rejected').map((r) => (r as PromiseRejectedResult).reason?.code);
const total = async (w: World, extra = '') => num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance ${extra}`))[0]!.n);
const reservedTotal = async (w: World) => num((await q(w, `SELECT coalesce(sum(reserved),0)::text AS n FROM inventory.stock_balance`))[0]!.n);
const noNegative = async (w: World) =>
  assert.equal(num((await q(w, `SELECT count(*)::text AS n FROM inventory.stock_balance WHERE on_hand < 0 OR reserved < 0 OR reserved > on_hand`))[0]!.n), 0);

async function series(w: World, docType: string): Promise<void> {
  await db.admin.query(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, $4, '2026-27', $5)`, [
    w.tenantId,
    uuidv7(),
    w.branchId,
    docType,
    `${docType.slice(0, 3)}/`,
  ]);
}
async function shelf(w: World): Promise<string> {
  const id = uuidv7();
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'SHELF', 'SHELF', 'STORE_SHELF')`, [
    w.tenantId,
    id,
    w.branchId,
  ]);
  return id;
}
const sell = (w: World, qty: string, reservationId?: string) =>
  run(w.ctx, (tx) =>
    issueForSale(tx, {
      lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty }],
      sourceType: 'p09',
      sourceId: uuidv7(),
      asOf: '2026-06-15',
      ...(reservationId ? { reservationId } : {}),
    }),
  );

test('scenario 9: a warehouse transfer and a sale race for the same stock - together they never move more than exists', async () => {
  const w = await seedWorld(db, { code: 'p9a' });
  await series(w, 'TRANSFER');
  const to = await shelf(w);
  const transfer = () =>
    run(w.ctx, (tx) =>
      createTransfer(tx, ALL, { fromWarehouseId: w.warehouseId, toWarehouseId: to, transferDate: '2026-06-15', lines: [{ skuId: w.skuId, qty: '4' }] }),
    );
  // four transfers and four sales of 4 units each, 32 units asked for out of 10: at most two can win
  const rs = await Promise.allSettled([transfer(), transfer(), transfer(), transfer(), sell(w, '4'), sell(w, '4'), sell(w, '4'), sell(w, '4')]);
  assert.equal(ok(rs), 2, `10 units fit two operations of 4; refusals: ${JSON.stringify(codes(rs))}`);
  assert.ok(
    codes(rs).every((c) => c === 'STOCK_INSUFFICIENT'),
    `every refusal is the stock rule, got ${JSON.stringify(codes(rs))}`,
  );
  const moved = await total(w, `WHERE warehouse_id = '${to}'`);
  const left = await total(w, `WHERE warehouse_id = '${w.warehouseId}'`);
  const sold = num((await q(w, `SELECT coalesce(sum(abs(qty_base)),0)::text AS n FROM inventory.stock_movement WHERE source_type = 'p09'`))[0]!.n);
  assert.equal(moved + left + sold, 10, 'every unit is on a shelf, in the store or sold: none lost, none created');
  await noNegative(w);
  assert.deepEqual((await run(w.ctx, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('scenario 10: two stock adjustments for the same batch cannot both remove stock that only one of them can', async () => {
  const w = await seedWorld(db, { code: 'p9b' });
  await series(w, 'ADJUSTMENT');
  const draft = async () => {
    const a = await run(w.ctx, (tx) =>
      createAdjustment(tx, ALL, {
        branchId: w.branchId,
        reasonCode: 'LEAKAGE',
        remarks: 'count differs',
        adjustmentDate: '2026-06-15',
        lines: [{ warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchOld, qtyDelta: '-4' }], // B-OLD holds 5: each one alone fits
      }),
    );
    return (await run(w.ctx, (tx) => submitAdjustment(tx, ALL, a.id))).id;
  };
  const [one, two] = [await draft(), await draft()];
  const approver = { ...w.ctx, actorId: uuidv7() } as RequestContext;
  const rs = await Promise.allSettled([one, two].map((id) => run(approver, (tx) => approveAdjustment(tx, { ...ALL, approverLimit: null }, id))));
  assert.equal(ok(rs), 1, `5 units cannot lose 4 twice; refusals: ${JSON.stringify(codes(rs))}`);
  assert.deepEqual(codes(rs), ['STOCK_INSUFFICIENT']);
  assert.equal(await total(w, `WHERE batch_id = '${w.batchOld}'`), 1);
  await noNegative(w);
  assert.deepEqual((await run(w.ctx, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('scenario 10b: the same adjustment approved by many people at once is posted once', async () => {
  const w = await seedWorld(db, { code: 'p9c' });
  await series(w, 'ADJUSTMENT');
  const a = await run(w.ctx, (tx) =>
    createAdjustment(tx, ALL, {
      branchId: w.branchId,
      reasonCode: 'LEAKAGE',
      remarks: 'spill',
      adjustmentDate: '2026-06-15',
      lines: [{ warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchOld, qtyDelta: '-2' }],
    }),
  );
  await run(w.ctx, (tx) => submitAdjustment(tx, ALL, a.id));
  const rs = await Promise.allSettled(
    Array.from({ length: 5 }, () =>
      run({ ...w.ctx, actorId: uuidv7() } as RequestContext, (tx) => approveAdjustment(tx, { ...ALL, approverLimit: null }, a.id)),
    ),
  );
  assert.equal(ok(rs), 1, `one approval posts; refusals: ${JSON.stringify(codes(rs))}`);
  assert.equal(await total(w), 8, 'the 2 units leave once, not once per approver');
  const moves = num((await q(w, `SELECT count(*)::text AS n FROM inventory.stock_movement WHERE source_id = $1`, [a.id]))[0]!.n);
  assert.equal(moves, 1, 'one movement row for the one line');
  await noNegative(w);
});

test('scenarios 3 and 6: one reservation taken by several checkouts at once is consumed once; release racing a consume loses nothing', async () => {
  const w = await seedWorld(db, { code: 'p9d' });
  const r = await run(w.ctx, (tx) => reserveStock(tx, ALL, { warehouseId: w.warehouseId, skuId: w.skuId, qty: '3', expiresInHours: 24 }));
  assert.equal(await reservedTotal(w), 3);
  const rs = await Promise.allSettled([sell(w, '3', r.id), sell(w, '3', r.id), sell(w, '3', r.id), sell(w, '3', r.id)]);
  assert.equal(ok(rs), 1, `a reservation is consumed once; refusals: ${JSON.stringify(codes(rs))}`);
  assert.equal(await total(w), 7);
  assert.equal(await reservedTotal(w), 0, 'the hold is gone, not doubled and not negative');
  await noNegative(w);

  // a reservation released and consumed at the same moment: exactly one of the two takes effect
  const r2 = await run(w.ctx, (tx) => reserveStock(tx, ALL, { warehouseId: w.warehouseId, skuId: w.skuId, qty: '2', expiresInHours: 24 }));
  const both = await Promise.allSettled([run(w.ctx, (tx) => releaseReservation(tx, ALL, r2.id)), sell(w, '2', r2.id)]);
  assert.ok(ok(both) >= 1, 'at least one wins');
  const status = (await run(w.ctx, (tx) => getReservation(tx, ALL, r2.id))).status;
  const onHand = await total(w);
  if (status === 'RELEASED') assert.equal(onHand, 7, 'released first: nothing sold from the hold');
  else assert.equal(onHand, 5, `consumed (status ${status}): the 2 units are sold`);
  assert.equal(await reservedTotal(w), 0);
  await noNegative(w);
  assert.deepEqual((await run(w.ctx, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('scenario 6: a reservation that expires while its checkout is running never double-counts - the stock is either sold or free, never both', async () => {
  const w = await seedWorld(db, { code: 'p9e' });
  const r = await run(w.ctx, (tx) => reserveStock(tx, ALL, { warehouseId: w.warehouseId, skuId: w.skuId, qty: '4', expiresInHours: 1 }));
  await db.admin.query(`UPDATE inventory.stock_reservation SET expires_at = now() - interval '1 minute' WHERE id = $1`, [r.id]);
  const rs = await Promise.allSettled([sell(w, '4', r.id), run(w.ctx, (tx) => expireReservations(tx)), sell(w, '4', r.id)]);
  // expireReservations takes the rows it can lock (FOR UPDATE SKIP LOCKED): when it overlaps a sale that is still holding the reservation row, it correctly skips that row and the hold is
  // released by the NEXT run of the periodic job. The state this scenario is about is the settled one, so the job runs once more before it is checked (a flaky failure on CI showed 4 held, 0 expected).
  await run(w.ctx, (tx) => expireReservations(tx));
  // the sale naming an expired hold is refused; the job releases it once
  assert.ok(
    codes(rs).every((c) => c === 'RESERVATION_EXPIRED' || c === 'RESERVATION_NOT_ACTIVE' || c === 'NOT_FOUND'),
    `sales on an expired hold are refused with a reservation code, got ${JSON.stringify(codes(rs))}`,
  );
  assert.equal(await reservedTotal(w), 0, 'nothing stays held');
  assert.equal(await total(w), 10, 'nothing was sold against the expired hold');
  assert.equal((await run(w.ctx, (tx) => getReservation(tx, ALL, r.id))).status, 'EXPIRED');
  await noNegative(w);
  // the stock is free again: a plain sale of all 10 now works
  await sell(w, '10');
  assert.equal(await total(w), 0);
});
