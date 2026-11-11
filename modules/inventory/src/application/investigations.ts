import { DomainError, UUID_RE, ZERO_UUID, cmp, dec, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { Reader, invalid } from '../domain/inventory.ts';
import { assertInScope, audit, emit, inScope, notFound, warehouseFacts } from './common.ts';
import type { StockAccess } from './common.ts';
import { createAdjustment, submitAdjustment } from './adjustments.ts';
import { checkBalanceIntegrity } from './valuation.ts';

// UC-310 stock discrepancy investigation, built on the balance integrity check (UC-067 / UC-079) and the stock-adjustment path (UC-070).
// OPEN (from a person or from the integrity check) -> ASSIGNED to an investigator -> RESOLVED with the quantity actually found and a written finding. When the found quantity differs
// from the book quantity the resolution raises and submits a stock adjustment, which a DIFFERENT person approves; the investigation never moves stock itself.
// One open investigation per warehouse / product / batch.

export interface InvestigationView {
  id: string;
  number: string;
  warehouseId: string;
  branchId: string;
  skuId: string;
  batchId: string | null;
  source: string;
  systemQty: string;
  ledgerQty: string | null;
  summary: string;
  status: 'OPEN' | 'ASSIGNED' | 'RESOLVED' | 'CANCELLED';
  assignedTo: string | null;
  openedBy: string;
  resolution: string | null;
  foundQty: string | null;
  finding: string | null;
  adjustmentId: string | null;
}
const COLS = `i.id::text, i.number, i.warehouse_id::text, w.branch_id::text, i.sku_id::text, i.batch_id::text, i.source, i.system_qty::text, i.ledger_qty::text, i.summary, i.status,
  i.assigned_to::text, i.opened_by::text, i.resolution, i.found_qty::text, i.finding, i.adjustment_id::text`;
const FROM = `inventory.stock_investigation i JOIN org.warehouse w ON w.tenant_id = i.tenant_id AND w.id = i.warehouse_id`;
const view = (x: Record<string, any>): InvestigationView => ({
  id: x.id,
  number: x.number,
  warehouseId: x.warehouse_id,
  branchId: x.branch_id,
  skuId: x.sku_id,
  batchId: x.batch_id === ZERO_UUID ? null : x.batch_id,
  source: x.source,
  systemQty: x.system_qty,
  ledgerQty: x.ledger_qty ?? null,
  summary: x.summary,
  status: x.status,
  assignedTo: x.assigned_to ?? null,
  openedBy: x.opened_by,
  resolution: x.resolution ?? null,
  foundQty: x.found_qty ?? null,
  finding: x.finding ?? null,
  adjustmentId: x.adjustment_id ?? null,
});

async function load(tx: Tx, a: StockAccess, id: string, lock = false): Promise<InvestigationView> {
  if (!UUID_RE.test(id)) throw notFound('investigation');
  const r = await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE i.id = $1 ${lock ? 'FOR UPDATE OF i' : ''}`, [id]);
  const x = r.rows[0] ? view(r.rows[0]) : undefined;
  if (!x || !inScope(a.scope, x.branchId)) throw notFound('investigation');
  return x;
}
export const getInvestigation = (tx: Tx, a: StockAccess, id: string): Promise<InvestigationView> => load(tx, a, id);

export async function listInvestigations(tx: Tx, a: StockAccess, f: { status?: string | undefined }): Promise<InvestigationView[]> {
  if (f.status !== undefined && !['OPEN', 'ASSIGNED', 'RESOLVED', 'CANCELLED'].includes(f.status))
    throw invalid([{ field: 'status', message: 'is not a valid status' }]);
  const r = await tx.query(
    `SELECT ${COLS} FROM ${FROM} WHERE ($1::text IS NULL OR i.status = $1) AND ($2::uuid[] IS NULL OR w.branch_id = ANY($2)) ORDER BY i.opened_at DESC, i.id DESC LIMIT 200`,
    [f.status ?? null, a.scope.length > 0 ? [...a.scope] : null],
  );
  return r.rows.map(view);
}

async function open(
  tx: Tx,
  a: StockAccess,
  p: { warehouseId: string; skuId: string; batchId: string; summary: string; source: 'MANUAL' | 'INTEGRITY' },
): Promise<InvestigationView> {
  const f = (await warehouseFacts(tx, [p.warehouseId])).get(p.warehouseId);
  if (!f) throw notFound('warehouse');
  assertInScope(a.scope, f.branchId);
  if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [p.skuId])).rows[0]) throw notFound('product');
  const dup = await tx.query<{ number: string }>(
    `SELECT number FROM inventory.stock_investigation WHERE warehouse_id = $1 AND sku_id = $2 AND batch_id = $3 AND status IN ('OPEN','ASSIGNED')`,
    [p.warehouseId, p.skuId, p.batchId],
  );
  if (dup.rows[0])
    throw new DomainError('INVESTIGATION_ALREADY_OPEN', `investigation ${dup.rows[0].number} is already open for this stock`, { number: dup.rows[0].number });
  const q = await tx.query<{ on_hand: string; ledger: string }>(
    `SELECT coalesce((SELECT on_hand FROM inventory.stock_balance WHERE warehouse_id = $1 AND sku_id = $2 AND batch_id = $3), 0)::text AS on_hand,
            coalesce((SELECT sum(qty_base) FROM inventory.stock_movement WHERE warehouse_id = $1 AND sku_id = $2 AND batch_id = $3), 0)::text AS ledger`,
    [p.warehouseId, p.skuId, p.batchId],
  );
  const id = uuidv7();
  const number = `INQ-${id.slice(-8).toUpperCase()}`;
  await tx.query(
    `INSERT INTO inventory.stock_investigation (tenant_id, id, number, warehouse_id, sku_id, batch_id, source, system_qty, ledger_qty, summary, opened_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric, $9, $10)`,
    [id, number, p.warehouseId, p.skuId, p.batchId, p.source, q.rows[0]!.on_hand, q.rows[0]!.ledger, p.summary, tx.ctx.actorId],
  );
  await audit(tx, 'inventory.investigation.open', 'inventory.stock_investigation', id, { number, source: p.source });
  return load(tx, a, id);
}

export async function openInvestigation(tx: Tx, a: StockAccess, body: unknown): Promise<InvestigationView> {
  const r = new Reader(body, ['warehouseId', 'skuId', 'batchId', 'summary']);
  const warehouseId = r.uuid('warehouseId');
  const skuId = r.uuid('skuId');
  const batchId = r.uuid('batchId', true);
  const summary = r.text('summary', 3, 500);
  if (r.errs.length) throw invalid(r.errs);
  return open(tx, a, { warehouseId: warehouseId!, skuId: skuId!, batchId: batchId ?? ZERO_UUID, summary: summary!, source: 'MANUAL' });
}

/** Opens an investigation for every balance the integrity check finds drifting from its ledger (stock on hand differs from the sum of movements), skipping those already open. */
export async function openFromIntegrity(tx: Tx, a: StockAccess): Promise<{ checked: number; opened: InvestigationView[]; alreadyOpen: number }> {
  const chk = await checkBalanceIntegrity(tx);
  const opened: InvestigationView[] = [];
  let already = 0;
  for (const i of chk.issues) {
    try {
      opened.push(
        await open(tx, a, {
          warehouseId: i.warehouseId,
          skuId: i.skuId,
          batchId: i.batchId,
          summary: `Balance ${i.onHand} differs from the ledger ${i.ledgerSum}`,
          source: 'INTEGRITY',
        }),
      );
    } catch (e) {
      if (e instanceof DomainError && e.code === 'INVESTIGATION_ALREADY_OPEN') already++;
      else if (!(e instanceof DomainError && e.code === 'FORBIDDEN')) throw e;
    }
  }
  return { checked: chk.checked, opened, alreadyOpen: already };
}

export async function assignInvestigation(tx: Tx, a: StockAccess, id: string, body: unknown): Promise<InvestigationView> {
  const r = new Reader(body, ['assigneeId']);
  const assignee = r.uuid('assigneeId');
  if (r.errs.length) throw invalid(r.errs);
  const x = await load(tx, a, id, true);
  if (!['OPEN', 'ASSIGNED'].includes(x.status)) throw new DomainError('INVALID_TRANSITION', `investigation is ${x.status}; it can no longer be assigned`);
  await tx.query(`UPDATE inventory.stock_investigation SET status = 'ASSIGNED', assigned_to = $2, version = version + 1 WHERE id = $1`, [id, assignee]);
  await audit(tx, 'inventory.investigation.assign', 'inventory.stock_investigation', id, { number: x.number, assignee });
  await emit(tx, 'StockInvestigation', id, 'InvestigationAssigned', { investigationId: id, assigneeId: assignee });
  return load(tx, a, id);
}

/** Resolution: the investigator (the assignee, once assigned) states the quantity physically found and the finding. A difference from the book quantity raises a submitted adjustment. */
export async function resolveInvestigation(tx: Tx, a: StockAccess, id: string, body: unknown): Promise<InvestigationView> {
  const r = new Reader(body, ['foundQty', 'finding', 'unitCost']);
  const found =
    r.has('foundQty') && typeof r.body.foundQty === 'string' && /^\d{1,12}(\.\d{1,6})?$/.test(r.body.foundQty)
      ? r.body.foundQty
      : (r.fail('foundQty', 'must be a quantity of 0 or more, written as text'), undefined);
  const finding = r.text('finding', 3, 1000);
  const unitCost = r.cost('unitCost', true);
  if (r.errs.length) throw invalid(r.errs);
  const x = await load(tx, a, id, true);
  if (!['OPEN', 'ASSIGNED'].includes(x.status))
    throw new DomainError('INVALID_TRANSITION', `investigation is ${x.status}; only an open investigation can be resolved`);
  if (x.assignedTo && x.assignedTo !== tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'only the assigned investigator can resolve this investigation');
  const bal = await tx.query<{ on_hand: string; avg_cost: string }>(
    `SELECT on_hand::text, avg_cost::text FROM inventory.stock_balance WHERE warehouse_id = $1 AND sku_id = $2 AND batch_id = $3`,
    [x.warehouseId, x.skuId, x.batchId ?? ZERO_UUID],
  );
  const onHand = bal.rows[0]?.on_hand ?? '0';
  const delta = sub(dec(found!), dec(onHand));
  let adjustmentId: string | null = null;
  let resolution: 'NO_ACTION' | 'ADJUSTED' = 'NO_ACTION';
  if (delta !== 0n) {
    let cost = unitCost ?? bal.rows[0]?.avg_cost;
    if (delta > 0n && (cost === undefined || cmp(dec(cost), 0n) <= 0)) {
      const any = await tx.query<{ c: string | null }>(
        `SELECT round(sum(on_hand * avg_cost) / nullif(sum(on_hand), 0), 6)::text AS c FROM inventory.stock_balance WHERE warehouse_id = $1 AND sku_id = $2`,
        [x.warehouseId, x.skuId],
      );
      cost = any.rows[0]?.c ?? undefined;
      if (cost === undefined || cost === null) throw new DomainError('UNIT_COST_REQUIRED', 'the surplus has no cost on record; give a unitCost');
    }
    const adj = await createAdjustment(tx, a, {
      branchId: x.branchId,
      reasonCode: 'OTHER',
      remarks: `Investigation ${x.number}`,
      lines: [
        {
          warehouseId: x.warehouseId,
          skuId: x.skuId,
          ...(x.batchId ? { batchId: x.batchId } : {}),
          qtyDelta: toFixed(delta, 6),
          ...(delta > 0n ? { unitCost: String(cost).replace(/(\.\d{6})\d+$/, '$1') } : {}),
        },
      ],
    });
    await submitAdjustment(tx, a, adj.id);
    adjustmentId = adj.id;
    resolution = 'ADJUSTED';
  }
  await tx.query(
    `UPDATE inventory.stock_investigation SET status = 'RESOLVED', resolution = $2, found_qty = $3::numeric, finding = $4, adjustment_id = $5, resolved_by = $6, resolved_at = now(), version = version + 1 WHERE id = $1`,
    [id, resolution, found, finding, adjustmentId, tx.ctx.actorId],
  );
  await audit(tx, 'inventory.investigation.resolve', 'inventory.stock_investigation', id, { number: x.number, resolution, found, onHand });
  await emit(tx, 'StockInvestigation', id, 'InvestigationResolved', { investigationId: id, resolution, adjustmentId });
  return load(tx, a, id);
}

export async function cancelInvestigation(tx: Tx, a: StockAccess, id: string): Promise<InvestigationView> {
  const x = await load(tx, a, id, true);
  if (x.status === 'CANCELLED') return x;
  if (!['OPEN', 'ASSIGNED'].includes(x.status)) throw new DomainError('INVALID_TRANSITION', `investigation is ${x.status}; it can no longer be cancelled`);
  await tx.query(`UPDATE inventory.stock_investigation SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'inventory.investigation.cancel', 'inventory.stock_investigation', id, { number: x.number });
  return load(tx, a, id);
}
