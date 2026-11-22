import { DomainError, Reader, add, cmp, dec, isIsoDate, isZero, sub, toFixed } from '#kernel';
import type { Dec } from '#kernel';

// M10 slice B rules that need no database: expense and petty cash requests, bank statement parsing and matching, budgets and variance, working-capital ratios, the Tally / generic export.

const optStr = (v: string | null | undefined): string | null => (v === undefined || v === null || v === '' ? null : v);
export const addDaysIso = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const daysApart = (a: string, b: string): number => Math.abs(Math.round((Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / 86_400_000));

// ---- expenses (UC-185, 367) --------------------------------------------------------------------------------------------------------------------------------------------
export interface ExpenseInput {
  expenseDate: string | null;
  branchId: string | null;
  accountId: string;
  payee: string;
  amount: string;
  taxAmount: string;
  inputTaxEligible: boolean;
  documentNo: string | null;
  attachmentRef: string | null;
  costCentreId: string | null;
  notes: string | null;
  confirmDuplicate: boolean;
}
const EXPENSE_KEYS = [
  'expenseDate',
  'branchId',
  'accountId',
  'payee',
  'amount',
  'taxAmount',
  'inputTaxEligible',
  'documentNo',
  'attachmentRef',
  'costCentreId',
  'notes',
  'confirmDuplicate',
];
export function parseExpense(body: unknown): ExpenseInput {
  const r = new Reader(body, EXPENSE_KEYS);
  const expenseDate = r.date('expenseDate');
  const branchId = r.uuid('branchId', { nullable: true });
  const accountId = r.uuid('accountId', { required: true }) as string | undefined;
  const payee = r.str('payee', { min: 2, max: 100, required: true }) as string | undefined;
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true }) as string | undefined;
  const taxAmount = r.decimal('taxAmount', { dp: 2 }) as string | undefined;
  const eligible = r.bool('inputTaxEligible');
  const documentNo = r.str('documentNo', { max: 60, nullable: true });
  const attachmentRef = r.str('attachmentRef', { max: 300, nullable: true });
  const costCentreId = r.uuid('costCentreId', { nullable: true });
  const notes = r.str('notes', { max: 500, nullable: true });
  const confirm = r.bool('confirmDuplicate');
  if (eligible && (!taxAmount || isZero(dec(taxAmount)))) r.fail('taxAmount', 'enter the tax amount when the input tax is eligible');
  r.done();
  return {
    expenseDate: expenseDate ?? null,
    branchId: branchId ?? null,
    accountId: accountId!,
    payee: payee!,
    amount: amount!,
    taxAmount: taxAmount ?? '0.00',
    inputTaxEligible: eligible === true,
    documentNo: optStr(documentNo),
    attachmentRef: optStr(attachmentRef),
    costCentreId: costCentreId ?? null,
    notes: optStr(notes),
    confirmDuplicate: confirm === true,
  };
}
/** Same payee, amount, date and document number = a likely duplicate (D2905 section 2). */
export const duplicateKey = (e: { payee: string; amount: string; expenseDate: string; documentNo: string | null }): string =>
  [e.payee.trim().toLowerCase().replace(/\s+/g, ' '), toFixed(dec(e.amount), 2), e.expenseDate, (e.documentNo ?? '').trim().toLowerCase()].join('|');

