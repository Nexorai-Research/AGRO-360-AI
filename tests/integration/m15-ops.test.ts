import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { receivedSince, weeklyDemandByProduct } from '#inventory';
import {
  accuracyHistory,
  addRiskEvidence,
  assignRisk,
  compareMethods,
  comparisonHistory,
  decidePromotion,
  decisionLog,
  decisionSummary,
  listPromotions,
  listRiskEvidence,
  logInvocation,
  overdueRisks,
  proposePromotion,
  raiseRisks,
  riskTrend,
  rollingBacktest,
  saveAccuracySnapshot,
  saveComparison,
  setRiskStatus,
  summariseAccuracy,
} from '#ai';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M15 model operations and case work against a real PostgreSQL: the outcome is measured from the stock ledger, accuracy is kept as a trend, comparisons and promotions are recorded with two
// people, evidence and assignment work a case, and the decision log shows which model answered.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const a = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const as = (w: World, actorId: string): RequestContext => ({ ...w.ctx, actorId });
const ACC = { canSeeValue: false, scope: [] as string[] };

test('outcome is measured from the stock ledger: what was received since, and whether the product ran out on any day', async () => {
  const w = await seedWorld(db, { code: 'op1' });
  const from = (await a(`SELECT to_char(${TODAY} - 10, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
  const mv = (type: string, qty: number, daysAgo: number) =>
    a(
      `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
       VALUES ($1, gen_random_uuid(), $2, $3, $4, $5, $6, 100, 'test', ${TODAY} - $7::int)`,
      [w.tenantId, w.warehouseId, w.skuId, w.batchOld, type, qty, daysAgo],
    );
  // day -8 a sale of 5, day -5 a goods receipt of 30, day -2 a sale of 6
  await mv('SALE_ISSUE', -5, 8);
  await mv('GRN_RECEIPT', 30, 5);
  await mv('SALE_ISSUE', -6, 2);
  // the balance is the sum of the ledger (that is what the balance projection is)
  await a(
    `UPDATE inventory.stock_balance SET on_hand = (SELECT sum(qty_base) FROM inventory.stock_movement WHERE tenant_id = $1 AND sku_id = $2), reserved = 0 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id = $3`,
    [w.tenantId, w.skuId, w.batchOld],
  );
  await a(`UPDATE inventory.stock_balance SET on_hand = 0, reserved = 0 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id <> $3`, [
    w.tenantId,
    w.skuId,
    w.batchOld,
  ]);
  const m = await run(w.ctx, (tx) => receivedSince(tx, ACC, { skuId: w.skuId, branchId: w.branchId, from }));
  assert.equal(m.receivedQty, 30);
  assert.equal(m.movements, 1);
  // an independent check: end-of-day stock is the running sum of the ledger up to that day; the lowest of those from `from` to today
  const lowest = (
    await a(
      `SELECT min(running)::float8 AS lowest FROM (
         SELECT d::date AS day, (SELECT coalesce(sum(qty_base), 0) FROM inventory.stock_movement WHERE tenant_id = $1 AND sku_id = $2 AND business_date <= d::date) AS running
           FROM generate_series(${TODAY} - 10, ${TODAY}, interval '1 day') d) x`,
      [w.tenantId, w.skuId],
    )
  ).rows[0].lowest as number;
  assert.equal(m.lowestFree, lowest);
  const quiet = await seedWorld(db, { code: 'op1q' });
  await a(`UPDATE inventory.stock_balance SET on_hand = 50, reserved = 0 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id = $3`, [
    quiet.tenantId,
    quiet.skuId,
    quiet.batchOld,
  ]);
  const q = await run(quiet.ctx, (tx) => receivedSince(tx, ACC, { skuId: quiet.skuId, branchId: quiet.branchId, from }));
  assert.equal(q.receivedQty, 0);
  assert.equal(q.movements, 0);
  await refused(
    run(w.ctx, (tx) => receivedSince(tx, ACC, { skuId: w.skuId, branchId: w.branchId, from: '11/11/2026' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => receivedSince(tx, { canSeeValue: false, scope: [w.branchId] }, { skuId: w.skuId, branchId: uuidv7(), from })),
    'FORBIDDEN',
  );
  const other = await seedWorld(db, { code: 'op1b' });
  assert.equal(
    (await run(other.ctx, (tx) => receivedSince(tx, ACC, { skuId: w.skuId, branchId: other.branchId, from }))).receivedQty,
    0,
    'another franchise sees none of it',
  );
});

test('accuracy overview: products roll up to one branch figure, unmeasurable products are counted not hidden, and a daily snapshot builds the trend', async () => {
  const w = await seedWorld(db, { code: 'op2' });
  await a(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -3, 100, 'sale', ${TODAY} - i FROM generate_series(0, 26 * 7 - 1) i`,
    [w.tenantId, w.warehouseId, w.skuId, w.batchOld],
  );
  const d = await run(w.ctx, (tx) => weeklyDemandByProduct(tx, ACC, { branchId: w.branchId, periods: 52, limit: 40 }));
  const items = d.items.map((p) => {
    const start = p.history.findIndex((x) => x !== null);
    return { skuId: p.skuId, skuName: p.skuName, accuracy: rollingBacktest(start < 0 ? [] : p.history.slice(start), 52) };
  });
  const s = summariseAccuracy([...items, { skuId: 'young', skuName: 'New product', accuracy: rollingBacktest([1, 2, 3], 52) }]);
  assert.equal(s.products, 2);
  assert.equal(s.measured, 1);
  assert.equal(s.notMeasured, 1);
  assert.equal(s.wape, 0, 'a steady 21 a week is forecast exactly');
  assert.equal(s.beatsNaivePct, 100);
  const empty = summariseAccuracy([{ skuId: 'x', skuName: 'X', accuracy: rollingBacktest([], 52) }]);
  assert.equal(empty.wape, null, 'nothing measurable is null, not a perfect score');
  assert.equal(empty.beatsNaivePct, null);
  await run(w.ctx, (tx) => saveAccuracySnapshot(tx, w.branchId, d.asOf, s));
  await run(w.ctx, (tx) => saveAccuracySnapshot(tx, w.branchId, d.asOf, { ...s, wape: 0.1 })); // same day: replaced, not duplicated
  const h = await run(w.ctx, (tx) => accuracyHistory(tx, w.branchId, 30));
  assert.equal(h.length, 1);
  assert.equal(h[0]!.wape, 0.1);
  assert.equal(h[0]!.products, 1);
  const other = await seedWorld(db, { code: 'op2b' });
  assert.equal((await run(other.ctx, (tx) => accuracyHistory(tx, w.branchId, 30))).length, 0);
});

test('comparison history and promotion: a clearly better challenger can be proposed once, a different person decides with a reason, the same person cannot, the record is kept', async () => {
  const w = await seedWorld(db, { code: 'op3' });
  const rising = Array.from({ length: 40 }, (_, i) => 100 + i * 5);
  const c = compareMethods(rising, 52);
  assert.equal(c.decision, 'REVIEW_CHALLENGER');
  const stored = await run(w.ctx, (tx) => saveComparison(tx, w.skuId, w.branchId, c));
  assert.equal(stored.best, 'naive');
  const flat = await run(w.ctx, (tx) => saveComparison(tx, w.skuId, w.branchId, compareMethods(Array(30).fill(10), 52)));
  assert.equal(flat.decision, 'KEEP');
  await refused(
    run(w.ctx, (tx) => saveComparison(tx, w.skuId, w.branchId, compareMethods([1, 2], 52))),
    'NO_RECOMMENDATION',
  );
  assert.equal((await run(w.ctx, (tx) => comparisonHistory(tx, { subjectRef: w.skuId }))).length, 2);
  // a KEEP comparison has no challenger to promote
  await refused(
    run(w.ctx, (tx) => proposePromotion(tx, flat.id)),
    'INVALID_TRANSITION',
  );
  const p = await run(w.ctx, (tx) => proposePromotion(tx, stored.id));
  assert.deepEqual([p.status, p.methodId], ['PROPOSED', 'naive']);
  await refused(
    run(w.ctx, (tx) => proposePromotion(tx, stored.id)),
    'ALREADY_OPEN',
  );
  await refused(
    run(w.ctx, (tx) => decidePromotion(tx, p.id, { decision: 'APPROVED', note: 'looks right' })),
    'APPROVAL_SAME_PERSON',
  );
  const boss = as(w, uuidv7());
  await refused(
    run(boss, (tx) => decidePromotion(tx, p.id, { decision: 'APPROVED' })),
    'VALIDATION_FAILED',
  ); // a reason is required
  await refused(
    run(boss, (tx) => decidePromotion(tx, p.id, { decision: 'MAYBE', note: 'hmm' })),
    'VALIDATION_FAILED',
  );
  const done = await run(boss, (tx) => decidePromotion(tx, p.id, { decision: 'APPROVED', note: 'beats the baseline by 40% on 12 weeks' }));
  assert.equal(done.status, 'APPROVED');
  assert.equal(done.decidedBy, boss.actorId);
  await refused(
    run(boss, (tx) => decidePromotion(tx, p.id, { decision: 'REJECTED', note: 'changed my mind' })),
    'INVALID_TRANSITION',
  );
  assert.equal((await run(w.ctx, (tx) => listPromotions(tx, 'APPROVED'))).length, 1);
  // the database refuses a decision by the proposer even if the application were bypassed
  const p2 = await run(w.ctx, (tx) => proposePromotion(tx, stored.id));
  await assert.rejects(a(`UPDATE ai.model_promotion SET status = 'APPROVED', decided_by = proposed_by WHERE id = $1`, [p2.id]), /promotion_two_people/);
  const other = await seedWorld(db, { code: 'op3b' });
  await refused(
    run(other.ctx, (tx) => proposePromotion(tx, stored.id)),
    'NOT_FOUND',
  );
});

test('case work: evidence is a pointer and append-only, a case is assigned to an active user of the franchise with a due date, overdue cases are listed, closed cases take no more work', async () => {
  const w = await seedWorld(db, { code: 'op4' });
  await run(w.ctx, (tx) =>
    raiseRisks(tx, [
      { kind: 'COLLECTION', severity: 'HIGH', subjectRef: 'c1', branchId: null, title: 'Ramesh: 9000 overdue', detail: {}, dedupeKey: 'COLLECTION:c1' },
      { kind: 'EXPIRY', severity: 'MEDIUM', subjectRef: 'b1', branchId: null, title: 'Batch B1 expires', detail: {}, dedupeKey: 'EXPIRY:b1' },
    ]),
  );
  const sig = (await a(`SELECT id::text FROM ai.risk_signal WHERE tenant_id = $1 AND kind = 'COLLECTION'`, [w.tenantId])).rows[0].id as string;
  await refused(
    run(w.ctx, (tx) => addRiskEvidence(tx, sig, { kind: 'MAGIC', ref: 'x' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => addRiskEvidence(tx, sig, { kind: 'INVOICE', ref: '   ' })),
    'VALIDATION_FAILED',
  );
  await run(w.ctx, (tx) => addRiskEvidence(tx, sig, { kind: 'INVOICE', ref: 'INV-2026-000412', note: 'oldest unpaid' }));
  await run(as(w, uuidv7()), (tx) => addRiskEvidence(tx, sig, { kind: 'RECEIPT', ref: 'RCT-77' }));
  const ev = await run(w.ctx, (tx) => listRiskEvidence(tx, sig));
  assert.deepEqual(
    ev.map((e) => [e.kind, e.ref]),
    [
      ['INVOICE', 'INV-2026-000412'],
      ['RECEIPT', 'RCT-77'],
    ],
  );
  await assert.rejects(a(`UPDATE ai.risk_evidence SET ref = 'edited' WHERE signal_id = $1`, [sig]), /IMMUTABLE_RECORD/);
  await assert.rejects(a(`DELETE FROM ai.risk_evidence WHERE signal_id = $1`, [sig]), /IMMUTABLE_RECORD/);
  // assignment
  const person = uuidv7();
  await a(`INSERT INTO identity.user_account (tenant_id, id, username, full_name, mobile, status) VALUES ($1, $2, 'asha1', 'Asha', '9000000099', 'ACTIVE')`, [
    w.tenantId,
    person,
  ]);
  await refused(
    run(w.ctx, (tx) => assignRisk(tx, sig, {})),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => assignRisk(tx, sig, { assignee: uuidv7() })),
    'VALIDATION_FAILED',
  ); // not a user of this franchise
  await refused(
    run(w.ctx, (tx) => assignRisk(tx, sig, { dueDate: '31/12/2026' })),
    'VALIDATION_FAILED',
  );
  const asg = await run(w.ctx, (tx) => assignRisk(tx, sig, { assignee: person, dueDate: '2026-11-30' }));
  assert.equal(asg.assignee, person);
  assert.equal(asg.dueDate, '2026-11-30');
  assert.equal((await run(w.ctx, (tx) => overdueRisks(tx))).length, 0, 'not yet due');
  await run(w.ctx, (tx) => assignRisk(tx, sig, { dueDate: '2026-01-05' }));
  const late = await run(w.ctx, (tx) => overdueRisks(tx));
  assert.equal(late.length, 1);
  assert.equal(late[0]!.assignee, person);
  assert.ok(late[0]!.daysLate > 100);
  // trend: two raised today, none closed; then one closed
  const t0 = await run(w.ctx, (tx) => riskTrend(tx, 7));
  assert.equal(t0.length, 7);
  assert.deepEqual([t0.at(-1)!.raised, t0.at(-1)!.closed], [2, 0]);
  await run(w.ctx, (tx) => setRiskStatus(tx, sig, { status: 'RESOLVED', note: 'paid in full' }));
  assert.equal((await run(w.ctx, (tx) => riskTrend(tx, 7))).at(-1)!.closed, 1);
  assert.equal((await run(w.ctx, (tx) => overdueRisks(tx))).length, 0, 'a closed case is not overdue');
  await refused(
    run(w.ctx, (tx) => addRiskEvidence(tx, sig, { kind: 'INVOICE', ref: 'late' })),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w.ctx, (tx) => assignRisk(tx, sig, { assignee: person })),
    'INVALID_TRANSITION',
  );
  const other = await seedWorld(db, { code: 'op4b' });
  await refused(
    run(other.ctx, (tx) => listRiskEvidence(tx, sig)),
    'NOT_FOUND',
  );
  assert.equal((await a(`SELECT to_char(due_date, 'YYYY-MM-DD') AS d FROM ai.risk_signal WHERE id = $1`, [sig])).rows[0].d, '2026-01-05');
});

test('decision explorer: every call records the model and prompt version, and can be filtered by tool, outcome, person, day and model; the summary counts by tool and model', async () => {
  const w = await seedWorld(db, { code: 'op5' });
  const bob = as(w, uuidv7());
  await run(w.ctx, (tx) => logInvocation(tx, { tool: 'ai.forecast_explain', outcome: 'OK', input: { a: 1 }, summary: 'x' }));
  await run(w.ctx, (tx) =>
    logInvocation(tx, { tool: 'ai.assistant_chat', outcome: 'OK', input: { messages: 2 }, modelVersion: 'claude-test-1', promptVersion: 'abc123' }),
  );
  await run(bob, (tx) =>
    logInvocation(tx, { tool: 'ai.assistant_chat', outcome: 'ERROR', input: { messages: 1 }, modelVersion: 'claude-test-1', promptVersion: 'abc123' }),
  );
  const all = await run(w.ctx, (tx) => decisionLog(tx, {}));
  assert.equal(all.length, 3);
  assert.equal(
    all.find((x) => x.tool === 'ai.forecast_explain')!.model_version,
    'baseline-forecast-1',
    'rules and statistics are labelled with the baseline version',
  );
  assert.equal(all.find((x) => x.tool === 'ai.forecast_explain')!.prompt_version, null);
  const chat = all.filter((x) => x.tool === 'ai.assistant_chat');
  assert.deepEqual(
    chat.map((x) => x.prompt_version),
    ['abc123', 'abc123'],
  );
  assert.equal((await run(w.ctx, (tx) => decisionLog(tx, { model: 'claude-test-1' }))).length, 2);
  assert.equal((await run(w.ctx, (tx) => decisionLog(tx, { outcome: 'ERROR' }))).length, 1);
  assert.equal((await run(w.ctx, (tx) => decisionLog(tx, { actor: bob.actorId! }))).length, 1);
  const day = (await a(`SELECT to_char(${TODAY}, 'YYYY-MM-DD') AS d`)).rows[0].d as string;
  assert.equal((await run(w.ctx, (tx) => decisionLog(tx, { from: day, to: day }))).length, 3);
  assert.equal((await run(w.ctx, (tx) => decisionLog(tx, { from: '2020-01-01', to: '2020-01-02' }))).length, 0);
  await refused(
    run(w.ctx, (tx) => decisionLog(tx, { outcome: 'MAYBE' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => decisionLog(tx, { from: 'yesterday' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => decisionLog(tx, { actor: 'nobody' })),
    'VALIDATION_FAILED',
  );
  const sum = await run(w.ctx, (tx) => decisionSummary(tx, {}));
  assert.deepEqual(
    sum.find((x) => x.tool === 'ai.assistant_chat' && x.outcome === 'OK'),
    { tool: 'ai.assistant_chat', model: 'claude-test-1', outcome: 'OK', calls: 1 },
  );
  const other = await seedWorld(db, { code: 'op5b' });
  assert.equal((await run(other.ctx, (tx) => decisionLog(tx, {}))).length, 0);
});
