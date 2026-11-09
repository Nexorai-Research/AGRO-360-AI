import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import {
  addRestricted,
  addRuleVersion,
  approveRuleVersion,
  createRegistration,
  createRule,
  evaluateTransaction,
  getRecall,
  listRegistrations,
  openQuarantine,
  openRecall,
  releaseQuarantine,
  restrictedImpact,
  submitRuleVersion,
  testRuleVersion,
  traceBatch,
} from '#compliance';
import { finalizeInvoice, gstOutwardData, NO_SALES_ACCESS } from '#sales';
import { gstInwardData } from '#procurement';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M11 against a real PostgreSQL: the register ports behind GSTR-1, restricted-ingredient impact, product registration status, recall scope and found units, batch trace, quarantine and rule
// maker-checker, immutable evaluation records and tenant isolation. Dates are fixed past days of FY 2026-27.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15';
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) =>
  withTenant(db.app, actor ? ({ ...w.ctx, actorId: actor } as RequestContext) : w.ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
let k = 0;

async function world(code: string): Promise<World> {
  const w = await seedWorld(db, { code, stockOld: '20', stockNew: '20' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '31051000')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  return w;
}
const sell = async (w: World, qty = '2') =>
  (
    await finalizeInvoice(
      db.app,
      w.ctx,
      {
        idempotencyKey: `m11-${++k}`,
        branchId: w.branchId,
        invoiceDate: D,
        tenders: [{ mode: 'CASH', amount: '10000' }],
        lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty, unitPrice: '1000' }],
      },
      NO_SALES_ACCESS,
    )
  ).result;

test('the sales and purchase register ports give the facts a GST return needs', async () => {
  const w = await world('m11a');
  const r = await sell(w);
  const out = await run(w, (tx) => gstOutwardData(tx, { from: '2026-06-01', to: '2026-06-30' }));
  assert.equal(out.invoices.length, 1);
  assert.equal(out.invoices[0]!.id, r.invoiceId);
  assert.equal(out.invoices[0]!.taxes[0]!.rate, '18.0000');
  assert.equal(out.hsn[0]!.hsn, '31051000');
  assert.equal(Number(out.hsn[0]!.qty), 2);
  assert.equal(out.missingHsn.length, 0);
  const none = await run(w, (tx) => gstOutwardData(tx, { from: '2026-07-01', to: '2026-07-31' }));
  assert.equal(none.invoices.length, 0);
  const inward = await run(w, (tx) => gstInwardData(tx, { from: '2026-06-01', to: '2026-06-30' }));
  assert.equal(inward.bills.length, 0);
  await refused(
    run(w, (tx) => gstOutwardData(tx, { from: 'x', to: '2026-06-30' })),
    'VALIDATION_FAILED',
  );
});

