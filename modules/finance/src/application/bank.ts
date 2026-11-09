import { createHash } from 'node:crypto';
import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertBranchActive } from '#org';
import { maskAccountNumber, parseBank, parseBankPatch } from '../domain/finance.ts';
import { assertBranchInScope, assertId, audit, emit, fieldError, inScope, notFound, staleVersion } from './common.ts';
import type { FinanceAccess } from './common.ts';
import { ensureStructure } from './chart.ts';

// UC-186 bank accounts. Each bank account owns a ledger (an asset account of type BANK) that every posting to that bank uses; the ledger therefore shows up in the payment-mode mapping (M03)
// and the cash / bank books. The account number is stored encrypted with a key that lives outside the database; screens only ever get the last four characters.

export interface BankCipher {
  encrypt(plain: Uint8Array): Buffer;
}
export const bankNotConfigured = (): DomainError =>
  new DomainError('BANK_NOT_CONFIGURED', 'Bank account storage is not set up for this franchise yet. Please contact support.');

export interface BankAccountView {
  id: string;
  accountId: string;
  ledgerCode: string;
  ledgerName: string;
  bankName: string;
  branchName: string | null;
  ifsc: string;
  holderName: string;
  accountNumberMasked: string;
  upiVpa: string | null;
  branchId: string | null;
  active: boolean;
  balance: string;
  version: number;
}
const COLS = `b.id, b.account_id, a.code AS ledger_code, a.name AS ledger_name, b.bank_name, b.branch_name, b.ifsc, b.holder_name, b.account_no_last4, b.upi_vpa, b.branch_id, b.active, b.version,
  (SELECT coalesce(sum(jl.debit - jl.credit), 0)::text FROM finance.journal_line jl WHERE jl.tenant_id = b.tenant_id AND jl.account_id = b.account_id) AS balance`;
const FROM = `finance.bank_account b JOIN finance.account a ON a.tenant_id = b.tenant_id AND a.id = b.account_id`;
const view = (r: Record<string, unknown>): BankAccountView => ({
  id: r.id as string,
  accountId: r.account_id as string,
  ledgerCode: r.ledger_code as string,
  ledgerName: r.ledger_name as string,
  bankName: r.bank_name as string,
  branchName: (r.branch_name as string | null) ?? null,
  ifsc: r.ifsc as string,
  holderName: r.holder_name as string,
  accountNumberMasked: maskAccountNumber(r.account_no_last4 as string),
  upiVpa: (r.upi_vpa as string | null) ?? null,
  branchId: (r.branch_id as string | null) ?? null,
  active: r.active as boolean,
  balance: r.balance as string,
  version: r.version as number,
});

export async function listBankAccounts(tx: Tx, access: FinanceAccess, f: { active?: boolean } = {}): Promise<BankAccountView[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM ${FROM} ${f.active === undefined ? '' : 'WHERE b.active = $1'} ORDER BY a.code`,
    f.active === undefined ? [] : [f.active],
  );
  // a bank account of one branch is for that branch's users; a franchise-wide one (no branch) is visible to everyone who may see accounts
  return r.rows.filter((x) => !x.branch_id || inScope(access.scope, x.branch_id as string)).map(view);
}
export async function getBankAccount(tx: Tx, access: FinanceAccess, id: string): Promise<BankAccountView> {
  assertId(id, 'bank account');
  const r = await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE b.id = $1`, [id]);
  const row = r.rows[0];
  if (!row || (row.branch_id && !inScope(access.scope, row.branch_id as string))) throw notFound('bank account');
  return view(row);
}

/** Next free ledger code in 1021..1059 (1060..1099 belong to petty cash funds) (1020 is the default "Bank" account). */
async function nextBankCode(tx: Tx): Promise<string> {
  const r = await tx.query<{ code: string }>(`SELECT code FROM finance.account WHERE code ~ '^10[2-5][0-9]$'`);
  const used = new Set(r.rows.map((x) => Number(x.code)));
  for (let c = 1021; c <= 1059; c++) if (!used.has(c)) return String(c);
  throw new DomainError('VALIDATION_FAILED', 'no ledger code is left for a new bank account (1021..1059)');
}

