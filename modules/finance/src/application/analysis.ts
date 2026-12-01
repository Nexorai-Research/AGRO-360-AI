import { DomainError, add, dec, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertBranchActive, listBranches } from '#org';
import { addDaysIso, buildForecast, buildWorkingCapital, parseIntercompany } from '../domain/finance-b.ts';
import type { WorkingCapital } from '../domain/finance-b.ts';
import { parseRange } from '../domain/finance.ts';
import { assertBranchInScope, audit, branchFilter, emit, fieldError, nextNo, today } from './common.ts';
import type { FinanceAccess } from './common.ts';
import { ensureAccount, ensureStructure } from './chart.ts';
import { postJournal } from './posting.ts';
import { balanceRows } from './reports.ts';

// UC-361 cash flow (actual from the cash and bank books by what the money was for; a 90-day forecast with every line's source and assumption), UC-362 working capital and the seasonal funding
// need, UC-363 branch consolidation with eliminations and UC-370 inter-branch transactions. Everything is read from the journals; nothing here keeps a balance of its own.

const SECTION_LABEL: Readonly<Record<string, string>> = {
  SALES: 'Sales (receipts and refunds)', // the money out of this group is refunds, so one name covers both sides (AUX-179)
  RECEIVABLES: 'Customer receipts and credit given',
  PAYABLES: 'Supplier payments',
  INVENTORY: 'Stock bought or adjusted',
  OPERATING_EXPENSES: 'Operating expenses',
  COST_OF_SALES: 'Cost of sales',
  OTHER_INCOME: 'Other income',
  OTHER_ASSETS: 'Input tax and other assets',
  OTHER_LIABILITIES: 'Taxes and other liabilities',
  EQUITY: 'Capital and equity',
  TRANSFER: 'Transfers between cash and bank',
};

