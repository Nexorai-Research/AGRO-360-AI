import type { Tx } from '#kernel';
import { canSeeCustomers, today } from './common.ts';
import type { ReportAccess } from './common.ts';

// Read-only feed for M15 (ADR 0018): one row per customer with credit behaviour and buying rhythm, taken from the reporting.ds_* views so branch scope and security-invoker
// row-level security still apply. A customer shows as a code without `customer.view` (PII masking). Nothing is written.
export interface CustomerSignal {
  customerId: string;
  /** Name, or the customer code when the caller may not see names. */
  label: string;
  creditLimit: number;
  outstanding: number;
  overdue: number;
  oldestOverdueDays: number;
  settledDocs: number;
  /** Receipt-weighted average of (payment date - due date); positive = pays late, null = nothing settled yet. */
  avgDaysLate: number | null;
  lastPurchase: string | null;
  daysSincePurchase: number | null;
  purchases90: number;
  purchasesPrev90: number;
  spend90: number;
  spendPrev90: number;
  onHold: boolean;
}
export async function customerSignals(tx: Tx, a: ReportAccess, f: { limit?: number } = {}): Promise<{ asOf: string; items: CustomerSignal[] }> {
  const asOf = await today(tx);
  const scope = a.scope.length ? [...a.scope] : null;
  const r = await tx.query<Record<string, any>>(
    `WITH rec AS (
       SELECT customer_id, sum(outstanding) FILTER (WHERE outstanding > 0) AS outstanding,
              sum(outstanding) FILTER (WHERE outstanding > 0 AND due_date < $1::date) AS overdue,
              max($1::date - due_date) FILTER (WHERE outstanding > 0 AND due_date < $1::date) AS oldest,
              count(*) FILTER (WHERE outstanding <= 0) AS settled
         FROM reporting.ds_receivables WHERE ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[])) GROUP BY customer_id),
     late AS (
       SELECT customer_id, sum(amount * (entry_date - due_date)) / nullif(sum(amount), 0) AS avg_late
         FROM reporting.ds_receivable_entries WHERE kind = 'RECEIPT' AND due_date IS NOT NULL AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[])) GROUP BY customer_id),
     buy AS (
       SELECT customer_id, max("date") FILTER (WHERE kind = 'SALE') AS last_purchase,
              count(DISTINCT doc_id) FILTER (WHERE kind = 'SALE' AND "date" > $1::date - 90) AS p90,
              count(DISTINCT doc_id) FILTER (WHERE kind = 'SALE' AND "date" <= $1::date - 90 AND "date" > $1::date - 180) AS pprev,
              coalesce(sum(value) FILTER (WHERE "date" > $1::date - 90), 0) AS s90,
              coalesce(sum(value) FILTER (WHERE "date" <= $1::date - 90 AND "date" > $1::date - 180), 0) AS sprev
         FROM reporting.ds_sales_lines WHERE customer_id IS NOT NULL AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[])) GROUP BY customer_id)
     SELECT c.id, c.code, c.name, coalesce(ca.credit_limit, 0) AS credit_limit, coalesce(ca.hold, false) AS hold,
            coalesce(rec.outstanding, 0) AS outstanding, coalesce(rec.overdue, 0) AS overdue, coalesce(rec.oldest, 0) AS oldest, coalesce(rec.settled, 0) AS settled,
            late.avg_late, to_char(buy.last_purchase, 'YYYY-MM-DD') AS last_purchase, ($1::date - buy.last_purchase) AS since,
            coalesce(buy.p90, 0) AS p90, coalesce(buy.pprev, 0) AS pprev, coalesce(buy.s90, 0) AS s90, coalesce(buy.sprev, 0) AS sprev
       FROM customer.customer c
       LEFT JOIN credit.account ca ON ca.tenant_id = c.tenant_id AND ca.customer_id = c.id
       LEFT JOIN rec ON rec.customer_id = c.id LEFT JOIN late ON late.customer_id = c.id LEFT JOIN buy ON buy.customer_id = c.id
      WHERE c.status = 'ACTIVE' AND (rec.customer_id IS NOT NULL OR buy.customer_id IS NOT NULL)
      ORDER BY coalesce(rec.overdue, 0) DESC, c.id LIMIT $3`,
    [asOf, scope, Math.min(Math.max(f.limit ?? 500, 1), 2000)],
  );
  const names = canSeeCustomers(a);
  return {
    asOf,
    items: r.rows.map((x) => ({
      customerId: x.id,
      label: names ? x.name : x.code,
      creditLimit: Number(x.credit_limit),
      outstanding: Number(x.outstanding),
      overdue: Number(x.overdue),
      oldestOverdueDays: Number(x.oldest),
      settledDocs: Number(x.settled),
      avgDaysLate: x.avg_late === null ? null : Math.round(Number(x.avg_late) * 10) / 10,
      lastPurchase: x.last_purchase,
      daysSincePurchase: x.since === null ? null : Number(x.since),
      purchases90: Number(x.p90),
      purchasesPrev90: Number(x.pprev),
      spend90: Number(x.s90),
      spendPrev90: Number(x.sprev),
      onHold: x.hold,
    })),
  };
}
