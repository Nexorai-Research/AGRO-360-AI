import { DomainError, UUID_RE } from '#kernel';
import type { Tx } from '#kernel';
import { audit, businessToday, fieldError, notFound } from './common.ts';
import { priceFor } from './pricing.ts';

// UC-290 bundles/kits, UC-318/319/320 attribute sets per regulated type, UC-334 substitution constraints, UC-058 branch price.

const asObj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const only = (b: Record<string, unknown>, keys: string[]): void => {
  for (const k of Object.keys(b)) if (!keys.includes(k)) throw fieldError(k, 'is not an accepted field');
};
const qtyOf = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(v) || Number(v) <= 0) throw fieldError(field, 'must be a number above zero, as text');
  return v;
};
const sku = async (tx: Tx, id: string): Promise<{ id: string; code: string; regulated_type: string }> => {
  const r = UUID_RE.test(id) ? (await tx.query(`SELECT id, code, regulated_type FROM catalogue.sku WHERE id = $1`, [id])).rows[0] : undefined;
  if (!r) throw notFound('product');
  return r as { id: string; code: string; regulated_type: string };
};

// ---- UC-290 bundles -------------------------------------------------------------------------------------------------------------------------
export interface BundleItem {
  componentSkuId: string;
  componentCode: string;
  componentName: string;
  qty: string;
}
/** Replaces the component list of a bundle. A component cannot itself be a bundle (no nesting) and a bundle cannot be a component of another. */
export async function setBundle(tx: Tx, bundleId: string, body: unknown): Promise<BundleItem[]> {
  await sku(tx, bundleId);
  const b = asObj(body);
  only(b, ['items']);
  if (!Array.isArray(b.items) || b.items.length < 1 || b.items.length > 30) throw fieldError('items', 'give 1 to 30 components');
  const seen = new Set<string>();
  const items = b.items.map((x, i) => {
    const o = asObj(x);
    only(o, ['skuId', 'qty']);
    if (typeof o.skuId !== 'string' || !UUID_RE.test(o.skuId)) throw fieldError(`items[${i}].skuId`, 'is required');
    if (o.skuId === bundleId) throw fieldError(`items[${i}].skuId`, 'a bundle cannot contain itself');
    if (seen.has(o.skuId)) throw fieldError(`items[${i}].skuId`, 'appears twice');
    seen.add(o.skuId);
    return { skuId: o.skuId, qty: qtyOf(o.qty, `items[${i}].qty`) };
  });
  if ((await tx.query(`SELECT 1 FROM catalogue.bundle_item WHERE component_sku_id = $1 LIMIT 1`, [bundleId])).rows[0])
    throw new DomainError('BUNDLE_NESTING', 'this product is a component of another bundle, so it cannot be a bundle itself');
  for (const [i, it] of items.entries()) {
    await sku(tx, it.skuId).catch(() => {
      throw fieldError(`items[${i}].skuId`, 'is not a product of this franchise', 'NOT_FOUND');
    });
    if ((await tx.query(`SELECT 1 FROM catalogue.bundle_item WHERE bundle_sku_id = $1 LIMIT 1`, [it.skuId])).rows[0])
      throw new DomainError('BUNDLE_NESTING', 'a component cannot itself be a bundle', { skuId: it.skuId });
  }
  await tx.query(`DELETE FROM catalogue.bundle_item WHERE bundle_sku_id = $1`, [bundleId]);
  for (const it of items)
    await tx.query(
      `INSERT INTO catalogue.bundle_item (tenant_id, bundle_sku_id, component_sku_id, qty) VALUES (shared.current_tenant(), $1, $2, $3::numeric)`,
      [bundleId, it.skuId, it.qty],
    );
  await audit(tx, 'catalogue.bundle.set', 'catalogue.sku', bundleId, { components: items.length });
  return getBundle(tx, bundleId);
}
export async function getBundle(tx: Tx, bundleId: string): Promise<BundleItem[]> {
  await sku(tx, bundleId);
  const r = await tx.query(
    `SELECT i.component_sku_id, s.code, s.name, i.qty::text FROM catalogue.bundle_item i JOIN catalogue.sku s ON s.tenant_id = i.tenant_id AND s.id = i.component_sku_id WHERE i.bundle_sku_id = $1 ORDER BY s.code`,
    [bundleId],
  );
  return r.rows.map((x) => ({ componentSkuId: x.component_sku_id, componentCode: x.code, componentName: x.name, qty: x.qty }));
}
export async function clearBundle(tx: Tx, bundleId: string): Promise<void> {
  await sku(tx, bundleId);
  await tx.query(`DELETE FROM catalogue.bundle_item WHERE bundle_sku_id = $1`, [bundleId]);
  await audit(tx, 'catalogue.bundle.clear', 'catalogue.sku', bundleId);
}
/** What selling `qty` of a product consumes: a bundle expands to its components x qty; any other product is itself. */
export async function expandBundle(tx: Tx, skuId: string, qty: string): Promise<{ skuId: string; qty: string; fromBundle: boolean }[]> {
  await sku(tx, skuId);
  qtyOf(qty, 'qty');
  const r = await tx.query(
    `SELECT component_sku_id, (qty * $2::numeric)::text AS q FROM catalogue.bundle_item WHERE bundle_sku_id = $1 ORDER BY component_sku_id`,
    [skuId, qty],
  );
  return r.rows.length
    ? r.rows.map((x) => ({ skuId: x.component_sku_id as string, qty: x.q as string, fromBundle: true }))
    : [{ skuId, qty, fromBundle: false }];
}

