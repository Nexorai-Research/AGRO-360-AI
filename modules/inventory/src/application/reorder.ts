import { DomainError, UUID_RE } from '#kernel';
import type { Tx } from '#kernel';
import { listAllProducts } from '#catalogue';
import { Reader, invalid, parseReorderRules } from '../domain/inventory.ts';
import type { ReorderRuleInput } from '../domain/inventory.ts';
import { assertInScope, audit, businessToday, inScope, notFound } from './common.ts';
import type { StockAccess } from './common.ts';
import { refreshLowStock } from './alerts.ts';

// UC-075 Reorder levels per product and branch (min <= reorder level <= max, plus a reorder quantity). A branch without its own rule falls back to the product's default
// rule (branch = null). The rules feed the low-stock alerts (UC-076). UC-302 adds a SUGGESTED reorder point computed from real sales history - a suggestion only, never saved
// automatically: the formula's service level and lead time are business decisions (M05-OD-04).

const ZERO = '00000000-0000-0000-0000-000000000000';

export interface ReorderRuleView {
  skuId: string;
  skuCode: string;
  skuName: string;
  /** null = the product default that every branch without its own rule uses. */
  branchId: string | null;
  branchName: string | null;
  minQty: string;
  reorderLevel: string;
  maxQty: string;
  reorderQty: string;
  updatedAt: string;
}
export async function listReorderRules(
  tx: Tx,
  a: StockAccess,
  f: { skuId?: string | undefined; branchId?: string | undefined; limit?: number | undefined; offset?: number | undefined },
): Promise<{ items: ReorderRuleView[]; total: number }> {
  const p: unknown[] = [];
  const where: string[] = [];
  const bind = (v: unknown): string => {
    p.push(v);
    return `$${p.length}`;
  };
  if (f.skuId !== undefined) {
    if (!UUID_RE.test(f.skuId)) throw invalid([{ field: 'skuId', message: 'must be an id' }]);
    where.push(`r.sku_id = ${bind(f.skuId.toLowerCase())}`);
  }
  if (f.branchId !== undefined) {
    if (!UUID_RE.test(f.branchId)) throw invalid([{ field: 'branchId', message: 'must be an id' }]);
    where.push(`r.branch_id = ${bind(f.branchId.toLowerCase())}`);
  }
  // A branch-scoped user sees the product defaults and the rules of their own branches only.
  if (a.scope.length > 0) where.push(`(r.branch_id = '${ZERO}' OR r.branch_id = ANY(${bind([...a.scope])}::uuid[]))`);
  const W = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const FROM = `inventory.reorder_rule r JOIN catalogue.sku s ON s.tenant_id = r.tenant_id AND s.id = r.sku_id LEFT JOIN org.branch br ON br.tenant_id = r.tenant_id AND br.id = r.branch_id`;
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${FROM} ${W}`, p)).rows[0]!.n);
  const r = await tx.query(
    `SELECT r.sku_id, s.code AS sku_code, s.name AS sku_name, r.branch_id, br.name AS branch_name, r.min_qty::text, r.reorder_level::text, r.max_qty::text, r.reorder_qty::text, r.updated_at
       FROM ${FROM} ${W} ORDER BY lower(s.name), s.code, br.name NULLS FIRST LIMIT ${Math.min(Math.max(f.limit ?? 200, 1), 500)} OFFSET ${Math.max(f.offset ?? 0, 0)}`,
    p,
  );
  return {
    total,
    items: r.rows.map((x) => ({
      skuId: x.sku_id,
      skuCode: x.sku_code,
      skuName: x.sku_name,
      branchId: x.branch_id === ZERO ? null : x.branch_id,
      branchName: x.branch_id === ZERO ? null : (x.branch_name ?? null),
      minQty: x.min_qty,
      reorderLevel: x.reorder_level,
      maxQty: x.max_qty,
      reorderQty: x.reorder_qty,
      updatedAt: (x.updated_at as Date).toISOString(),
    })),
  };
}

/** The rule that applies to a product at a branch, and where it came from. */
export async function effectiveRule(
  tx: Tx,
  skuId: string,
  branchId: string,
): Promise<{
  source: 'BRANCH' | 'DEFAULT' | 'PRODUCT' | 'NONE';
  minQty: string | null;
  reorderLevel: string | null;
  maxQty: string | null;
  reorderQty: string | null;
}> {
  const r = await tx.query(
    `SELECT r.branch_id, r.min_qty::text, r.reorder_level::text, r.max_qty::text, r.reorder_qty::text FROM inventory.reorder_rule r
      WHERE r.sku_id = $1 AND r.branch_id IN ($2, '${ZERO}') ORDER BY (r.branch_id = $2) DESC LIMIT 1`,
    [skuId, branchId],
  );
  const x = r.rows[0];
  if (x)
    return {
      source: x.branch_id === ZERO ? 'DEFAULT' : 'BRANCH',
      minQty: x.min_qty,
      reorderLevel: x.reorder_level,
      maxQty: x.max_qty,
      reorderQty: x.reorder_qty,
    };
  const s = await tx.query<{ reorder_level: string | null }>(`SELECT reorder_level::text FROM catalogue.sku WHERE id = $1`, [skuId]);
  if (!s.rows[0]) throw notFound('product');
  return s.rows[0].reorder_level
    ? { source: 'PRODUCT', minQty: null, reorderLevel: s.rows[0].reorder_level, maxQty: null, reorderQty: null }
    : { source: 'NONE', minQty: null, reorderLevel: null, maxQty: null, reorderQty: null };
}

async function save(tx: Tx, a: StockAccess, rules: readonly ReorderRuleInput[]): Promise<void> {
  const skuIds = [...new Set(rules.map((r) => r.skuId))];
  const found = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM catalogue.sku WHERE id = ANY($1::uuid[])`, [skuIds]);
  if (Number(found.rows[0]!.n) !== skuIds.length) throw new DomainError('NOT_FOUND', 'one or more products were not found');
  const branchIds = [...new Set(rules.flatMap((r) => (r.branchId ? [r.branchId] : [])))];
  if (branchIds.length > 0) {
    const b = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM org.branch WHERE id = ANY($1::uuid[])`, [branchIds]);
    if (Number(b.rows[0]!.n) !== branchIds.length) throw new DomainError('NOT_FOUND', 'one or more branches were not found');
  }
  for (const r of rules) {
    if (r.branchId) assertInScope(a.scope, r.branchId);
    else if (a.scope.length > 0) throw new DomainError('FORBIDDEN', 'the product default rule applies to every branch; it needs access to all branches');
    await tx.query(
      `INSERT INTO inventory.reorder_rule (tenant_id, sku_id, branch_id, min_qty, reorder_level, max_qty, reorder_qty, updated_by)
       VALUES (shared.current_tenant(), $1, $2, $3::numeric, $4::numeric, $5::numeric, $6::numeric, $7)
       ON CONFLICT (tenant_id, sku_id, branch_id) DO UPDATE SET min_qty = EXCLUDED.min_qty, reorder_level = EXCLUDED.reorder_level, max_qty = EXCLUDED.max_qty,
                                                                  reorder_qty = EXCLUDED.reorder_qty, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [r.skuId, r.branchId ?? ZERO, r.minQty, r.reorderLevel, r.maxQty, r.reorderQty, tx.ctx.actorId],
    );
  }
  await audit(tx, 'inventory.reorder.save', 'inventory.reorder_rule', undefined, { rules: rules.length });
  await refreshLowStock(tx, { skuIds, ...(branchIds.length > 0 && rules.every((r) => r.branchId) ? { branchIds } : {}) });
}

