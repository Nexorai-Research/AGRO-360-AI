import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { createTaxRate, mapHsn, orgProvisioner } from '#org';
import {
  addBarcode,
  assertSkusSellable,
  bulkTaxUpdate,
  catalogueProvisioner,
  changeStatus,
  commitImport,
  createBrand,
  createCategory,
  createManufacturer,
  createUom,
  deleteManufacturer,
  deleteUom,
  createGroup,
  createIngredient,
  createPriceList,
  createProduct,
  createVariant,
  deleteCategory,
  exportProductsCsv,
  findByBarcode,
  getProduct,
  getTaxMapping,
  listCategories,
  listProducts,
  listUnits,
  mergeCategory,
  missingHsn,
  priceFor,
  productHistory,
  publishPriceList,
  revisePriceList,
  setAssignments,
  setComposition,
  setPriceItems,
  setUnits,
  taxFor,
  toBaseQuantity,
  updateCategory,
  updateIngredient,
  updateProduct,
  validateImport,
  listUoms,
  listPriceLists,
  getPriceList,
} from '#catalogue';
import type { Access, CatalogueDeps } from '#catalogue';
import { IMPORT_COLUMNS, addDays, toCsv } from '../../modules/catalogue/src/domain/catalogue.ts';
import { toXlsx } from '../../modules/reporting/src/domain/xlsx.ts';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../helpers/platform.ts';

// M04 against real PostgreSQL: category tree, products, history, effective-dated prices and tax, units, barcodes, groups, price lists, import/export, isolation.
let db: TestDb;
const FULL: Access = { canSeeCost: true, canRegulate: true };
const NO_COST: Access = { canSeeCost: false, canRegulate: true };
const state = { moved: false, stock: [] as { branchId: string; branchCode: string; branchName: string; qty: string }[], cap: 1000 };
const deps: CatalogueDeps = {
  probe: { hasMovements: async () => state.moved, stockByBranch: async () => state.stock },
  limit: {
    async assertCanAdd(_tx, n) {
      if (n >= state.cap) throw Object.assign(new Error('PLAN_LIMIT_REACHED'), { code: 'PLAN_LIMIT_REACHED' });
    },
  },
};
interface F {
  id: string;
  ctx: { tenantId: string; actorId: string; correlationId: string };
}
let A: F;
let B: F;
let today: string;
let n = 0;

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `CAT${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements());
  const reg = new ProvisionerRegistry().register(orgProvisioner).register(catalogueProvisioner as never);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  return { id, ctx: { tenantId: id, actorId: uuidv7(), correlationId: 'cat-test' } };
}
const run = <T>(f: F, fn: (tx: Tx) => Promise<T>): Promise<T> => withTenant(db.app, f.ctx, fn);
async function code(p: Promise<unknown>, c: string): Promise<any> {
  try {
    await p;
  } catch (e: any) {
    assert.equal(e.code, c, `expected ${c}, got ${e.code}: ${e.message}`);
    return e;
  }
  assert.fail(`expected ${c}`);
}
const catId = async (f: F, path: string): Promise<string> => {
  const all = await run(f, (tx) => listCategories(tx));
  const byId = new Map(all.map((c) => [c.id, c]));
  const p = (id: string): string => {
    const c = byId.get(id)!;
    return c.parentId ? `${p(c.parentId)} > ${c.name}` : c.name;
  };
  return all.find((c) => p(c.id) === path)!.id;
};
const uomId = async (f: F, c: string): Promise<string> => (await run(f, (tx) => listUoms(tx))).find((u) => u.code === c)!.id;
let straight: string;
let KG: string;
let BAG: string;
let ML: string;
const prod = (over: Record<string, unknown> = {}): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries({
      name: `Prod ${++n}`,
      categoryId: straight,
      baseUomId: KG,
      mrp: '120',
      sellingPrice: '100',
      ...over,
    }).filter(([, v]) => v !== undefined),
  );
const create = (f: F, over: Record<string, unknown> = {}, access = FULL) => run(f, (tx) => createProduct(tx, deps, prod(over), access));

before(async () => {
  db = await createTestDb();
  A = await franchise();
  B = await franchise();
  today = (await db.admin.query(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') d`)).rows[0].d;
  straight = await catId(A, 'Fertilizers > Straight');
  KG = await uomId(A, 'KG');
  BAG = await uomId(A, 'BAG');
  ML = await uomId(A, 'ML');
});
after(async () => {
  await db.drop();
});

