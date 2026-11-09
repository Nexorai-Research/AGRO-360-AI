import { createHash } from 'node:crypto';
import { DomainError, add, dec, sub, toFixed, uuidv7, validationError } from '#kernel';
import type { Tx } from '#kernel';
import { assertPostingDateOpen } from '#org';
import { lineKeys, matchLines, parseBankEntry, parseImport, parseSign, parseStatement } from '../domain/finance-b.ts';
import type { BankLineForMatch, BookEntry } from '../domain/finance-b.ts';
import { assertId, audit, emit, fieldError, notFound } from './common.ts';
import type { FinanceAccess } from './common.ts';
import { getBankAccount } from './bank.ts';
import { clearException, raiseException } from './exceptions.ts';
import { createVoucher } from './vouchers.ts';

// UC-187 / 358 / 359 bank reconciliation. A statement is imported from CSV (the same file, or a line already imported through another file, never counts twice), every line is matched with an
// entry on the bank's own ledger in the order of S03 section 3 (reference, then amount and date, then a narration SUGGESTION), a person accepts suggestions, and charges and interest that are
// only on the statement become vouchers - never a balancing plug. A reconciliation is signed only when the adjusted bank balance equals the adjusted book balance.

const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

export interface LineView {
  id: string;
  statementId: string;
  date: string;
  narration: string;
  reference: string | null;
  withdrawal: string;
  deposit: string;
  balance: string | null;
  status: string;
  confidence: string | null;
  rule: string | null;
  matchJournalLineId: string | null;
  suggestedJournalLineId: string | null;
}
const LCOLS = `l.id, l.statement_id, to_char(l.txn_date, 'YYYY-MM-DD') AS d, l.narration, l.reference, l.withdrawal::text, l.deposit::text, l.balance::text, l.status, l.confidence::text, l.rule,
  l.match_journal_line_id, l.suggested_journal_line_id`;
const lview = (r: Record<string, unknown>): LineView => ({
  id: r.id as string,
  statementId: r.statement_id as string,
  date: r.d as string,
  narration: r.narration as string,
  reference: (r.reference as string | null) ?? null,
  withdrawal: r.withdrawal as string,
  deposit: r.deposit as string,
  balance: (r.balance as string | null) ?? null,
  status: r.status as string,
  confidence: (r.confidence as string | null) ?? null,
  rule: (r.rule as string | null) ?? null,
  matchJournalLineId: (r.match_journal_line_id as string | null) ?? null,
  suggestedJournalLineId: (r.suggested_journal_line_id as string | null) ?? null,
});

export interface ImportResult {
  statementId: string;
  imported: number;
  skippedDuplicates: number;
  autoMatched: number;
  suggested: number;
  unmatched: number;
}
export async function importStatement(tx: Tx, access: FinanceAccess, body: unknown): Promise<ImportResult> {
  const p = parseImport(body);
  const bank = await getBankAccount(tx, access, p.bankAccountId);
  const { lines, errors } = parseStatement(p.csv, p.mapping);
  if (errors.length) throw validationError(errors.slice(0, 20).map((e) => ({ field: `csv row ${e.row}`, message: e.message })));
  if (!lines.length) throw fieldError('csv', 'the file has no lines');
  const checksum = sha(p.csv.replace(/\r\n/g, '\n').trim());
  if ((await tx.query(`SELECT 1 FROM finance.bank_statement WHERE bank_account_id = $1 AND checksum = $2`, [p.bankAccountId, checksum])).rowCount)
    throw new DomainError('DUPLICATE', 'this statement file was already imported');
  const statementId = uuidv7();
  const dates = lines.map((l) => l.date).sort();
  const last = [...lines].reverse().find((l) => l.balance !== null);
  await tx.query(
    `INSERT INTO finance.bank_statement (tenant_id, id, bank_account_id, file_name, checksum, period_from, period_to, closing_balance, line_count, imported_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::date, $6::date, $7::numeric, $8, $9)`,
    [statementId, p.bankAccountId, p.fileName, checksum, dates[0], dates[dates.length - 1], last?.balance ?? null, lines.length, tx.ctx.actorId],
  );
  const keys = lineKeys(lines);
  let imported = 0;
  let skipped = 0;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const r = await tx.query(
      `INSERT INTO finance.bank_statement_line (tenant_id, id, statement_id, bank_account_id, line_no, txn_date, narration, reference, withdrawal, deposit, balance, line_hash)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::date, $6, $7, $8::numeric, $9::numeric, $10::numeric, $11) ON CONFLICT (tenant_id, bank_account_id, line_hash) DO NOTHING RETURNING id`,
      [uuidv7(), statementId, p.bankAccountId, l.lineNo, l.date, l.narration, l.reference, l.withdrawal, l.deposit, l.balance, sha(keys[i]!)],
    );
    if (r.rowCount) imported++;
    else skipped++;
  }
  await audit(tx, 'finance.bankrec.import', 'finance.bank_statement', statementId, { bank: bank.ledgerCode, lines: imported, skipped });
  const m = await autoMatch(tx, access, p.bankAccountId);
  return { statementId, imported, skippedDuplicates: skipped, autoMatched: m.autoMatched, suggested: m.suggested, unmatched: m.unmatched };
}

