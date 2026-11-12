import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { demandSeries, expiryExposure } from '#inventory';
import { createRequisition, onOrderQty, purchaseRateHistory } from '#procurement';
import { customerSignals } from '#reporting';
import {
  addDays,
  assessExpiry,
  approveRecommendation,
  createReorderRecommendation,
  decisionLog,
  editReorderQuantity,
  executeRecommendation,
  getRecommendation,
  getSetting,
  listRecommendations,
  recommendReorder,
  recordFeedback,
  recordOutcome,
  rejectRecommendation,
  updateSetting,
  usageThisMonth,
} from '#ai';
import type { ReorderPayload } from '#ai';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M15 slice 1 against a real PostgreSQL: the reorder flow (forecast -> recommendation -> approval bound to the payload -> requisition DRAFT in M06 -> feedback -> outcome),
// with the safety properties of D13 / D18: edited payload voids the approval, a token works once, another tenant sees nothing, the kill switch and the quota stop the AI, the log cannot be edited.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const SECRET = 's'.repeat(40);
const ALL: { canSeeValue: boolean; scope: string[] } = { canSeeValue: false, scope: [] };
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const a = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const todayIso = async () => (await a(`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS d`)).rows[0].d as string;

/** `days` days of sales: 3 a day, ending today. */
async function sales(w: World, days: number): Promise<void> {
  await a(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -3, 100, 'sale', ${TODAY} - i FROM generate_series(0, $5::int - 1) i`,
    [w.tenantId, w.warehouseId, w.skuId, w.batchOld, days],
  );
}
const setStock = (w: World, qty: number) =>
  a(`UPDATE inventory.stock_balance SET on_hand = $1, reserved = 0 WHERE tenant_id = $2 AND sku_id = $3`, [qty, w.tenantId, w.skuId]).then(() =>
    a(`UPDATE inventory.stock_balance SET on_hand = 0 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id <> $3`, [w.tenantId, w.skuId, w.batchOld]),
  );

/** The same steps the API controller takes, using the real ports. */
async function forecast(w: World, over: { lead?: number; safety?: number } = {}) {
  return run(w.ctx, async (tx) => {
    const periods = 26;
    const s = await demandSeries(tx, ALL, { skuId: w.skuId, branchId: w.branchId, periods, periodDays: 7 });
    const today = await todayIso();
    const history = s.history.map((v, i) => (s.firstMovementDate === null || addDays(today, -(periods - 1 - i) * 7) < s.firstMovementDate ? null : v));
    const open = await onOrderQty(tx, w.skuId, w.branchId);
    const result = recommendReorder({
      history,
      periodDays: 7,
      onHand: Number(s.onHand),
      reserved: Number(s.reserved),
      onOrder: Number(open.purchaseOrders) + Number(open.requisitions),
      leadTimeDays: over.lead ?? 7,
      safetyDays: over.safety ?? 3,
      today,
    });
    return { result, s, open, today };
  });
}
const create = (w: World, f: Awaited<ReturnType<typeof forecast>>) =>
  run(w.ctx, (tx) =>
    createReorderRecommendation(
      tx,
      { skuId: w.skuId, branchId: w.branchId, leadTimeDays: 7, safetyDays: 3, neededBy: f.result.stockoutDate, evidence: [{ source: 'test' }] },
      f.result,
    ),
  );
const draftPort = (tx: Tx, _w: World) => async (p: ReorderPayload, idem: string) => {
  const rq = await createRequisition(tx, { branchId: p.branchId, lines: [{ skuId: p.skuId, qty: p.quantity }], reason: `AI ${idem}` }, []);
  return { ref: rq.id };
};

test('forecast: a new product with only a few days of sales says INSUFFICIENT_DATA instead of inventing a number', async () => {
  const w = await seedWorld(db, { code: 'ai1' });
  await sales(w, 10);
  const f = await forecast(w);
  assert.equal(f.result.state, 'INSUFFICIENT_DATA');
  await refused(create(w, f), 'NO_RECOMMENDATION');
  assert.equal((await run(w.ctx, (tx) => listRecommendations(tx, {}))).length, 0);
});

test('forecast: 26 weeks of 3 a day and low stock -> stock-out date and a quantity; stock on order is counted so the same need is not bought twice', async () => {
  const w = await seedWorld(db, { code: 'ai2' });
  await sales(w, 26 * 7);
  await setStock(w, 20);
  const f = await forecast(w);
  assert.equal(f.result.state, 'RECOMMEND');
  assert.equal(f.result.method, 'moving_average');
  assert.ok(Math.abs((f.result.dailyDemand ?? 0) - 3) < 0.01);
  assert.equal(f.result.quantity, 10 * 3 - 20); // 10 days of cover (7 lead + 3 safety) less 20 available
  assert.equal(f.result.confidence, 1);
  // 30 units already requested: the need is covered
  const rq = await run(w.ctx, (tx) => createRequisition(tx, { branchId: w.branchId, lines: [{ skuId: w.skuId, qty: '30' }] }, []));
  await run(w.ctx, (tx) => tx.query(`UPDATE procurement.requisition SET status = 'SUBMITTED' WHERE id = $1`, [rq.id]));
  const g = await forecast(w);
  assert.equal(g.open.requisitions, '30.000000');
  assert.equal(g.result.state, 'NO_ACTION');
});

test('reorder flow: recommend -> approve exact payload -> execute creates a requisition DRAFT in M06 -> a second use of the token is refused', async () => {
  const w = await seedWorld(db, { code: 'ai3' });
  await sales(w, 26 * 7);
  await setStock(w, 5);
  const rec = await create(w, await forecast(w));
  assert.equal(rec.status, 'PRESENTED');
  assert.equal(rec.tier, 'T2');
  assert.equal(rec.payload.quantity, '25');
  await refused(create(w, await forecast(w)), 'ALREADY_OPEN');
  // a person who saw an older payload hash cannot approve
  await refused(
    run(w.ctx, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: 'a'.repeat(64) }, [], Date.now())),
    'PAYLOAD_CHANGED',
  );
  const ap = await run(w.ctx, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now()));
  assert.equal((await run(w.ctx, (tx) => getRecommendation(tx, rec.id))).status, 'ACCEPTED');
  // nothing exists in M06 yet: approval alone creates nothing
  assert.equal((await a(`SELECT count(*)::int AS n FROM procurement.requisition WHERE tenant_id = $1`, [w.tenantId])).rows[0].n, 0);
  const done = await run(w.ctx, (tx) => executeRecommendation(tx, SECRET, rec.id, ap.token, draftPort(tx, w), [], Date.now()));
  assert.equal(done.status, 'OUTCOME_PENDING');
  assert.ok(done.domainRef);
  const rq = (await a(`SELECT status, source FROM procurement.requisition WHERE id = $1`, [done.domainRef])).rows[0];
  assert.equal(rq.status, 'DRAFT'); // a different person still has to approve it in M06
  const line = (await a(`SELECT qty::text FROM procurement.requisition_line WHERE requisition_id = $1`, [done.domainRef])).rows[0];
  assert.equal(Number(line.qty), 25);
  await refused(
    run(w.ctx, (tx) => executeRecommendation(tx, SECRET, rec.id, ap.token, draftPort(tx, w), [], Date.now())),
    'INVALID_TRANSITION',
  );
  // replay at the token level (status forced back): the single-use nonce still refuses
  await a(`UPDATE ai.recommendation SET status = 'ACCEPTED' WHERE id = $1`, [rec.id]);
  await refused(
    run(w.ctx, (tx) => executeRecommendation(tx, SECRET, rec.id, ap.token, draftPort(tx, w), [], Date.now())),
    'AI_APPROVAL_INVALID',
  );
  assert.equal((await a(`SELECT count(*)::int AS n FROM procurement.requisition WHERE tenant_id = $1`, [w.tenantId])).rows[0].n, 1);
});

test('editing the quantity after approval voids the approval; a token from another person or tenant does not work', async () => {
  const w = await seedWorld(db, { code: 'ai4' });
  const other = await seedWorld(db, { code: 'ai4b' });
  await sales(w, 26 * 7);
  await setStock(w, 5);
  const rec = await create(w, await forecast(w));
  const ap = await run(w.ctx, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now()));
  const edited = await run(w.ctx, (tx) => editReorderQuantity(tx, rec.id, 40, []));
  assert.equal(edited.status, 'PRESENTED');
  assert.notEqual(edited.payloadHash, rec.payloadHash);
  await refused(
    run(w.ctx, (tx) => executeRecommendation(tx, SECRET, rec.id, ap.token, draftPort(tx, w), [], Date.now())),
    'INVALID_TRANSITION',
  );
  // approve the edited payload, then try the OLD token: bound to the old hash
  const ap2 = await run(w.ctx, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: edited.payloadHash }, [], Date.now()));
  await refused(
    run(w.ctx, (tx) => executeRecommendation(tx, SECRET, rec.id, ap.token, draftPort(tx, w), [], Date.now())),
    'AI_APPROVAL_INVALID',
  );
  // another person (same franchise) cannot use someone else's token
  const stranger: RequestContext = { ...w.ctx, actorId: uuidv7() };
  await refused(
    run(stranger, (tx) => executeRecommendation(tx, SECRET, rec.id, ap2.token, draftPort(tx, w), [], Date.now())),
    'AI_APPROVAL_INVALID',
  );
  // another franchise does not even see the record (row-level security)
  await refused(
    run(other.ctx, (tx) => getRecommendation(tx, rec.id)),
    'NOT_FOUND',
  );
  assert.equal((await run(other.ctx, (tx) => listRecommendations(tx, {}))).length, 0);
  // an expired approval
  await refused(
    run(w.ctx, (tx) => executeRecommendation(tx, SECRET, rec.id, ap2.token, draftPort(tx, w), [], Date.now() + 11 * 60_000)),
    'AI_APPROVAL_INVALID',
  );
  // finally the right person with the right token succeeds
  const ok = await run(w.ctx, (tx) => executeRecommendation(tx, SECRET, rec.id, ap2.token, draftPort(tx, w), [], Date.now()));
  assert.equal(ok.status, 'OUTCOME_PENDING');
});

test('reject needs a reason, and a rejected recommendation cannot be approved', async () => {
  const w = await seedWorld(db, { code: 'ai5' });
  await sales(w, 26 * 7);
  await setStock(w, 5);
  const rec = await create(w, await forecast(w));
  await refused(
    run(w.ctx, (tx) => rejectRecommendation(tx, rec.id, ' ')),
    'VALIDATION_FAILED',
  );
  const r = await run(w.ctx, (tx) => rejectRecommendation(tx, rec.id, 'supplier is closed this week'));
  assert.equal(r.status, 'REJECTED');
  await refused(
    run(w.ctx, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now())),
    'INVALID_TRANSITION',
  );
});

test('an expired recommendation cannot be approved', async () => {
  const w = await seedWorld(db, { code: 'ai6' });
  await sales(w, 26 * 7);
  await setStock(w, 5);
  const rec = await create(w, await forecast(w));
  await a(`UPDATE ai.recommendation SET expires_at = now() - interval '1 minute' WHERE id = $1`, [rec.id]);
  await refused(
    run(w.ctx, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now())),
    'RECOMMENDATION_EXPIRED',
  );
  assert.equal((await run(w.ctx, (tx) => getRecommendation(tx, rec.id))).status, 'EXPIRED');
});

test('feedback and outcome: feedback is kept apart from the measured outcome, and an unexecuted recommendation is INCONCLUSIVE', async () => {
  const w = await seedWorld(db, { code: 'ai7' });
  await sales(w, 26 * 7);
  await setStock(w, 5);
  const rec = await create(w, await forecast(w));
  await refused(
    run(w.ctx, (tx) => recordFeedback(tx, rec.id, { verdict: 'GREAT' })),
    'VALIDATION_FAILED',
  );
  await run(w.ctx, (tx) => recordFeedback(tx, rec.id, { verdict: 'HELPFUL', note: 'good call' }));
  await run(w.ctx, (tx) => recordFeedback(tx, rec.id, { verdict: 'NOT_HELPFUL' })); // same person: updated, not duplicated
  assert.equal((await a(`SELECT count(*)::int AS n FROM ai.feedback WHERE recommendation_id = $1`, [rec.id])).rows[0].n, 1);
  await refused(
    run(w.ctx, (tx) =>
      recordOutcome(tx, rec.id, { windowFrom: '2026-01-01', windowTo: '2026-01-31', expectedQty: 25, actualQty: 0, stockedOut: false, receivedQty: 0 }),
    ),
    'INVALID_TRANSITION',
  );
  const ap = await run(w.ctx, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now()));
  await run(w.ctx, (tx) => executeRecommendation(tx, SECRET, rec.id, ap.token, draftPort(tx, w), [], Date.now()));
  const none = await run(w.ctx, (tx) =>
    recordOutcome(tx, rec.id, { windowFrom: '2026-01-01', windowTo: '2026-01-31', expectedQty: 25, actualQty: 0, stockedOut: false, receivedQty: 0 }),
  );
  assert.equal(none.result, 'INCONCLUSIVE');
  assert.equal((await run(w.ctx, (tx) => getRecommendation(tx, rec.id))).status, 'MEASURED');
});

test('kill switch and quota stop the AI; the decision log is append-only and keeps hashes, not the raw input', async () => {
  const w = await seedWorld(db, { code: 'ai8' });
  await sales(w, 26 * 7);
  await setStock(w, 5);
  const f = await forecast(w);
  const s0 = await run(w.ctx, (tx) => getSetting(tx));
  assert.equal(s0.enabled, true);
  const s1 = await run(w.ctx, (tx) => updateSetting(tx, { monthlyQuota: 1 }, s0.version));
  assert.equal(s0.version, 1); // no row yet: the first version is 1
  assert.equal(s1.version, 2);
  await refused(
    run(w.ctx, (tx) => updateSetting(tx, { monthlyQuota: 5 }, 1)),
    'VERSION_CONFLICT',
  ); // stale version
  await refused(
    run(w.ctx, (tx) => updateSetting(tx, { monthlyQuota: -1 }, 2)),
    'VALIDATION_FAILED',
  );
  const rec = await create(w, f); // uses the one call of the quota
  assert.equal((await run(w.ctx, (tx) => usageThisMonth(tx))).used, 1);
  await refused(
    run(w.ctx, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now())),
    'AI_QUOTA_EXCEEDED',
  );
  await run(w.ctx, (tx) => updateSetting(tx, { monthlyQuota: 100, enabled: false }, 2));
  await refused(
    run(w.ctx, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], Date.now())),
    'AI_DISABLED',
  );
  const log = await run(w.ctx, (tx) => decisionLog(tx, {}));
  assert.equal(log.length, 1);
  assert.match(String(log[0]!.input_hash), /^[0-9a-f]{64}$/);
  assert.deepEqual(
    Object.keys(log[0]!).filter((k) => /input|prompt|payload|body/.test(k) && k !== 'prompt_version'),
    ['input_hash'],
  ); // no raw input column, only its hash
  await assert.rejects(a(`UPDATE ai.tool_invocation SET outcome = 'ERROR' WHERE tenant_id = $1`, [w.tenantId]), /IMMUTABLE_RECORD/);
  await assert.rejects(
    run(w.ctx, (tx) => tx.query(`DELETE FROM ai.approval`)),
    /permission denied|IMMUTABLE_RECORD/,
  );
});

test('M06 read ports used by the AI run against PostgreSQL: rate history of a product with no orders is empty, a bad id is refused', async () => {
  const w = await seedWorld(db, { code: 'ai9' });
  assert.deepEqual(await run(w.ctx, (tx) => purchaseRateHistory(tx, w.skuId, 50, [w.branchId])), []);
  await refused(
    run(w.ctx, (tx) => purchaseRateHistory(tx, 'nope')),
    'NOT_FOUND',
  );
});

test('customer feed runs on real data: overdue, lateness and buying rhythm come from the receivables, and names are masked without customer.view', async () => {
  const w = await seedWorld(db, { code: 'ai10' });
  const cid = uuidv7();
  await a(`INSERT INTO customer.customer (tenant_id, id, code, name, name_norm) VALUES ($1, $2, 'CUS-00001', 'Ramesh Patil', 'ramesh patil')`, [
    w.tenantId,
    cid,
  ]);
  await a(`INSERT INTO credit.account (tenant_id, customer_id, credit_limit) VALUES ($1, $2, 10000)`, [w.tenantId, cid]);
  const r1 = uuidv7();
  const r2 = uuidv7();
  await a(
    `INSERT INTO credit.receivable (tenant_id, id, customer_id, branch_id, doc_type, doc_id, doc_date, due_date, amount) VALUES
       ($1, $2, $3, $4, 'INVOICE', $5, ${TODAY} - 100, ${TODAY} - 70, 3000), ($1, $6, $3, $4, 'INVOICE', $7, ${TODAY} - 20, ${TODAY} + 10, 2000)`,
    [w.tenantId, r1, cid, w.branchId, uuidv7(), r2, uuidv7()],
  );
  await a(
    `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, entry_date, ref_id) VALUES ($1, $2, $3, 'RECEIPT', 1000, ${TODAY} - 40, $4)`,
    [w.tenantId, uuidv7(), r1, uuidv7()],
  );
  const full = { scope: [], perms: ['customer.view', 'reports.receivables'], roles: ['franchise_admin'] };
  const f = await run(w.ctx, (tx) => customerSignals(tx, full));
  assert.equal(f.items.length, 1);
  const c = f.items[0]!;
  assert.equal(c.label, 'Ramesh Patil');
  assert.equal(c.outstanding, 4000);
  assert.equal(c.overdue, 2000);
  assert.equal(c.oldestOverdueDays, 70);
  assert.equal(c.avgDaysLate, 30);
  assert.equal(c.creditLimit, 10000);
  assert.equal(c.daysSincePurchase, null);
  const masked = await run(w.ctx, (tx) => customerSignals(tx, { ...full, perms: ['reports.receivables'] }));
  assert.equal(masked.items[0]!.label, 'CUS-00001');
  const other = await seedWorld(db, { code: 'ai10b' });
  assert.equal((await run(other.ctx, (tx) => customerSignals(tx, full))).items.length, 0);
  assert.equal((await run(w.ctx, (tx) => customerSignals(tx, { ...full, scope: [uuidv7()] }))).items.length, 0);
});

test('expiry feed runs on real stock: batches near expiry come with quantity, days left and the pace of sales; cost is hidden without inventory.value.view; scope is respected', async () => {
  const w = await seedWorld(db, { code: 'ai11' });
  await sales(w, 90); // 3 a day
  await a(`UPDATE inventory.batch SET expiry_date = ${TODAY} + 30, status = 'ACTIVE' WHERE id = $1`, [w.batchOld]);
  await a(`UPDATE inventory.batch SET expiry_date = ${TODAY} + 400 WHERE id = $1`, [w.batchNew]);
  await a(`UPDATE inventory.stock_balance SET on_hand = 200, reserved = 0 WHERE tenant_id = $1 AND batch_id = $2`, [w.tenantId, w.batchOld]);
  const withValue = await run(w.ctx, (tx) => expiryExposure(tx, { canSeeValue: true, scope: [] }, { withinDays: 90 }));
  assert.equal(withValue.items.length, 1);
  const x = withValue.items[0]!;
  assert.equal(x.batchId, w.batchOld);
  assert.equal(x.daysLeft, 30);
  assert.equal(x.qty, 200);
  assert.ok(Math.abs(x.dailyDemand - 3) < 0.001);
  assert.notEqual(x.unitCost, null);
  const risk = assessExpiry(withValue.items)[0]!;
  assert.equal(risk.expectedSold, 90); // 3 a day for 30 days
  assert.equal(risk.atRiskQty, 110);
  assert.equal(risk.severity, 'HIGH');
  const hidden = await run(w.ctx, (tx) => expiryExposure(tx, { canSeeValue: false, scope: [] }, { withinDays: 90 }));
  assert.equal(hidden.items[0]!.unitCost, null);
  await refused(
    run(w.ctx, (tx) => expiryExposure(tx, { canSeeValue: false, scope: [w.branchId] }, { branchId: uuidv7() })),
    'FORBIDDEN',
  );
  const other = await seedWorld(db, { code: 'ai11b' });
  assert.ok(
    (await run(other.ctx, (tx) => expiryExposure(tx, { canSeeValue: true, scope: [] }, {}))).items.every(
      (i) => i.batchId !== w.batchOld && i.batchId !== w.batchNew,
    ),
  ); // only its own batches
});

test('floor margin is a validated, audited franchise setting; the stock-weighted cost is shown only to callers who may see values', async () => {
  const w = await seedWorld(db, { code: 'ai12' });
  const s0 = await run(w.ctx, (tx) => getSetting(tx));
  assert.equal(s0.minMarginPct, null);
  await refused(
    run(w.ctx, (tx) => updateSetting(tx, { minMarginPct: 95 }, s0.version)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => updateSetting(tx, { minMarginPct: 'x' }, s0.version)),
    'VALIDATION_FAILED',
  );
  const s1 = await run(w.ctx, (tx) => updateSetting(tx, { minMarginPct: 12.5 }, s0.version));
  assert.equal(s1.minMarginPct, 12.5);
  assert.equal((await run(w.ctx, (tx) => updateSetting(tx, { enabled: true }, s1.version))).minMarginPct, 12.5); // other updates keep it
  assert.equal((await run(w.ctx, (tx) => updateSetting(tx, { minMarginPct: null }, 3))).minMarginPct, null);
  await a(`UPDATE inventory.stock_balance SET on_hand = 10, reserved = 0, avg_cost = 50 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id = $3`, [
    w.tenantId,
    w.skuId,
    w.batchOld,
  ]);
  await a(`UPDATE inventory.stock_balance SET on_hand = 30, reserved = 0, avg_cost = 70 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id = $3`, [
    w.tenantId,
    w.skuId,
    w.batchNew,
  ]);
  const withCost = await run(w.ctx, (tx) => demandSeries(tx, { canSeeValue: true, scope: [] }, { skuId: w.skuId, branchId: w.branchId, periods: 8 }));
  assert.equal(Number(withCost.avgCost), 65); // (10*50 + 30*70) / 40
  const without = await run(w.ctx, (tx) => demandSeries(tx, { canSeeValue: false, scope: [] }, { skuId: w.skuId, branchId: w.branchId, periods: 8 }));
  assert.equal(without.avgCost, null);
});