export async function saveReorderRules(tx: Tx, a: StockAccess, body: unknown): Promise<{ saved: number }> {
  const { rules } = parseReorderRules(body);
  const seen = new Set<string>();
  for (const r of rules) {
    const k = `${r.skuId}|${r.branchId ?? ''}`;
    if (seen.has(k)) throw invalid([{ field: 'rules', message: 'the same product and branch appears twice' }]);
    seen.add(k);
  }
  await save(tx, a, rules);
  return { saved: rules.length };
}

/** Bulk edit by category (UC-075 step 2): applies one rule to every product of the category (including sub-categories) for a branch, or as the default when no branch is given. */
export async function bulkReorderByCategory(tx: Tx, a: StockAccess, body: unknown): Promise<{ saved: number }> {
  const r = new Reader(body, ['categoryId', 'branchId', 'minQty', 'reorderLevel', 'maxQty', 'reorderQty']);
  const categoryId = r.uuid('categoryId');
  const branchId = r.uuid('branchId', true);
  r.done();
  const one = parseReorderRules({
    rules: [
      {
        skuId: categoryId,
        ...(branchId ? { branchId } : {}),
        minQty: r.body.minQty,
        reorderLevel: r.body.reorderLevel,
        maxQty: r.body.maxQty,
        reorderQty: r.body.reorderQty,
      },
    ],
  }).rules[0]!;
  const products = await listAllProducts(tx, { categoryId: categoryId!, status: 'ACTIVE' }, { canSeeCost: false, canRegulate: false }, 5000);
  if (products.length === 0) throw new DomainError('NOT_FOUND', 'no active products in that category');
  if (products.length > 5000) throw invalid([{ field: 'categoryId', message: 'too many products; narrow the category' }]);
  await save(
    tx,
    a,
    products.map((p) => ({ ...one, skuId: p.id })),
  );
  return { saved: products.length };
}

