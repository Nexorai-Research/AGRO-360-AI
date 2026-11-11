import { DomainError, UUID_RE } from '#kernel';
import type { Tx } from '#kernel';
import { Reader, invalid } from '../domain/inventory.ts';
import { assertInScope, audit, businessToday, inScope, notFound } from './common.ts';
import type { StockAccess } from './common.ts';

// UC-303 safety stock policy per product and branch, UC-304 economic order quantity and lot sizing. Both produce SUGGESTIONS from the stock ledger; nothing changes stock or
// reorder rules until the user saves a policy (the service level, ordering and holding costs are business decisions - M05-OD-04).

const ZERO = '00000000-0000-0000-0000-000000000000';
const Z: Readonly<Record<string, number>> = { '0.90': 1.2816, '0.95': 1.6449, '0.97': 1.8808, '0.98': 2.0537, '0.99': 2.3263 };

export interface PolicyView {
  skuId: string;
  skuCode: string;
  skuName: string;
  branchId: string | null;
  safetyQty: string;
  orderingCost: string | null;
  holdingCost: string | null;
  minLot: string;
  lotMultiple: string;
  /** Sellable stock available at the branch now (every branch for a product-wide policy) and whether it has fallen to or below the safety quantity. */
  available: string;
  belowSafety: boolean;
}

export async function listPolicies(
  tx: Tx,
  a: StockAccess,
  f: { skuId?: string | undefined; branchId?: string | undefined; belowSafety?: boolean | undefined },
): Promise<PolicyView[]> {
  if (f.skuId !== undefined && !UUID_RE.test(f.skuId)) throw invalid([{ field: 'skuId', message: 'must be an id' }]);
  if (f.branchId !== undefined && !UUID_RE.test(f.branchId)) throw invalid([{ field: 'branchId', message: 'must be an id' }]);
  const r = await tx.query(
    `SELECT p.sku_id::text, s.code, s.name, p.branch_id::text, p.safety_qty::text, p.ordering_cost::text, p.holding_cost::text, p.min_lot::text, p.lot_multiple::text,
            (SELECT coalesce(sum(b.on_hand - b.reserved), 0) FROM inventory.stock_balance b JOIN org.warehouse w ON w.tenant_id = b.tenant_id AND w.id = b.warehouse_id
              WHERE b.sku_id = p.sku_id AND w.sellable AND (p.branch_id = '${ZERO}' OR w.branch_id = p.branch_id) AND ($3::uuid[] IS NULL OR w.branch_id = ANY($3)))::text AS available
       FROM inventory.planning_policy p JOIN catalogue.sku s ON s.tenant_id = p.tenant_id AND s.id = p.sku_id
      WHERE ($1::uuid IS NULL OR p.sku_id = $1) AND ($2::uuid IS NULL OR p.branch_id = $2) AND ($3::uuid[] IS NULL OR p.branch_id = '${ZERO}' OR p.branch_id = ANY($3))
      ORDER BY lower(s.name), s.code, p.branch_id`,
    [f.skuId ?? null, f.branchId ?? null, a.scope.length > 0 ? [...a.scope] : null],
  );
  const out = r.rows.map((x) => ({
    skuId: x.sku_id,
    skuCode: x.code,
    skuName: x.name,
    branchId: x.branch_id === ZERO ? null : x.branch_id,
    safetyQty: x.safety_qty,
    orderingCost: x.ordering_cost ?? null,
    holdingCost: x.holding_cost ?? null,
    minLot: x.min_lot,
    lotMultiple: x.lot_multiple,
    available: x.available,
    belowSafety: Number(x.available) <= Number(x.safety_qty) && Number(x.safety_qty) > 0,
  }));
  return f.belowSafety ? out.filter((p) => p.belowSafety) : out;
}