export function parsePay(body: unknown): { paymentAccountId: string; paidOn: string | null } {
  const r = new Reader(body, ['paymentAccountId', 'paidOn']);
  const paymentAccountId = r.uuid('paymentAccountId', { required: true }) as string | undefined;
  const paidOn = r.date('paidOn');
  r.done();
  return { paymentAccountId: paymentAccountId!, paidOn: paidOn ?? null };
}
export function parseTemplate(body: unknown): {
  name: string;
  accountId: string;
  payee: string;
  amount: string;
  taxAmount: string;
  inputTaxEligible: boolean;
  branchId: string | null;
  costCentreId: string | null;
  dayOfMonth: number;
  startDate: string;
} {
  const r = new Reader(body, ['name', 'accountId', 'payee', 'amount', 'taxAmount', 'inputTaxEligible', 'branchId', 'costCentreId', 'dayOfMonth', 'startDate']);
  const name = r.str('name', { min: 2, max: 80, required: true }) as string | undefined;
  const accountId = r.uuid('accountId', { required: true }) as string | undefined;
  const payee = r.str('payee', { min: 2, max: 100, required: true }) as string | undefined;
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true }) as string | undefined;
  const taxAmount = r.decimal('taxAmount', { dp: 2 }) as string | undefined;
  const eligible = r.bool('inputTaxEligible');
  const branchId = r.uuid('branchId', { nullable: true });
  const costCentreId = r.uuid('costCentreId', { nullable: true });
  const day = r.int('dayOfMonth', 1, 28);
  const startDate = r.date('startDate', { required: true }) as string | undefined;
  r.done();
  return {
    name: name!,
    accountId: accountId!,
    payee: payee!,
    amount: amount!,
    taxAmount: taxAmount ?? '0.00',
    inputTaxEligible: eligible === true,
    branchId: branchId ?? null,
    costCentreId: costCentreId ?? null,
    dayOfMonth: (day as number | undefined) ?? 1,
    startDate: startDate!,
  };
}
/** The occurrence of a monthly template on or after `from` (day 1-28 so every month has it). */
export function nextOccurrence(from: string, dayOfMonth: number): string {
  const d = new Date(`${from}T00:00:00Z`);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const day = String(dayOfMonth).padStart(2, '0');
  const thisMonth = `${y}-${String(m + 1).padStart(2, '0')}-${day}`;
  if (thisMonth >= from) return thisMonth;
  const nm = m === 11 ? { y: y + 1, m: 0 } : { y, m: m + 1 };
  return `${nm.y}-${String(nm.m + 1).padStart(2, '0')}-${day}`;
}

// ---- petty cash (UC-198) -----------------------------------------------------------------------------------------------------------------------------------------------
export function parseFund(body: unknown): { branchId: string; floatAmount: string; custodian: string } {
  const r = new Reader(body, ['branchId', 'floatAmount', 'custodian']);
  const branchId = r.uuid('branchId', { required: true }) as string | undefined;
  const floatAmount = r.decimal('floatAmount', { dp: 2, positive: true, required: true }) as string | undefined;
  const custodian = r.str('custodian', { min: 2, max: 80, required: true }) as string | undefined;
  r.done();
  return { branchId: branchId!, floatAmount: floatAmount!, custodian: custodian! };
}
export function parsePettyExpense(body: unknown): {
  accountId: string;
  amount: string;
  narration: string;
  date: string | null;
  slipRef: string | null;
  costCentreId: string | null;
} {
  const r = new Reader(body, ['accountId', 'amount', 'narration', 'date', 'slipRef', 'costCentreId']);
  const accountId = r.uuid('accountId', { required: true }) as string | undefined;
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true }) as string | undefined;
  const narration = r.str('narration', { min: 3, max: 300, required: true }) as string | undefined;
  const date = r.date('date');
  const slipRef = r.str('slipRef', { max: 100, nullable: true });
  const costCentreId = r.uuid('costCentreId', { nullable: true });
  r.done();
  return { accountId: accountId!, amount: amount!, narration: narration!, date: date ?? null, slipRef: optStr(slipRef), costCentreId: costCentreId ?? null };
}
export function parseReplenish(body: unknown): { fromAccountId: string; date: string | null } {
  const r = new Reader(body, ['fromAccountId', 'date']);
  const fromAccountId = r.uuid('fromAccountId', { required: true }) as string | undefined;
  const date = r.date('date');
  r.done();
  return { fromAccountId: fromAccountId!, date: date ?? null };
}
export function parseCount(body: unknown): { countedAmount: string; date: string | null; note: string | null } {
  const r = new Reader(body, ['countedAmount', 'date', 'note']);
  const countedAmount = r.decimal('countedAmount', { dp: 2, required: true }) as string | undefined;
  const date = r.date('date');
  const note = r.str('note', { max: 300, nullable: true });
  r.done();
  return { countedAmount: countedAmount!, date: date ?? null, note: optStr(note) };
}

