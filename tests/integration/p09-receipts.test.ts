import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { checkBalanceIntegrity, issueForSale } from '#inventory';
import {
  NO_ACCESS,
  NO_LIMITS,
  approveGrnException,
  approveOrder,
  createGrn,
  createOrder,
  createSupplier,
  getGrn,
  getOrder,
  receiveGrn,
  reverseGrn,
  submitOrder,
} from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 09 WP-09-02: the procurement-to-inventory lifecycle (order -> approval -> goods receipt -> stock) on real PostgreSQL: partial and multiple receipts, rejected goods, over-receipt approval,
// duplicate submission, reversal, invalid batch and expiry, a posted receipt that cannot be edited, and another franchise.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

interface PW extends World {
  officer: string;
  approver: string;
  supplierId: string;
}
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) =>
  withTenant(db.app, actor ? ({ ...w.ctx, actorId: actor } as RequestContext) : w.ctx, fn);
const q = (w: World, sql: string, v: unknown[] = []) => run(w, (tx) => tx.query(sql, v)).then((r) => r.rows as Record<string, any>[]);
const num = (s: unknown): number => Number(s);
const ok = (rs: PromiseSettledResult<unknown>[]) => rs.filter((r) => r.status === 'fulfilled').length;
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const onHand = async (w: World) =>
  num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1`, [w.warehouseId]))[0]!.n);

async function world(code: string): Promise<PW> {
  const base = await seedWorld(db, { code, stockOld: '0', stockNew: '0' });
  const w: PW = { ...base, officer: uuidv7(), approver: uuidv7(), supplierId: '' };
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST5', 'GST 5%', 'GST', 5, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2020-01-01', 'GST5')`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
  ]);
  w.supplierId = (
    await run(w, (tx) => createSupplier(tx, { name: 'Receipts Agro Pvt Ltd', gstin: '27AAACC1234F1Z8', stateCode: '27', creditDays: 30 }), w.officer)
  ).id;
  return w;
}
/** An approved purchase order of 10 x 1000. */
async function order(w: PW, qty = '10') {
  const po0 = await run(
    w,
    (tx) =>
      createOrder(tx, {
        branchId: w.branchId,
        supplierId: w.supplierId,
        warehouseId: w.warehouseId,
        orderDate: '2026-06-01',
        lines: [{ skuId: w.skuId, qty, rate: '1000' }],
      }),
    w.officer,
  );
  await run(w, (tx) => submitOrder(tx, NO_LIMITS, po0.id, undefined), w.officer);
  return run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po0.id, {}, undefined), w.approver);
}
const line = (po: Awaited<ReturnType<typeof order>>, over: Record<string, unknown>) => ({
  poLineId: po.lines[0]!.id,
  receivedQty: '6',
  batchNo: `B-${uuidv7().slice(-6)}`,
  mfgDate: '2026-06-01',
  expiryDate: '2028-06-01',
  ...over,
});
const draft = (w: PW, po: Awaited<ReturnType<typeof order>>, over: Record<string, unknown> = {}) =>
  run(w, (tx) => createGrn(tx, { poId: po.id, receiptDate: '2026-06-10', lines: [line(po, over)] }), w.officer);

