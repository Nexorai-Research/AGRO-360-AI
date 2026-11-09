import { DomainError, Reader, add, cmp, dec, isIsoDate, isZero, sub, toFixed, validationError } from '#kernel';
import type { Dec, FieldError } from '#kernel';

// M10 rules that need no database: the account vocabulary, the default groups, request parsing, voucher -> journal lines, and the report builders. Money is exact (Dec), never a float.

export const ACCOUNT_TYPES = ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];
export const SECTIONS = [
  'CASH_BANK',
  'RECEIVABLES',
  'INVENTORY',
  'OTHER_ASSETS',
  'PAYABLES',
  'OTHER_LIABILITIES',
  'EQUITY',
  'SALES',
  'OTHER_INCOME',
  'COST_OF_SALES',
  'OPERATING_EXPENSES',
] as const;
export type Section = (typeof SECTIONS)[number];
export const VOUCHER_KINDS = ['JOURNAL', 'PAYMENT', 'RECEIPT', 'CONTRA', 'OPENING'] as const;
export type VoucherKind = (typeof VOUCHER_KINDS)[number];
export const VOUCHER_PREFIX: Readonly<Record<VoucherKind, string>> = { JOURNAL: 'JV', PAYMENT: 'PV', RECEIPT: 'RV', CONTRA: 'CV', OPENING: 'OB' };

/** The D2708 section 2 groups. An account of the default chart joins the group whose range holds its code; a franchise group sits under one of these and inherits its section. */
export interface DefaultGroup {
  code: string;
  name: string;
  type: AccountType;
  section: Section;
  from: string;
  to: string;
  sort: number;
}
export const DEFAULT_GROUPS: readonly DefaultGroup[] = [
  { code: '1100', name: 'Cash and bank', type: 'ASSET', section: 'CASH_BANK', from: '1000', to: '1099', sort: 10 },
  { code: '1200', name: 'Receivables', type: 'ASSET', section: 'RECEIVABLES', from: '1100', to: '1199', sort: 20 },
  { code: '1300', name: 'Inventory', type: 'ASSET', section: 'INVENTORY', from: '1200', to: '1299', sort: 30 },
  { code: '1400', name: 'Input tax and other assets', type: 'ASSET', section: 'OTHER_ASSETS', from: '1300', to: '1999', sort: 40 },
  { code: '2100', name: 'Payables', type: 'LIABILITY', section: 'PAYABLES', from: '2000', to: '2199', sort: 50 },
  { code: '2200', name: 'Tax and other liabilities', type: 'LIABILITY', section: 'OTHER_LIABILITIES', from: '2200', to: '2999', sort: 60 },
  { code: '3100', name: 'Equity', type: 'EQUITY', section: 'EQUITY', from: '3000', to: '3999', sort: 70 },
  { code: '4100', name: 'Sales', type: 'INCOME', section: 'SALES', from: '4000', to: '4899', sort: 80 },
  { code: '4900', name: 'Other income', type: 'INCOME', section: 'OTHER_INCOME', from: '4900', to: '4999', sort: 90 },
  { code: '5100', name: 'Cost of sales', type: 'EXPENSE', section: 'COST_OF_SALES', from: '5000', to: '5049', sort: 100 },
  { code: '6100', name: 'Operating expenses', type: 'EXPENSE', section: 'OPERATING_EXPENSES', from: '5050', to: '6999', sort: 110 },
];
/** The default group of an account code (4 digits), or null for any other code. */
export function defaultGroupFor(code: string): DefaultGroup | null {
  if (!/^\d{4}$/.test(code)) return null;
  return DEFAULT_GROUPS.find((g) => code >= g.from && code <= g.to) ?? null;
}
/** The default group a NEW account of this type falls in when no group is named (the first group of that type). */
export const SECTION_OF_TYPE: Readonly<Record<AccountType, Section>> = {
  ASSET: 'OTHER_ASSETS',
  LIABILITY: 'OTHER_LIABILITIES',
  EQUITY: 'EQUITY',
  INCOME: 'OTHER_INCOME',
  EXPENSE: 'OPERATING_EXPENSES',
};

/** Normal balance side: assets and expenses grow with debits, the rest with credits. */
export const isDebitNature = (t: AccountType): boolean => t === 'ASSET' || t === 'EXPENSE';

const CODE_RE = /^[A-Z0-9][A-Z0-9.-]{2,11}$/;
const NAME = { min: 2, max: 80 } as const;
const CODE_MSG = '3-12 letters, digits, dot or dash (for example 1021 or CASH-2)';

