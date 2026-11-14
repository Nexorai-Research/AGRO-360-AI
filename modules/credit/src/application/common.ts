import { DomainError, UUID_RE, writeAudit } from '#kernel';
import type { Tx } from '#kernel';

// Small helpers shared by the M09 files: audit, ids, the business date, the per-customer lock, document numbers, the franchise settings, and the ONE SQL expression for "what is still owed".

export const audit = (tx: Tx, action: string, targetType: string, targetId: string | undefined, detail?: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType, ...(targetId ? { targetId } : {}), ...(detail ? { detail } : {}) });
export const notFound = (w: string): DomainError => new DomainError('NOT_FOUND', `${w} not found`);
export const assertId = (v: string, w: string): void => {
  if (!UUID_RE.test(v)) throw notFound(w);
};
/** Today's business date in India. */
export const today = async (tx: Tx): Promise<string> =>
  (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
/** The business date a posting carries: the one asked for (never later than today), else today. */
export async function businessDate(tx: Tx, asked: string | null | undefined): Promise<string> {
  const t = await today(tx);
  if (!asked) return t;
  if (asked > t)
    throw new DomainError('VALIDATION_FAILED', 'date: cannot be in the future', { errors: [{ field: 'date', message: 'cannot be in the future' }] });
  return asked;
}
export const lockCustomer = (tx: Tx, customerId: string): Promise<unknown> =>
  tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('credit.customer:' || $1::text, 0))`, [customerId]);

/** outstanding of a receivable row `a` = amount - everything settled against it (receipts, credit notes, cancellations, write-offs, settlements, minus what was taken back). */
export const outstandingSql = (a: string): string =>
  `(${a}.amount - coalesce((SELECT sum(e.amount) FROM credit.receivable_entry e WHERE e.tenant_id = ${a}.tenant_id AND e.receivable_id = ${a}.id), 0))`;
/** What a receipt `p` has allocated to items right now (allocations minus what was taken back), optionally only entries up to a date placeholder. */
export const receiptAllocatedSql = (p: string, upTo?: string): string =>
  `coalesce((SELECT sum(e.amount) FROM credit.receivable_entry e WHERE e.tenant_id = ${p}.tenant_id AND e.kind IN ('RECEIPT','UNALLOCATE') AND e.ref_id = ${p}.id${upTo ? ` AND e.entry_date <= ${upTo}::date` : ''}), 0)`;
/** True when the receipt was cancelled by a bounced cheque (on or before a date placeholder, when given). */
export const receiptVoidSql = (p: string, upTo?: string): string =>
  `EXISTS (SELECT 1 FROM credit.receipt_void v WHERE v.tenant_id = ${p}.tenant_id AND v.receipt_id = ${p}.id${upTo ? ` AND v.void_date <= ${upTo}::date` : ''})`;

/** Next number of a document that has no M03 series: INTEREST_RUN -> IR-000001. The row lock of the counter serialises concurrent callers. */
export async function nextNumber(tx: Tx, kind: 'INTEREST_RUN' | 'WRITE_OFF' | 'SETTLEMENT' | 'ADJUSTMENT'): Promise<string> {
  const prefix = { INTEREST_RUN: 'IR', WRITE_OFF: 'WO', SETTLEMENT: 'SD', ADJUSTMENT: 'AJ' }[kind];
  const r = await tx.query<{ n: string }>(
    `INSERT INTO credit.counter (tenant_id, kind, last_no) VALUES (shared.current_tenant(), $1, 1)
     ON CONFLICT (tenant_id, kind) DO UPDATE SET last_no = credit.counter.last_no + 1 RETURNING last_no::text AS n`,
    [kind],
  );
  return `${prefix}-${r.rows[0]!.n.padStart(6, '0')}`;
}

// ---- franchise credit settings (interest, automatic hold, bounce charge, settlement limit) ---------------------------------------------------------------------------
export interface CreditSettings {
  interestEnabled: boolean;
  interestRatePa: string;
  interestGraceDays: number;
  interestFirst: boolean;
  autoHoldEnabled: boolean;
  holdOverdueDays: number | null;
  holdOverdueAmount: string | null;
  holdOnBounce: boolean;
  bounceCharge: string;
  settlementLimit: string | null;
  version: number;
}
export const DEFAULT_SETTINGS: CreditSettings = {
  interestEnabled: false,
  interestRatePa: '0.0000',
  interestGraceDays: 0,
  interestFirst: false,
  autoHoldEnabled: false,
  holdOverdueDays: null,
  holdOverdueAmount: null,
  holdOnBounce: false,
  bounceCharge: '0.0000',
  settlementLimit: null,
  version: 1,
};
export async function getSettings(tx: Tx): Promise<CreditSettings> {
  const r = (
    await tx.query(
      `SELECT interest_enabled, interest_rate_pa::text, interest_grace_days, interest_first, auto_hold_enabled, hold_overdue_days, hold_overdue_amount::text, hold_on_bounce,
              bounce_charge::text, settlement_limit::text, version FROM credit.setting`,
    )
  ).rows[0];
  if (!r) return DEFAULT_SETTINGS;
  return {
    interestEnabled: r.interest_enabled,
    interestRatePa: r.interest_rate_pa,
    interestGraceDays: r.interest_grace_days,
    interestFirst: r.interest_first,
    autoHoldEnabled: r.auto_hold_enabled,
    holdOverdueDays: r.hold_overdue_days,
    holdOverdueAmount: r.hold_overdue_amount,
    holdOnBounce: r.hold_on_bounce,
    bounceCharge: r.bounce_charge,
    settlementLimit: r.settlement_limit,
    version: r.version,
  };
}
