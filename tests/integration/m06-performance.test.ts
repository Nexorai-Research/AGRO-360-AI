import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { leadTimeHistory, ratingBand, supplierPerformance } from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M06 supplier performance rating (UC-109) and lead-time history (UC-301) on real PostgreSQL: figures come from posted receipts against their orders.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const q = (t: string, v: unknown[] = []) => db.admin.query(t, v);
let n = 0;
async function supplier(w: World, lead: number | null): Promise<string> {
  const id = uuidv7();
  n++;
  await q(`INSERT INTO procurement.supplier (tenant_id, id, code, name, name_norm, state_code, lead_time_days) VALUES ($1, $2, $3, $4, $5, '27', $6)`, [
    w.tenantId,
    id,
    `SUP-${String(70000 + n)}`,
    `Supplier ${n}`,
    `supplier${n}`,
    lead,
  ]);
  return id;
}
/** One purchase order and one posted receipt: ordered 100, received/accepted/rejected as given. */
async function order(
  w: World,
  sup: string,
  o: { ordered: string; accepted: string; rejected: string; orderDate: string; expected: string | null; receipt: string; status?: string },
): Promise<string> {
  const po = uuidv7();
  await q(
    `INSERT INTO procurement.purchase_order (tenant_id, id, root_id, branch_id, supplier_id, warehouse_id, order_date, expected_date, status, intra_state, created_by) VALUES ($1, $2, $2, $3, $4, $5, $6, $7, 'RECEIVED', true, $8)`,
    [w.tenantId, po, w.branchId, sup, w.warehouseId, o.orderDate, o.expected, uuidv7()],
  );
  const g = uuidv7();
  const status = o.status ?? 'RECEIVED';
  await q(
    `INSERT INTO procurement.grn (tenant_id, id, number, po_id, supplier_id, branch_id, warehouse_id, receipt_date, status, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [w.tenantId, g, `GRN-${g.slice(-6)}`, po, sup, w.branchId, w.warehouseId, o.receipt, status, uuidv7()],
  );
  const received = String(Number(o.accepted) + Number(o.rejected));
  await q(
    `INSERT INTO procurement.grn_line (tenant_id, id, grn_id, line_no, sku_id, ordered_qty, received_qty, accepted_qty, rejected_qty, reject_reason, unit_cost, accepted_source_id, free_source_id, reject_source_id) VALUES ($1, $2, $3, 1, $4, $5, $6, $7, $8, $9, 10, $10, $11, $12)`,
    [w.tenantId, uuidv7(), g, w.skuId, o.ordered, received, o.accepted, o.rejected, Number(o.rejected) > 0 ? 'DAMAGED' : null, uuidv7(), uuidv7(), uuidv7()],
  );
  return po;
}

test('rating: on time, quality and fill rate come from posted receipts; reversed receipts and other suppliers do not count', async () => {
  const w = await seedWorld(db, { code: 'p1' });
  const good = await supplier(w, 5);
  const poor = await supplier(w, 5);
  // good: 2 receipts, both on time (lead 4 and 6 days), nothing rejected, full quantity
  await order(w, good, { ordered: '100', accepted: '100', rejected: '0', orderDate: '2026-06-01', expected: '2026-06-06', receipt: '2026-06-05' });
  await order(w, good, { ordered: '100', accepted: '100', rejected: '0', orderDate: '2026-06-10', expected: '2026-06-16', receipt: '2026-06-16' });
  // poor: 1 late receipt (lead 10), 20% rejected, 80 of 100 accepted
  await order(w, poor, { ordered: '100', accepted: '80', rejected: '20', orderDate: '2026-06-01', expected: '2026-06-05', receipt: '2026-06-11' });
  // a reversed receipt for the good supplier is ignored
  await order(w, good, {
    ordered: '100',
    accepted: '0',
    rejected: '100',
    orderDate: '2026-06-02',
    expected: '2026-06-03',
    receipt: '2026-06-20',
    status: 'REVERSED',
  });
  const rep = await run(w.ctx, (tx) => supplierPerformance(tx, { from: '2026-06-01', to: '2026-06-30' }));
  const g = rep.rows.find((r) => r.supplierId === good)!;
  const p = rep.rows.find((r) => r.supplierId === poor)!;
  assert.equal(g.receipts, 2);
  assert.equal(g.avgLeadDays, '5.00');
  assert.equal(g.onTimePct, '100.00');
  assert.equal(g.qualityPct, '100.00');
  assert.equal(g.fillPct, '100.00');
  assert.equal(g.score, '100.00');
  assert.equal(g.band, 'A');
  assert.equal(p.onTimePct, '0.00');
  assert.equal(p.qualityPct, '80.00');
  assert.equal(p.fillPct, '80.00');
  assert.equal(p.score, '48.00'); // 0.4 x 0 + 0.3 x 80 + 0.3 x 80
  assert.equal(p.band, 'D');
  const only = await run(w.ctx, (tx) => supplierPerformance(tx, { from: '2026-06-01', to: '2026-06-30', supplierId: poor }));
  assert.equal(only.rows.length, 1);
  assert.deepEqual([ratingBand(85), ratingBand(70), ratingBand(50), ratingBand(49.99)], ['A', 'B', 'C', 'D']);
});

test('an order without an expected date is left out of the on-time figure; the period limits the receipts; bad input is refused', async () => {
  const w = await seedWorld(db, { code: 'p2' });
  const s = await supplier(w, null);
  await order(w, s, { ordered: '10', accepted: '10', rejected: '0', orderDate: '2026-06-01', expected: null, receipt: '2026-06-08' });
  await order(w, s, { ordered: '10', accepted: '10', rejected: '0', orderDate: '2026-07-01', expected: '2026-07-05', receipt: '2026-07-04' });
  const june = (await run(w.ctx, (tx) => supplierPerformance(tx, { from: '2026-06-01', to: '2026-06-30' }))).rows[0]!;
  assert.equal(june.receipts, 1);
  assert.equal(june.onTimePct, null);
  assert.equal(june.score, '100.00', 'scored on the figures that exist');
  assert.equal((await run(w.ctx, (tx) => supplierPerformance(tx, { from: '2026-08-01', to: '2026-08-31' }))).rows.length, 0);
  await refused(
    run(w.ctx, (tx) => supplierPerformance(tx, { from: 'June', to: '2026-06-30' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => supplierPerformance(tx, { from: '2026-06-30', to: '2026-06-01' })),
    'VALIDATION_FAILED',
  );
});

test('lead-time history lists each order against its expected date and the stated lead time; isolation and scope hold', async () => {
  const a = await seedWorld(db, { code: 'p3' });
  const b = await seedWorld(db, { code: 'p4' });
  const s = await supplier(a, 7);
  const po = await order(a, s, { ordered: '10', accepted: '10', rejected: '0', orderDate: '2026-06-01', expected: '2026-06-06', receipt: '2026-06-09' });
  await order(a, s, { ordered: '10', accepted: '10', rejected: '0', orderDate: '2026-06-10', expected: '2026-06-15', receipt: '2026-06-13' });
  const h = await run(a.ctx, (tx) => leadTimeHistory(tx, s));
  assert.equal(h.statedLeadDays, 7);
  assert.equal(h.observedAvgDays, '5.50'); // (8 + 3) / 2
  const first = h.orders.find((o) => o.poId === po)!;
  assert.equal(first.leadDays, 8);
  assert.equal(first.lateDays, 3);
  assert.equal(h.orders.find((o) => o.poId !== po)!.lateDays, -2, 'early is negative');
  assert.equal((await run(a.ctx, (tx) => leadTimeHistory(tx, s, { from: '2026-06-05' }))).orders.length, 1);
  await refused(
    run(b.ctx, (tx) => leadTimeHistory(tx, s)),
    'NOT_FOUND',
  );
  await refused(
    run(a.ctx, (tx) => leadTimeHistory(tx, 'nope')),
    'NOT_FOUND',
  );
  assert.equal((await run(a.ctx, (tx) => leadTimeHistory(tx, s, { scope: [uuidv7()] }))).orders.length, 0);
});