test('provisioner: default tree, units, idempotent', async () => {
  const cats = await run(A, (tx) => listCategories(tx));
  assert.ok(cats.some((c) => c.name === 'Crop Protection' && c.level === 1));
  assert.ok(cats.some((c) => c.name === 'Insecticides' && c.level === 2 && c.regulatedType === 'PESTICIDE'));
  const before = cats.length;
  await run(A, (tx) => catalogueProvisioner.run(tx));
  assert.equal((await run(A, (tx) => listCategories(tx))).length, before);
});

test('categories: 4 levels, sibling uniqueness, move, merge, delete refusal', async () => {
  const mk = (name: string, parentId?: string) => run(A, (tx) => createCategory(tx, { name, ...(parentId ? { parentId } : {}) }));
  const l1 = await mk('Tree');
  const l2 = await mk('L2', l1.id);
  const l3 = await mk('L3', l2.id);
  const l4 = await mk('L4', l3.id);
  assert.equal(l4.level, 4);
  await code(mk('L5', l4.id), 'VALIDATION_FAILED');
  await code(mk('tree'), 'DUPLICATE'); // case-insensitive sibling
  const other = await mk('Other');
  // moving L2 (height 2) under Other (level 1) -> levels 2..4 ok
  const moved = await run(A, (tx) => updateCategory(tx, l2.id, { parentId: other.id }, l2.version));
  assert.equal(moved.level, 2);
  assert.equal((await run(A, (tx) => listCategories(tx))).find((c) => c.id === l4.id)!.level, 4);
  await code(
    run(A, (tx) => updateCategory(tx, other.id, { parentId: l4.id }, other.version)),
    'VALIDATION_FAILED',
  ); // under own descendant
  // inherit + merge + delete
  const p = await create(A, { categoryId: l3.id });
  await code(
    run(A, (tx) => deleteCategory(tx, l3.id)),
    'CATEGORY_IN_USE',
  );
  const dst = await mk('Dest');
  const merged = await run(A, (tx) => mergeCategory(tx, l3.id, dst.id));
  assert.equal(merged.status, 'MERGED');
  assert.equal((await run(A, (tx) => getProduct(tx, p.id, FULL))).categoryId, dst.id);
  await run(A, (tx) => deleteCategory(tx, dst.id).catch((e) => e)); // has product: refused, tested above for l3
  const empty = await mk('Empty');
  await run(A, (tx) => deleteCategory(tx, empty.id));
});

test('create: defaults from category, auto code, duplicate warning, MRP rule, SKU limit', async () => {
  const p = await create(A);
  assert.match(p.code, /^SKU-\d{6}$/);
  assert.equal(p.batchTracked, true);
  assert.equal(p.regulatedType, 'FERTILIZER');
  assert.equal(p.sellingPrice, '100.0000');
  const seeds = await catId(A, 'Seeds');
  const s = await create(A, { categoryId: seeds });
  assert.equal(s.expiryTracked, true);
  assert.equal(s.regulatedType, 'SEED');
  await code(create(A, { sellingPrice: '130' }), 'VALIDATION_FAILED'); // above MRP
  await code(create(A, { mrp: undefined }), 'VALIDATION_FAILED'); // controlled item needs MRP
  const nm = await create(A, { mrp: undefined, mrpControlled: false });
  assert.equal(nm.mrp, null);
  const fixed = { name: 'Dup Item', packSize: '50', packUomId: KG };
  await create(A, fixed);
  const e = await code(create(A, fixed), 'DUPLICATE_WARNING');
  assert.equal(e.details.matches.length, 1);
  await create(A, { ...fixed, confirmDuplicate: true });
  await create(A, { code: 'my-code-1' });
  await code(create(A, { code: 'MY-CODE-1' }), 'DUPLICATE');
  state.cap = 0;
  await code(create(A), 'PLAN_LIMIT_REACHED');
  state.cap = 1000;
});

test('SKU code is immutable and a SKU cannot be deleted (database triggers)', async () => {
  const p = await create(A);
  await assert.rejects(db.admin.query(`UPDATE catalogue.sku SET code = 'X-NEW' WHERE id = $1`, [p.id]), /IMMUTABLE_IDENTIFIER/);
  await assert.rejects(db.admin.query(`DELETE FROM catalogue.sku WHERE id = $1`, [p.id]), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`UPDATE catalogue.sku_price SET selling_price = 1 WHERE sku_id = $1`, [p.id]), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`UPDATE catalogue.sku_history SET field = 'x' WHERE sku_id = $1`, [p.id]), /IMMUTABLE_RECORD/);
});