// ---- cash flow actual -------------------------------------------------------------------------------------------------------------------------------------------------
export interface CashFlowActual {
  from: string;
  to: string;
  opening: string;
  closing: string;
  inflow: string;
  outflow: string;
  net: string;
  categories: { key: string; label: string; inflow: string; outflow: string; net: string }[];
}
/** Money in and out of the cash and bank ledgers, by the section of the other side of each journal (the largest other line decides). A move between cash and bank nets to zero. */
export async function cashFlowActual(tx: Tx, access: FinanceAccess, q: { from?: string; to?: string; branchId?: string }): Promise<CashFlowActual> {
  await ensureStructure(tx);
  const t = await today(tx);
  const range = parseRange({ ...(q.from ? { from: q.from } : {}), to: q.to ?? t }, t);
  const from = range.from ?? addDaysIso(range.to, -89);
  if (q.branchId && access.scope.length > 0 && !access.scope.includes(q.branchId)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
  const bf = branchFilter('jl.branch_id', 3, q.branchId, access.scope);
  const open = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(jl.debit - jl.credit), 0)::text AS v FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
       JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id AND a.cash_bank IS NOT NULL WHERE j.journal_date < $1::date AND $2::date IS NOT NULL AND ${bf.sql}`,
    [from, range.to, ...bf.params],
  );
  const r = await tx.query<{ section: string; inflow: string; outflow: string }>(
    `WITH cb AS (
        SELECT jl.tenant_id, jl.journal_id, jl.debit, jl.credit FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
          JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id AND a.cash_bank IS NOT NULL
         WHERE j.journal_date BETWEEN $1::date AND $2::date AND j.purpose <> 'YEAR_END_CLOSE' AND ${bf.sql})
      SELECT coalesce((SELECT g.section FROM finance.journal_line o JOIN finance.account oa ON oa.tenant_id = o.tenant_id AND oa.id = o.account_id AND oa.cash_bank IS NULL
                         LEFT JOIN finance.account_group g ON g.tenant_id = oa.tenant_id AND g.id = oa.group_id
                        WHERE o.tenant_id = cb.tenant_id AND o.journal_id = cb.journal_id ORDER BY (o.debit + o.credit) DESC LIMIT 1), 'TRANSFER') AS section,
             sum(cb.debit)::text AS inflow, sum(cb.credit)::text AS outflow
        FROM cb GROUP BY 1 ORDER BY 1`,
    [from, range.to, ...bf.params],
  );
  const cats = r.rows.map((x) => ({
    key: x.section,
    label: SECTION_LABEL[x.section] ?? x.section,
    inflow: toFixed(dec(x.inflow), 2),
    outflow: toFixed(dec(x.outflow), 2),
    net: toFixed(sub(dec(x.inflow), dec(x.outflow)), 2),
  }));
  const inflow = cats.reduce((s, c) => add(s, dec(c.inflow)), 0n);
  const outflow = cats.reduce((s, c) => add(s, dec(c.outflow)), 0n);
  const opening = dec(open.rows[0]!.v);
  return {
    from,
    to: range.to,
    opening: toFixed(opening, 2),
    closing: toFixed(add(opening, sub(inflow, outflow)), 2),
    inflow: toFixed(inflow, 2),
    outflow: toFixed(outflow, 2),
    net: toFixed(sub(inflow, outflow), 2),
    categories: cats,
  };
}

/** Month by month net cash movement for the last N months and the deepest cumulative dip: the funding a seasonal business needs at its low point (UC-362 seasonal estimate). */
export async function seasonalCash(
  tx: Tx,
  access: FinanceAccess,
  months = 12,
): Promise<{
  months: { month: string; inflow: string; outflow: string; net: string; cumulative: string }[];
  peakFundingNeed: string;
  lowestMonth: string | null;
}> {
  await ensureStructure(tx);
  const bf = branchFilter('jl.branch_id', 2, null, access.scope);
  const n = Math.min(Math.max(months, 3), 24);
  const r = await tx.query<{ m: string; i: string; o: string }>(
    `SELECT to_char(date_trunc('month', j.journal_date), 'YYYY-MM') AS m, sum(jl.debit)::text AS i, sum(jl.credit)::text AS o
       FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id AND a.cash_bank IS NOT NULL
      WHERE j.journal_date >= (date_trunc('month', now() AT TIME ZONE 'Asia/Kolkata') - make_interval(months => $1))::date AND j.purpose <> 'YEAR_END_CLOSE' AND ${bf.sql}
        AND EXISTS (SELECT 1 FROM finance.journal_line o JOIN finance.account oa ON oa.tenant_id = o.tenant_id AND oa.id = o.account_id AND oa.cash_bank IS NULL WHERE o.tenant_id = j.tenant_id AND o.journal_id = j.id)
      GROUP BY 1 ORDER BY 1`,
    [n, ...bf.params],
  );
  let cum = 0n;
  let low = 0n;
  let lowMonth: string | null = null;
  const out = r.rows.map((x) => {
    const net = sub(dec(x.i), dec(x.o));
    cum = add(cum, net);
    if (cum < low) {
      low = cum;
      lowMonth = x.m;
    }
    return { month: x.m, inflow: toFixed(dec(x.i), 2), outflow: toFixed(dec(x.o), 2), net: toFixed(net, 2), cumulative: toFixed(cum, 2) };
  });
  return { months: out, peakFundingNeed: toFixed(-low, 2), lowestMonth: lowMonth };
}

/** The forecast itself is arithmetic over three numbers the API layer collects from the owning modules (open receivables and bills falling due, recurring expense templates). */
export async function recurringExpensesNext(tx: Tx, days: number): Promise<string> {
  const r = await tx.query<{ v: string }>(
    `SELECT coalesce(sum((amount + tax_amount) * greatest(1, ceil($1::numeric / 30))), 0)::text AS v FROM finance.expense_template WHERE active`,
    [days],
  );
  return r.rows[0]!.v;
}
export async function cashAndBankBalance(tx: Tx, access: FinanceAccess): Promise<string> {
  const bf = branchFilter('jl.branch_id', 1, null, access.scope);
  return (
    await tx.query<{ v: string }>(
      `SELECT coalesce(sum(jl.debit - jl.credit), 0)::text AS v FROM finance.journal_line jl JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id AND a.cash_bank IS NOT NULL WHERE ${bf.sql}`,
      bf.params,
    )
  ).rows[0]!.v;
}
export { buildForecast };

// ---- working capital -------------------------------------------------------------------------------------------------------------------------------------------------
export async function workingCapital(
  tx: Tx,
  access: FinanceAccess,
  q: { asOn?: string; days?: number },
): Promise<WorkingCapital & { asOn: string; periodDays: number }> {
  const t = await today(tx);
  const asOn = parseRange({ to: q.asOn ?? t }, t).to;
  const days = Math.min(Math.max(q.days ?? 90, 30), 365);
  const bal = await balanceRows(tx, access, { from: null, to: asOn, types: ['ASSET', 'LIABILITY'] });
  const net = (sec: string, sign: 1 | -1): string =>
    toFixed(bal.filter((b) => b.section === sec).reduce((s, b) => add(s, dec(b.debit) - dec(b.credit)), 0n) * BigInt(sign), 4);
  const pl = await balanceRows(tx, access, { from: addDaysIso(asOn, -(days - 1)), to: asOn, types: ['INCOME', 'EXPENSE'], excludeClosing: true });
  const sec = (s: string, sign: 1 | -1): string =>
    toFixed(pl.filter((b) => b.section === s).reduce((a, b) => add(a, dec(b.debit) - dec(b.credit)), 0n) * BigInt(sign), 4);
  const wc = buildWorkingCapital({
    cash: net('CASH_BANK', 1),
    receivables: net('RECEIVABLES', 1),
    inventory: net('INVENTORY', 1),
    otherCurrent: net('OTHER_ASSETS', 1),
    payables: net('PAYABLES', -1),
    otherCurrentLiabilities: net('OTHER_LIABILITIES', -1),
    sales: sec('SALES', -1),
    costOfSales: sec('COST_OF_SALES', 1),
    periodDays: days,
  });
  return { ...wc, asOn, periodDays: days };
}

// ---- consolidation and inter-branch transactions ----------------------------------------------------------------------------------------------------------------------
export interface ConsolidationColumn {
  branchId: string | null;
  branchName: string;
  assets: string;
  liabilitiesAndEquity: string;
  income: string;
  expense: string;
  profit: string;
  interBranchReceivable: string;
  interBranchPayable: string;
}
export async function consolidation(
  tx: Tx,
  access: FinanceAccess,
  q: { asOn?: string; from?: string },
): Promise<{
  asOn: string;
  from: string | null;
  columns: ConsolidationColumn[];
  consolidated: Omit<ConsolidationColumn, 'branchId' | 'branchName'>;
  eliminationDifference: string;
  eliminated: boolean;
}> {
  await ensureStructure(tx);
  const t = await today(tx);
  const asOn = parseRange({ to: q.asOn ?? t }, t).to;
  const bf = branchFilter('jl.branch_id', 3, null, access.scope);
  const r = await tx.query<{ b: string | null; type: string; code: string; net: string; pl: string }>(
    `SELECT jl.branch_id::text AS b, a.type, a.code, sum(jl.debit - jl.credit)::text AS net,
            sum(CASE WHEN a.type IN ('INCOME','EXPENSE') AND j.purpose <> 'YEAR_END_CLOSE' AND ($2::date IS NULL OR j.journal_date >= $2::date) THEN jl.debit - jl.credit ELSE 0 END)::text AS pl
       FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id
      WHERE j.journal_date <= $1::date AND ${bf.sql} GROUP BY jl.branch_id, a.type, a.code`,
    [asOn, q.from ?? null, ...bf.params],
  );
  const names = new Map((await listBranches(tx, { scope: access.scope })).map((b) => [b.id, b.name]));
  const by = new Map<string | null, { assets: bigint; le: bigint; inc: bigint; exp: bigint; ibr: bigint; ibp: bigint }>();
  for (const x of r.rows) {
    const cur = by.get(x.b) ?? { assets: 0n, le: 0n, inc: 0n, exp: 0n, ibr: 0n, ibp: 0n };
    const net = dec(x.net);
    if (x.type === 'ASSET') cur.assets = add(cur.assets, net);
    else if (x.type === 'LIABILITY' || x.type === 'EQUITY') cur.le = sub(cur.le, net);
    else {
      // profit and loss accounts sit in equity until closed: the balance sheet side takes the whole balance, the P&L columns only the period asked
      cur.le = sub(cur.le, net);
      const pl = dec(x.pl);
      if (x.type === 'INCOME') cur.inc = sub(cur.inc, pl);
      else cur.exp = add(cur.exp, pl);
    }
    if (x.code === '1610') cur.ibr = add(cur.ibr, net);
    if (x.code === '2610') cur.ibp = sub(cur.ibp, net);
    by.set(x.b, cur);
  }
  const col = (v: {
    assets: bigint;
    le: bigint;
    inc: bigint;
    exp: bigint;
    ibr: bigint;
    ibp: bigint;
  }): Omit<ConsolidationColumn, 'branchId' | 'branchName'> => ({
    assets: toFixed(v.assets, 2),
    liabilitiesAndEquity: toFixed(v.le, 2),
    income: toFixed(v.inc, 2),
    expense: toFixed(v.exp, 2),
    profit: toFixed(sub(v.inc, v.exp), 2),
    interBranchReceivable: toFixed(v.ibr, 2),
    interBranchPayable: toFixed(v.ibp, 2),
  });
  const columns: ConsolidationColumn[] = [...by.entries()]
    .map(([b, v]) => ({ branchId: b, branchName: b ? (names.get(b) ?? b.slice(0, 8)) : 'No branch', ...col(v) }))
    .sort((a, b) => (a.branchId === null ? 1 : b.branchId === null ? -1 : a.branchName.localeCompare(b.branchName)));
  const total = { assets: 0n, le: 0n, inc: 0n, exp: 0n, ibr: 0n, ibp: 0n };
  for (const v of by.values()) {
    total.assets = add(total.assets, v.assets);
    total.le = add(total.le, v.le);
    total.inc = add(total.inc, v.inc);
    total.exp = add(total.exp, v.exp);
    total.ibr = add(total.ibr, v.ibr);
    total.ibp = add(total.ibp, v.ibp);
  }
  // eliminations: what one branch is owed by another is what the other owes; the consolidated books show neither
  const diff = sub(total.ibr, total.ibp);
  const elim = { ...total, assets: sub(total.assets, total.ibr), le: sub(total.le, total.ibp) };
  return { asOn, from: q.from ?? null, columns, consolidated: col(elim), eliminationDifference: toFixed(diff, 2), eliminated: diff === 0n };
}

export interface IntercompanyView {
  id: string;
  txnNo: string;
  date: string;
  fromBranch: string;
  toBranch: string;
  amount: string;
  description: string;
  journalId: string;
}
export async function createIntercompany(tx: Tx, access: FinanceAccess, body: unknown): Promise<IntercompanyView> {
  const p = parseIntercompany(body);
  if (access.scope.length > 0) {
    assertBranchInScope(access, p.fromBranch);
    assertBranchInScope(access, p.toBranch);
  }
  await assertBranchActive(tx, p.fromBranch);
  await assertBranchActive(tx, p.toBranch);
  const cash = (await tx.query(`SELECT cash_bank, active FROM finance.account WHERE id = $1`, [p.cashAccountId])).rows[0];
  if (!cash || !cash.active) throw new DomainError('ACCOUNT_NOT_FOUND', 'cash / bank ledger not found or inactive');
  if (!cash.cash_bank) throw fieldError('cashAccountId', 'must be a cash or bank ledger');
  const date = p.date ?? (await today(tx));
  const recv = await ensureAccount(tx, '1610');
  const pay = await ensureAccount(tx, '2610');
  const id = uuidv7();
  const no = await nextNo(tx, 'INTERCOMPANY', 'IC');
  const amount = toFixed(dec(p.amount), 4);
  // both sides in ONE journal, so one side can never be posted without the other: the lending branch is owed, the borrowing branch owes
  const { journalId } = await postJournal(tx, {
    journalDate: date,
    sourceType: 'finance.intercompany',
    sourceId: id,
    purpose: 'INTERCOMPANY',
    narration: `${no}: ${p.description}`,
    lines: [
      { accountId: recv, debit: amount, branchId: p.fromBranch },
      { accountId: p.cashAccountId, credit: amount, branchId: p.fromBranch },
      { accountId: p.cashAccountId, debit: amount, branchId: p.toBranch },
      { accountId: pay, credit: amount, branchId: p.toBranch },
    ],
  });
  await tx.query(
    `INSERT INTO finance.intercompany (tenant_id, id, txn_no, txn_date, from_branch, to_branch, amount, description, journal_id, created_by) VALUES (shared.current_tenant(), $1, $2, $3::date, $4, $5, $6::numeric, $7, $8, $9)`,
    [id, no, date, p.fromBranch, p.toBranch, amount, p.description, journalId, tx.ctx.actorId],
  );
  await audit(tx, 'finance.intercompany.create', 'finance.intercompany', id, { txnNo: no, amount });
  await emit(tx, 'finance.intercompany', id, 'IntercompanyPosted', { intercompanyId: id, journalId });
  return { id, txnNo: no, date, fromBranch: p.fromBranch, toBranch: p.toBranch, amount: toFixed(dec(amount), 2), description: p.description, journalId };
}
export async function listIntercompany(tx: Tx, access: FinanceAccess): Promise<IntercompanyView[]> {
  const r = await tx.query(
    `SELECT id::text, txn_no, to_char(txn_date, 'YYYY-MM-DD') AS d, from_branch::text, to_branch::text, amount::text, description, journal_id::text FROM finance.intercompany ORDER BY txn_date DESC, created_at DESC LIMIT 200`,
  );
  return r.rows
    .filter((x) => access.scope.length === 0 || access.scope.includes(x.from_branch) || access.scope.includes(x.to_branch))
    .map((x) => ({
      id: x.id,
      txnNo: x.txn_no,
      date: x.d,
      fromBranch: x.from_branch,
      toBranch: x.to_branch,
      amount: toFixed(dec(x.amount), 2),
      description: x.description,
      journalId: x.journal_id,
    }));
}