/** Book entries on the bank ledger that no statement line has taken yet. */
async function openBookEntries(tx: Tx, accountId: string, upTo: string | null): Promise<BookEntry[]> {
  const r = await tx.query<{ id: string; d: string; debit: string; credit: string; narration: string | null; voucher_no: string | null }>(
    `SELECT jl.id::text, to_char(j.journal_date, 'YYYY-MM-DD') AS d, jl.debit::text, jl.credit::text, coalesce(jl.narration, j.narration) AS narration, v.voucher_no
       FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
       LEFT JOIN finance.voucher v ON v.tenant_id = j.tenant_id AND j.source_type = 'finance.voucher' AND v.id = j.source_id
      WHERE jl.account_id = $1 AND ($2::date IS NULL OR j.journal_date <= $2::date)
        AND NOT EXISTS (SELECT 1 FROM finance.bank_statement_line s WHERE s.tenant_id = jl.tenant_id AND s.match_journal_line_id = jl.id)
      ORDER BY j.journal_date, jl.id`,
    [accountId, upTo],
  );
  return r.rows.map((x) => {
    const inn = dec(x.debit) > 0n;
    return {
      journalLineId: x.id,
      date: x.d,
      direction: inn ? 'IN' : 'OUT',
      amount: inn ? x.debit : x.credit,
      narration: x.narration ?? '',
      voucherNo: x.voucher_no,
    };
  });
}

/** Runs the matching rules over every line not yet matched. Reference and same-date exact matches are accepted; everything else is only suggested. */
export async function autoMatch(tx: Tx, access: FinanceAccess, bankAccountId: string): Promise<{ autoMatched: number; suggested: number; unmatched: number }> {
  const bank = await getBankAccount(tx, access, bankAccountId);
  const open = await tx.query(
    `SELECT id::text, to_char(txn_date, 'YYYY-MM-DD') AS d, narration, reference, withdrawal::text, deposit::text FROM finance.bank_statement_line WHERE bank_account_id = $1 AND status IN ('UNMATCHED','SUGGESTED') ORDER BY txn_date, line_no`,
    [bankAccountId],
  );
  const lines: BankLineForMatch[] = open.rows.map((x) => {
    const inn = dec(x.deposit) > 0n;
    return { id: x.id, date: x.d, direction: inn ? 'IN' : 'OUT', amount: inn ? x.deposit : x.withdrawal, narration: x.narration, reference: x.reference };
  });
  const entries = await openBookEntries(tx, bank.accountId, null);
  const results = matchLines(lines, entries);
  await tx.query(
    `UPDATE finance.bank_statement_line SET status = 'UNMATCHED', suggested_journal_line_id = NULL, confidence = NULL, rule = NULL WHERE bank_account_id = $1 AND status = 'SUGGESTED'`,
    [bankAccountId],
  );
  let auto = 0;
  let sug = 0;
  for (const m of results) {
    if (m.auto) {
      await tx.query(
        `UPDATE finance.bank_statement_line SET status = 'MATCHED', match_journal_line_id = $2, confidence = $3::numeric, rule = $4, matched_at = now() WHERE id = $1`,
        [m.lineId, m.entryId, m.confidence, m.rule],
      );
      auto++;
    } else {
      await tx.query(
        `UPDATE finance.bank_statement_line SET status = 'SUGGESTED', suggested_journal_line_id = $2, confidence = $3::numeric, rule = $4 WHERE id = $1`,
        [m.lineId, m.entryId, m.confidence, m.rule],
      );
      sug++;
    }
  }
  const left = await tx.query<{ n: number }>(`SELECT count(*)::int AS n FROM finance.bank_statement_line WHERE bank_account_id = $1 AND status = 'UNMATCHED'`, [
    bankAccountId,
  ]);
  return { autoMatched: auto, suggested: sug, unmatched: left.rows[0]!.n };
}