test('edit: history, optimistic lock, effective-dated price, cost masking', async () => {
  const p = await create(A, { purchasePrice: '80' });
  assert.equal(p.purchasePrice, '80.0000');
  assert.equal((await run(A, (tx) => getProduct(tx, p.id, NO_COST))).purchasePrice, null);
  const u = await run(A, (tx) =>
    updateProduct(tx, deps, p.id, { name: 'Renamed', price: { effectiveFrom: addDays(today, 5), sellingPrice: '110', purchasePrice: '85' } }, p.version, FULL),
  );
  assert.equal(u.name, 'Renamed');
  assert.equal(u.sellingPrice, '100.0000'); // new price not yet in force
  assert.equal((await run(A, (tx) => getProduct(tx, p.id, FULL, addDays(today, 5)))).sellingPrice, '110.0000');
  await code(
    run(A, (tx) => updateProduct(tx, deps, p.id, { name: 'Again' }, p.version, FULL)),
    'STALE_VERSION',
  );
  await code(
    run(A, (tx) => updateProduct(tx, deps, p.id, { price: { effectiveFrom: addDays(today, -1), sellingPrice: '90' } }, u.version, FULL)),
    'VALIDATION_FAILED',
  );
  await code(
    run(A, (tx) => updateProduct(tx, deps, p.id, { price: { sellingPrice: '121' } }, u.version, FULL)),
    'PRICE_ABOVE_MRP',
  );
  await code(
    run(A, (tx) => updateProduct(tx, deps, p.id, { price: { purchasePrice: '70' } }, u.version, NO_COST)),
    'FORBIDDEN',
  );
  const h = await run(A, (tx) => productHistory(tx, p.id, FULL));
  assert.ok(h.items.some((x) => x.field === 'name' && x.oldValue?.startsWith('Prod') && x.newValue === 'Renamed'));
  assert.ok(h.items.some((x) => x.field.startsWith('sellingPrice@')));
  const masked = await run(A, (tx) => productHistory(tx, p.id, NO_COST));
  assert.ok(masked.items.filter((x) => x.field.startsWith('purchasePrice')).every((x) => x.newValue === '(hidden)'));
  // base unit frozen after movements
  state.moved = true;
  await code(
    run(A, (tx) => updateProduct(tx, deps, p.id, { baseUomId: BAG }, u.version, FULL)),
    'UNIT_LOCKED',
  );
  await code(
    run(A, (tx) => updateProduct(tx, deps, p.id, { batchTracked: false }, u.version, FULL)),
    'TRACKING_LOCKED',
  );
  state.moved = false;
  // regulated flags need the permission
  await code(
    run(A, (tx) => updateProduct(tx, deps, p.id, { saleBlocked: true }, u.version, { canSeeCost: true, canRegulate: false })),
    'FORBIDDEN',
  );
});

test('status transitions, stock warning, banned ingredient, sellability port', async () => {
  const p = await create(A);
  state.stock = [{ branchId: uuidv7(), branchCode: 'HO', branchName: 'HO', qty: '5' }];
  const w = await code(
    run(A, (tx) => changeStatus(tx, deps, p.id, 'deactivate', {}, FULL)),
    'STOCK_ON_HAND_WARNING',
  );
  assert.equal(w.details.stockByBranch.length, 1);
  const d = await run(A, (tx) => changeStatus(tx, deps, p.id, 'deactivate', { confirmStock: true, reason: 'discontinued' }, FULL));
  assert.equal(d.status, 'INACTIVE');
  state.stock = [];
  await code(
    run(A, (tx) => assertSkusSellable(tx, [p.id])),
    'PRODUCT_NOT_SELLABLE',
  );
  await code(
    run(A, (tx) => changeStatus(tx, deps, p.id, 'deactivate', {}, FULL)),
    'INVALID_TRANSITION',
  );
  const ing = await run(A, (tx) => createIngredient(tx, { name: `Paraquat ${n}`, banned: true, banReason: 'banned by notification' }));
  await run(A, (tx) => setComposition(tx, p.id, { rows: [{ ingredientId: ing.id, percentage: '24', formulation: 'SL' }] })); // inactive: allowed
  const e = await code(
    run(A, (tx) => changeStatus(tx, deps, p.id, 'activate', {}, FULL)),
    'BANNED_INGREDIENT',
  );
  assert.ok(e.details.ingredients[0].startsWith('Paraquat'));
  const q = await create(A);
  await code(
    run(A, (tx) => setComposition(tx, q.id, { rows: [{ ingredientId: ing.id, percentage: '5' }] })),
    'BANNED_INGREDIENT',
  );
  await code(create(A, { composition: [{ ingredientId: ing.id, percentage: '5' }] }), 'BANNED_INGREDIENT');
  const ok = await createIngredient_(A, 'Imidacloprid');
  await run(A, (tx) => setComposition(tx, q.id, { rows: [{ ingredientId: ok, percentage: '17.8', formulation: 'SL' }] }));
  assert.ok((await run(A, (tx) => listProducts(tx, { ingredient: 'imidaclo' }, FULL))).items.some((x) => x.id === q.id));
  const arch = await run(A, (tx) => changeStatus(tx, deps, q.id, 'archive', {}, FULL));
  assert.equal(arch.status, 'ARCHIVED');
  const sale = await create(A, { saleBlocked: true });
  await code(
    run(A, (tx) => assertSkusSellable(tx, [sale.id])),
    'PRODUCT_NOT_SELLABLE',
  );
  const flagged = await run(A, (tx) => updateIngredient(tx, ok, { banned: true, banReason: 'new ban' }, 1));
  assert.equal(flagged.ingredient.banned, true);
});
async function createIngredient_(f: F, name: string): Promise<string> {
  return (await run(f, (tx) => createIngredient(tx, { name }))).id;
}

