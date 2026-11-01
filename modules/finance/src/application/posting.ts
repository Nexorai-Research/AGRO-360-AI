import { DomainError, add, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';

export interface PostingLine {
  accountCode: string;
  debit?: string;
  credit?: string;
  branchId?: string;
}
export interface PostJournalRequest {
  journalDate: string; // business date (YYYY-MM-DD)
  sourceType: string;
  sourceId: string;
  purpose: string; // e.g. SALE, COGS — one journal per (source, purpose)
  lines: PostingLine[];
}

/**
 * PostingPort.post (M10, ADR-A4) — synchronous, inside the caller's transaction.
 * Balance (Σdebit = Σcredit), immutability and period lock are enforced by the database as well (migration 0004),
 * so a bug here cannot create an unbalanced or period-violating journal.
 */
export async function postJournal(tx: Tx, req: PostJournalRequest): Promise<{ journalId: string }> {
  let d = 0n,
    c = 0n;
  for (const l of req.lines) {
    d = add(d, dec(l.debit ?? '0'));
    c = add(c, dec(l.credit ?? '0'));
  }
  if (req.lines.length < 2 || d !== c) {
    throw new DomainError('JOURNAL_UNBALANCED', `debit ${toFixed(d, 4)} credit ${toFixed(c, 4)}`);
  }
  const period = await tx.query<{ id: string }>(
    `SELECT id::text AS id FROM finance.fiscal_period
      WHERE tenant_id = shared.current_tenant() AND $1::date BETWEEN start_date AND end_date`,
    [req.journalDate],
  );
  const periodId = period.rows[0]?.id;
  if (!periodId) throw new DomainError('NO_PERIOD', `no fiscal period contains ${req.journalDate}`);

  const codes = [...new Set(req.lines.map((l) => l.accountCode))];
  const accts = await tx.query<{ code: string; id: string }>(
    `SELECT code, id::text AS id FROM finance.account WHERE tenant_id = shared.current_tenant() AND active AND code = ANY($1::text[])`,
    [codes],
  );
  const byCode = new Map(accts.rows.map((a) => [a.code, a.id]));
  for (const code of codes) if (!byCode.has(code)) throw new DomainError('ACCOUNT_NOT_FOUND', `account ${code} not found or inactive`);

  const journalId = uuidv7();
  await tx.query(
    `INSERT INTO finance.journal (tenant_id, id, journal_date, period_id, source_type, source_id, purpose, created_by)
     VALUES (shared.current_tenant(), $1, $2::date, $3, $4, $5, $6, $7)`,
    [journalId, req.journalDate, periodId, req.sourceType, req.sourceId, req.purpose, tx.ctx.actorId],
  );
  for (const l of req.lines) {
    await tx.query(
      `INSERT INTO finance.journal_line (tenant_id, id, journal_id, account_id, debit, credit, branch_id)
       VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5::numeric, $6)`,
      [uuidv7(), journalId, byCode.get(l.accountCode), toFixed(dec(l.debit ?? '0'), 4), toFixed(dec(l.credit ?? '0'), 4), l.branchId ?? null],
    );
  }
  return { journalId };
}