test('partial receipts: the first receipt leaves the order open, the second completes it, stock equals what was accepted, and the order is linked to both', async () => {
  const w = await world('p9g1');
  const po = await order(w);
  const g1 = await run(
    w,
    async (tx) => receiveGrn(tx, (await createGrn(tx, { poId: po.id, receiptDate: '2026-06-10', lines: [line(po, { receivedQty: '6' })] })).id),
    w.officer,
  );
  assert.equal(g1.status, 'RECEIVED');
  assert.equal(g1.poId, po.id, 'the receipt names its order');
  assert.equal((await run(w, (tx) => getOrder(tx, po.id))).status, 'PART_RECEIVED', 'a partial receipt does not close the order');
  assert.equal(await onHand(w), 6);
  const g2 = await run(
    w,
    async (tx) => receiveGrn(tx, (await createGrn(tx, { poId: po.id, receiptDate: '2026-06-12', lines: [line(po, { receivedQty: '4' })] })).id),
    w.officer,
  );
  assert.equal(g2.status, 'RECEIVED');
  assert.equal((await run(w, (tx) => getOrder(tx, po.id))).status, 'RECEIVED', 'received in full: the order is complete');
  assert.equal(await onHand(w), 10);
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('rejected goods: only the accepted quantity becomes sellable stock, and the accepted and rejected quantities stay on the receipt', async () => {
  const w = await world('p9g2');
  const po = await order(w);
  const quarantine = uuidv7();
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'QRN', 'Quarantine', 'QUARANTINE')`, [
    w.tenantId,
    quarantine,
    w.branchId,
  ]);
  const g = await run(
    w,
    async (tx) => {
      const d = await createGrn(tx, {
        poId: po.id,
        receiptDate: '2026-06-10',
        rejectWarehouseId: quarantine,
        lines: [line(po, { receivedQty: '5', acceptedQty: '4', rejectedQty: '1', rejectReason: 'QUALITY' })],
      });
      return receiveGrn(tx, d.id);
    },
    w.officer,
  );
  const l = (await run(w, (tx) => getGrn(tx, g.id))).lines[0]!;
  assert.equal(num(l.acceptedQty), 4);
  assert.equal(num(l.rejectedQty), 1);
  assert.equal(await onHand(w), 4, 'the sellable warehouse holds only what was accepted');
  const held = num((await q(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1`, [quarantine]))[0]!.n);
  assert.equal(held, 1, 'the rejected unit sits in the quarantine warehouse, traceable to the receipt');
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('over-receipt: more than ordered is refused until a different person approves it, and the approver cannot be the one who posts', async () => {
  const w = await world('p9g3');
  const po = await order(w, '10');
  const d = await draft(w, po, { receivedQty: '12' });
  await refused(
    run(w, (tx) => receiveGrn(tx, d.id), w.officer),
    'GRN_OVER_RECEIPT',
  );
  assert.equal(await onHand(w), 0, 'a refused receipt posts nothing');
  await run(w, (tx) => approveGrnException(tx, d.id, { reason: 'supplier sent a bonus bag' }), w.approver);
  await refused(
    run(w, (tx) => receiveGrn(tx, d.id), w.approver),
    'GRN_SELF_APPROVAL',
  );
  const posted = await run(w, (tx) => receiveGrn(tx, d.id), w.officer);
  assert.equal(posted.status, 'RECEIVED');
  assert.equal(await onHand(w), 12);
});

test('duplicate submission: the same receipt posted twice, or five times at once, adds stock exactly once', async () => {
  const w = await world('p9g4');
  const po = await order(w);
  const d = await draft(w, po, { receivedQty: '3' });
  await run(w, (tx) => receiveGrn(tx, d.id), w.officer);
  await refused(
    run(w, (tx) => receiveGrn(tx, d.id), w.officer),
    'GRN_INVALID_STATE',
  );
  assert.equal(await onHand(w), 3);
  const d2 = await draft(w, po, { receivedQty: '2' });
  const rs = await Promise.allSettled(Array.from({ length: 5 }, () => run(w, (tx) => receiveGrn(tx, d2.id), w.officer)));
  assert.equal(ok(rs), 1, 'one of five parallel submissions posts');
  assert.equal(await onHand(w), 5, '3 + 2, never more');
  const moves = num((await q(w, `SELECT count(*)::text AS n FROM inventory.stock_movement WHERE source_type = 'procurement.grn'`))[0]!.n);
  assert.equal(moves, 2, 'one movement per posted receipt line');
});

test('a posted receipt cannot be edited or deleted, not even by a direct statement', async () => {
  const w = await world('p9g5');
  const po = await order(w);
  const d = await draft(w, po, { receivedQty: '4' });
  await run(w, (tx) => receiveGrn(tx, d.id), w.officer);
  await assert.rejects(
    run(w, (tx) => tx.query(`UPDATE procurement.grn_line SET accepted_qty = 400 WHERE grn_id = $1`, [d.id])),
    /./,
    'quantities of a posted receipt are locked',
  );
  await assert.rejects(
    run(w, (tx) => tx.query(`DELETE FROM procurement.grn_line WHERE grn_id = $1`, [d.id])),
    /./,
    'a posted receipt line cannot be deleted',
  );
  assert.equal(await onHand(w), 4);
  assert.ok(num((await q(w, `SELECT accepted_qty::text AS n FROM procurement.grn_line WHERE grn_id = $1`, [d.id]))[0]!.n) === 4);
});