// ---- bank statement import and matching (UC-187, 358, 359) --------------------------------------------------------------------------------------------------------
export interface StatementLine {
  lineNo: number;
  date: string;
  narration: string;
  reference: string | null;
  withdrawal: string;
  deposit: string;
  balance: string | null;
}
export interface ColumnMapping {
  date: string;
  narration?: string;
  reference?: string;
  withdrawal?: string;
  deposit?: string;
  /** one signed column instead of withdrawal / deposit: negative = money out */
  amount?: string;
  balance?: string;
}
export function parseImport(body: unknown): { bankAccountId: string; fileName: string; csv: string; mapping: ColumnMapping } {
  const r = new Reader(body, ['bankAccountId', 'fileName', 'csv', 'mapping']);
  const bankAccountId = r.uuid('bankAccountId', { required: true }) as string | undefined;
  const fileName = r.str('fileName', { max: 200, required: true }) as string | undefined;
  const csv = r.str('csv', { min: 10, max: 2_000_000, required: true }) as string | undefined;
  let mapping: ColumnMapping | undefined;
  if (!r.has('mapping')) r.fail('mapping', 'is required');
  else {
    const m = new Reader(r.body.mapping, ['date', 'narration', 'reference', 'withdrawal', 'deposit', 'amount', 'balance'], 'mapping');
    const date = m.str('date', { max: 60, required: true }) as string | undefined;
    const narration = m.str('narration', { max: 60 });
    const reference = m.str('reference', { max: 60 });
    const withdrawal = m.str('withdrawal', { max: 60 });
    const deposit = m.str('deposit', { max: 60 });
    const amount = m.str('amount', { max: 60 });
    const balance = m.str('balance', { max: 60 });
    if (!amount && !(withdrawal && deposit)) m.fail('amount', 'map either one amount column or both withdrawal and deposit');
    r.errs.push(...m.errs);
    if (!m.errs.length)
      mapping = {
        date: date!,
        ...(narration ? { narration } : {}),
        ...(reference ? { reference } : {}),
        ...(withdrawal ? { withdrawal } : {}),
        ...(deposit ? { deposit } : {}),
        ...(amount ? { amount } : {}),
        ...(balance ? { balance } : {}),
      };
  }
  r.done();
  return { bankAccountId: bankAccountId!, fileName: fileName!, csv: csv!, mapping: mapping! };
}
/** A small CSV reader: quoted cells, doubled quotes, commas and line breaks inside quotes. */
export function parseCsvText(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text; // a byte-order mark from a spreadsheet export
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (q) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}
const toIsoDate = (raw: string): string | null => {
  const s = raw.trim();
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) return isIsoDate(s) ? s : null;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (!m) return null;
  const iso = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return isIsoDate(iso) ? iso : null;
};
const toMoney = (raw: string | undefined): string | null => {
  if (raw === undefined) return null;
  const s = raw.replace(/[,\s]/g, '').replace(/^\((.*)\)$/, '-$1');
  if (s === '' || s === '-') return '0.00';
  if (!/^-?\d+(\.\d{1,4})?$/.test(s)) return null;
  return toFixed(dec(s.replace(/^-/, '')), 2).replace(/^/, s.startsWith('-') ? '-' : '');
};
export function parseStatement(csv: string, mapping: ColumnMapping): { lines: StatementLine[]; errors: { row: number; message: string }[] } {
  const rows = parseCsvText(csv);
  const errors: { row: number; message: string }[] = [];
  if (rows.length < 2) return { lines: [], errors: [{ row: 1, message: 'the file needs a header row and at least one line' }] };
  const head = rows[0]!.map((h) => h.trim().toLowerCase());
  const col = (name: string | undefined): number => (name ? head.indexOf(name.trim().toLowerCase()) : -1);
  const idx = {
    date: col(mapping.date),
    narration: col(mapping.narration),
    reference: col(mapping.reference),
    withdrawal: col(mapping.withdrawal),
    deposit: col(mapping.deposit),
    amount: col(mapping.amount),
    balance: col(mapping.balance),
  };
  for (const [k, v] of Object.entries(mapping)) if (v && col(v) < 0) errors.push({ row: 1, message: `column "${v}" (${k}) is not in the file` });
  if (errors.length) return { lines: [], errors };
  const lines: StatementLine[] = [];
  rows.slice(1).forEach((cells, i) => {
    const row = i + 2;
    const date = toIsoDate(cells[idx.date] ?? '');
    if (!date) return void errors.push({ row, message: 'the date is not DD/MM/YYYY or YYYY-MM-DD' });
    let withdrawal = '0.00';
    let deposit = '0.00';
    if (idx.amount >= 0) {
      const a = toMoney(cells[idx.amount]);
      if (a === null) return void errors.push({ row, message: 'the amount is not a number' });
      if (a.startsWith('-')) withdrawal = a.slice(1);
      else deposit = a;
    } else {
      const w = toMoney(cells[idx.withdrawal]);
      const d = toMoney(cells[idx.deposit]);
      if (w === null || d === null) return void errors.push({ row, message: 'a withdrawal or deposit is not a number' });
      withdrawal = w.replace(/^-/, '');
      deposit = d.replace(/^-/, '');
    }
    if (isZero(dec(withdrawal)) === isZero(dec(deposit)))
      return void errors.push({ row, message: 'a line has either a withdrawal or a deposit, greater than zero' });
    const bal = idx.balance >= 0 ? toMoney(cells[idx.balance]) : null;
    lines.push({
      lineNo: lines.length + 1,
      date,
      narration: (idx.narration >= 0 ? (cells[idx.narration] ?? '') : '').trim().slice(0, 300),
      reference: optStr(idx.reference >= 0 ? (cells[idx.reference] ?? '').trim().slice(0, 60) : null),
      withdrawal,
      deposit,
      balance: bal,
    });
  });
  return { lines, errors };
}
/** What makes a statement line "the same line" in another file: date, direction, amount, narration, reference, and its order among identical lines of the file. */
export function lineKeys(lines: readonly StatementLine[]): string[] {
  const seen = new Map<string, number>();
  return lines.map((l) => {
    const base = [l.date, l.withdrawal, l.deposit, l.narration.toLowerCase().replace(/\s+/g, ' '), (l.reference ?? '').toLowerCase()].join('|');
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return `${base}|${n}`;
  });
}

