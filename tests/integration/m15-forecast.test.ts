import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { weeklyDemandByProduct } from '#inventory';
import { purchaseDaysByCustomer, villageDemand } from '#reporting';
import {
  addDays,
  applyMethod,
  assertAiAllowed,
  compareGbm,
  createCampaignDraft,
  createEvent,
  deactivateEvent,
  decideCampaignDraft,
  decidePromotion,
  effectiveMethod,
  getPlanQuota,
  listEvents,
  logInvocation,
  productForecast,
  proposePromotion,
  qualityHistory,
  recommendReorder,
  repeatPurchase,
  resetMethod,
  saveComparison,
  shadowReport,
  suppressVillages,
  syncPlanQuota,
  updateSetting,
  usageThisMonth,
} from '#ai';
import { runAiPass } from '../../apps/api/src/ai-jobs.ts';
import { adoptedForecaster, runShadow, syncPlanQuotaFromPlan } from '../../apps/api/src/ai-forecast-scan.ts';
import { systemWho } from '../../apps/api/src/ai-scan.ts';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M15 package C1 on real PostgreSQL: village demand with suppression of small villages, the owner's event calendar, the method switch that needs an approved promotion, shadow forecasts that
// never change what people see, the quality snapshots of the scheduled pass, campaign drafts decided by a second person, and the plan-level quota.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const as = (w: World, actorId: string): RequestContext => ({ ...w.ctx, actorId });
const system = (w: World): RequestContext => ({ ...w.ctx, actorId: null });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const a = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const ACC = { canSeeValue: false, scope: [] as string[] };
const SALES = { scope: [] as string[], perms: ['reports.sales', 'customer.view'], roles: ['franchise_admin'] };
let n = 0;

/** A customer in a village (or none). */
async function customer(w: World, name: string, village: string | null, o: { mobile?: string } = {}): Promise<string> {
  const id = uuidv7();
  n++;
  await a(`INSERT INTO customer.customer (tenant_id, id, code, name, name_norm, village, mobile) VALUES ($1, $2, $3, $4, $5, $6, $7)`, [
    w.tenantId,
    id,
    `CUS-${String(10000 + n)}`,
    name,
    name.toLowerCase().replace(/\s/g, ''),
    village,
    o.mobile ?? null,
  ]);
  return id;
}
/** One finalized invoice with one line of `qty` units of the world's product, on `daysAgo`. */
async function bill(w: World, cid: string | null, qty: number, daysAgo: number): Promise<void> {
  n++;
  const id = uuidv7();
  await a(
    `INSERT INTO sales.invoice (tenant_id, id, branch_id, number, doc_type, status, invoice_date, subtotal, total, tender_mode, idempotency_key, finalized_at, customer_id, gross_total, discount_total, credit_amount)
     VALUES ($1, $2, $3, $4, 'TAX_INVOICE', 'FINALIZED', ${TODAY} - $5::int, $6, $6, 'CASH', $7, now(), $8, $6, 0, 0)`,
    [w.tenantId, id, w.branchId, `INV-C1-${n}`, daysAgo, qty * 100, `idem-${id}`, cid],
  );
  await a(
    `INSERT INTO sales.invoice_line (tenant_id, id, invoice_id, line_no, sku_id, warehouse_id, qty_base, unit_price, line_total, taxable_value, gross_amount)
     VALUES ($1, gen_random_uuid(), $2, 1, $3, $4, $5, 100, $6, $6, $6)`,
    [w.tenantId, id, w.skuId, w.warehouseId, qty, qty * 100],
  );
}
/** 80 weeks of sales with a short-term pattern a simple method cannot follow (one movement a week, `i` weeks ago). */
async function patterned(w: World, weeks = 80): Promise<void> {
  for (let i = 0; i < weeks; i++) {
    const chrono = weeks - 1 - i;
    const q = 20 + chrono * 1.5 + (chrono % 4 === 0 ? 6 : 0);
    await a(
      `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
       VALUES ($1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', $5, 100, 'sale', ${TODAY} - $6::int)`,
      [w.tenantId, w.warehouseId, w.skuId, w.batchOld, -q, i * 7],
    );
  }
}

