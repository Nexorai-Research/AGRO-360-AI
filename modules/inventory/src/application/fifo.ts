import { UUID_RE, add, dec, mul, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { invalid } from '../domain/inventory.ts';
import { businessToday } from './common.ts';
import type { StockAccess } from './common.ts';

// UC-079 / UC-306 FIFO view and the damaged-stock value report (UC-080). Both are computed from the append-only movement ledger, so they need no new tables and any past date works.
// FIFO: per product and warehouse the inward movements form cost layers (oldest first); outward movements consume the oldest layers; what remains is valued at its own layer cost.
// This is a REPORT beside the weighted-average valuation: the books and COGS on invoices stay at weighted average (switching the posting method is an owner decision, CR-35).

export interface FifoLayer {
  receivedOn: string;
  qty: string;
  unitCost: string;
  value: string;
}
export interface FifoRow {
  skuId: string;
  skuCode: string;
  skuName: string;
  warehouseId: string;
  qty: string;
  value: string;
  layers: FifoLayer[];
}
export interface FifoReport {
  asOn: string;
  basis: string;
  totalQty: string;
  totalValue: string;
  rows: FifoRow[];
}
export async function fifoValuation(tx: Tx, a: StockAccess, f: { asOn?: string | undefined; branchId?: string | undefined }): Promise<FifoReport> {
  const today = await businessToday(tx);
  const asOn = f.asOn ?? today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOn) || asOn > today) throw invalid([{ field: 'asOn', message: 'must be a date up to today' }]);
  if (f.branchId !== undefined && !UUID_RE.test(f.branchId)) throw invalid([{ field: 'branchId', message: 'must be an id' }]);
  const r = await tx.query(
    `SELECT m.sku_id, s.code AS sku_code, s.name AS sku_name, m.warehouse_id, to_char(m.business_date,'YYYY-MM-DD') AS d, m.qty_base::text AS qty, coalesce(m.unit_cost, 0)::text AS cost
       FROM inventory.stock_movement m JOIN catalogue.sku s ON s.tenant_id = m.tenant_id AND s.id = m.sku_id JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE m.business_date <= $1::date AND ($2::uuid IS NULL OR w.branch_id = $2) AND ($3::uuid[] IS NULL OR w.branch_id = ANY($3))
      ORDER BY m.warehouse_id, m.sku_id, m.posted_at, m.id`,
    [asOn, f.branchId?.toLowerCase() ?? null, a.scope.length > 0 ? [...a.scope] : null],
  );
  const groups = new Map<string, { head: Record<string, any>; layers: { d: string; qty: ReturnType<typeof dec>; cost: string }[] }>();
  for (const x of r.rows) {
    const k = `${x.warehouse_id}|${x.sku_id}`;
    const g = groups.get(k) ?? { head: x, layers: [] };
    groups.set(k, g);
    const q = dec(x.qty);
    if (q > 0n) g.layers.push({ d: x.d, qty: q, cost: x.cost });
    else {
      let out = -q;
      while (out > 0n && g.layers.length) {
        const l = g.layers[0]!;
        if (l.qty <= out) {
          out = out - l.qty;
          g.layers.shift();
        } else {
          l.qty = l.qty - out;
          out = 0n;
        }
      }
    }
  }
  const rows: FifoRow[] = [];
  let tq = dec('0');
  let tv = dec('0');
  for (const g of groups.values()) {
    if (!g.layers.length) continue;
    const layers = g.layers.map((l) => ({ receivedOn: l.d, qty: toFixed(l.qty, 6), unitCost: l.cost, value: toFixed(mul(l.qty, dec(l.cost)), 4) }));
    const qty = g.layers.reduce((s, l) => add(s, l.qty), dec('0'));
    const value = layers.reduce((s, l) => add(s, dec(l.value)), dec('0'));
    tq = add(tq, qty);
    tv = add(tv, value);
    rows.push({
      skuId: g.head.sku_id,
      skuCode: g.head.sku_code,
      skuName: g.head.sku_name,
      warehouseId: g.head.warehouse_id,
      qty: toFixed(qty, 6),
      value: toFixed(value, 4),
      layers,
    });
  }
  return {
    asOn,
    basis:
      'FIFO layers from the movement ledger, per product and warehouse. A report beside the weighted-average valuation; posting and invoice COGS stay at weighted average (CR-35).',
    totalQty: toFixed(tq, 6),
    totalValue: toFixed(tv, 4),
    rows,
  };
}

export interface DamageRow {
  skuId: string;
  skuCode: string;
  skuName: string;
  branchId: string;
  onHandQty: string;
  onHandValue: string;
  writtenOffQty: string;
  writtenOffValue: string;
}
/** UC-080 damage value report: stock now sitting in damaged warehouses and what was written off (DAMAGE_WRITEOFF) in the period, at ledger cost. */
export async function damageValueReport(
  tx: Tx,
  a: StockAccess,
  f: { from?: string | undefined; to?: string | undefined },
): Promise<{ from: string; to: string; rows: DamageRow[] }> {
  const today = await businessToday(tx);
  const from = f.from ?? '1970-01-01';
  const to = f.to ?? today;
  for (const [k, v] of [
    ['from', from],
    ['to', to],
  ] as const)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) throw invalid([{ field: k, message: 'must be a date like 2026-04-01' }]);
  if (from > to) throw invalid([{ field: 'from', message: 'cannot be after to' }]);
  const r = await tx.query(
    `SELECT s.id AS sku_id, s.code AS sku_code, s.name AS sku_name, w.branch_id,
            coalesce(sum(m.qty_base) FILTER (WHERE w.kind = 'DAMAGED' AND m.business_date <= $2::date), 0)::text AS on_hand_qty,
            round(coalesce(sum(m.qty_base * coalesce(m.unit_cost, 0)) FILTER (WHERE w.kind = 'DAMAGED' AND m.business_date <= $2::date), 0), 4)::text AS on_hand_value,
            coalesce(-sum(m.qty_base) FILTER (WHERE m.movement_type = 'DAMAGE_WRITEOFF' AND m.business_date BETWEEN $1::date AND $2::date), 0)::text AS off_qty,
            round(coalesce(-sum(m.qty_base * coalesce(m.unit_cost, 0)) FILTER (WHERE m.movement_type = 'DAMAGE_WRITEOFF' AND m.business_date BETWEEN $1::date AND $2::date), 0), 4)::text AS off_value
       FROM inventory.stock_movement m JOIN catalogue.sku s ON s.tenant_id = m.tenant_id AND s.id = m.sku_id JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE ($3::uuid[] IS NULL OR w.branch_id = ANY($3))
      GROUP BY s.id, s.code, s.name, w.branch_id
     HAVING coalesce(sum(m.qty_base) FILTER (WHERE w.kind = 'DAMAGED' AND m.business_date <= $2::date), 0) <> 0
         OR coalesce(sum(m.qty_base) FILTER (WHERE m.movement_type = 'DAMAGE_WRITEOFF' AND m.business_date BETWEEN $1::date AND $2::date), 0) <> 0
      ORDER BY lower(s.name), s.code`,
    [from, to, a.scope.length > 0 ? [...a.scope] : null],
  );
  return {
    from,
    to,
    rows: r.rows.map((x) => ({
      skuId: x.sku_id,
      skuCode: x.sku_code,
      skuName: x.sku_name,
      branchId: x.branch_id,
      onHandQty: x.on_hand_qty,
      onHandValue: a.canSeeValue ? x.on_hand_value : '0',
      writtenOffQty: x.off_qty,
      writtenOffValue: a.canSeeValue ? x.off_value : '0',
    })),
  };
}