export interface BookEntry {
  journalLineId: string;
  date: string;
  /** money in (debit on the bank ledger) or out (credit) */
  direction: 'IN' | 'OUT';
  amount: string;
  narration: string;
  voucherNo: string | null;
}
export interface BankLineForMatch {
  id: string;
  date: string;
  direction: 'IN' | 'OUT';
  amount: string;
  narration: string;
  reference: string | null;
}
export type MatchRule = 'REFERENCE' | 'AMOUNT_DATE' | 'NARRATION';
export interface MatchResult {
  lineId: string;
  entryId: string;
  confidence: number;
  rule: MatchRule;
  /** true = good enough to accept without a person (never for a fuzzy narration match) */
  auto: boolean;
}
export const AUTO_ACCEPT_MIN = 90;
export const DATE_WINDOW_DAYS = 3;
const tokens = (s: string): Set<string> =>
  new Set(
    s
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length >= 3),
  );
const similarity = (a: string, b: string): number => {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.size || !y.size) return 0;
  let both = 0;
  for (const t of x) if (y.has(t)) both++;
  return both / (x.size + y.size - both);
};
/**
 * Matches bank lines with book entries on the bank ledger, in the order of S03 section 3: (1) exact amount and reference found in the book narration, (2) exact amount within a few days
 * of the date, (3) fuzzy narration as a SUGGESTION only. Each book entry is used once. A line with several equally good candidates is only suggested, never accepted by itself.
 */