const optStr = (v: string | null | undefined): string | null => (v === undefined || v === null || v === '' ? null : v);
const num = (r: Reader, k: string, required = false): string | undefined =>
  (r.decimal(k, { dp: 2, positive: true, required }) as string | null | undefined) ?? undefined;

// ---- accounts, groups, cost centres ----------------------------------------------------------------------------------------------------------------------------
export interface AccountInput {
  code: string;
  name: string;
  type: AccountType;
  groupId: string | null;
  description: string | null;
  cashBank: 'CASH' | 'BANK' | null;
}
export function parseAccount(body: unknown): AccountInput {
  const r = new Reader(body, ['code', 'name', 'type', 'groupId', 'description', 'cashBank']);
  const code = r.str('code', { max: 12, upper: true, required: true, pattern: CODE_RE, msg: CODE_MSG }) as string | undefined;
  const name = r.str('name', { ...NAME, required: true }) as string | undefined;
  const type = r.oneOf('type', ACCOUNT_TYPES, true);
  const groupId = r.uuid('groupId', { nullable: true });
  const description = r.str('description', { max: 300, nullable: true });
  const cashBank = r.oneOf('cashBank', ['CASH', 'BANK'] as const);
  if (cashBank && type && type !== 'ASSET') r.fail('cashBank', 'only an asset account can be a cash or bank ledger');
  r.done();
  return { code: code!, name: name!, type: type!, groupId: groupId ?? null, description: optStr(description), cashBank: cashBank ?? null };
}
export interface AccountPatch {
  name?: string;
  description?: string | null;
  groupId?: string | null;
  active?: boolean;
  code?: string;
  type?: AccountType;
}
export function parseAccountPatch(body: unknown): AccountPatch {
  const r = new Reader(body, ['name', 'description', 'groupId', 'active', 'code', 'type']);
  const out: AccountPatch = {};
  const name = r.str('name', NAME);
  if (name !== undefined && name !== null) out.name = name;
  const description = r.str('description', { max: 300, nullable: true });
  if (description !== undefined) out.description = optStr(description);
  const groupId = r.uuid('groupId', { nullable: true });
  if (groupId !== undefined) out.groupId = groupId;
  const active = r.bool('active');
  if (active !== undefined) out.active = active;
  const code = r.str('code', { max: 12, upper: true, pattern: CODE_RE, msg: CODE_MSG });
  if (code) out.code = code;
  const type = r.oneOf('type', ACCOUNT_TYPES);
  if (type) out.type = type;
  r.done();
  if (Object.keys(out).length === 0) throw validationError([{ field: 'body', message: 'send at least one field to change' }]);
  return out;
}
export function parseGroup(body: unknown): { code: string; name: string; parentId: string } {
  const r = new Reader(body, ['code', 'name', 'parentId']);
  const code = r.str('code', { max: 20, upper: true, required: true, pattern: /^[A-Z0-9][A-Z0-9-]{1,19}$/, msg: '2-20 letters, digits or dashes' }) as
    string | undefined;
  const name = r.str('name', { ...NAME, required: true }) as string | undefined;
  const parentId = r.uuid('parentId', { required: true }) as string | undefined;
  r.done();
  return { code: code!, name: name!, parentId: parentId! };
}
export function parseCostCentre(body: unknown): { code: string; name: string } {
  const r = new Reader(body, ['code', 'name']);
  const code = r.str('code', { max: 20, upper: true, required: true, pattern: /^[A-Z0-9][A-Z0-9-]{1,19}$/, msg: '2-20 letters, digits or dashes' }) as
    string | undefined;
  const name = r.str('name', { ...NAME, required: true }) as string | undefined;
  r.done();
  return { code: code!, name: name! };
}
export function parseCostCentrePatch(body: unknown): { name?: string; active?: boolean } {
  const r = new Reader(body, ['name', 'active']);
  const out: { name?: string; active?: boolean } = {};
  const name = r.str('name', NAME);
  if (name) out.name = name;
  const active = r.bool('active');
  if (active !== undefined) out.active = active;
  r.done();
  if (Object.keys(out).length === 0) throw validationError([{ field: 'body', message: 'send at least one field to change' }]);
  return out;
}

