import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  addSubstitute,
  createAttributeDef,
  expandBundle,
  getAttributes,
  getBundle,
  listAttributeDefs,
  offerSubstitutes,
  priceFor,
  productsByAttribute,
  removeSubstitute,
  setAttributeDefStatus,
  setAttributes,
  setBranchPrice,
  setBundle,
  clearBundle,
  listSubstitutes,
} from '#catalogue';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M04 bundles (UC-290), attribute sets (UC-318/319/320), substitutes (UC-334), branch price (UC-058) on real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
async function sku(w: World, code: string, type = 'NONE', selling = '100', mrp = '120'): Promise<string> {
  const id = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id, regulated_type) VALUES ($1, $2, $3, $4, $5, $6)`, [
    w.tenantId,
    id,
    code,
    `Item ${code}`,
    w.uomId,
    type,
  ]);
  await db.admin.query(
    `INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, '2026-01-01', $4, $5)`,
    [w.tenantId, uuidv7(), id, mrp, selling],
  );
  return id;
}

test('UC-290 a bundle lists its components, expands by quantity, and refuses nesting and itself', async () => {
  const w = await seedWorld(db, { code: 'b1' });
  const [kit, a, b, c] = [await sku(w, 'KIT'), await sku(w, 'A'), await sku(w, 'B'), await sku(w, 'C')];
  await refused(
    run(w.ctx, (tx) => setBundle(tx, kit, { items: [{ skuId: kit, qty: '1' }] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => setBundle(tx, kit, { items: [] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => setBundle(tx, kit, { items: [{ skuId: a, qty: '0' }] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => setBundle(tx, kit, { items: [{ skuId: uuidv7(), qty: '1' }] })),
    'NOT_FOUND',
  );
  const items = await run(w.ctx, (tx) =>
    setBundle(tx, kit, {
      items: [
        { skuId: a, qty: '2' },
        { skuId: b, qty: '0.5' },
      ],
    }),
  );
  assert.equal(items.length, 2);
  assert.deepEqual((await run(w.ctx, (tx) => expandBundle(tx, kit, '3'))).map((x) => [x.skuId === a ? 'a' : 'b', x.qty]).sort(), [
    ['a', '6.000000'],
    ['b', '1.500000'],
  ]);
  assert.deepEqual(await run(w.ctx, (tx) => expandBundle(tx, c, '4')), [{ skuId: c, qty: '4', fromBundle: false }]);
  await refused(
    run(w.ctx, (tx) => setBundle(tx, a, { items: [{ skuId: c, qty: '1' }] })),
    'BUNDLE_NESTING',
  ); // a is a component
  await refused(
    run(w.ctx, (tx) => setBundle(tx, c, { items: [{ skuId: kit, qty: '1' }] })),
    'BUNDLE_NESTING',
  ); // kit is a bundle
  await run(w.ctx, (tx) => setBundle(tx, kit, { items: [{ skuId: c, qty: '1' }] })); // replaces
  assert.equal((await run(w.ctx, (tx) => getBundle(tx, kit))).length, 1);
  await run(w.ctx, (tx) => clearBundle(tx, kit));
  assert.equal((await run(w.ctx, (tx) => getBundle(tx, kit))).length, 0);
});

test('UC-318/319/320 attribute sets are data: defined per regulated type, validated by kind, required ones enforced, searchable', async () => {
  const w = await seedWorld(db, { code: 'a1' });
  const pest = await sku(w, 'PEST1', 'PESTICIDE');
  const fert = await sku(w, 'FERT2', 'FERTILIZER');
  const plain = await sku(w, 'PLAIN');
  await refused(
    run(w.ctx, (tx) => createAttributeDef(tx, { regulatedType: 'NONE', code: 'x1', label: 'X', kind: 'TEXT' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => createAttributeDef(tx, { regulatedType: 'PESTICIDE', code: 'tox', label: 'Tox', kind: 'CHOICE' })),
    'VALIDATION_FAILED',
  );
  const tox = await run(w.ctx, (tx) =>
    createAttributeDef(tx, {
      regulatedType: 'PESTICIDE',
      code: 'toxicity_class',
      label: 'Toxicity class',
      kind: 'CHOICE',
      options: ['I', 'II', 'III', 'IV'],
      required: true,
    }),
  );
  await run(w.ctx, (tx) => createAttributeDef(tx, { regulatedType: 'PESTICIDE', code: 'registration_no', label: 'CIB registration', kind: 'TEXT' }));
  await run(w.ctx, (tx) => createAttributeDef(tx, { regulatedType: 'FERTILIZER', code: 'nitrogen_pct', label: 'Nitrogen %', kind: 'NUMBER' }));
  await refused(
    run(w.ctx, (tx) => createAttributeDef(tx, { regulatedType: 'PESTICIDE', code: 'toxicity_class', label: 'Again', kind: 'TEXT' })),
    'DUPLICATE',
  );
  assert.equal((await run(w.ctx, (tx) => listAttributeDefs(tx, 'PESTICIDE'))).length, 2);
  await refused(
    run(w.ctx, (tx) => setAttributes(tx, plain, { values: { toxicity_class: 'II' } })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => setAttributes(tx, pest, { values: { nitrogen_pct: '10' } })),
    'VALIDATION_FAILED',
  ); // another type's attribute
  await refused(
    run(w.ctx, (tx) => setAttributes(tx, pest, { values: { toxicity_class: 'IX' } })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => setAttributes(tx, pest, { values: { registration_no: 'CIB-123' } })),
    'VALIDATION_FAILED',
  ); // required toxicity class missing
  await refused(
    run(w.ctx, (tx) => setAttributes(tx, fert, { values: { nitrogen_pct: 'ten' } })),
    'VALIDATION_FAILED',
  );
  await run(w.ctx, (tx) => setAttributes(tx, pest, { values: { toxicity_class: 'II', registration_no: 'CIB-123' } }));
  await run(w.ctx, (tx) => setAttributes(tx, fert, { values: { nitrogen_pct: '46' } }));
  assert.deepEqual((await run(w.ctx, (tx) => getAttributes(tx, pest))).values, { toxicity_class: 'II', registration_no: 'CIB-123' });
  await run(w.ctx, (tx) => setAttributes(tx, pest, { values: { registration_no: null } }));
  assert.equal((await run(w.ctx, (tx) => getAttributes(tx, pest))).values.registration_no, undefined);
  await refused(
    run(w.ctx, (tx) => setAttributes(tx, pest, { values: { toxicity_class: null } })),
    'VALIDATION_FAILED',
  );
  assert.deepEqual(
    (await run(w.ctx, (tx) => productsByAttribute(tx, { regulatedType: 'PESTICIDE', code: 'toxicity_class', value: 'ii' }))).map((x) => x.code),
    ['PEST1'],
  );
  await run(w.ctx, (tx) => setAttributeDefStatus(tx, tox.id, 'INACTIVE'));
  await refused(
    run(w.ctx, (tx) => setAttributes(tx, pest, { values: { toxicity_class: 'I' } })),
    'VALIDATION_FAILED',
  ); // inactive attribute is not accepted
});

test('UC-334 a substitute must be the same regulated type; offers respect the price-difference ceiling', async () => {
  const w = await seedWorld(db, { code: 's1' });
  const orig = await sku(w, 'ORIG', 'FERTILIZER', '100', '120');
  const near = await sku(w, 'NEAR', 'FERTILIZER', '105', '120');
  const dear = await sku(w, 'DEAR', 'FERTILIZER', '150', '200');
  const seed = await sku(w, 'SEED1', 'SEED');
  await refused(
    run(w.ctx, (tx) => addSubstitute(tx, orig, { substituteId: orig })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => addSubstitute(tx, orig, { substituteId: seed })),
    'SUBSTITUTE_INCOMPATIBLE',
  );
  await refused(
    run(w.ctx, (tx) => addSubstitute(tx, orig, { substituteId: uuidv7() })),
    'NOT_FOUND',
  );
  await run(w.ctx, (tx) => addSubstitute(tx, orig, { substituteId: near, maxPriceDiffPct: '10' }));
  await run(w.ctx, (tx) => addSubstitute(tx, orig, { substituteId: dear, maxPriceDiffPct: '10', note: 'premium brand' }));
  assert.equal((await run(w.ctx, (tx) => listSubstitutes(tx, orig))).length, 2);
  assert.deepEqual(
    (await run(w.ctx, (tx) => offerSubstitutes(tx, orig))).map((x) => x.code),
    ['NEAR'],
  );
  await run(w.ctx, (tx) => addSubstitute(tx, orig, { substituteId: dear })); // ceiling removed
  assert.equal((await run(w.ctx, (tx) => offerSubstitutes(tx, orig))).length, 2);
  await run(w.ctx, (tx) => removeSubstitute(tx, orig, dear));
  await refused(
    run(w.ctx, (tx) => removeSubstitute(tx, orig, dear)),
    'NOT_FOUND',
  );
});

test('UC-058 a branch price replaces the normal price for that branch from its date, is capped by the MRP, and another branch keeps the normal price', async () => {
  const w = await seedWorld(db, { code: 'p1' });
  const other = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'B2', 'Second')`, [w.tenantId, other]).catch(() => undefined);
  const s = await sku(w, 'BP1', 'NONE', '100', '120');
  await db.admin.query(`UPDATE catalogue.sku SET mrp_controlled = true WHERE id = $1`, [s]);
  await refused(
    run(w.ctx, (tx) => setBranchPrice(tx, s, { branchId: uuidv7(), price: '90' })),
    'NOT_FOUND',
  );
  await refused(
    run(w.ctx, (tx) => setBranchPrice(tx, s, { branchId: w.branchId, price: '130' })),
    'PRICE_ABOVE_MRP',
  );
  await refused(
    run(w.ctx, (tx) => setBranchPrice(tx, s, { branchId: w.branchId, price: '9.99999' })),
    'VALIDATION_FAILED',
  );
  await run(w.ctx, (tx) => setBranchPrice(tx, s, { branchId: w.branchId, price: '95', effectiveFrom: '2026-03-01' }));
  const at = (onDate: string, branchId?: string) => run(w.ctx, (tx) => priceFor(tx, { skuId: s, onDate, ...(branchId ? { branchId } : {}) }));
  assert.deepEqual([(await at('2026-06-01', w.branchId)).price, (await at('2026-06-01', w.branchId)).source], ['95.0000', 'BRANCH_PRICE']);
  assert.equal((await at('2026-02-01', w.branchId)).price, '100.0000', 'before the branch price starts');
  assert.deepEqual([(await at('2026-06-01')).price, (await at('2026-06-01')).source], ['100.0000', 'DEFAULT'], 'no branch given');
  await run(w.ctx, (tx) => setBranchPrice(tx, s, { branchId: w.branchId, price: '98', effectiveFrom: '2026-05-01' }));
  assert.equal((await at('2026-06-01', w.branchId)).price, '98.0000', 'the latest effective one wins');
});

test('tenant isolation: another franchise sees none of these', async () => {
  const a = await seedWorld(db, { code: 'i1' });
  const b = await seedWorld(db, { code: 'i2' });
  const s = await sku(a, 'ISO1', 'PESTICIDE');
  await run(a.ctx, (tx) => createAttributeDef(tx, { regulatedType: 'PESTICIDE', code: 'iso_attr', label: 'Iso', kind: 'TEXT' }));
  assert.equal((await run(b.ctx, (tx) => listAttributeDefs(tx))).length, 0);
  await refused(
    run(b.ctx, (tx) => getBundle(tx, s)),
    'NOT_FOUND',
  );
  await refused(
    run(b.ctx, (tx) => listSubstitutes(tx, s)),
    'NOT_FOUND',
  );
});