test('village demand: villages with fewer than 5 customers or 10 bills are suppressed, and nothing in the output identifies a customer', async () => {
  const w = await seedWorld(db, { code: 'c1v' });
  // Rampur: 6 customers, 12 bills. Tiny: 4 customers, 20 bills. Quiet: 6 customers, 6 bills. Lone: 1 customer. Plus walk-in sales.
  for (let i = 0; i < 6; i++) {
    const c = await customer(w, `Rampur Farmer ${i}`, 'Rampur');
    await bill(w, c, 5, 10 + i);
    await bill(w, c, 5, 40 + i);
  }
  for (let i = 0; i < 4; i++) {
    const c = await customer(w, `Tiny Farmer ${i}`, 'Tinyville');
    for (let k = 0; k < 5; k++) await bill(w, c, 2, 5 + k);
  }
  for (let i = 0; i < 6; i++) await bill(w, await customer(w, `Quiet Farmer ${i}`, 'Quietpur'), 3, 20 + i);
  await bill(w, await customer(w, 'Lone Farmer', 'Lonely'), 100, 3);
  for (let i = 0; i < 15; i++) await bill(w, null, 1, 2 + i);
  const raw = await run(w.ctx, (tx) =>
    villageDemand(tx, SALES, {
      skuId: w.skuId,
      branchId: w.branchId,
      from: addDays(new Date().toISOString().slice(0, 10), -200),
      to: addDays(new Date().toISOString().slice(0, 10), 1),
    }),
  );
  assert.ok(raw.groups.length >= 5, 'the feed returns every group; the rule is applied on top');
  const shown = suppressVillages(raw.groups);
  assert.deepEqual(
    shown.villages.map((v) => v.village),
    ['Rampur'],
  );
  assert.equal(shown.villages[0]!.customers, 6);
  assert.equal(shown.villages[0]!.bills, 12);
  assert.equal(shown.villages[0]!.units, 60);
  assert.equal(shown.suppressedVillages, raw.groups.length - 1);
  const text = JSON.stringify(shown);
  for (const hidden of ['Tinyville', 'Quietpur', 'Lonely', 'Farmer', 'CUS-', 'Lone']) assert.ok(!text.includes(hidden), `${hidden} must not be in the output`);
  // the feed itself never carries a customer
  assert.ok(!JSON.stringify(raw).includes('Farmer'));
  // access: sales report permission is needed; a branch outside the scope is not found
  await refused(
    run(w.ctx, (tx) => villageDemand(tx, { ...SALES, perms: ['customer.view'] }, { skuId: w.skuId, from: '2026-01-01', to: '2026-12-31' })),
    'FORBIDDEN',
  );
  await refused(
    run(w.ctx, (tx) => villageDemand(tx, { ...SALES, scope: [uuidv7()] }, { skuId: w.skuId, branchId: w.branchId, from: '2026-01-01', to: '2026-12-31' })),
    'NOT_FOUND',
  );
  // another franchise sees none of it
  const other = await seedWorld(db, { code: 'c1v2' });
  assert.deepEqual((await run(other.ctx, (tx) => villageDemand(tx, SALES, { skuId: w.skuId, from: '2026-01-01', to: '2026-12-31' }))).groups, []);
});

test('purchase days feed: distinct days per customer, names only with customer.view, and repeat-purchase reads them', async () => {
  const w = await seedWorld(db, { code: 'c1p' });
  const c = await customer(w, 'Regular Buyer', 'Rampur');
  for (const d of [120, 90, 60, 30]) await bill(w, c, 1, d);
  await bill(w, c, 1, 30); // same day twice
  const named = await run(w.ctx, (tx) => purchaseDaysByCustomer(tx, SALES));
  assert.equal(named.items.length, 1);
  assert.equal(named.items[0]!.label, 'Regular Buyer');
  assert.equal(named.items[0]!.dates.length, 4);
  const masked = await run(w.ctx, (tx) => purchaseDaysByCustomer(tx, { ...SALES, perms: ['reports.sales'] }));
  assert.ok(!masked.items[0]!.label.includes('Regular'));
  const p = repeatPurchase(named.items[0]!.customerId, named.items[0]!.dates, named.asOf);
  assert.equal(p.typicalGapDays, 30);
  assert.equal(p.state, 'DUE_SOON');
  assert.equal(p.expectedNext, addDays(named.asOf, 0));
});