export async function listLines(tx: Tx, access: FinanceAccess, f: { bankAccountId: string; status?: string; limit?: number }): Promise<LineView[]> {
  await getBankAccount(tx, access, f.bankAccountId);
  const r = await tx.query(
    `SELECT ${LCOLS} FROM finance.bank_statement_line l WHERE l.bank_account_id = $1 AND ($2::text IS NULL OR l.status = $2) ORDER BY l.txn_date DESC, l.line_no LIMIT ${Math.min(Math.max(f.limit ?? 300, 1), 1000)}`,
    [f.bankAccountId, f.status ?? null],
  );
  return r.rows.map(lview);
}

const lineRow = async (tx: Tx, access: FinanceAccess, id: string): Promise<Record<string, unknown>> => {
  assertId(id, 'statement line');
  const r = await tx.query(`SELECT * FROM finance.bank_statement_line WHERE id = $1 FOR UPDATE`, [id]);
  if (!r.rows[0]) throw notFound('statement line');
  await getBankAccount(tx, access, r.rows[0].bank_account_id as string);
  return r.rows[0];
};
const lineById = async (tx: Tx, id: string): Promise<LineView> =>
  lview((await tx.query(`SELECT ${LCOLS} FROM finance.bank_statement_line l WHERE l.id = $1`, [id])).rows[0]!);

