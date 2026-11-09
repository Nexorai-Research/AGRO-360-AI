import { DomainError, add, dec, sub, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { listBranches, listFinancialYears } from '#org';
import { buildBalanceSheet, buildProfitLoss, buildTrialBalance, parseRange } from '../domain/finance.ts';
import type { AccountType, BalanceRow, BalanceSheet, ProfitLoss, Section, TrialBalance } from '../domain/finance.ts';
import { assertId, audit, branchFilter, emit, fieldError, notFound, today } from './common.ts';
import type { FinanceAccess } from './common.ts';
import { ensureStructure } from './chart.ts';
import { listJournals } from './vouchers.ts';
import type { JournalView } from './vouchers.ts';

// UC-188..193, UC-199: every report is a query over the journals, in the caller's branch scope (applied in SQL, never in the screen). No report keeps a copy of any balance, so none can disagree with
// the books. A trial balance or balance sheet that does not balance is raised as a critical alert (it must never happen, INV-03).

const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** Opening / period debit / period credit of every account, from the journals up to `to` (and from `from` for the period). */
export async function balanceRows(
  tx: Tx,
  access: FinanceAccess,
  f: { from: string | null; to: string; branchId?: string | null; costCentreId?: string | null; types?: readonly AccountType[]; excludeClosing?: boolean },
): Promise<BalanceRow[]> {
  await ensureStructure(tx);
  const bf = branchFilter('jl.branch_id', 3, f.branchId, access.scope);
  const p: unknown[] = [f.from, f.to, ...bf.params, f.costCentreId ?? null, f.types ? [...f.types] : null, f.excludeClosing === true];
  const r = await tx.query(
    `SELECT a.id::text AS account_id, a.code, a.name, a.type, a.group_id::text AS group_id, g.name AS group_name, g.section,
            coalesce(sum(x.debit - x.credit) FILTER (WHERE $1::date IS NOT NULL AND x.journal_date < $1::date), 0)::text AS opening,
            coalesce(sum(x.debit) FILTER (WHERE $1::date IS NULL OR x.journal_date >= $1::date), 0)::text AS debit,
            coalesce(sum(x.credit) FILTER (WHERE $1::date IS NULL OR x.journal_date >= $1::date), 0)::text AS credit
       FROM finance.account a
       LEFT JOIN finance.account_group g ON g.tenant_id = a.tenant_id AND g.id = a.group_id
       LEFT JOIN (SELECT jl.tenant_id, jl.account_id, jl.debit, jl.credit, j.journal_date
                    FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
                   WHERE j.journal_date <= $2::date AND ${bf.sql} AND ($5::uuid IS NULL OR jl.cost_centre_id = $5::uuid) AND (NOT $7::boolean OR j.purpose <> 'YEAR_END_CLOSE')) x
              ON x.tenant_id = a.tenant_id AND x.account_id = a.id
      WHERE ($6::text[] IS NULL OR a.type = ANY($6::text[]))
      GROUP BY a.tenant_id, a.id, g.tenant_id, g.id
      ORDER BY coalesce(g.sort, 9999), a.code`,
    p,
  );
  return r.rows.map((x) => ({
    accountId: x.account_id,
    code: x.code,
    name: x.name,
    type: x.type as AccountType,
    groupId: x.group_id ?? null,
    groupName: x.group_name ?? null,
    section: (x.section as Section | null) ?? null,
    opening: x.opening,
    debit: x.debit,
    credit: x.credit,
  }));
}

/** First day of the financial year that holds `date`, or null when no year covers it. */
export async function fyStartOf(tx: Tx, date: string): Promise<string | null> {
  const fy = (await listFinancialYears(tx)).find((y) => y.startDate <= date && date <= y.endDate);
  return fy?.startDate ?? null;
}

export interface ReportQuery {
  from?: string;
  to?: string;
  asOn?: string;
  branchId?: string;
  costCentreId?: string;
  includeZero?: boolean;
}
/** D2713 S1: books out of balance must never happen; if it does, it is written to the audit trail and the event stream (the alerting hook), not just shown. */
async function criticalAlert(tx: Tx, report: string, detail: Record<string, unknown>): Promise<void> {
  await audit(tx, 'finance.alert.imbalance', 'finance.report', undefined, { report, ...detail });
  await emit(tx, 'finance.report', tx.ctx.tenantId, 'FinanceImbalanceDetected', { report });
}
const checkBranch = (access: FinanceAccess, branchId: string | undefined): void => {
  if (branchId === undefined) return;
  assertId(branchId, 'branch');
  if (access.scope.length > 0 && !access.scope.includes(branchId)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
};

// ---- UC-190 trial balance --------------------------------------------------------------------------------------------------------------------------------------
export async function trialBalance(tx: Tx, access: FinanceAccess, q: ReportQuery): Promise<TrialBalance & { from: string | null; to: string }> {
  checkBranch(access, q.branchId);
  const range = parseRange(q, await today(tx));
  const rows = await balanceRows(tx, access, { ...range, branchId: q.branchId ?? null, costCentreId: q.costCentreId ?? null });
  const tb = buildTrialBalance(rows, q.includeZero === true);
  // A single branch or cost centre is not a closed set of balanced journals, so only the whole-franchise report is held to the rule.
  if (!tb.balanced && !q.branchId && !q.costCentreId && access.scope.length === 0)
    await criticalAlert(tx, 'trial_balance', { from: range.from, to: range.to, debit: tb.totals.debit, credit: tb.totals.credit });
  return { ...tb, ...range };
}

// ---- UC-191 profit and loss -------------------------------------------------------------------------------------------------------------------------------------
export async function profitLoss(
  tx: Tx,
  access: FinanceAccess,
  q: ReportQuery & { compare?: boolean },
): Promise<{ from: string | null; to: string; current: ProfitLoss; previous: (ProfitLoss & { from: string; to: string }) | null }> {
  checkBranch(access, q.branchId);
  const t = await today(tx);
  const to = q.to ?? q.asOn ?? t;
  const range = parseRange({ ...(q.from ? { from: q.from } : {}), to }, t);
  const from = range.from ?? (await fyStartOf(tx, range.to));
  const rows = await balanceRows(tx, access, {
    from,
    to: range.to,
    branchId: q.branchId ?? null,
    costCentreId: q.costCentreId ?? null,
    types: ['INCOME', 'EXPENSE'],
    excludeClosing: true,
  });
  const current = buildProfitLoss(rows);
  let previous: (ProfitLoss & { from: string; to: string }) | null = null;
  if (q.compare) {
    if (!from) throw fieldError('from', 'is needed to compare with the previous period');
    const days = Math.round((Date.parse(`${range.to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1;
    const pTo = addDays(from, -1);
    const pFrom = addDays(pTo, -(days - 1));
    const prow = await balanceRows(tx, access, {
      from: pFrom,
      to: pTo,
      branchId: q.branchId ?? null,
      costCentreId: q.costCentreId ?? null,
      types: ['INCOME', 'EXPENSE'],
      excludeClosing: true,
    });
    previous = { ...buildProfitLoss(prow), from: pFrom, to: pTo };
  }
  return { from, to: range.to, current, previous };
}

// ---- UC-192 balance sheet ---------------------------------------------------------------------------------------------------------------------------------------
export async function balanceSheet(tx: Tx, access: FinanceAccess, q: ReportQuery): Promise<BalanceSheet & { asOn: string }> {
  checkBranch(access, q.branchId);
  const asOnIn = q.asOn ?? q.to;
  const asOn = parseRange(asOnIn ? { to: asOnIn } : {}, await today(tx)).to;
  const fyStart = await fyStartOf(tx, asOn);
  const rows = await balanceRows(tx, access, { from: fyStart, to: asOn, branchId: q.branchId ?? null, costCentreId: q.costCentreId ?? null });
  const net = (r: BalanceRow): bigint => add(dec(r.opening), sub(dec(r.debit), dec(r.credit)));
  let earlier = 0n;
  let current = 0n;
  for (const r of rows) {
    if (r.type === 'INCOME' || r.type === 'EXPENSE') {
      earlier = sub(earlier, dec(r.opening));
      current = sub(current, sub(dec(r.debit), dec(r.credit)));
    }
  }
  const sheet = buildBalanceSheet(
    rows
      .filter((r) => r.type !== 'INCOME' && r.type !== 'EXPENSE')
      .map((r) => ({ accountId: r.accountId, code: r.code, name: r.name, type: r.type, section: r.section, net: toFixed(net(r), 4) })),
    { current: toFixed(current, 4), earlier: toFixed(earlier, 4) },
  );
  if (!sheet.balanced && !q.branchId && !q.costCentreId && access.scope.length === 0)
    await criticalAlert(tx, 'balance_sheet', { asOn, assets: sheet.totalAssets, liabilities: sheet.totalLiabilities, equity: sheet.totalEquity });
  return { ...sheet, asOn };
}

// ---- UC-193 general ledger -------------------------------------------------------------------------------------------------------------------------------------
export interface LedgerRow {
  journalId: string;
  date: string;
  sourceType: string;
  sourceId: string;
  purpose: string;
  voucherNo: string | null;
  narration: string | null;
  debit: string;
  credit: string;
  running: string;
  branchId: string | null;
  partyType: string | null;
  partyId: string | null;
}
export async function generalLedger(
  tx: Tx,
  access: FinanceAccess,
  q: ReportQuery & { accountId: string; limit?: number },
): Promise<{
  accountId: string;
  code: string;
  name: string;
  type: AccountType;
  from: string | null;
  to: string;
  opening: string;
  debit: string;
  credit: string;
  closing: string;
  truncated: boolean;
  entries: LedgerRow[];
}> {
  assertId(q.accountId, 'account');
  checkBranch(access, q.branchId);
  const range = parseRange(q, await today(tx));
  const acct = (await tx.query(`SELECT id::text, code, name, type FROM finance.account WHERE id = $1`, [q.accountId])).rows[0];
  if (!acct) throw notFound('account');
  const bf = branchFilter('jl.branch_id', 4, q.branchId, access.scope);
  const base = `FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
                LEFT JOIN finance.voucher v ON v.tenant_id = j.tenant_id AND j.source_type = 'finance.voucher' AND v.id = j.source_id
                WHERE jl.account_id = $1 AND ${bf.sql}`;
  const open = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(jl.debit - jl.credit), 0)::text AS v ${base} AND $2::date IS NOT NULL AND $3::date IS NOT NULL AND j.journal_date < $2::date`,
    [q.accountId, range.from, range.to, ...bf.params],
  );
  const tot = await tx.query<{ d: string; c: string }>(
    `SELECT coalesce(sum(jl.debit), 0)::text AS d, coalesce(sum(jl.credit), 0)::text AS c ${base} AND ($2::date IS NULL OR j.journal_date >= $2::date) AND j.journal_date <= $3::date`,
    [q.accountId, range.from, range.to, ...bf.params],
  );
  const limit = Math.min(Math.max(q.limit ?? 1000, 1), 5000);
  const opening = open.rows[0]!.v;
  const e = await tx.query(
    `SELECT j.id::text AS journal_id, to_char(j.journal_date, 'YYYY-MM-DD') AS d, j.source_type, j.source_id::text, j.purpose, v.voucher_no, coalesce(jl.narration, j.narration) AS narration,
            jl.debit::text, jl.credit::text, jl.branch_id::text, jl.party_type, jl.party_id::text,
            ($6::numeric + sum(jl.debit - jl.credit) OVER (ORDER BY j.journal_date, j.created_at, jl.id))::text AS running
       ${base} AND ($2::date IS NULL OR j.journal_date >= $2::date) AND j.journal_date <= $3::date
      ORDER BY j.journal_date, j.created_at, jl.id LIMIT ${limit + 1}`,
    [q.accountId, range.from, range.to, ...bf.params, opening],
  );
  const closing = toFixed(add(dec(opening), sub(dec(tot.rows[0]!.d), dec(tot.rows[0]!.c))), 4);
  return {
    accountId: acct.id,
    code: acct.code,
    name: acct.name,
    type: acct.type,
    ...range,
    opening,
    debit: tot.rows[0]!.d,
    credit: tot.rows[0]!.c,
    closing,
    truncated: e.rows.length > limit,
    entries: e.rows.slice(0, limit).map((x) => ({
      journalId: x.journal_id,
      date: x.d,
      sourceType: x.source_type,
      sourceId: x.source_id,
      purpose: x.purpose,
      voucherNo: x.voucher_no ?? null,
      narration: x.narration ?? null,
      debit: x.debit,
      credit: x.credit,
      running: x.running,
      branchId: x.branch_id ?? null,
      partyType: x.party_type ?? null,
      partyId: x.party_id ?? null,
    })),
  };
}

// ---- UC-189 day book --------------------------------------------------------------------------------------------------------------------------------------------
export async function dayBook(
  tx: Tx,
  access: FinanceAccess,
  q: { from?: string; to?: string; type?: string; limit?: number },
): Promise<{ from: string; to: string; journals: JournalView[]; totals: { debit: string; credit: string }; balanced: boolean }> {
  const t = await today(tx);
  const to = q.to ?? q.from ?? t;
  const from = q.from ?? to;
  parseRange({ from, to }, t);
  const journals = (await listJournals(tx, access, { from, to, ...(q.type ? { type: q.type } : {}), limit: q.limit ?? 500 })).reverse();
  let d = 0n;
  let c = 0n;
  for (const j of journals) {
    d = add(d, dec(j.debit));
    c = add(c, dec(j.credit));
  }
  return { from, to, journals, totals: { debit: toFixed(d, 2), credit: toFixed(c, 2) }, balanced: d === c };
}

// ---- UC-188 cash book and bank book ----------------------------------------------------------------------------------------------------------------------------
export interface BookDay {
  date: string;
  opening: string;
  receipts: string;
  payments: string;
  closing: string;
  negative: boolean;
}
export interface BookAccount {
  accountId: string;
  code: string;
  name: string;
  opening: string;
  receipts: string;
  payments: string;
  closing: string;
  negative: boolean;
  days: BookDay[];
  entries?: LedgerRow[];
}
export async function cashBook(
  tx: Tx,
  access: FinanceAccess,
  kind: 'CASH' | 'BANK',
  q: { accountId?: string; from?: string; to?: string; branchId?: string; detail?: boolean },
): Promise<{ kind: string; from: string; to: string; accounts: BookAccount[] }> {
  await ensureStructure(tx);
  checkBranch(access, q.branchId);
  const t = await today(tx);
  const to = q.to ?? t;
  const from = q.from ?? addDays(to, -6);
  parseRange({ from, to }, t);
  if (q.accountId) assertId(q.accountId, 'account');
  const accts = await tx.query<{ id: string; code: string; name: string }>(
    `SELECT id::text, code, name FROM finance.account WHERE cash_bank = $1 AND ($2::uuid IS NULL OR id = $2::uuid) AND (active OR EXISTS (SELECT 1 FROM finance.journal_line l WHERE l.account_id = finance.account.id)) ORDER BY code`,
    [kind, q.accountId ?? null],
  );
  if (q.accountId && !accts.rows[0]) throw notFound(`${kind.toLowerCase()} ledger`);
  const out: BookAccount[] = [];
  for (const a of accts.rows) {
    const bf = branchFilter('jl.branch_id', 3, q.branchId, access.scope);
    const open = await tx.query<{ v: string }>(
      `SELECT coalesce(sum(jl.debit - jl.credit), 0)::text AS v FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
        WHERE jl.account_id = $1 AND j.journal_date < $2::date AND ${bf.sql}`,
      [a.id, from, ...bf.params],
    );
    const bf2 = branchFilter('jl.branch_id', 4, q.branchId, access.scope);
    const days = await tx.query<{ d: string; r: string; p: string }>(
      `SELECT to_char(j.journal_date, 'YYYY-MM-DD') AS d, sum(jl.debit)::text AS r, sum(jl.credit)::text AS p FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
        WHERE jl.account_id = $1 AND j.journal_date >= $2::date AND j.journal_date <= $3::date AND ${bf2.sql}
        GROUP BY j.journal_date ORDER BY j.journal_date`,
      [a.id, from, to, ...bf2.params],
    );
    let run = dec(open.rows[0]!.v);
    let rec = 0n;
    let pay = 0n;
    const list: BookDay[] = days.rows.map((x) => {
      const o = run;
      run = add(run, sub(dec(x.r), dec(x.p)));
      rec = add(rec, dec(x.r));
      pay = add(pay, dec(x.p));
      return {
        date: x.d,
        opening: toFixed(o, 2),
        receipts: toFixed(dec(x.r), 2),
        payments: toFixed(dec(x.p), 2),
        closing: toFixed(run, 2),
        negative: run < 0n,
      };
    });
    const row: BookAccount = {
      accountId: a.id,
      code: a.code,
      name: a.name,
      opening: toFixed(dec(open.rows[0]!.v), 2),
      receipts: toFixed(rec, 2),
      payments: toFixed(pay, 2),
      closing: toFixed(run, 2),
      negative: run < 0n,
      days: list,
    };
    if (q.detail) row.entries = (await generalLedger(tx, access, { accountId: a.id, from, to, ...(q.branchId ? { branchId: q.branchId } : {}) })).entries;
    out.push(row);
  }
  return { kind, from, to, accounts: out };
}

// ---- UC-199 branch-wise (or cost-centre-wise) profit and loss -------------------------------------------------------------------------------------------------
export async function profitLossByDimension(
  tx: Tx,
  access: FinanceAccess,
  q: { from?: string; to?: string; dimension?: 'branch' | 'cost_centre' },
): Promise<{
  from: string | null;
  to: string;
  dimension: string;
  columns: { key: string | null; name: string; pl: ProfitLoss }[];
  consolidated: ProfitLoss;
  sumOfColumnsEqualsConsolidated: boolean;
}> {
  await ensureStructure(tx);
  const t = await today(tx);
  const range = parseRange({ ...(q.from ? { from: q.from } : {}), to: q.to ?? t }, t);
  const from = range.from ?? (await fyStartOf(tx, range.to));
  const dim = q.dimension === 'cost_centre' ? 'cost_centre' : 'branch';
  const col = dim === 'branch' ? 'jl.branch_id' : 'jl.cost_centre_id';
  const bf = branchFilter('jl.branch_id', 3, null, access.scope);
  const r = await tx.query(
    `SELECT ${col}::text AS k, a.id::text AS account_id, a.code, a.name, a.type, g.section, sum(jl.debit)::text AS debit, sum(jl.credit)::text AS credit
       FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
       JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id
       LEFT JOIN finance.account_group g ON g.tenant_id = a.tenant_id AND g.id = a.group_id
      WHERE a.type IN ('INCOME','EXPENSE') AND j.purpose <> 'YEAR_END_CLOSE' AND ($1::date IS NULL OR j.journal_date >= $1::date) AND j.journal_date <= $2::date AND ${bf.sql}
      GROUP BY ${col}, a.tenant_id, a.id, g.section ORDER BY a.code`,
    [from, range.to, ...bf.params],
  );
  const names = new Map<string, string>();
  if (dim === 'branch') for (const b of await listBranches(tx, { scope: access.scope })) names.set(b.id, b.name);
  else for (const c of (await tx.query(`SELECT id::text, name FROM finance.cost_centre`)).rows) names.set(c.id, c.name);
  const byKey = new Map<string, typeof r.rows>();
  for (const x of r.rows) byKey.set(x.k ?? '', [...(byKey.get(x.k ?? '') ?? []), x]);
  const shape = (rows: typeof r.rows) =>
    rows.map((x) => ({
      accountId: x.account_id,
      code: x.code,
      name: x.name,
      type: x.type as AccountType,
      section: (x.section as Section | null) ?? null,
      debit: x.debit,
      credit: x.credit,
    }));
  const columns = [...byKey.entries()]
    .map(([k, rows]) => ({ key: k || null, name: k ? (names.get(k) ?? k.slice(0, 8)) : 'Unallocated', pl: buildProfitLoss(shape(rows)) }))
    .sort((a, b) => (a.key === null ? 1 : b.key === null ? -1 : a.name.localeCompare(b.name)));
  const consolidated = buildProfitLoss(shape(r.rows));
  const sum = columns.reduce((a, c) => add(a, dec(c.pl.netProfit)), 0n);
  return { from, to: range.to, dimension: dim, columns, consolidated, sumOfColumnsEqualsConsolidated: sum === dec(consolidated.netProfit) };
}
