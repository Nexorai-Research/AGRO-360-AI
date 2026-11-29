import { DomainError, dec, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { parseDeactivate, parseGroup, parseProductCreate, parseProductPatch, REGULATED_FIELDS } from '../domain/catalogue.ts';
import type { ProductInput } from '../domain/catalogue.ts';
import { categoryDefaults } from './categories.ts';
import { audit, businessToday, emit, fieldError, ilike, lockCatalogue, nextCounter, notFound, staleVersion } from './common.ts';
import type { Access, CatalogueDeps } from './common.ts';
import { assertNoBannedIngredient, changePrice, getComposition, listBarcodes, listUnits, setTaxMapping, writeBarcode, writeComposition } from './parts.ts';
import { asText, countedSkus, loadSku, writeHistory } from './sku-core.ts';
import type { HistoryChange, SkuRow } from './sku-core.ts';

// UC-047 create, UC-048 edit with history, UC-049 deactivate/archive, UC-052/054/055/056/063 attributes. A SKU is one sellable/stockable pack; its identity (code) never
// changes and it is never deleted. Cost fields are visible only with inventory.value.view; regulated flags are written only with product.regulated.

export interface ProductView {
  id: string;
  code: string;
  name: string;
  localName: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  categoryId: string | null;
  categoryName: string | null;
  brandId: string | null;
  brandName: string | null;
  manufacturerId: string | null;
  manufacturerName: string | null;
  groupId: string | null;
  baseUomId: string;
  baseUomCode: string;
  packSize: string | null;
  packUomId: string | null;
  packUomCode: string | null;
  batchTracked: boolean;
  expiryTracked: boolean;
  shelfLifeMonths: number | null;
  reorderLevel: string | null;
  sellable: boolean;
  purchasable: boolean;
  mrpControlled: boolean;
  regulatedType: string;
  requiresRecommendation: boolean;
  requiresFarmerId: boolean;
  maxQtyPerCustomerDay: string | null;
  isSubsidized: boolean;
  subsidyNote: string | null;
  saleBlocked: boolean;
  banned: boolean;
  grade: string | null;
  npkN: string | null;
  npkP: string | null;
  npkK: string | null;
  crop: string | null;
  variety: string | null;
  hsnCode: string | null;
  taxCode: string | null;
  mrp: string | null;
  sellingPrice: string | null;
  purchasePrice: string | null;
  priceEffectiveFrom: string | null;
  primaryBarcode: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}

const SELECT = `s.*, c.name AS category_name, b.name AS brand_name, m.name AS manufacturer_name, u.code AS base_uom_code, pu.code AS pack_uom_code,
  p.mrp::text AS cur_mrp, p.selling_price::text AS cur_selling, p.purchase_price::text AS cur_purchase, to_char(p.effective_from, 'YYYY-MM-DD') AS price_from,
  t.hsn_code AS cur_hsn, t.tax_code AS cur_tax,
  (SELECT bc.barcode FROM catalogue.sku_barcode bc WHERE bc.tenant_id = s.tenant_id AND bc.sku_id = s.id AND bc.is_primary) AS primary_barcode`;
const FROM = `catalogue.sku s
  LEFT JOIN catalogue.category c ON c.tenant_id = s.tenant_id AND c.id = s.category_id
  LEFT JOIN catalogue.brand b ON b.tenant_id = s.tenant_id AND b.id = s.brand_id
  LEFT JOIN catalogue.manufacturer m ON m.tenant_id = s.tenant_id AND m.id = s.manufacturer_id
  JOIN catalogue.uom u ON u.tenant_id = s.tenant_id AND u.id = s.base_uom_id
  LEFT JOIN catalogue.uom pu ON pu.tenant_id = s.tenant_id AND pu.id = s.pack_uom_id
  LEFT JOIN LATERAL (SELECT * FROM catalogue.sku_price x WHERE x.tenant_id = s.tenant_id AND x.sku_id = s.id AND x.effective_from <= $1::date ORDER BY x.effective_from DESC, x.created_at DESC LIMIT 1) p ON true
  LEFT JOIN LATERAL (SELECT hsn_code, tax_code FROM catalogue.sku_tax x WHERE x.tenant_id = s.tenant_id AND x.sku_id = s.id AND x.effective_from <= $1::date ORDER BY x.effective_from DESC, x.created_at DESC LIMIT 1) t ON true`;

function toView(r: Record<string, unknown>, access: Access): ProductView {
  return {
    id: r.id as string,
    code: r.code as string,
    name: r.name as string,
    localName: r.local_name as string | null,
    status: r.status as ProductView['status'],
    categoryId: r.category_id as string | null,
    categoryName: r.category_name as string | null,
    brandId: r.brand_id as string | null,
    brandName: r.brand_name as string | null,
    manufacturerId: r.manufacturer_id as string | null,
    manufacturerName: r.manufacturer_name as string | null,
    groupId: r.group_id as string | null,
    baseUomId: r.base_uom_id as string,
    baseUomCode: r.base_uom_code as string,
    packSize: r.pack_size as string | null,
    packUomId: r.pack_uom_id as string | null,
    packUomCode: r.pack_uom_code as string | null,
    batchTracked: r.batch_tracked as boolean,
    expiryTracked: r.expiry_tracked as boolean,
    shelfLifeMonths: r.shelf_life_months as number | null,
    reorderLevel: r.reorder_level as string | null,
    sellable: r.sellable as boolean,
    purchasable: r.purchasable as boolean,
    mrpControlled: r.mrp_controlled as boolean,
    regulatedType: r.regulated_type as string,
    requiresRecommendation: r.requires_recommendation as boolean,
    requiresFarmerId: r.requires_farmer_id as boolean,
    maxQtyPerCustomerDay: r.max_qty_per_customer_day as string | null,
    isSubsidized: r.is_subsidized as boolean,
    subsidyNote: r.subsidy_note as string | null,
    saleBlocked: r.sale_blocked as boolean,
    banned: r.banned as boolean,
    grade: r.grade as string | null,
    npkN: r.npk_n as string | null,
    npkP: r.npk_p as string | null,
    npkK: r.npk_k as string | null,
    crop: r.crop as string | null,
    variety: r.variety as string | null,
    hsnCode: r.cur_hsn as string | null,
    taxCode: r.cur_tax as string | null,
    mrp: r.cur_mrp as string | null,
    sellingPrice: r.cur_selling as string | null,
    purchasePrice: access.canSeeCost ? (r.cur_purchase as string | null) : null,
    priceEffectiveFrom: r.price_from as string | null,
    primaryBarcode: r.primary_barcode as string | null,
    version: r.version as number,
    createdAt: new Date(r.created_at as string).toISOString(),
    updatedAt: new Date(r.updated_at as string).toISOString(),
  };
}

export interface ProductFilter {
  q?: string;
  categoryId?: string;
  brandId?: string;
  groupId?: string;
  status?: string;
  regulatedType?: string;
  ingredient?: string;
  missingHsn?: boolean;
  sellable?: boolean;
  /** 'newest' lists the most recently created products first; the default is by name. */
  sort?: 'newest';
  limit?: number;
  offset?: number;
}
/** Builds the WHERE of ProductSearch. Shared by the list and the export so both always select the same rows. */
export function productWhere(f: ProductFilter, params: unknown[]): string {
  const w: string[] = [];
  const p = (v: unknown): string => {
    params.push(v);
    return `$${params.length}`;
  };
  if (f.status === 'ALL') w.push('true');
  else if (f.status) w.push(`s.status = ${p(f.status)}`);
  else w.push(`s.status <> 'ARCHIVED'`);
  if (f.q) {
    const q = p(ilike(f.q));
    w.push(
      `(s.code ILIKE ${q} OR s.name ILIKE ${q} OR s.local_name ILIKE ${q} OR EXISTS (SELECT 1 FROM catalogue.sku_barcode bx WHERE bx.tenant_id = s.tenant_id AND bx.sku_id = s.id AND bx.barcode ILIKE ${q}))`,
    );
  }
  if (f.categoryId)
    w.push(
      `s.category_id IN (WITH RECURSIVE cats(id) AS (SELECT id FROM catalogue.category WHERE id = ${p(f.categoryId)} UNION ALL SELECT k.id FROM catalogue.category k JOIN cats ON k.parent_id = cats.id) SELECT id FROM cats)`,
    );
  if (f.brandId) w.push(`s.brand_id = ${p(f.brandId)}`);
  if (f.groupId) w.push(`s.group_id = ${p(f.groupId)}`);
  if (f.regulatedType) w.push(`s.regulated_type = ${p(f.regulatedType)}`);
  if (f.sellable) w.push(`s.sellable AND s.status = 'ACTIVE'`);
  if (f.missingHsn) w.push(`(t.hsn_code IS NULL AND t.tax_code IS NULL)`);
  if (f.ingredient)
    w.push(
      `EXISTS (SELECT 1 FROM catalogue.sku_composition sc JOIN catalogue.ingredient ig ON ig.tenant_id = sc.tenant_id AND ig.id = sc.ingredient_id WHERE sc.tenant_id = s.tenant_id AND sc.sku_id = s.id AND ig.name ILIKE ${p(ilike(f.ingredient))})`,
    );
  return w.join(' AND ');
}

/** ProductSearch (read model): name, local name, code or barcode; filters by category tree, brand, group, status, regulated type, active ingredient, missing HSN. */
export async function listProducts(tx: Tx, f: ProductFilter, access: Access): Promise<{ items: ProductView[]; total: number }> {
  const today = await businessToday(tx);
  const params: unknown[] = [today];
  const where = productWhere(f, params);
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${FROM} WHERE ${where}`, params)).rows[0]!.n);
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const r = await tx.query(
    `SELECT ${SELECT} FROM ${FROM} WHERE ${where} ORDER BY ${f.sort === 'newest' ? 's.created_at DESC, s.id DESC' : 'lower(s.name), s.code'} LIMIT ${limit} OFFSET ${Math.max(f.offset ?? 0, 0)}`,
    params,
  );
  return { items: r.rows.map((x) => toView(x, access)), total };
}
/** Every product matching the filter, for export and import comparison. Stops at `max + 1` rows so the caller can tell "too many" without loading everything. */
export async function listAllProducts(tx: Tx, f: ProductFilter, access: Access, max: number): Promise<ProductView[]> {
  const today = await businessToday(tx);
  const params: unknown[] = [today];
  const where = productWhere(f, params);
  const r = await tx.query(`SELECT ${SELECT} FROM ${FROM} WHERE ${where} ORDER BY lower(s.name), s.code LIMIT ${max + 1}`, params);
  return r.rows.map((x) => toView(x, access));
}
export async function getProduct(tx: Tx, id: string, access: Access, onDate?: string): Promise<ProductView> {
  const r = await tx.query(`SELECT ${SELECT} FROM ${FROM} WHERE s.id = $2`, [onDate ?? (await businessToday(tx)), id]);
  if (!r.rows[0]) throw notFound('product');
  return toView(r.rows[0], access);
}
/** Full product page: the row plus units, barcodes and composition. */
export async function getProductDetail(tx: Tx, id: string, access: Access) {
  const product = await getProduct(tx, id, access);
  return { ...product, units: await listUnits(tx, id), barcodes: await listBarcodes(tx, id), composition: await getComposition(tx, id) };
}

// ---- helpers --------------------------------------------------------------------------------------------------------------------------------
async function assertRefs(
  tx: Tx,
  p: { brandId?: string | null; manufacturerId?: string | null; baseUomId?: string; packUomId?: string | null },
): Promise<void> {
  if (p.brandId) {
    const b = await tx.query<{ status: string }>(`SELECT status FROM catalogue.brand WHERE id = $1`, [p.brandId]);
    if (!b.rows[0]) throw fieldError('brandId', 'brand not found');
    if (b.rows[0].status !== 'ACTIVE') throw fieldError('brandId', 'brand is inactive');
  }
  if (p.manufacturerId) {
    const m = await tx.query(`SELECT 1 FROM catalogue.manufacturer WHERE id = $1`, [p.manufacturerId]);
    if (!m.rowCount) throw fieldError('manufacturerId', 'manufacturer not found');
  }
  for (const [field, id] of [
    ['baseUomId', p.baseUomId],
    ['packUomId', p.packUomId],
  ] as const) {
    if (!id) continue;
    const u = await tx.query<{ active: boolean }>(`SELECT active FROM catalogue.uom WHERE id = $1`, [id]);
    if (!u.rows[0]) throw fieldError(field, 'unit not found');
    if (!u.rows[0].active) throw fieldError(field, 'unit is switched off');
  }
}
async function duplicates(tx: Tx, p: { name: string; brandId: string | null; packSize: string | null; packUomId: string | null }, exceptId?: string) {
  const r = await tx.query<{ id: string; code: string; name: string }>(
    `SELECT id, code, name FROM catalogue.sku WHERE lower(name) = lower($1) AND brand_id IS NOT DISTINCT FROM $2 AND pack_size IS NOT DISTINCT FROM $3::numeric AND pack_uom_id IS NOT DISTINCT FROM $4
        AND status <> 'ARCHIVED' AND ($5::uuid IS NULL OR id <> $5) LIMIT 5`,
    [p.name, p.brandId, p.packSize, p.packUomId, exceptId ?? null],
  );
  return r.rows;
}
async function assertGroupPackFree(tx: Tx, groupId: string | null, packSize: string | null, packUomId: string | null, exceptId?: string): Promise<void> {
  if (!groupId || !packSize || !packUomId) return;
  const r = await tx.query(
    `SELECT 1 FROM catalogue.sku WHERE group_id = $1 AND pack_size = $2::numeric AND pack_uom_id = $3 AND status <> 'ARCHIVED' AND ($4::uuid IS NULL OR id <> $4)`,
    [groupId, packSize, packUomId, exceptId ?? null],
  );
  if (r.rowCount) throw fieldError('packSize', 'this group already has a variant with this pack size and unit', 'DUPLICATE');
}
async function newCode(tx: Tx, requested: string | undefined): Promise<string> {
  if (requested) {
    if ((await tx.query(`SELECT 1 FROM catalogue.sku WHERE lower(code) = lower($1)`, [requested])).rowCount)
      throw fieldError('code', 'this SKU code is already used (codes are never reused)', 'DUPLICATE');
    return requested;
  }
  for (;;) {
    const code = `SKU-${String(await nextCounter(tx, 'SKU_CODE')).padStart(6, '0')}`;
    if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE lower(code) = lower($1)`, [code])).rowCount) return code;
  }
}
const hasRegulatedKey = (body: unknown): boolean => typeof body === 'object' && body !== null && REGULATED_FIELDS.some((k) => k in (body as object));
function needRegulate(body: unknown, access: Access): void {
  if (hasRegulatedKey(body) && !access.canRegulate) throw new DomainError('FORBIDDEN', 'regulated and restricted flags need the product.regulated permission');
}