test('reversal: a compensating movement undoes the stock and keeps the original; a second reversal is refused; sold stock blocks it', async () => {
  const w = await world('p9g6');
  const po = await order(w);
  const d = await draft(w, po, { receivedQty: '4' });
  await run(w, (tx) => receiveGrn(tx, d.id), w.officer);
  const rev = await run(w, (tx) => reverseGrn(tx, d.id, { reason: 'wrong supplier delivery' }), w.officer);
  assert.equal(rev.status, 'REVERSED');
  assert.equal(await onHand(w), 0);
  const mv = await q(w, `SELECT qty_base::text AS q FROM inventory.stock_movement WHERE warehouse_id = $1 ORDER BY posted_at, id`, [w.warehouseId]);
  assert.deepEqual(
    mv.map((x) => num(x.q)),
    [4, -4],
    'the original receipt row is still there, with a compensating row after it',
  );
  await refused(
    run(w, (tx) => reverseGrn(tx, d.id, { reason: 'again' }), w.officer),
    'GRN_INVALID_STATE',
  );
  // sold stock: reversing would take back what is gone
  const d2 = await draft(w, po, { receivedQty: '3' });
  await run(w, (tx) => receiveGrn(tx, d2.id), w.officer);
  await run(w, (tx) =>
    issueForSale(tx, {
      lines: [{ lineId: uuidv7(), warehouseId: w.warehouseId, skuId: w.skuId, qty: '2' }],
      sourceType: 'p09',
      sourceId: uuidv7(),
      asOf: '2026-06-15',
    }),
  );
  await refused(
    run(w, (tx) => reverseGrn(tx, d2.id, { reason: 'late discovery' }), w.officer),
    'GRN_REVERSAL_BLOCKED',
  );
  assert.equal(await onHand(w), 1);
  assert.deepEqual((await run(w, (tx) => checkBalanceIntegrity(tx))).issues, []);
});

test('batch and expiry are checked: a batch-tracked line without a batch, or an expiry before manufacture, is refused and posts nothing', async () => {
  const w = await world('p9g7');
  const po = await order(w);
  const noBatch = await run(
    w,
    (tx) => createGrn(tx, { poId: po.id, receiptDate: '2026-06-10', lines: [{ poLineId: po.lines[0]!.id, receivedQty: '2', expiryDate: '2028-06-01' }] }),
    w.officer,
  ).catch((e) => e);
  if (noBatch instanceof Error) assert.ok(noBatch instanceof DomainError, 'refused at draft time');
  else
    await refused(
      run(w, (tx) => receiveGrn(tx, noBatch.id), w.officer),
      'GRN_BATCH_REQUIRED',
    );
  const badExpiry = await run(
    w,
    (tx) => createGrn(tx, { poId: po.id, receiptDate: '2026-06-10', lines: [line(po, { receivedQty: '2', mfgDate: '2026-06-01', expiryDate: '2026-01-01' })] }),
    w.officer,
  ).catch((e) => e);
  if (badExpiry instanceof Error) assert.ok(badExpiry instanceof DomainError, 'refused at draft time');
  else
    await refused(
      run(w, (tx) => receiveGrn(tx, badExpiry.id), w.officer),
      'GRN_EXPIRY_INVALID',
    );
  assert.equal(await onHand(w), 0, 'nothing was posted');
});

test("another franchise cannot see, receive, reverse or order against this franchise's purchase order or receipt", async () => {
  const a = await world('p9g8a');
  const b = await world('p9g8b');
  const po = await order(a);
  const d = await draft(a, po, { receivedQty: '3' });
  await run(a, (tx) => receiveGrn(tx, d.id), a.officer);
  await refused(
    run(b, (tx) => getOrder(tx, po.id), b.officer),
    'NOT_FOUND',
  );
  await refused(
    run(b, (tx) => getGrn(tx, d.id), b.officer),
    'NOT_FOUND',
  );
  await refused(
    run(b, (tx) => reverseGrn(tx, d.id, { reason: 'not mine' }), b.officer),
    'NOT_FOUND',
  );
  await assert.rejects(
    run(b, (tx) => createGrn(tx, { poId: po.id, receiptDate: '2026-06-10', lines: [line(po, { receivedQty: '1' })] }), b.officer),
    (e: unknown) => e instanceof DomainError && ['NOT_FOUND', 'VALIDATION_FAILED'].includes(e.code),
    "a receipt against another franchise's order is refused",
  );
  assert.equal(await onHand(a), 3, 'the owner stock is untouched');
  assert.equal(await onHand(b), 0);
});