export async function deleteReorderRule(tx: Tx, a: StockAccess, skuId: string, branchId: string): Promise<void> {
  if (!UUID_RE.test(skuId) || !UUID_RE.test(branchId)) throw notFound('reorder rule');
  if (!inScope(a.scope, branchId)) throw notFound('reorder rule');
  const r = await tx.query(`DELETE FROM inventory.reorder_rule WHERE sku_id = $1 AND branch_id = $2`, [skuId, branchId]);
  if (!r.rowCount) throw notFound('reorder rule');
  await audit(tx, 'inventory.reorder.delete', 'inventory.reorder_rule', skuId, { branchId });
  await refreshLowStock(tx, { skuIds: [skuId], branchIds: [branchId] });
}

// ---- UC-302 suggested reorder point ------------------------------------------------------------------------------------------------------------
export interface ReorderSuggestion {
  skuId: string;
  branchId: string;
  windowDays: number;
  leadTimeDays: number;
  safetyDays: number;
  soldQty: string;
  avgDailyDemand: string;
  suggestedMinQty: string;
  suggestedReorderLevel: string;
  suggestedMaxQty: string;
  suggestedReorderQty: string;
  basis: string;
  /** Where the lead time came from: the caller's number, the supplier history (M06, through the port) or the default. */
  leadTimeSource: 'REQUESTED' | 'OBSERVED' | 'SUPPLIER_STATED' | 'DEFAULT';
}
/** UC-302: M06 supplies how long a product really takes to arrive; the API layer wires it (M05 does not import M06). */
export type LeadTimePort = (tx: Tx, skuId: string) => Promise<{ days: number; source: 'OBSERVED' | 'SUPPLIER_STATED' } | null>;
/**
 * Suggested reorder point from the product's own sales issues at a branch over the last `windowDays` days: demand/day x (lead time + safety days). It is derived from the
 * stock ledger (SALE_ISSUE movements), so it needs no sales tables. Returns zeros when there were no sales. Nothing is saved - the user accepts it into the rules (UC-075).
 */
