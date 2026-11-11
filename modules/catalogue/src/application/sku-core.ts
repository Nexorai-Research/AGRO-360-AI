import { uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { notFound } from './common.ts';

// Low-level pieces shared by the product operations: loading the SKU row and the field-level history writer (UC-048).

export interface SkuRow {
  id: string;
  code: string;
  name: string;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  version: number;
  category_id: string | null;
  brand_id: string | null;
  manufacturer_id: string | null;
  group_id: string | null;
  base_uom_id: string;
  pack_size: string | null;
  pack_uom_id: string | null;
  batch_tracked: boolean;
  expiry_tracked: boolean;
  shelf_life_months: number | null;
  mrp_controlled: boolean;
  sellable: boolean;
  purchasable: boolean;
  regulated_type: string;
  sale_blocked: boolean;
  banned: boolean;
  requires_recommendation: boolean;
  requires_farmer_id: boolean;
  is_subsidized: boolean;
  subsidy_note: string | null;
  max_qty_per_customer_day: string | null;
  reorder_level: string | null;
  local_name: string | null;
  grade: string | null;
  npk_n: string | null;
  npk_p: string | null;
  npk_k: string | null;
  crop: string | null;
  variety: string | null;
}

export async function loadSku(tx: Tx, id: string, forUpdate = false): Promise<SkuRow> {
  const r = await tx.query<SkuRow>(`SELECT * FROM catalogue.sku WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [id]);
  if (!r.rows[0]) throw notFound('product');
  return r.rows[0];
}

export type HistoryAction = 'CREATE' | 'UPDATE' | 'ACTIVATE' | 'DEACTIVATE' | 'ARCHIVE' | 'PRICE' | 'TAX' | 'UNIT' | 'COMPOSITION' | 'BARCODE' | 'COMPLIANCE';
export interface HistoryChange {
  field: string;
  oldValue: string | null;
  newValue: string | null;
  sensitive?: boolean;
}
/** Appends one row per changed field: who (the request actor), when (database clock), old and new value (UC-048). Cost values are flagged so reads can mask them. */
export async function writeHistory(tx: Tx, skuId: string, action: HistoryAction, changes: readonly HistoryChange[], reason?: string | null): Promise<void> {
  for (const c of changes) {
    await tx.query(
      `INSERT INTO catalogue.sku_history (tenant_id, id, sku_id, changed_by, action, field, old_value, new_value, sensitive, reason)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [uuidv7(), skuId, tx.ctx.actorId, action, c.field, c.oldValue, c.newValue, c.sensitive ?? false, reason ?? null],
    );
  }
}
export const asText = (v: unknown): string | null => (v === null || v === undefined ? null : typeof v === 'string' ? v : String(v));

/** SKUs that count against the plan: everything except ARCHIVED (open decision M04-OD-03). */
export async function countedSkus(tx: Tx): Promise<number> {
  const r = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM catalogue.sku WHERE status <> 'ARCHIVED'`);
  return Number(r.rows[0]!.n);
}
