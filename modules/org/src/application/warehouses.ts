import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { isSellableKind, parseBin, parseReason, parseWarehouse } from '../domain/org.ts';
import { assertInScope, audit, emit, inScope, notFound, staleVersion } from './common.ts';
import type { StockProbe } from './common.ts';

// UC-039 Warehouses (godowns) and bins. Rules: stock is always held in a warehouse; a warehouse that holds stock cannot be deactivated; every active branch keeps
// at least one ACTIVE sellable warehouse; quarantine/damaged/in-transit warehouses are never sellable (database-generated flag).

export interface WarehouseView {
  id: string;
  branchId: string;
  code: string;
  name: string;
  kind: string;
  sellable: boolean;
  status: 'ACTIVE' | 'INACTIVE';
  version: number;
}
export interface BinView {
  id: string;
  warehouseId: string;
  label: string;
  rack: string | null;
  shelf: string | null;
  active: boolean;
}
const WCOLS = `id, branch_id, code, name, kind, sellable, status, version`;
const wview = (r: Record<string, unknown>): WarehouseView => ({
  id: r.id as string,
  branchId: r.branch_id as string,
  code: r.code as string,
  name: r.name as string,
  kind: r.kind as string,
  sellable: r.sellable as boolean,
  status: r.status as 'ACTIVE' | 'INACTIVE',
  version: r.version as number,
});

export async function listWarehouses(tx: Tx, f: { branchId?: string; scope?: readonly string[] } = {}): Promise<WarehouseView[]> {
  const where: string[] = [];
  const p: unknown[] = [];
  if (f.branchId) {
    p.push(f.branchId);
    where.push(`branch_id = $${p.length}`);
  }
  if (f.scope && f.scope.length > 0) {
    p.push([...f.scope]);
    where.push(`branch_id = ANY($${p.length}::uuid[])`);
  }
  const r = await tx.query(`SELECT ${WCOLS} FROM org.warehouse ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY branch_id, code`, p);
  return r.rows.map(wview);
}
export async function getWarehouse(tx: Tx, id: string, scope?: readonly string[]): Promise<WarehouseView> {
  const r = await tx.query(`SELECT ${WCOLS} FROM org.warehouse WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('warehouse');
  const w = wview(r.rows[0]);
  if (!inScope(scope, w.branchId)) throw notFound('warehouse');
  return w;
}

export async function createWarehouse(tx: Tx, body: unknown, scope?: readonly string[]): Promise<WarehouseView> {
  const input = parseWarehouse(body, 'create');
  assertInScope(scope, input.branchId!);
  const br = await tx.query<{ status: string }>(`SELECT status FROM org.branch WHERE id = $1`, [input.branchId]);
  if (!br.rows[0]) throw notFound('branch');
  if (br.rows[0].status !== 'ACTIVE') throw new DomainError('INVALID_STATE', 'warehouses can only be added to an active branch');
  const id = uuidv7();
  await tx.query('SAVEPOINT wh_create');
  try {
    await tx.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`, [
      id,
      input.branchId,
      input.code,
      input.name,
      input.kind ?? 'SELLABLE',
    ]);
    await tx.query('RELEASE SAVEPOINT wh_create');
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT wh_create');
    if ((e as { code?: string }).code === '23505') throw new DomainError('DUPLICATE', 'warehouse code is already used in this franchise', { field: 'code' });
    throw e;
  }
  await audit(tx, 'org.warehouse.create', 'org.warehouse', id, { code: input.code, kind: input.kind ?? 'SELLABLE' });
  await emit(tx, 'org.warehouse', id, 'WarehouseCreated', { warehouseId: id, branchId: input.branchId });
  return getWarehouse(tx, id);
}