export async function suggestReorder(
  tx: Tx,
  a: StockAccess,
  q: { skuId: string; branchId: string; windowDays?: number | undefined; leadTimeDays?: number | undefined; safetyDays?: number | undefined },
  leadTimeFor?: LeadTimePort,
): Promise<ReorderSuggestion> {
  if (!UUID_RE.test(q.skuId) || !UUID_RE.test(q.branchId)) throw invalid([{ field: 'skuId', message: 'skuId and branchId must be ids' }]);
  assertInScope(a.scope, q.branchId);
  const windowDays = q.windowDays ?? 90;
  let leadTimeDays = q.leadTimeDays ?? 7;
  let leadTimeSource: ReorderSuggestion['leadTimeSource'] = q.leadTimeDays !== undefined ? 'REQUESTED' : 'DEFAULT';
  if (q.leadTimeDays === undefined && leadTimeFor) {
    const lt = await leadTimeFor(tx, q.skuId);
    if (lt && Number.isInteger(lt.days) && lt.days >= 0 && lt.days <= 180) {
      leadTimeDays = lt.days;
      leadTimeSource = lt.source;
    }
  }
  const safetyDays = q.safetyDays ?? 3;
  const errs = [];
  if (!Number.isInteger(windowDays) || windowDays < 7 || windowDays > 365) errs.push({ field: 'windowDays', message: 'must be a whole number from 7 to 365' });
  if (!Number.isInteger(leadTimeDays) || leadTimeDays < 0 || leadTimeDays > 180)
    errs.push({ field: 'leadTimeDays', message: 'must be a whole number from 0 to 180' });
  if (!Number.isInteger(safetyDays) || safetyDays < 0 || safetyDays > 90) errs.push({ field: 'safetyDays', message: 'must be a whole number from 0 to 90' });
  if (errs.length) throw invalid(errs);
  const today = await businessToday(tx);
  const r = await tx.query<{ sold: string; per_day: string; lvl: string; mn: string; mx: string; qty: string }>(
    `WITH s AS (
       SELECT coalesce(sum(-m.qty_base), 0) AS sold
         FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
        WHERE m.sku_id = $1 AND w.branch_id = $2 AND m.movement_type = 'SALE_ISSUE' AND m.business_date > $3::date - $4::int AND m.business_date <= $3::date
     ), d AS (SELECT sold, sold / $4::numeric AS per_day FROM s)
     SELECT sold::text AS sold, round(per_day, 6)::text AS per_day,
            round(per_day * ($5::int + $6::int), 3)::text AS lvl, round(per_day * $6::int, 3)::text AS mn,
            round(per_day * ($5::int + $6::int) + per_day * ($5::int + $6::int), 3)::text AS mx, round(per_day * ($5::int + $6::int), 3)::text AS qty
       FROM d`,
    [q.skuId, q.branchId, today, windowDays, leadTimeDays, safetyDays],
  );
  const x = r.rows[0]!;
  return {
    skuId: q.skuId,
    branchId: q.branchId,
    windowDays,
    leadTimeDays,
    leadTimeSource,
    safetyDays,
    soldQty: x.sold,
    avgDailyDemand: x.per_day,
    suggestedMinQty: x.mn,
    suggestedReorderLevel: x.lvl,
    suggestedMaxQty: x.mx,
    suggestedReorderQty: x.qty,
    basis: `reorder level = daily demand x (lead time + safety days); minimum = daily demand x safety days; reorder quantity = one cycle of demand over lead time + safety days; maximum = level + reorder quantity. Demand is the average of SALE_ISSUE over ${windowDays} days. A suggestion only (M05-OD-04).`,
  };
}

// ---- UC-076 one-click purchase requisition from a low-stock alert -------------------------------------------------------------------------------
export interface LowStockRequisitionDraft {
  alertId: string;
  skuId: string;
  branchId: string;
  qty: string;
  basis: string;
}
/**
 * What to order for an OPEN low-stock alert: the rule's reorder quantity, else up to the maximum, else up to the reorder level. The caller (API layer) raises the purchase requisition
 * through M06; inventory never imports procurement.
 */
export async function lowStockRequisitionDraft(tx: Tx, a: StockAccess, alertId: string): Promise<LowStockRequisitionDraft> {
  if (!UUID_RE.test(alertId)) throw notFound('alert');
  const r = await tx.query<{ sku_id: string; branch_id: string; qty: string; status: string; alert_type: string }>(
    `SELECT sku_id, branch_id, qty::text, status, alert_type FROM inventory.alert WHERE id = $1`,
    [alertId],
  );
  const x = r.rows[0];
  if (!x || !inScope(a.scope, x.branch_id) || x.alert_type !== 'LOW_STOCK') throw notFound('alert');
  if (x.status !== 'OPEN') throw new DomainError('INVALID_TRANSITION', 'the alert is closed; stock is back above the reorder level');
  const rule = await effectiveRule(tx, x.sku_id, x.branch_id);
  const have = Number(x.qty);
  let need = 0;
  let basis = '';
  if (rule.reorderQty && Number(rule.reorderQty) > 0) {
    need = Number(rule.reorderQty);
    basis = 'the reorder quantity of the rule';
  } else if (rule.maxQty && Number(rule.maxQty) > have) {
    need = Number(rule.maxQty) - have;
    basis = 'up to the maximum level';
  } else if (rule.reorderLevel && Number(rule.reorderLevel) > have) {
    need = Number(rule.reorderLevel) - have;
    basis = 'up to the reorder level';
  }
  if (need <= 0) throw invalid([{ field: 'alertId', message: 'no quantity can be worked out; set a reorder quantity or maximum for this product' }]);
  return { alertId, skuId: x.sku_id, branchId: x.branch_id, qty: need.toFixed(6).replace(/\.?0+$/, ''), basis };
}

