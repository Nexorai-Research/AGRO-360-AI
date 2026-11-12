// UC-G16 shelf check storage: one row per photo checked, with the comparison as shown. The photo is not kept (its hash and size are). Nothing here touches stock.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import type { ShelfRow } from '../domain/shelf.ts';

export interface ShelfCheck {
  id: string;
  branchId: string;
  warehouseId: string;
  imageSha256: string;
  imageBytes: number;
  rows: ShelfRow[];
  model: string;
  countId: string | null;
  createdBy: string;
  createdAt: string;
}
const COLS = `id, branch_id, warehouse_id, image_sha256, image_bytes, rows, model, count_id, created_by, created_at`;
const view = (x: Record<string, any>): ShelfCheck => ({
  id: x.id,
  branchId: x.branch_id,
  warehouseId: x.warehouse_id,
  imageSha256: x.image_sha256,
  imageBytes: x.image_bytes,
  rows: x.rows,
  model: x.model,
  countId: x.count_id ?? null,
  createdBy: x.created_by,
  createdAt: new Date(x.created_at).toISOString(),
});
const scopeArg = (scope?: readonly string[]): string[] | null => (scope && scope.length ? [...scope] : null);

export async function saveShelfCheck(
  tx: Tx,
  c: { branchId: string; warehouseId: string; imageSha256: string; imageBytes: number; rows: ShelfRow[]; model: string },
): Promise<ShelfCheck> {
  const id = uuidv7();
  await tx.query(
    `INSERT INTO ai.shelf_check (tenant_id, id, branch_id, warehouse_id, image_sha256, image_bytes, rows, model, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
    [id, c.branchId, c.warehouseId, c.imageSha256, c.imageBytes, JSON.stringify(c.rows), c.model, tx.ctx.actorId],
  );
  await writeAudit(tx, {
    action: 'ai.shelf_check.create',
    targetType: 'ai.shelf_check',
    targetId: id,
    detail: { warehouseId: c.warehouseId, imageSha256: c.imageSha256, rows: c.rows.length },
  });
  return (await getShelfCheck(tx, id))!;
}
export async function getShelfCheck(tx: Tx, id: string, scope?: readonly string[]): Promise<ShelfCheck | null> {
  if (!UUID_RE.test(id)) return null;
  const r = await tx.query(`SELECT ${COLS} FROM ai.shelf_check WHERE id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[]))`, [id, scopeArg(scope)]);
  return r.rows[0] ? view(r.rows[0]) : null;
}
export async function listShelfChecks(tx: Tx, scope?: readonly string[]): Promise<ShelfCheck[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM ai.shelf_check WHERE ($1::uuid[] IS NULL OR branch_id = ANY($1::uuid[])) ORDER BY created_at DESC, id DESC LIMIT 50`,
    [scopeArg(scope)],
  );
  return r.rows.map(view);
}
/** Remembers the stock count draft a person opened from a check (once). */
export async function linkCount(tx: Tx, id: string, countId: string): Promise<void> {
  const r = await tx.query(`UPDATE ai.shelf_check SET count_id = $2 WHERE id = $1 AND count_id IS NULL`, [id, countId]);
  if (r.rowCount === 0) throw new DomainError('SHELF_COUNT_EXISTS', 'a stock count was already opened from this check');
}