test('units: 2 bags = 100 kg, precision, versioned factors', async () => {
  const p = await create(A);
  await run(A, (tx) => setUnits(tx, p.id, { units: [{ uomId: BAG, factor: '50' }] }));
  const b = await run(A, (tx) => toBaseQuantity(tx, { skuId: p.id, uomId: BAG, qty: '2' }));
  assert.equal(b.baseQty, '100.000000');
  await code(
    run(A, (tx) => toBaseQuantity(tx, { skuId: p.id, uomId: BAG, qty: '1.5' })),
    'QUANTITY_PRECISION',
  ); // BAG allows 0 decimals
  await code(
    run(A, (tx) => toBaseQuantity(tx, { skuId: p.id, uomId: ML, qty: '1' })),
    'VALIDATION_FAILED',
  ); // not a defined unit
  assert.equal((await run(A, (tx) => toBaseQuantity(tx, { skuId: p.id, uomId: KG, qty: '2.5' }))).baseQty, '2.500000');
  await code(
    run(A, (tx) => toBaseQuantity(tx, { skuId: p.id, uomId: KG, qty: '2.5555' })),
    'QUANTITY_PRECISION',
  ); // KG allows 3
  await run(A, (tx) => setUnits(tx, p.id, { units: [{ uomId: BAG, factor: '45.5' }] }));
  assert.equal((await run(A, (tx) => toBaseQuantity(tx, { skuId: p.id, uomId: BAG, qty: '2' }))).baseQty, '91.000000');
  const hist = (await run(A, (tx) => listUnits(tx, p.id, { history: true }))).filter((u) => u.code === 'BAG');
  assert.equal(hist.length, 2);
  assert.equal(hist.filter((u) => u.validTo === null).length, 1);
  await code(
    run(A, (tx) => setUnits(tx, p.id, { units: [{ uomId: KG, factor: '1' }] })),
    'VALIDATION_FAILED',
  ); // base unit
  await code(
    run(A, (tx) => setUnits(tx, p.id, { units: [{ uomId: BAG, factor: '0' }] })),
    'VALIDATION_FAILED',
  );
  await assert.rejects(db.admin.query(`DELETE FROM catalogue.sku_uom WHERE sku_id = $1`, [p.id]), /IMMUTABLE_RECORD/);
});

test('barcodes: generate unique valid EAN-13, lookup, duplicate refused', async () => {
  const p1 = await create(A);
  const p2 = await create(A);
  const b1 = await run(A, (tx) => addBarcode(tx, p1.id, { generate: true }));
  const b2 = await run(A, (tx) => addBarcode(tx, p2.id, { generate: true }));
  assert.notEqual(b1.barcode, b2.barcode);
  assert.ok(b1.barcode.startsWith('2') && b1.barcode.length === 13 && b1.isPrimary && b1.kind === 'INTERNAL');
  assert.equal((await run(A, (tx) => findByBarcode(tx, b1.barcode)))?.id, p1.id);
  const m = await run(A, (tx) => addBarcode(tx, p1.id, { barcode: '5901234123457', kind: 'EAN13' }));
  assert.equal(m.isPrimary, false);
  await code(
    run(A, (tx) => addBarcode(tx, p2.id, { barcode: '5901234123457' })),
    'DUPLICATE',
  );
  await code(
    run(A, (tx) => addBarcode(tx, p2.id, { barcode: '5901234123458', kind: 'EAN13' })),
    'VALIDATION_FAILED',
  );
  assert.equal(await run(A, (tx) => findByBarcode(tx, '0000000000000')), null);
});