/** After a kind change or deactivation the branch must still have an ACTIVE sellable warehouse. Serialised per branch so two concurrent changes cannot both pass. */
async function assertBranchKeepsSellable(tx: Tx, branchId: string, exceptWarehouseId: string): Promise<void> {
  await tx.query(`SELECT 1 FROM org.branch WHERE id = $1 FOR UPDATE`, [branchId]);
  const r = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM org.warehouse WHERE branch_id = $1 AND status = 'ACTIVE' AND sellable AND id <> $2`,
    [branchId, exceptWarehouseId],
  );
  if (Number(r.rows[0]!.n) === 0) throw new DomainError('LAST_SELLABLE_WAREHOUSE', 'each branch must keep at least one active sellable warehouse');
}

export async function updateWarehouse(tx: Tx, id: string, body: unknown, expectedVersion: number, scope?: readonly string[]): Promise<WarehouseView> {
  const patch = parseWarehouse(body, 'patch');
  const cur = await getWarehouse(tx, id, scope);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status === 'INACTIVE') throw new DomainError('INVALID_STATE', 'reactivate the warehouse before editing it');
  if (patch.kind && isSellableKind(cur.kind) && !isSellableKind(patch.kind)) await assertBranchKeepsSellable(tx, cur.branchId, id);
  const sets: string[] = [];
  const vals: unknown[] = [id];
  for (const [k, col] of [
    ['name', 'name'],
    ['kind', 'kind'],
  ] as const) {
    const v = patch[k];
    if (v !== undefined && v !== cur[k]) {
      vals.push(v);
      sets.push(`${col} = $${vals.length}`);
    }
  }
  if (!sets.length) return cur;
  await tx.query(`UPDATE org.warehouse SET ${sets.join(', ')}, version = version + 1, updated_at = now() WHERE id = $1`, vals);
  await audit(tx, 'org.warehouse.update', 'org.warehouse', id, { fields: Object.keys(patch) });
  await emit(tx, 'org.warehouse', id, 'WarehouseChanged', { warehouseId: id }, cur.version + 1);
  return getWarehouse(tx, id);
}

export async function deactivateWarehouse(tx: Tx, stock: StockProbe, id: string, body: unknown, scope?: readonly string[]): Promise<WarehouseView> {
  const reason = parseReason(body);
  const cur = await getWarehouse(tx, id, scope);
  if (cur.status === 'INACTIVE') return cur;
  if (await stock.warehouseHasStock(tx, id))
    throw new DomainError('WAREHOUSE_HAS_STOCK', 'a warehouse that holds stock cannot be deactivated; move or write off the stock first');
  if (cur.sellable) await assertBranchKeepsSellable(tx, cur.branchId, id);
  await tx.query(`UPDATE org.warehouse SET status = 'INACTIVE', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
  await audit(tx, 'org.warehouse.deactivate', 'org.warehouse', id, { reason });
  await emit(tx, 'org.warehouse', id, 'WarehouseDeactivated', { warehouseId: id }, cur.version + 1);
  return getWarehouse(tx, id);
}

