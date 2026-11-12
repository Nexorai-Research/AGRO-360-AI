import { UUID_RE } from '#kernel';
import type { Tx } from '#kernel';
import { invalid } from '../domain/inventory.ts';
import { assertInScope, businessToday } from './common.ts';
import type { StockAccess } from './common.ts';

// More read-only feeds for M15 (ADR 0018): many products at once for the daily and weekly scans (UC-371, UC-268), and one product across branches (UC-386).
export interface ProductDemand {
  skuId: string;
  skuName: string;
  /** Units sold per week (SALE_ISSUE), oldest first; weeks before the product's first movement are null (no history, not zero). */
  history: (number | null)[];
  onHand: number;
  reserved: number;
}
const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The best-selling products of a branch (units in the last 8 weeks) with weekly history and stock, in four queries for all of them. Branch scope is checked; cost is not returned. */
export async function weeklyDemandByProduct(
  tx: Tx,
  a: StockAccess,
  q: { branchId: string; periods?: number | undefined; limit?: number | undefined },
): Promise<{ asOf: string; items: ProductDemand[] }> {
  if (!UUID_RE.test(q.branchId)) throw invalid([{ field: 'branchId', message: 'must be an id' }]);
  assertInScope(a.scope, q.branchId);
  const periods = q.periods ?? 26;
  if (!Number.isInteger(periods) || periods < 8 || periods > 104) throw invalid([{ field: 'periods', message: 'must be 8 to 104' }]);
  const limit = Math.min(Math.max(q.limit ?? 40, 1), 200);
  const today = await businessToday(tx);
  const top = await tx.query<{ sku_id: string; name: string }>(
    `SELECT m.sku_id, k.name FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
       JOIN catalogue.sku k ON k.tenant_id = m.tenant_id AND k.id = m.sku_id
      WHERE m.movement_type = 'SALE_ISSUE' AND w.branch_id = $1 AND m.business_date > $2::date - 56 AND m.business_date <= $2::date
      GROUP BY m.sku_id, k.name ORDER BY sum(-m.qty_base) DESC, m.sku_id LIMIT $3`,
    [q.branchId, today, limit],
  );
  if (top.rows.length === 0) return { asOf: today, items: [] };
  const ids = top.rows.map((x) => x.sku_id);
  const mv = await tx.query<{ sku_id: string; idx: number; sold: string }>(
    `SELECT m.sku_id, (($2::date - m.business_date) / 7)::int AS idx, sum(-m.qty_base)::text AS sold
       FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE m.movement_type = 'SALE_ISSUE' AND w.branch_id = $1 AND m.sku_id = ANY($3::uuid[])
        AND m.business_date <= $2::date AND m.business_date > $2::date - (7 * $4::int) GROUP BY 1, 2`,
    [q.branchId, today, ids, periods],
  );
  const st = await tx.query<{ sku_id: string; on_hand: string; reserved: string }>(
    `SELECT sb.sku_id, sum(sb.on_hand)::text AS on_hand, sum(sb.reserved)::text AS reserved
       FROM inventory.stock_balance sb JOIN org.warehouse w ON w.tenant_id = sb.tenant_id AND w.id = sb.warehouse_id
      WHERE w.branch_id = $1 AND sb.sku_id = ANY($2::uuid[]) GROUP BY 1`,
    [q.branchId, ids],
  );
  const fm = await tx.query<{ sku_id: string; d: string }>(
    `SELECT m.sku_id, to_char(min(m.business_date), 'YYYY-MM-DD') AS d FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE w.branch_id = $1 AND m.sku_id = ANY($2::uuid[]) GROUP BY 1`,
    [q.branchId, ids],
  );
  const stock = new Map(st.rows.map((x) => [x.sku_id, x]));
  const first = new Map(fm.rows.map((x) => [x.sku_id, x.d]));
  const hist = new Map<string, number[]>(ids.map((id) => [id, Array<number>(periods).fill(0)]));
  for (const x of mv.rows) if (x.idx >= 0 && x.idx < periods) hist.get(x.sku_id)![periods - 1 - x.idx] = Number(x.sold);
  return {
    asOf: today,
    items: top.rows.map((p) => {
      const f = first.get(p.sku_id) ?? null;
      const h = (hist.get(p.sku_id) as number[]).map((v, i) => (f === null || addDays(today, -(periods - 1 - i) * 7) < f ? null : v));
      return {
        skuId: p.sku_id,
        skuName: p.name,
        history: h,
        onHand: Number(stock.get(p.sku_id)?.on_hand ?? 0),
        reserved: Number(stock.get(p.sku_id)?.reserved ?? 0),
      };
    }),
  };
}