// ---- create (UC-047, UC-052 variants) -----------------------------------------------------------------------------------------------------
export async function createProduct(tx: Tx, deps: CatalogueDeps, body: unknown, access: Access, o: { variantOfGroup?: string } = {}): Promise<ProductView> {
  needRegulate(body, access);
  const input: ProductInput = parseProductCreate(body, o.variantOfGroup ? { variant: true } : {});
  let groupId = input.groupId ?? null;
  if (o.variantOfGroup) {
    groupId = o.variantOfGroup;
    const g = (await tx.query(`SELECT * FROM catalogue.product_group WHERE id = $1`, [groupId])).rows[0];
    if (!g) throw notFound('product group');
    if (g.status !== 'ACTIVE') throw new DomainError('INVALID_STATE', 'the product group is inactive');
    input.categoryId ??= g.category_id ?? undefined;
    if (input.brandId === undefined) input.brandId = g.brand_id;
    if (input.manufacturerId === undefined) input.manufacturerId = g.manufacturer_id;
    if (input.localName === undefined) input.localName = g.local_name;
    if (!input.baseUomId) {
      const sib = await tx.query<{ base_uom_id: string }>(`SELECT base_uom_id FROM catalogue.sku WHERE group_id = $1 ORDER BY created_at LIMIT 1`, [groupId]);
      if (!sib.rows[0]) throw fieldError('baseUomId', 'is required for the first variant of a group');
      input.baseUomId = sib.rows[0].base_uom_id;
    }
    if (!input.categoryId) throw fieldError('categoryId', 'is required (the group has no category to inherit)');
  } else if (groupId) {
    const g = await tx.query<{ status: string }>(`SELECT status FROM catalogue.product_group WHERE id = $1`, [groupId]);
    if (!g.rows[0]) throw fieldError('groupId', 'product group not found');
  }
  const cat = await categoryDefaults(tx, input.categoryId!);
  await assertRefs(tx, {
    brandId: input.brandId ?? null,
    manufacturerId: input.manufacturerId ?? null,
    baseUomId: input.baseUomId!,
    packUomId: input.packUomId ?? null,
  });
  const packSize = input.packSize ?? null;
  const packUomId = input.packUomId ?? null;

  // category defaults: "Product inherits category defaults on create" (batch, expiry, regulated type, HSN, tax category)
  const batch = input.batchTracked ?? cat.batchRequired;
  const expiry = input.expiryTracked ?? (input.batchTracked === false ? false : cat.expiryRequired);
  if (expiry && !batch) throw fieldError('expiryTracked', 'an expiring product must be batch tracked (expiry dates live on batches)');
  const regulated = input.regulatedType ?? cat.regulatedType;
  const hsn = input.hsnCode !== undefined ? input.hsnCode : cat.defaultHsn;
  const taxCode = input.taxCode !== undefined ? input.taxCode : cat.defaultTaxCode;
  const hsnConfirmed = input.hsnCode !== undefined ? input.hsnConfirmed : true; // an HSN taken from the category default was chosen by the franchise

  await lockCatalogue(tx, 'sku');
  await deps.limit.assertCanAdd(tx, await countedSkus(tx));
  const dups = await duplicates(tx, { name: input.name!, brandId: input.brandId ?? null, packSize, packUomId });
  if (dups.length && !input.confirmDuplicate)
    throw new DomainError('DUPLICATE_WARNING', 'a product with the same name, pack size and brand exists; repeat with confirmDuplicate to create it anyway', {
      matches: dups,
    });
  await assertGroupPackFree(tx, groupId, packSize, packUomId);
  const code = await newCode(tx, input.code);

  const id = uuidv7();
  await tx.query(
    `INSERT INTO catalogue.sku (tenant_id, id, code, name, local_name, category_id, brand_id, manufacturer_id, group_id, base_uom_id, pack_size, pack_uom_id, batch_tracked, expiry_tracked,
        shelf_life_months, reorder_level, mrp_controlled, sellable, purchasable, regulated_type, requires_recommendation, requires_farmer_id, max_qty_per_customer_day, sale_blocked, banned,
        grade, npk_n, npk_p, npk_k, crop, variety, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, $27, $28, $29, $30, $31)`,
    [
      id,
      code,
      input.name,
      input.localName ?? null,
      input.categoryId,
      input.brandId ?? null,
      input.manufacturerId ?? null,
      groupId,
      input.baseUomId,
      packSize,
      packUomId,
      batch,
      expiry,
      input.shelfLifeMonths ?? null,
      input.reorderLevel ?? null,
      input.mrpControlled ?? true,
      input.sellable ?? true,
      input.purchasable ?? true,
      regulated,
      input.requiresRecommendation ?? false,
      input.requiresFarmerId ?? false,
      input.maxQtyPerCustomerDay ?? null,
      input.saleBlocked ?? false,
      input.banned ?? false,
      input.grade ?? null,
      input.npkN ?? null,
      input.npkP ?? null,
      input.npkK ?? null,
      input.crop ?? null,
      input.variety ?? null,
      tx.ctx.actorId,
    ],
  );
  const sku = await loadSku(tx, id);
  const effectiveFrom = input.price?.effectiveFrom;
  await changePrice(tx, sku, { ...input.price!, ...(effectiveFrom ? { effectiveFrom } : {}) }, access);
  if (hsn || taxCode) {
    await setTaxMapping(tx, sku, {
      effectiveFrom: effectiveFrom ?? (await businessToday(tx)),
      ...(hsn ? { hsnCode: hsn } : {}),
      ...(taxCode ? { taxCode } : {}),
      ...(hsnConfirmed !== undefined ? { hsnConfirmed } : {}),
    });
  }
  if (input.composition?.length) await writeComposition(tx, sku, input.composition);
  if (input.barcode) await writeBarcode(tx, sku, { barcode: input.barcode });
  else if (input.generateBarcode) await writeBarcode(tx, sku, { generate: true });
  await writeHistory(tx, id, 'CREATE', [{ field: 'code', oldValue: null, newValue: code }]);
  await audit(tx, 'catalogue.product.create', 'catalogue.sku', id, { code, categoryId: input.categoryId });
  await emit(tx, 'catalogue.sku', id, 'ProductCreated', { skuId: id, code, categoryId: input.categoryId });
  return getProduct(tx, id, access);
}

