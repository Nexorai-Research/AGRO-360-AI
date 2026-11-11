import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import {
  DEFAULT_GROUPS,
  DEFAULT_SETTINGS,
  SECTION_OF_TYPE,
  defaultGroupFor,
  parseAccount,
  parseAccountPatch,
  parseCostCentre,
  parseCostCentrePatch,
  parseGroup,
  parseSettings,
} from '../domain/finance.ts';
import type { AccountType, FinanceSettings, Section } from '../domain/finance.ts';
import { assertId, audit, emit, fieldError, notFound, staleVersion } from './common.ts';
import type { FinanceAccess } from './common.ts';
import { accountBalance } from './ledger.ts';

// UC-176 / UC-352 chart of accounts, UC-194 cost centres, and the franchise's finance settings.

/** The accounts that automatic postings (sales, purchases, stock, collections, payment modes) write to by code: they cannot be re-coded, re-typed or deactivated. The rest of the default chart is ordinary and editable. */
export const SYSTEM_POSTING_CODES: readonly string[] = [
  '1010',
  '1020',
  '1100',
  '1200',
  '1300',
  '2010',
  '2100',
  '2200',
  '2300',
  '3020',
  '4010',
  '4020',
  '4030',
  '4040',
  '4900',
  '4910',
  '4920',
  '5010',
  '5020',
  '5030',
  '5040',
  '5050',
  '6900',
  '2600',
  '3900',
  '6910',
  '1610',
  '2610',
];
const SYSTEM_CODES = SYSTEM_POSTING_CODES;

/** Accounts created the first time a slice-B feature needs them (accrued expenses, retained earnings, cash short / over, inter-branch). They are protected like the other posting accounts. */
export const LAZY_ACCOUNTS: Readonly<Record<string, { name: string; type: AccountType }>> = {
  '1300': { name: 'Input tax receivable', type: 'ASSET' },
  '2600': { name: 'Accrued expenses', type: 'LIABILITY' },
  '3900': { name: 'Retained earnings', type: 'EQUITY' },
  '6910': { name: 'Cash short / over', type: 'EXPENSE' },
  '1610': { name: 'Inter-branch receivable', type: 'ASSET' },
  '2610': { name: 'Inter-branch payable', type: 'LIABILITY' },
  '2250': { name: 'Reverse charge tax payable', type: 'LIABILITY' },
  '2270': { name: 'TDS / TCS payable', type: 'LIABILITY' },
  '6500': { name: 'Salaries and wages', type: 'EXPENSE' },
  '2800': { name: 'Salary payable', type: 'LIABILITY' },
  '2810': { name: 'Employee deductions payable', type: 'LIABILITY' },
  '1700': { name: 'Employee advances', type: 'ASSET' },
  '6920': { name: 'Ineligible input tax written off', type: 'EXPENSE' },
  '6930': { name: 'Payment gateway fees', type: 'EXPENSE' },
};
/** Returns the id of the account with this code, creating one of the LAZY_ACCOUNTS (with its group) when the franchise has none yet. */
export async function ensureAccount(tx: Tx, code: string): Promise<string> {
  await ensureStructure(tx);
  const have = await tx.query<{ id: string }>(`SELECT id::text FROM finance.account WHERE code = $1`, [code]);
  if (have.rows[0]) return have.rows[0].id;
  const spec = LAZY_ACCOUNTS[code];
  if (!spec) throw new DomainError('ACCOUNT_NOT_FOUND', `account ${code} not found`);
  const g = defaultGroupFor(code);
  const group = g ? (await tx.query<{ id: string }>(`SELECT id::text FROM finance.account_group WHERE code = $1`, [g.code])).rows[0] : undefined;
  const id = uuidv7();
  await tx.query(
    `INSERT INTO finance.account (tenant_id, id, code, name, type, is_control, group_id, is_system) VALUES (shared.current_tenant(), $1, $2, $3, $4, false, $5, true)
     ON CONFLICT (tenant_id, code) DO NOTHING`,
    [id, code, spec.name, spec.type, group?.id ?? null],
  );
  return (await tx.query<{ id: string }>(`SELECT id::text FROM finance.account WHERE code = $1`, [code])).rows[0]!.id;
}