export interface BranchStock {
  branchId: string;
  branchName: string;
  onHand: number;
  reserved: number;
  /** Units sold per day at this branch over the last 90 days. */
  dailyDemand: number;
}
/** One product across the branches the caller may see: stock and pace of sales per branch (UC-386). Read-only. */
export async function branchStockDemand(tx: Tx, a: StockAccess, skuId: string): Promise<{ asOf: string; branches: BranchStock[] }> {
  if (!UUID_RE.test(skuId)) throw invalid([{ field: 'skuId', message: 'must be an id' }]);
  const today = await businessToday(tx);
  const scope = a.scope.length ? [...a.scope] : null;
  const r = await tx.query<{ id: string; name: string; on_hand: string; reserved: string; per_day: string }>(
    `SELECT b.id, b.name, coalesce(s.on_hand, 0)::text AS on_hand, coalesce(s.reserved, 0)::text AS reserved, coalesce(d.per_day, 0)::text AS per_day
       FROM org.branch b
       LEFT JOIN (SELECT w.branch_id, sum(sb.on_hand) AS on_hand, sum(sb.reserved) AS reserved FROM inventory.stock_balance sb
                    JOIN org.warehouse w ON w.tenant_id = sb.tenant_id AND w.id = sb.warehouse_id WHERE sb.sku_id = $1 GROUP BY 1) s ON s.branch_id = b.id
       LEFT JOIN (SELECT w.branch_id, sum(-m.qty_base) / 90.0 AS per_day FROM inventory.stock_movement m
                    JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
                   WHERE m.sku_id = $1 AND m.movement_type = 'SALE_ISSUE' AND m.business_date > $2::date - 90 AND m.business_date <= $2::date GROUP BY 1) d ON d.branch_id = b.id
      WHERE ($3::uuid[] IS NULL OR b.id = ANY($3::uuid[])) ORDER BY b.seq, b.id`,
    [skuId, today, scope],
  );
  return {
    asOf: today,
    branches: r.rows.map((x) => ({
      branchId: x.id,
      branchName: x.name,
      onHand: Number(x.on_hand),
      reserved: Number(x.reserved),
      dailyDemand: Number(x.per_day),
    })),
  };
}

export interface ReceivedSince {
  receivedQty: number;
  /** Movements counted: goods receipts and transfers in. */
  movements: number;
  /** Lowest free stock at the END of any day since `from`, or null when nothing moved: used to tell whether the product ran out in the window. */
  lowestFree: number | null;
  daysCovered: number;
}
/**
 * UC-388 measurement: what actually arrived for a product at a branch since a date (goods receipts and transfers in), and whether the product ran out on any day since then.
 * Read from the stock ledger, so nobody types the figure. The end-of-day free stock is rebuilt backwards from today's balance and the ledger. Read-only.
 */
export async function receivedSince(tx: Tx, a: StockAccess, q: { skuId: string; branchId: string; from: string }): Promise<ReceivedSince> {
  if (!UUID_RE.test(q.skuId) || !UUID_RE.test(q.branchId)) throw invalid([{ field: 'skuId', message: 'skuId and branchId must be ids' }]);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(q.from)) throw invalid([{ field: 'from', message: 'must be a date (YYYY-MM-DD)' }]);
  assertInScope(a.scope, q.branchId);
  const today = await businessToday(tx);
  const r = await tx.query<{ received: string; n: string }>(
    `SELECT coalesce(sum(m.qty_base), 0)::text AS received, count(*)::text AS n
       FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE m.sku_id = $1 AND w.branch_id = $2 AND m.movement_type IN ('GRN_RECEIPT','TRANSFER_IN') AND m.business_date >= $3::date AND m.business_date <= $4::date`,
    [q.skuId, q.branchId, q.from, today],
  );
  // End-of-day on-hand for each day from `from` to today: today's balance minus the net of the movements after that day.
  const lo = await tx.query<{ lowest: string | null; days: string }>(
    `WITH days AS (SELECT d::date AS day FROM generate_series($3::date, $4::date, interval '1 day') d),
          bal AS (SELECT coalesce(sum(sb.on_hand - sb.reserved), 0) AS free FROM inventory.stock_balance sb JOIN org.warehouse w ON w.tenant_id = sb.tenant_id AND w.id = sb.warehouse_id
                   WHERE sb.sku_id = $1 AND w.branch_id = $2),
          net AS (SELECT m.business_date AS day, sum(m.qty_base) AS q FROM inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
                   WHERE m.sku_id = $1 AND w.branch_id = $2 AND m.business_date > $3::date GROUP BY 1)
     SELECT min((SELECT free FROM bal) - coalesce((SELECT sum(n.q) FROM net n WHERE n.day > d.day), 0))::text AS lowest, count(*)::text AS days FROM days d`,
    [q.skuId, q.branchId, q.from, today],
  );
  const n = Number(r.rows[0]!.n);
  return {
    receivedQty: Number(r.rows[0]!.received),
    movements: n,
    lowestFree: n === 0 && lo.rows[0]!.lowest === null ? null : lo.rows[0]!.lowest === null ? null : Number(lo.rows[0]!.lowest),
    daysCovered: Number(lo.rows[0]!.days),
  };
}