// ---- edit (UC-048) ----------------------------------------------------------------------------------------------------------------------
const COLUMN_OF: Record<string, string> = {
  name: 'name',
  localName: 'local_name',
  categoryId: 'category_id',
  brandId: 'brand_id',
  manufacturerId: 'manufacturer_id',
  baseUomId: 'base_uom_id',
  packSize: 'pack_size',
  packUomId: 'pack_uom_id',
  mrpControlled: 'mrp_controlled',
  reorderLevel: 'reorder_level',
  batchTracked: 'batch_tracked',
  expiryTracked: 'expiry_tracked',
  shelfLifeMonths: 'shelf_life_months',
  sellable: 'sellable',
  purchasable: 'purchasable',
  grade: 'grade',
  npkN: 'npk_n',
  npkP: 'npk_p',
  npkK: 'npk_k',
  crop: 'crop',
  variety: 'variety',
  regulatedType: 'regulated_type',
  requiresRecommendation: 'requires_recommendation',
  requiresFarmerId: 'requires_farmer_id',
  maxQtyPerCustomerDay: 'max_qty_per_customer_day',
  isSubsidized: 'is_subsidized',
  subsidyNote: 'subsidy_note',
  saleBlocked: 'sale_blocked',
  banned: 'banned',
};
const COMPLIANCE_KEYS = new Set<string>(REGULATED_FIELDS);
const TRACKING_KEYS = ['batchTracked', 'expiryTracked', 'shelfLifeMonths'] as const;
const sameValue = (a: unknown, b: unknown): boolean => {
  if ((a ?? null) === null || (b ?? null) === null) return (a ?? null) === (b ?? null);
  if (typeof a === 'string' && typeof b === 'string' && /^-?\d+(\.\d+)?$/.test(a) && /^-?\d+(\.\d+)?$/.test(b)) return dec(a) === dec(b);
  return a === b;
};