/**
 * Brings a franchise's chart up to the M10 structure, idempotently: the D2708 groups, the group of every default-range account, the protected (system) flag of the accounts the automatic
 * postings use, and the cash / bank type of 1010 / 1020. New franchises get it from the provisioner; franchises that predate M10 get it on first use. It never renames, re-types or
 * re-activates anything.
 */
export async function ensureStructure(tx: Tx): Promise<void> {
  const need = await tx.query(
    `SELECT (NOT EXISTS (SELECT 1 FROM finance.account_group)) AS no_groups,
            EXISTS (SELECT 1 FROM finance.account WHERE group_id IS NULL AND code ~ '^[0-9]{4}$') AS ungrouped,
            EXISTS (SELECT 1 FROM finance.account WHERE NOT is_system AND code = ANY($1::text[])) AS unflagged,
            EXISTS (SELECT 1 FROM finance.account WHERE cash_bank IS NULL AND code IN ('1010','1020')) AS untyped`,
    [SYSTEM_CODES],
  );
  const n = need.rows[0]!;
  if (!n.no_groups && !n.ungrouped && !n.unflagged && !n.untyped) return;
  for (const g of DEFAULT_GROUPS)
    await tx.query(
      `INSERT INTO finance.account_group (tenant_id, id, code, name, type, section, sort, is_system)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, true) ON CONFLICT (tenant_id, code) DO NOTHING`,
      [uuidv7(), g.code, g.name, g.type, g.section, g.sort],
    );
  for (const g of DEFAULT_GROUPS)
    await tx.query(
      `UPDATE finance.account a SET group_id = (SELECT id FROM finance.account_group WHERE code = $1)
        WHERE a.group_id IS NULL AND a.code ~ '^[0-9]{4}$' AND a.code >= $2 AND a.code <= $3 AND a.type = $4`,
      [g.code, g.from, g.to, g.type],
    );
  await tx.query(
    `UPDATE finance.account SET cash_bank = CASE code WHEN '1010' THEN 'CASH' ELSE 'BANK' END WHERE cash_bank IS NULL AND code IN ('1010','1020')`,
  );
  await tx.query(`UPDATE finance.account SET is_system = true WHERE NOT is_system AND code = ANY($1::text[])`, [SYSTEM_CODES]);
}

/** M01 UC-003 provisioner: the groups of the default chart. Declared structurally (M10 may import M03 only); it runs after `finance.defaults`. */
export const financeStructureProvisioner: { key: string; templateVersion: string; run(tx: Tx): Promise<void> } = {
  key: 'finance.structure',
  templateVersion: '1',
  run: ensureStructure,
};

