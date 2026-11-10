import type { Tx } from '#kernel';
import { shiftDays } from './common.ts';
import type { Range, Params } from './common.ts';

// The sales projection (migration 0032): per-day totals of CLOSED days, rebuilt from reporting.ds_sales_lines. Reports that only need totals by product, branch, customer or day read these
// small tables for the days before today and the live view for today, so a year of 1,000,000 lines costs a few thousand rows. The tables are brought up to date by the report that needs
// them (no job to forget): missing days are built, and a day is rebuilt when a bill was finalized or cancelled, or a return booked, after the last refresh.

/** Changes made in the last few minutes may sit in a transaction this refresh could not see yet, so the "last refreshed" mark is set back by this much and those days are looked at again. */
const SAFETY_MINUTES = 5;
const MAX_SINGLE_DAYS = 40;

export async function ensureSalesSummary(tx: Tx, todayIso: string): Promise<void> {
  const yesterday = shiftDays(todayIso, -1);
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('reporting.sales_day:' || shared.current_tenant()::text, 0))`);
  const st = (await tx.query(`SELECT refreshed_through::text AS through, refreshed_at::text AS at FROM reporting.summary_state`)).rows[0];
  const ranges: [string, string][] = [];
  if (!st) {
    const first = (await tx.query(`SELECT least((SELECT min(invoice_date) FROM sales.invoice), (SELECT min(return_date) FROM sales.sales_return))::text AS d`))
      .rows[0]!.d as string | null;
    if (first && first <= yesterday) ranges.push([first, yesterday]);
  } else {
    if (st.through < yesterday) ranges.push([shiftDays(st.through, 1), yesterday]);
    const dirty = (
      await tx.query(
        `SELECT DISTINCT d::text AS d FROM (
           SELECT invoice_date AS d FROM sales.invoice WHERE finalized_at > $1::timestamptz AND invoice_date < $2::date
           UNION ALL SELECT invoice_date FROM sales.invoice WHERE cancelled_at > $1::timestamptz AND invoice_date < $2::date
           UNION ALL SELECT return_date FROM sales.sales_return WHERE created_at > $1::timestamptz AND return_date < $2::date) t ORDER BY 1`,
        [st.at, todayIso],
      )
    ).rows.map((x) => x.d as string);
    const outside = dirty.filter((d) => !ranges.some(([a, b]) => d >= a && d <= b));
    if (outside.length > MAX_SINGLE_DAYS) ranges.push([outside[0]!, outside[outside.length - 1]!]);
    else for (const d of outside) ranges.push([d, d]);
  }
  for (const [a, b] of ranges) await tx.query(`SELECT reporting.refresh_sales_day($1::date, $2::date)`, [a, b]);
  if (!st || ranges.length > 0 || st.through !== yesterday)
    await tx.query(
      `INSERT INTO reporting.summary_state (tenant_id, refreshed_through, refreshed_at) VALUES (shared.current_tenant(), $1::date, now() - make_interval(mins => $2::int))
       ON CONFLICT (tenant_id) DO UPDATE SET refreshed_through = EXCLUDED.refreshed_through, refreshed_at = EXCLUDED.refreshed_at`,
      [yesterday, SAFETY_MINUTES],
    );
}

/** A derived table `s` of per-day, branch, product totals for the range: the projection for closed days plus the live view for today. Call ensureSalesSummary first. */
export function daySource(p: Params, r: Range, todayIso: string): string {
  const from = p.add(r.from);
  const to = p.add(r.to);
  const now = p.add(todayIso);
  return `(SELECT day, branch_id, sku_id, quantity, value, discount, cost, margin, sales_value, returns_value, bill_count FROM reporting.sales_day
            WHERE day BETWEEN ${from}::date AND ${to}::date AND day < ${now}::date
          UNION ALL
          SELECT "date", branch_id, sku_id, sum(quantity), sum(value), sum(discount), sum(cost), sum(margin), coalesce(sum(value) FILTER (WHERE kind = 'SALE'), 0),
                 coalesce(-sum(value) FILTER (WHERE kind = 'RETURN'), 0), count(DISTINCT doc_id) FILTER (WHERE kind = 'SALE')::int
            FROM reporting.ds_sales_lines WHERE "date" BETWEEN greatest(${from}::date, ${now}::date) AND ${to}::date GROUP BY "date", branch_id, sku_id) s`;
}

/** A derived table `c` of per-day, branch, customer totals (customer 00000000-... is a walk-in). */
export function customerSource(p: Params, r: Range, todayIso: string): string {
  const from = p.add(r.from);
  const to = p.add(r.to);
  const now = p.add(todayIso);
  return `(SELECT day, branch_id, customer_id, bills, value FROM reporting.sales_day_customer WHERE day BETWEEN ${from}::date AND ${to}::date AND day < ${now}::date
          UNION ALL
          SELECT "date", branch_id, coalesce(customer_id, '00000000-0000-0000-0000-000000000000'::uuid), count(DISTINCT doc_id) FILTER (WHERE kind = 'SALE')::int, sum(value)
            FROM reporting.ds_sales_lines WHERE "date" BETWEEN greatest(${from}::date, ${now}::date) AND ${to}::date GROUP BY "date", branch_id, coalesce(customer_id, '00000000-0000-0000-0000-000000000000'::uuid)) c`;
}
