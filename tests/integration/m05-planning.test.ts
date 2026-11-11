import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  abcClasses,
  approveAdjustment,
  assignInvestigation,
  cancelCount,
  cancelInvestigation,
  createCyclePlan,
  deletePolicy,
  getCount,
  getInvestigation,
  listCyclePlans,
  listInvestigations,
  listPolicies,
  openFromIntegrity,
  openInvestigation,
  postMovement,
  removeCapacity,
  resolveInvestigation,
  runCyclePlans,
  savePolicy,
  setCapacity,
  setCyclePlanActive,
  suggestLotSize,
  suggestSafetyStock,
  utilisation,
} from '#inventory';
import type { StockAccess } from '#inventory';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M05 planning on real PostgreSQL: safety stock policy (UC-303), EOQ and lot sizing (UC-304), warehouse capacity (UC-314), cycle-count plans (UC-315), discrepancy investigation (UC-310).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const ALL: StockAccess = { canSeeValue: true, scope: [] };
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const as = (w: World, actorId: string): RequestContext => ({ ...w.ctx, actorId });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const a = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const today = async () => (await a(`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** 90 days of sales of the product: 2 a day on even days, 4 on odd days, so the mean is 3 and the deviation 1. */
async function sales(w: World, skuId = w.skuId): Promise<void> {
  await a(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -(CASE WHEN i % 2 = 0 THEN 2 ELSE 4 END), 100, 'sale', ${TODAY} - i FROM generate_series(0, 89) i`,
    [w.tenantId, w.warehouseId, skuId, w.batchOld],
  );
}

test('UC-303 safety stock policy: saved per product and branch, flags stock at or below it, and a suggestion comes from the demand deviation', async () => {
  const w = await seedWorld(db, { code: 'pl1' });
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, ALL, { skuId: w.skuId, safetyQty: '-1' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, { ...ALL, scope: [w.branchId] }, { skuId: w.skuId, safetyQty: '3' })),
    'FORBIDDEN',
  );
  const p = await run(w.ctx, (tx) => savePolicy(tx, ALL, { skuId: w.skuId, safetyQty: '12', orderingCost: '100', holdingCost: '10', lotMultiple: '25' }));
  assert.equal(p.branchId, null);
  assert.equal(p.available, '10.000000');
  assert.equal(p.belowSafety, true, '10 on hand is under a safety stock of 12');
  assert.equal((await run(w.ctx, (tx) => listPolicies(tx, ALL, { belowSafety: true }))).length, 1);
  const b = await run(w.ctx, (tx) => savePolicy(tx, ALL, { skuId: w.skuId, branchId: w.branchId, safetyQty: '4' }));
  assert.equal(b.belowSafety, false);
  assert.equal((await run(w.ctx, (tx) => listPolicies(tx, ALL, { belowSafety: true }))).length, 1, 'the product-wide policy is still breached');
  await sales(w);
  const s = await run(w.ctx, (tx) => suggestSafetyStock(tx, ALL, { skuId: w.skuId, branchId: w.branchId, windowDays: 90, leadTimeDays: 7 }));
  assert.equal(s.avgDailyDemand, '3.000000');
  assert.equal(s.demandStdDev, '1.000000');
  assert.equal(s.suggestedSafetyQty, '4.352', '1.6449 x 1 x sqrt(7)');
  await refused(
    run(w.ctx, (tx) => suggestSafetyStock(tx, ALL, { skuId: w.skuId, branchId: w.branchId, serviceLevel: '0.5' })),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(w.ctx, (tx) => listPolicies(tx, ALL, { skuId: w.skuId }))).length, 2, 'nothing was saved by the suggestion');
  await run(w.ctx, (tx) => deletePolicy(tx, ALL, w.skuId, w.branchId));
  await refused(
    run(w.ctx, (tx) => deletePolicy(tx, ALL, w.skuId, w.branchId)),
    'NOT_FOUND',
  );
});