// ---- M15 read port (ADR 0018): the demand history and stock position the AI forecast needs. Read-only; M15 never reads inventory tables itself. -----------------------------
export interface DemandSeries {
  skuId: string;
  branchId: string;
  periodDays: number;
  /** Oldest first; units sold (SALE_ISSUE) per period, up to and including today. A period with no sale is a real 0. */
  history: number[];
  onHand: string;
  reserved: string;
  /** First business date with any stock movement of this product at this branch; periods before it are not history. */
  firstMovementDate: string | null;
  /** Stock-weighted average cost per base unit of what is on hand now; null without inventory.value.view or with no stock. */
  avgCost: string | null;
}
export async function demandSeries(
  tx: Tx,
  a: StockAccess,
  q: { skuId: string; branchId: string; periods: number; periodDays?: number | undefined },
): Promise<DemandSeries> {
  if (!UUID_RE.test(q.skuId) || !UUID_RE.test(q.branchId)) throw invalid([{ field: 'skuId', message: 'skuId and branchId must be ids' }]);
  assertInScope(a.scope, q.branchId);
  const periodDays = q.periodDays ?? 7;
  if (!Number.isInteger(periodDays) || periodDays < 1 || periodDays > 31) throw invalid([{ field: 'periodDays', message: 'must be 1 to 31' }]);
  if (!Number.isInteger(q.periods) || q.periods < 1 || q.periods > 160) throw invalid([{ field: 'periods', message: 'must be 1 to 160' }]);
  const today = await businessToday(tx);
  const r = await tx.query<{ idx: number; sold: string }>(
    `SELECT (($1::date - m.business_date) / $2::int)::int AS idx, sum(-m.qty_base)::text AS sold
       FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE m.sku_id = $3 AND w.branch_id = $4 AND m.movement_type = 'SALE_ISSUE'
        AND m.business_date <= $1::date AND m.business_date > $1::date - ($2::int * $5::int)
      GROUP BY 1`,
    [today, periodDays, q.skuId, q.branchId, q.periods],
  );
  const history = Array<number>(q.periods).fill(0);
  for (const x of r.rows) if (x.idx >= 0 && x.idx < q.periods) history[q.periods - 1 - x.idx] = Number(x.sold);
  const b = await tx.query<{ on_hand: string; reserved: string; cost: string | null }>(
    `SELECT coalesce(sum(sb.on_hand),0)::text AS on_hand, coalesce(sum(sb.reserved),0)::text AS reserved,
            (sum(sb.on_hand * sb.avg_cost) / nullif(sum(sb.on_hand), 0))::numeric(19,6)::text AS cost
       FROM inventory.stock_balance sb JOIN org.warehouse w ON w.tenant_id = sb.tenant_id AND w.id = sb.warehouse_id
      WHERE sb.sku_id = $1 AND w.branch_id = $2`,
    [q.skuId, q.branchId],
  );
  const f = await tx.query<{ d: string | null }>(
    `SELECT to_char(min(m.business_date),'YYYY-MM-DD') AS d FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE m.sku_id = $1 AND w.branch_id = $2`,
    [q.skuId, q.branchId],
  );
  return {
    skuId: q.skuId,
    branchId: q.branchId,
    periodDays,
    history,
    onHand: b.rows[0]!.on_hand,
    reserved: b.rows[0]!.reserved,
    avgCost: a.canSeeValue ? (b.rows[0]!.cost ?? null) : null,
    firstMovementDate: f.rows[0]?.d ?? null,
  };
}
