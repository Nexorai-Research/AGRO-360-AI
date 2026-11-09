import { DomainError, add, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertPostingDateOpen } from '#org';

export interface PostingLine {
  /** Either the chart code or, for payment-mode ledgers configured in M03, the account id. Exactly one is required. */
  accountCode?: string;
  accountId?: string;
  debit?: string;
  credit?: string;
  branchId?: string;
  /** Sub-ledger party (supplier now, customer with M08): the ledger and ageing of a party are queries over the lines that carry it. */
  partyType?: 'SUPPLIER' | 'CUSTOMER';
  partyId?: string;
  /** Optional extra cost centre (UC-194: a vehicle, a field team). The branch is always the automatic cost centre. */
  costCentreId?: string;
  narration?: string;
}
export interface PostJournalRequest {
  journalDate: string; // business date (YYYY-MM-DD)
  sourceType: string;
  sourceId: string;
  purpose: string; // e.g. SALE, COGS — one journal per (source, purpose)
  lines: PostingLine[];
  /** Free text shown in the ledgers and the day book (manual vouchers, reversals). */
  narration?: string;
  /** Set when this journal is the reversal of another journal (D2708 section 3: a correction is a linked reversal). One reversal per journal, enforced by the database. */
  reversesId?: string;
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
  // M03 is the authority for financial years and period locks (CR-027): NO_FINANCIAL_YEAR / PERIOD_LOCKED come from there. finance.fiscal_period remains only as the
  // journal's anchor row (and the database's last line of defence, INV-09), so it mirrors the M03 period under the same id and is always created OPEN.
  const period = await assertPostingDateOpen(tx, req.journalDate);
  await tx.query(
    `INSERT INTO finance.fiscal_period (tenant_id, id, start_date, end_date, status) VALUES (shared.current_tenant(), $1, $2::date, $3::date, 'OPEN') ON CONFLICT (tenant_id, id) DO NOTHING`,
    [period.periodId, period.startDate, period.endDate],
  );
  const periodId = period.periodId;

  for (const l of req.lines)
    if ((l.partyType === undefined) !== (l.partyId === undefined))
      throw new DomainError('VALIDATION_FAILED', 'a journal line needs both partyType and partyId, or neither');
  for (const l of req.lines)
    if ((l.accountCode === undefined) === (l.accountId === undefined))
      throw new DomainError('VALIDATION_FAILED', 'a journal line needs exactly one of accountCode / accountId');
  const codes = [...new Set(req.lines.flatMap((l) => (l.accountCode ? [l.accountCode] : [])))];
  const ids = [...new Set(req.lines.flatMap((l) => (l.accountId ? [l.accountId] : [])))];
  const accts = await tx.query<{ code: string; id: string }>(
    `SELECT code, id::text AS id FROM finance.account WHERE tenant_id = shared.current_tenant() AND active AND (code = ANY($1::text[]) OR id = ANY($2::uuid[]))`,
    [codes, ids],
  );
  const byCode = new Map(accts.rows.map((x) => [x.code, x.id]));
  const knownIds = new Set(accts.rows.map((x) => x.id));
  for (const code of codes) if (!byCode.has(code)) throw new DomainError('ACCOUNT_NOT_FOUND', `account ${code} not found or inactive`);
  for (const id of ids) if (!knownIds.has(id)) throw new DomainError('ACCOUNT_NOT_FOUND', `account ${id} not found or inactive`);

  const journalId = uuidv7();
  await tx.query(
    `INSERT INTO finance.journal (tenant_id, id, journal_date, period_id, source_type, source_id, purpose, created_by, narration, reverses_id)
     VALUES (shared.current_tenant(), $1, $2::date, $3, $4, $5, $6, $7, $8, $9)`,
    [journalId, req.journalDate, periodId, req.sourceType, req.sourceId, req.purpose, tx.ctx.actorId, req.narration ?? null, req.reversesId ?? null],
  );
  for (const l of req.lines) {
    await tx.query(
      `INSERT INTO finance.journal_line (tenant_id, id, journal_id, account_id, debit, credit, branch_id, party_type, party_id, cost_centre_id, narration)
       VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5::numeric, $6, $7, $8, $9, $10)`,
      [
        uuidv7(),
        journalId,
        l.accountId ?? byCode.get(l.accountCode as string),
        toFixed(dec(l.debit ?? '0'), 4),
        toFixed(dec(l.credit ?? '0'), 4),
        l.branchId ?? null,
        l.partyType ?? null,
        l.partyId ?? null,
        l.costCentreId ?? null,
        l.narration ?? null,
      ],
    );
  }
  return { journalId };
}

/**
 * Reverses the posted journal of (source, purpose) by posting a new one with every line swapped (debit <-> credit), same accounts, branches and parties, under `reversePurpose`.
 * Posted journals are immutable (INV-03); a correction is always a new journal. Returns null when the source never posted that purpose (e.g. no cost of sales on a free sale).
 */
export async function reverseJournal(
  tx: Tx,
  p: { sourceType: string; sourceId: string; purpose: string; reversePurpose: string; journalDate: string },
): Promise<{ journalId: string } | null> {
  const r = await tx.query<{
    journal_id: string;
    account_id: string;
    debit: string;
    credit: string;
    branch_id: string | null;
    party_type: 'SUPPLIER' | 'CUSTOMER' | null;
    party_id: string | null;
  }>(
    `SELECT j.id::text AS journal_id, jl.account_id::text, jl.debit::text, jl.credit::text, jl.branch_id::text, jl.party_type, jl.party_id::text
       FROM finance.journal j JOIN finance.journal_line jl ON jl.tenant_id = j.tenant_id AND jl.journal_id = j.id
      WHERE j.source_type = $1 AND j.source_id = $2 AND j.purpose = $3 ORDER BY jl.id`,
    [p.sourceType, p.sourceId, p.purpose],
  );
  if (r.rows.length === 0) return null;
  return postJournal(tx, {
    journalDate: p.journalDate,
    sourceType: p.sourceType,
    sourceId: p.sourceId,
    purpose: p.reversePurpose,
    reversesId: r.rows[0]!.journal_id,
    lines: r.rows.map((x) => ({
      accountId: x.account_id,
      debit: x.credit,
      credit: x.debit,
      ...(x.branch_id ? { branchId: x.branch_id } : {}),
      ...(x.party_type && x.party_id ? { partyType: x.party_type, partyId: x.party_id } : {}),
    })),
  });
}