test('event calendar: the owner enters festivals; invalid input is refused; an event is switched off, never deleted', async () => {
  const w = await seedWorld(db, { code: 'c1e' });
  const ev = await run(w.ctx, (tx) =>
    createEvent(tx, { name: 'Local mela', startDate: '2027-01-10', endDate: '2027-01-14', upliftPct: 35, note: 'owner estimate' }),
  );
  assert.equal(ev.upliftPct, 35);
  assert.equal(ev.active, true);
  assert.equal((await run(w.ctx, (tx) => listEvents(tx, { from: '2027-01-12', to: '2027-02-01' }))).length, 1);
  assert.equal((await run(w.ctx, (tx) => listEvents(tx, { from: '2027-03-01' }))).length, 0);
  await refused(
    run(w.ctx, (tx) => createEvent(tx, { name: 'x', startDate: '2027-01-10', endDate: '2027-01-14', upliftPct: 10 })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createEvent(tx, { name: 'Fair', startDate: '2027-01-14', endDate: '2027-01-10', upliftPct: 10 })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createEvent(tx, { name: 'Fair', startDate: '2027-01-10', endDate: '2027-01-14', upliftPct: 900 })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createEvent(tx, { name: 'Fair', startDate: '2027-01-10', endDate: '2027-01-14' })),
    'VALIDATION_FAILED',
  ); // an uplift must be entered, never assumed
  await refused(
    run(w.ctx, (tx) => createEvent(tx, { name: 'Fair', startDate: '2027-01-10', endDate: '2027-01-14', upliftPct: 5, extra: 1 })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createEvent(tx, { name: 'Fair', startDate: '2027-01-10', endDate: '2027-01-14', upliftPct: 5, branchId: 'nope' })),
    'VALIDATION_FAILED',
  );
  await run(w.ctx, (tx) => deactivateEvent(tx, ev.id));
  assert.equal((await run(w.ctx, (tx) => listEvents(tx))).length, 0);
  assert.equal((await run(w.ctx, (tx) => listEvents(tx, { includeInactive: true }))).length, 1);
  // another franchise has its own calendar
  const other = await seedWorld(db, { code: 'c1e2' });
  assert.equal((await run(other.ctx, (tx) => listEvents(tx, { includeInactive: true }))).length, 0);
  await refused(
    run(w.ctx, (tx) => deactivateEvent(tx, uuidv7())),
    'NOT_FOUND',
  );
});