// ---- groups ----------------------------------------------------------------------------------------------------------------------------------------------------
export interface GroupView {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  section: Section;
  parentId: string | null;
  isSystem: boolean;
  active: boolean;
}
const gview = (r: Record<string, unknown>): GroupView => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  type: r.type as AccountType,
  section: r.section as Section,
  parentId: (r.parent_id as string | null) ?? null,
  isSystem: r.is_system as boolean,
  active: r.active as boolean,
});
export async function listGroups(tx: Tx): Promise<GroupView[]> {
  await ensureStructure(tx);
  const r = await tx.query(`SELECT id, code, name, type, section, parent_id, is_system, active FROM finance.account_group ORDER BY sort, code`);
  return r.rows.map(gview);
}
export async function createGroup(tx: Tx, body: unknown): Promise<GroupView> {
  await ensureStructure(tx);
  const p = parseGroup(body);
  const parent = (await tx.query(`SELECT id, type, section, active FROM finance.account_group WHERE id = $1`, [p.parentId])).rows[0];
  if (!parent) throw fieldError('parentId', 'group not found');
  if (!parent.active) throw fieldError('parentId', 'the parent group is inactive');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO finance.account_group (tenant_id, id, code, name, type, parent_id, section, sort, is_system)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, 1000, false)`,
    [id, p.code, p.name, parent.type, p.parentId, parent.section],
  );
  await audit(tx, 'finance.group.create', 'finance.account_group', id, { code: p.code });
  return gview((await tx.query(`SELECT id, code, name, type, section, parent_id, is_system, active FROM finance.account_group WHERE id = $1`, [id])).rows[0]!);
}

// ---- accounts --------------------------------------------------------------------------------------------------------------------------------------------------
export interface AccountView {
  id: string;
  code: string;
  name: string;
  type: AccountType;
  groupId: string | null;
  groupName: string | null;
  section: Section | null;
  isControl: boolean;
  isSystem: boolean;
  cashBank: 'CASH' | 'BANK' | null;
  /** The account that takes the difference when opening balances are entered (3020). The screen must not offer it for manual entry. */
  isOpeningPlug: boolean;
  active: boolean;
  description: string | null;
  version: number;
  /** debit - credit over all postings (only when asked for) */
  balance?: string;
}
const ACOLS = `a.id, a.code, a.name, a.type, a.group_id, g.name AS group_name, g.section, a.is_control, a.is_system, a.cash_bank, a.active, a.description, a.version`;
const aview = (r: Record<string, unknown>): AccountView => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  type: r.type as AccountType,
  groupId: (r.group_id as string | null) ?? null,
  groupName: (r.group_name as string | null) ?? null,
  section: (r.section as Section | null) ?? null,
  isControl: r.is_control as boolean,
  isSystem: r.is_system as boolean,
  cashBank: (r.cash_bank as 'CASH' | 'BANK' | null) ?? null,
  isOpeningPlug: r.code === '3020',
  active: r.active as boolean,
  description: (r.description as string | null) ?? null,
  version: r.version as number,
  ...(r.balance !== undefined ? { balance: r.balance as string } : {}),
});

export async function listAccounts(
  tx: Tx,
  f: { type?: string; active?: boolean; cashBank?: boolean; q?: string; withBalances?: boolean } = {},
): Promise<AccountView[]> {
  await ensureStructure(tx);
  const where: string[] = [];
  const p: unknown[] = [];
  if (f.type) {
    p.push(f.type);
    where.push(`a.type = $${p.length}`);
  }
  if (f.active !== undefined) {
    p.push(f.active);
    where.push(`a.active = $${p.length}`);
  }
  if (f.cashBank) where.push(`a.cash_bank IS NOT NULL`);
  if (f.q) {
    p.push(`%${f.q.replace(/[%_\\]/g, '\\$&')}%`);
    where.push(`(a.code ILIKE $${p.length} OR a.name ILIKE $${p.length})`);
  }
  const bal = f.withBalances
    ? `, (SELECT coalesce(sum(jl.debit - jl.credit), 0)::text FROM finance.journal_line jl WHERE jl.tenant_id = a.tenant_id AND jl.account_id = a.id) AS balance`
    : '';
  const r = await tx.query(
    `SELECT ${ACOLS}${bal} FROM finance.account a LEFT JOIN finance.account_group g ON g.tenant_id = a.tenant_id AND g.id = a.group_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY a.code`,
    p,
  );
  return r.rows.map(aview);
}
export async function getAccount(tx: Tx, id: string): Promise<AccountView> {
  assertId(id, 'account');
  await ensureStructure(tx);
  const r = await tx.query(
    `SELECT ${ACOLS} FROM finance.account a LEFT JOIN finance.account_group g ON g.tenant_id = a.tenant_id AND g.id = a.group_id WHERE a.id = $1`,
    [id],
  );
  if (!r.rows[0]) throw notFound('account');
  return aview(r.rows[0]);
}

async function resolveGroup(tx: Tx, groupId: string | null, type: AccountType, code: string, cashBank: boolean): Promise<string> {
  if (groupId) {
    const g = (await tx.query(`SELECT id, type, active FROM finance.account_group WHERE id = $1`, [groupId])).rows[0];
    if (!g) throw fieldError('groupId', 'group not found');
    if (!g.active) throw fieldError('groupId', 'the group is inactive');
    if (g.type !== type) throw fieldError('groupId', `the group holds ${String(g.type).toLowerCase()} accounts, not ${type.toLowerCase()}`);
    return g.id as string;
  }
  const def = cashBank ? DEFAULT_GROUPS.find((x) => x.section === 'CASH_BANK') : defaultGroupFor(code);
  const wantSection = def && def.type === type ? def.section : SECTION_OF_TYPE[type];
  const g = (await tx.query(`SELECT id FROM finance.account_group WHERE is_system AND section = $1 ORDER BY sort LIMIT 1`, [wantSection])).rows[0];
  if (!g) throw new DomainError('VALIDATION_FAILED', 'no account group is available for this type');
  return g.id as string;
}

export async function createAccount(tx: Tx, body: unknown): Promise<AccountView> {
  await ensureStructure(tx);
  const p = parseAccount(body);
  const groupId = await resolveGroup(tx, p.groupId, p.type, p.code, p.cashBank !== null);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO finance.account (tenant_id, id, code, name, type, is_control, group_id, cash_bank, description) VALUES (shared.current_tenant(), $1, $2, $3, $4, false, $5, $6, $7)`,
    [id, p.code, p.name, p.type, groupId, p.cashBank, p.description],
  );
  await audit(tx, 'finance.account.create', 'finance.account', id, { code: p.code, type: p.type });
  return getAccount(tx, id);
}