test('tax: HSN library, effective-dated mapping, taxFor by document date, missing HSN, bulk dry-run', async () => {
  await run(A, (tx) => createTaxRate(tx, { code: 'GST18', name: 'GST 18%', kind: 'GST', ratePct: '18', effectiveFrom: '2020-01-01' }));
  await run(A, (tx) => createTaxRate(tx, { code: 'GST18', name: 'GST 18%', kind: 'GST', ratePct: '12', effectiveFrom: '2030-01-01' }));
  const noHsn = await create(A);
  await code(create(A, { hsnCode: '3105' }), 'HSN_NOT_IN_LIBRARY');
  await run(A, (tx) => mapHsn(tx, { hsnCode: '3105', taxCode: 'GST18', effectiveFrom: '2020-01-01' }));
  const p = await create(A, { hsnCode: '3105' });
  assert.equal(p.hsnCode, '3105');
  assert.equal((await run(A, (tx) => taxFor(tx, p.id, '2029-12-31'))).ratePct, '18.00');
  assert.equal((await run(A, (tx) => taxFor(tx, p.id, '2030-01-01'))).ratePct, '12.00');
  await code(
    run(A, (tx) => taxFor(tx, noHsn.id, today)),
    'HSN_MISSING',
  );
  const explicit = await create(A, { hsnCode: '9999', hsnConfirmed: true, taxCode: 'EXEMPT' });
  assert.equal((await run(A, (tx) => taxFor(tx, explicit.id, today))).kind, 'EXEMPT'); // explicit category wins
  assert.ok((await run(A, (tx) => missingHsn(tx))).items.some((x) => x.id === noHsn.id));
  // an HSN alone is not enough: unmapped and without a tax category, a bill refuses the product, so the report must name it
  const unmapped = await create(A, { hsnCode: '9998', hsnConfirmed: true });
  await code(
    run(A, (tx) => taxFor(tx, unmapped.id, today)),
    'HSN_NOT_MAPPED',
  );
  const listed = (await run(A, (tx) => missingHsn(tx))).items.map((x) => x.id);
  assert.ok(listed.includes(unmapped.id));
  assert.ok(!listed.includes(p.id), 'a mapped HSN is enough');
  assert.ok(!listed.includes(explicit.id), 'a tax category is enough');
  const dry = await run(A, (tx) => bulkTaxUpdate(tx, { effectiveFrom: today, skuIds: [noHsn.id], set: { taxCode: 'EXEMPT' }, dryRun: true }));
  assert.deepEqual([dry.matched, dry.changed, dry.dryRun], [1, 1, true]);
  assert.ok((await run(A, (tx) => missingHsn(tx))).items.some((x) => x.id === noHsn.id)); // dry run wrote nothing
  await code(
    run(A, (tx) => bulkTaxUpdate(tx, { skuIds: [noHsn.id], set: { taxCode: 'EXEMPT' } })),
    'VALIDATION_FAILED',
  ); // date mandatory
  const real = await run(A, (tx) => bulkTaxUpdate(tx, { effectiveFrom: today, skuIds: [noHsn.id], set: { taxCode: 'EXEMPT' } }));
  assert.equal(real.changed, 1);
  assert.ok(!(await run(A, (tx) => missingHsn(tx))).items.some((x) => x.id === noHsn.id));
  // a bulk tax update applies from today only: a future date (and, as before, a past date) is refused
  await code(
    run(A, (tx) => bulkTaxUpdate(tx, { effectiveFrom: addDays(today, 30), skuIds: [p.id], set: { hsnCode: '3102', taxCode: null }, hsnConfirmed: true })),
    'VALIDATION_FAILED',
  );
  await code(
    run(A, (tx) => bulkTaxUpdate(tx, { effectiveFrom: addDays(today, -1), skuIds: [p.id], set: { hsnCode: '3102', taxCode: null }, hsnConfirmed: true })),
    'VALIDATION_FAILED',
  );
  const tm = await run(A, (tx) => getTaxMapping(tx, p.id));
  assert.equal(tm.current?.hsnCode, '3105');
  assert.equal(tm.history.length, 1);
});

test('groups and variants: inherit, one pack per group, independent SKUs', async () => {
  const brand = await run(A, (tx) => createBrand(tx, { name: `Brand ${n}`, manufacturer: { name: `Maker ${n}` } }));
  const g = await run(A, (tx) => createGroup(tx, { name: `Group ${n}`, categoryId: straight, brandId: brand.id }, FULL));
  const v = (over: Record<string, unknown>) =>
    run(A, (tx) => createVariant(tx, deps, g.id, { name: `Var ${++n}`, baseUomId: ML, mrp: '120', sellingPrice: '100', ...over }, FULL));
  const v1 = await v({ packSize: '250', packUomId: ML });
  assert.equal(v1.categoryId, straight);
  assert.equal(v1.brandId, brand.id);
  assert.equal(v1.groupId, g.id);
  const v2 = await v({ packSize: '500', packUomId: ML });
  assert.notEqual(v1.id, v2.id);
  await code(v({ packSize: '500', packUomId: ML }), 'DUPLICATE');
  await code(v({}), 'VALIDATION_FAILED'); // variant needs a pack
  assert.equal((await run(A, (tx) => listProducts(tx, { groupId: g.id }, FULL))).total, 2);
});

