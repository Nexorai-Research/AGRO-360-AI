import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { audit, businessToday, fieldError, notFound } from './common.ts';

// UC-065 crop-product map, UC-289 price tiers with quantity breaks, UC-322 label and instruction versions.

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
const dec = (v: unknown, field: string, max = 1e12): string => {
  if (typeof v !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(v) || Number(v) <= 0 || Number(v) > max)
    throw fieldError(field, 'must be a number above zero, as text');
  return v;
};
const text = (v: unknown, field: string, min: number, max: number, required = true): string | null => {
  if (v === undefined || v === null) {
    if (required) throw fieldError(field, 'is required');
    return null;
  }
  if (typeof v !== 'string' || v.trim().length < min || v.length > max) throw fieldError(field, `must be ${min}-${max} characters`);
  return v.trim();
};
const only = (b: Record<string, unknown>, keys: string[]): void => {
  for (const k of Object.keys(b)) if (!keys.includes(k)) throw fieldError(k, 'is not an accepted field');
};
const asObj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const needSku = async (tx: Tx, id: string): Promise<void> => {
  if (!UUID_RE.test(id) || !(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [id])).rows[0]) throw notFound('product');
};

// ---- UC-065 crop map ------------------------------------------------------------------------------------------------------------------------
export const TARGET_KINDS = ['PEST', 'DISEASE', 'DEFICIENCY', 'WEED', 'OTHER'] as const;
export interface CropMapRow {
  id: string;
  skuId: string;
  skuCode?: string;
  skuName?: string;
  crop: string;
  target: string;
  targetKind: string;
  cropStage: string | null;
  doseQty: string;
  doseUnit: string;
}
const cropRow = (x: Record<string, any>): CropMapRow => ({
  id: x.id,
  skuId: x.sku_id,
  ...(x.code ? { skuCode: x.code, skuName: x.name } : {}),
  crop: x.crop,
  target: x.target,
  targetKind: x.target_kind,
  cropStage: x.crop_stage ?? null,
  doseQty: x.dose_qty,
  doseUnit: x.dose_unit,
});
export async function listCropMap(tx: Tx, skuId: string): Promise<CropMapRow[]> {
  await needSku(tx, skuId);
  const r = await tx.query(
    `SELECT id, sku_id, crop, target, target_kind, crop_stage, dose_qty::text, dose_unit FROM catalogue.sku_crop_map WHERE sku_id = $1 ORDER BY crop, target`,
    [skuId],
  );
  return r.rows.map(cropRow);
}
/** Query by crop and pest / disease / deficiency (and optionally stage): the products that are mapped to it, only ACTIVE and sellable ones. */
export async function productsForCrop(tx: Tx, f: { crop?: string; target?: string; stage?: string }): Promise<CropMapRow[]> {
  if (!f.crop && !f.target) throw fieldError('crop', 'give a crop, a target, or both');
  const r = await tx.query(
    `SELECT m.id, m.sku_id, s.code, s.name, m.crop, m.target, m.target_kind, m.crop_stage, m.dose_qty::text, m.dose_unit
       FROM catalogue.sku_crop_map m JOIN catalogue.sku s ON s.tenant_id = m.tenant_id AND s.id = m.sku_id
      WHERE s.status = 'ACTIVE' AND s.sellable AND NOT s.banned AND NOT s.sale_blocked
        AND ($1::text IS NULL OR lower(m.crop) = lower($1)) AND ($2::text IS NULL OR lower(m.target) = lower($2)) AND ($3::text IS NULL OR lower(m.crop_stage) = lower($3))
      ORDER BY s.code, m.crop LIMIT 200`,
    [f.crop ?? null, f.target ?? null, f.stage ?? null],
  );
  return r.rows.map(cropRow);
}
export async function addCropMap(tx: Tx, skuId: string, body: unknown): Promise<CropMapRow> {
  await needSku(tx, skuId);
  const b = asObj(body);
  only(b, ['crop', 'target', 'targetKind', 'cropStage', 'doseQty', 'doseUnit']);
  const crop = text(b.crop, 'crop', 2, 60)!;
  const target = text(b.target, 'target', 2, 80)!;
  if (!(TARGET_KINDS as readonly string[]).includes(b.targetKind as string)) throw fieldError('targetKind', `must be one of ${TARGET_KINDS.join(', ')}`);
  const stage = text(b.cropStage, 'cropStage', 2, 60, false);
  const doseQty = dec(b.doseQty, 'doseQty', 100000);
  const doseUnit = text(b.doseUnit, 'doseUnit', 1, 20)!;
  // crop-protection products need their composition before they can be mapped (UC-065 alternative workflow)
  const t = await tx.query<{ regulated_type: string }>(`SELECT regulated_type FROM catalogue.sku WHERE id = $1`, [skuId]);
  if (t.rows[0]!.regulated_type === 'PESTICIDE' && !(await tx.query(`SELECT 1 FROM catalogue.sku_composition WHERE sku_id = $1 LIMIT 1`, [skuId])).rows[0])
    throw new DomainError('COMPOSITION_REQUIRED', 'a crop-protection product needs its composition before it is mapped to a crop');
  const id = uuidv7();
  try {
    await tx.query(
      `INSERT INTO catalogue.sku_crop_map (tenant_id, id, sku_id, crop, target, target_kind, crop_stage, dose_qty, dose_unit, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric, $8, $9)`,
      [id, skuId, crop, target, b.targetKind, stage, doseQty, doseUnit, tx.ctx.actorId],
    );
  } catch (e) {
    if ((e as { code?: string }).code === '23505' || /sku_crop_map_unique/.test(String(e)))
      throw new DomainError('DUPLICATE', 'this product is already mapped to that crop, target and stage');
    throw e;
  }
  await audit(tx, 'catalogue.crop_map.add', 'catalogue.sku_crop_map', id, { skuId, crop, target });
  return (await listCropMap(tx, skuId)).find((x) => x.id === id)!;
}
export async function removeCropMap(tx: Tx, skuId: string, id: string): Promise<void> {
  await needSku(tx, skuId);
  if (!UUID_RE.test(id)) throw notFound('crop mapping');
  const r = await tx.query(`DELETE FROM catalogue.sku_crop_map WHERE id = $1 AND sku_id = $2`, [id, skuId]);
  if (!r.rowCount) throw notFound('crop mapping');
  await audit(tx, 'catalogue.crop_map.remove', 'catalogue.sku_crop_map', id, { skuId });
}