// ---- UC-318/319/320 attribute sets ----------------------------------------------------------------------------------------------------------
export interface AttributeDef {
  id: string;
  regulatedType: string;
  code: string;
  label: string;
  kind: 'TEXT' | 'NUMBER' | 'CHOICE';
  options: string[] | null;
  required: boolean;
  status: string;
}
const defRow = (x: Record<string, any>): AttributeDef => ({
  id: x.id,
  regulatedType: x.regulated_type,
  code: x.code,
  label: x.label,
  kind: x.kind,
  options: x.options ?? null,
  required: x.required,
  status: x.status,
});
const DEFQ = `id, regulated_type, code, label, kind, options, required, status`;
export async function createAttributeDef(tx: Tx, body: unknown): Promise<AttributeDef> {
  const b = asObj(body);
  only(b, ['regulatedType', 'code', 'label', 'kind', 'options', 'required']);
  if (!['FERTILIZER', 'PESTICIDE', 'SEED'].includes(b.regulatedType as string)) throw fieldError('regulatedType', 'must be FERTILIZER, PESTICIDE or SEED');
  if (typeof b.code !== 'string' || !/^[a-z][a-z0-9_]{1,39}$/.test(b.code)) throw fieldError('code', 'must be lower-case letters, digits and _ (2-40)');
  if (typeof b.label !== 'string' || b.label.trim().length < 2 || b.label.length > 80) throw fieldError('label', 'must be 2-80 characters');
  if (!['TEXT', 'NUMBER', 'CHOICE'].includes(b.kind as string)) throw fieldError('kind', 'must be TEXT, NUMBER or CHOICE');
  let options: string[] | null = null;
  if (b.kind === 'CHOICE') {
    if (
      !Array.isArray(b.options) ||
      b.options.length < 2 ||
      b.options.length > 30 ||
      b.options.some((o) => typeof o !== 'string' || !o.trim() || o.length > 60) ||
      new Set(b.options).size !== b.options.length
    )
      throw fieldError('options', 'give 2 to 30 different choices');
    options = b.options as string[];
  } else if (b.options != null) throw fieldError('options', 'only a CHOICE attribute has options');
  if (b.required != null && typeof b.required !== 'boolean') throw fieldError('required', 'must be true or false');
  if ((await tx.query(`SELECT 1 FROM catalogue.attribute_def WHERE regulated_type = $1 AND code = $2`, [b.regulatedType, b.code])).rows[0])
    throw new DomainError('DUPLICATE', 'this attribute already exists for that product type');
  const r = await tx.query(
    `INSERT INTO catalogue.attribute_def (tenant_id, id, regulated_type, code, label, kind, options, required) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5, $6) RETURNING ${DEFQ}`,
    [b.regulatedType, b.code, (b.label as string).trim(), b.kind, options, b.required ?? false],
  );
  await audit(tx, 'catalogue.attribute.create', 'catalogue.attribute_def', r.rows[0]!.id, { code: b.code });
  return defRow(r.rows[0]!);
}
export async function listAttributeDefs(tx: Tx, regulatedType?: string): Promise<AttributeDef[]> {
  if (regulatedType !== undefined && !['FERTILIZER', 'PESTICIDE', 'SEED'].includes(regulatedType)) throw fieldError('regulatedType', 'is not a valid type');
  return (
    await tx.query(`SELECT ${DEFQ} FROM catalogue.attribute_def WHERE ($1::text IS NULL OR regulated_type = $1) ORDER BY regulated_type, code`, [
      regulatedType ?? null,
    ])
  ).rows.map(defRow);
}
export async function setAttributeDefStatus(tx: Tx, id: string, status: string): Promise<AttributeDef> {
  if (!['ACTIVE', 'INACTIVE'].includes(status)) throw fieldError('status', 'must be ACTIVE or INACTIVE');
  const r = UUID_RE.test(id) ? await tx.query(`UPDATE catalogue.attribute_def SET status = $2 WHERE id = $1 RETURNING ${DEFQ}`, [id, status]) : { rows: [] };
  if (!r.rows[0]) throw notFound('attribute');
  await audit(tx, 'catalogue.attribute.status', 'catalogue.attribute_def', id, { status });
  return defRow(r.rows[0]);
}
/** Sets the attribute values of a product from `{ code: value }`; unknown or inactive codes, wrong kinds and a missing required value are refused. A null value clears one. */
export async function setAttributes(tx: Tx, skuId: string, body: unknown, actor?: string | null): Promise<Record<string, string>> {
  const s = await sku(tx, skuId);
  if (s.regulated_type === 'NONE') throw new DomainError('VALIDATION_FAILED', 'attributes are kept for fertilizer, pesticide and seed products only');
  const b = asObj(body);
  only(b, ['values']);
  const vals = asObj(b.values);
  const defs = (await tx.query(`SELECT ${DEFQ} FROM catalogue.attribute_def WHERE regulated_type = $1 AND status = 'ACTIVE'`, [s.regulated_type])).rows.map(
    defRow,
  );
  for (const [code, v] of Object.entries(vals)) {
    const d = defs.find((x) => x.code === code);
    if (!d) throw fieldError(`values.${code}`, 'is not an attribute of this product type');
    if (v === null) {
      if (d.required) throw fieldError(`values.${code}`, 'is required');
      continue;
    }
    if (typeof v !== 'string' || v.trim().length < 1 || v.length > 200) throw fieldError(`values.${code}`, 'must be text up to 200 characters');
    if (d.kind === 'NUMBER' && !/^-?\d{1,12}(\.\d{1,4})?$/.test(v)) throw fieldError(`values.${code}`, 'must be a number');
    if (d.kind === 'CHOICE' && !d.options!.includes(v)) throw fieldError(`values.${code}`, `must be one of: ${d.options!.join(', ')}`);
  }
  for (const [code, v] of Object.entries(vals)) {
    const d = defs.find((x) => x.code === code)!;
    if (v === null) await tx.query(`DELETE FROM catalogue.attribute_value WHERE sku_id = $1 AND def_id = $2`, [skuId, d.id]);
    else
      await tx.query(
        `INSERT INTO catalogue.attribute_value (tenant_id, sku_id, def_id, value, updated_by) VALUES (shared.current_tenant(), $1, $2, $3, $4)
         ON CONFLICT (tenant_id, sku_id, def_id) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by`,
        [skuId, d.id, (v as string).trim(), actor ?? null],
      );
  }
  const now = await getAttributes(tx, skuId);
  for (const d of defs) if (d.required && now.values[d.code] === undefined) throw fieldError(`values.${d.code}`, 'is required');
  await audit(tx, 'catalogue.attribute.set', 'catalogue.sku', skuId, { count: Object.keys(vals).length });
  return now.values;
}
export async function getAttributes(tx: Tx, skuId: string): Promise<{ values: Record<string, string> }> {
  await sku(tx, skuId);
  const r = await tx.query(
    `SELECT d.code, v.value FROM catalogue.attribute_value v JOIN catalogue.attribute_def d ON d.tenant_id = v.tenant_id AND d.id = v.def_id WHERE v.sku_id = $1`,
    [skuId],
  );
  return { values: Object.fromEntries(r.rows.map((x) => [x.code as string, x.value as string])) };
}
/** Products of a type that have an attribute with the given value (e.g. toxicity class "II"). */
export async function productsByAttribute(
  tx: Tx,
  q: { regulatedType: string; code: string; value: string },
): Promise<{ skuId: string; code: string; name: string }[]> {
  const r = await tx.query(
    `SELECT s.id, s.code, s.name FROM catalogue.attribute_value v JOIN catalogue.attribute_def d ON d.tenant_id = v.tenant_id AND d.id = v.def_id
       JOIN catalogue.sku s ON s.tenant_id = v.tenant_id AND s.id = v.sku_id WHERE d.regulated_type = $1 AND d.code = $2 AND lower(v.value) = lower($3) ORDER BY s.code LIMIT 500`,
    [q.regulatedType, q.code, q.value],
  );
  return r.rows.map((x) => ({ skuId: x.id, code: x.code, name: x.name }));
}