export function matchLines(lines: readonly BankLineForMatch[], entries: readonly BookEntry[]): MatchResult[] {
  const used = new Set<string>();
  const out: MatchResult[] = [];
  const cands = (l: BankLineForMatch): BookEntry[] =>
    entries.filter((e) => !used.has(e.journalLineId) && e.direction === l.direction && cmp(dec(e.amount), dec(l.amount)) === 0);
  for (const l of lines) {
    const c = cands(l);
    if (!c.length) continue;
    const ref = l.reference?.trim().toLowerCase();
    const byRef = ref && ref.length >= 3 ? c.filter((e) => `${e.narration} ${e.voucherNo ?? ''}`.toLowerCase().includes(ref)) : [];
    if (byRef.length === 1) {
      used.add(byRef[0]!.journalLineId);
      out.push({ lineId: l.id, entryId: byRef[0]!.journalLineId, confidence: 100, rule: 'REFERENCE', auto: true });
      continue;
    }
    const near = c.filter((e) => daysApart(e.date, l.date) <= DATE_WINDOW_DAYS).sort((a, b) => daysApart(a.date, l.date) - daysApart(b.date, l.date));
    if (near.length) {
      const best = near[0]!;
      const conf = 95 - 5 * daysApart(best.date, l.date);
      const tie = near.length > 1 && daysApart(near[1]!.date, l.date) === daysApart(best.date, l.date);
      used.add(best.journalLineId);
      out.push({
        lineId: l.id,
        entryId: best.journalLineId,
        confidence: tie ? Math.min(conf, AUTO_ACCEPT_MIN - 1) : conf,
        rule: 'AMOUNT_DATE',
        auto: !tie && conf >= AUTO_ACCEPT_MIN,
      });
      continue;
    }
    const scored = c
      .map((e) => ({ e, s: similarity(l.narration, e.narration) }))
      .filter((x) => x.s > 0.25)
      .sort((a, b) => b.s - a.s);
    if (scored.length) {
      used.add(scored[0]!.e.journalLineId);
      out.push({ lineId: l.id, entryId: scored[0]!.e.journalLineId, confidence: Math.round(50 + scored[0]!.s * 30), rule: 'NARRATION', auto: false });
    }
  }
  return out;
}
export function parseBankEntry(body: unknown): { kind: 'CHARGE' | 'INTEREST'; accountId: string; narration: string | null } {
  const r = new Reader(body, ['kind', 'accountId', 'narration']);
  const kind = r.oneOf('kind', ['CHARGE', 'INTEREST'] as const, true);
  const accountId = r.uuid('accountId', { required: true }) as string | undefined;
  const narration = r.str('narration', { max: 300, nullable: true });
  r.done();
  return { kind: kind!, accountId: accountId!, narration: optStr(narration) };
}
export function parseSign(body: unknown): { asOn: string; statementBalance: string } {
  const r = new Reader(body, ['asOn', 'statementBalance']);
  const asOn = r.date('asOn', { required: true }) as string | undefined;
  const statementBalance = r.decimal('statementBalance', { dp: 2, required: true }) as string | undefined;
  r.done();
  return { asOn: asOn!, statementBalance: statementBalance! };
}

