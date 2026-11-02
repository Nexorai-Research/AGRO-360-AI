import type { Tx } from '#kernel';

/** Port for M03 (UC-044 payment-mode ledger mapping): true when every id is an ACTIVE ledger account of the current franchise (RLS). */
export async function allActiveAccounts(tx: Tx, ids: readonly string[]): Promise<boolean> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return true;
  const r = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM finance.account WHERE id = ANY($1::uuid[]) AND active`, [unique]);
  return Number(r.rows[0]!.n) === unique.length;
}