test('UC-304 economic order quantity: sqrt(2DS/H) from sales history, raised to the minimum lot and rounded to the lot multiple; costs are needed', async () => {
  const w = await seedWorld(db, { code: 'pl2' });
  await sales(w);
  await refused(
    run(w.ctx, (tx) => suggestLotSize(tx, ALL, { skuId: w.skuId, branchId: w.branchId, windowDays: 90 })),
    'POLICY_INCOMPLETE',
  );
  const plain = await run(w.ctx, (tx) =>
    suggestLotSize(tx, ALL, { skuId: w.skuId, branchId: w.branchId, windowDays: 90, orderingCost: '100', holdingCost: '10' }),
  );
  assert.equal(plain.annualDemand, '1095.000', '270 sold in 90 days is 1095 a year');
  assert.equal(plain.economicOrderQty, '147.986');
  assert.equal(plain.suggestedLot, '147.986');
  await run(w.ctx, (tx) => savePolicy(tx, ALL, { skuId: w.skuId, safetyQty: '0', orderingCost: '100', holdingCost: '10', lotMultiple: '25', minLot: '50' }));
  const lot = await run(w.ctx, (tx) => suggestLotSize(tx, ALL, { skuId: w.skuId, branchId: w.branchId, windowDays: 90 }));
  assert.equal(lot.suggestedLot, '150.000', 'rounded up to a multiple of 25');
  assert.equal(lot.ordersPerYear, '7.30');
  await refused(
    run(w.ctx, (tx) => suggestLotSize(tx, ALL, { skuId: w.skuId, branchId: w.branchId, windowDays: 5 })),
    'VALIDATION_FAILED',
  );
});

test('UC-314 capacity: utilisation is reported against the limit and an enforced limit refuses an inward movement that does not fit', async () => {
  const w = await seedWorld(db, { code: 'pl3' });
  const inward = (qty: string, type: 'GRN_RECEIPT' | 'TRANSFER_IN' | 'ADJUST_PLUS' = 'TRANSFER_IN') =>
    run(w.ctx, (tx) =>
      postMovement(tx, {
        warehouseId: w.warehouseId,
        skuId: w.skuId,
        batchId: w.batchOld,
        type,
        qty,
        direction: 'IN',
        unitCost: '100',
        sourceType: 'test',
        sourceId: uuidv7(),
        sourceLineId: uuidv7(),
        businessDate: '2026-06-15',
      }),
    );
  assert.equal((await run(w.ctx, (tx) => utilisation(tx, ALL, { warehouseId: w.warehouseId })))[0]!.status, 'NO_LIMIT');
  await refused(
    run(w.ctx, (tx) => setCapacity(tx, ALL, w.warehouseId, { maxQty: '0' })),
    'VALIDATION_FAILED',
  );
  const c = await run(w.ctx, (tx) => setCapacity(tx, ALL, w.warehouseId, { maxQty: '12', enforced: true, warnPct: 80 }));
  assert.equal(c.onHand, '10.000000');
  assert.equal(c.utilisationPct, '83.3');
  assert.equal(c.status, 'WARNING');
  await refused(inward('3'), 'CAPACITY_EXCEEDED');
  await refused(inward('3', 'GRN_RECEIPT'), 'CAPACITY_EXCEEDED');
  await inward('3', 'ADJUST_PLUS'); // a correction is never blocked
  assert.equal((await run(w.ctx, (tx) => utilisation(tx, ALL, { warehouseId: w.warehouseId })))[0]!.status, 'OVER');
  await run(w.ctx, (tx) => setCapacity(tx, ALL, w.warehouseId, { maxQty: '100', enforced: true }));
  await inward('3');
  await run(w.ctx, (tx) => setCapacity(tx, ALL, w.warehouseId, { maxQty: '14', enforced: false }));
  await inward('50'); // not enforced: reported only
  assert.equal((await run(w.ctx, (tx) => utilisation(tx, ALL, { warehouseId: w.warehouseId })))[0]!.status, 'OVER');
  await run(w.ctx, (tx) => removeCapacity(tx, ALL, w.warehouseId));
  await refused(
    run(w.ctx, (tx) => removeCapacity(tx, ALL, w.warehouseId)),
    'NOT_FOUND',
  );
  const other = await seedWorld(db, { code: 'pl3b' });
  await refused(
    run(other.ctx, (tx) => setCapacity(tx, ALL, w.warehouseId, { maxQty: '5' })),
    'NOT_FOUND',
  );
});