export async function savePolicy(tx: Tx, a: StockAccess, body: unknown): Promise<PolicyView> {
  const r = new Reader(body, ['skuId', 'branchId', 'safetyQty', 'orderingCost', 'holdingCost', 'minLot', 'lotMultiple']);
  const skuId = r.uuid('skuId');
  const branchId = r.uuid('branchId', true);
  const hasSafety = r.has('safetyQty');
  const safety = hasSafety ? r.cost('safetyQty') : '0';
  const ordering = r.cost('orderingCost', true);
  const holding = r.cost('holdingCost', true);
  const minLot = r.has('minLot') ? r.cost('minLot') : '0';
  const multiple = r.has('lotMultiple') ? r.cost('lotMultiple') : '0';
  if (r.errs.length) throw invalid(r.errs);
  if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [skuId])).rows[0]) throw notFound('product');
  if (branchId) {
    if (!(await tx.query(`SELECT 1 FROM org.branch WHERE id = $1`, [branchId])).rows[0]) throw notFound('branch');
    assertInScope(a.scope, branchId);
  } else if (a.scope.length > 0) throw new DomainError('FORBIDDEN', 'a policy for every branch needs access to all branches');
  await tx.query(
    `INSERT INTO inventory.planning_policy (tenant_id, sku_id, branch_id, safety_qty, ordering_cost, holding_cost, min_lot, lot_multiple, updated_by)
     VALUES (shared.current_tenant(), $1, $2, $3::numeric, $4::numeric, $5::numeric, $6::numeric, $7::numeric, $8)
     ON CONFLICT (tenant_id, sku_id, branch_id) DO UPDATE SET safety_qty = EXCLUDED.safety_qty, ordering_cost = EXCLUDED.ordering_cost, holding_cost = EXCLUDED.holding_cost,
       min_lot = EXCLUDED.min_lot, lot_multiple = EXCLUDED.lot_multiple, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [skuId, branchId ?? ZERO, safety, ordering ?? null, holding ?? null, minLot, multiple, tx.ctx.actorId],
  );
  await audit(tx, 'inventory.policy.save', 'inventory.planning_policy', skuId, { branchId: branchId ?? null, safetyQty: safety });
  return (await listPolicies(tx, a, { skuId: skuId!, ...(branchId ? { branchId } : {}) })).find((p) => p.branchId === (branchId ?? null))!;
}

export async function deletePolicy(tx: Tx, a: StockAccess, skuId: string, branchId: string | null): Promise<void> {
  if (!UUID_RE.test(skuId) || (branchId !== null && !UUID_RE.test(branchId))) throw notFound('policy');
  if (branchId ? !inScope(a.scope, branchId) : a.scope.length > 0) throw notFound('policy');
  const d = await tx.query(`DELETE FROM inventory.planning_policy WHERE sku_id = $1 AND branch_id = $2`, [skuId, branchId ?? ZERO]);
  if (!d.rowCount) throw notFound('policy');
  await audit(tx, 'inventory.policy.delete', 'inventory.planning_policy', skuId, { branchId });
}

export interface SafetySuggestion {
  skuId: string;
  branchId: string;
  windowDays: number;
  leadTimeDays: number;
  serviceLevel: string;
  avgDailyDemand: string;
  demandStdDev: string;
  suggestedSafetyQty: string;
  basis: string;
}
/** Safety stock = z x standard deviation of daily demand x square root of the lead time, from SALE_ISSUE movements at the branch. A suggestion only. */
export async function suggestSafetyStock(
  tx: Tx,
  a: StockAccess,
  q: { skuId: string; branchId: string; windowDays?: number | undefined; leadTimeDays?: number | undefined; serviceLevel?: string | undefined },
): Promise<SafetySuggestion> {
  if (!UUID_RE.test(q.skuId) || !UUID_RE.test(q.branchId)) throw invalid([{ field: 'skuId', message: 'skuId and branchId must be ids' }]);
  assertInScope(a.scope, q.branchId);
  const windowDays = q.windowDays ?? 90;
  const leadTimeDays = q.leadTimeDays ?? 7;
  const level = q.serviceLevel ?? '0.95';
  const errs = [];
  if (!Number.isInteger(windowDays) || windowDays < 14 || windowDays > 365)
    errs.push({ field: 'windowDays', message: 'must be a whole number from 14 to 365' });
  if (!Number.isInteger(leadTimeDays) || leadTimeDays < 1 || leadTimeDays > 180)
    errs.push({ field: 'leadTimeDays', message: 'must be a whole number from 1 to 180' });
  if (!(level in Z)) errs.push({ field: 'serviceLevel', message: `must be one of ${Object.keys(Z).join(', ')}` });
  if (errs.length) throw invalid(errs);
  const today = await businessToday(tx);
  const r = await tx.query<{ mean: string; sd: string }>(
    `WITH d AS (SELECT generate_series($3::date - $4::int + 1, $3::date, '1 day')::date AS day),
          s AS (SELECT m.business_date AS day, sum(-m.qty_base) AS q FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
                 WHERE m.sku_id = $1 AND w.branch_id = $2 AND m.movement_type = 'SALE_ISSUE' AND m.business_date > $3::date - $4::int AND m.business_date <= $3::date GROUP BY 1)
     SELECT coalesce(avg(coalesce(s.q, 0)), 0)::text AS mean, coalesce(stddev_pop(coalesce(s.q, 0)), 0)::text AS sd FROM d LEFT JOIN s ON s.day = d.day`,
    [q.skuId, q.branchId, today, windowDays],
  );
  const mean = Number(r.rows[0]!.mean);
  const sd = Number(r.rows[0]!.sd);
  const safety = Z[level]! * sd * Math.sqrt(leadTimeDays);
  return {
    skuId: q.skuId,
    branchId: q.branchId,
    windowDays,
    leadTimeDays,
    serviceLevel: level,
    avgDailyDemand: mean.toFixed(6),
    demandStdDev: sd.toFixed(6),
    suggestedSafetyQty: safety.toFixed(3),
    basis: `safety stock = z(${level}) x daily demand deviation x sqrt(lead time ${leadTimeDays} days), from SALE_ISSUE over ${windowDays} days. A suggestion only; save it as the policy to use it.`,
  };
}

export interface LotSuggestion {
  skuId: string;
  branchId: string;
  annualDemand: string;
  orderingCost: string;
  holdingCostPerUnitYear: string;
  economicOrderQty: string;
  suggestedLot: string;
  ordersPerYear: string;
  daysBetweenOrders: string;
  basis: string;
}
/** EOQ = sqrt(2 x annual demand x ordering cost / holding cost per unit per year), then raised to the minimum lot and rounded up to the lot multiple. A suggestion only. */
export async function suggestLotSize(
  tx: Tx,
  a: StockAccess,
  q: { skuId: string; branchId: string; windowDays?: number | undefined; orderingCost?: string | undefined; holdingCost?: string | undefined },
): Promise<LotSuggestion> {
  if (!UUID_RE.test(q.skuId) || !UUID_RE.test(q.branchId)) throw invalid([{ field: 'skuId', message: 'skuId and branchId must be ids' }]);
  assertInScope(a.scope, q.branchId);
  const windowDays = q.windowDays ?? 365;
  if (!Number.isInteger(windowDays) || windowDays < 30 || windowDays > 730)
    throw invalid([{ field: 'windowDays', message: 'must be a whole number from 30 to 730' }]);
  const money = /^\d{1,13}(\.\d{1,4})?$/;
  for (const [f, v] of [
    ['orderingCost', q.orderingCost],
    ['holdingCost', q.holdingCost],
  ] as const)
    if (v !== undefined && !money.test(v)) throw invalid([{ field: f, message: 'must be an amount written as text' }]);
  const pol = await tx.query<{ branch_id: string; ordering_cost: string | null; holding_cost: string | null; min_lot: string; lot_multiple: string }>(
    `SELECT branch_id::text, ordering_cost::text, holding_cost::text, min_lot::text, lot_multiple::text FROM inventory.planning_policy WHERE sku_id = $1 AND branch_id IN ($2, '${ZERO}')
      ORDER BY (branch_id = $2) DESC LIMIT 1`,
    [q.skuId, q.branchId],
  );
  const p = pol.rows[0];
  const S = Number(q.orderingCost ?? p?.ordering_cost ?? NaN);
  const H = Number(q.holdingCost ?? p?.holding_cost ?? NaN);
  if (!Number.isFinite(S) || !Number.isFinite(H) || H <= 0)
    throw new DomainError(
      'POLICY_INCOMPLETE',
      'EOQ needs an ordering cost and a holding cost per unit per year: save them in the policy or pass them in the request',
    );
  const today = await businessToday(tx);
  const d = await tx.query<{ sold: string }>(
    `SELECT coalesce(sum(-m.qty_base), 0)::text AS sold FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE m.sku_id = $1 AND w.branch_id = $2 AND m.movement_type = 'SALE_ISSUE' AND m.business_date > $3::date - $4::int AND m.business_date <= $3::date`,
    [q.skuId, q.branchId, today, windowDays],
  );
  const D = (Number(d.rows[0]!.sold) * 365) / windowDays;
  const eoq = D > 0 ? Math.sqrt((2 * D * S) / H) : 0;
  let lot = Math.max(eoq, Number(p?.min_lot ?? 0));
  const mult = Number(p?.lot_multiple ?? 0);
  if (mult > 0) lot = Math.ceil(lot / mult) * mult;
  return {
    skuId: q.skuId,
    branchId: q.branchId,
    annualDemand: D.toFixed(3),
    orderingCost: S.toFixed(2),
    holdingCostPerUnitYear: H.toFixed(4),
    economicOrderQty: eoq.toFixed(3),
    suggestedLot: lot.toFixed(3),
    ordersPerYear: lot > 0 ? (D / lot).toFixed(2) : '0.00',
    daysBetweenOrders: D > 0 && lot > 0 ? ((lot / D) * 365).toFixed(1) : '0.0',
    basis: `EOQ = sqrt(2 x ${D.toFixed(1)} x ${S.toFixed(2)} / ${H.toFixed(4)}), annual demand scaled from ${windowDays} days of SALE_ISSUE; then at least the minimum lot and rounded up to the lot multiple. A suggestion only.`,
  };
}