export async function updateAccount(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<AccountView> {
  const cur = await getAccount(tx, id);
  const patch = parseAccountPatch(body);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.isSystem) {
    if (patch.code !== undefined && patch.code !== cur.code)
      throw new DomainError('SYSTEM_ACCOUNT_PROTECTED', `${cur.code} is used by automatic postings; its code cannot change`);
    if (patch.type !== undefined && patch.type !== cur.type)
      throw new DomainError('SYSTEM_ACCOUNT_PROTECTED', `${cur.code} is used by automatic postings; its type cannot change`);
    if (patch.active === false) throw new DomainError('SYSTEM_ACCOUNT_PROTECTED', `${cur.code} is used by automatic postings; it cannot be deactivated`);
  }
  if (patch.active === false && cur.active) {
    const bank = await tx.query(`SELECT 1 FROM finance.bank_account WHERE account_id = $1 AND active`, [id]);
    if (bank.rowCount) throw fieldError('active', 'this is the ledger of an active bank account; deactivate the bank account instead');
    const bal = await accountBalance(tx, cur.code);
    if (Number(bal) !== 0) throw fieldError('active', `the balance is ${bal}; move it to another account before deactivating`);
  }
  const type = patch.type ?? cur.type;
  let groupId: string | null | undefined = patch.groupId;
  if (patch.type !== undefined && patch.type !== cur.type && groupId === undefined) groupId = await resolveGroup(tx, null, type, patch.code ?? cur.code, false);
  else if (groupId) groupId = await resolveGroup(tx, groupId, type, patch.code ?? cur.code, false);
  const sets: string[] = [];
  const p: unknown[] = [id];
  const set = (col: string, v: unknown): void => {
    p.push(v);
    sets.push(`${col} = $${p.length}`);
  };
  if (patch.name !== undefined) set('name', patch.name);
  if (patch.description !== undefined) set('description', patch.description);
  if (groupId !== undefined) set('group_id', groupId);
  if (patch.active !== undefined) set('active', patch.active);
  if (patch.code !== undefined) set('code', patch.code);
  if (patch.type !== undefined) set('type', patch.type);
  const r = await tx.query(`UPDATE finance.account SET ${sets.join(', ')}, version = version + 1 WHERE id = $1 RETURNING id`, p);
  if (!r.rowCount) throw notFound('account');
  await audit(tx, 'finance.account.update', 'finance.account', id, { fields: Object.keys(patch) });
  return getAccount(tx, id);
}