// ---- settings --------------------------------------------------------------------------------------------------------------------------------------------------
export interface FinanceSettings {
  journalApprovalAmount: string | null;
  cashPaymentLimit: string | null;
  requireCostCentre: boolean;
  attachmentRequiredAbove: string | null;
  /** when an expense reaches the books: at payment (CASH) or at approval (ACCRUAL), D2905-OD-01 */
  expenseBasis: 'CASH' | 'ACCRUAL';
  expenseApprovalAmount: string | null;
  version: number;
}
export const DEFAULT_SETTINGS: FinanceSettings = {
  journalApprovalAmount: null,
  cashPaymentLimit: null,
  requireCostCentre: false,
  attachmentRequiredAbove: null,
  expenseBasis: 'CASH',
  expenseApprovalAmount: null,
  version: 1,
};
export function parseSettings(body: unknown): Partial<Omit<FinanceSettings, 'version'>> {
  const r = new Reader(body, [
    'journalApprovalAmount',
    'cashPaymentLimit',
    'requireCostCentre',
    'attachmentRequiredAbove',
    'expenseBasis',
    'expenseApprovalAmount',
  ]);
  const out: Partial<Omit<FinanceSettings, 'version'>> = {};
  for (const k of ['journalApprovalAmount', 'cashPaymentLimit', 'attachmentRequiredAbove', 'expenseApprovalAmount'] as const) {
    const v = r.decimal(k, { dp: 2, positive: true, nullable: true });
    if (v !== undefined) out[k] = v;
  }
  const b = r.bool('requireCostCentre');
  if (b !== undefined) out.requireCostCentre = b;
  const basis = r.oneOf('expenseBasis', ['CASH', 'ACCRUAL'] as const);
  if (basis !== undefined) out.expenseBasis = basis;
  r.done();
  return out;
}

// ---- vouchers --------------------------------------------------------------------------------------------------------------------------------------------------
export interface VoucherLineInput {
  accountId: string;
  debit: string;
  credit: string;
  branchId: string | null;
  costCentreId: string | null;
  narration: string | null;
}
export interface VoucherInput {
  kind: VoucherKind;
  voucherDate: string | null;
  branchId: string | null;
  narration: string;
  attachmentRef: string | null;
  lines: VoucherLineInput[];
  /** Contra only: the shift (or other source) whose cash is being deposited. */
  sourceRef: { type: string; id: string } | null;
  /** Save and post in one step (payment, receipt and contra vouchers are normally posted at once). */
  postNow: boolean;
}
const COMMON = ['voucherDate', 'branchId', 'narration', 'attachmentRef', 'postNow'] as const;

