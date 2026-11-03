import { UUID_RE } from '#kernel';
import type { Tx } from '#kernel';
import { getCostingMethod } from '#org';
import { invalid } from '../domain/inventory.ts';
import { businessToday } from './common.ts';
import type { StockAccess } from './common.ts';

// UC-079 Stock valuation and the balance integrity check (UC-067 acceptance "balance invariant holds", D2705 section 9).
// Weighted-average costing: every inward movement carries its cost and every outward movement is stamped with the average at issue, so inventory value at any date is
//   value = sum(qty_base x unit_cost) over the movements up to that date,
// which is exactly the on-hand x average projection (avg' = (q x avg + in x cost) / (q + in); an issue removes qty x avg). Past dates therefore need no replay.
// FIFO cost layers (the second option of UC-079 / UC-306) are NOT built: when FIFO is the franchise's method the report says so instead of pretending.

export interface ValuationRow {
  skuId: string;
  skuCode: string;
  skuName: string;
  branchId: string;
  branchName: string;
  warehouseId: string | null;
  warehouseCode: string | null;
  qty: string;
  avgCost: string | null;
  value: string;
}
export interface ValuationReport {
  asOn: string;
  groupBy: 'sku' | 'warehouse';
  costingMethod: string;
  valuedBy: 'WEIGHTED_AVERAGE';
  warning: string | null;
  totalQty: string;
  totalValue: string;
  rows: ValuationRow[];
}
export async function valuation(
  tx: Tx,
  a: StockAccess,
  f: { asOn?: string | undefined; branchId?: string | undefined; groupBy?: string | undefined; includeZero?: boolean | undefined },
): Promise<ValuationReport> {
  const today = await businessToday(tx);
  const errs = [];
  const asOn = f.asOn ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOn)) errs.push({ field: 'asOn', message: 'must be a date like 2026-04-01' });
  else if (asOn > today) errs.push({ field: 'asOn', message: 'cannot be in the future' });
  if (f.branchId !== undefined && !UUID_RE.test(f.branchId)) errs.push({ field: 'branchId', message: 'must be an id' });
  const groupBy: 'sku' | 'warehouse' = f.groupBy === 'warehouse' ? 'warehouse' : 'sku';
  if (f.groupBy !== undefined && f.groupBy !== 'sku' && f.groupBy !== 'warehouse') errs.push({ field: 'groupBy', message: 'must be sku or warehouse' });
  if (errs.length) throw invalid(errs);
  const method = await getCostingMethod(tx, asOn);
  const p: unknown[] = [asOn, f.branchId?.toLowerCase() ?? null, a.scope.length > 0 ? [...a.scope] : null];
  const byWh = groupBy === 'warehouse';
  const r = await tx.query(
    `SELECT s.id AS sku_id, s.code AS sku_code, s.name AS sku_name, w.branch_id, br.name AS branch_name, ${byWh ? 'w.id AS warehouse_id, w.code AS wh_code,' : 'NULL::uuid AS warehouse_id, NULL::text AS wh_code,'}
            sum(m.qty_base)::text AS qty, round(sum(m.qty_base * coalesce(m.unit_cost, 0)), 4)::text AS value
       FROM inventory.stock_movement m
       JOIN catalogue.sku s ON s.tenant_id = m.tenant_id AND s.id = m.sku_id
       JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
       JOIN org.branch br ON br.tenant_id = w.tenant_id AND br.id = w.branch_id
      WHERE m.business_date <= $1::date AND ($2::uuid IS NULL OR w.branch_id = $2) AND ($3::uuid[] IS NULL OR w.branch_id = ANY($3))
      GROUP BY s.id, s.code, s.name, w.branch_id, br.name ${byWh ? ', w.id, w.code' : ''}
     ${f.includeZero ? '' : 'HAVING sum(m.qty_base) <> 0'}
      ORDER BY lower(s.name), s.code, br.name ${byWh ? ', w.code' : ''}`,
    p,
  );
  const rows: ValuationRow[] = r.rows.map((x) => {
    const q = Number(x.qty);
    const v = Number(x.value);
    return {
      skuId: x.sku_id,
      skuCode: x.sku_code,
      skuName: x.sku_name,
      branchId: x.branch_id,
      branchName: x.branch_name,
      warehouseId: x.warehouse_id ?? null,
      warehouseCode: x.wh_code ?? null,
      qty: x.qty,
      avgCost: q === 0 ? null : (v / q).toFixed(6),
      value: x.value,
    };
  });
  // Totals are summed by the database (numeric, exact) rather than as JS floats.
  const tot = await tx.query<{ q: string; v: string }>(
    `SELECT coalesce(sum(m.qty_base), 0)::text AS q, round(coalesce(sum(m.qty_base * coalesce(m.unit_cost, 0)), 0), 4)::text AS v
       FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE m.business_date <= $1::date AND ($2::uuid IS NULL OR w.branch_id = $2) AND ($3::uuid[] IS NULL OR w.branch_id = ANY($3))`,
    p,
  );
  return {
    asOn,
    groupBy,
    costingMethod: method,
    valuedBy: 'WEIGHTED_AVERAGE',
    warning:
      method === 'FIFO' ? 'The franchise costing method is FIFO but FIFO cost layers are not built yet; this report is valued at the weighted average.' : null,
    totalQty: tot.rows[0]!.q,
    totalValue: tot.rows[0]!.v,
    rows,
  };
}

export interface IntegrityIssue {
  warehouseId: string;
  skuId: string;
  batchId: string;
  onHand: string;
  ledgerSum: string;
}
/** Balance integrity (D2705 section 9): for every (warehouse, product, batch) the sum of movements must equal on_hand. Lists mismatches; empty means no drift. */
export async function checkBalanceIntegrity(tx: Tx): Promise<{ checked: number; issues: IntegrityIssue[] }> {
  const r = await tx.query<{ warehouse_id: string; sku_id: string; batch_id: string; on_hand: string; ledger_sum: string }>(
    `SELECT coalesce(b.warehouse_id, l.warehouse_id)::text AS warehouse_id, coalesce(b.sku_id, l.sku_id)::text AS sku_id, coalesce(b.batch_id, l.batch_id)::text AS batch_id,
            coalesce(b.on_hand, 0)::text AS on_hand, coalesce(l.s, 0)::text AS ledger_sum
       FROM inventory.stock_balance b
       FULL JOIN (SELECT warehouse_id, sku_id, batch_id, sum(qty_base) AS s FROM inventory.stock_movement GROUP BY warehouse_id, sku_id, batch_id) l
         ON l.warehouse_id = b.warehouse_id AND l.sku_id = b.sku_id AND l.batch_id = b.batch_id
      WHERE coalesce(b.on_hand, 0) <> coalesce(l.s, 0)`,
  );
  const n = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM inventory.stock_balance`);
  return {
    checked: Number(n.rows[0]!.n),
    issues: r.rows.map((x) => ({ warehouseId: x.warehouse_id, skuId: x.sku_id, batchId: x.batch_id, onHand: x.on_hand, ledgerSum: x.ledger_sum })),
  };
}