export async function updateProduct(tx: Tx, deps: CatalogueDeps, id: string, body: unknown, expectedVersion: number, access: Access): Promise<ProductView> {
  needRegulate(body, access);
  const patch = parseProductPatch(body);
  const sku = await loadSku(tx, id, true);
  if (sku.version !== expectedVersion) throw staleVersion(sku.version);
  if (sku.status === 'ARCHIVED') throw new DomainError('PRODUCT_INACTIVE', 'an archived product cannot be edited; reactivate it first');

  const changes: { key: string; col: string; oldV: unknown; newV: unknown }[] = [];
  const row = sku as unknown as Record<string, unknown>;
  for (const [key, col] of Object.entries(COLUMN_OF)) {
    const v = (patch as Record<string, unknown>)[key];
    if (v === undefined) continue;
    if (!sameValue(row[col], v)) changes.push({ key, col, oldV: row[col], newV: v });
  }
  const touched = (k: string): boolean => changes.some((c) => c.key === k);
  const next = (k: keyof SkuRow, key: string): unknown => (touched(key) ? changes.find((c) => c.key === key)!.newV : sku[k]);

  // D2901 rule 6: base unit and tracking flags freeze at the first stock movement (the stricter of D2901 and UC-055; recorded as M04-OD-05).
  if (changes.length && (touched('baseUomId') || TRACKING_KEYS.some(touched)) && (await deps.probe.hasMovements(tx, id))) {
    if (touched('baseUomId')) throw new DomainError('UNIT_LOCKED', 'the base unit cannot change after stock movements exist; stock is stored in the base unit');
    throw new DomainError('TRACKING_LOCKED', 'batch/expiry tracking cannot change after stock movements exist');
  }
  if (touched('baseUomId')) {
    await assertRefs(tx, { baseUomId: patch.baseUomId! });
    const clash = await tx.query(`SELECT 1 FROM catalogue.sku_uom WHERE sku_id = $1 AND uom_id = $2 AND valid_to IS NULL`, [id, patch.baseUomId]);
    if (clash.rowCount) throw fieldError('baseUomId', 'this unit is currently an alternate unit of the product; remove that conversion first');
  }
  if (touched('categoryId')) await categoryDefaults(tx, patch.categoryId!);
  if (touched('brandId') || touched('manufacturerId') || touched('packUomId'))
    await assertRefs(tx, { brandId: patch.brandId ?? null, manufacturerId: patch.manufacturerId ?? null, packUomId: patch.packUomId ?? null });
  const nPack = next('pack_size', 'packSize') as string | null;
  const nPackUom = next('pack_uom_id', 'packUomId') as string | null;
  if ((nPack === null) !== (nPackUom === null)) throw fieldError('packSize', 'pack size and pack unit are given together');
  const nBatch = next('batch_tracked', 'batchTracked') as boolean;
  const nExpiry = next('expiry_tracked', 'expiryTracked') as boolean;
  if (nExpiry && !nBatch) throw fieldError('expiryTracked', 'an expiring product must be batch tracked (expiry dates live on batches)');
  if (touched('name') || touched('brandId') || touched('packSize') || touched('packUomId')) {
    const dups = await duplicates(
      tx,
      { name: next('name', 'name') as string, brandId: next('brand_id', 'brandId') as string | null, packSize: nPack, packUomId: nPackUom },
      id,
    );
    if (dups.length && !patch.confirmDuplicate)
      throw new DomainError('DUPLICATE_WARNING', 'a product with the same name, pack size and brand exists; repeat with confirmDuplicate to save anyway', {
        matches: dups,
      });
  }
  if (touched('packSize') || touched('packUomId')) await assertGroupPackFree(tx, sku.group_id, nPack, nPackUom, id);
  if (touched('mrpControlled') && patch.mrpControlled === true) {
    const cur = await tx.query<{ mrp: string | null; selling_price: string }>(
      `SELECT mrp::text, selling_price::text FROM catalogue.sku_price WHERE sku_id = $1 AND effective_from <= (now() AT TIME ZONE 'Asia/Kolkata')::date ORDER BY effective_from DESC, created_at DESC LIMIT 1`,
      [id],
    );
    const c = cur.rows[0];
    if (c && (c.mrp === null || dec(c.selling_price) > dec(c.mrp)))
      throw fieldError('mrpControlled', 'the current price has no MRP or is above it; fix the price first', 'PRICE_ABOVE_MRP');
  }
  // UC-064: a subsidized product sells at its fixed MRP and only against a farmer reference
  if (touched('isSubsidized') || touched('requiresFarmerId') || touched('mrpControlled') || touched('subsidyNote')) {
    const subsidized = next('is_subsidized', 'isSubsidized') as boolean;
    if (subsidized) {
      if (!(next('requires_farmer_id', 'requiresFarmerId') as boolean))
        throw fieldError('requiresFarmerId', 'a subsidized product always needs the farmer identity reference');
      if (!(next('mrp_controlled', 'mrpControlled') as boolean))
        throw fieldError('mrpControlled', 'a subsidized product is sold at its fixed MRP, so it must be MRP controlled');
    } else if (next('subsidy_note', 'subsidyNote') !== null && next('subsidy_note', 'subsidyNote') !== undefined)
      throw fieldError('subsidyNote', 'the subsidy note applies to a subsidized product only');
  }
  const priceChanged = patch.price !== undefined;
  if (changes.length === 0 && !priceChanged) return getProduct(tx, id, access);

  if (changes.length) {
    const sets = changes.map((c, i) => `${c.col} = $${i + 2}`);
    await tx.query(`UPDATE catalogue.sku SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1`, [id, ...changes.map((c) => c.newV)]);
    const toText = (v: unknown): string | null => asText(v);
    const std: HistoryChange[] = changes
      .filter((c) => !COMPLIANCE_KEYS.has(c.key))
      .map((c) => ({ field: c.key, oldValue: toText(c.oldV), newValue: toText(c.newV) }));
    const comp: HistoryChange[] = changes
      .filter((c) => COMPLIANCE_KEYS.has(c.key))
      .map((c) => ({ field: c.key, oldValue: toText(c.oldV), newValue: toText(c.newV) }));
    if (std.length) await writeHistory(tx, id, 'UPDATE', std);
    if (comp.length) await writeHistory(tx, id, 'COMPLIANCE', comp);
  }
  let priceDone = false;
  if (priceChanged) {
    const fresh = await loadSku(tx, id);
    priceDone = await changePrice(tx, fresh, patch.price!, access);
    if (!changes.length && priceDone) await tx.query(`UPDATE catalogue.sku SET version = version + 1, updated_at = now() WHERE id = $1`, [id]);
  }
  const fields = [...changes.map((c) => c.key), ...(priceDone ? ['price'] : [])];
  if (fields.length) {
    await audit(tx, 'catalogue.product.update', 'catalogue.sku', id, { fields });
    await emit(tx, 'catalogue.sku', id, 'ProductChanged', { skuId: id, code: sku.code, fields });
  }
  return getProduct(tx, id, access);
}

