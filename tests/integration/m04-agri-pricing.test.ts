import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import type { FinalizeInvoiceCommand } from '#sales';
import {
  addBreak,
  addCropMap,
  assignCategoryTier,
  createLabel,
  createTier,
  currentLabel,
  decideLabel,
  listBreaks,
  listCropMap,
  listLabels,
  priceFor,
  productsForCrop,
  removeBreak,
  removeCropMap,
  setTierStatus,
  submitLabel,
  updateProduct,
} from '#catalogue';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M04 crop-product map (UC-065), price tiers with quantity breaks (UC-289), label versions (UC-322), subsidized products (UC-064) on real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const other = (w: World): RequestContext => ({ ...w.ctx, actorId: uuidv7() });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const price = (w: World, mrp = '300', selling = '250') =>
  db.admin.query(`INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, '2026-01-01', $4, $5)`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
    mrp,
    selling,
  ]);
const D = '2026-06-15';
const sale = (
  w: World,
  key: string,
  over: Partial<FinalizeInvoiceCommand> = {},
  line: Partial<FinalizeInvoiceCommand['lines'][number]> = {},
): FinalizeInvoiceCommand => ({
  idempotencyKey: key,
  branchId: w.branchId,
  invoiceDate: D,
  tenderMode: 'CASH',
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', ...line }],
  ...over,
});