function readItem(raw: unknown, i: number, side: 'debit' | 'credit', errs: FieldError[]): VoucherLineInput | null {
  const r = new Reader(raw, ['accountId', 'amount', 'branchId', 'costCentreId', 'narration'], `items[${i}]`);
  const accountId = r.uuid('accountId', { required: true }) as string | undefined;
  const amount = num(r, 'amount', true);
  const branchId = r.uuid('branchId', { nullable: true });
  const costCentreId = r.uuid('costCentreId', { nullable: true });
  const narration = r.str('narration', { max: 300, nullable: true });
  if (r.errs.length) {
    errs.push(...r.errs);
    return null;
  }
  return {
    accountId: accountId!,
    debit: side === 'debit' ? amount! : '0.00',
    credit: side === 'credit' ? amount! : '0.00',
    branchId: branchId ?? null,
    costCentreId: costCentreId ?? null,
    narration: optStr(narration),
  };
}
/** Parses a voucher request of one kind into the lines of its journal. Nothing here touches the database; accounts are checked when the voucher is saved and again when it posts. */
export function parseVoucher(kind: VoucherKind, body: unknown): VoucherInput {
  const errsOut: FieldError[] = [];
  const extra: Record<VoucherKind, readonly string[]> = {
    JOURNAL: ['lines'],
    PAYMENT: ['paidFromAccountId', 'items'],
    RECEIPT: ['receivedIntoAccountId', 'items'],
    CONTRA: ['fromAccountId', 'toAccountId', 'amount', 'sourceType', 'sourceId'],
    OPENING: ['lines'],
  };
  const r = new Reader(body, [...COMMON, ...extra[kind]]);
  const voucherDate = r.date('voucherDate');
  const branchId = r.uuid('branchId', { nullable: true });
  const narration = r.str('narration', { min: 3, max: 500, required: true }) as string | undefined;
  const attachmentRef = r.str('attachmentRef', { max: 300, nullable: true });
  const postNow = r.bool('postNow');
  const lines: VoucherLineInput[] = [];
  let sourceRef: VoucherInput['sourceRef'] = null;

  if (kind === 'JOURNAL' || kind === 'OPENING') {
    const raw = r.arr('lines', 100, { required: true, min: kind === 'JOURNAL' ? 2 : 1 });
    (raw ?? []).forEach((l, i) => {
      const lr = new Reader(l, ['accountId', 'debit', 'credit', 'branchId', 'costCentreId', 'narration'], `lines[${i}]`);
      const accountId = lr.uuid('accountId', { required: true }) as string | undefined;
      const debit = lr.decimal('debit', { dp: 2 }) as string | undefined;
      const credit = lr.decimal('credit', { dp: 2 }) as string | undefined;
      const lb = lr.uuid('branchId', { nullable: true });
      const cc = lr.uuid('costCentreId', { nullable: true });
      const ln = lr.str('narration', { max: 300, nullable: true });
      const d = dec(debit ?? '0');
      const c = dec(credit ?? '0');
      if (!lr.errs.length && ((isZero(d) && isZero(c)) || (!isZero(d) && !isZero(c))))
        lr.fail('debit', 'a line has either a debit or a credit amount, greater than zero');
      errsOut.push(...lr.errs);
      if (!lr.errs.length)
        lines.push({
          accountId: accountId!,
          debit: toFixed(d, 2),
          credit: toFixed(c, 2),
          branchId: lb ?? null,
          costCentreId: cc ?? null,
          narration: optStr(ln),
        });
    });
  } else if (kind === 'PAYMENT' || kind === 'RECEIPT') {
    const bankKey = kind === 'PAYMENT' ? 'paidFromAccountId' : 'receivedIntoAccountId';
    const bank = r.uuid(bankKey, { required: true }) as string | undefined;
    const raw = r.arr('items', 50, { required: true, min: 1 });
    // payment: expense accounts are debited, the cash / bank ledger credited; receipt: the other way round
    const side = kind === 'PAYMENT' ? 'debit' : 'credit';
    const items: VoucherLineInput[] = [];
    (raw ?? []).forEach((it, i) => {
      const li = readItem(it, i, side, errsOut);
      if (li) items.push(li);
    });
    let total: Dec = 0n;
    for (const it of items) total = add(total, dec(side === 'debit' ? it.debit : it.credit));
    if (bank && items.length && !errsOut.length) {
      const totalStr = toFixed(total, 2);
      lines.push(...items);
      lines.push({
        accountId: bank,
        debit: kind === 'RECEIPT' ? totalStr : '0.00',
        credit: kind === 'PAYMENT' ? totalStr : '0.00',
        branchId: branchId ?? null,
        costCentreId: null,
        narration: null,
      });
      if (items.some((x) => x.accountId === bank)) errsOut.push({ field: 'items', message: 'an item cannot use the cash / bank ledger itself' });
    }
  } else {
    const from = r.uuid('fromAccountId', { required: true }) as string | undefined;
    const to = r.uuid('toAccountId', { required: true }) as string | undefined;
    const amount = num(r, 'amount', true);
    const st = r.str('sourceType', { max: 40, nullable: true, pattern: /^[a-z][a-z0-9_.]*$/, msg: 'is not a valid source type' });
    const si = r.uuid('sourceId', { nullable: true });
    if (from && to && from === to) r.fail('toAccountId', 'must be a different account from the one money leaves');
    if ((st && !si) || (!st && si)) r.fail('sourceId', 'sourceType and sourceId go together');
    if (st && si) sourceRef = { type: st, id: si };
    if (from && to && amount) {
      lines.push({ accountId: to, debit: amount, credit: '0.00', branchId: branchId ?? null, costCentreId: null, narration: null });
      lines.push({ accountId: from, debit: '0.00', credit: amount, branchId: branchId ?? null, costCentreId: null, narration: null });
    }
  }
  r.errs.push(...errsOut);
  r.done();
  return {
    kind,
    voucherDate: voucherDate ?? null,
    branchId: branchId ?? null,
    narration: narration!,
    attachmentRef: optStr(attachmentRef),
    lines,
    sourceRef,
    postNow: postNow === true,
  };
}