test('applied method: nothing is switched without an approved promotion for this product and branch; the forecast honours it; one call goes back', async () => {
  const w = await seedWorld(db, { code: 'c1m' });
  await patterned(w);
  const d = await run(w.ctx, (tx) => weeklyDemandByProduct(tx, ACC, { branchId: w.branchId, periods: 104, limit: 5 }));
  const p = d.items.find((x) => x.skuId === w.skuId)!;
  const hist = p.history.slice(p.history.findIndex((x) => x !== null));
  const cmp = compareGbm(hist, 52, d.asOf);
  assert.equal(cmp.decision, 'REVIEW_CHALLENGER', JSON.stringify(cmp.scores));
  const stored = await run(as(w, uuidv7()), (tx) => saveComparison(tx, w.skuId, w.branchId, cmp));
  assert.equal(stored.best, 'gbm');
  const proposer = uuidv7();
  const approver = uuidv7();
  const promo = await run(as(w, proposer), (tx) => proposePromotion(tx, stored.id));
  assert.equal(promo.methodId, 'gbm');

  // 1. proposed only: refused by the application and by the database
  await refused(
    run(as(w, approver), (tx) => applyMethod(tx, w.skuId, w.branchId, promo.id)),
    'PROMOTION_NOT_APPROVED',
  );
  await assert.rejects(
    a(`INSERT INTO ai.forecast_method (tenant_id, sku_id, branch_id, method_id, promotion_id, set_by) VALUES ($1, $2, $3, 'gbm', $4, $5)`, [
      w.tenantId,
      w.skuId,
      w.branchId,
      promo.id,
      approver,
    ]),
    /PROMOTION_NOT_APPROVED/,
  );
  let m = await run(w.ctx, (tx) => effectiveMethod(tx, w.skuId, w.branchId));
  assert.equal(m.method, 'baseline');
  const before = productForecast(hist, { method: m.method, asOf: d.asOf });
  assert.equal(before.method, 'baseline');
  assert.equal(await run(w.ctx, (tx) => adoptedForecaster(tx, w.skuId, w.branchId, hist, d.asOf)), undefined, 'the engine gets no forecaster');

  // 2. approved by a DIFFERENT person: only then can it be applied, and only to its own product and branch
  await refused(
    run(as(w, proposer), (tx) => decidePromotion(tx, promo.id, { decision: 'APPROVED', note: 'self approval' })),
    'APPROVAL_SAME_PERSON',
  );
  await run(as(w, approver), (tx) => decidePromotion(tx, promo.id, { decision: 'APPROVED', note: 'back-test and shadow look fine' }));
  await refused(
    run(as(w, approver), (tx) => applyMethod(tx, uuidv7(), w.branchId, promo.id)),
    'PROMOTION_MISMATCH',
  );
  await refused(
    run(as(w, approver), (tx) => applyMethod(tx, w.skuId, uuidv7(), promo.id)),
    'PROMOTION_MISMATCH',
  );
  m = await run(as(w, approver), (tx) => applyMethod(tx, w.skuId, w.branchId, promo.id));
  assert.equal(m.method, 'gbm');
  assert.equal(m.promotionId, promo.id);

  // 3. the forecast honours it: the table method and the reorder engine both use gbm now
  const after = productForecast(hist, { method: m.method, asOf: d.asOf });
  assert.equal(after.method, 'gbm');
  assert.notDeepEqual(
    after.weeks.map((x) => x.value),
    before.weeks.map((x) => x.value),
  );
  const fc = await run(w.ctx, (tx) => adoptedForecaster(tx, w.skuId, w.branchId, hist, d.asOf));
  assert.ok(fc, 'a forecaster is handed to the engine');
  const base = { history: hist, periodDays: 7, onHand: 10, reserved: 0, onOrder: 0, leadTimeDays: 7, safetyDays: 3, today: d.asOf };
  const plain = recommendReorder(base);
  const adopted = recommendReorder({ ...base, forecaster: fc! });
  assert.ok(plain.method === 'seasonal_naive' || plain.method === 'moving_average');
  assert.equal(adopted.method, 'gbm');
  assert.notEqual(adopted.dailyDemand, plain.dailyDemand);
  assert.match(adopted.assumptions.join(' '), /adopted/);

  // 4. a later rejection cannot happen to an approved promotion, but if the row is not backed by an approved promotion the engine ignores it
  await refused(
    run(as(w, uuidv7()), (tx) => decidePromotion(tx, promo.id, { decision: 'REJECTED', note: 'changed my mind' })),
    'INVALID_TRANSITION',
  );

  // 5. back to the baseline in one call; a second call is harmless
  const back = await run(as(w, approver), (tx) => resetMethod(tx, w.skuId, w.branchId));
  assert.equal(back.method, 'baseline');
  assert.equal((await run(as(w, approver), (tx) => resetMethod(tx, w.skuId, w.branchId))).method, 'baseline');
  assert.equal(await run(w.ctx, (tx) => adoptedForecaster(tx, w.skuId, w.branchId, hist, d.asOf)), undefined);
  // another franchise cannot see or use this franchise's promotion
  const other = await seedWorld(db, { code: 'c1m2' });
  await refused(
    run(as(other, uuidv7()), (tx) => applyMethod(tx, w.skuId, w.branchId, promo.id)),
    'NOT_FOUND',
  );
});

