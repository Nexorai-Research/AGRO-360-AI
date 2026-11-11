import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  consumeReservation,
  extendReservation,
  getReservation,
  issueForSale,
  listReservations,
  releaseReservation,
  reserveStock,
  runStockJobs,
  startCount,
} from '#inventory';
import type { StockAccess } from '#inventory';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M05 stock reservation (UC-082, 299) and expiry (UC-312) on real PostgreSQL: a reservation holds FEFO quantity out of availability, every other taker is refused beyond what is left,
// the sale that names it takes it back, release and expiry return it, and the balance never drifts.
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
const rows = async (w: World, sql: string, v: unknown[] = []) => (await db.admin.query(sql, [w.tenantId, ...v])).rows as Record<string, any>[];
const reserved = async (w: World, batch: string) =>
  Number((await rows(w, `SELECT reserved::text AS n FROM inventory.stock_balance WHERE tenant_id = $1 AND batch_id = $2`, [batch]))[0]!.n);
const body = (w: World, qty: string, extra: Record<string, unknown> = {}) => ({ warehouseId: w.warehouseId, skuId: w.skuId, qty, ...extra });
const sell = (w: World, qty: string, reservationId?: string) =>
  run(w.ctx, (tx) =>
    issueForSale(tx, {
      lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty }],
      sourceType: 'test',
      sourceId: uuidv7(),
      asOf: '2026-06-15',
      ...(reservationId ? { reservationId } : {}),
    }),
  );

test('a reservation is allocated FEFO across batches, raises reserved and lowers availability; a sale cannot take what is held', async () => {
  const w = await seedWorld(db, { code: 'r1' }); // old batch 5 (earlier expiry), new batch 5
  const r = await run(w.ctx, (tx) =>
    reserveStock(tx, ALL, body(w, '7', { purpose: 'SALES_ORDER', refType: 'sales.order', refId: uuidv7(), note: 'for order' })),
  );
  assert.equal(r.status, 'ACTIVE');
  assert.match(r.number, /^RSV-/);
  assert.deepEqual(
    r.lines!.map((l) => [l.batchNo, l.qty]),
    [
      ['B-OLD', '5.000000'],
      ['B-NEW', '2.000000'],
    ],
    'earliest expiry first, then the next batch',
  );
  assert.equal(await reserved(w, w.batchOld), 5);
  assert.equal(await reserved(w, w.batchNew), 2);
  // only 3 are left to sell
  await refused(sell(w, '4'), 'STOCK_INSUFFICIENT');
  const ok = await sell(w, '3');
  assert.equal(
    ok.reduce((n, a) => n + Number(a.qty), 0),
    3,
  );
  // and no one can reserve what is gone
  await refused(
    run(w.ctx, (tx) => reserveStock(tx, ALL, body(w, '1'))),
    'STOCK_INSUFFICIENT',
  );
  assert.equal((await run(w.ctx, (tx) => listReservations(tx, ALL, { status: 'ACTIVE' }))).length, 1);
});

test('the sale that names its reservation takes it back and may take the held stock; a mismatched, repeated or foreign reservation is refused', async () => {
  const w = await seedWorld(db, { code: 'r2' });
  const hold = await run(w.ctx, (tx) => reserveStock(tx, ALL, body(w, '8')));
  await refused(sell(w, '5'), 'STOCK_INSUFFICIENT'); // 2 available only
  const a = await sell(w, '8', hold.id);
  assert.equal(
    a.reduce((n, x) => n + Number(x.qty), 0),
    8,
  );
  const after = await run(w.ctx, (tx) => getReservation(tx, ALL, hold.id));
  assert.equal(after.status, 'FULFILLED');
  assert.ok(after.fulfilledSourceId);
  assert.equal(await reserved(w, w.batchOld), 0);
  assert.equal(await reserved(w, w.batchNew), 0);
  await refused(sell(w, '1', hold.id), 'RESERVATION_NOT_ACTIVE');
  await refused(sell(w, '1', 'not-an-id'), 'NOT_FOUND');
  const other = await run(w.ctx, (tx) => reserveStock(tx, ALL, body(w, '1')));
  await refused(
    run(w.ctx, (tx) => consumeReservation(tx, other.id, { warehouseIds: [w.warehouseId], skuIds: [uuidv7()], sourceId: uuidv7() })),
    'RESERVATION_MISMATCH',
  );
  const w2 = await seedWorld(db, { code: 'r2b' });
  await refused(sell(w2, '1', other.id), 'NOT_FOUND'); // another franchise cannot even see it
});

