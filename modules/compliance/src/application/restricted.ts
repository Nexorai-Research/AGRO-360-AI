import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, emit, fieldError, notFound, today } from './common.ts';

// UC-211 banned and restricted ingredients. GLOBAL entries are the regulator's list (entered with compliance.restricted.global), LOCAL ones the franchise's own. Entries are effective-dated and are
// withdrawn, never edited. A product whose composition holds a listed ingredient (matched on name, letters and digits only) is blocked from sale and purchase from the effective date.

export const normName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');

export interface RestrictedView {
  id: string;
  name: string;
  scope: 'GLOBAL' | 'LOCAL';
  restriction: 'BANNED' | 'RESTRICTED';
  reference: string;
  reason: string | null;
  effectiveFrom: string;
  status: 'ACTIVE' | 'WITHDRAWN';
  withdrawReason: string | null;
}
const COLS = `id::text, name, scope, restriction, reference, reason, to_char(effective_from,'YYYY-MM-DD') AS d, status, withdraw_reason`;
const view = (x: Record<string, unknown>): RestrictedView => ({
  id: x.id as string,
  name: x.name as string,
  scope: x.scope as 'GLOBAL' | 'LOCAL',
  restriction: x.restriction as 'BANNED' | 'RESTRICTED',
  reference: x.reference as string,
  reason: (x.reason as string | null) ?? null,
  effectiveFrom: x.d as string,
  status: x.status as 'ACTIVE' | 'WITHDRAWN',
  withdrawReason: (x.withdraw_reason as string | null) ?? null,
});