// ---- lifecycle (UC-049) -----------------------------------------------------------------------------------------------------------------
export type StatusAction = 'deactivate' | 'activate' | 'archive';
/**
 * Deactivate: ACTIVE -> INACTIVE (hidden from POS and purchase search, kept in reports). Archive: ACTIVE/INACTIVE -> ARCHIVED (also frees a plan SKU slot). Activate
 * brings either back. Stock on hand is warned about (listed by branch) and needs `confirmStock`. There is no hard delete: the code is never reused.
 */
export async function changeStatus(tx: Tx, deps: CatalogueDeps, id: string, action: StatusAction, body: unknown, access: Access): Promise<ProductView> {
  const { reason, confirmStock } = parseDeactivate(body);
  const sku = await loadSku(tx, id, true);
  const to = action === 'activate' ? 'ACTIVE' : action === 'deactivate' ? 'INACTIVE' : 'ARCHIVED';
  const allowedFrom: Record<StatusAction, string[]> = { deactivate: ['ACTIVE'], archive: ['ACTIVE', 'INACTIVE'], activate: ['INACTIVE', 'ARCHIVED'] };
  if (!allowedFrom[action].includes(sku.status)) throw new DomainError('INVALID_TRANSITION', `a ${sku.status.toLowerCase()} product cannot be ${action}d`);
  if (action !== 'activate') {
    const stock = await deps.probe.stockByBranch(tx, id);
    if (stock.length && !confirmStock)
      throw new DomainError('STOCK_ON_HAND_WARNING', 'this product has stock on hand; repeat with confirmStock to proceed', { stockByBranch: stock });
  } else {
    await assertNoBannedIngredient(tx, id);
    if (sku.status === 'ARCHIVED') {
      await lockCatalogue(tx, 'sku');
      await deps.limit.assertCanAdd(tx, await countedSkus(tx));
    }
  }
  await tx.query(`UPDATE catalogue.sku SET status = $2, version = version + 1, updated_at = now() WHERE id = $1`, [id, to]);
  await writeHistory(
    tx,
    id,
    action === 'activate' ? 'ACTIVATE' : action === 'deactivate' ? 'DEACTIVATE' : 'ARCHIVE',
    [{ field: 'status', oldValue: sku.status, newValue: to }],
    reason,
  );
  await audit(tx, `catalogue.product.${action}`, 'catalogue.sku', id, { from: sku.status, to });
  await emit(tx, 'catalogue.sku', id, action === 'archive' ? 'ProductArchived' : 'ProductChanged', {
    skuId: id,
    code: sku.code,
    ...(action === 'archive' ? {} : { fields: ['status'] }),
  });
  return getProduct(tx, id, access);
}