// ---- UC-334 substitutes ---------------------------------------------------------------------------------------------------------------------
export interface SubstituteView {
  skuId: string;
  code: string;
  name: string;
  maxPriceDiffPct: string | null;
  note: string | null;
}
/** A substitute must be of the same regulated type and category-compatible: same regulated type is enforced; an optional price-difference ceiling applies when offering it. */
export async function addSubstitute(tx: Tx, skuId: string, body: unknown, actor?: string | null): Promise<SubstituteView[]> {
  const a = await sku(tx, skuId);
  const b = asObj(body);
  only(b, ['substituteId', 'maxPriceDiffPct', 'note']);
  if (typeof b.substituteId !== 'string' || !UUID_RE.test(b.substituteId)) throw fieldError('substituteId', 'is required');
  if (b.substituteId === skuId) throw fieldError('substituteId', 'a product cannot substitute itself');
  const s = await sku(tx, b.substituteId).catch(() => {
    throw fieldError('substituteId', 'is not a product of this franchise', 'NOT_FOUND');
  });
  if (a.regulated_type !== s.regulated_type)
    throw new DomainError('SUBSTITUTE_INCOMPATIBLE', 'a substitute must be of the same regulated type', { from: a.regulated_type, to: s.regulated_type });
  if (b.maxPriceDiffPct != null && (typeof b.maxPriceDiffPct !== 'string' || !/^\d{1,3}(\.\d{1,2})?$/.test(b.maxPriceDiffPct)))
    throw fieldError('maxPriceDiffPct', 'must be a percentage as text');
  if (b.note != null && (typeof b.note !== 'string' || b.note.length > 300)) throw fieldError('note', 'must be text up to 300 characters');
  await tx.query(
    `INSERT INTO catalogue.substitute (tenant_id, sku_id, substitute_id, max_price_diff_pct, note, created_by) VALUES (shared.current_tenant(), $1, $2, $3::numeric, $4, $5)
     ON CONFLICT (tenant_id, sku_id, substitute_id) DO UPDATE SET max_price_diff_pct = EXCLUDED.max_price_diff_pct, note = EXCLUDED.note`,
    [skuId, b.substituteId, b.maxPriceDiffPct ?? null, b.note ?? null, actor ?? null],
  );
  await audit(tx, 'catalogue.substitute.add', 'catalogue.sku', skuId, { substituteId: b.substituteId });
  return listSubstitutes(tx, skuId);
}
export async function removeSubstitute(tx: Tx, skuId: string, substituteId: string): Promise<void> {
  await sku(tx, skuId);
  if (
    !UUID_RE.test(substituteId) ||
    !(await tx.query(`DELETE FROM catalogue.substitute WHERE sku_id = $1 AND substitute_id = $2`, [skuId, substituteId])).rowCount
  )
    throw notFound('substitute');
  await audit(tx, 'catalogue.substitute.remove', 'catalogue.sku', skuId, { substituteId });
}
export async function listSubstitutes(tx: Tx, skuId: string): Promise<SubstituteView[]> {
  await sku(tx, skuId);
  const r = await tx.query(
    `SELECT s.id, s.code, s.name, x.max_price_diff_pct::text, x.note FROM catalogue.substitute x JOIN catalogue.sku s ON s.tenant_id = x.tenant_id AND s.id = x.substitute_id
      WHERE x.sku_id = $1 AND s.status = 'ACTIVE' ORDER BY s.code`,
    [skuId],
  );
  return r.rows.map((x) => ({ skuId: x.id, code: x.code, name: x.name, maxPriceDiffPct: x.max_price_diff_pct ?? null, note: x.note ?? null }));
}
/** Substitutes to offer when a product is out: active ones whose price is within their ceiling of the original's price today. */
export async function offerSubstitutes(tx: Tx, skuId: string): Promise<(SubstituteView & { price: string })[]> {
  const base = await priceFor(tx, { skuId });
  const out: (SubstituteView & { price: string })[] = [];
  for (const s of await listSubstitutes(tx, skuId)) {
    let p;
    try {
      p = await priceFor(tx, { skuId: s.skuId });
    } catch {
      continue; // no price in force: cannot be offered
    }
    if (s.maxPriceDiffPct !== null) {
      const diff = (Math.abs(Number(p.price) - Number(base.price)) / Number(base.price)) * 100;
      if (diff > Number(s.maxPriceDiffPct)) continue;
    }
    out.push({ ...s, price: p.price });
  }
  return out;
}