test('price lists: publish, immutability, revise closes previous, resolution order, MRP cap', async () => {
  const p = await create(A, { mrp: '120', sellingPrice: '100' });
  const cust = uuidv7();
  const cat = uuidv7();
  const mkList = async (codeName: string, kind: string, items: unknown[], asg: { scope: string; refId: string }[]) => {
    const l = await run(A, (tx) => createPriceList(tx, { code: codeName, name: codeName, kind }));
    const withItems = await run(A, (tx) => setPriceItems(tx, l.id, { items }, l.version));
    const withAsg = await run(A, (tx) => setAssignments(tx, l.id, { assignments: asg }, withItems.version));
    return run(A, (tx) => publishPriceList(tx, l.id, { effectiveFrom: today }, withAsg.version));
  };
  const dealer = await mkList(`DEALER${n}`, 'DEALER', [{ skuId: p.id, price: '90' }], [{ scope: 'CUSTOMER', refId: cust }]);
  const retail = await mkList(`RETAIL${n}`, 'RETAIL', [{ skuId: p.id, adjustPct: '10' }], [{ scope: 'CUSTOMER_CATEGORY', refId: cat }]);
  const pf = (o: Record<string, unknown>) => run(A, (tx) => priceFor(tx, { skuId: p.id, ...o }));
  assert.deepEqual(
    [(await pf({ customerId: cust, customerCategoryId: cat })).price, (await pf({ customerId: cust, customerCategoryId: cat })).source],
    ['90.0000', 'CUSTOMER_LIST'],
  );
  assert.deepEqual(
    [(await pf({ customerId: uuidv7(), customerCategoryId: cat })).price, (await pf({ customerId: uuidv7(), customerCategoryId: cat })).source],
    ['110.0000', 'CATEGORY_LIST'],
  );
  assert.deepEqual([(await pf({})).price, (await pf({})).source], ['100.0000', 'DEFAULT']);
  // items of a published list never change (database)
  await assert.rejects(
    db.admin.query(`INSERT INTO catalogue.price_list_item (tenant_id, list_id, sku_id, price) VALUES ($1, $2, $3, 1)`, [A.id, dealer.id, (await create(A)).id]),
    /IMMUTABLE_RECORD/,
  );
  await code(
    run(A, (tx) => setPriceItems(tx, dealer.id, { items: [{ skuId: p.id, price: '80' }] }, dealer.version)),
    'PRICE_LIST_NOT_DRAFT',
  );
  // MRP rule on fixed prices
  const bad = await run(A, (tx) => createPriceList(tx, { code: `BAD${n}`, name: 'Bad', kind: 'SPECIAL' }));
  await code(
    run(A, (tx) => setPriceItems(tx, bad.id, { items: [{ skuId: p.id, price: '121' }] }, bad.version)),
    'PRICE_ABOVE_MRP',
  );
  // revise: rev 2 from +10 days closes rev 1 the day before
  const rev2 = await run(A, (tx) => revisePriceList(tx, dealer.id));
  assert.equal(rev2.revision, 2);
  assert.equal(rev2.status, 'DRAFT');
  const r2 = await run(A, (tx) => setPriceItems(tx, rev2.id, { items: [{ skuId: p.id, price: '85' }] }, rev2.version));
  const pub = await run(A, (tx) => publishPriceList(tx, rev2.id, { effectiveFrom: addDays(today, 10) }, r2.version));
  assert.equal(pub.status, 'PUBLISHED');
  const rev1 = await run(A, (tx) => getPriceList(tx, dealer.id));
  assert.equal(rev1.effectiveTo, addDays(today, 9));
  assert.equal((await pf({ customerId: cust, onDate: addDays(today, 9) })).price, '90.0000');
  const later = await pf({ customerId: cust, onDate: addDays(today, 10) });
  assert.deepEqual([later.price, later.priceListRevision], ['85.0000', 2]);
  assert.equal((await run(A, (tx) => listPriceLists(tx, { code: dealer.code }))).length, 2);
  // cap at MRP: default rises to 115 today, +10% = 126.5 > 120
  const cur = await run(A, (tx) => getProduct(tx, p.id, FULL));
  await run(A, (tx) => updateProduct(tx, deps, p.id, { price: { sellingPrice: '115' } }, cur.version, FULL));
  const capped = await pf({ customerCategoryId: cat });
  assert.deepEqual([capped.price, capped.cappedAtMrp, retail.status], ['120.0000', true, 'PUBLISHED']);
});

