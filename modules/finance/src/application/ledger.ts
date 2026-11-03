import type { Tx } from '#kernel';

export interface LedgerEntry {
  journalId: string;
  date: string;
  sourceType: string;
  sourceId: string;
  purpose: string;
  debit: string;
  credit: string;
  /** Running balance in the party's natural direction: for a supplier, credit - debit (positive = we owe them). */
  balance: string;
}

/**
 * Party sub-ledger (M10 query port, UC-105): every journal line that carries the party, in posting order, with a running balance. A supplier balance is credit - debit
 * (what we owe); a customer balance (M08/M09) is debit - credit. Built from the journals only, so the ledger can never disagree with the books.
 */
export async function partyLedger(
  tx: Tx,
  p: { partyType: 'SUPPLIER' | 'CUSTOMER'; partyId: string; from?: string; to?: string },
): Promise<{ opening: string; entries: LedgerEntry[]; closing: string }> {
  const sign = p.partyType === 'SUPPLIER' ? '(jl.credit - jl.debit)' : '(jl.debit - jl.credit)';
  const open = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(${sign}), 0)::text AS v FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
      WHERE jl.party_type = $1 AND jl.party_id = $2 AND $3::date IS NOT NULL AND j.journal_date < $3::date`,
    [p.partyType, p.partyId, p.from ?? null],
  );
  const r = await tx.query<{
    journal_id: string;
    d: string;
    source_type: string;
    source_id: string;
    purpose: string;
    debit: string;
    credit: string;
    bal: string;
  }>(
    `SELECT j.id::text AS journal_id, to_char(j.journal_date, 'YYYY-MM-DD') AS d, j.source_type, j.source_id::text, j.purpose, jl.debit::text, jl.credit::text,
            (sum(${sign}) OVER (ORDER BY j.journal_date, j.created_at, jl.id))::text AS bal
       FROM finance.journal_line jl JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
      WHERE jl.party_type = $1 AND jl.party_id = $2
      ORDER BY j.journal_date, j.created_at, jl.id`,
    [p.partyType, p.partyId],
  );
  const openingV = open.rows[0]!.v;
  const all = r.rows.map((x) => ({
    journalId: x.journal_id,
    date: x.d,
    sourceType: x.source_type,
    sourceId: x.source_id,
    purpose: x.purpose,
    debit: x.debit,
    credit: x.credit,
    balance: x.bal,
  }));
  const entries = all.filter((e) => (!p.from || e.date >= p.from) && (!p.to || e.date <= p.to));
  const closing = entries.length ? entries[entries.length - 1]!.balance : openingV;
  return { opening: openingV, entries, closing };
}

/** Balance of a party over ALL journals (supplier: what we owe; positive = payable). */
export async function partyBalance(tx: Tx, partyType: 'SUPPLIER' | 'CUSTOMER', partyId: string): Promise<string> {
  const sign = partyType === 'SUPPLIER' ? '(credit - debit)' : '(debit - credit)';
  const r = await tx.query<{ v: string }>(`SELECT coalesce(sum(${sign}), 0)::text AS v FROM finance.journal_line WHERE party_type = $1 AND party_id = $2`, [
    partyType,
    partyId,
  ]);
  return r.rows[0]!.v;
}

/** Net balance of one ledger account by code (debit - credit), optionally up to a date: used by reports that must tie to the books (purchase register vs input GST). */
export async function accountBalance(tx: Tx, code: string, upTo?: string): Promise<string> {
  const r = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(jl.debit - jl.credit), 0)::text AS v FROM finance.journal_line jl
       JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id
       JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
      WHERE a.code = $1 AND ($2::date IS NULL OR j.journal_date <= $2::date)`,
    [code, upTo ?? null],
  );
  return r.rows[0]!.v;
}