export async function acceptSuggestion(tx: Tx, access: FinanceAccess, id: string): Promise<LineView> {
  const l = await lineRow(tx, access, id);
  if (l.status !== 'SUGGESTED' || !l.suggested_journal_line_id) throw new DomainError('INVALID_TRANSITION', 'there is no suggestion to accept on this line');
  await tx.query(
    `UPDATE finance.bank_statement_line SET status = 'MATCHED', match_journal_line_id = suggested_journal_line_id, suggested_journal_line_id = NULL, matched_by = $2, matched_at = now() WHERE id = $1`,
    [id, tx.ctx.actorId],
  );
  await audit(tx, 'finance.bankrec.accept', 'finance.bank_statement_line', id);
  return lineById(tx, id);
}
export async function matchManually(tx: Tx, access: FinanceAccess, id: string, body: unknown): Promise<LineView> {
  const l = await lineRow(tx, access, id);
  const jl = (body as { journalLineId?: unknown } | null)?.journalLineId;
  if (typeof jl !== 'string') throw fieldError('journalLineId', 'is required');
  assertId(jl, 'journal line');
  if (l.status === 'MATCHED' || l.status === 'RECONCILED') throw new DomainError('INVALID_TRANSITION', 'this line is already matched');
  const bank = await getBankAccount(tx, access, l.bank_account_id as string);
  const e = (await openBookEntries(tx, bank.accountId, null)).find((x) => x.journalLineId === jl);
  if (!e) throw fieldError('journalLineId', 'is not an open entry of this bank ledger');
  const inn = dec(l.deposit as string) > 0n;
  if (e.direction !== (inn ? 'IN' : 'OUT') || dec(e.amount) !== dec((inn ? l.deposit : l.withdrawal) as string))
    throw fieldError('journalLineId', 'the amount or direction differs from the statement line');
  await tx.query(
    `UPDATE finance.bank_statement_line SET status = 'MATCHED', match_journal_line_id = $2, suggested_journal_line_id = NULL, rule = 'MANUAL', matched_by = $3, matched_at = now() WHERE id = $1`,
    [id, jl, tx.ctx.actorId],
  );
  await audit(tx, 'finance.bankrec.match', 'finance.bank_statement_line', id);
  return lineById(tx, id);
}
/** Takes a match back. A match whose entry is in a closed period is locked. */
export async function unmatch(tx: Tx, access: FinanceAccess, id: string): Promise<LineView> {
  const l = await lineRow(tx, access, id);
  if (l.status !== 'MATCHED')
    throw new DomainError(
      'INVALID_TRANSITION',
      l.status === 'RECONCILED' ? 'a reconciled line is taken back by reopening the reconciliation' : 'only a matched line can be unmatched',
    );
  const j = (
    await tx.query<{ d: string }>(
      `SELECT to_char(j.journal_date, 'YYYY-MM-DD') AS d FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id WHERE jl.id = $1`,
      [l.match_journal_line_id],
    )
  ).rows[0];
  if (j) await assertPostingDateOpen(tx, j.d);
  await tx.query(
    `UPDATE finance.bank_statement_line SET status = 'UNMATCHED', match_journal_line_id = NULL, rule = NULL, confidence = NULL, matched_by = NULL, matched_at = NULL WHERE id = $1`,
    [id],
  );
  await audit(tx, 'finance.bankrec.unmatch', 'finance.bank_statement_line', id);
  return lineById(tx, id);
}

/** A charge or interest that is only on the statement becomes a payment / receipt voucher dated the line date and is matched to the line at once. */
export async function createEntryFromLine(tx: Tx, access: FinanceAccess, id: string, body: unknown): Promise<LineView> {
  const l = await lineRow(tx, access, id);
  if (l.status === 'MATCHED' || l.status === 'RECONCILED') throw new DomainError('INVALID_TRANSITION', 'this line is already matched');
  const p = parseBankEntry(body);
  const bank = await getBankAccount(tx, access, l.bank_account_id as string);
  const out = dec(l.withdrawal as string) > 0n;
  if (p.kind === 'CHARGE' && !out) throw fieldError('kind', 'a bank charge is money leaving the account');
  if (p.kind === 'INTEREST' && out) throw fieldError('kind', 'interest is money arriving in the account');
  const date = (await tx.query<{ d: string }>(`SELECT to_char(txn_date, 'YYYY-MM-DD') AS d FROM finance.bank_statement_line WHERE id = $1`, [id])).rows[0]!.d;
  const amount = toFixed(dec((out ? l.withdrawal : l.deposit) as string), 2);
  const narration = p.narration ?? (String(l.narration || '').trim() || (p.kind === 'CHARGE' ? 'Bank charges' : 'Bank interest'));
  const v = await createVoucher(tx, access, out ? 'PAYMENT' : 'RECEIPT', {
    voucherDate: date,
    narration: narration.length >= 3 ? narration : 'Bank entry',
    ...(out ? { paidFromAccountId: bank.accountId } : { receivedIntoAccountId: bank.accountId }),
    items: [{ accountId: p.accountId, amount }],
    postNow: true,
  });
  const jl = await tx.query<{ id: string }>(`SELECT id::text FROM finance.journal_line WHERE journal_id = $1 AND account_id = $2`, [
    v.journalId,
    bank.accountId,
  ]);
  await tx.query(
    `UPDATE finance.bank_statement_line SET status = 'MATCHED', match_journal_line_id = $2, rule = $3, matched_by = $4, matched_at = now() WHERE id = $1`,
    [id, jl.rows[0]!.id, p.kind, tx.ctx.actorId],
  );
  await audit(tx, 'finance.bankrec.entry', 'finance.bank_statement_line', id, { kind: p.kind, voucherNo: v.voucherNo });
  return lineById(tx, id);
}