// ---- history (UC-048) --------------------------------------------------------------------------------------------------------------------
export interface HistoryView {
  id: string;
  at: string;
  by: string | null;
  action: string;
  field: string;
  oldValue: string | null;
  newValue: string | null;
  reason: string | null;
}
/** Field-level history, newest first. Cost values are masked for readers without inventory.value.view. */
export async function productHistory(
  tx: Tx,
  id: string,
  access: Access,
  o: { limit?: number; offset?: number } = {},
): Promise<{ items: HistoryView[]; total: number }> {
  await loadSku(tx, id);
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM catalogue.sku_history WHERE sku_id = $1`, [id])).rows[0]!.n);
  const r = await tx.query(
    `SELECT id, changed_at, changed_by, action, field, old_value, new_value, sensitive, reason FROM catalogue.sku_history WHERE sku_id = $1 ORDER BY changed_at DESC, id DESC LIMIT $2 OFFSET $3`,
    [id, Math.min(o.limit ?? 100, 500), o.offset ?? 0],
  );
  return {
    total,
    items: r.rows.map((x) => ({
      id: x.id,
      at: new Date(x.changed_at).toISOString(),
      by: x.changed_by,
      action: x.action,
      field: x.field,
      oldValue: x.sensitive && !access.canSeeCost ? '(hidden)' : x.old_value,
      newValue: x.sensitive && !access.canSeeCost ? '(hidden)' : x.new_value,
      reason: x.reason,
    })),
  };
}

// ---- ports for sales, stock and purchase ----------------------------------------------------------------------------------------------------
export interface SellRules {
  skuId: string;
  code: string;
  regulatedType: string;
  requiresFarmerId: boolean;
  requiresRecommendation: boolean;
  maxQtyPerCustomerDay: string | null;
  batchTracked: boolean;
  expiryTracked: boolean;
}
/**
 * UC-049/063 for the sale: every product must be ACTIVE, sellable, not blocked for sale and not banned. Returns the rules the sale service enforces next (licence by regulated
 * type, farmer identity, recommendation capture, daily quantity cap). Refuses the whole sale, naming each product and why.
 */
export async function assertSkusSellable(tx: Tx, skuIds: readonly string[]): Promise<Map<string, SellRules>> {
  const ids = [...new Set(skuIds)];
  const r = await tx.query(
    `SELECT id, code, status, sellable, sale_blocked, banned, regulated_type, requires_farmer_id, requires_recommendation, max_qty_per_customer_day::text AS max_qty, batch_tracked, expiry_tracked
       FROM catalogue.sku WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  const problems: { skuId: string; code: string | null; reason: string }[] = [];
  const out = new Map<string, SellRules>();
  for (const id of ids) {
    const x = r.rows.find((y) => y.id === id);
    if (!x) {
      problems.push({ skuId: id, code: null, reason: 'unknown product' });
      continue;
    }
    const why =
      x.status !== 'ACTIVE'
        ? `is ${String(x.status).toLowerCase()}`
        : !x.sellable
          ? 'is not for sale'
          : x.banned
            ? 'is banned'
            : x.sale_blocked
              ? 'is blocked for sale'
              : null;
    if (why) problems.push({ skuId: id, code: x.code, reason: why });
    out.set(id, {
      skuId: id,
      code: x.code,
      regulatedType: x.regulated_type,
      requiresFarmerId: x.requires_farmer_id,
      requiresRecommendation: x.requires_recommendation,
      maxQtyPerCustomerDay: x.max_qty,
      batchTracked: x.batch_tracked,
      expiryTracked: x.expiry_tracked,
    });
  }
  if (problems.length)
    throw new DomainError('PRODUCT_NOT_SELLABLE', problems.map((p) => `${p.code ?? p.skuId} ${p.reason}`).join('; '), { skuIds: problems.map((p) => p.skuId) });
  return out;
}
export interface Tracking {
  skuId: string;
  code: string;
  name: string;
  status: string;
  purchasable: boolean;
  batchTracked: boolean;
  expiryTracked: boolean;
  shelfLifeMonths: number | null;
}
/** UC-055/056 for receipts: does the product need a batch and an expiry date, and may it be bought now? */
export async function getTracking(tx: Tx, skuId: string): Promise<Tracking> {
  const r = await tx.query(`SELECT id, code, name, status, purchasable, batch_tracked, expiry_tracked, shelf_life_months FROM catalogue.sku WHERE id = $1`, [
    skuId,
  ]);
  const x = r.rows[0];
  if (!x) throw notFound('product');
  return {
    skuId,
    code: x.code,
    name: x.name,
    status: x.status,
    purchasable: x.purchasable,
    batchTracked: x.batch_tracked,
    expiryTracked: x.expiry_tracked,
    shelfLifeMonths: x.shelf_life_months,
  };
}

