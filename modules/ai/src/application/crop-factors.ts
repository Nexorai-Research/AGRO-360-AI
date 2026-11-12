// UC-G12 crop requirement factors: the franchise's own table of how much of a product a crop needs per acre in a window of days after sowing. Persists in schema `ai`; the product is held as an id.
// No default rows exist: with no factor the shortage map says so.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';

const fail = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
export interface CropFactor {
  id: string;
  crop: string;
  skuId: string;
  stage: string;
  fromDas: number;
  toDas: number;
  unitsPerAcre: number;
  note: string | null;
  version: number;
}
const COLS = `id, crop, sku_id, stage, from_das, to_das, units_per_acre, note, version`;
const view = (x: Record<string, any>): CropFactor => ({
  id: x.id,
  crop: x.crop,
  skuId: x.sku_id,
  stage: x.stage,
  fromDas: x.from_das,
  toDas: x.to_das,
  unitsPerAcre: Number(x.units_per_acre),
  note: x.note,
  version: x.version,
});
export async function listCropFactors(tx: Tx): Promise<CropFactor[]> {
  const r = await tx.query<Record<string, any>>(`SELECT ${COLS} FROM ai.crop_requirement ORDER BY crop_key, stage, id`);
  return r.rows.map(view);
}
function parse(b: Record<string, unknown>) {
  const text = (k: string, lo: number, hi: number): string => {
    const v = b[k];
    if (typeof v !== 'string' || v.trim().length < lo || v.trim().length > hi) throw fail(k, `${lo} to ${hi} characters`);
    return v.trim();
  };
  const int = (k: string, lo: number, hi: number): number => {
    const v = b[k];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw fail(k, `a whole number from ${lo} to ${hi}`);
    return v;
  };
  const upa = b.unitsPerAcre;
  if (typeof upa !== 'number' || !Number.isFinite(upa) || upa <= 0 || upa >= 100000) throw fail('unitsPerAcre', 'a number above 0 and below 100000');
  const skuId = b.skuId;
  if (typeof skuId !== 'string' || !UUID_RE.test(skuId)) throw fail('skuId', 'must be a product id');
  const note = b.note === undefined || b.note === null || b.note === '' ? null : text('note', 1, 200);
  const from = int('fromDas', 0, 730);
  const to = int('toDas', 0, 730);
  if (to < from) throw fail('toDas', 'cannot be before fromDas');
  return { crop: text('crop', 2, 60), skuId, stage: text('stage', 2, 60), from, to, upa, note };
}
export async function saveCropFactor(tx: Tx, id: string | null, body: Record<string, unknown>, expectedVersion: number | null): Promise<CropFactor> {
  const p = parse(body);
  if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [p.skuId])).rowCount) throw fail('skuId', 'unknown product');
  try {
    if (id === null) {
      const r = await tx.query<Record<string, any>>(
        `INSERT INTO ai.crop_requirement (tenant_id, id, crop, crop_key, sku_id, stage, from_das, to_das, units_per_acre, note, updated_by)
         VALUES (shared.current_tenant(), $1, $2, lower($2), $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLS}`,
        [uuidv7(), p.crop, p.skuId, p.stage, p.from, p.to, p.upa, p.note, tx.ctx.actorId ?? null],
      );
      await writeAudit(tx, {
        action: 'ai.crop_requirement.create',
        targetType: 'ai.crop_requirement',
        targetId: r.rows[0]!.id,
        detail: { crop: p.crop, skuId: p.skuId },
      });
      return view(r.rows[0]!);
    }
    if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'factor not found');
    if (expectedVersion === null) throw fail('expectedVersion', 'is required to change a factor');
    const r = await tx.query<Record<string, any>>(
      `UPDATE ai.crop_requirement SET crop = $2, crop_key = lower($2), sku_id = $3, stage = $4, from_das = $5, to_das = $6, units_per_acre = $7, note = $8,
              version = version + 1, updated_by = $9, updated_at = now() WHERE id = $1 AND version = $10 RETURNING ${COLS}`,
      [id, p.crop, p.skuId, p.stage, p.from, p.to, p.upa, p.note, tx.ctx.actorId ?? null, expectedVersion],
    );
    if (!r.rows[0]) {
      if (!(await tx.query(`SELECT 1 FROM ai.crop_requirement WHERE id = $1`, [id])).rowCount) throw new DomainError('NOT_FOUND', 'factor not found');
      throw new DomainError('VERSION_CONFLICT', 'the factor was changed by someone else; reload it');
    }
    await writeAudit(tx, { action: 'ai.crop_requirement.update', targetType: 'ai.crop_requirement', targetId: id, detail: { crop: p.crop, skuId: p.skuId } });
    return view(r.rows[0]);
  } catch (e) {
    if (e instanceof Error && 'code' in e && (e as { code?: string }).code === '23505')
      throw new DomainError('VERSION_CONFLICT', 'a factor for this crop, product and stage already exists');
    throw e;
  }
}
export async function deleteCropFactor(tx: Tx, id: string): Promise<void> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'factor not found');
  const r = await tx.query(`DELETE FROM ai.crop_requirement WHERE id = $1 RETURNING id`, [id]);
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'factor not found');
  await writeAudit(tx, { action: 'ai.crop_requirement.delete', targetType: 'ai.crop_requirement', targetId: id, detail: {} });
}
