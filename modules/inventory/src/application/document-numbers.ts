import type { Tx } from '#kernel';

/** Numbers of stock transfers and adjustments by id, for the stock ledger. Only the number is read; a document without one (a draft) is left out. */
export async function stockDocumentNumbers(tx: Tx, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const r = await tx.query(
    `SELECT id::text AS id, number FROM inventory.stock_transfer WHERE id = ANY($1::uuid[]) UNION ALL SELECT id::text AS id, number FROM inventory.stock_adjustment WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(r.rows.filter((x) => x.number).map((x) => [x.id as string, x.number as string]));
}