export function totals(lines: readonly { debit: string; credit: string }[]): { debit: Dec; credit: Dec } {
  let d: Dec = 0n;
  let c: Dec = 0n;
  for (const l of lines) {
    d = add(d, dec(l.debit));
    c = add(c, dec(l.credit));
  }
  return { debit: d, credit: c };
}
/** Σ debit = Σ credit and at least two lines: refused here with the figures, and again by the database at commit (INV-03). */
export function assertBalanced(lines: readonly { debit: string; credit: string }[]): void {
  if (lines.length < 2) throw new DomainError('JOURNAL_TOO_FEW_LINES', 'a voucher needs at least two lines');
  const t = totals(lines);
  if (t.debit !== t.credit)
    throw new DomainError(
      'JOURNAL_UNBALANCED',
      `debit ${toFixed(t.debit, 2)} credit ${toFixed(t.credit, 2)} (difference ${toFixed(sub(t.debit, t.credit), 2)})`,
    );
  if (isZero(t.debit)) throw new DomainError('JOURNAL_UNBALANCED', 'a voucher with no amount cannot be posted');
}

export function parseReverse(body: unknown): { reason: string; date: string | null } {
  const r = new Reader(body, ['reason', 'date']);
  const reason = r.str('reason', { min: 5, max: 500, required: true }) as string | undefined;
  const date = r.date('date');
  r.done();
  return { reason: reason!, date: date ?? null };
}
export function parseNote(body: unknown): { note: string | null } {
  const r = new Reader(body, ['note']);
  const note = r.str('note', { max: 500, nullable: true });
  r.done();
  return { note: optStr(note) };
}

// ---- opening balances ------------------------------------------------------------------------------------------------------------------------------------------
export interface OpeningInput {
  asOn: string;
  narration: string;
  lines: { accountId: string; debit: string; credit: string }[];
}
export function parseOpening(body: unknown): OpeningInput {
  const r = new Reader(body, ['asOn', 'narration', 'lines']);
  const asOn = r.date('asOn', { required: true }) as string | undefined;
  const narration = r.str('narration', { min: 3, max: 300 });
  const raw = r.arr('lines', 500, { required: true, min: 1 });
  const lines: OpeningInput['lines'] = [];
  const seen = new Set<string>();
  (raw ?? []).forEach((l, i) => {
    const lr = new Reader(l, ['accountId', 'debit', 'credit'], `lines[${i}]`);
    const accountId = lr.uuid('accountId', { required: true }) as string | undefined;
    const debit = lr.decimal('debit', { dp: 2 }) as string | undefined;
    const credit = lr.decimal('credit', { dp: 2 }) as string | undefined;
    const d = dec(debit ?? '0');
    const c = dec(credit ?? '0');
    if (!lr.errs.length && ((isZero(d) && isZero(c)) || (!isZero(d) && !isZero(c))))
      lr.fail('debit', 'a line has either a debit or a credit amount, greater than zero');
    if (accountId && seen.has(accountId)) lr.fail('accountId', 'appears twice; enter each account once');
    if (accountId) seen.add(accountId);
    r.errs.push(...lr.errs);
    if (!lr.errs.length) lines.push({ accountId: accountId!, debit: toFixed(d, 2), credit: toFixed(c, 2) });
  });
  r.done();
  return { asOn: asOn!, narration: narration ?? 'Opening balances', lines };
}

