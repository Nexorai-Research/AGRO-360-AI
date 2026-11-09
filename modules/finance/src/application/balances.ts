import type { Tx } from '#kernel';

/**
 * Net balance (debit - credit) of one ledger account by code, split by the branch of the journal line, optionally up to a date and limited to some branches. Port for the control-account
 * reconciliations (D2708 section 7): the owning module compares its own sub-ledger (stock valuation, receivables, payables, GRNI) with what the books hold for the control account.
 * Lines without a branch come back under `branchId: null`; a restricted caller (non-empty `scope`) never receives them.
 */
export async function accountBalancesByBranch(
  tx: Tx,
  p: { code: string; upTo?: string; scope?: readonly string[] },
): Promise<{ branchId: string | null; balance: string }[]> {
  const scope = p.scope && p.scope.length > 0 ? [...p.scope] : null;
  const r = await tx.query<{ branch_id: string | null; v: string }>(
    `SELECT jl.branch_id::text AS branch_id, coalesce(sum(jl.debit - jl.credit), 0)::text AS v
       FROM finance.journal_line jl
       JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id
       JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id
      WHERE a.code = $1 AND ($2::date IS NULL OR j.journal_date <= $2::date) AND ($3::uuid[] IS NULL OR jl.branch_id = ANY($3::uuid[]))
      GROUP BY jl.branch_id ORDER BY jl.branch_id NULLS LAST`,
    [p.code, p.upTo ?? null, scope],
  );
  return r.rows.map((x) => ({ branchId: x.branch_id, balance: x.v }));
}

/** Net movement (debit - credit) of one account by code between two dates, inclusive. Port for the tax-liability check (UC-360): the books side of the comparison with the registers. */
export async function accountMovement(tx: Tx, p: { code: string; from: string; to: string }): Promise<string> {
  const r = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(jl.debit - jl.credit), 0)::text AS v FROM finance.journal_line jl JOIN finance.account a ON a.tenant_id = jl.tenant_id AND a.id = jl.account_id
       JOIN finance.journal j ON j.tenant_id = jl.tenant_id AND j.id = jl.journal_id WHERE a.code = $1 AND j.journal_date BETWEEN $2::date AND $3::date`,
    [p.code, p.from, p.to],
  );
  return r.rows[0]!.v;
}