// ---- cost centres (UC-194) -------------------------------------------------------------------------------------------------------------------------------------
export interface CostCentreView {
  id: string;
  code: string;
  name: string;
  active: boolean;
  version: number;
}
const cview = (r: Record<string, unknown>): CostCentreView => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  active: r.active as boolean,
  version: r.version as number,
});
export async function listCostCentres(tx: Tx, f: { active?: boolean } = {}): Promise<CostCentreView[]> {
  const r = await tx.query(
    `SELECT id, code, name, active, version FROM finance.cost_centre ${f.active === undefined ? '' : 'WHERE active = $1'} ORDER BY code`,
    f.active === undefined ? [] : [f.active],
  );
  return r.rows.map(cview);
}
export async function createCostCentre(tx: Tx, body: unknown): Promise<CostCentreView> {
  const p = parseCostCentre(body);
  const id = uuidv7();
  await tx.query(`INSERT INTO finance.cost_centre (tenant_id, id, code, name, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4)`, [
    id,
    p.code,
    p.name,
    tx.ctx.actorId,
  ]);
  await audit(tx, 'finance.cost_centre.create', 'finance.cost_centre', id, { code: p.code });
  return (await listCostCentres(tx)).find((c) => c.id === id)!;
}
export async function updateCostCentre(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<CostCentreView> {
  assertId(id, 'cost centre');
  const patch = parseCostCentrePatch(body);
  const cur = (await tx.query(`SELECT version FROM finance.cost_centre WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('cost centre');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version as number);
  await tx.query(`UPDATE finance.cost_centre SET name = coalesce($2, name), active = coalesce($3, active), version = version + 1 WHERE id = $1`, [
    id,
    patch.name ?? null,
    patch.active ?? null,
  ]);
  await audit(tx, 'finance.cost_centre.update', 'finance.cost_centre', id, { fields: Object.keys(patch) });
  return (await listCostCentres(tx)).find((c) => c.id === id)!;
}

// ---- settings --------------------------------------------------------------------------------------------------------------------------------------------------
export async function getSettings(tx: Tx): Promise<FinanceSettings> {
  const r = (
    await tx.query(
      `SELECT journal_approval_amount::text, cash_payment_limit::text, require_cost_centre, attachment_required_above::text, expense_basis, expense_approval_amount::text, version FROM finance.setting`,
    )
  ).rows[0];
  if (!r) return DEFAULT_SETTINGS;
  return {
    journalApprovalAmount: r.journal_approval_amount,
    cashPaymentLimit: r.cash_payment_limit,
    requireCostCentre: r.require_cost_centre,
    attachmentRequiredAbove: r.attachment_required_above,
    expenseBasis: r.expense_basis,
    expenseApprovalAmount: r.expense_approval_amount,
    version: r.version,
  };
}
export async function updateSettings(tx: Tx, body: unknown, expectedVersion: number): Promise<FinanceSettings> {
  const patch = parseSettings(body);
  const cur = await getSettings(tx);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const next = { ...cur, ...patch };
  await tx.query(
    `INSERT INTO finance.setting (tenant_id, journal_approval_amount, cash_payment_limit, require_cost_centre, attachment_required_above, expense_basis, expense_approval_amount, updated_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (tenant_id) DO UPDATE SET journal_approval_amount = $1, cash_payment_limit = $2, require_cost_centre = $3, attachment_required_above = $4, expense_basis = $5,
       expense_approval_amount = $6, updated_by = $7, updated_at = now(), version = finance.setting.version + 1`,
    [
      next.journalApprovalAmount,
      next.cashPaymentLimit,
      next.requireCostCentre,
      next.attachmentRequiredAbove,
      next.expenseBasis,
      next.expenseApprovalAmount,
      tx.ctx.actorId,
    ],
  );
  await audit(tx, 'finance.settings.update', 'finance.setting', undefined, { fields: Object.keys(patch) });
  await emit(tx, 'finance.setting', tx.ctx.tenantId, 'FinanceSettingsChanged', { fields: Object.keys(patch) });
  return getSettings(tx);
}

export type { FinanceAccess };