// ---- budgets (UC-366) ---------------------------------------------------------------------------------------------------------------------------------------------------
export interface BudgetLineInput {
  accountId: string;
  branchId: string | null;
  costCentreId: string | null;
  month: string;
  amount: string;
}
/** Months of a financial year label "2026-27": 2026-04-01 .. 2027-03-01. */
export function fyMonths(label: string): string[] {
  const y = Number(label.slice(0, 4));
  return Array.from({ length: 12 }, (_, i) => {
    const m = ((3 + i) % 12) + 1;
    const yr = m >= 4 ? y : y + 1;
    return `${yr}-${String(m).padStart(2, '0')}-01`;
  });
}
export function parseBudget(body: unknown): { name: string; fyLabel: string; lines: BudgetLineInput[] } {
  const r = new Reader(body, ['name', 'fyLabel', 'lines']);
  const name = r.str('name', { min: 2, max: 80, required: true }) as string | undefined;
  const fyLabel = r.str('fyLabel', { max: 7, required: true, pattern: /^[0-9]{4}-[0-9]{2}$/, msg: 'is a year like 2026-27' }) as string | undefined;
  const raw = r.arr('lines', 2000, { required: true, min: 1 });
  const months = fyLabel ? new Set(fyMonths(fyLabel)) : new Set<string>();
  const lines: BudgetLineInput[] = [];
  (raw ?? []).forEach((l, i) => {
    const lr = new Reader(l, ['accountId', 'branchId', 'costCentreId', 'month', 'amount'], `lines[${i}]`);
    const accountId = lr.uuid('accountId', { required: true }) as string | undefined;
    const branchId = lr.uuid('branchId', { nullable: true });
    const costCentreId = lr.uuid('costCentreId', { nullable: true });
    const month = lr.date('month', { required: true }) as string | undefined;
    const amount = lr.decimal('amount', { dp: 2, required: true }) as string | undefined;
    if (month && months.size && !months.has(month)) lr.fail('month', 'must be the first day of a month of the financial year');
    r.errs.push(...lr.errs);
    if (!lr.errs.length) lines.push({ accountId: accountId!, branchId: branchId ?? null, costCentreId: costCentreId ?? null, month: month!, amount: amount! });
  });
  r.done();
  return { name: name!, fyLabel: fyLabel!, lines };
}
export interface VarianceRow {
  accountId: string;
  code: string;
  name: string;
  type: 'INCOME' | 'EXPENSE';
  budget: string;
  actual: string;
  /** favourable is positive: income above budget, expense below budget */
  variance: string;
  variancePct: string | null;
}
export function buildVariance(
  rows: readonly { accountId: string; code: string; name: string; type: 'INCOME' | 'EXPENSE'; budget: string; actual: string }[],
): VarianceRow[] {
  return rows.map((r) => {
    const b = dec(r.budget);
    const a = dec(r.actual);
    const v = r.type === 'INCOME' ? sub(a, b) : sub(b, a);
    return { ...r, variance: toFixed(v, 2), variancePct: isZero(b) ? null : toFixed((v * 100n * 10n ** 9n) / b, 1) };
  });
}

// ---- working capital (UC-362) -------------------------------------------------------------------------------------------------------------------------------------------
export interface WorkingCapital {
  currentAssets: string;
  currentLiabilities: string;
  workingCapital: string;
  currentRatio: string | null;
  quickRatio: string | null;
  receivableDays: string | null;
  inventoryDays: string | null;
  payableDays: string | null;
  cashConversionDays: string | null;
}
const ratio = (n: Dec, d: Dec, dp = 2): string | null => (isZero(d) ? null : toFixed(dec(toFixed((n * 10n ** 9n) / d, 9)), dp));
const days = (balance: Dec, flow: Dec, period: number): string | null =>
  isZero(flow) ? null : toFixed(dec(toFixed((balance * BigInt(period) * 10n ** 9n) / flow, 9)), 1);
export function buildWorkingCapital(i: {
  cash: string;
  receivables: string;
  inventory: string;
  otherCurrent: string;
  payables: string;
  otherCurrentLiabilities: string;
  sales: string;
  costOfSales: string;
  periodDays: number;
}): WorkingCapital {
  const ca = add(add(add(dec(i.cash), dec(i.receivables)), dec(i.inventory)), dec(i.otherCurrent));
  const cl = add(dec(i.payables), dec(i.otherCurrentLiabilities));
  const dso = days(dec(i.receivables), dec(i.sales), i.periodDays);
  const dio = days(dec(i.inventory), dec(i.costOfSales), i.periodDays);
  const dpo = days(dec(i.payables), dec(i.costOfSales), i.periodDays);
  const ccc = dso !== null && dio !== null && dpo !== null ? toFixed(dec(dso) + dec(dio) - dec(dpo), 1) : null;
  return {
    currentAssets: toFixed(ca, 2),
    currentLiabilities: toFixed(cl, 2),
    workingCapital: toFixed(sub(ca, cl), 2),
    currentRatio: ratio(ca, cl),
    quickRatio: ratio(add(dec(i.cash), dec(i.receivables)), cl),
    receivableDays: dso,
    inventoryDays: dio,
    payableDays: dpo,
    cashConversionDays: ccc,
  };
}