// ---- bank accounts ---------------------------------------------------------------------------------------------------------------------------------------------
export interface BankInput {
  bankName: string;
  branchName: string | null;
  ifsc: string;
  holderName: string;
  accountNumber: string;
  upiVpa: string | null;
  branchId: string | null;
  ledgerName: string | null;
}
export function parseBank(body: unknown): BankInput {
  const r = new Reader(body, ['bankName', 'branchName', 'ifsc', 'holderName', 'accountNumber', 'upiVpa', 'branchId', 'ledgerName']);
  const bankName = r.str('bankName', { ...NAME, required: true }) as string | undefined;
  const branchName = r.str('branchName', { max: 80, nullable: true });
  const ifsc = r.str('ifsc', {
    max: 11,
    min: 11,
    upper: true,
    required: true,
    pattern: /^[A-Z]{4}0[A-Z0-9]{6}$/,
    msg: 'is not a valid IFSC (4 letters, 0, 6 characters)',
  }) as string | undefined;
  const holderName = r.str('holderName', { min: 2, max: 100, required: true }) as string | undefined;
  const accountNumber = r.str('accountNumber', {
    min: 6,
    max: 24,
    upper: true,
    required: true,
    normalize: (v) => v.replace(/[\s-]/g, ''),
    pattern: /^[0-9A-Z]{6,24}$/,
    msg: 'must be 6-24 letters or digits',
  }) as string | undefined;
  const upiVpa = r.str('upiVpa', { max: 100, nullable: true, pattern: /^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9]{2,32}$/, msg: 'is not a valid UPI address' });
  const branchId = r.uuid('branchId', { nullable: true });
  const ledgerName = r.str('ledgerName', { ...NAME, nullable: true });
  r.done();
  return {
    bankName: bankName!,
    branchName: optStr(branchName),
    ifsc: ifsc!,
    holderName: holderName!,
    accountNumber: accountNumber!,
    upiVpa: optStr(upiVpa),
    branchId: branchId ?? null,
    ledgerName: optStr(ledgerName),
  };
}
export function parseBankPatch(body: unknown): {
  bankName?: string;
  branchName?: string | null;
  holderName?: string;
  upiVpa?: string | null;
  active?: boolean;
} {
  const r = new Reader(body, ['bankName', 'branchName', 'holderName', 'upiVpa', 'active']);
  const out: ReturnType<typeof parseBankPatch> = {};
  const bankName = r.str('bankName', NAME);
  if (bankName) out.bankName = bankName;
  const branchName = r.str('branchName', { max: 80, nullable: true });
  if (branchName !== undefined) out.branchName = optStr(branchName);
  const holderName = r.str('holderName', { min: 2, max: 100 });
  if (holderName) out.holderName = holderName;
  const upiVpa = r.str('upiVpa', { max: 100, nullable: true, pattern: /^[A-Za-z0-9._-]{2,64}@[A-Za-z0-9]{2,32}$/, msg: 'is not a valid UPI address' });
  if (upiVpa !== undefined) out.upiVpa = optStr(upiVpa);
  const active = r.bool('active');
  if (active !== undefined) out.active = active;
  r.done();
  if (Object.keys(out).length === 0) throw validationError([{ field: 'body', message: 'send at least one field to change' }]);
  return out;
}
export const maskAccountNumber = (last4: string): string => `XXXXXX${last4}`;

// ---- report filters --------------------------------------------------------------------------------------------------------------------------------------------
export interface Range {
  from: string | null;
  to: string;
}
/** from / to / asOn query values -> a range. `to` defaults to today, `from` stays open (everything before it counts as opening). */
export function parseRange(q: { from?: string; to?: string; asOn?: string }, today: string): Range {
  const errs: FieldError[] = [];
  const to = q.to ?? q.asOn ?? today;
  if (!isIsoDate(to)) errs.push({ field: q.asOn ? 'asOn' : 'to', message: 'must be a date (YYYY-MM-DD)' });
  if (q.from !== undefined && !isIsoDate(q.from)) errs.push({ field: 'from', message: 'must be a date (YYYY-MM-DD)' });
  if (!errs.length && q.from && q.from > to) errs.push({ field: 'from', message: 'is after the end date' });
  if (errs.length) throw validationError(errs);
  return { from: q.from ?? null, to };
}

// ---- report builders -------------------------------------------------------------------------------------------------------------------------------------------
export interface BalanceRow {
  accountId: string;
  code: string;
  name: string;
  type: AccountType;
  groupId: string | null;
  groupName: string | null;
  section: Section | null;
  /** Σ(debit - credit) before the range */
  opening: string;
  debit: string;
  credit: string;
}
export interface TrialRow extends BalanceRow {
  openingDr: string;
  openingCr: string;
  closingDr: string;
  closingCr: string;
}
const split = (net: Dec): { dr: string; cr: string } => (net >= 0n ? { dr: toFixed(net, 2), cr: '0.00' } : { dr: '0.00', cr: toFixed(-net, 2) });

