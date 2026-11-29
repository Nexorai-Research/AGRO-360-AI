import type { Tx } from '#kernel';
import { businessToday } from './common.ts';
import type { StockAccess } from './common.ts';

// Read-only feed for M15 (UC-261 unauthorized stock modification): the stock adjustments of the last days with who raised and who approved them. Posting and approving stay in M05; the
// maker-checker rule there already forbids self-approval, M15 looks for PATTERNS (many by one person, one far larger than usual, repeated theft/leakage).
export interface AdjustmentSignal {
  id: string;
  number: string;
  branchId: string;
  reason: string;
  status: string;
  /** Absolute value at average cost; null when the caller may not see values. */
  value: number | null;
  date: string;
  createdAt: string;
  createdBy: string;
  createdByName: string | null;
  decidedBy: string | null;
}
export async function adjustmentSignals(tx: Tx, a: StockAccess, days = 30): Promise<{ asOf: string; items: AdjustmentSignal[] }> {
  const asOf = await businessToday(tx);
  const sc = a.scope.length ? [...a.scope] : null;
  const r = await tx.query<Record<string, any>>(
    `SELECT s.id, s.number, s.branch_id, s.reason_code, s.status, s.total_value::float8 AS value, to_char(s.adjustment_date,'YYYY-MM-DD') AS d, s.created_at, s.created_by, u.full_name, s.decided_by
       FROM inventory.stock_adjustment s LEFT JOIN identity.user_account u ON u.tenant_id = s.tenant_id AND (u.id = s.created_by OR u.keycloak_sub = s.created_by)
      WHERE s.status IN ('SUBMITTED','APPROVED') AND s.adjustment_date > $1::date - $2::int AND ($3::uuid[] IS NULL OR s.branch_id = ANY($3::uuid[])) ORDER BY s.created_at DESC LIMIT 2000`,
    [asOf, Math.min(Math.max(days, 1), 365), sc],
  );
  return {
    asOf,
    items: r.rows.map((x) => ({
      id: x.id,
      number: x.number,
      branchId: x.branch_id,
      reason: x.reason_code,
      status: x.status,
      value: a.canSeeValue ? x.value : null,
      date: x.d,
      createdAt: new Date(x.created_at).toISOString(),
      createdBy: x.created_by,
      createdByName: x.full_name,
      decidedBy: x.decided_by,
    })),
  };
}
