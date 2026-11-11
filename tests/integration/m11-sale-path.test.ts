import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import {
  addRestricted,
  approveRuleVersion,
  buildRegister,
  createRegistration,
  createRule,
  saveSeedLot,
  submitRuleVersion,
  suspendRegistration,
  testRuleVersion,
} from '#compliance';
import { NO_SALES_ACCESS, finalizeInvoice } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M11 against the real sale path: finalizeInvoice refuses a banned ingredient (UC-211), a lapsed or suspended registration (UC-316), a seed lot past its validity (UC-210) and a rule that
// blocks (UC-330), stores nothing when it refuses, and the pesticide / fertilizer registers read the sales that did go through (UC-208, UC-209).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15';
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const q = (t: string, v: unknown[] = []) => db.admin.query(t, v);
let k = 0;

async function world(code: string, regulated: 'NONE' | 'SEED' | 'PESTICIDE' | 'FERTILIZER' = 'NONE'): Promise<World> {
  const w = await seedWorld(db, { code, stockOld: '20', stockNew: '20' });
  await q(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await q(`INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`, [
    w.tenantId,
    uuidv7(),
  ]);
  await q(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '31051000')`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
  ]);
  if (regulated !== 'NONE') {
    await q(`UPDATE catalogue.sku SET regulated_type = $2 WHERE tenant_id = $1 AND id = $3`, [w.tenantId, regulated, w.skuId]);
    const lic = uuidv7();
    await q(
      `INSERT INTO org.licence (tenant_id, id, branch_id, licence_type, number, issuing_authority, valid_from, valid_to) VALUES ($1, $2, $3, $4, 'LIC-001', 'District Office', '2025-01-01', '2030-12-31')`,
      [w.tenantId, lic, w.branchId, regulated],
    );
    await q(`INSERT INTO org.licence_category (tenant_id, licence_id, category_code) VALUES ($1, $2, $3)`, [w.tenantId, lic, regulated]);
  }
  return w;
}
const sell = (w: World, qty = '2') =>
  finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: `m11sp-${++k}`,
      branchId: w.branchId,
      invoiceDate: D,
      tenders: [{ mode: 'CASH', amount: '10000' }],
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty, unitPrice: '1000', crop: 'Cotton', targetPest: 'Bollworm', dose: '2 ml per litre' }],
    },
    NO_SALES_ACCESS,
  );
const invoices = async (w: World) => (await q(`SELECT count(*)::int AS n FROM sales.invoice WHERE tenant_id = $1`, [w.tenantId])).rows[0].n as number;

test('a restricted ingredient refuses the sale from its effective date and nothing is stored', async () => {
  const w = await world('sp1');
  const ing = uuidv7();
  await q(`INSERT INTO catalogue.ingredient (tenant_id, id, name) VALUES ($1, $2, 'Para-Quat')`, [w.tenantId, ing]);
  await q(`INSERT INTO catalogue.sku_composition (tenant_id, sku_id, ingredient_id, percentage) VALUES ($1, $2, $3, 24)`, [w.tenantId, w.skuId, ing]);
  await run(w, (tx) => addRestricted(tx, { name: 'paraquat', scope: 'GLOBAL', reference: 'Notification 1', effectiveFrom: '2026-06-10' }, true));
  await refused(sell(w), 'RESTRICTED_INGREDIENT');
  assert.equal(await invoices(w), 0);
});

test('a lapsed or suspended product registration refuses the sale; a valid one lets it through', async () => {
  const w = await world('sp2');
  const reg = await run(w, (tx) => createRegistration(tx, { skuId: w.skuId, regNumber: 'CIB/REG-77', validFrom: '2024-01-01', validTo: '2025-12-31' }));
  await refused(sell(w), 'REGISTRATION_LAPSED');
  const w2 = await world('sp3');
  const ok = await run(w2, (tx) => createRegistration(tx, { skuId: w2.skuId, regNumber: 'CIB/REG-78', validFrom: '2025-01-01', validTo: '2027-12-31' }));
  assert.equal((await sell(w2)).result.total, '2360.00');
  await run(w2, (tx) => suspendRegistration(tx, ok.id, { reason: 'regulator notice 12' }, ok.version));
  await refused(sell(w2), 'REGISTRATION_LAPSED');
  assert.equal(await invoices(w2), 1, 'only the sale before the suspension exists');
  assert.ok(reg.id);
});

test('a seed lot past its validity is blocked at the sale', async () => {
  const w = await world('sp4', 'SEED');
  const batches = (await q(`SELECT id::text FROM inventory.batch WHERE tenant_id = $1 AND sku_id = $2`, [w.tenantId, w.skuId])).rows.map((r) => r.id as string);
  for (const batchId of batches)
    await run(w, (tx) => saveSeedLot(tx, { batchId, variety: 'BT-7', germinationPct: '88', testDate: '2026-01-10', validTo: '2026-03-31' }));
  await refused(sell(w), 'SEED_LOT_EXPIRED');
  for (const batchId of batches)
    await run(w, (tx) => saveSeedLot(tx, { batchId, variety: 'BT-7', germinationPct: '88', testDate: '2026-01-10', validTo: '2026-12-31' }));
  assert.equal((await sell(w)).result.total, '2360.00');
});

test('an approved blocking rule refuses a regulated sale; the decision is stored; the pesticide register shows the sales that went through', async () => {
  const w = await world('sp5', 'PESTICIDE');
  const maker = uuidv7();
  const checker = uuidv7();
  const as = <T>(actor: string, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, { ...w.ctx, actorId: actor }, fn);
  assert.equal((await sell(w, '3')).result.total, '3540.00');
  const v = await as(maker, (tx) =>
    createRule(
      tx,
      {
        code: 'PEST-BIG',
        name: 'More than 5 units needs a different counter',
        subject: 'SALE',
        jurisdiction: 'Test State',
        legalSource: 'LR-TS-1',
        condition: { regulatedType: 'PESTICIDE', qtyOver: '5' },
        outcome: 'BLOCK',
        message: 'Too much in one sale',
        overridable: false,
        effectiveFrom: '2026-04-01',
        testCases: [
          { facts: { regulatedType: 'PESTICIDE', qty: '9' }, expect: 'MATCH' },
          { facts: { regulatedType: 'PESTICIDE', qty: '2' }, expect: 'NO_MATCH' },
        ],
      },
      maker,
    ),
  );
  await as(maker, (tx) => testRuleVersion(tx, v.id));
  await as(maker, (tx) => submitRuleVersion(tx, v.id, maker));
  await as(checker, (tx) => approveRuleVersion(tx, v.id, checker));
  await refused(sell(w, '9'), 'COMPLIANCE_BLOCKED');
  assert.equal((await sell(w, '2')).result.total, '2360.00', 'below the limit the rule does not match');
  const stored = await q(`SELECT outcome FROM compliance.evaluation_record WHERE tenant_id = $1`, [w.tenantId]);
  assert.ok(stored.rows.length >= 1, 'allowed sales leave a stored decision; the refused sale rolled back with its decision');
  const reg = await run(w, (tx) => buildRegister(tx, 'PESTICIDE', '2026-06'));
  const sold = reg.rows.reduce((s, r) => s + Number(r.sales), 0);
  assert.equal(sold, 5, '3 + 2 units sold, the refused 9 is not in the register');
});
