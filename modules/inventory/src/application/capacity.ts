import { DomainError, UUID_RE, dec, add, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { Reader, invalid } from '../domain/inventory.ts';
import { assertInScope, audit, inScope, notFound, warehouseFacts } from './common.ts';
import type { StockAccess } from './common.ts';

// UC-314 warehouse capacity: a limit in base units per warehouse, utilisation reported against it, and (when enforced) a receipt or inward transfer that would exceed it is refused.

export interface CapacityRow {
  warehouseId: string;
  warehouseCode: string;
  branchId: string;
  maxQty: string | null;
  enforced: boolean;
  warnPct: number | null;
  onHand: string;
  utilisationPct: string | null;
  status: 'NO_LIMIT' | 'OK' | 'WARNING' | 'FULL' | 'OVER';
}

export async function setCapacity(tx: Tx, a: StockAccess, warehouseId: string, body: unknown): Promise<CapacityRow> {
  if (!UUID_RE.test(warehouseId)) throw notFound('warehouse');
  const r = new Reader(body, ['maxQty', 'enforced', 'warnPct']);
  const max = r.qty('maxQty');
  if (r.has('enforced') && typeof r.body.enforced !== 'boolean') r.fail('enforced', 'must be true or false');
  const warn = r.body.warnPct;
  if (warn !== undefined && (typeof warn !== 'number' || !Number.isInteger(warn) || warn < 1 || warn > 100))
    r.fail('warnPct', 'must be a whole number from 1 to 100');
  if (r.errs.length) throw invalid(r.errs);
  const f = (await warehouseFacts(tx, [warehouseId])).get(warehouseId);
  if (!f) throw notFound('warehouse');
  assertInScope(a.scope, f.branchId);
  await tx.query(
    `INSERT INTO inventory.warehouse_capacity (tenant_id, warehouse_id, max_qty, enforced, warn_pct, updated_by) VALUES (shared.current_tenant(), $1, $2::numeric, $3, $4, $5)
     ON CONFLICT (tenant_id, warehouse_id) DO UPDATE SET max_qty = EXCLUDED.max_qty, enforced = EXCLUDED.enforced, warn_pct = EXCLUDED.warn_pct, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [warehouseId, max, r.body.enforced ?? false, (warn as number | undefined) ?? 90, tx.ctx.actorId],
  );
  await audit(tx, 'inventory.capacity.set', 'inventory.warehouse_capacity', warehouseId, { maxQty: max, enforced: r.body.enforced ?? false });
  return (await utilisation(tx, a, { warehouseId })).find((x) => x.warehouseId === warehouseId)!;
}

export async function removeCapacity(tx: Tx, a: StockAccess, warehouseId: string): Promise<void> {
  if (!UUID_RE.test(warehouseId)) throw notFound('capacity');
  const f = (await warehouseFacts(tx, [warehouseId])).get(warehouseId);
  if (!f || !inScope(a.scope, f.branchId)) throw notFound('capacity');
  if (!(await tx.query(`DELETE FROM inventory.warehouse_capacity WHERE warehouse_id = $1`, [warehouseId])).rowCount) throw notFound('capacity');
  await audit(tx, 'inventory.capacity.remove', 'inventory.warehouse_capacity', warehouseId);
}

/** Utilisation of every warehouse (or one): stock on hand against its limit. Warehouses with no limit are listed with NO_LIMIT. */
export async function utilisation(tx: Tx, a: StockAccess, f: { warehouseId?: string | undefined; branchId?: string | undefined } = {}): Promise<CapacityRow[]> {
  for (const [k, v] of Object.entries(f)) if (v !== undefined && !UUID_RE.test(v)) throw invalid([{ field: k, message: 'must be an id' }]);
  const r = await tx.query(
    `SELECT w.id::text AS wid, w.code, w.branch_id::text, c.max_qty::text, c.enforced, c.warn_pct,
            coalesce((SELECT sum(b.on_hand) FROM inventory.stock_balance b WHERE b.tenant_id = w.tenant_id AND b.warehouse_id = w.id), 0)::text AS on_hand
       FROM org.warehouse w LEFT JOIN inventory.warehouse_capacity c ON c.tenant_id = w.tenant_id AND c.warehouse_id = w.id
      WHERE ($1::uuid IS NULL OR w.id = $1) AND ($2::uuid IS NULL OR w.branch_id = $2) AND ($3::uuid[] IS NULL OR w.branch_id = ANY($3)) ORDER BY w.code`,
    [f.warehouseId ?? null, f.branchId ?? null, a.scope.length > 0 ? [...a.scope] : null],
  );
  return r.rows.map((x) => {
    const pct = x.max_qty ? (Number(x.on_hand) / Number(x.max_qty)) * 100 : null;
    const status: CapacityRow['status'] = pct === null ? 'NO_LIMIT' : pct > 100 ? 'OVER' : pct >= 100 ? 'FULL' : pct >= x.warn_pct ? 'WARNING' : 'OK';
    return {
      warehouseId: x.wid,
      warehouseCode: x.code,
      branchId: x.branch_id,
      maxQty: x.max_qty ?? null,
      enforced: x.enforced ?? false,
      warnPct: x.warn_pct ?? null,
      onHand: x.on_hand,
      utilisationPct: pct === null ? null : pct.toFixed(1),
      status,
    };
  });
}

/** Called for goods coming into a warehouse (receipt, inward transfer): refuses when the warehouse has an ENFORCED limit that the stock would exceed. */
export async function assertCapacity(tx: Tx, warehouseId: string, qty: string): Promise<void> {
  const r = await tx.query<{ max_qty: string; on_hand: string }>(
    `SELECT c.max_qty::text, coalesce((SELECT sum(b.on_hand) FROM inventory.stock_balance b WHERE b.tenant_id = c.tenant_id AND b.warehouse_id = c.warehouse_id), 0)::text AS on_hand
       FROM inventory.warehouse_capacity c WHERE c.warehouse_id = $1 AND c.enforced`,
    [warehouseId],
  );
  const c = r.rows[0];
  if (!c) return;
  const after = add(dec(c.on_hand), dec(qty));
  if (after > dec(c.max_qty))
    throw new DomainError('CAPACITY_EXCEEDED', `the warehouse holds ${c.on_hand} of ${c.max_qty}; ${qty} more does not fit`, {
      warehouseId,
      limit: c.max_qty,
      onHand: c.on_hand,
      incoming: qty,
      wouldBe: toFixed(after, 6),
    });
}