// ---- product groups (UC-052) ---------------------------------------------------------------------------------------------------------------
export interface GroupView {
  id: string;
  name: string;
  localName: string | null;
  categoryId: string | null;
  brandId: string | null;
  manufacturerId: string | null;
  status: string;
  version: number;
  variantCount: number;
}
const gview = (r: Record<string, unknown>): GroupView => ({
  id: r.id as string,
  name: r.name as string,
  localName: r.local_name as string | null,
  categoryId: r.category_id as string | null,
  brandId: r.brand_id as string | null,
  manufacturerId: r.manufacturer_id as string | null,
  status: r.status as string,
  version: r.version as number,
  variantCount: r.variant_count as number,
});
const GSEL = `g.*, (SELECT count(*) FROM catalogue.sku s WHERE s.tenant_id = g.tenant_id AND s.group_id = g.id AND s.status <> 'ARCHIVED')::int AS variant_count`;
export async function listGroups(tx: Tx, o: { q?: string } = {}): Promise<GroupView[]> {
  const r = await tx.query(`SELECT ${GSEL} FROM catalogue.product_group g WHERE ($1::text IS NULL OR g.name ILIKE $1) ORDER BY lower(g.name) LIMIT 500`, [
    o.q ? ilike(o.q) : null,
  ]);
  return r.rows.map(gview);
}
export async function getGroup(tx: Tx, id: string, access: Access): Promise<GroupView & { variants: ProductView[] }> {
  const r = await tx.query(`SELECT ${GSEL} FROM catalogue.product_group g WHERE g.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('product group');
  const variants = await listProducts(tx, { groupId: id, status: 'ALL', limit: 200 }, access);
  return { ...gview(r.rows[0]), variants: variants.items };
}
export async function createGroup(tx: Tx, body: unknown, access: Access): Promise<GroupView & { variants: ProductView[] }> {
  const input = parseGroup(body, 'create');
  if (input.categoryId) await categoryDefaults(tx, input.categoryId);
  await assertRefs(tx, { brandId: input.brandId ?? null, manufacturerId: input.manufacturerId ?? null });
  if ((await tx.query(`SELECT 1 FROM catalogue.product_group WHERE lower(name) = lower($1)`, [input.name])).rowCount)
    throw fieldError('name', 'a product group with this name exists', 'DUPLICATE');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO catalogue.product_group (tenant_id, id, name, local_name, category_id, brand_id, manufacturer_id, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
    [id, input.name, input.localName ?? null, input.categoryId ?? null, input.brandId ?? null, input.manufacturerId ?? null, tx.ctx.actorId],
  );
  await audit(tx, 'catalogue.group.create', 'catalogue.product_group', id, { name: input.name });
  return getGroup(tx, id, access);
}
export async function updateGroup(
  tx: Tx,
  id: string,
  body: unknown,
  expectedVersion: number,
  access: Access,
): Promise<GroupView & { variants: ProductView[] }> {
  const p = parseGroup(body, 'patch');
  const cur = await getGroup(tx, id, access);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (p.categoryId) await categoryDefaults(tx, p.categoryId);
  await assertRefs(tx, { brandId: p.brandId ?? null, manufacturerId: p.manufacturerId ?? null });
  if (
    p.name !== undefined &&
    p.name.toLowerCase() !== cur.name.toLowerCase() &&
    (await tx.query(`SELECT 1 FROM catalogue.product_group WHERE lower(name) = lower($1)`, [p.name])).rowCount
  )
    throw fieldError('name', 'a product group with this name exists', 'DUPLICATE');
  await tx.query(
    `UPDATE catalogue.product_group SET name = $2, local_name = $3, category_id = $4, brand_id = $5, manufacturer_id = $6, status = $7, version = version + 1, updated_at = now() WHERE id = $1`,
    [
      id,
      p.name ?? cur.name,
      p.localName !== undefined ? p.localName : cur.localName,
      p.categoryId !== undefined ? p.categoryId : cur.categoryId,
      p.brandId !== undefined ? p.brandId : cur.brandId,
      p.manufacturerId !== undefined ? p.manufacturerId : cur.manufacturerId,
      p.status ?? cur.status,
    ],
  );
  await audit(tx, 'catalogue.group.update', 'catalogue.product_group', id, { fields: Object.keys(p) });
  return getGroup(tx, id, access);
}
export const createVariant = (tx: Tx, deps: CatalogueDeps, groupId: string, body: unknown, access: Access): Promise<ProductView> =>
  createProduct(tx, deps, body, access, { variantOfGroup: groupId });

/** UC-340: the facts another module needs to record a product use - name, whether it is a regulated input, and the safety flags the catalogue holds (label data). */
export async function skuBasics(
  tx: Tx,
  id: string,
): Promise<{ id: string; code: string; name: string; regulatedType: string; regulated: boolean; banned: boolean; requiresRecommendation: boolean } | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null;
  const r = (await tx.query(`SELECT id, code, name, regulated_type, banned, requires_recommendation FROM catalogue.sku WHERE id = $1`, [id])).rows[0];
  if (!r) return null;
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    regulatedType: r.regulated_type,
    regulated: r.regulated_type !== 'NONE',
    banned: r.banned,
    requiresRecommendation: r.requires_recommendation,
  };
}

/**
 * The change feed for devices that work offline (UC-419, UC-274): products changed after the position the device holds, oldest first, archived ones included so a device can drop them.
 * The position is the time (as text, with microseconds, because a JavaScript date would round it and the last row would come back for ever) and id of the last row received; an equal time is broken by id, so two rows changed in the same instant are neither skipped nor repeated.
 */
export async function productChanges(
  tx: Tx,
  after: { at: string; id: string } | null,
  limit: number,
  access: Access,
): Promise<{ items: ProductView[]; next: { at: string; id: string } | null; more: boolean }> {
  const today = await businessToday(tx);
  const n = Math.min(Math.max(limit, 1), 500);
  const params: unknown[] = [today];
  let where = 'true';
  if (after) {
    params.push(after.at, after.id);
    where = `(s.updated_at, s.id) > ($2::timestamptz, $3::uuid)`;
  }
  const r = await tx.query(`SELECT ${SELECT}, s.updated_at::text AS cursor_at FROM ${FROM} WHERE ${where} ORDER BY s.updated_at, s.id LIMIT ${n + 1}`, params);
  const rows = r.rows.slice(0, n);
  const last = rows[rows.length - 1] as { cursor_at: string; id: string } | undefined;
  return { items: rows.map((x) => toView(x, access)), next: last ? { at: last.cursor_at, id: last.id } : after, more: r.rows.length > n };
}