test('UC-315 cycle-count plans: A / B / C by sales value, due plans start a count of that class only, a busy warehouse is skipped, and the next date moves on', async () => {
  const w = await seedWorld(db, { code: 'pl4' });
  const sku2 = uuidv7();
  const sku3 = uuidv7();
  for (const [id, code] of [
    [sku2, 'SKU-B'],
    [sku3, 'SKU-C'],
  ] as const) {
    await a(`INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id) VALUES ($1, $2, $3, $3, $4)`, [w.tenantId, id, code, w.uomId]);
    await a(`INSERT INTO inventory.stock_balance (tenant_id, warehouse_id, sku_id, on_hand, avg_cost) VALUES ($1, $2, $3, 4, 50)`, [
      w.tenantId,
      w.warehouseId,
      id,
    ]);
  }
  const sale = (sku: string, qty: number, cost: number, batch = '00000000-0000-0000-0000-000000000000') =>
    a(
      `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date) VALUES ($1, $2, $3, $4, $5, 'SALE_ISSUE', $6, $7, 'sale', ${TODAY})`,
      [w.tenantId, uuidv7(), w.warehouseId, sku, batch, -qty, cost],
    );
  await sale(w.skuId, 10, 100, w.batchOld); // value 1000: class A
  await sale(sku2, 1, 150); // value 150: class B
  const d = await today();
  const classes = await run(w.ctx, (tx) => abcClasses(tx, w.warehouseId, d));
  assert.deepEqual([classes.get(w.skuId), classes.get(sku2), classes.get(sku3)], ['A', 'B', 'C']);
  await refused(
    run(w.ctx, (tx) => createCyclePlan(tx, ALL, { warehouseId: w.warehouseId, name: 'x', abcClass: 'Z', frequencyDays: 7 })),
    'VALIDATION_FAILED',
  );
  const planA = await run(w.ctx, (tx) => createCyclePlan(tx, ALL, { warehouseId: w.warehouseId, name: 'Fast movers', abcClass: 'A', frequencyDays: 7 }));
  const planAll = await run(w.ctx, (tx) => createCyclePlan(tx, ALL, { warehouseId: w.warehouseId, name: 'Everything', abcClass: 'ALL', frequencyDays: 30 }));
  const idle = await run(w.ctx, (tx) => createCyclePlan(tx, ALL, { warehouseId: w.warehouseId, name: 'Paused', abcClass: 'C', frequencyDays: 30 }));
  await run(w.ctx, (tx) => setCyclePlanActive(tx, ALL, idle.id, false));
  const r1 = await run(w.ctx, (tx) => runCyclePlans(tx, ALL));
  assert.equal(r1.started.length, 1);
  assert.equal(r1.started[0]!.planId, planA.id);
  assert.deepEqual(r1.skipped, [{ planId: planAll.id, reason: 'COUNT_ALREADY_OPEN' }], 'the second plan finds the warehouse busy');
  const count = await run(w.ctx, (tx) => getCount(tx, ALL, r1.started[0]!.countId));
  assert.equal(count.freeze, false, 'a cycle count does not freeze the warehouse');
  assert.deepEqual([...new Set(count.lines!.map((l) => l.skuId))], [w.skuId], 'only the A class product is counted');
  assert.equal(count.lines!.length, 2, 'both batches of it');
  const plans = await run(w.ctx, (tx) => listCyclePlans(tx, ALL));
  assert.equal(plans.find((p) => p.id === planA.id)!.nextDue, addDays(d, 7));
  assert.equal(plans.find((p) => p.id === planA.id)!.lastCountId, count.id);
  assert.equal((await run(w.ctx, (tx) => runCyclePlans(tx, ALL))).started.length, 0, 'nothing is due the same day');
  await run(w.ctx, (tx) => cancelCount(tx, ALL, count.id));
  const r2 = await run(w.ctx, (tx) => runCyclePlans(tx, ALL, { asOf: addDays(d, 8) }));
  assert.equal(r2.started.length, 1, 'a week later the A plan is due again; the ALL plan then finds the new count open');
  assert.equal(r2.started[0]!.planId, planA.id);
  assert.equal(r2.skipped.length, 1);
});