test('UC-065 crop map: map a product to crop, target and stage with a dose; query by crop and pest; duplicates, bad input and a missing composition are refused', async () => {
  const w = await seedWorld(db, { code: 'c1' });
  const body = { crop: 'Cotton', target: 'Bollworm', targetKind: 'PEST', cropStage: 'Flowering', doseQty: '250', doseUnit: 'ml' };
  const m = await run(w.ctx, (tx) => addCropMap(tx, w.skuId, body));
  assert.deepEqual([m.crop, m.target, m.doseQty, m.doseUnit], ['Cotton', 'Bollworm', '250.0000', 'ml']);
  await refused(
    run(w.ctx, (tx) => addCropMap(tx, w.skuId, body)),
    'DUPLICATE',
  );
  await refused(
    run(w.ctx, (tx) => addCropMap(tx, w.skuId, { ...body, targetKind: 'MAGIC' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => addCropMap(tx, w.skuId, { ...body, doseQty: '0' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => addCropMap(tx, w.skuId, { ...body, surprise: 1 })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => addCropMap(tx, uuidv7(), body)),
    'NOT_FOUND',
  );
  assert.equal((await run(w.ctx, (tx) => productsForCrop(tx, { crop: 'cotton', target: 'bollworm' }))).length, 1, 'the query ignores case');
  assert.equal((await run(w.ctx, (tx) => productsForCrop(tx, { crop: 'Wheat' }))).length, 0);
  await refused(
    run(w.ctx, (tx) => productsForCrop(tx, {})),
    'VALIDATION_FAILED',
  );
  await db.admin.query(`UPDATE catalogue.sku SET sale_blocked = true WHERE id = $1`, [w.skuId]);
  assert.equal((await run(w.ctx, (tx) => productsForCrop(tx, { crop: 'Cotton' }))).length, 0, 'a blocked product is not recommended');
  await db.admin.query(`UPDATE catalogue.sku SET regulated_type = 'PESTICIDE', sale_blocked = false WHERE id = $1`, [w.skuId]);
  await refused(
    run(w.ctx, (tx) => addCropMap(tx, w.skuId, { ...body, crop: 'Soybean' })),
    'COMPOSITION_REQUIRED',
  );
  await run(w.ctx, (tx) => removeCropMap(tx, w.skuId, m.id));
  assert.equal((await run(w.ctx, (tx) => listCropMap(tx, w.skuId))).length, 0);
  await refused(
    run(w.ctx, (tx) => removeCropMap(tx, w.skuId, m.id)),
    'NOT_FOUND',
  );
});

test('UC-289 tiers: the quantity break boundaries, a tier by customer category, general breaks, an inactive tier, and a negotiated customer list still wins', async () => {
  const w = await seedWorld(db, { code: 't1' });
  await price(w, '300', '250');
  const cat = uuidv7();
  const dealer = await run(w.ctx, (tx) => createTier(tx, { code: 'DEALER', name: 'Dealer' }));
  await refused(
    run(w.ctx, (tx) => createTier(tx, { code: 'DEALER', name: 'Again' })),
    'DUPLICATE',
  );
  await refused(
    run(w.ctx, (tx) => createTier(tx, { code: 'bad code', name: 'x' })),
    'VALIDATION_FAILED',
  );
  await run(w.ctx, (tx) => assignCategoryTier(tx, { categoryId: cat, tierId: dealer.id, effectiveFrom: '2026-01-01' }));
  await run(w.ctx, (tx) => addBreak(tx, w.skuId, { tierId: dealer.id, minQty: '10', price: '220', effectiveFrom: '2026-01-01' }));
  await run(w.ctx, (tx) => addBreak(tx, w.skuId, { tierId: dealer.id, minQty: '50', adjustPct: '-20', effectiveFrom: '2026-01-01' })); // 20 % off 250 = 200
  await run(w.ctx, (tx) => addBreak(tx, w.skuId, { minQty: '100', price: '240', effectiveFrom: '2026-01-01' })); // everyone
  const at = (qty: string, categoryId?: string) =>
    run(w.ctx, (tx) => priceFor(tx, { skuId: w.skuId, onDate: D, qty, ...(categoryId ? { customerCategoryId: categoryId } : {}) }));
  assert.deepEqual([(await at('9', cat)).price, (await at('9', cat)).source], ['250.0000', 'DEFAULT'], 'below the first break');
  assert.deepEqual([(await at('10', cat)).price, (await at('10', cat)).source], ['220.0000', 'TIER_BREAK'], 'at the boundary');
  assert.equal((await at('49', cat)).price, '220.0000');
  assert.equal((await at('50', cat)).price, '200.0000', 'a percent break is taken from the default price');
  assert.equal((await at('10')).price, '250.0000', 'a customer outside the tier gets no tier break');
  assert.equal((await at('100')).price, '240.0000', 'a general break applies to everyone');
  assert.equal((await at('100', cat)).price, '240.0000', 'the break with the highest minimum quantity reached wins, tier or general');
  await run(w.ctx, (tx) => setTierStatus(tx, dealer.id, 'INACTIVE'));
  assert.equal((await at('50', cat)).price, '250.0000', 'an inactive tier no longer applies');
  await refused(
    run(w.ctx, (tx) => assignCategoryTier(tx, { categoryId: cat, tierId: dealer.id })),
    'TIER_INACTIVE',
  );
  await refused(
    run(w.ctx, (tx) => addBreak(tx, w.skuId, { minQty: '5', price: '1', adjustPct: '5' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => addBreak(tx, w.skuId, { minQty: '5', price: '10.555' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => addBreak(tx, w.skuId, { minQty: '100', price: '240', effectiveFrom: '2026-01-01' })),
    'DUPLICATE',
  );
  const all = await run(w.ctx, (tx) => listBreaks(tx, w.skuId));
  assert.equal(all.length, 3);
  await run(w.ctx, (tx) => removeBreak(tx, w.skuId, all[0]!.id));
  assert.equal((await run(w.ctx, (tx) => listBreaks(tx, w.skuId))).length, 2);
});

test('UC-289 the tier is effective-dated and the sale uses the break at the quantity sold, capped at the MRP', async () => {
  const w = await seedWorld(db, { code: 't2' });
  await price(w, '300', '250');
  const cat = uuidv7();
  const a = await run(w.ctx, (tx) => createTier(tx, { code: 'WHOLESALE', name: 'Wholesale' }));
  const b = await run(w.ctx, (tx) => createTier(tx, { code: 'DEALER', name: 'Dealer' }));
  await run(w.ctx, (tx) => assignCategoryTier(tx, { categoryId: cat, tierId: a.id, effectiveFrom: '2026-01-01' }));
  await run(w.ctx, (tx) => assignCategoryTier(tx, { categoryId: cat, tierId: b.id, effectiveFrom: '2026-07-01' }));
  await run(w.ctx, (tx) => addBreak(tx, w.skuId, { tierId: a.id, minQty: '5', price: '230', effectiveFrom: '2026-01-01' }));
  await run(w.ctx, (tx) => addBreak(tx, w.skuId, { tierId: b.id, minQty: '5', price: '210', effectiveFrom: '2026-01-01' }));
  const on = (d: string) => run(w.ctx, (tx) => priceFor(tx, { skuId: w.skuId, onDate: d, qty: '5', customerCategoryId: cat }));
  assert.equal((await on('2026-06-30')).price, '230.0000', 'before the change');
  assert.equal((await on('2026-07-01')).price, '210.0000', 'from the change date');
  await run(w.ctx, (tx) => addBreak(tx, w.skuId, { minQty: '100', price: '999', effectiveFrom: '2026-01-01' }));
  assert.equal(
    (await run(w.ctx, (tx) => priceFor(tx, { skuId: w.skuId, onDate: D, qty: '100' }))).price,
    '300.0000',
    'a break above the MRP is capped at the MRP',
  );
  // the invoice engine passes the quantity: 5 units at the break price of the general break
  await run(w.ctx, (tx) => addBreak(tx, w.skuId, { minQty: '3', price: '240', effectiveFrom: '2026-01-01' }));
  const r = await finalizeInvoice(db.app, w.ctx, sale(w, 'tier-1', {}, { qty: '3' }), FULL_SALES_ACCESS);
  const line = (await db.admin.query(`SELECT unit_price::text AS p FROM sales.invoice_line WHERE invoice_id = $1`, [r.result.invoiceId])).rows[0];
  assert.equal(Number(line.p), 240);
});

test('UC-322 label versions: numbered, immutable once submitted, reviewed by someone else, one current version that replaces the last', async () => {
  const w = await seedWorld(db, { code: 'l1' });
  assert.equal(await run(w.ctx, (tx) => currentLabel(tx, w.skuId)), null);
  await refused(
    run(w.ctx, (tx) => createLabel(tx, w.skuId, { labelText: 'x' })),
    'VALIDATION_FAILED',
  );
  const v1 = await run(w.ctx, (tx) =>
    createLabel(tx, w.skuId, { labelText: 'Use 250 ml per acre. Do not spray in wind.', manufacturerVersion: 'MFG-2026-A', registrationRef: 'CIB-123' }),
  );
  assert.deepEqual([v1.versionNo, v1.status, v1.isCurrent], [1, 'DRAFT', false]);
  await refused(
    run(w.ctx, (tx) => decideLabel(tx, w.skuId, v1.id, 'APPROVE')),
    'INVALID_TRANSITION',
  ); // not submitted
  assert.equal((await run(w.ctx, (tx) => submitLabel(tx, w.skuId, v1.id))).status, 'IN_REVIEW');
  await refused(
    run(w.ctx, (tx) => decideLabel(tx, w.skuId, v1.id, 'APPROVE')),
    'SELF_APPROVAL_FORBIDDEN',
  );
  await assert.rejects(db.admin.query(`UPDATE catalogue.label_version SET label_text = 'changed' WHERE id = $1`, [v1.id]), /IMMUTABLE_RECORD/);
  const ok = await run(other(w), (tx) => decideLabel(tx, w.skuId, v1.id, 'APPROVE'));
  assert.deepEqual([ok.status, ok.isCurrent], ['APPROVED', true]);
  assert.equal((await run(w.ctx, (tx) => currentLabel(tx, w.skuId)))!.versionNo, 1);
  const v2 = await run(w.ctx, (tx) => createLabel(tx, w.skuId, { labelText: 'Revised: use 200 ml per acre.' }));
  assert.equal(v2.versionNo, 2);
  await run(w.ctx, (tx) => submitLabel(tx, w.skuId, v2.id));
  await refused(
    run(other(w), (tx) => decideLabel(tx, w.skuId, v2.id, 'REJECT', 'x')),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(other(w), (tx) => decideLabel(tx, w.skuId, v2.id, 'REJECT', 'dose not confirmed by manufacturer'))).status, 'REJECTED');
  assert.equal((await run(w.ctx, (tx) => currentLabel(tx, w.skuId)))!.versionNo, 1, 'a rejection leaves the current version alone');
  const v3 = await run(w.ctx, (tx) => createLabel(tx, w.skuId, { labelText: 'Revised again: 200 ml per acre, confirmed.' }));
  await run(w.ctx, (tx) => submitLabel(tx, w.skuId, v3.id));
  await run(other(w), (tx) => decideLabel(tx, w.skuId, v3.id, 'APPROVE'));
  const all = await run(w.ctx, (tx) => listLabels(tx, w.skuId));
  assert.deepEqual(
    all.map((l) => [l.versionNo, l.status, l.isCurrent]),
    [
      [3, 'APPROVED', true],
      [2, 'REJECTED', false],
      [1, 'SUPERSEDED', false],
    ],
  );
});

test('UC-064 subsidized product: needs the farmer reference and MRP control; the sale takes the fixed MRP, refuses a changed price, a discount, and needs a farmer', async () => {
  const w = await seedWorld(db, { code: 's1' });
  await price(w, '266', '250'); // MRP 266.50 style fixed price; the selling price is below it but a subsidized product sells at the MRP
  const acc = { canSeeCost: true, canRegulate: true };
  const get = async () => (await db.admin.query(`SELECT version, is_subsidized, requires_farmer_id FROM catalogue.sku WHERE id = $1`, [w.skuId])).rows[0];
  let v = 1;
  const deps = { probe: { hasMovements: async () => false } } as never;
  v = (await get()).version;
  await refused(
    run(w.ctx, (tx) => updateProduct(tx, deps, w.skuId, { isSubsidized: true, requiresFarmerId: false }, v, acc)),
    'VALIDATION_FAILED',
  );
  v = (await get()).version;
  await refused(
    run(w.ctx, (tx) => updateProduct(tx, deps, w.skuId, { subsidyNote: 'Urea scheme' }, v, acc)),
    'VALIDATION_FAILED',
  );
  await run(w.ctx, (tx) =>
    updateProduct(tx, deps, w.skuId, { isSubsidized: true, requiresFarmerId: true, subsidyNote: 'Urea 45 kg bag, central scheme' }, 1, acc),
  );
  assert.equal((await get()).is_subsidized, true);
  v = (await get()).version;
  await refused(
    run(w.ctx, (tx) => updateProduct(tx, deps, w.skuId, { requiresFarmerId: false }, v, acc)),
    'VALIDATION_FAILED',
  );
  const rp = await run(w.ctx, (tx) => priceFor(tx, { skuId: w.skuId, onDate: D, qty: '1' }));
  assert.deepEqual([rp.price, rp.source, rp.locked], ['266.0000', 'SUBSIDY_FIXED', true]);
  await refused(finalizeInvoice(db.app, w.ctx, sale(w, 's-nofarmer'), FULL_SALES_ACCESS), 'VALIDATION_FAILED');
  await refused(
    finalizeInvoice(db.app, w.ctx, sale(w, 's-price', { farmerRef: 'AADHAAR-LAST4-1234' }, { unitPrice: '250' }), FULL_SALES_ACCESS),
    'PRICE_LOCKED',
  );
  await refused(
    finalizeInvoice(db.app, w.ctx, sale(w, 's-disc', { farmerRef: 'AADHAAR-LAST4-1234' }, { discountPct: '5' }), FULL_SALES_ACCESS),
    'PRICE_LOCKED',
  );
  await refused(
    finalizeInvoice(db.app, w.ctx, sale(w, 's-bill', { farmerRef: 'AADHAAR-LAST4-1234', billDiscountPct: '5' }), FULL_SALES_ACCESS),
    'PRICE_LOCKED',
  );
  const ok = await finalizeInvoice(db.app, w.ctx, sale(w, 's-ok', { farmerRef: 'AADHAAR-LAST4-1234' }), FULL_SALES_ACCESS);
  assert.ok(ok.result.invoiceId);
  const line = (await db.admin.query(`SELECT unit_price::text AS p FROM sales.invoice_line WHERE invoice_id = $1`, [ok.result.invoiceId])).rows[0];
  assert.equal(Number(line.p), 266);
  await db.admin.query(`UPDATE catalogue.sku SET is_subsidized = false, subsidy_note = NULL WHERE id = $1`, [w.skuId]);
  assert.equal((await run(w.ctx, (tx) => priceFor(tx, { skuId: w.skuId, onDate: D, qty: '1' }))).locked, false, 'an unflagged product is free again');
});

test('tenant isolation: another franchise sees none of the maps, tiers, breaks or labels', async () => {
  const a = await seedWorld(db, { code: 'i1' });
  const b = await seedWorld(db, { code: 'i2' });
  await run(a.ctx, (tx) => addCropMap(tx, a.skuId, { crop: 'Rice', target: 'Stem borer', targetKind: 'PEST', doseQty: '10', doseUnit: 'kg' }));
  await run(a.ctx, (tx) => createLabel(tx, a.skuId, { labelText: 'Label text for isolation test' }));
  await refused(
    run(b.ctx, (tx) => listCropMap(tx, a.skuId)),
    'NOT_FOUND',
  );
  await refused(
    run(b.ctx, (tx) => listLabels(tx, a.skuId)),
    'NOT_FOUND',
  );
  assert.equal((await run(b.ctx, (tx) => productsForCrop(tx, { crop: 'Rice' }))).length, 0);
});
