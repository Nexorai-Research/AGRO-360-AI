import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { createVoucher } from './vouchers.ts';
import type { VoucherView } from './vouchers.ts';
import type { FinanceAccess } from './common.ts';

// The port M15 uses to leave an accounting entry as a DRAFT (UC-269). It creates a JOURNAL voucher in DRAFT and never posts it: `postNow` is not passed, so nothing reaches the books until a
// person posts (or submits for approval) the voucher in M10, under the same rules as a hand-made voucher (balanced, open period, cost centre, approval above the franchise limit).

export interface AiVoucherDraft {
  branchId: string;
  narration: string;
  debitAccountCode: string;
  creditAccountCode: string;
  amount: string;
}

/** The account must exist and be active; a control account (receivables, payables) is refused by the voucher rules themselves. */
async function accountIdByCode(tx: Tx, code: string): Promise<{ id: string; active: boolean }> {
  const r = await tx.query<{ id: string; active: boolean }>(`SELECT id::text, active FROM finance.account WHERE code = $1`, [code]);
  const a = r.rows[0];
  if (!a)
    throw new DomainError('VALIDATION_FAILED', `account ${code}: is not in the chart of accounts`, {
      errors: [{ field: 'accountCode', message: `${code} not found` }],
    });
  return a;
}

/** Do both accounts exist and are they active? Used by the AI's dry run; writes nothing. */
export async function aiVoucherAccountsUsable(tx: Tx, debitCode: string, creditCode: string): Promise<{ ok: boolean; detail: string }> {
  for (const code of [debitCode, creditCode]) {
    const r = await tx.query<{ active: boolean }>(`SELECT active FROM finance.account WHERE code = $1`, [code]);
    if (!r.rows[0]) return { ok: false, detail: `account ${code} is not in the chart of accounts` };
    if (!r.rows[0].active) return { ok: false, detail: `account ${code} is not active` };
  }
  return { ok: true, detail: `${debitCode} and ${creditCode} are active accounts` };
}

export async function draftJournalVoucher(tx: Tx, access: FinanceAccess, d: AiVoucherDraft): Promise<VoucherView> {
  const dr = await accountIdByCode(tx, d.debitAccountCode);
  const cr = await accountIdByCode(tx, d.creditAccountCode);
  if (!dr.active || !cr.active) throw new DomainError('VALIDATION_FAILED', 'both accounts must be active');
  return createVoucher(tx, access, 'JOURNAL', {
    branchId: d.branchId,
    narration: d.narration,
    lines: [
      { accountId: dr.id, debit: d.amount, branchId: d.branchId },
      { accountId: cr.id, credit: d.amount, branchId: d.branchId },
    ],
  });
}