export interface RecStatement {
  bankAccountId: string;
  ledgerCode: string;
  asOn: string;
  bookBalance: string;
  statementBalance: string | null;
  unmatchedBank: LineView[];
  unmatchedBook: { journalLineId: string; date: string; direction: string; amount: string; narration: string; voucherNo: string | null }[];
  depositsInTransit: string;
  outstandingPayments: string;
  bankOnlyDeposits: string;
  bankOnlyWithdrawals: string;
  adjustedBank: string | null;
  adjustedBook: string;
  difference: string | null;
  reconciled: boolean;
  signed: { signedAt: string; statementBalance: string } | null;
}
/** Book versus bank as on a date: statement balance + deposits not yet on the statement - cheques not yet presented = book balance + deposits and less charges only the bank knows. */
export async function reconciliationStatement(
  tx: Tx,
  access: FinanceAccess,
  bankAccountId: string,
  asOn: string,
  statementBalance?: string,
): Promise<RecStatement> {
  const bank = await getBankAccount(tx, access, bankAccountId);
  const book = (
    await tx.query<{ v: string }>(
      `SELECT coalesce(sum(jl.debit - jl.credit), 0)::text AS v FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id WHERE jl.account_id = $1 AND j.journal_date <= $2::date`,
      [bank.accountId, asOn],
    )
  ).rows[0]!.v;
  const ub = (
    await tx.query(
      `SELECT ${LCOLS} FROM finance.bank_statement_line l WHERE l.bank_account_id = $1 AND l.txn_date <= $2::date AND l.status IN ('UNMATCHED','SUGGESTED') ORDER BY l.txn_date, l.line_no`,
      [bankAccountId, asOn],
    )
  ).rows.map(lview);
  const ubook = await openBookEntries(tx, bank.accountId, asOn);
  const stmt =
    statementBalance ??
    (
      await tx.query<{ b: string | null }>(
        `SELECT balance::text AS b FROM finance.bank_statement_line WHERE bank_account_id = $1 AND txn_date <= $2::date AND balance IS NOT NULL ORDER BY txn_date DESC, line_no DESC LIMIT 1`,
        [bankAccountId, asOn],
      )
    ).rows[0]?.b ??
    null;
  const sum = (xs: { amount: string; direction: string }[], dir: string): bigint =>
    xs.filter((x) => x.direction === dir).reduce((s, x) => add(s, dec(x.amount)), 0n);
  const inTransit = sum(ubook, 'IN');
  const outstanding = sum(ubook, 'OUT');
  const bankDeposits = ub.reduce((s, l) => add(s, dec(l.deposit)), 0n);
  const bankWithdrawals = ub.reduce((s, l) => add(s, dec(l.withdrawal)), 0n);
  const adjustedBook = sub(add(dec(book), bankDeposits), bankWithdrawals);
  const adjustedBank = stmt === null ? null : sub(add(dec(stmt), inTransit), outstanding);
  const diff = adjustedBank === null ? null : sub(adjustedBank, adjustedBook);
  const signed = (
    await tx.query<{ signed_at: string; statement_balance: string }>(
      `SELECT signed_at, statement_balance::text FROM finance.bank_reconciliation WHERE bank_account_id = $1 AND as_on = $2::date`,
      [bankAccountId, asOn],
    )
  ).rows[0];
  return {
    bankAccountId,
    ledgerCode: bank.ledgerCode,
    asOn,
    bookBalance: toFixed(dec(book), 2),
    statementBalance: stmt === null ? null : toFixed(dec(stmt), 2),
    unmatchedBank: ub,
    unmatchedBook: ubook.map((x) => ({ ...x })),
    depositsInTransit: toFixed(inTransit, 2),
    outstandingPayments: toFixed(outstanding, 2),
    bankOnlyDeposits: toFixed(bankDeposits, 2),
    bankOnlyWithdrawals: toFixed(bankWithdrawals, 2),
    adjustedBank: adjustedBank === null ? null : toFixed(adjustedBank, 2),
    adjustedBook: toFixed(adjustedBook, 2),
    difference: diff === null ? null : toFixed(diff, 2),
    reconciled: diff !== null && diff === 0n,
    signed: signed ? { signedAt: new Date(signed.signed_at).toISOString(), statementBalance: signed.statement_balance } : null,
  };
}