test('import: 3 bad rows -> exactly 3 errors; row-wise imports the rest; all-or-nothing refuses; export -> re-import = unchanged', async () => {
  const f = await franchise();
  const header = [...IMPORT_COLUMNS];
  const row = (o: Partial<Record<(typeof IMPORT_COLUMNS)[number], string>>): string[] => header.map((h) => o[h] ?? '');
  const good = (i: number) =>
    row({ code: `IMP-${i}`, name: `Imported ${i}`, category: 'Fertilizers > Straight', baseUnit: 'KG', mrp: '120', sellingPrice: '100', reorderLevel: '5' });
  const csv = toCsv([
    header,
    good(1),
    row({ code: 'IMP-B1', name: 'Bad cat', category: 'No > Such', baseUnit: 'KG', mrp: '10', sellingPrice: '9' }),
    good(2),
    row({ code: 'IMP-B2', name: 'Over MRP', category: 'Fertilizers > Straight', baseUnit: 'KG', mrp: '10', sellingPrice: '11' }),
    good(3),
    row({ code: 'IMP-B3', name: 'Bad unit', category: 'Fertilizers > Straight', baseUnit: 'ZZZ', mrp: '10', sellingPrice: '9' }),
  ]);
  const v = await run(f, (tx) => validateImport(tx, { csv, filename: 't.csv' }, FULL));
  assert.equal(v.totalRows, 6);
  assert.equal(v.errorRows, 3);
  assert.equal(new Set(v.errors.map((e) => e.row)).size, 3);
  assert.deepEqual([...new Set(v.errors.map((e) => e.row))].sort(), [3, 5, 7]);
  await code(
    run(f, (tx) => commitImport(tx, deps, v.jobId, { mode: 'ALL_OR_NOTHING' }, FULL)),
    'VALIDATION_FAILED',
  );
  assert.equal(Number((await db.admin.query(`SELECT count(*) n FROM catalogue.sku WHERE tenant_id = $1 AND code LIKE 'IMP-%'`, [f.id])).rows[0].n), 0);
  const c = await run(f, (tx) => commitImport(tx, deps, v.jobId, { mode: 'ROW_WISE' }, FULL));
  assert.deepEqual([c.result?.created, c.result?.failed, c.status], [3, 0, 'COMMITTED']);
  assert.equal(Number((await db.admin.query(`SELECT count(*) n FROM catalogue.sku WHERE tenant_id = $1 AND code LIKE 'IMP-%'`, [f.id])).rows[0].n), 3);
  await code(
    run(f, (tx) => commitImport(tx, deps, v.jobId, { mode: 'ROW_WISE' }, FULL)),
    'IMPORT_ALREADY_COMMITTED',
  );
  const ex = await run(f, (tx) => exportProductsCsv(tx, {}, FULL));
  assert.equal(ex.rows, 3);
  assert.deepEqual(ex.csv.split('\r\n')[0]!.split(','), header);
  const again = await run(f, (tx) => validateImport(tx, { csv: ex.csv }, FULL));
  assert.deepEqual([again.errorRows, again.updateRows, again.createRows, again.unchangedRows], [0, 0, 0, 3]);
  // changing one price makes exactly one update
  const edited = ex.csv.replace('100.0000', '101.0000').replace('120.0000', '125.0000');
  const upd = await run(f, (tx) => validateImport(tx, { csv: edited }, FULL));
  assert.deepEqual([upd.errorRows, upd.updateRows, upd.unchangedRows], [0, 1, 2]);
  const done = await run(f, (tx) => commitImport(tx, deps, upd.jobId, { mode: 'ALL_OR_NOTHING' }, FULL));
  assert.equal(done.result?.updated, 1);
  await code(
    run(f, (tx) => validateImport(tx, { csv: 'bogus,header\n1,2' }, FULL)),
    'VALIDATION_FAILED',
  );
});