// ---- UC-289 price tiers ---------------------------------------------------------------------------------------------------------------------
export interface TierView {
  id: string;
  code: string;
  name: string;
  status: string;
}
export async function listTiers(tx: Tx): Promise<TierView[]> {
  return (await tx.query(`SELECT id, code, name, status FROM catalogue.price_tier ORDER BY code`)).rows as TierView[];
}
export async function createTier(tx: Tx, body: unknown): Promise<TierView> {
  const b = asObj(body);
  only(b, ['code', 'name']);
  const code = text(b.code, 'code', 2, 20)!;
  if (!/^[A-Z][A-Z0-9_]{1,19}$/.test(code)) throw fieldError('code', 'must be capital letters, digits or _, starting with a letter');
  const name = text(b.name, 'name', 2, 60)!;
  if ((await tx.query(`SELECT 1 FROM catalogue.price_tier WHERE code = $1`, [code])).rows[0]) throw new DomainError('DUPLICATE', `tier ${code} already exists`);
  const id = uuidv7();
  await tx.query(`INSERT INTO catalogue.price_tier (tenant_id, id, code, name) VALUES (shared.current_tenant(), $1, $2, $3)`, [id, code, name]);
  await audit(tx, 'catalogue.tier.create', 'catalogue.price_tier', id, { code });
  return { id, code, name, status: 'ACTIVE' };
}
export async function setTierStatus(tx: Tx, id: string, status: unknown): Promise<TierView> {
  if (status !== 'ACTIVE' && status !== 'INACTIVE') throw fieldError('status', 'must be ACTIVE or INACTIVE');
  if (!UUID_RE.test(id)) throw notFound('tier');
  const r = await tx.query(`UPDATE catalogue.price_tier SET status = $2 WHERE id = $1 RETURNING id, code, name, status`, [id, status]);
  if (!r.rows[0]) throw notFound('tier');
  await audit(tx, 'catalogue.tier.status', 'catalogue.price_tier', id, { status });
  return r.rows[0] as TierView;
}
/** A customer category belongs to one tier from a date (effective-dated; a later row replaces the earlier from its date, history is kept). */
export async function assignCategoryTier(tx: Tx, body: unknown): Promise<{ categoryId: string; tierId: string; effectiveFrom: string }> {
  const b = asObj(body);
  only(b, ['categoryId', 'tierId', 'effectiveFrom']);
  if (typeof b.categoryId !== 'string' || !UUID_RE.test(b.categoryId)) throw fieldError('categoryId', 'is required');
  if (typeof b.tierId !== 'string' || !UUID_RE.test(b.tierId)) throw fieldError('tierId', 'is required');
  const from = b.effectiveFrom === undefined ? await businessToday(tx) : b.effectiveFrom;
  if (!isDate(from)) throw fieldError('effectiveFrom', 'must be a date (YYYY-MM-DD)');
  const t = await tx.query(`SELECT status FROM catalogue.price_tier WHERE id = $1`, [b.tierId]);
  if (!t.rows[0]) throw notFound('tier');
  if (t.rows[0].status !== 'ACTIVE') throw new DomainError('TIER_INACTIVE', 'the tier is inactive');
  await tx.query(
    `INSERT INTO catalogue.price_tier_category (tenant_id, category_id, effective_from, tier_id, created_by) VALUES (shared.current_tenant(), $1, $2::date, $3, $4)
     ON CONFLICT (tenant_id, category_id, effective_from) DO UPDATE SET tier_id = EXCLUDED.tier_id`,
    [b.categoryId, from, b.tierId, tx.ctx.actorId],
  );
  await audit(tx, 'catalogue.tier.assign', 'catalogue.price_tier_category', b.categoryId, { tierId: b.tierId, from });
  return { categoryId: b.categoryId, tierId: b.tierId, effectiveFrom: from };
}
export interface BreakView {
  id: string;
  tierId: string | null;
  skuId: string;
  minQty: string;
  price: string | null;
  adjustPct: string | null;
  effectiveFrom: string;
  effectiveTo: string | null;
}
const brk = (x: Record<string, any>): BreakView => ({
  id: x.id,
  tierId: x.tier_id ?? null,
  skuId: x.sku_id,
  minQty: x.min_qty,
  price: x.price ?? null,
  adjustPct: x.adjust_pct ?? null,
  effectiveFrom: x.effective_from,
  effectiveTo: x.effective_to ?? null,
});
export async function listBreaks(tx: Tx, skuId: string): Promise<BreakView[]> {
  await needSku(tx, skuId);
  const r = await tx.query(
    `SELECT id, tier_id, sku_id, min_qty::text, price::text, adjust_pct::text, to_char(effective_from,'YYYY-MM-DD') AS effective_from, to_char(effective_to,'YYYY-MM-DD') AS effective_to FROM catalogue.price_break WHERE sku_id = $1 ORDER BY tier_id NULLS FIRST, min_qty, effective_from`,
    [skuId],
  );
  return r.rows.map(brk);
}
export async function addBreak(tx: Tx, skuId: string, body: unknown): Promise<BreakView> {
  await needSku(tx, skuId);
  const b = asObj(body);
  only(b, ['tierId', 'minQty', 'price', 'adjustPct', 'effectiveFrom', 'effectiveTo']);
  if (
    b.tierId != null &&
    (typeof b.tierId !== 'string' || !UUID_RE.test(b.tierId) || !(await tx.query(`SELECT 1 FROM catalogue.price_tier WHERE id = $1`, [b.tierId])).rows[0])
  )
    throw fieldError('tierId', 'is not a tier of this franchise');
  const minQty = dec(b.minQty, 'minQty');
  if ((b.price == null) === (b.adjustPct == null)) throw fieldError('price', 'give a price or a percent adjustment, not both');
  let price: string | null = null;
  let adj: string | null = null;
  if (b.price != null) {
    if (typeof b.price !== 'string' || !/^\d{1,12}(\.\d{1,2})?$/.test(b.price)) throw fieldError('price', 'must be rupees and paise, as text');
    price = b.price;
  } else {
    if (typeof b.adjustPct !== 'string' || !/^-?\d{1,3}(\.\d{1,4})?$/.test(b.adjustPct) || Number(b.adjustPct) < -100 || Number(b.adjustPct) > 1000)
      throw fieldError('adjustPct', 'must be from -100 to 1000, as text');
    adj = b.adjustPct;
  }
  const from = b.effectiveFrom === undefined ? await businessToday(tx) : b.effectiveFrom;
  if (!isDate(from)) throw fieldError('effectiveFrom', 'must be a date (YYYY-MM-DD)');
  if (b.effectiveTo != null && (!isDate(b.effectiveTo) || b.effectiveTo < from)) throw fieldError('effectiveTo', 'must be a date on or after effectiveFrom');
  const id = uuidv7();
  try {
    await tx.query(
      `INSERT INTO catalogue.price_break (tenant_id, id, tier_id, sku_id, min_qty, price, adjust_pct, effective_from, effective_to, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5::numeric, $6::numeric, $7::date, $8::date, $9)`,
      [id, b.tierId ?? null, skuId, minQty, price, adj, from, b.effectiveTo ?? null, tx.ctx.actorId],
    );
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new DomainError('DUPLICATE', 'a break for this tier, quantity and date already exists');
    throw e;
  }
  await audit(tx, 'catalogue.break.add', 'catalogue.price_break', id, { skuId, minQty });
  return (await listBreaks(tx, skuId)).find((x) => x.id === id)!;
}
export async function removeBreak(tx: Tx, skuId: string, id: string): Promise<void> {
  await needSku(tx, skuId);
  if (!UUID_RE.test(id)) throw notFound('price break');
  if (!(await tx.query(`DELETE FROM catalogue.price_break WHERE id = $1 AND sku_id = $2`, [id, skuId])).rowCount) throw notFound('price break');
  await audit(tx, 'catalogue.break.remove', 'catalogue.price_break', id, { skuId });
}
/** The break that applies to a quantity: the highest minimum quantity reached; a tier-specific break beats a general one at the same quantity. Null when none applies. */
export async function breakFor(
  tx: Tx,
  p: { skuId: string; qty: string; onDate: string; categoryId?: string | undefined },
): Promise<{ id: string; price: string | null; adjustPct: string | null } | null> {
  const r = await tx.query<{ id: string; price: string | null; adjust_pct: string | null }>(
    `WITH tier AS (
       SELECT tier_id FROM catalogue.price_tier_category WHERE $4::uuid IS NOT NULL AND category_id = $4 AND effective_from <= $3::date ORDER BY effective_from DESC LIMIT 1)
     SELECT b.id, b.price::text, b.adjust_pct::text FROM catalogue.price_break b
      WHERE b.sku_id = $1 AND b.min_qty <= $2::numeric AND b.effective_from <= $3::date AND (b.effective_to IS NULL OR b.effective_to >= $3::date)
        AND (b.tier_id IS NULL OR (b.tier_id IN (SELECT tier_id FROM tier) AND EXISTS (SELECT 1 FROM catalogue.price_tier t WHERE t.id = b.tier_id AND t.status = 'ACTIVE')))
      ORDER BY b.min_qty DESC, (b.tier_id IS NULL), b.effective_from DESC LIMIT 1`,
    [p.skuId, p.qty, p.onDate, p.categoryId ?? null],
  );
  return r.rows[0] ? { id: r.rows[0].id, price: r.rows[0].price, adjustPct: r.rows[0].adjust_pct } : null;
}