test('release and extend: release returns the stock once, a repeat is refused, extension keeps it ACTIVE', async () => {
  const w = await seedWorld(db, { code: 'r3' });
  const r = await run(w.ctx, (tx) => reserveStock(tx, ALL, body(w, '6', { expiresInHours: 2 })));
  assert.equal(await reserved(w, w.batchOld), 5);
  const ext = await run(w.ctx, (tx) => extendReservation(tx, ALL, r.id, { hours: 48 }));
  assert.ok(new Date(ext.expiresAt).getTime() > Date.now() + 40 * 3600_000);
  await refused(
    run(w.ctx, (tx) => extendReservation(tx, ALL, r.id, { hours: 0 })),
    'VALIDATION_FAILED',
  );
  const rel = await run(w.ctx, (tx) => releaseReservation(tx, ALL, r.id, 'customer cancelled'));
  assert.equal(rel.status, 'RELEASED');
  assert.equal(rel.closeNote, 'customer cancelled');
  assert.equal(await reserved(w, w.batchOld), 0);
  assert.equal(await reserved(w, w.batchNew), 0);
  await refused(
    run(w.ctx, (tx) => releaseReservation(tx, ALL, r.id)),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w.ctx, (tx) => extendReservation(tx, ALL, r.id, { hours: 5 })),
    'INVALID_TRANSITION',
  );
  assert.equal((await sell(w, '10')).length, 2, 'everything is sellable again');
});

test('UC-312 expiry: the job releases overdue reservations once, leaves live ones, and a sale naming an expired one is refused', async () => {
  const w = await seedWorld(db, { code: 'r4' });
  const late = await run(w.ctx, (tx) => reserveStock(tx, ALL, body(w, '3', { expiresInHours: 1 })));
  const live = await run(w.ctx, (tx) => reserveStock(tx, ALL, body(w, '2', { expiresInHours: 72 })));
  await db.admin.query(`UPDATE inventory.stock_reservation SET expires_at = now() - interval '1 minute' WHERE id = $1`, [late.id]);
  await refused(sell(w, '1', late.id), 'RESERVATION_EXPIRED');
  await refused(
    run(w.ctx, (tx) => extendReservation(tx, ALL, late.id, { hours: 5 })),
    'RESERVATION_EXPIRED',
  );
  assert.equal(await reserved(w, w.batchOld), 5, 'nothing is released until the job runs');
  const job = await run(w.ctx, (tx) => runStockJobs(tx));
  assert.equal(job.reservationsExpired, 1);
  assert.equal((await run(w.ctx, (tx) => getReservation(tx, ALL, late.id))).status, 'EXPIRED');
  assert.equal((await run(w.ctx, (tx) => getReservation(tx, ALL, live.id))).status, 'ACTIVE');
  assert.equal((await reserved(w, w.batchOld)) + (await reserved(w, w.batchNew)), 2, 'only the live reservation still holds');
  assert.equal((await run(w.ctx, (tx) => runStockJobs(tx))).reservationsExpired, 0, 'a second run changes nothing');
});

test('input is checked; a counted (frozen) warehouse takes no reservation; quantity above stock is refused; another franchise sees nothing', async () => {
  const w = await seedWorld(db, { code: 'r5' });
  for (const [b, f] of [
    [{ ...body(w, '0') }, 'qty'],
    [{ ...body(w, '1.1234567') }, 'qty'],
    [{ ...body(w, '1'), purpose: 'GIFT' }, 'purpose'],
    [{ ...body(w, '1'), expiresInHours: 9999 }, 'expiresInHours'],
    [{ ...body(w, '1'), surprise: 1 }, 'surprise'],
    [{ warehouseId: 'x', skuId: w.skuId, qty: '1' }, 'warehouseId'],
  ] as const)
    await assert.rejects(
      run(w.ctx, (tx) => reserveStock(tx, ALL, b)),
      (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED' && e.message.includes(f),
      f,
    );
  await refused(
    run(w.ctx, (tx) => reserveStock(tx, ALL, body(w, '11'))),
    'STOCK_INSUFFICIENT',
  );
  await refused(
    run(w.ctx, (tx) => reserveStock(tx, ALL, { ...body(w, '1'), skuId: uuidv7() })),
    'NOT_FOUND',
  );
  const held = await run(w.ctx, (tx) => reserveStock(tx, ALL, body(w, '1')));
  await refused(
    run(w.ctx, (tx) => reserveStock(tx, { canSeeValue: false, scope: [uuidv7()] }, body(w, '1'))),
    'FORBIDDEN',
  );
  const other = await seedWorld(db, { code: 'r6' });
  await refused(
    run(other.ctx, (tx) => getReservation(tx, ALL, held.id)),
    'NOT_FOUND',
  );
  assert.equal((await run(other.ctx, (tx) => listReservations(tx, ALL, {}))).length, 0);
  await run(w.ctx, (tx) => releaseReservation(tx, ALL, held.id));
  await run(w.ctx, (tx) => startCount(tx, ALL, { warehouseId: w.warehouseId }));
  await refused(
    run(w.ctx, (tx) => reserveStock(tx, ALL, body(w, '1'))),
    'STOCK_FROZEN',
  );
});