test('UC-310 discrepancy investigation: opened by a person or from the integrity check, assigned, resolved with the quantity found; a difference raises an adjustment that someone else approves', async () => {
  const w = await seedWorld(db, { code: 'pl5' });
  await a(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, 'ADJUSTMENT', '2026-27', 'ADJ/')`, [
    w.tenantId,
    uuidv7(),
    w.branchId,
  ]);
  const investigator = as(w, uuidv7());
  const approver = as(w, uuidv7());
  const inv = await run(w.ctx, (tx) =>
    openInvestigation(tx, ALL, { warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchOld, summary: 'Shelf shows fewer bags than the book' }),
  );
  assert.equal(inv.status, 'OPEN');
  assert.equal(inv.systemQty, '5.000000');
  await refused(
    run(w.ctx, (tx) => openInvestigation(tx, ALL, { warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchOld, summary: 'again' })),
    'INVESTIGATION_ALREADY_OPEN',
  );
  const asg = await run(w.ctx, (tx) => assignInvestigation(tx, ALL, inv.id, { assigneeId: investigator.actorId }));
  assert.equal(asg.status, 'ASSIGNED');
  await refused(
    run(w.ctx, (tx) => resolveInvestigation(tx, ALL, inv.id, { foundQty: '3', finding: 'two bags were damaged' })),
    'FORBIDDEN',
  );
  await refused(
    run(investigator, (tx) => resolveInvestigation(tx, ALL, inv.id, { foundQty: '3', finding: 'x' })),
    'VALIDATION_FAILED',
  );
  const done = await run(investigator, (tx) => resolveInvestigation(tx, ALL, inv.id, { foundQty: '3', finding: 'two bags were damaged and not booked' }));
  assert.equal(done.status, 'RESOLVED');
  assert.equal(done.resolution, 'ADJUSTED');
  assert.ok(done.adjustmentId);
  const onHand = async () => Number((await a(`SELECT on_hand::text AS n FROM inventory.stock_balance WHERE batch_id = $1`, [w.batchOld])).rows[0].n);
  assert.equal(await onHand(), 5, 'the investigation itself moves no stock');
  await run(approver, (tx) => approveAdjustment(tx, { ...ALL, approverLimit: null }, done.adjustmentId!));
  assert.equal(await onHand(), 3, 'the adjustment, approved by someone else, brings the book to what was found');
  await refused(
    run(investigator, (tx) => resolveInvestigation(tx, ALL, inv.id, { foundQty: '3', finding: 'again' })),
    'INVALID_TRANSITION',
  );
  // nothing differs: closed without an adjustment; a surplus needs no cost when the stock has one
  const same = await run(w.ctx, (tx) =>
    openInvestigation(tx, ALL, { warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchNew, summary: 'Counted twice, same' }),
  );
  const noAct = await run(w.ctx, (tx) => resolveInvestigation(tx, ALL, same.id, { foundQty: '5', finding: 'the shelf was recounted, all correct' }));
  assert.deepEqual([noAct.resolution, noAct.adjustmentId], ['NO_ACTION', null]);
  const gain = await run(w.ctx, (tx) =>
    openInvestigation(tx, ALL, { warehouseId: w.warehouseId, skuId: w.skuId, batchId: w.batchNew, summary: 'Extra bags on the shelf' }),
  );
  const found = await run(w.ctx, (tx) => resolveInvestigation(tx, ALL, gain.id, { foundQty: '6', finding: 'one bag was returned and not booked' }));
  assert.equal(found.resolution, 'ADJUSTED');
  // the integrity check: a balance that drifts from its ledger opens one investigation, once
  await a(`UPDATE inventory.stock_balance SET on_hand = on_hand + 1 WHERE batch_id = $1`, [w.batchOld]);
  const chk = await run(w.ctx, (tx) => openFromIntegrity(tx, ALL));
  assert.equal(chk.opened.length, 1);
  assert.equal(chk.opened[0]!.source, 'INTEGRITY');
  assert.equal((await run(w.ctx, (tx) => openFromIntegrity(tx, ALL))).alreadyOpen, 1);
  const cancelled = await run(w.ctx, (tx) => cancelInvestigation(tx, ALL, chk.opened[0]!.id));
  assert.equal(cancelled.status, 'CANCELLED');
  assert.equal((await run(w.ctx, (tx) => listInvestigations(tx, ALL, { status: 'RESOLVED' }))).length, 3);
  const other = await seedWorld(db, { code: 'pl6' });
  await refused(
    run(other.ctx, (tx) => getInvestigation(tx, ALL, inv.id)),
    'NOT_FOUND',
  );
  assert.equal((await run(other.ctx, (tx) => listInvestigations(tx, ALL, {}))).length, 0);
});