test('shadow forecasts: stored next to the champion, scored from the ledger when the week is over, reported over time, and the forecast people see does not change', async () => {
  const w = await seedWorld(db, { code: 'c1s' });
  await patterned(w);
  const d0 = await run(w.ctx, (tx) => weeklyDemandByProduct(tx, ACC, { branchId: w.branchId, periods: 104, limit: 5 }));
  const p0 = d0.items.find((x) => x.skuId === w.skuId)!;
  const hist = p0.history.slice(p0.history.findIndex((x) => x !== null));
  const shownBefore = productForecast(hist, { method: (await run(w.ctx, (tx) => effectiveMethod(tx, w.skuId, w.branchId))).method, asOf: d0.asOf });

  // eight past weeks where the challenger was closer than the champion; they were made in the past and are scored by the next pass
  for (let k = 0; k < 8; k++) {
    const from = 14 + 7 * k;
    const actual = 20 + (79 - (k + 2)) * 1.5 + ((79 - (k + 2)) % 4 === 0 ? 6 : 0);
    await a(
      `INSERT INTO ai.shadow_forecast (tenant_id, id, sku_id, branch_id, made_on, target_from, target_to, champion_method, champion_value, challenger_method, challenger_value)
       VALUES ($1, gen_random_uuid(), $2, $3, ${TODAY} - $4::int - 1, ${TODAY} - $4::int, ${TODAY} - $4::int + 6, 'baseline', $5, 'gbm', $6)`,
      [w.tenantId, w.skuId, w.branchId, from, actual + 10, actual + 1],
    );
  }
  assert.equal(
    (await run(w.ctx, (tx) => shadowReport(tx, { skuId: w.skuId }))).find((r) => r.challenger === 'gbm')!.verdict,
    'TOO_EARLY',
    'nothing is scored yet',
  );
  const r1 = await run(system(w), (tx) => runShadow(tx, { ...systemWho(), perms: [...systemWho().perms] }, w.branchId));
  assert.equal(r1.recorded, 1, 'one new non-overlapping week is recorded');
  assert.equal(r1.scored, 8, 'every week that is over is scored from the stock ledger');
  const rep = (await run(w.ctx, (tx) => shadowReport(tx, { skuId: w.skuId, branchId: w.branchId }))).find((r) => r.challenger === 'gbm')!;
  assert.equal(rep.scored, 8);
  assert.equal(rep.open, 1);
  assert.equal(rep.verdict, 'CHALLENGER_BETTER');
  assert.ok(rep.challengerWape! < rep.championWape!);
  // a second pass the same day adds nothing and scores nothing new
  const r2 = await run(system(w), (tx) => runShadow(tx, systemWho(), w.branchId));
  assert.equal(r2.recorded, 0);
  assert.equal(r2.scored, 0);
  // the stored week holds BOTH forecasts for the same week
  const row = (
    await a(`SELECT champion_method, challenger_method, target_from, target_to, actual FROM ai.shadow_forecast WHERE tenant_id = $1 AND actual IS NULL`, [
      w.tenantId,
    ])
  ).rows[0];
  assert.equal(row.champion_method, 'baseline');
  assert.equal(row.challenger_method, 'gbm');
  assert.equal(row.actual, null);
  // scored rows are evidence: they cannot be changed or deleted
  await assert.rejects(a(`UPDATE ai.shadow_forecast SET actual = 1 WHERE tenant_id = $1 AND actual IS NOT NULL`, [w.tenantId]), /IMMUTABLE_RECORD/);
  await assert.rejects(a(`DELETE FROM ai.shadow_forecast WHERE tenant_id = $1`, [w.tenantId]));

  // THE POINT: after all of that the forecast people see is exactly what it was, because no approved promotion exists
  const m = await run(w.ctx, (tx) => effectiveMethod(tx, w.skuId, w.branchId));
  assert.equal(m.method, 'baseline');
  const shownAfter = productForecast(hist, { method: m.method, asOf: d0.asOf });
  assert.deepEqual(shownAfter, shownBefore);
  assert.equal(await run(w.ctx, (tx) => adoptedForecaster(tx, w.skuId, w.branchId, hist, d0.asOf)), undefined);
  assert.equal((await a(`SELECT count(*)::int AS n FROM ai.forecast_method WHERE tenant_id = $1`, [w.tenantId])).rows[0].n, 0);
  // the database refuses malformed windows
  await assert.rejects(
    a(
      `INSERT INTO ai.shadow_forecast (tenant_id, id, sku_id, branch_id, made_on, target_from, target_to, champion_method, champion_value, challenger_method, challenger_value) VALUES ($1, gen_random_uuid(), $2, $3, ${TODAY}, ${TODAY}, ${TODAY} + 6, 'baseline', 1, 'gbm', 1)`,
      [w.tenantId, w.skuId, w.branchId],
    ),
    /shadow_window/,
  );
});

