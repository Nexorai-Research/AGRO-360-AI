import type { Tx } from '#kernel';

/** Port for M03 (branch manager): is this an existing, non-deactivated user of the current franchise? */
export async function isActiveUser(tx: Tx, userId: string): Promise<boolean> {
  const r = await tx.query(`SELECT 1 FROM identity.user_account WHERE id = $1 AND status <> 'DEACTIVATED'`, [userId]);
  return (r.rowCount ?? 0) > 0;
}
