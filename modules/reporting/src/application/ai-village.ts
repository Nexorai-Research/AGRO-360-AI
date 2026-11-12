import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { Params, branchClause, can, isRealDate, today } from './common.ts';
import type { ReportAccess } from './common.ts';

// Read-only feeds for M15 package C1 (ADR 0018): demand grouped by village (UC-251 SRC-203, UC-252 SRC-208) and the days each customer bought on (UC-260 SRC-185). Both read the governed
// reporting.ds_sales_lines view, so branch scope and row-level security apply. The village feed returns only COUNTS of different customers and bills per village, never a customer; the
// suppression rule is applied by M15 on top of that, and a caller may only make it stricter.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface VillageGroup {
  village: string;
  units: number;
  customers: number;
  bills: number;
}
/** Units of one product sold per village between two dates (sales only, returns excluded). Walk-in sales have no customer and count toward no customer total. */
export async function villageDemand(
  tx: Tx,
  a: ReportAccess,
  q: { skuId: string; branchId?: string | undefined; from: string; to: string },
): Promise<{ from: string; to: string; groups: VillageGroup[] }> {
  if (!can(a, 'reports.sales')) throw new DomainError('FORBIDDEN', 'village demand needs sales report access');
  if (!UUID.test(q.skuId)) throw new DomainError('VALIDATION_FAILED', 'product: must be an id');
  if (!isRealDate(q.from) || !isRealDate(q.to) || q.from > q.to) throw new DomainError('VALIDATION_FAILED', 'from/to: must be dates, from not after to');
  const p = new Params();
  const w = `kind = 'SALE' AND sku_id = ${p.add(q.skuId)}::uuid AND "date" >= ${p.add(q.from)}::date AND "date" <= ${p.add(q.to)}::date${branchClause(p, 'branch_id', a, q.branchId)}`;
  const r = await tx.query<{ village: string; units: string; customers: string; bills: string }>(
    `SELECT min(village) AS village, sum(quantity)::text AS units, count(DISTINCT customer_id)::text AS customers, count(DISTINCT doc_id)::text AS bills
       FROM reporting.ds_sales_lines WHERE ${w} GROUP BY lower(btrim(village)) ORDER BY 1`,
    p.list,
  );
  return {
    from: q.from,
    to: q.to,
    groups: r.rows.map((x) => ({
      village: x.village === 'Unknown' ? 'No village recorded' : x.village,
      units: Number(x.units),
      customers: Number(x.customers),
      bills: Number(x.bills),
    })),
  };
}

export interface CustomerPurchaseDays {
  customerId: string;
  label: string;
  dates: string[];
}
/** The distinct days each customer bought on over the last `sinceDays` days. Names need customer.view; without it a customer is an anonymous code. */
export async function purchaseDaysByCustomer(
  tx: Tx,
  a: ReportAccess,
  q: { sinceDays?: number | undefined; branchId?: string | undefined } = {},
): Promise<{ asOf: string; items: CustomerPurchaseDays[] }> {
  const since = q.sinceDays ?? 730;
  if (!Number.isInteger(since) || since < 30 || since > 1830) throw new DomainError('VALIDATION_FAILED', 'sinceDays: 30 to 1830');
  const asOf = await today(tx);
  const p = new Params();
  const w = `kind = 'SALE' AND customer_id IS NOT NULL AND "date" > ${p.add(asOf)}::date - ${p.add(since)}::int AND "date" <= ${p.add(asOf)}::date${branchClause(p, 'branch_id', a, q.branchId)}`;
  const names = can(a, 'customer.view');
  const r = await tx.query<{ customer_id: string; customer: string; dates: string[] }>(
    `SELECT customer_id, min(customer) AS customer, array_agg(DISTINCT to_char("date", 'YYYY-MM-DD') ORDER BY to_char("date", 'YYYY-MM-DD')) AS dates
       FROM reporting.ds_sales_lines WHERE ${w} GROUP BY customer_id ORDER BY customer_id LIMIT 20000`,
    p.list,
  );
  return {
    asOf,
    items: r.rows.map((x) => ({ customerId: x.customer_id, label: names ? x.customer : `Customer ${x.customer_id.slice(-4).toUpperCase()}`, dates: x.dates })),
  };
}
