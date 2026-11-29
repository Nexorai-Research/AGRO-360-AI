import { DomainError } from '#kernel';
import type { Tx } from '#kernel';

// Read-only feed for M15 (UC-261 transaction anomalies, UC-258 credit extension): what was billed, discounted, given on credit and refunded in the last days, with who did it and when. M15 only
// looks; cancelling, returning or blocking stays in M07. Branch scope is applied in SQL. Staff are named (it is their work), so the caller must hold the permission to see staff behaviour.
export interface SalesSignalInvoice {
  id: string;
  number: string;
  branchId: string;
  at: string;
  /** Hour of the day (0-23) in the shop's time zone. */
  hour: number;
  by: string | null;
  byName: string | null;
  customerId: string | null;
  gross: number;
  discountTotal: number;
  discountPct: number;
  total: number;
  creditAmount: number;
}
export interface SalesSignalRefund {
  id: string;
  number: string;
  branchId: string;
  invoiceId: string;
  customerId: string | null;
  at: string;
  hour: number;
  by: string;
  byName: string | null;
  total: number;
  mode: string;
}
export async function salesSignals(
  tx: Tx,
  scope: readonly string[],
  days = 30,
): Promise<{ asOf: string; invoices: SalesSignalInvoice[]; refunds: SalesSignalRefund[] }> {
  if (!Number.isInteger(days) || days < 1 || days > 365) throw new DomainError('VALIDATION_FAILED', 'days: 1 to 365');
  const sc = scope.length ? [...scope] : null;
  const asOf = (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date,'YYYY-MM-DD') AS d`)).rows[0]!.d;
  const inv = await tx.query<Record<string, any>>(
    `SELECT i.id, i.number, i.branch_id, i.finalized_at, extract(hour FROM i.finalized_at AT TIME ZONE 'Asia/Kolkata')::int AS hour, i.finalized_by, u.full_name, i.customer_id,
            i.gross_total, i.discount_total, i.total, i.credit_amount
       FROM sales.invoice i LEFT JOIN identity.user_account u ON u.tenant_id = i.tenant_id AND (u.id = i.finalized_by OR u.keycloak_sub = i.finalized_by)
      WHERE i.status = 'FINALIZED' AND i.invoice_date > (now() AT TIME ZONE 'Asia/Kolkata')::date - $1::int AND ($2::uuid[] IS NULL OR i.branch_id = ANY($2::uuid[]))
      ORDER BY i.finalized_at DESC LIMIT 20000`,
    [days, sc],
  );
  const ref = await tx.query<Record<string, any>>(
    `SELECT r.id, r.number, r.branch_id, r.invoice_id, r.customer_id, r.created_at, extract(hour FROM r.created_at AT TIME ZONE 'Asia/Kolkata')::int AS hour, r.created_by, u.full_name, r.total, r.refund_mode
       FROM sales.sales_return r LEFT JOIN identity.user_account u ON u.tenant_id = r.tenant_id AND (u.id = r.created_by OR u.keycloak_sub = r.created_by)
      WHERE r.return_date > (now() AT TIME ZONE 'Asia/Kolkata')::date - $1::int AND ($2::uuid[] IS NULL OR r.branch_id = ANY($2::uuid[]))
      ORDER BY r.created_at DESC LIMIT 5000`,
    [days, sc],
  );
  const num = (v: unknown): number => Number(v ?? 0);
  return {
    asOf,
    invoices: inv.rows.map((x) => {
      const gross = num(x.gross_total);
      const disc = num(x.discount_total);
      return {
        id: x.id,
        number: x.number,
        branchId: x.branch_id,
        at: new Date(x.finalized_at).toISOString(),
        hour: x.hour,
        by: x.finalized_by,
        byName: x.full_name,
        customerId: x.customer_id,
        gross,
        discountTotal: disc,
        discountPct: gross > 0 ? Math.round((disc / gross) * 10000) / 100 : 0,
        total: num(x.total),
        creditAmount: num(x.credit_amount),
      };
    }),
    refunds: ref.rows.map((x) => ({
      id: x.id,
      number: x.number,
      branchId: x.branch_id,
      invoiceId: x.invoice_id,
      customerId: x.customer_id,
      at: new Date(x.created_at).toISOString(),
      hour: x.hour,
      by: x.created_by,
      byName: x.full_name,
      total: num(x.total),
      mode: x.refund_mode,
    })),
  };
}