export interface TrialBalance {
  rows: TrialRow[];
  groups: {
    groupId: string | null;
    groupName: string;
    openingDr: string;
    openingCr: string;
    debit: string;
    credit: string;
    closingDr: string;
    closingCr: string;
    accounts: number;
  }[];
  totals: { openingDr: string; openingCr: string; debit: string; credit: string; closingDr: string; closingCr: string };
  balanced: boolean;
}
export function buildTrialBalance(rows: readonly BalanceRow[], includeZero: boolean): TrialBalance {
  const out: TrialRow[] = [];
  for (const r of rows) {
    const o = dec(r.opening);
    const d = dec(r.debit);
    const c = dec(r.credit);
    const closing = add(o, sub(d, c));
    if (!includeZero && isZero(o) && isZero(d) && isZero(c)) continue;
    const os = split(o);
    const cs = split(closing);
    out.push({ ...r, openingDr: os.dr, openingCr: os.cr, closingDr: cs.dr, closingCr: cs.cr });
  }
  const sum = (pick: (r: TrialRow) => string, rs: readonly TrialRow[] = out): Dec => rs.reduce((a, r) => add(a, dec(pick(r))), 0n);
  const groups = new Map<string, TrialRow[]>();
  for (const r of out) {
    const k = r.groupId ?? '-';
    groups.set(k, [...(groups.get(k) ?? []), r]);
  }
  const grouped = [...groups.values()].map((rs) => ({
    groupId: rs[0]!.groupId,
    groupName: rs[0]!.groupName ?? 'Ungrouped',
    openingDr: toFixed(
      sum((r) => r.openingDr, rs),
      2,
    ),
    openingCr: toFixed(
      sum((r) => r.openingCr, rs),
      2,
    ),
    debit: toFixed(
      sum((r) => r.debit, rs),
      2,
    ),
    credit: toFixed(
      sum((r) => r.credit, rs),
      2,
    ),
    closingDr: toFixed(
      sum((r) => r.closingDr, rs),
      2,
    ),
    closingCr: toFixed(
      sum((r) => r.closingCr, rs),
      2,
    ),
    accounts: rs.length,
  }));
  const totals = {
    openingDr: toFixed(
      sum((r) => r.openingDr),
      2,
    ),
    openingCr: toFixed(
      sum((r) => r.openingCr),
      2,
    ),
    debit: toFixed(
      sum((r) => r.debit),
      2,
    ),
    credit: toFixed(
      sum((r) => r.credit),
      2,
    ),
    closingDr: toFixed(
      sum((r) => r.closingDr),
      2,
    ),
    closingCr: toFixed(
      sum((r) => r.closingCr),
      2,
    ),
  };
  return {
    rows: out,
    groups: grouped,
    totals,
    balanced: totals.openingDr === totals.openingCr && totals.debit === totals.credit && totals.closingDr === totals.closingCr,
  };
}

export interface PlLine {
  accountId: string;
  code: string;
  name: string;
  amount: string;
}
export interface PlSection {
  section: Section;
  label: string;
  total: string;
  lines: PlLine[];
}
export interface ProfitLoss {
  sections: PlSection[];
  netSales: string;
  costOfSales: string;
  grossProfit: string;
  operatingExpenses: string;
  otherIncome: string;
  netProfit: string;
}
const PL_LABEL: Partial<Record<Section, string>> = {
  SALES: 'Sales (net of returns and discounts)',
  COST_OF_SALES: 'Cost of sales',
  OPERATING_EXPENSES: 'Operating expenses',
  OTHER_INCOME: 'Other income',
};
/** `rows` = income and expense accounts with their debit / credit in the range. Income reads credit - debit, expense debit - credit; contra accounts (returns, discounts) simply carry the other sign. */
export function buildProfitLoss(rows: readonly Pick<BalanceRow, 'accountId' | 'code' | 'name' | 'type' | 'section' | 'debit' | 'credit'>[]): ProfitLoss {
  const order: Section[] = ['SALES', 'COST_OF_SALES', 'OPERATING_EXPENSES', 'OTHER_INCOME'];
  const secs = new Map<Section, PlLine[]>(order.map((s) => [s, []]));
  for (const r of rows) {
    if (r.type !== 'INCOME' && r.type !== 'EXPENSE') continue;
    const net = r.type === 'INCOME' ? sub(dec(r.credit), dec(r.debit)) : sub(dec(r.debit), dec(r.credit));
    if (isZero(net)) continue;
    const s: Section = r.section && order.includes(r.section) ? r.section : r.type === 'INCOME' ? 'OTHER_INCOME' : 'OPERATING_EXPENSES';
    secs.get(s)!.push({ accountId: r.accountId, code: r.code, name: r.name, amount: toFixed(net, 2) });
  }
  const total = (s: Section): Dec => secs.get(s)!.reduce((a, l) => add(a, dec(l.amount)), 0n);
  const netSales = total('SALES');
  const cos = total('COST_OF_SALES');
  const opex = total('OPERATING_EXPENSES');
  const other = total('OTHER_INCOME');
  const gross = sub(netSales, cos);
  const net = sub(add(gross, other), opex);
  return {
    sections: order.map((s) => ({ section: s, label: PL_LABEL[s]!, total: toFixed(total(s), 2), lines: secs.get(s)! })),
    netSales: toFixed(netSales, 2),
    costOfSales: toFixed(cos, 2),
    grossProfit: toFixed(gross, 2),
    operatingExpenses: toFixed(opex, 2),
    otherIncome: toFixed(other, 2),
    netProfit: toFixed(net, 2),
  };
}

