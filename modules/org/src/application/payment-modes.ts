import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { PAYMENT_CODES, parsePaymentMode } from '../domain/org.ts';
import { audit, emit, staleVersion } from './common.ts';
import type { LedgerDirectory } from './common.ts';

// UC-044 Payment modes. A mode cannot be enabled without a ledger account (database CHECK + this validation); the account must be an active ledger account of the
// franchise, confirmed through the LedgerDirectory port (M10 owns accounts). Posting a payment to the mapped ledger is the finance module's job.

export interface PaymentModeView {
  code: string;
  enabled: boolean;
  ledgerAccountId: string | null;
  upiVpa: string | null;
  version: number;
}
const view = (r: Record<string, unknown>): PaymentModeView => ({
  code: r.code as string,
  enabled: r.enabled as boolean,
  ledgerAccountId: r.ledger_account_id as string | null,
  upiVpa: r.upi_vpa as string | null,
  version: r.version as number,
});

export async function ensurePaymentModes(tx: Tx): Promise<void> {
  for (const code of PAYMENT_CODES)
    await tx.query(`INSERT INTO org.payment_mode (tenant_id, code) VALUES (shared.current_tenant(), $1) ON CONFLICT DO NOTHING`, [code]);
}
export async function listPaymentModes(tx: Tx): Promise<PaymentModeView[]> {
  await ensurePaymentModes(tx);
  const r = await tx.query(`SELECT code, enabled, ledger_account_id, upi_vpa, version FROM org.payment_mode`);
  const by = new Map(r.rows.map((x) => [x.code as string, view(x)]));
  return PAYMENT_CODES.map((c) => by.get(c)!);
}

export async function savePaymentMode(tx: Tx, ledger: LedgerDirectory, body: unknown, expectedVersion: number): Promise<PaymentModeView> {
  const input = parsePaymentMode(body);
  await ensurePaymentModes(tx);
  const cur = view(
    (await tx.query(`SELECT code, enabled, ledger_account_id, upi_vpa, version FROM org.payment_mode WHERE code = $1 FOR UPDATE`, [input.code])).rows[0]!,
  );
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const next = {
    enabled: input.enabled ?? cur.enabled,
    ledgerAccountId: input.ledgerAccountId === undefined ? cur.ledgerAccountId : input.ledgerAccountId,
    upiVpa: input.upiVpa === undefined ? cur.upiVpa : input.upiVpa,
  };
  if (next.enabled && !next.ledgerAccountId)
    throw new DomainError('VALIDATION_FAILED', 'ledgerAccountId: a payment mode cannot be enabled without a ledger account', {
      errors: [{ field: 'ledgerAccountId', message: 'a payment mode cannot be enabled without a ledger account' }],
    });
  if (next.ledgerAccountId && next.ledgerAccountId !== cur.ledgerAccountId && !(await ledger.allActiveAccounts(tx, [next.ledgerAccountId])))
    throw new DomainError('VALIDATION_FAILED', 'ledgerAccountId: must be an active ledger account of this franchise', {
      errors: [{ field: 'ledgerAccountId', message: 'must be an active ledger account of this franchise' }],
    });
  await tx.query(
    `UPDATE org.payment_mode SET enabled = $2, ledger_account_id = $3, upi_vpa = $4, version = version + 1, updated_by = $5, updated_at = now() WHERE code = $1`,
    [input.code, next.enabled, next.ledgerAccountId, next.upiVpa, tx.ctx.actorId],
  );
  await audit(tx, 'org.payment_mode.save', 'org.payment_mode', undefined, { code: input.code, enabled: next.enabled, ledgerAccountId: next.ledgerAccountId });
  await emit(tx, 'org.payment_mode', tx.ctx.tenantId, 'PaymentModeChanged', { code: input.code, enabled: next.enabled });
  return (await listPaymentModes(tx)).find((m) => m.code === input.code)!;
}

/** For the sales/finance modules: the enabled modes with their ledger mapping. */
export async function enabledPaymentModes(tx: Tx): Promise<PaymentModeView[]> {
  return (await listPaymentModes(tx)).filter((m) => m.enabled);
}

/** Port for sales/finance (UC-044 "every payment posts to a correct ledger"): the mode must be enabled and mapped; returns the ledger account to post to. */
export async function requireEnabledPaymentMode(tx: Tx, code: string): Promise<PaymentModeView & { ledgerAccountId: string }> {
  const r = await tx.query(`SELECT code, enabled, ledger_account_id, upi_vpa, version FROM org.payment_mode WHERE code = $1`, [code]);
  const m = r.rows[0] ? view(r.rows[0]) : null;
  if (!m || !m.enabled || !m.ledgerAccountId) throw new DomainError('PAYMENT_MODE_DISABLED', `payment mode ${code} is not enabled for this franchise`);
  return m as PaymentModeView & { ledgerAccountId: string };
}