test('import from .xlsx (UC-061): the same rows as the CSV give the same findings; the file is validated like the text; a bad file, both inputs or none are refused', async () => {
  const f = await franchise();
  const header = [...IMPORT_COLUMNS];
  const mk = (o: Record<string, string>): Record<string, string> => Object.fromEntries(header.map((h) => [h, o[h] ?? '']));
  const rows = [
    mk({ code: 'XL-1', name: 'Sheet 1', category: 'Fertilizers > Straight', baseUnit: 'KG', mrp: '120', sellingPrice: '100' }),
    mk({ code: 'XL-B1', name: 'Bad cat', category: 'No > Such', baseUnit: 'KG', mrp: '10', sellingPrice: '9' }),
    mk({ code: 'XL-2', name: 'Sheet 2', category: 'Fertilizers > Straight', baseUnit: 'KG', mrp: '120', sellingPrice: '100' }),
  ];
  const xlsx = toXlsx(
    header.map((h) => ({ key: h, label: h })),
    rows,
  ).toString('base64');
  const v = await run(f, (tx) => validateImport(tx, { xlsx, filename: 'products.xlsx' }, FULL));
  assert.deepEqual([v.totalRows, v.errorRows, v.createRows], [3, 1, 2]);
  assert.deepEqual([...new Set(v.errors.map((e) => e.row))], [3], 'the bad row is reported by its spreadsheet row number');
  const done = await run(f, (tx) => commitImport(tx, deps, v.jobId, { mode: 'ROW_WISE' }, FULL));
  assert.equal(done.result?.created, 2);
  const csv = toCsv([header, ...rows.map((r) => header.map((h) => r[h]!))]);
  const same = await run(f, (tx) => validateImport(tx, { csv }, FULL));
  assert.deepEqual([same.totalRows, same.errorRows], [3, 1], 'the CSV of the same rows reports the same findings');
  await code(
    run(f, (tx) => validateImport(tx, { xlsx, csv }, FULL)),
    'VALIDATION_FAILED',
  );
  await code(
    run(f, (tx) => validateImport(tx, {}, FULL)),
    'VALIDATION_FAILED',
  );
  await code(
    run(f, (tx) => validateImport(tx, { xlsx: Buffer.from('not a workbook').toString('base64') }, FULL)),
    'VALIDATION_FAILED',
  );
});

test('tenant isolation: another franchise sees none of it (RLS)', async () => {
  const p = await create(A);
  await code(
    run(B, (tx) => getProduct(tx, p.id, FULL)),
    'NOT_FOUND',
  );
  assert.equal((await run(B, (tx) => listProducts(tx, { q: p.code }, FULL))).total, 0);
  const own = await run(B, (tx) => listCategories(tx));
  assert.ok(own.every((c) => c.id !== straight));
  assert.equal(Number((await run(B, (tx) => tx.query(`SELECT count(*)::int n FROM catalogue.sku`))).rows[0]!.n), 0);
  await code(
    run(B, (tx) => createProduct(tx, deps, prod(), FULL)),
    'VALIDATION_FAILED',
  ); // A's category id is not visible to B
});

test('owner list fixes: newest product first, newest category first among siblings, unused manufacturer / unit can be deleted', async () => {
  // products: the default order is by name; sort "newest" lists the last created first
  const first = await create(A, { name: 'Aaa newest-order first' });
  const second = await create(A, { name: 'Zzz newest-order second' });
  const byName = await run(A, (tx) => listProducts(tx, { q: 'newest-order' }, FULL));
  assert.deepEqual(
    byName.items.map((x) => x.id),
    [first.id, second.id],
  );
  const newest = await run(A, (tx) => listProducts(tx, { q: 'newest-order', sort: 'newest' }, FULL));
  assert.deepEqual(
    newest.items.map((x) => x.id),
    [second.id, first.id],
  );
  const parent = await run(A, (tx) => createCategory(tx, { name: `Order parent ${++n}` }));
  const olderKid = await run(A, (tx) => createCategory(tx, { name: 'Kid older', parentId: parent.id }));
  const newerKid = await run(A, (tx) => createCategory(tx, { name: 'Kid newer', parentId: parent.id }));
  const tree = await run(A, (tx) => listCategories(tx));
  assert.ok(tree.findIndex((c) => c.id === newerKid.id) < tree.findIndex((c) => c.id === olderKid.id), 'the newer sibling is listed first');
  // manufacturer: refused while a brand uses it, allowed once nothing does
  const brand = await run(A, (tx) => createBrand(tx, { name: `Del brand ${++n}`, manufacturer: { name: `Del maker ${n}` } }));
  await code(
    run(A, (tx) => deleteManufacturer(tx, brand.manufacturerId!)),
    'MANUFACTURER_IN_USE',
  );
  const loose = await run(A, (tx) => createManufacturer(tx, { name: `Loose maker ${++n}` }));
  await run(A, (tx) => deleteManufacturer(tx, loose.id));
  await code(
    run(A, (tx) => deleteManufacturer(tx, loose.id)),
    'NOT_FOUND',
  );
  // unit: refused while a product uses it, allowed once nothing does
  await code(
    run(A, (tx) => deleteUom(tx, KG)),
    'UNIT_LOCKED',
  );
  const spare = await run(A, (tx) => createUom(tx, { code: `ZZ${n}`, name: 'Spare unit' }));
  await run(A, (tx) => deleteUom(tx, spare.id));
  assert.ok(!(await run(A, (tx) => listUoms(tx))).some((u) => u.id === spare.id));
});
