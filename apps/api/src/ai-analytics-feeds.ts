// Read-only ports for M15 UC-G11, UC-G12 and UC-G14. M15 imports no other module, so the figures it works from are read here in the API layer, under the caller's own transaction (row-level
// security applies) and branch scope. Nothing is written. Customers are only ever COUNTED; no name or id leaves this file.
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import type { ActivePlan, CropCell, VillageCategoryRow, VillageCredit, VillagePeriodRow, VillageTotal } from '#ai';

export interface Scope {
  scope: readonly string[];
  perms: readonly string[];
}
const scopeArg = (s: Scope): string[] | null => (s.scope.length ? [...s.scope] : null);
const VILLAGE = `coalesce(nullif(btrim(village), ''), 'Unknown')`;

/** Sales per village in rolling periods of `periodMonths` months, `periods` of them, ending with the month of `asOf`. Walk-in sales and customers with no village are left out. */
export async function villageSalesFeed(
  tx: Tx,
  s: Scope,
  q: { asOf: string; periodMonths: number; periods: number; branchId?: string | undefined },
): Promise<{ totals: VillageTotal[]; byPeriod: VillagePeriodRow[]; byCategory: VillageCategoryRow[]; credit: VillageCredit[] }> {
  if (!s.perms.includes('reports.sales')) throw new DomainError('FORBIDDEN', 'village trends need sales report access');
  if (q.branchId && s.scope.length > 0 && !s.scope.includes(q.branchId)) throw new DomainError('NOT_FOUND', 'branch not found');
  const months = q.periodMonths * q.periods;
  const asOfIdx = Number(q.asOf.slice(0, 4)) * 12 + Number(q.asOf.slice(5, 7)) - 1;
  const from = `${monthOfShift(q.asOf, -(months - 1))}-01`;
  const base = [from, q.asOf, q.branchId ?? null, scopeArg(s)];
  const where = `kind = 'SALE' AND customer_id IS NOT NULL AND "date" >= $1::date AND "date" <= $2::date AND ($3::uuid IS NULL OR branch_id = $3::uuid) AND ($4::uuid[] IS NULL OR branch_id = ANY($4::uuid[])) AND ${VILLAGE} <> 'Unknown'`;
  const totals = await tx.query<{ village: string; value: string; customers: string; bills: string }>(
    `SELECT min(btrim(village)) AS village, sum(value)::text AS value, count(DISTINCT customer_id)::text AS customers, count(DISTINCT doc_id)::text AS bills
       FROM reporting.ds_sales_lines WHERE ${where} GROUP BY lower(btrim(village)) ORDER BY 1`,
    base,
  );
  const per = await tx.query<{ village: string; period: number; value: string; customers: string; bills: string }>(
    `SELECT min(btrim(village)) AS village, (($5::int - (extract(year FROM "date")::int * 12 + extract(month FROM "date")::int - 1)) / $6::int)::int AS period,
            sum(value)::text AS value, count(DISTINCT customer_id)::text AS customers, count(DISTINCT doc_id)::text AS bills
       FROM reporting.ds_sales_lines WHERE ${where} GROUP BY lower(btrim(village)), 2`,
    [...base, asOfIdx, q.periodMonths],
  );
  const cat = await tx.query<{ village: string; category: string; month: string; value: string }>(
    `SELECT min(btrim(village)) AS village, category, to_char("date", 'YYYY-MM') AS month, sum(value)::text AS value
       FROM reporting.ds_sales_lines WHERE ${where} GROUP BY lower(btrim(village)), category, 3`,
    base,
  );
  const cr = await tx.query<{ village: string; overdue: string }>(
    `SELECT min(btrim(village)) AS village, sum(outstanding)::text AS overdue FROM reporting.ds_receivables
      WHERE outstanding > 0 AND due_date < $1::date AND ($2::uuid IS NULL OR branch_id = $2::uuid) AND ($3::uuid[] IS NULL OR branch_id = ANY($3::uuid[])) AND ${VILLAGE} <> 'Unknown'
      GROUP BY lower(btrim(village))`,
    [q.asOf, q.branchId ?? null, scopeArg(s)],
  );
  return {
    totals: totals.rows.map((x) => ({ village: x.village, value: Number(x.value), customers: Number(x.customers), bills: Number(x.bills) })),
    byPeriod: per.rows.map((x) => ({ village: x.village, period: x.period, value: Number(x.value), customers: Number(x.customers), bills: Number(x.bills) })),
    byCategory: cat.rows.map((x) => ({ village: x.village, category: x.category, month: x.month, value: Number(x.value) })),
    credit: cr.rows.map((x) => ({ village: x.village, overdue: Number(x.overdue) })),
  };
}
function monthOfShift(isoDay: string, n: number): string {
  const t = Number(isoDay.slice(0, 4)) * 12 + Number(isoDay.slice(5, 7)) - 1 + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

// A customer has no branch of its own, so a farmer is assigned to the branch where he bought most often in the last 12 months; a customer who never bought is unassigned.
const HOME = `home AS (
  SELECT DISTINCT ON (customer_id) customer_id, branch_id FROM (
    SELECT customer_id, branch_id, count(DISTINCT doc_id) AS n FROM reporting.ds_sales_lines
     WHERE kind = 'SALE' AND customer_id IS NOT NULL AND "date" > $1::date - 365 GROUP BY customer_id, branch_id) x
  ORDER BY customer_id, n DESC, branch_id)`;
const ACTIVE = `p.status IN ('PLANNED','SOWN','GROWING') AND p.expected_harvest_date >= $1::date`;

/** Area of active crop plans per village and crop, and the number of different customers with a plan per village. A branch-restricted caller sees only the farmers of their branches. */
export async function cropAreaFeed(
  tx: Tx,
  s: Scope,
  q: { today: string; branchId?: string | undefined },
): Promise<{ cells: CropCell[]; villages: { village: string; customers: number }[] }> {
  if (!s.perms.includes('customer.view')) throw new DomainError('FORBIDDEN', 'the crop map needs customer view access');
  if (q.branchId && s.scope.length > 0 && !s.scope.includes(q.branchId)) throw new DomainError('NOT_FOUND', 'branch not found');
  const filter = `AND ($2::uuid IS NULL OR h.branch_id = $2::uuid) AND ($3::uuid[] IS NULL OR h.branch_id = ANY($3::uuid[]))`;
  const args = [q.today, q.branchId ?? null, scopeArg(s)];
  const join = `FROM customer.crop_plan p JOIN customer.crop c ON c.tenant_id = p.tenant_id AND c.id = p.crop_id
                JOIN customer.customer cu ON cu.tenant_id = p.tenant_id AND cu.id = p.customer_id
                LEFT JOIN home h ON h.customer_id = p.customer_id`;
  const where = `WHERE ${ACTIVE} AND coalesce(nullif(btrim(cu.village), ''), '') <> '' ${filter}`;
  const cells = await tx.query<{ village: string; crop: string; acres: string; plans: string }>(
    `WITH ${HOME} SELECT min(btrim(cu.village)) AS village, c.name AS crop, sum(p.area_acres)::text AS acres, count(*)::text AS plans ${join} ${where} GROUP BY lower(btrim(cu.village)), c.name`,
    args,
  );
  const vil = await tx.query<{ village: string; customers: string }>(
    `WITH ${HOME} SELECT min(btrim(cu.village)) AS village, count(DISTINCT p.customer_id)::text AS customers ${join} ${where} GROUP BY lower(btrim(cu.village))`,
    args,
  );
  return {
    cells: cells.rows.map((x) => ({ village: x.village, crop: x.crop, acres: Number(x.acres), plans: Number(x.plans) })),
    villages: vil.rows.map((x) => ({ village: x.village, customers: Number(x.customers) })),
  };
}

/** Active crop plans with the branch of their farmer, plus stock on hand and open purchase orders per branch and product. */
export async function shortageFeed(
  tx: Tx,
  s: Scope,
  q: { today: string; branchId?: string | undefined },
): Promise<{ plans: ActivePlan[]; unassigned: number; onHand: Map<string, number>; onOrder: Map<string, number> }> {
  if (!s.perms.includes('customer.view')) throw new DomainError('FORBIDDEN', 'the shortage map needs customer view access');
  if (q.branchId && s.scope.length > 0 && !s.scope.includes(q.branchId)) throw new DomainError('NOT_FOUND', 'branch not found');
  const args = [q.today, q.branchId ?? null, scopeArg(s)];
  const pl = await tx.query<{ branch_id: string | null; crop: string; sowing: string; acres: string }>(
    `WITH ${HOME} SELECT h.branch_id, c.name AS crop, to_char(p.sowing_date, 'YYYY-MM-DD') AS sowing, p.area_acres::text AS acres
       FROM customer.crop_plan p JOIN customer.crop c ON c.tenant_id = p.tenant_id AND c.id = p.crop_id LEFT JOIN home h ON h.customer_id = p.customer_id
      WHERE ${ACTIVE} AND ($2::uuid IS NULL OR h.branch_id = $2::uuid) AND ($3::uuid[] IS NULL OR h.branch_id = ANY($3::uuid[])) LIMIT 50000`,
    args,
  );
  const hand = await tx.query<{ branch_id: string; sku_id: string; q: string }>(
    `SELECT branch_id, sku_id, sum(quantity)::text AS q FROM reporting.ds_stock WHERE ($1::uuid IS NULL OR branch_id = $1::uuid) AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[])) GROUP BY branch_id, sku_id`,
    [q.branchId ?? null, scopeArg(s)],
  );
  const ord = await tx.query<{ branch_id: string; sku_id: string; q: string }>(
    `SELECT p.branch_id, l.sku_id, sum(greatest(l.qty - l.received_qty - l.closed_qty, 0))::text AS q
       FROM procurement.purchase_order_line l JOIN procurement.purchase_order p ON p.tenant_id = l.tenant_id AND p.id = l.po_id
      WHERE p.status IN ('SUBMITTED','APPROVED','SENT','PART_RECEIVED') AND ($1::uuid IS NULL OR p.branch_id = $1::uuid) AND ($2::uuid[] IS NULL OR p.branch_id = ANY($2::uuid[]))
      GROUP BY p.branch_id, l.sku_id`,
    [q.branchId ?? null, scopeArg(s)],
  );
  const plans: ActivePlan[] = [];
  let unassigned = 0;
  for (const x of pl.rows) {
    if (x.branch_id === null) unassigned++;
    else plans.push({ branchId: x.branch_id, crop: x.crop, sowing: x.sowing, acres: Number(x.acres) });
  }
  const m = (rows: { branch_id: string; sku_id: string; q: string }[]) => new Map(rows.map((x) => [`${x.branch_id}|${x.sku_id}`, Number(x.q)]));
  return { plans, unassigned, onHand: m(hand.rows), onOrder: m(ord.rows) };
}

/** Names for the ids in a result. */
export async function namesOf(
  tx: Tx,
  skuIds: readonly string[],
  branchIds: readonly string[],
): Promise<{ sku: Map<string, string>; branch: Map<string, string> }> {
  const a = skuIds.length
    ? await tx.query<{ id: string; name: string }>(`SELECT id, name FROM catalogue.sku WHERE id = ANY($1::uuid[])`, [[...skuIds]])
    : { rows: [] };
  const b = branchIds.length
    ? await tx.query<{ id: string; name: string }>(`SELECT id, name FROM org.branch WHERE id = ANY($1::uuid[])`, [[...branchIds]])
    : { rows: [] };
  return { sku: new Map(a.rows.map((x) => [x.id, x.name])), branch: new Map(b.rows.map((x) => [x.id, x.name])) };
}

/** The franchise's own gross margin over the last 12 months (sales less returns), in percent; null when there are no sales to take it from. Needs reports.financial (margin is cost data). */
export async function historyMargin(tx: Tx, s: Scope, asOf: string): Promise<{ marginPct: number | null; sales: number }> {
  if (!s.perms.includes('reports.financial'))
    throw new DomainError('FORBIDDEN', 'the margin from history needs financial report access; enter the margin yourself instead');
  const r = await tx.query<{ v: string | null; m: string | null }>(
    `SELECT sum(value)::text AS v, sum(margin)::text AS m FROM reporting.ds_sales_lines WHERE "date" > $1::date - 365 AND "date" <= $1::date AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[]))`,
    [asOf, scopeArg(s)],
  );
  const v = Number(r.rows[0]?.v ?? 0);
  if (!(v > 0)) return { marginPct: null, sales: 0 };
  return { marginPct: Math.round((Number(r.rows[0]!.m) / v) * 10000) / 100, sales: Math.round(v * 100) / 100 };
}
