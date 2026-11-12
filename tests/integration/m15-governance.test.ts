import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { branchStockDemand, weeklyDemandByProduct } from '#inventory';
import { payablesDue } from '#procurement';
import { cashPosition } from '#reporting';
import {
  addRiskNote,
  approveRecommendation,
  createReorderRecommendation,
  getPolicy,
  getRisk,
  getSetting,
  listPolicies,
  listRisks,
  raiseRisks,
  recommendReorder,
  riskSummary,
  savePolicy,
  setRiskStatus,
  updateSetting,
} from '#ai';
import type { RaiseInput } from '#ai';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M15 governance and scans against a real PostgreSQL: the approval policy can only make approval stricter, the risk register never piles up copies, a case closes only with a reason, and the new
// read ports (many products, branch comparison, supplier dues, cash position) obey scope and isolation.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const SECRET = 'g'.repeat(40);
const ACTION = 'procurement.requisition.draft';
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const a = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const as = (w: World, actorId: string): RequestContext => ({ ...w.ctx, actorId });

async function sales(w: World, days: number): Promise<void> {
  await a(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -3, 100, 'sale', ${TODAY} - i FROM generate_series(0, $5::int - 1) i`,
    [w.tenantId, w.warehouseId, w.skuId, w.batchOld, days],
  );
}
const setStock = (w: World, qty: number) =>
  a(`UPDATE inventory.stock_balance SET on_hand = $1, reserved = 0 WHERE tenant_id = $2 AND sku_id = $3 AND batch_id = $4`, [
    qty,
    w.tenantId,
    w.skuId,
    w.batchOld,
  ]).then(() => a(`UPDATE inventory.stock_balance SET on_hand = 0 WHERE tenant_id = $1 AND sku_id = $2 AND batch_id <> $3`, [w.tenantId, w.skuId, w.batchOld]));
/** A fresh recommendation made by `w.ctx.actorId` (about 25 units). */
async function recommendation(w: World) {
  await sales(w, 26 * 7);
  await setStock(w, 5);
  const result = recommendReorder({
    history: Array(26).fill(21),
    periodDays: 7,
    onHand: 5,
    reserved: 0,
    onOrder: 0,
    leadTimeDays: 7,
    safetyDays: 3,
    today: '2026-11-11',
  });
  return run(w.ctx, (tx) =>
    createReorderRecommendation(
      tx,
      { skuId: w.skuId, branchId: w.branchId, leadTimeDays: 7, safetyDays: 3, neededBy: result.stockoutDate, evidence: [] },
      result,
    ),
  );
}

test('approval policy: defaults apply with no row; it can only add rules; unknown fields (such as "no approval needed"), a long life and stale versions are refused', async () => {
  const w = await seedWorld(db, { code: 'gv1' });
  const d = await run(w.ctx, (tx) => getPolicy(tx, ACTION));
  assert.deepEqual([d.isDefault, d.requireDistinctActor, d.ttlMinutes, d.ownerAboveQty, d.version], [true, false, 10, null, 1]);
  assert.equal((await run(w.ctx, (tx) => listPolicies(tx))).length, 7);
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, ACTION, { approvalRequired: false }, 1)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, ACTION, { ttlMinutes: 16 }, 1)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, ACTION, { ttlMinutes: 0 }, 1)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, ACTION, { ownerAboveQty: -5 }, 1)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, ACTION, { requireDistinctActor: 'yes' }, 1)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, 'inventory.adjust', { ttlMinutes: 5 }, 1)),
    'NOT_FOUND',
  );
  const s = await run(w.ctx, (tx) => savePolicy(tx, ACTION, { requireDistinctActor: true, ttlMinutes: 5, ownerAboveQty: 20 }, 1));
  assert.deepEqual([s.isDefault, s.requireDistinctActor, s.ttlMinutes, s.ownerAboveQty, s.version], [false, true, 5, 20, 2]);
  await refused(
    run(w.ctx, (tx) => savePolicy(tx, ACTION, { ttlMinutes: 3 }, 1)),
    'VERSION_CONFLICT',
  );
  assert.equal((await run(w.ctx, (tx) => savePolicy(tx, ACTION, { ttlMinutes: 3 }, 2))).requireDistinctActor, true, 'other fields are kept');
  assert.equal((await a(`SELECT count(*)::int AS n FROM shared.audit_event WHERE tenant_id = $1 AND action = 'ai.policy.update'`, [w.tenantId])).rows[0].n, 2);
});

test('approval policy is enforced: the requester cannot approve their own recommendation, a large quantity needs the owner, and the approval lives only as long as the policy says', async () => {
  const w = await seedWorld(db, { code: 'gv2' });
  const rec = await recommendation(w); // asked by w.ctx.actorId, about 25 units
  assert.equal(rec.payload.quantity, '25');
  await run(w.ctx, (tx) => savePolicy(tx, ACTION, { requireDistinctActor: true, ttlMinutes: 3, ownerAboveQty: 20 }, 1));
  const now = Date.now();
  await refused(
    run(w.ctx, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], now, ['ai.governance.manage'])),
    'APPROVAL_SAME_PERSON',
  );
  const other = as(w, uuidv7());
  await refused(
    run(other, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], now, ['ai.recommendation.decide'])),
    'AI_APPROVER_NOT_ALLOWED',
  );
  await refused(
    run(other, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], now)),
    'AI_APPROVER_NOT_ALLOWED',
  ); // no permissions given: not assumed
  const ap = await run(other, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], now, ['ai.governance.manage']));
  assert.equal(new Date(ap.expiresAt).getTime() - now, 3 * 60_000, 'the approval lives for the policy time');
});

test('without a policy the old behaviour holds: the requester may approve and the approval lives 10 minutes', async () => {
  const w = await seedWorld(db, { code: 'gv3' });
  const rec = await recommendation(w);
  const now = Date.now();
  const ap = await run(w.ctx, (tx) => approveRecommendation(tx, SECRET, rec.id, { payloadHash: rec.payloadHash }, [], now));
  assert.equal(new Date(ap.expiresAt).getTime() - now, 10 * 60_000);
});

test('cash buffer is a validated franchise setting', async () => {
  const w = await seedWorld(db, { code: 'gv4' });
  const s0 = await run(w.ctx, (tx) => getSetting(tx));
  assert.equal(s0.minCashBuffer, null);
  await refused(
    run(w.ctx, (tx) => updateSetting(tx, { minCashBuffer: -1 }, s0.version)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => updateSetting(tx, { minCashBuffer: 'lots' }, s0.version)),
    'VALIDATION_FAILED',
  );
  const s1 = await run(w.ctx, (tx) => updateSetting(tx, { minCashBuffer: 250000.5 }, s0.version));
  assert.equal(s1.minCashBuffer, 250000.5);
  assert.equal((await run(w.ctx, (tx) => updateSetting(tx, { enabled: true }, s1.version))).minCashBuffer, 250000.5);
});

const risk = (over: Partial<RaiseInput> = {}): RaiseInput => ({
  kind: 'STOCKOUT',
  severity: 'MEDIUM',
  subjectRef: 'sku-1',
  branchId: null,
  title: 'Urea may run out in 5 days',
  detail: { daysOfCover: 5 },
  dedupeKey: 'STOCKOUT:sku-1:b',
  ...over,
});

test('risk register: a repeated finding is refreshed, not copied; closing needs a reason; a closed case stays closed and a returning problem is a new signal', async () => {
  const w = await seedWorld(db, { code: 'gv5' });
  const first = await run(w.ctx, (tx) =>
    raiseRisks(tx, [risk(), risk({ kind: 'EXPIRY', severity: 'HIGH', title: 'Batch B1 expired', dedupeKey: 'EXPIRY:b1' })]),
  );
  assert.deepEqual(first, { created: 2, refreshed: 0 });
  const again = await run(w.ctx, (tx) => raiseRisks(tx, [risk({ severity: 'HIGH', title: 'Urea may run out in 3 days' })]));
  assert.deepEqual(again, { created: 0, refreshed: 1 });
  const list = await run(w.ctx, (tx) => listRisks(tx, {}));
  assert.equal(list.length, 2);
  assert.equal(list.filter((x) => x.kind === 'STOCKOUT').length, 1);
  assert.equal(list.find((x) => x.kind === 'STOCKOUT')!.title, 'Urea may run out in 3 days');
  assert.equal(list.find((x) => x.kind === 'STOCKOUT')!.severity, 'HIGH');
  await refused(
    run(w.ctx, (tx) => raiseRisks(tx, [risk({ kind: 'MAGIC' })])),
    'VALIDATION_FAILED',
  );
  const s = list.find((x) => x.kind === 'STOCKOUT')!;
  await refused(
    run(w.ctx, (tx) => setRiskStatus(tx, s.id, { status: 'RESOLVED' })),
    'VALIDATION_FAILED',
  ); // no reason
  await refused(
    run(w.ctx, (tx) => setRiskStatus(tx, s.id, { status: 'DONE' })),
    'VALIDATION_FAILED',
  );
  const ack = await run(w.ctx, (tx) => setRiskStatus(tx, s.id, { status: 'ACKNOWLEDGED' }));
  assert.equal(ack.status, 'ACKNOWLEDGED');
  assert.equal(ack.assignee, w.ctx.actorId);
  assert.deepEqual(await run(w.ctx, (tx) => raiseRisks(tx, [risk()])), { created: 0, refreshed: 1 }, 'an acknowledged case is still open');
  const done = await run(w.ctx, (tx) => setRiskStatus(tx, s.id, { status: 'RESOLVED', note: 'reorder placed, PO approved' }));
  assert.equal(done.status, 'RESOLVED');
  assert.equal(done.resolutionNote, 'reorder placed, PO approved');
  await refused(
    run(w.ctx, (tx) => setRiskStatus(tx, s.id, { status: 'ACKNOWLEDGED' })),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w.ctx, (tx) => setRiskStatus(tx, s.id, { status: 'DISMISSED', note: 'never mind' })),
    'INVALID_TRANSITION',
  );
  assert.deepEqual(await run(w.ctx, (tx) => raiseRisks(tx, [risk()])), { created: 1, refreshed: 0 }, 'the problem came back: a new signal');
  assert.deepEqual((await run(w.ctx, (tx) => riskSummary(tx))).open, { HIGH: 1, MEDIUM: 1, LOW: 0 });
  // most severe first
  assert.equal((await run(w.ctx, (tx) => listRisks(tx, { status: 'OPEN' })))[0]!.severity, 'HIGH');
});

test('investigation notes: an append-only timeline by named people, closed to a closed case, never editable; scope and franchise isolation hold', async () => {
  const w = await seedWorld(db, { code: 'gv6' });
  const other = await seedWorld(db, { code: 'gv6b' });
  await run(w.ctx, (tx) => raiseRisks(tx, [risk({ branchId: w.branchId }), risk({ dedupeKey: 'k2', subjectRef: 'sku-2', branchId: uuidv7() })]));
  const mine = (await run(w.ctx, (tx) => listRisks(tx, {}, [w.branchId]))).map((x) => x.subjectRef);
  assert.equal(mine.length, 1, 'a branch-restricted person sees their branch only');
  const sig = (await run(w.ctx, (tx) => listRisks(tx, {}))).find((x) => x.branchId === w.branchId)!;
  await refused(
    run(w.ctx, (tx) => addRiskNote(tx, sig.id, '   ')),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => addRiskNote(tx, sig.id, 'x'.repeat(1001))),
    'VALIDATION_FAILED',
  );
  await run(w.ctx, (tx) => addRiskNote(tx, sig.id, 'Called the supplier, delivery Friday'));
  const colleague = as(w, uuidv7());
  await run(colleague, (tx) => addRiskNote(tx, sig.id, 'Friday is too late, asked for a part delivery'));
  const c = await run(w.ctx, (tx) => getRisk(tx, sig.id));
  assert.deepEqual(
    c.notes.map((n) => n.note),
    ['Called the supplier, delivery Friday', 'Friday is too late, asked for a part delivery'],
  );
  assert.notEqual(c.notes[0]!.actorId, c.notes[1]!.actorId);
  await assert.rejects(a(`UPDATE ai.risk_note SET note = 'edited' WHERE signal_id = $1`, [sig.id]), /IMMUTABLE_RECORD/);
  await assert.rejects(a(`DELETE FROM ai.risk_note WHERE signal_id = $1`, [sig.id]), /IMMUTABLE_RECORD/);
  await refused(
    run(w.ctx, (tx) => getRisk(tx, sig.id, [uuidv7()])),
    'NOT_FOUND',
  );
  await refused(
    run(other.ctx, (tx) => getRisk(tx, sig.id)),
    'NOT_FOUND',
  );
  assert.equal((await run(other.ctx, (tx) => listRisks(tx, {}))).length, 0);
  await run(w.ctx, (tx) => setRiskStatus(tx, sig.id, { status: 'DISMISSED', note: 'duplicate of PO-17' }));
  await refused(
    run(w.ctx, (tx) => addRiskNote(tx, sig.id, 'late note')),
    'INVALID_TRANSITION',
  );
});

test('supplier dues on real bills: overdue and the 7/14/30-day windows; unposted bills and other branches are not counted', async () => {
  const w = await seedWorld(db, { code: 'gv8' });
  const sup = uuidv7();
  await a(`INSERT INTO procurement.supplier (tenant_id, id, code, name, name_norm, state_code) VALUES ($1, $2, 'SUP-00001', 'Kisan Agro', 'kisanagro', '27')`, [
    w.tenantId,
    sup,
  ]);
  let n = 0;
  const bill = async (due: string, total: number, status = 'POSTED', branch = w.branchId): Promise<string> => {
    const id = uuidv7();
    n++;
    await a(
      `INSERT INTO procurement.purchase_bill (tenant_id, id, supplier_id, branch_id, supplier_invoice_no, invoice_norm, invoice_date, due_date, fy_label, status, intra_state, total, created_by, posted_by, posted_at)
       VALUES ($1, $2, $3, $4, $5, $5, ${TODAY} - 60, ${due}, '2026-27', $6, true, $7, $8, $9, $10)`,
      [
        w.tenantId,
        id,
        sup,
        branch,
        `INV${n}`,
        status,
        total,
        uuidv7(),
        status === 'POSTED' ? uuidv7() : null,
        status === 'POSTED' ? new Date().toISOString() : null,
      ],
    );
    return id;
  };
  await bill(`${TODAY} - 5`, 1000); // overdue
  await bill(`${TODAY} + 4`, 2000); // within 7 days
  await bill(`${TODAY} + 12`, 3000); // within 14 days
  await bill(`${TODAY} + 25`, 4000); // within 30 days
  await bill(`${TODAY} + 90`, 5000); // later
  await bill(`${TODAY} + 4`, 9999, 'DRAFT'); // not posted: not owed yet
  const due = await run(w.ctx, (tx) => payablesDue(tx, {}));
  assert.deepEqual([due.overdue, due.due7, due.due14, due.due30, due.later], [1000, 2000, 3000, 4000, 5000]);
  assert.equal((await run(w.ctx, (tx) => payablesDue(tx, { scope: [uuidv7()] }))).due7, 0, 'a branch scope hides other branches');
  const other = await seedWorld(db, { code: 'gv8b' });
  assert.equal((await run(other.ctx, (tx) => payablesDue(tx, {}))).overdue, 0);
});

test('seasonal anomaly on real data: 60 weeks of sales where the last 4 weeks run at three times the same weeks last year is flagged ABOVE, with the evidence', async () => {
  const { seasonalAnomaly } = await import('#ai');
  const w = await seedWorld(db, { code: 'gv9' });
  // 3 a day for the first 56 weeks, 9 a day in the last 28 days
  await a(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', CASE WHEN i < 28 THEN -9 ELSE -3 END, 100, 'sale', ${TODAY} - i FROM generate_series(0, 60 * 7 - 1) i`,
    [w.tenantId, w.warehouseId, w.skuId, w.batchOld],
  );
  const item = (await run(w.ctx, (tx) => weeklyDemandByProduct(tx, { canSeeValue: false, scope: [] }, { branchId: w.branchId, periods: 60 }))).items[0]!;
  const r = seasonalAnomaly(item.history);
  assert.equal(r.state, 'OK');
  assert.equal(r.anomaly, true);
  assert.equal(r.direction, 'ABOVE');
  assert.equal(r.ratio, 3);
  assert.match(r.detail, /252 units against 84/);
});