// ---- UC-058 branch price --------------------------------------------------------------------------------------------------------------------
export async function setBranchPrice(
  tx: Tx,
  skuId: string,
  body: unknown,
  actor?: string | null,
): Promise<{ skuId: string; branchId: string; effectiveFrom: string; price: string }> {
  await sku(tx, skuId);
  const b = asObj(body);
  only(b, ['branchId', 'price', 'effectiveFrom']);
  if (typeof b.branchId !== 'string' || !UUID_RE.test(b.branchId) || !(await tx.query(`SELECT 1 FROM org.branch WHERE id = $1`, [b.branchId])).rows[0])
    throw fieldError('branchId', 'is not a branch of this franchise', 'NOT_FOUND');
  if (typeof b.price !== 'string' || !/^\d{1,13}(\.\d{1,4})?$/.test(b.price)) throw fieldError('price', 'must be a price with up to 4 decimals, as text');
  const from =
    typeof b.effectiveFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(b.effectiveFrom)
      ? b.effectiveFrom
      : b.effectiveFrom == null
        ? await businessToday(tx)
        : null;
  if (!from) throw fieldError('effectiveFrom', 'must be a date (YYYY-MM-DD)');
  const sku2 = (await tx.query(`SELECT mrp_controlled FROM catalogue.sku WHERE id = $1`, [skuId])).rows[0]!;
  if (sku2.mrp_controlled) {
    const mrp = (
      await tx.query<{ m: string | null }>(
        `SELECT (SELECT mrp::text FROM catalogue.sku_price WHERE sku_id = $1 AND effective_from <= $2::date ORDER BY effective_from DESC LIMIT 1) AS m`,
        [skuId, from],
      )
    ).rows[0]?.m;
    if (mrp && Number(b.price) > Number(mrp))
      throw new DomainError('PRICE_ABOVE_MRP', 'the branch price cannot exceed the MRP of an MRP-controlled product', { mrp });
  }
  await tx.query(
    `INSERT INTO catalogue.branch_price (tenant_id, sku_id, branch_id, effective_from, price, created_by) VALUES (shared.current_tenant(), $1, $2, $3::date, $4::numeric, $5)
     ON CONFLICT (tenant_id, sku_id, branch_id, effective_from) DO UPDATE SET price = EXCLUDED.price, created_by = EXCLUDED.created_by`,
    [skuId, b.branchId, from, b.price, actor ?? null],
  );
  await audit(tx, 'catalogue.branch_price.set', 'catalogue.sku', skuId, { branchId: b.branchId, from });
  return { skuId, branchId: b.branchId, effectiveFrom: from, price: b.price };
}
export async function listBranchPrices(tx: Tx, skuId: string): Promise<{ branchId: string; effectiveFrom: string; price: string }[]> {
  await sku(tx, skuId);
  return (
    await tx.query(
      `SELECT branch_id, to_char(effective_from,'YYYY-MM-DD') AS d, price::text FROM catalogue.branch_price WHERE sku_id = $1 ORDER BY branch_id, effective_from DESC`,
      [skuId],
    )
  ).rows.map((x) => ({
    branchId: x.branch_id,
    effectiveFrom: x.d,
    price: x.price,
  }));
}
/** The branch price in force on a date, or null (the product's normal price then applies). */
export async function branchPriceOn(tx: Tx, skuId: string, branchId: string, onDate: string): Promise<string | null> {
  const r = await tx.query<{ price: string }>(
    `SELECT price::text FROM catalogue.branch_price WHERE sku_id = $1 AND branch_id = $2 AND effective_from <= $3::date ORDER BY effective_from DESC LIMIT 1`,
    [skuId, branchId, onDate],
  );
  return r.rows[0]?.price ?? null;
}