test('scheduled pass: quality snapshots per branch and per source, once a day, new job names accepted by the database, a poor source raises a signal', async () => {
  const w = await seedWorld(db, { code: 'c1q' });
  await patterned(w, 30);
  // customers: half have no village, none has a mobile, two are the same person entered twice
  for (let i = 0; i < 4; i++) await customer(w, `Cust ${i}`, i < 2 ? 'Rampur' : null);
  await customer(w, 'Cust 0', 'Rampur');
  // prices: one product with no price, none below cost yet; one extra product priced below its purchase price
  const sku2 = uuidv7();
  await a(`INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id) VALUES ($1, $2, 'SEED-1', 'Hybrid seed', $3)`, [w.tenantId, sku2, w.uomId]);
  await a(
    `INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, selling_price, purchase_price) VALUES ($1, gen_random_uuid(), $2, ${TODAY} - 5, 80, 120)`,
    [w.tenantId, sku2],
  );
  // suppliers: one without a lead time
  await a(
    `INSERT INTO procurement.supplier (tenant_id, id, code, name, name_norm, state_code) VALUES ($1, gen_random_uuid(), 'SUP-00001', 'Agro Supplies', 'agrosupplies', '27')`,
    [w.tenantId],
  );

  const first = await run(system(w), (tx) => runAiPass(tx));
  const quality = first.ran.filter((r) => r.job === 'QUALITY_SNAPSHOT');
  assert.equal(quality.length, 2, 'one for the branch, one for the franchise-wide sources');
  assert.ok(
    quality.every((r) => r.outcome === 'OK'),
    JSON.stringify(quality),
  );
  assert.ok(first.ran.some((r) => r.job === 'SHADOW_FORECAST' && r.outcome === 'OK'));
  const snaps = await run(w.ctx, (tx) => qualityHistory(tx, { days: 5 }));
  const by = Object.fromEntries(snaps.map((s) => [s.source, s]));
  assert.ok(by.STOCK_HISTORY && by.CUSTOMERS && by.PRICES && by.SUPPLIERS, Object.keys(by).join());
  assert.equal(by.STOCK_HISTORY.branchId, w.branchId);
  assert.equal(by.CUSTOMERS.branchId, null);
  assert.equal(by.CUSTOMERS.checked, 5);
  assert.ok(by.CUSTOMERS.score < 60, 'missing villages and mobiles, and a duplicate, cost points');
  assert.equal(by.SUPPLIERS.score, 0);
  assert.equal(by.PRICES.checked, 2);
  const priceIssues = (by.PRICES.detail as { issues: { code: string; count: number }[] }).issues.map((i) => i.code).sort();
  assert.deepEqual(priceIssues, ['NO_PRICE', 'PRICE_BELOW_COST'].sort());
  // no customer name or number in any snapshot
  assert.ok(!JSON.stringify(snaps).includes('Cust 0'));
  // a poor source is a signal for people who may see inventory
  const sig = (await a(`SELECT kind, subject_ref FROM ai.risk_signal WHERE tenant_id = $1 AND kind = 'DATA_QUALITY' ORDER BY subject_ref`, [w.tenantId])).rows;
  assert.ok(sig.some((s) => s.subject_ref === 'SUPPLIERS'));
  // once a day: a second pass finds them done
  const second = await run(system(w), (tx) => runAiPass(tx));
  assert.ok(second.ran.filter((r) => r.job === 'QUALITY_SNAPSHOT' || r.job === 'SHADOW_FORECAST').every((r) => r.outcome === 'ALREADY_DONE'));
  // the database accepts both new job names whatever form the job CHECK has (a list that this migration extended, or a name-format rule), and still refuses a malformed one
  for (const j of ['QUALITY_SNAPSHOT', 'SHADOW_FORECAST'])
    await a(`INSERT INTO ai.job_run (tenant_id, id, job, run_on, outcome, forced) VALUES ($1, gen_random_uuid(), $2, ${TODAY} - 3, 'OK', true)`, [
      w.tenantId,
      j,
    ]);
  await assert.rejects(
    a(`INSERT INTO ai.job_run (tenant_id, id, job, run_on, outcome) VALUES ($1, gen_random_uuid(), 'bad job; drop', ${TODAY}, 'OK')`, [w.tenantId]),
    /job_run_job/,
  );
  // the snapshot is a single row per source and day: forcing the pass again replaces it
  await run(system(w), (tx) => runAiPass(tx, { force: true }));
  assert.equal((await a(`SELECT count(*)::int AS n FROM ai.quality_snapshot WHERE tenant_id = $1 AND source = 'CUSTOMERS'`, [w.tenantId])).rows[0].n, 1);
});