export async function reactivateWarehouse(tx: Tx, id: string, scope?: readonly string[]): Promise<WarehouseView> {
  const cur = await getWarehouse(tx, id, scope);
  if (cur.status === 'ACTIVE') return cur;
  const br = await tx.query<{ status: string }>(`SELECT status FROM org.branch WHERE id = $1`, [cur.branchId]);
  if (br.rows[0]?.status !== 'ACTIVE') throw new DomainError('INVALID_STATE', 'the branch is inactive');
  await tx.query(`UPDATE org.warehouse SET status = 'ACTIVE', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
  await audit(tx, 'org.warehouse.reactivate', 'org.warehouse', id);
  return getWarehouse(tx, id);
}

export async function listBins(tx: Tx, warehouseId: string, scope?: readonly string[]): Promise<BinView[]> {
  await getWarehouse(tx, warehouseId, scope);
  const r = await tx.query(`SELECT id, warehouse_id, label, rack, shelf, active FROM org.bin WHERE warehouse_id = $1 ORDER BY lower(label)`, [warehouseId]);
  return r.rows.map((x) => ({ id: x.id, warehouseId: x.warehouse_id, label: x.label, rack: x.rack, shelf: x.shelf, active: x.active }));
}
export async function createBin(tx: Tx, warehouseId: string, body: unknown, scope?: readonly string[]): Promise<BinView> {
  const input = parseBin(body, 'create');
  const w = await getWarehouse(tx, warehouseId, scope);
  if (w.status !== 'ACTIVE') throw new DomainError('INVALID_STATE', 'the warehouse is inactive');
  const id = uuidv7();
  await tx.query('SAVEPOINT bin_create');
  try {
    await tx.query(`INSERT INTO org.bin (tenant_id, id, warehouse_id, label, rack, shelf) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`, [
      id,
      warehouseId,
      input.label,
      input.rack ?? null,
      input.shelf ?? null,
    ]);
    await tx.query('RELEASE SAVEPOINT bin_create');
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT bin_create');
    if ((e as { code?: string }).code === '23505')
      throw new DomainError('DUPLICATE', 'a bin with that label already exists in this warehouse', { field: 'label' });
    throw e;
  }
  await audit(tx, 'org.bin.create', 'org.bin', id, { warehouseId });
  return (await listBins(tx, warehouseId, scope)).find((b) => b.id === id)!;
}
export async function updateBin(tx: Tx, binId: string, body: unknown, scope?: readonly string[]): Promise<BinView> {
  const patch = parseBin(body, 'patch');
  const cur = await tx.query<{ warehouse_id: string }>(`SELECT warehouse_id FROM org.bin WHERE id = $1`, [binId]);
  if (!cur.rows[0]) throw notFound('bin');
  const wid = cur.rows[0].warehouse_id;
  await getWarehouse(tx, wid, scope);
  const sets: string[] = [];
  const vals: unknown[] = [binId];
  for (const [k, col] of [
    ['label', 'label'],
    ['rack', 'rack'],
    ['shelf', 'shelf'],
    ['active', 'active'],
  ] as const) {
    if (patch[k] !== undefined) {
      vals.push(patch[k]);
      sets.push(`${col} = $${vals.length}`);
    }
  }
  if (!sets.length)
    throw new DomainError('VALIDATION_FAILED', 'body: at least one field is required', {
      errors: [{ field: 'body', message: 'at least one field is required' }],
    });
  await tx.query('SAVEPOINT bin_update');
  try {
    await tx.query(`UPDATE org.bin SET ${sets.join(', ')} WHERE id = $1`, vals);
    await tx.query('RELEASE SAVEPOINT bin_update');
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT bin_update');
    if ((e as { code?: string }).code === '23505')
      throw new DomainError('DUPLICATE', 'a bin with that label already exists in this warehouse', { field: 'label' });
    throw e;
  }
  await audit(tx, 'org.bin.update', 'org.bin', binId, { fields: Object.keys(patch) });
  return (await listBins(tx, wid, scope)).find((b) => b.id === binId)!;
}

/**
 * Port for stock and sales (UC-039 "stock is always held in a warehouse", "quarantine stock is never sellable"): every id must be an ACTIVE warehouse of this
 * franchise; with `sellable` also a sellable kind; with `branchId` also belonging to that branch.
 */
export async function assertWarehousesUsable(tx: Tx, ids: readonly string[], opts: { sellable: boolean; branchId?: string }): Promise<void> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return;
  const r = await tx.query<{ id: string; branch_id: string; status: string; sellable: boolean }>(
    `SELECT id, branch_id, status, sellable FROM org.warehouse WHERE id = ANY($1::uuid[])`,
    [unique],
  );
  if (r.rows.length !== unique.length) throw new DomainError('NOT_FOUND', 'warehouse not found');
  for (const x of r.rows) {
    if (x.status !== 'ACTIVE') throw new DomainError('WAREHOUSE_INACTIVE', 'the warehouse is inactive');
    if (opts.sellable && !x.sellable) throw new DomainError('WAREHOUSE_NOT_SELLABLE', 'stock in this warehouse is not sellable');
    if (opts.branchId && x.branch_id !== opts.branchId) throw new DomainError('WAREHOUSE_BRANCH_MISMATCH', 'the warehouse does not belong to the branch');
  }
}
/** Facts other modules need to apply their stock rules (branch for scope, kind for the movement type). Port for M05; throws NOT_FOUND when an id is unknown. */
export interface WarehouseFacts {
  id: string;
  branchId: string;
  kind: string;
  sellable: boolean;
  status: string;
  code: string;
  name: string;
}
export async function warehouseFacts(tx: Tx, ids: readonly string[]): Promise<Map<string, WarehouseFacts>> {
  const unique = [...new Set(ids)];
  const r = await tx.query<{ id: string; branch_id: string; kind: string; sellable: boolean; status: string; code: string; name: string }>(
    `SELECT id, branch_id, kind, sellable, status, code, name FROM org.warehouse WHERE id = ANY($1::uuid[])`,
    [unique],
  );
  const out = new Map(
    r.rows.map((x) => [x.id, { id: x.id, branchId: x.branch_id, kind: x.kind, sellable: x.sellable, status: x.status, code: x.code, name: x.name }]),
  );
  for (const id of unique) if (!out.has(id)) throw notFound('warehouse');
  return out;
}
/** Port for document modules: a deactivated branch cannot transact (UC-038 "deactivated branch hidden from the POS"). */
export async function assertBranchActive(tx: Tx, branchId: string): Promise<void> {
  const r = await tx.query<{ status: string }>(`SELECT status FROM org.branch WHERE id = $1`, [branchId]);
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'branch not found');
  if (r.rows[0].status !== 'ACTIVE') throw new DomainError('BRANCH_INACTIVE', 'the branch is inactive');
}
