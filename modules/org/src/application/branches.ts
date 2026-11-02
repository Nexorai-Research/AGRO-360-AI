import type { Tx } from '#kernel';

/** True only if every id is a branch of the CURRENT franchise (RLS). Provided to M02 (BranchDirectory port) without M02 touching org tables (INV-08). */
export async function allBranchesExist(tx: Tx, ids: readonly string[]): Promise<boolean> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return true;
  const r = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM org.branch WHERE id = ANY($1::uuid[])`, [unique]);
  return Number(r.rows[0]!.n) === unique.length;
}