test('campaign drafts: a second person decides, a withdrawn consent drops the customer on approval, the DB refuses a self-decision, and nothing is sent', async () => {
  const w = await seedWorld(db, { code: 'c1c' });
  const ids = [uuidv7(), uuidv7(), uuidv7()];
  const maker = uuidv7();
  const checker = uuidv7();
  const draft = await run(as(w, maker), (tx) =>
    createCampaignDraft(tx, {
      name: 'Win back inactive',
      channel: 'SMS',
      criteria: { states: ['INACTIVE'] },
      audience: ids.map((id) => ({ customerId: id, state: 'INACTIVE', daysSincePurchase: 120 })),
      excluded: { noConsentOnFile: 2, consentWithdrawn: 1 },
    }),
  );
  assert.equal(draft.status, 'DRAFT');
  assert.equal(draft.audienceSize, 3);
  assert.match(draft.notice, /Nothing was sent/);
  assert.ok(!JSON.stringify(draft).includes('Win back inactive\u0000'));
  await refused(
    run(as(w, maker), (tx) => decideCampaignDraft(tx, draft.id, { decision: 'APPROVED', note: 'looks right' }, new Set(ids))),
    'APPROVAL_SAME_PERSON',
  );
  await assert.rejects(
    a(`UPDATE ai.campaign_draft SET status = 'APPROVED', decided_by = created_by, decided_at = now() WHERE id = $1`, [draft.id]),
    /draft_two_people/,
  );
  await refused(
    run(as(w, checker), (tx) => decideCampaignDraft(tx, draft.id, { decision: 'APPROVED' }, new Set(ids))),
    'VALIDATION_FAILED',
  ); // a reason is required
  await refused(
    run(as(w, checker), (tx) => decideCampaignDraft(tx, draft.id, { decision: 'SENT', note: 'abc' }, new Set(ids))),
    'VALIDATION_FAILED',
  ); // there is no "sent"
  // one customer withdrew consent between the draft and the approval
  const out = await run(as(w, checker), (tx) =>
    decideCampaignDraft(tx, draft.id, { decision: 'APPROVED', note: 'reviewed the list' }, new Set([ids[0]!, ids[1]!])),
  );
  assert.equal(out.status, 'APPROVED');
  assert.deepEqual(out.approvedIds, [ids[0], ids[1]]);
  await refused(
    run(as(w, checker), (tx) => decideCampaignDraft(tx, draft.id, { decision: 'DISCARDED', note: 'too late' }, new Set())),
    'INVALID_TRANSITION',
  );
  // a bad channel and a missing name are refused; there is no table or column in the draft that sends anything
  await refused(
    run(as(w, maker), (tx) => createCampaignDraft(tx, { name: 'Bad', channel: 'FAX', criteria: {}, audience: [], excluded: {} })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(as(w, maker), (tx) => createCampaignDraft(tx, { name: 'x', channel: 'SMS', criteria: {}, audience: [], excluded: {} })),
    'VALIDATION_FAILED',
  );
  assert.equal((await a(`SELECT count(*)::int AS n FROM comms.message WHERE tenant_id = $1`, [w.tenantId])).rows[0].n, 0, 'M14 is untouched');
  // another franchise sees no drafts
  const other = await seedWorld(db, { code: 'c1c2' });
  await refused(
    run(as(other, uuidv7()), (tx) => decideCampaignDraft(tx, draft.id, { decision: 'DISCARDED', note: 'not mine' }, new Set())),
    'NOT_FOUND',
  );
});

test('plan quota: the effective quota is the lower of the plan limit and the franchise setting; no plan limit means the setting alone; the lower quota is enforced', async () => {
  const w = await seedWorld(db, { code: 'c1u' });
  const actor = uuidv7();
  // default: no plan row, the franchise quota applies
  let u = await run(as(w, actor), (tx) => usageThisMonth(tx));
  assert.equal(u.planQuota, null);
  assert.equal(u.quota, u.franchiseQuota);
  assert.equal(u.limitedBy, 'FRANCHISE_SETTING');
  // the plan allows only 3 calls
  assert.equal((await run(as(w, actor), (tx) => syncPlanQuota(tx, 3))).quota, 3);
  u = await run(as(w, actor), (tx) => usageThisMonth(tx));
  assert.equal(u.quota, 3);
  assert.equal(u.limitedBy, 'PLAN');
  for (let i = 0; i < 3; i++) {
    await run(as(w, actor), async (tx) => {
      await assertAiAllowed(tx, 'ai.test');
      await logInvocation(tx, { tool: 'ai.test', outcome: 'OK', input: { i } });
    });
  }
  await refused(
    run(as(w, actor), (tx) => assertAiAllowed(tx, 'ai.test')),
    'AI_QUOTA_EXCEEDED',
  );
  // the franchise sets a LOWER quota than the plan: the lower one applies
  await run(as(w, actor), (tx) => syncPlanQuota(tx, 500));
  await run(as(w, actor), (tx) => updateSetting(tx, { monthlyQuota: 10 }, 1));
  u = await run(as(w, actor), (tx) => usageThisMonth(tx));
  assert.equal(u.quota, 10);
  assert.equal(u.limitedBy, 'FRANCHISE_SETTING');
  assert.equal(u.planQuota, 500);
  // an unlimited plan (null) leaves the franchise setting alone; the call is allowed again
  await run(as(w, actor), (tx) => syncPlanQuota(tx, null));
  assert.equal((await run(as(w, actor), (tx) => getPlanQuota(tx))).quota, null);
  await run(as(w, actor), (tx) => assertAiAllowed(tx, 'ai.test'));
  await refused(
    run(as(w, actor), (tx) => syncPlanQuota(tx, -1)),
    'VALIDATION_FAILED',
  );
  // another franchise is not limited by this one
  const other = await seedWorld(db, { code: 'c1u2' });
  assert.equal((await run(as(other, actor), (tx) => usageThisMonth(tx))).planQuota, null);
});

test('plan quota from the plan: a franchise whose plan does not define the AI quota key has no plan limit', async () => {
  const w = await seedWorld(db, { code: 'c1n' });
  // seedWorld creates no subscription at all: the key is absent, which means no plan limit (not zero)
  const q = await run(as(w, uuidv7()), (tx) => syncPlanQuotaFromPlan(tx));
  assert.equal(q.quota, null);
  const u = await run(as(w, uuidv7()), (tx) => usageThisMonth(tx));
  assert.equal(u.quota, u.franchiseQuota);
});