export async function listRestricted(tx: Tx, f: { scope?: string; status?: string } = {}): Promise<RestrictedView[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM compliance.restricted_ingredient WHERE ($1::text IS NULL OR scope = $1) AND ($2::text IS NULL OR status = $2) ORDER BY name, effective_from DESC`,
    [f.scope ?? null, f.status ?? null],
  );
  return r.rows.map(view);
}

/** `canGlobal`: the caller holds compliance.restricted.global. Without it only LOCAL entries may be added. */
export async function addRestricted(tx: Tx, body: unknown, canGlobal: boolean, userId?: string): Promise<RestrictedView> {
  const r = new Reader(body, ['name', 'scope', 'restriction', 'reference', 'reason', 'effectiveFrom']);
  const name = r.str('name', { min: 1, max: 120, required: true });
  const scope = r.oneOf('scope', ['GLOBAL', 'LOCAL'] as const) ?? 'LOCAL';
  const restriction = r.oneOf('restriction', ['BANNED', 'RESTRICTED'] as const) ?? 'BANNED';
  const reference = r.str('reference', { min: 2, max: 300, required: true });
  const reason = r.str('reason', { max: 500, nullable: true });
  const from = r.date('effectiveFrom', { required: true });
  r.done();
  if (scope === 'GLOBAL' && !canGlobal) throw new DomainError('FORBIDDEN', 'only the global list maintainer can add a global entry');
  const id = uuidv7();
  try {
    await tx.query(
      `INSERT INTO compliance.restricted_ingredient (tenant_id, id, name, name_norm, scope, restriction, reference, reason, effective_from, created_by)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8::date, $9)`,
      [id, name, normName(name!), scope, restriction, reference, reason ?? null, from, userId ?? null],
    );
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new DomainError('DUPLICATE', `${name} already has a ${scope} entry from ${from}`);
    throw e;
  }
  await audit(tx, 'compliance.restricted.add', 'compliance.restricted_ingredient', id, { name, scope, restriction, effectiveFrom: from });
  await emit(tx, 'compliance.restricted_ingredient', id, 'RestrictedIngredientAdded', { id, scope, effectiveFrom: from });
  return view((await tx.query(`SELECT ${COLS} FROM compliance.restricted_ingredient WHERE id = $1`, [id])).rows[0]!);
}

export async function withdrawRestricted(tx: Tx, id: string, body: unknown, canGlobal: boolean, userId?: string): Promise<RestrictedView> {
  assertId(id, 'restriction');
  const r = new Reader(body, ['reason']);
  const reason = r.str('reason', { min: 3, max: 300, required: true });
  r.done();
  const cur = await tx.query(`SELECT scope, status FROM compliance.restricted_ingredient WHERE id = $1 FOR UPDATE`, [id]);
  if (!cur.rows[0]) throw notFound('restriction');
  if (cur.rows[0].scope === 'GLOBAL' && !canGlobal) throw new DomainError('FORBIDDEN', 'only the global list maintainer can withdraw a global entry');
  if (cur.rows[0].status === 'WITHDRAWN') throw new DomainError('INVALID_STATE', 'the entry is already withdrawn');
  await tx.query(
    `UPDATE compliance.restricted_ingredient SET status = 'WITHDRAWN', withdrawn_at = now(), withdrawn_by = $2, withdraw_reason = $3 WHERE id = $1`,
    [id, userId ?? null, reason],
  );
  await audit(tx, 'compliance.restricted.withdraw', 'compliance.restricted_ingredient', id, { reason });
  return view((await tx.query(`SELECT ${COLS} FROM compliance.restricted_ingredient WHERE id = $1`, [id])).rows[0]!);
}

interface Hit {
  skuId: string;
  skuCode: string;
  skuName: string;
  ingredient: string;
  restriction: string;
  scope: string;
  reference: string;
  effectiveFrom: string;
}
async function hitsFor(tx: Tx, skuIds: readonly string[] | null, onDate: string): Promise<Hit[]> {
  const r = await tx.query(
    `SELECT s.id::text AS sku_id, s.code, s.name AS sku_name, i.name AS ingredient, ri.restriction, ri.scope, ri.reference, to_char(ri.effective_from,'YYYY-MM-DD') AS d
       FROM catalogue.sku_composition c JOIN catalogue.ingredient i ON i.tenant_id = c.tenant_id AND i.id = c.ingredient_id JOIN catalogue.sku s ON s.tenant_id = c.tenant_id AND s.id = c.sku_id
       JOIN compliance.restricted_ingredient ri ON ri.tenant_id = c.tenant_id AND ri.status = 'ACTIVE' AND ri.effective_from <= $2::date
        AND ri.name_norm = lower(regexp_replace(i.name, '[^A-Za-z0-9]', '', 'g'))
      WHERE ($1::uuid[] IS NULL OR s.id = ANY($1::uuid[])) ORDER BY s.code, i.name`,
    [skuIds ? [...skuIds] : null, onDate],
  );
  return r.rows.map((x) => ({
    skuId: x.sku_id,
    skuCode: x.code,
    skuName: x.sku_name,
    ingredient: x.ingredient,
    restriction: x.restriction,
    scope: x.scope,
    reference: x.reference,
    effectiveFrom: x.d,
  }));
}

/** Blocks a sale or purchase of a product holding a listed ingredient on the document date. BANNED and RESTRICTED both block here; a restricted item can be released by a rule (UC-329). */
export async function assertNoRestrictedIngredient(tx: Tx, skuIds: readonly string[], onDate: string): Promise<void> {
  if (!skuIds.length) return;
  const hits = await hitsFor(tx, [...new Set(skuIds)], onDate);
  if (!hits.length) return;
  const list = hits.map((h) => `${h.skuCode} (${h.ingredient}, ${h.restriction.toLowerCase()} from ${h.effectiveFrom}, ${h.reference})`).join('; ');
  throw new DomainError('RESTRICTED_INGREDIENT', `restricted ingredient: ${list}`, { products: hits });
}

/** The impact report: every active product with a listed ingredient and the stock of it on hand, by warehouse and batch. */
export async function restrictedImpact(tx: Tx, onDate?: string) {
  const d = onDate ?? (await today(tx));
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) throw fieldError('onDate', 'must be a date (YYYY-MM-DD)');
  const hits = await hitsFor(tx, null, d);
  const ids = [...new Set(hits.map((h) => h.skuId))];
  const stock = ids.length
    ? await tx.query(
        `SELECT b.sku_id::text, b.batch_id::text, coalesce(bt.batch_no, '') AS batch_no, w.code AS warehouse, b.on_hand::text AS qty
           FROM inventory.stock_balance b JOIN org.warehouse w ON w.tenant_id = b.tenant_id AND w.id = b.warehouse_id LEFT JOIN inventory.batch bt ON bt.tenant_id = b.tenant_id AND bt.id = b.batch_id
          WHERE b.sku_id = ANY($1::uuid[]) AND b.on_hand > 0 ORDER BY w.code, bt.batch_no`,
        [ids],
      )
    : { rows: [] as Record<string, string>[] };
  const rows = hits.map((h) => ({
    ...h,
    stock: stock.rows.filter((s) => s.sku_id === h.skuId).map((s) => ({ batchId: s.batch_id, batchNo: s.batch_no, warehouse: s.warehouse, qty: s.qty })),
  }));
  return { onDate: d, products: rows, affectedProducts: ids.length };
}