// ---- cash flow (UC-361) -------------------------------------------------------------------------------------------------------------------------------------------------
export interface ForecastLine {
  label: string;
  source: string;
  assumption: string;
  amount: string;
}
/** 90-day forecast: expected inflows from open receivables due in the window, outflows from bills due and recurring expenses. Every line says where it comes from and what it assumes. */
export function buildForecast(i: {
  openingCash: string;
  receivablesDue: string;
  billsDue: string;
  recurringExpenses: string;
  payrollDue?: string;
  days: number;
}): {
  lines: ForecastLine[];
  inflows: string;
  outflows: string;
  closing: string;
} {
  const inflow = dec(i.receivablesDue);
  const payroll = dec(i.payrollDue ?? '0');
  const out = add(add(dec(i.billsDue), dec(i.recurringExpenses)), payroll);
  const lines: ForecastLine[] = [
    { label: 'Opening cash and bank', source: 'Cash and bank ledgers', assumption: 'Balance as on today', amount: toFixed(dec(i.openingCash), 2) },
    {
      label: 'Receivables falling due',
      source: 'Open customer items by due date (M09)',
      assumption: `Every item due in the next ${i.days} days is collected on its due date; overdue items are not counted`,
      amount: toFixed(inflow, 2),
    },
    {
      label: 'Supplier bills falling due',
      source: 'Open supplier bills by due date (M06)',
      assumption: `Every bill due in the next ${i.days} days is paid on its due date`,
      amount: toFixed(-dec(i.billsDue), 2),
    },
    {
      label: 'Recurring expenses',
      source: 'Active expense templates',
      assumption: `Each template is paid once a month; GST on it is ignored`,
      amount: toFixed(-dec(i.recurringExpenses), 2),
    },
    {
      label: 'Salary to be paid',
      source: 'Approved payroll runs, net pay not yet paid (M12)',
      assumption: 'Paid in full on the forecast start; calculated runs that are not approved yet are not counted',
      amount: toFixed(-payroll, 2),
    },
  ];
  return { lines, inflows: toFixed(inflow, 2), outflows: toFixed(out, 2), closing: toFixed(sub(add(dec(i.openingCash), inflow), out), 2) };
}

