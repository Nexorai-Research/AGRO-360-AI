import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { checkBalanceIntegrity, getReservation, receiveStock, reserveStock } from '#inventory';
import type { StockAccess } from '#inventory';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import type { FinalizeInvoiceCommand } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 WP-09-04: a checkout that fails must leave nothing behind. Real PostgreSQL: an unpaid walk-in bill, a bill whose second line has no stock, a product switched off during checkout,
// and stock held for someone else. After each, the stock, the invoices, the journals and the reservations are exactly as before.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15';
const ALL: StockAccess = { canSeeValue: true, scope: [] };
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const num = (s: unknown): number => Number(s);
let k = 0;
async function world(code: string): Promise<World> {
  const w = await seedWorld(db, { code, stockOld: '5', stockNew: '5' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  return w;
}
const bill = (w: World, over: Partial<FinalizeInvoiceCommand> = {}): FinalizeInvoiceCommand => ({
  idempotencyKey: `p09-pos-${++k}`,
  branchId: w.branchId,
  invoiceDate: D,
  tenders: [{ mode: 'CASH', amount: '2360' }],
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
  ...over,
});
const snapshot = async (w: World) => ({
  stock: num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance`))[0]!.n),
  reserved: num((await q(w, `SELECT coalesce(sum(reserved),0)::text AS n FROM inventory.stock_balance`))[0]!.n),
  invoices: num((await q(w, `SELECT count(*)::text AS n FROM sales.invoice`))[0]!.n),
  journals: num((await q(w, `SELECT count(*)::text AS n FROM finance.journal`))[0]!.n),
  movements: num((await q(w, `SELECT count(*)::text AS n FROM inventory.stock_movement`))[0]!.n),
});
const fails = async (w: World, cmd: FinalizeInvoiceCommand, codes: string[]) => {
  const before = await snapshot(w);
  await assert.rejects(
    finalizeInvoice(db.app, w.ctx, cmd, FULL_SALES_ACCESS),
    (e: unknown) => e instanceof DomainError && codes.includes(e.code),
    `expected one of ${codes}`,
  );
  assert.deepEqual(await snapshot(w), before, 'a failed checkout changes nothing: stock, reservations, invoices, journals and movements are as before');
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
};

test('a walk-in bill that is not paid in full is refused and leaves no trace; paying correctly afterwards works', async () => {
  const w = await world('p9p1');
  await fails(w, bill(w, { tenders: [{ mode: 'CASH', amount: '1000' }] }), ['CREDIT_NEEDS_CUSTOMER']);
  const ok = await finalizeInvoice(db.app, w.ctx, bill(w), FULL_SALES_ACCESS);
  assert.equal(ok.replayed, false);
  assert.equal((await snapshot(w)).invoices, 1);
});

test('a bill whose second line has no stock fails as a whole: the first line is not deducted either', async () => {
  const w = await world('p9p2');
  const cmd = bill(w, {
    tenders: [{ mode: 'CASH', amount: '100000' }],
    lines: [
      { skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' },
      { skuId: w.skuId, warehouseId: w.warehouseId, qty: '50', unitPrice: '1000' },
    ],
  });
  await fails(w, cmd, ['STOCK_INSUFFICIENT']);
});

test('a product switched off while the customer is at the counter cannot be billed, and nothing is posted', async () => {
  const w = await world('p9p3');
  await db.admin.query(`UPDATE catalogue.sku SET status = 'INACTIVE' WHERE tenant_id = $1 AND id = $2`, [w.tenantId, w.skuId]);
  await fails(w, bill(w), ['PRODUCT_NOT_SELLABLE', 'PRODUCT_INACTIVE', 'VALIDATION_FAILED', 'NOT_FOUND']);
});

test('stock held for someone else is not available to the counter: a bill that needs it is refused, the hold stays, and the unheld part can still be sold', async () => {
  const w = await world('p9p4');
  await run(w, (tx) => reserveStock(tx, ALL, { warehouseId: w.warehouseId, skuId: w.skuId, qty: '9', expiresInHours: 24 })); // 10 in stock, 9 held
  await fails(w, bill(w, { tenders: [{ mode: 'CASH', amount: '100000' }] }), ['STOCK_INSUFFICIENT']); // 2 wanted, 1 free
  const one = await finalizeInvoice(
    db.app,
    w.ctx,
    bill(w, { tenders: [{ mode: 'CASH', amount: '1180' }], lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '1000' }] }),
    FULL_SALES_ACCESS,
  );
  assert.equal(one.replayed, false);
  const s = await snapshot(w);
  assert.equal(s.stock, 9);
  assert.equal(s.reserved, 9, 'the hold is intact');
});

// A sale can name the stock held for its customer (command field reservationId): the hold is given back inside the sale's own transaction, so that bill can take it while every other hold stays.
const reserve = (w: World, qty: string, extra: Record<string, unknown> = {}) =>
  run(w, (tx) => reserveStock(tx, ALL, { warehouseId: w.warehouseId, skuId: w.skuId, qty, expiresInHours: 24, ...extra }));
const resStatus = async (w: World, id: string) => (await run(w, (tx) => getReservation(tx, ALL, id))).status;

test('a sale that names its reservation can take the held stock, and the hold is fulfilled once, in the same transaction', async () => {
  const w = await world('p9r1');
  const hold = await reserve(w, '9'); // 10 in stock, 9 held: a plain bill for 2 cannot be served
  await fails(w, bill(w, { tenders: [{ mode: 'CASH', amount: '100000' }] }), ['STOCK_INSUFFICIENT']);
  const cmd = bill(w, { reservationId: hold.id });
  const first = await finalizeInvoice(db.app, w.ctx, cmd, FULL_SALES_ACCESS);
  assert.equal(first.replayed, false);
  assert.equal(await resStatus(w, hold.id), 'FULFILLED');
  const s = await snapshot(w);
  assert.equal(s.stock, 8, 'two units sold');
  assert.equal(s.reserved, 0, 'the hold is gone, not doubled and not negative');
  const again = await finalizeInvoice(db.app, w.ctx, cmd, FULL_SALES_ACCESS); // the same request retried
  assert.equal(again.replayed, true);
  assert.equal((await snapshot(w)).stock, 8, 'a retry sells nothing more');
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('a reservation cannot be used twice, for another product or warehouse, after it expired, or when it belongs to another franchise; each refusal changes nothing', async () => {
  const w = await world('p9r2');
  const hold = await reserve(w, '3');
  await finalizeInvoice(db.app, w.ctx, bill(w, { reservationId: hold.id, tenders: [{ mode: 'CASH', amount: '2360' }] }), FULL_SALES_ACCESS);
  await fails(w, bill(w, { reservationId: hold.id }), ['RESERVATION_NOT_ACTIVE']); // already fulfilled

  const other = await uuidv7();
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'W2', 'W2', 'GODOWN')`, [
    w.tenantId,
    other,
    w.branchId,
  ]);
  await run(w, (tx) =>
    receiveStock(tx, {
      warehouseId: other,
      skuId: w.skuId,
      batchId: w.batchOld,
      qty: '5',
      unitCost: '100',
      movementType: 'ADJUST_PLUS',
      sourceType: 'p09.test',
      sourceId: uuidv7(),
      sourceLineId: uuidv7(),
    }),
  );
  const elsewhere = await run(w, (tx) => reserveStock(tx, ALL, { warehouseId: other, skuId: w.skuId, qty: '1', expiresInHours: 24 }));
  await fails(w, bill(w, { reservationId: elsewhere.id }), ['RESERVATION_MISMATCH']);

  const late = await reserve(w, '1');
  await db.admin.query(`UPDATE inventory.stock_reservation SET expires_at = now() - interval '1 minute' WHERE id = $1`, [late.id]);
  await fails(w, bill(w, { reservationId: late.id }), ['RESERVATION_EXPIRED']);

  const b = await world('p9r2b');
  const theirs = await reserve(b, '1');
  await fails(w, bill(w, { reservationId: theirs.id }), ['NOT_FOUND']); // another franchise's hold does not exist for this one
  assert.equal(await resStatus(b, theirs.id), 'ACTIVE', 'and it is untouched');
  await fails(w, bill(w, { reservationId: 'not-an-id' }), ['VALIDATION_FAILED']);
});

test('a bill that fails after naming a reservation leaves the hold active, and the corrected bill then succeeds', async () => {
  const w = await world('p9r3');
  const hold = await reserve(w, '9');
  await fails(w, bill(w, { reservationId: hold.id, tenders: [{ mode: 'CASH', amount: '100' }] }), ['CREDIT_NEEDS_CUSTOMER']); // payment failed
  assert.equal(await resStatus(w, hold.id), 'ACTIVE', 'the payment failure did not release or consume the hold');
  assert.equal((await snapshot(w)).reserved, 9);
  const ok = await finalizeInvoice(db.app, w.ctx, bill(w, { reservationId: hold.id }), FULL_SALES_ACCESS);
  assert.equal(ok.replayed, false);
  assert.equal(await resStatus(w, hold.id), 'FULFILLED');
});
