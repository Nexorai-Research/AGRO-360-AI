import type { Tx } from '#kernel';

/** Numbers of goods receipts and purchase returns by id, for lists that point at them (the stock ledger). Only the number is read; a document without one (a draft) is left out. */
export async function purchaseDocumentNumbers(tx: Tx, ids: readonly string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const r = await tx.query(
    `SELECT id::text AS id, number FROM procurement.grn WHERE id = ANY($1::uuid[]) UNION ALL SELECT id::text AS id, number FROM procurement.purchase_return WHERE id = ANY($1::uuid[])`,
    [ids],
  );
  return new Map(r.rows.filter((x) => x.number).map((x) => [x.id as string, x.number as string]));
}