// ---- export (UC-200, 369) ------------------------------------------------------------------------------------------------------------------------------------------------
export function parseMapping(body: unknown): { accountId: string; externalCode: string; externalName: string | null }[] {
  const r = new Reader(body, ['items']);
  const raw = r.arr('items', 500, { required: true, min: 1 });
  const out: { accountId: string; externalCode: string; externalName: string | null }[] = [];
  (raw ?? []).forEach((it, i) => {
    const x = new Reader(it, ['accountId', 'externalCode', 'externalName'], `items[${i}]`);
    const accountId = x.uuid('accountId', { required: true }) as string | undefined;
    const externalCode = x.str('externalCode', { max: 60, required: true }) as string | undefined;
    const externalName = x.str('externalName', { max: 100, nullable: true });
    r.errs.push(...x.errs);
    if (!x.errs.length) out.push({ accountId: accountId!, externalCode: externalCode!, externalName: optStr(externalName) });
  });
  r.done();
  return out;
}
export function parseExport(body: unknown): { format: 'GENERIC' | 'TALLY'; from: string; to: string } {
  const r = new Reader(body, ['format', 'from', 'to']);
  const format = r.oneOf('format', ['GENERIC', 'TALLY'] as const, true);
  const from = r.date('from', { required: true }) as string | undefined;
  const to = r.date('to', { required: true }) as string | undefined;
  if (from && to && from > to) r.fail('from', 'is after the end date');
  // an export is of what has happened: a day later than today (one day of slack for the time zone) cannot be exported
  if (to && to > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)) r.fail('to', 'cannot be in the future');
  r.done();
  return { format: format!, from: from!, to: to! };
}
export interface ExportVoucher {
  date: string;
  number: string;
  type: string;
  narration: string;
  entries: { ledger: string; debit: string; credit: string }[];
}
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
/** Tally Prime import XML: one voucher per journal, debits as negative deemed-positive entries. */
export function buildTallyXml(company: string, vouchers: readonly ExportVoucher[]): string {
  const body = vouchers
    .map((v) => {
      const date = v.date.replace(/-/g, '');
      const entries = v.entries
        .map((e) => {
          const debit = !isZero(dec(e.debit));
          return `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${esc(e.ledger)}</LEDGERNAME><ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE><AMOUNT>${debit ? '-' : ''}${toFixed(dec(debit ? e.debit : e.credit), 2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`;
        })
        .join('');
      return `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${esc(v.type)}" ACTION="Create"><DATE>${date}</DATE><VOUCHERTYPENAME>${esc(v.type)}</VOUCHERTYPENAME><VOUCHERNUMBER>${esc(v.number)}</VOUCHERNUMBER><NARRATION>${esc(v.narration)}</NARRATION>${entries}</VOUCHER></TALLYMESSAGE>`;
    })
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${esc(company)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>${body}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
}
export function buildGenericCsv(vouchers: readonly ExportVoucher[]): { head: string[]; rows: string[][] } {
  const head = ['Date', 'Voucher', 'Type', 'Ledger', 'Debit', 'Credit', 'Narration'];
  const rows: string[][] = [];
  for (const v of vouchers) for (const e of v.entries) rows.push([v.date, v.number, v.type, e.ledger, e.debit, e.credit, v.narration]);
  return { head, rows };
}

// ---- exceptions, year-end, inter-branch, small parsers -------------------------------------------------------------------------------------------------------------------
export const EXCEPTION_CODES: Readonly<Record<string, { severity: 'S1' | 'S2' | 'S3'; title: string }>> = {
  'EX-02': { severity: 'S2', title: 'Inventory does not agree with the books' },
  'EX-03': { severity: 'S2', title: 'A sub-ledger does not agree with its control account' },
  'EX-04': { severity: 'S1', title: 'The books do not balance' },
  'EX-12': { severity: 'S3', title: 'Bank statement and books do not agree' },
};
export function parseResolve(body: unknown): { resolution: string } {
  const r = new Reader(body, ['resolution']);
  const resolution = r.str('resolution', { min: 5, max: 500, required: true }) as string | undefined;
  r.done();
  return { resolution: resolution! };
}
export function parseYearEnd(body: unknown): { reason: string } {
  const r = new Reader(body, ['reason']);
  const reason = r.str('reason', { min: 10, max: 500, required: true }) as string | undefined;
  r.done();
  return { reason: reason! };
}
export function parseIntercompany(body: unknown): {
  fromBranch: string;
  toBranch: string;
  amount: string;
  description: string;
  date: string | null;
  cashAccountId: string;
} {
  const r = new Reader(body, ['fromBranch', 'toBranch', 'amount', 'description', 'date', 'cashAccountId']);
  const fromBranch = r.uuid('fromBranch', { required: true }) as string | undefined;
  const toBranch = r.uuid('toBranch', { required: true }) as string | undefined;
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true }) as string | undefined;
  const description = r.str('description', { min: 3, max: 300, required: true }) as string | undefined;
  const date = r.date('date');
  const cashAccountId = r.uuid('cashAccountId', { required: true }) as string | undefined;
  if (fromBranch && toBranch && fromBranch === toBranch) r.fail('toBranch', 'must be a different branch');
  r.done();
  return { fromBranch: fromBranch!, toBranch: toBranch!, amount: amount!, description: description!, date: date ?? null, cashAccountId: cashAccountId! };
}
export function parseBudgetDecision(body: unknown): { note: string | null } {
  const r = new Reader(body, ['note']);
  const note = r.str('note', { max: 500, nullable: true });
  r.done();
  return { note: optStr(note) };
}
export function requireNote(note: string | null, field = 'note'): string {
  if (!note) throw new DomainError('VALIDATION_FAILED', `${field}: a reason is required`, { errors: [{ field, message: 'a reason is required' }] });
  return note;
}