export interface BsLine {
  accountId: string | null;
  code: string;
  name: string;
  amount: string;
}
export interface BsSection {
  section: Section | 'PROFIT';
  label: string;
  total: string;
  lines: BsLine[];
}
export interface BalanceSheet {
  assets: BsSection[];
  liabilities: BsSection[];
  equity: BsSection[];
  totalAssets: string;
  totalLiabilities: string;
  totalEquity: string;
  currentYearProfit: string;
  earlierYearsProfit: string;
  balanced: boolean;
}
const BS_LABEL: Partial<Record<Section, string>> = {
  CASH_BANK: 'Cash and bank',
  RECEIVABLES: 'Receivables',
  INVENTORY: 'Inventory',
  OTHER_ASSETS: 'Input tax and other assets',
  PAYABLES: 'Payables',
  OTHER_LIABILITIES: 'Tax and other liabilities',
  EQUITY: 'Equity',
};
/**
 * Balance sheet from balances up to the date. Profit that has not been closed into retained earnings (current year, and earlier years until UC-196 closes them) is shown inside equity,
 * so assets = liabilities + equity holds by construction of balanced journals; `balanced` is the check that must never be false.
 */
export function buildBalanceSheet(
  rows: readonly { accountId: string; code: string; name: string; type: AccountType; section: Section | null; net: string }[],
  profit: { current: string; earlier: string },
): BalanceSheet {
  const make = (type: AccountType, order: Section[], fallback: Section): BsSection[] => {
    const m = new Map<Section, BsLine[]>(order.map((s) => [s, []]));
    for (const r of rows) {
      if (r.type !== type) continue;
      const net = dec(r.net); // debit - credit
      if (isZero(net)) continue;
      const amount = isDebitNature(type) ? net : -net;
      const s = r.section && m.has(r.section) ? r.section : fallback;
      m.get(s)!.push({ accountId: r.accountId, code: r.code, name: r.name, amount: toFixed(amount, 2) });
    }
    return order.map((s) => ({
      section: s,
      label: BS_LABEL[s]!,
      total: toFixed(
        m.get(s)!.reduce((a, l) => add(a, dec(l.amount)), 0n),
        2,
      ),
      lines: m.get(s)!,
    }));
  };
  const assets = make('ASSET', ['CASH_BANK', 'RECEIVABLES', 'INVENTORY', 'OTHER_ASSETS'], 'OTHER_ASSETS');
  const liabilities = make('LIABILITY', ['PAYABLES', 'OTHER_LIABILITIES'], 'OTHER_LIABILITIES');
  const equity = make('EQUITY', ['EQUITY'], 'EQUITY');
  const cur = dec(profit.current);
  const earlier = dec(profit.earlier);
  const profitLines: BsLine[] = [];
  if (!isZero(earlier))
    profitLines.push({ accountId: null, code: '', name: 'Profit of earlier years (not yet closed to retained earnings)', amount: toFixed(earlier, 2) });
  if (!isZero(cur)) profitLines.push({ accountId: null, code: '', name: 'Profit of the current financial year', amount: toFixed(cur, 2) });
  equity.push({ section: 'PROFIT', label: 'Profit not yet closed', total: toFixed(add(cur, earlier), 2), lines: profitLines });
  const sum = (secs: readonly BsSection[]): Dec => secs.reduce((a, s) => add(a, dec(s.total)), 0n);
  const ta = sum(assets);
  const tl = sum(liabilities);
  const te = sum(equity);
  return {
    assets,
    liabilities,
    equity,
    totalAssets: toFixed(ta, 2),
    totalLiabilities: toFixed(tl, 2),
    totalEquity: toFixed(te, 2),
    currentYearProfit: toFixed(cur, 2),
    earlierYearsProfit: toFixed(earlier, 2),
    balanced: cmp(ta, add(tl, te)) === 0,
  };
}

/** Reports are exported as CSV; a cell that starts with = + - @ is prefixed so a spreadsheet never runs it as a formula. */
export function csvCell(v: unknown): string {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (head: readonly string[], rows: readonly (readonly unknown[])[]): string =>
  [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