test('scan ports on real data: many products with weekly history, the branches of a product, and the cash position', async () => {
  const w = await seedWorld(db, { code: 'gv7' });
  await sales(w, 26 * 7);
  await setStock(w, 40);
  const acc = { canSeeValue: false, scope: [] as string[] };
  const scan = await run(w.ctx, (tx) => weeklyDemandByProduct(tx, acc, { branchId: w.branchId, periods: 26, limit: 10 }));
  assert.equal(scan.items.length, 1);
  const p = scan.items[0]!;
  assert.equal(p.skuId, w.skuId);
  assert.equal(p.history.length, 26);
  assert.ok(
    p.history.slice(1).every((x) => x === 21),
    'seven days of 3 a day, every full week',
  );
  assert.equal(p.onHand, 40);
  await refused(
    run(w.ctx, (tx) => weeklyDemandByProduct(tx, { canSeeValue: false, scope: [w.branchId] }, { branchId: uuidv7() })),
    'FORBIDDEN',
  );
  assert.equal((await run(w.ctx, (tx) => weeklyDemandByProduct(tx, acc, { branchId: w.branchId, periods: 8, limit: 5 }))).items[0]!.history.length, 8);
  // a product with no first movement yet is "no history" before its first week, not zero
  const young = await seedWorld(db, { code: 'gv7y' });
  await sales(young, 10);
  const y = (await run(young.ctx, (tx) => weeklyDemandByProduct(tx, acc, { branchId: young.branchId, periods: 26 }))).items[0]!;
  assert.equal(y.history.filter((x) => x === null).length > 15, true);
  // branches of one product: a second branch with no stock or sales shows zero and a cover of null
  const second = uuidv7();
  await a(`INSERT INTO org.branch (tenant_id, id, code, name, seq) VALUES ($1, $2, 'B2', 'Second branch', 2)`, [w.tenantId, second]);
  const both = await run(w.ctx, (tx) => branchStockDemand(tx, acc, w.skuId));
  assert.equal(both.branches.length, 2);
  assert.ok(Math.abs(both.branches.find((b) => b.branchId === w.branchId)!.dailyDemand - (3 * 90) / 90) < 0.001);
  assert.deepEqual([both.branches.find((b) => b.branchId === second)!.onHand, both.branches.find((b) => b.branchId === second)!.dailyDemand], [0, 0]);
  assert.equal(
    (await run(w.ctx, (tx) => branchStockDemand(tx, { canSeeValue: false, scope: [second] }, w.skuId))).branches.length,
    1,
    'scope limits the comparison',
  );
  await refused(
    run(w.ctx, (tx) => branchStockDemand(tx, acc, 'nope')),
    'VALIDATION_FAILED',
  );
  // supplier dues: nothing owed
  assert.deepEqual(await run(w.ctx, (tx) => payablesDue(tx, {})).then(({ asOf: _a, ...r }) => r), { overdue: 0, due7: 0, due14: 0, due30: 0, later: 0 });
  // cash position: receivables by window and the share really collected
  const cid = uuidv7();
  await a(`INSERT INTO customer.customer (tenant_id, id, code, name, name_norm) VALUES ($1, $2, 'CUS-00001', 'Ramesh Patil', 'ramesh patil')`, [
    w.tenantId,
    cid,
  ]);
  const mk = async (due: string, amount: number): Promise<string> => {
    const id = uuidv7();
    await a(
      `INSERT INTO credit.receivable (tenant_id, id, customer_id, branch_id, doc_type, doc_id, doc_date, due_date, amount) VALUES ($1, $2, $3, $4, 'INVOICE', $5, ${TODAY} - 100, ${due}, $6)`,
      [w.tenantId, id, cid, w.branchId, uuidv7(), amount],
    );
    return id;
  };
  const past = await mk(`${TODAY} - 30`, 1000);
  await mk(`${TODAY} + 3`, 500);
  await mk(`${TODAY} + 10`, 200);
  await mk(`${TODAY} + 20`, 100);
  await a(
    `INSERT INTO credit.receivable_entry (tenant_id, id, receivable_id, kind, amount, entry_date, ref_id) VALUES ($1, $2, $3, 'RECEIPT', 400, ${TODAY} - 20, $4)`,
    [w.tenantId, uuidv7(), past, uuidv7()],
  );
  const cp = await run(w.ctx, (tx) => cashPosition(tx, { scope: [], perms: ['reports.financial'], roles: [] }));
  assert.deepEqual(cp.receivables, { overdue: 600, due7: 500, due14: 200, due30: 100 });
  assert.equal(cp.collectedShare90, 0.4);
  assert.equal(typeof cp.asOf, 'string');
  const none = await seedWorld(db, { code: 'gv7n' });
  assert.equal((await run(none.ctx, (tx) => cashPosition(tx, { scope: [], perms: [], roles: [] }))).collectedShare90, null);
  assert.equal(
    (await run(w.ctx, (tx) => cashPosition(tx, { scope: [uuidv7()], perms: [], roles: [] }))).receivables.overdue,
    0,
    'a branch scope hides other branches',
  );
});