export async function createBankAccount(tx: Tx, access: FinanceAccess, cipher: BankCipher | null, body: unknown): Promise<BankAccountView> {
  if (!cipher) throw bankNotConfigured();
  await ensureStructure(tx);
  const p = parseBank(body);
  if (p.branchId) {
    assertBranchInScope(access, p.branchId);
    await assertBranchActive(tx, p.branchId);
  } else assertBranchInScope(access, null);
  const hash = createHash('sha256').update(`${p.ifsc}:${p.accountNumber}`).digest('hex');
  const dup = await tx.query(`SELECT 1 FROM finance.bank_account WHERE account_no_hash = $1`, [hash]);
  if (dup.rowCount) throw new DomainError('DUPLICATE', 'this bank account is already added');
  const last4 = p.accountNumber.slice(-4);
  const group = (await tx.query(`SELECT id FROM finance.account_group WHERE is_system AND section = 'CASH_BANK' LIMIT 1`)).rows[0];
  const ledgerId = uuidv7();
  const code = await nextBankCode(tx);
  await tx.query(
    `INSERT INTO finance.account (tenant_id, id, code, name, type, is_control, group_id, cash_bank, description) VALUES (shared.current_tenant(), $1, $2, $3, 'ASSET', false, $4, 'BANK', $5)`,
    [ledgerId, code, p.ledgerName ?? `${p.bankName} - ${last4}`, group?.id ?? null, `Bank ledger of ${p.bankName} account ending ${last4}`],
  );
  const id = uuidv7();
  await tx.query(
    `INSERT INTO finance.bank_account (tenant_id, id, account_id, bank_name, branch_name, ifsc, holder_name, account_no_enc, account_no_last4, account_no_hash, upi_vpa, branch_id, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      id,
      ledgerId,
      p.bankName,
      p.branchName,
      p.ifsc,
      p.holderName,
      cipher.encrypt(Buffer.from(p.accountNumber, 'utf8')),
      last4,
      hash,
      p.upiVpa,
      p.branchId,
      tx.ctx.actorId,
    ],
  );
  // the audit trail names the ledger and the bank, never the account number
  await audit(tx, 'finance.bank.create', 'finance.bank_account', id, { ledgerCode: code, bankName: p.bankName });
  await emit(tx, 'finance.bank_account', id, 'BankAccountAdded', { bankAccountId: id, accountId: ledgerId });
  return getBankAccount(tx, access, id);
}

export async function updateBankAccount(tx: Tx, access: FinanceAccess, id: string, body: unknown, expectedVersion: number): Promise<BankAccountView> {
  const cur = await getBankAccount(tx, access, id);
  const patch = parseBankPatch(body);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (patch.active === false && cur.active && Number(cur.balance) !== 0)
    throw fieldError('active', `the ledger balance is ${cur.balance}; transfer it to another account with a contra voucher before deactivating`);
  const sets: string[] = [];
  const p: unknown[] = [id];
  const set = (col: string, v: unknown): void => {
    p.push(v);
    sets.push(`${col} = $${p.length}`);
  };
  if (patch.bankName !== undefined) set('bank_name', patch.bankName);
  if (patch.branchName !== undefined) set('branch_name', patch.branchName);
  if (patch.holderName !== undefined) set('holder_name', patch.holderName);
  if (patch.upiVpa !== undefined) set('upi_vpa', patch.upiVpa);
  if (patch.active !== undefined) set('active', patch.active);
  await tx.query(`UPDATE finance.bank_account SET ${sets.join(', ')}, version = version + 1 WHERE id = $1`, p);
  if (patch.active !== undefined) await tx.query(`UPDATE finance.account SET active = $2, version = version + 1 WHERE id = $1`, [cur.accountId, patch.active]);
  await audit(tx, 'finance.bank.update', 'finance.bank_account', id, { fields: Object.keys(patch) });
  return getBankAccount(tx, access, id);
}
