import { DomainError, UUID_RE } from '#kernel';
import type { Tx } from '#kernel';
import { createBranchTransfer } from './interbranch.ts';
import type { BranchTransferView } from './interbranch.ts';
import type { StockAccess } from './common.ts';

// M15 port (ADR 0018, UC-386, UC-263). The AI may only DRAFT a transfer: status DRAFT, no stock moves. A person submits it, a DIFFERENT person approves it when the value needs approval, and the
// stock leaves only when it is dispatched there. The warehouses are chosen here (the source branch's sellable warehouse that holds the most free stock of the product, the other branch's first
// sellable warehouse), because the AI knows branches, not godowns. Idempotent: the same key gives the same draft.
const tagOf = (key: string): string => `[AI:${key}]`;

export interface AiTransferDraft {
  id: string;
  number: string;
  status: string;
  created: boolean;
}
export async function draftBranchTransfer(
  tx: Tx,
  a: StockAccess,
  p: { skuId: string; fromBranchId: string; toBranchId: string; quantity: string; note: string; key: string },
): Promise<AiTransferDraft> {
  if (![p.skuId, p.fromBranchId, p.toBranchId].every((v) => UUID_RE.test(v))) throw new DomainError('VALIDATION_FAILED', 'ids are required');
  const tag = tagOf(p.key);
  const done = await tx.query<{ id: string; number: string; status: string }>(
    `SELECT id::text, number, status FROM inventory.branch_transfer WHERE position($1 in coalesce(remarks, '')) > 0 LIMIT 1`,
    [tag],
  );
  if (done.rows[0]) return { ...done.rows[0], created: false };
  const from = await tx.query<{ id: string }>(
    `SELECT w.id::text FROM org.warehouse w LEFT JOIN inventory.stock_balance sb ON sb.tenant_id = w.tenant_id AND sb.warehouse_id = w.id AND sb.sku_id = $2
      WHERE w.branch_id = $1 AND w.kind = 'SELLABLE' GROUP BY w.id, w.code ORDER BY coalesce(sum(sb.on_hand - sb.reserved), 0) DESC, w.code LIMIT 1`,
    [p.fromBranchId, p.skuId],
  );
  const to = await tx.query<{ id: string }>(`SELECT id::text FROM org.warehouse WHERE branch_id = $1 AND kind = 'SELLABLE' ORDER BY code LIMIT 1`, [
    p.toBranchId,
  ]);
  if (!from.rows[0] || !to.rows[0]) throw new DomainError('NO_WAREHOUSE', 'each branch needs a sellable warehouse for a transfer');
  const t: BranchTransferView = await createBranchTransfer(tx, a, {
    fromWarehouseId: from.rows[0].id,
    toWarehouseId: to.rows[0].id,
    remarks: `${tag} ${p.note}`.slice(0, 500),
    lines: [{ skuId: p.skuId, qty: p.quantity }],
  });
  return { id: t.id, number: t.number, status: t.status, created: true };
}