/** Signs the reconciliation of an account as on a date. A difference is raised to the exception queue (EX-12) and refused: the books are corrected by vouchers, not by signing over it. */
export async function signReconciliation(tx: Tx, access: FinanceAccess, bankAccountId: string, body: unknown): Promise<RecStatement & { refused?: string }> {
  const p = parseSign(body);
  const st = await reconciliationStatement(tx, access, bankAccountId, p.asOn, p.statementBalance);
  const key = `bank:${bankAccountId}`;
  if (!st.reconciled) {
    // The item is raised and the answer is "not signed", not an error: an error would roll back the very item that records the difference.
    await raiseException(tx, {
      code: 'EX-12',
      dedupeKey: key,
      detail: { ledger: st.ledgerCode, asOn: p.asOn, difference: st.difference, statementBalance: st.statementBalance, bookBalance: st.bookBalance },
    });
    return {
      ...st,
      refused: `the adjusted bank balance differs from the adjusted book balance by ${st.difference}; match the open lines or record the missing entries first`,
    };
  }
  if (st.unmatchedBank.some((l) => l.status === 'SUGGESTED'))
    throw new DomainError('RECONCILIATION_DIFFERENCE', 'accept or reject the suggested matches before signing');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO finance.bank_reconciliation (tenant_id, id, bank_account_id, as_on, statement_balance, book_balance, unmatched_bank, unmatched_book, signed_by)
     VALUES (shared.current_tenant(), $1, $2, $3::date, $4::numeric, $5::numeric, $6, $7, $8)`,
    [id, bankAccountId, p.asOn, p.statementBalance, st.bookBalance, st.unmatchedBank.length, st.unmatchedBook.length, tx.ctx.actorId],
  );
  await tx.query(`UPDATE finance.bank_statement_line SET status = 'RECONCILED' WHERE bank_account_id = $1 AND status = 'MATCHED' AND txn_date <= $2::date`, [
    bankAccountId,
    p.asOn,
  ]);
  await clearException(tx, key);
  await audit(tx, 'finance.bankrec.sign', 'finance.bank_reconciliation', id, { ledger: st.ledgerCode, asOn: p.asOn });
  await emit(tx, 'finance.bank_reconciliation', id, 'BankMatched', { bankAccountId, asOn: p.asOn });
  return reconciliationStatement(tx, access, bankAccountId, p.asOn, p.statementBalance);
}
export async function reopenReconciliation(tx: Tx, access: FinanceAccess, bankAccountId: string, asOn: string, reason: string): Promise<void> {
  await getBankAccount(tx, access, bankAccountId);
  if (reason.trim().length < 10) throw fieldError('reason', 'a reason of at least 10 characters is required');
  const r = await tx.query(`DELETE FROM finance.bank_reconciliation WHERE bank_account_id = $1 AND as_on = $2::date RETURNING id`, [bankAccountId, asOn]);
  if (!r.rowCount) throw notFound('signed reconciliation');
  await tx.query(`UPDATE finance.bank_statement_line SET status = 'MATCHED' WHERE bank_account_id = $1 AND status = 'RECONCILED' AND txn_date <= $2::date`, [
    bankAccountId,
    asOn,
  ]);
  await audit(tx, 'finance.bankrec.reopen', 'finance.bank_reconciliation', r.rows[0]!.id as string, { reason });
}