// ---- UC-322 label versions ------------------------------------------------------------------------------------------------------------------
export interface LabelVersionView {
  id: string;
  skuId: string;
  versionNo: number;
  manufacturerVersion: string | null;
  labelText: string;
  instructions: string | null;
  registrationRef: string | null;
  status: string;
  isCurrent: boolean;
  createdBy: string;
  submittedBy: string | null;
  decidedBy: string | null;
  decisionNote: string | null;
}
const LCOLS = `id, sku_id, version_no, manufacturer_version, label_text, instructions, registration_ref, status, is_current, created_by, submitted_by, decided_by, decision_note`;
const lab = (x: Record<string, any>): LabelVersionView => ({
  id: x.id,
  skuId: x.sku_id,
  versionNo: x.version_no,
  manufacturerVersion: x.manufacturer_version ?? null,
  labelText: x.label_text,
  instructions: x.instructions ?? null,
  registrationRef: x.registration_ref ?? null,
  status: x.status,
  isCurrent: x.is_current,
  createdBy: x.created_by,
  submittedBy: x.submitted_by ?? null,
  decidedBy: x.decided_by ?? null,
  decisionNote: x.decision_note ?? null,
});
export async function listLabels(tx: Tx, skuId: string): Promise<LabelVersionView[]> {
  await needSku(tx, skuId);
  return (await tx.query(`SELECT ${LCOLS} FROM catalogue.label_version WHERE sku_id = $1 ORDER BY version_no DESC`, [skuId])).rows.map(lab);
}
/** The label that advice and sale checks must reference: the current approved version, or null. */
export async function currentLabel(tx: Tx, skuId: string): Promise<LabelVersionView | null> {
  await needSku(tx, skuId);
  const r = await tx.query(`SELECT ${LCOLS} FROM catalogue.label_version WHERE sku_id = $1 AND is_current`, [skuId]);
  return r.rows[0] ? lab(r.rows[0]) : null;
}
export async function createLabel(tx: Tx, skuId: string, body: unknown): Promise<LabelVersionView> {
  await needSku(tx, skuId);
  const b = asObj(body);
  only(b, ['manufacturerVersion', 'labelText', 'instructions', 'registrationRef']);
  const labelText = text(b.labelText, 'labelText', 3, 8000)!;
  const id = uuidv7();
  await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1 FOR UPDATE`, [skuId]); // serialises the version number
  const no = (await tx.query<{ n: number }>(`SELECT coalesce(max(version_no), 0) + 1 AS n FROM catalogue.label_version WHERE sku_id = $1`, [skuId])).rows[0]!.n;
  await tx.query(
    `INSERT INTO catalogue.label_version (tenant_id, id, sku_id, version_no, manufacturer_version, label_text, instructions, registration_ref, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      id,
      skuId,
      no,
      text(b.manufacturerVersion, 'manufacturerVersion', 1, 60, false),
      labelText,
      text(b.instructions, 'instructions', 1, 8000, false),
      text(b.registrationRef, 'registrationRef', 1, 100, false),
      tx.ctx.actorId,
    ],
  );
  await audit(tx, 'catalogue.label.create', 'catalogue.label_version', id, { skuId, version: no });
  return (await listLabels(tx, skuId)).find((x) => x.id === id)!;
}
async function loadLabel(tx: Tx, skuId: string, id: string): Promise<Record<string, any>> {
  if (!UUID_RE.test(id) || !UUID_RE.test(skuId)) throw notFound('label version');
  const r = await tx.query(`SELECT ${LCOLS} FROM catalogue.label_version WHERE id = $1 AND sku_id = $2 FOR UPDATE`, [id, skuId]);
  if (!r.rows[0]) throw notFound('label version');
  return r.rows[0];
}
export async function submitLabel(tx: Tx, skuId: string, id: string): Promise<LabelVersionView> {
  const x = await loadLabel(tx, skuId, id);
  if (x.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `label version is ${x.status}; only a draft can be submitted for review`);
  await tx.query(`UPDATE catalogue.label_version SET status = 'IN_REVIEW', submitted_by = $2 WHERE id = $1`, [id, tx.ctx.actorId]);
  await audit(tx, 'catalogue.label.submit', 'catalogue.label_version', id, { skuId, version: x.version_no });
  return (await listLabels(tx, skuId)).find((l) => l.id === id)!;
}
/** Review by a DIFFERENT person (also a database CHECK). Approval makes this the current version and supersedes the previous one. */
export async function decideLabel(tx: Tx, skuId: string, id: string, decision: 'APPROVE' | 'REJECT', note?: unknown): Promise<LabelVersionView> {
  const x = await loadLabel(tx, skuId, id);
  if (x.status !== 'IN_REVIEW') throw new DomainError('INVALID_TRANSITION', `label version is ${x.status}; only a version in review can be decided`);
  if (x.submitted_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the person who submitted the label cannot review it');
  if (decision === 'REJECT') {
    if (typeof note !== 'string' || note.trim().length < 3 || note.length > 500) throw fieldError('note', 'a reason of 3-500 characters is required');
    await tx.query(`UPDATE catalogue.label_version SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3 WHERE id = $1`, [
      id,
      tx.ctx.actorId,
      note.trim(),
    ]);
  } else {
    await tx.query(`UPDATE catalogue.label_version SET status = 'SUPERSEDED', is_current = false WHERE sku_id = $1 AND is_current`, [skuId]);
    await tx.query(`UPDATE catalogue.label_version SET status = 'APPROVED', is_current = true, decided_by = $2, decided_at = now() WHERE id = $1`, [
      id,
      tx.ctx.actorId,
    ]);
  }
  await audit(tx, `catalogue.label.${decision.toLowerCase()}`, 'catalogue.label_version', id, { skuId, version: x.version_no });
  return (await listLabels(tx, skuId)).find((l) => l.id === id)!;
}