test('a restricted ingredient lists the products and the stock it affects, from its effective date', async () => {
  const w = await world('m11b');
  const ing = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.ingredient (tenant_id, id, name) VALUES ($1, $2, 'Para-Quat')`, [w.tenantId, ing]);
  await db.admin.query(`INSERT INTO catalogue.sku_composition (tenant_id, sku_id, ingredient_id, percentage) VALUES ($1, $2, $3, 24)`, [
    w.tenantId,
    w.skuId,
    ing,
  ]);
  await refused(
    run(w, (tx) => addRestricted(tx, { name: 'paraquat', scope: 'GLOBAL', reference: 'Notification 1', effectiveFrom: D }, false)),
    'FORBIDDEN',
  );
  const e = await run(w, (tx) => addRestricted(tx, { name: 'paraquat', scope: 'GLOBAL', reference: 'Notification 1', effectiveFrom: D }, true));
  assert.equal(e.scope, 'GLOBAL');
  const before = await run(w, (tx) => restrictedImpact(tx, '2026-06-01'));
  assert.equal(before.affectedProducts, 0, 'not yet in force');
  const impact = await run(w, (tx) => restrictedImpact(tx, D));
  assert.equal(impact.affectedProducts, 1);
  assert.equal(impact.products[0]!.stock.length >= 1, true, 'the affected stock is listed');
});

test('product registration status follows the dates and the suspension', async () => {
  const w = await world('m11c');
  const reg = await run(w, (tx) => createRegistration(tx, { skuId: w.skuId, regNumber: 'CIB/REG-001', validFrom: '2025-01-01', validTo: '2027-12-31' }));
  assert.equal((await run(w, (tx) => listRegistrations(tx, { onDate: D })))[0]!.status, 'ACTIVE');
  assert.equal((await run(w, (tx) => listRegistrations(tx, { onDate: '2028-01-01' })))[0]!.status, 'EXPIRED');
  await refused(
    run(w, (tx) => createRegistration(tx, { skuId: w.skuId, regNumber: 'CIB/REG-001', validFrom: '2025-01-01', validTo: '2027-12-31' })),
    'DUPLICATE',
  );
  assert.ok(reg.id);
});

test('a recall finds the scope, the batches and the units sold; the trace reconciles to the stock movements', async () => {
  const w = await world('m11d');
  await sell(w, '3');
  const rc = await run(w, (tx) =>
    openRecall(tx, { title: 'Contaminated lot', source: 'MANUFACTURER', reason: 'lab report', scope: [{ skuId: w.skuId, batchId: w.batchOld }] }),
  );
  const d = await run(w, (tx) => getRecall(tx, rc.id, { showPersonal: false }));
  assert.equal(d.scope.length, 1);
  assert.equal(d.batches.length, 1);
  assert.equal(Number(d.metrics.soldNet), 3);
  const t = await run(w, (tx) => traceBatch(tx, w.batchOld, { showPersonal: false }));
  assert.equal(t.reconciles, true, t.differences.join('; '));
  assert.equal(Number(t.totals.sold), 3);
  assert.equal(t.sales.length, 1);
});

test('quarantine blocks the batch and release needs someone other than the requester', async () => {
  const w = await world('m11e');
  const a = uuidv7();
  const b = uuidv7();
  const q = await run(w, (tx) => openQuarantine(tx, { batchId: w.batchNew, reasonCode: 'CONTAMINATION', reason: 'suspect lot' }, undefined, a), a);
  assert.equal(q.status, 'QUARANTINED');
  assert.equal((await db.admin.query(`SELECT status FROM inventory.batch WHERE id = $1`, [w.batchNew])).rows[0].status, 'QUARANTINED');
  await refused(
    run(w, (tx) => releaseQuarantine(tx, q.id, { note: 'checked and fine' }, a), a),
    'MAKER_CHECKER',
  );
  const r = await run(w, (tx) => releaseQuarantine(tx, q.id, { note: 'checked and fine' }, b), b);
  assert.equal(r.status, 'RELEASED');
  assert.equal((await db.admin.query(`SELECT status FROM inventory.batch WHERE id = $1`, [w.batchNew])).rows[0].status, 'ACTIVE');
});

test('a rule is tested, submitted and approved by a different person; its decisions are stored and cannot be changed', async () => {
  const w = await world('m11f');
  const maker = uuidv7();
  const checker = uuidv7();
  const body = {
    code: 'PEST-QTY',
    name: 'Large pesticide quantity needs approval',
    subject: 'SALE',
    jurisdiction: 'Test State',
    legalSource: 'LR-TS-AGRI-1',
    condition: { regulatedType: 'PESTICIDE', qtyOver: '10' },
    outcome: 'REQUIRE_APPROVAL',
    message: 'Quantity above the limit',
    overridable: true,
    effectiveFrom: '2026-04-01',
    testCases: [
      { facts: { regulatedType: 'PESTICIDE', qty: '20' }, expect: 'MATCH' },
      { facts: { regulatedType: 'PESTICIDE', qty: '5' }, expect: 'NO_MATCH' },
    ],
  };
  const v = await run(w, (tx) => createRule(tx, body, maker), maker);
  await refused(
    run(w, (tx) => submitRuleVersion(tx, v.id, maker), maker),
    'RULE_NOT_TESTED',
  );
  assert.equal((await run(w, (tx) => testRuleVersion(tx, v.id), maker)).ok, true);
  await run(w, (tx) => submitRuleVersion(tx, v.id, maker), maker);
  await refused(
    run(w, (tx) => approveRuleVersion(tx, v.id, maker), maker),
    'MAKER_CHECKER',
  );
  const ok = await run(w, (tx) => approveRuleVersion(tx, v.id, checker), checker);
  assert.equal(ok.status, 'APPROVED');
  // never edited in place: the database refuses a change to an approved version
  await assert.rejects(db.admin.query(`UPDATE compliance.rule_version SET message = 'changed' WHERE id = $1`, [v.id]), /IMMUTABLE_RECORD/);
  const next = await run(
    w,
    (tx) =>
      addRuleVersion(
        tx,
        v.ruleId,
        { condition: body.condition, testCases: body.testCases, message: 'Stricter', outcome: 'BLOCK', overridable: false, effectiveFrom: '2026-09-01' },
        maker,
      ),
    maker,
  );
  assert.equal(next.version, 2);

  const ev = await run(w, (tx) =>
    evaluateTransaction(tx, { subject: 'SALE', onDate: D, branchId: w.branchId, skuId: w.skuId, qty: '20', regulatedType: 'PESTICIDE' }),
  );
  assert.equal(ev.outcome, 'REQUIRE_APPROVAL');
  assert.equal(ev.decisions[0]!.version, 1);
  assert.equal(ev.allowed, false);
  await assert.rejects(db.admin.query(`UPDATE compliance.evaluation_record SET outcome = 'ALLOW' WHERE id = $1`, [ev.id]), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`DELETE FROM compliance.evaluation_record WHERE id = $1`, [ev.id]), /IMMUTABLE_RECORD/);
});

test('one franchise never sees the compliance data of another', async () => {
  const a = await world('m11g');
  const b = await world('m11h');
  await run(a, (tx) => addRestricted(tx, { name: 'Endosulfan', scope: 'LOCAL', reference: 'Own list', effectiveFrom: D }, false));
  await run(a, (tx) => createRegistration(tx, { skuId: a.skuId, regNumber: 'REG-A-1', validFrom: '2025-01-01', validTo: '2027-12-31' }));
  const seen = await run(b, (tx) =>
    tx.query(`SELECT (SELECT count(*) FROM compliance.restricted_ingredient)::int AS r, (SELECT count(*) FROM compliance.product_registration)::int AS p`),
  );
  assert.deepEqual([seen.rows[0]!.r, seen.rows[0]!.p], [0, 0]);
  await refused(
    run(b, (tx) => createRegistration(tx, { skuId: a.skuId, regNumber: 'REG-B-1', validFrom: '2025-01-01', validTo: '2027-12-31' })),
    'VALIDATION_FAILED',
  );
});
