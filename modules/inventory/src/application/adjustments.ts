import { DomainError, ZERO_UUID, UUID_RE, add, dec, mul, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { getTracking } from '#catalogue';
import { allocateNumber, assertWarehousesUsable, financialYearLabelFor } from '#org';
import { postJournal } from '#finance';
import { invalid, parseAdjustment } from '../domain/inventory.ts';
import type { AdjustmentLineInput } from '../domain/inventory.ts';
import { assertInScope, audit, businessToday, emit, inScope, maskValue, notFound, warehouseFacts } from './common.ts';
import type { StockAccess } from './common.ts';
import { postMovement } from './movements.ts';
import { refreshLowStock } from './alerts.ts';

// UC-070 Stock adjustment with approval (maker-checker). DRAFT -> SUBMITTED -> APPROVED (posts movements + journal) | REJECTED (kept, no stock effect) | CANCELLED.
// Rules: reason code mandatory; the approver can never be the creator (also a database CHECK); the approver's own stock_adjustment_value limit (M02, passed in by the
// API composition because M05 may not import M02) must cover the value; a decrease beyond available stock is refused at submit and again at posting under the row lock.
// GL (D2708): decrease Dr 5030 (5020 when the reason is DAMAGE) / Cr 1200; increase Dr 1200 / Cr 5030.

export const ADJUSTMENT_EXPENSE = '5030';
export const WRITEOFF_EXPENSE = '5020';
const INVENTORY = '1200';

export interface AdjustmentLineView {
  lineNo: number;
  warehouseId: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  batchId: string | null;
  batchNo: string | null;
  qtyDelta: string;
  unitCost: string | null;
}
export interface AdjustmentView {
  id: string;
  number: string;
  branchId: string;
  reasonCode: string;
  remarks: string | null;
  status: 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  adjustmentDate: string;
  totalValue: string | null;
  createdBy: string;
  createdAt: string;
  submittedAt: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  journalId: string | null;
  version: number;
  lines?: AdjustmentLineView[];
}
const HEAD = `id, number, branch_id, reason_code, remarks, status, to_char(adjustment_date, 'YYYY-MM-DD') AS adjustment_date, total_value::text, created_by, created_at, submitted_at,
              decided_by, decided_at, decision_note, journal_id, version`;
const head = (a: StockAccess, x: Record<string, any>): AdjustmentView => ({
  id: x.id,
  number: x.number,
  branchId: x.branch_id,
  reasonCode: x.reason_code,
  remarks: x.remarks ?? null,
  status: x.status,
  adjustmentDate: x.adjustment_date,
  totalValue: maskValue(a, x.status === 'DRAFT' ? null : x.total_value),
  createdBy: x.created_by,
  createdAt: (x.created_at as Date).toISOString(),
  submittedAt: x.submitted_at ? (x.submitted_at as Date).toISOString() : null,
  decidedBy: x.decided_by ?? null,
  decidedAt: x.decided_at ? (x.decided_at as Date).toISOString() : null,
  decisionNote: x.decision_note ?? null,
  journalId: x.journal_id ?? null,
  version: x.version,
});

interface Priced {
  idx: number;
  line: AdjustmentLineInput & { batchId: string };
  unitCost: string;
  value: bigint;
}

/** Resolves the batch of a line and prices it: decreases at the current average cost, increases at the given cost (else the batch / product cost; never guessed). */
async function priceLines(tx: Tx, branchId: string, lines: readonly AdjustmentLineInput[]): Promise<Priced[]> {
  await warehouseFacts(
    tx,
    lines.map((l) => l.warehouseId),
  ); // NOT_FOUND for an unknown warehouse
  await assertWarehousesUsable(
    tx,
    lines.map((l) => l.warehouseId),
    { sellable: false, branchId },
  );
  const out: Priced[] = [];
  for (const [i, l] of lines.entries()) {
    const trk = await getTracking(tx, l.skuId);
    let batchId = l.batchId ?? ZERO_UUID;
    if (l.batchId) {
      const b = await tx.query<{ sku_id: string }>(`SELECT sku_id::text FROM inventory.batch WHERE id = $1`, [l.batchId]);
      if (!b.rows[0] || b.rows[0].sku_id !== l.skuId) throw invalid([{ field: `lines[${i}].batchId`, message: 'is not a batch of this product' }]);
    } else if (trk.batchTracked) throw new DomainError('BATCH_REQUIRED', `product ${trk.code} is batch tracked; choose the batch`, { line: i });
    else batchId = ZERO_UUID;
    const negative = l.qtyDelta.startsWith('-');
    const bal = await tx.query<{ avg_cost: string; available: string }>(
      `SELECT avg_cost::text, (on_hand - reserved)::text AS available FROM inventory.stock_balance WHERE warehouse_id = $1 AND sku_id = $2 AND batch_id = $3`,
      [l.warehouseId, l.skuId, batchId],
    );
    const qty = negative ? l.qtyDelta.slice(1) : l.qtyDelta;
    let unitCost: string;
    if (negative) {
      const available = bal.rows[0]?.available ?? '0';
      if (dec(qty) > dec(available))
        throw new DomainError('STOCK_INSUFFICIENT', `adjustment of ${qty} exceeds available ${available} for ${trk.code}`, { line: i, available });
      unitCost = bal.rows[0]!.avg_cost;
    } else if (l.unitCost !== undefined) unitCost = l.unitCost;
    else {
      const fallback = await tx.query<{ c: string | null }>(
        `SELECT coalesce((SELECT unit_cost FROM inventory.batch WHERE id = $3 AND unit_cost IS NOT NULL),
                         (SELECT avg_cost FROM inventory.stock_balance WHERE warehouse_id = $1 AND sku_id = $2 AND on_hand > 0 ORDER BY on_hand DESC LIMIT 1))::text AS c`,
        [l.warehouseId, l.skuId, batchId],
      );
      if (!fallback.rows[0]?.c)
        throw new DomainError('COST_REQUIRED', `give a unit cost for the stock gain of ${trk.code}; no earlier cost is known`, { line: i });
      unitCost = fallback.rows[0].c;
    }
    out.push({ idx: i, line: { ...l, batchId }, unitCost, value: mul(dec(qty), dec(unitCost)) });
  }
  return out;
}

export async function createAdjustment(tx: Tx, a: StockAccess, body: unknown): Promise<AdjustmentView> {
  const input = parseAdjustment(body);
  assertInScope(a.scope, input.branchId);
  const br = await tx.query<{ status: string }>(`SELECT status FROM org.branch WHERE id = $1`, [input.branchId]);
  if (!br.rows[0]) throw notFound('branch');
  const priced = await priceLines(tx, input.branchId, input.lines); // validates warehouses, batches and available stock now, so a doomed draft is refused early
  const date = input.adjustmentDate ?? (await businessToday(tx));
  const fy = await financialYearLabelFor(tx, date);
  if (!fy) throw new DomainError('NO_FINANCIAL_YEAR', `no financial year covers ${date}`);
  const number = await allocateNumber(tx, { branchId: input.branchId, docType: 'ADJUSTMENT', fy });
  const id = uuidv7();
  await tx.query(
    `INSERT INTO inventory.stock_adjustment (tenant_id, id, number, branch_id, reason_code, remarks, adjustment_date, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::date, $7)`,
    [id, number, input.branchId, input.reasonCode, input.remarks ?? null, date, tx.ctx.actorId],
  );
  for (const [i, p] of priced.entries())
    await tx.query(
      `INSERT INTO inventory.stock_adjustment_line (tenant_id, id, adjustment_id, line_no, warehouse_id, sku_id, batch_id, qty_delta, unit_cost)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric)`,
      [uuidv7(), id, i + 1, p.line.warehouseId, p.line.skuId, p.line.batchId, p.line.qtyDelta, p.line.unitCost ?? null],
    );
  await audit(tx, 'inventory.adjustment.create', 'inventory.stock_adjustment', id, { number, reason: input.reasonCode, lines: priced.length });
  return getAdjustment(tx, a, id);
}

async function load(tx: Tx, a: StockAccess, id: string, lock = false): Promise<Record<string, any>> {
  if (!UUID_RE.test(id)) throw notFound('adjustment');
  const r = await tx.query(`SELECT ${HEAD} FROM inventory.stock_adjustment WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  const x = r.rows[0];
  if (!x || !inScope(a.scope, x.branch_id)) throw notFound('adjustment');
  return x;
}

export async function getAdjustment(tx: Tx, a: StockAccess, id: string): Promise<AdjustmentView> {
  const x = await load(tx, a, id);
  const lines = await tx.query(
    `SELECT l.line_no, l.warehouse_id, l.sku_id, s.code AS sku_code, s.name AS sku_name, l.batch_id, b.batch_no, l.qty_delta::text, l.unit_cost::text
       FROM inventory.stock_adjustment_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id LEFT JOIN inventory.batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id
      WHERE l.adjustment_id = $1 ORDER BY l.line_no`,
    [id],
  );
  return {
    ...head(a, x),
    lines: lines.rows.map((l) => ({
      lineNo: l.line_no,
      warehouseId: l.warehouse_id,
      skuId: l.sku_id,
      skuCode: l.sku_code,
      skuName: l.sku_name,
      batchId: l.batch_no ? l.batch_id : null,
      batchNo: l.batch_no ?? null,
      qtyDelta: l.qty_delta,
      unitCost: maskValue(a, l.unit_cost),
    })),
  };
}

export async function listAdjustments(
  tx: Tx,
  a: StockAccess,
  f: { status?: string | undefined; limit?: number | undefined; offset?: number | undefined },
): Promise<{ items: AdjustmentView[]; total: number }> {
  if (f.status !== undefined && !['DRAFT', 'SUBMITTED', 'APPROVED', 'REJECTED', 'CANCELLED'].includes(f.status))
    throw invalid([{ field: 'status', message: 'is not a valid status' }]);
  const where = [`($1::uuid[] IS NULL OR branch_id = ANY($1))`, `($2::text IS NULL OR status = $2)`];
  const p = [a.scope.length > 0 ? [...a.scope] : null, f.status ?? null];
  const total = Number(
    (await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM inventory.stock_adjustment WHERE ${where.join(' AND ')}`, p)).rows[0]!.n,
  );
  const r = await tx.query(
    `SELECT ${HEAD} FROM inventory.stock_adjustment WHERE ${where.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT ${Math.min(Math.max(f.limit ?? 50, 1), 200)} OFFSET ${Math.max(f.offset ?? 0, 0)}`,
    p,
  );
  return { total, items: r.rows.map((x) => head(a, x)) };
}

async function currentLines(tx: Tx, id: string): Promise<AdjustmentLineInput[]> {
  const r = await tx.query(
    `SELECT warehouse_id, sku_id, batch_id, qty_delta::text, unit_cost::text FROM inventory.stock_adjustment_line WHERE adjustment_id = $1 ORDER BY line_no`,
    [id],
  );
  return r.rows.map((l) => ({
    warehouseId: l.warehouse_id,
    skuId: l.sku_id,
    qtyDelta: l.qty_delta,
    ...(l.batch_id !== ZERO_UUID ? { batchId: l.batch_id } : {}),
    ...(l.unit_cost ? { unitCost: l.unit_cost } : {}),
  }));
}

export async function submitAdjustment(tx: Tx, a: StockAccess, id: string): Promise<AdjustmentView> {
  const x = await load(tx, a, id, true);
  if (x.created_by !== tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'only the creator can submit the adjustment');
  if (x.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `adjustment is ${x.status}; only a draft can be submitted`);
  const priced = await priceLines(tx, x.branch_id, await currentLines(tx, id));
  const total = priced.reduce((s, p) => add(s, p.value), 0n);
  await tx.query(
    `UPDATE inventory.stock_adjustment SET status = 'SUBMITTED', submitted_at = now(), total_value = $2::numeric, version = version + 1 WHERE id = $1`,
    [id, toFixed(total, 4)],
  );
  await audit(tx, 'inventory.adjustment.submit', 'inventory.stock_adjustment', id, { number: x.number, totalValue: toFixed(total, 4) });
  await emit(tx, 'StockAdjustment', id, 'AdjustmentSubmitted', { adjustmentId: id, branchId: x.branch_id });
  return getAdjustment(tx, a, id);
}

export async function approveAdjustment(tx: Tx, a: StockAccess & { approverLimit: string | null }, id: string): Promise<AdjustmentView> {
  const x = await load(tx, a, id, true);
  if (x.status === 'APPROVED' && x.decided_by === tx.ctx.actorId) return getAdjustment(tx, a, id); // replay of the same decision
  if (x.status !== 'SUBMITTED') throw new DomainError('INVALID_TRANSITION', `adjustment is ${x.status}; only a submitted adjustment can be approved`);
  if (x.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the creator cannot approve their own adjustment');
  const priced = await priceLines(tx, x.branch_id, await currentLines(tx, id));
  const total = priced.reduce((s, p) => add(s, p.value), 0n);
  if (a.approverLimit !== null && total > dec(a.approverLimit))
    throw new DomainError('APPROVAL_LIMIT_EXCEEDED', `adjustment value ${toFixed(total, 2)} is above your approval limit ${a.approverLimit}`, {
      value: toFixed(total, 4),
      limit: a.approverLimit,
    });
  const date: string = x.adjustment_date;
  let loss = 0n;
  let gain = 0n;
  const ordered = [...priced].sort((p, q) =>
    (p.line.warehouseId + p.line.skuId + p.line.batchId).localeCompare(q.line.warehouseId + q.line.skuId + q.line.batchId),
  );
  for (const p of ordered) {
    const negative = p.line.qtyDelta.startsWith('-');
    const lineId = uuidv7();
    await postMovement(tx, {
      warehouseId: p.line.warehouseId,
      skuId: p.line.skuId,
      batchId: p.line.batchId,
      type: negative ? 'ADJUST_MINUS' : 'ADJUST_PLUS',
      qty: negative ? p.line.qtyDelta.slice(1) : p.line.qtyDelta,
      direction: negative ? 'OUT' : 'IN',
      ...(negative ? {} : { unitCost: p.unitCost }),
      sourceType: 'stock_adjustment',
      sourceId: id,
      sourceLineId: lineId,
      businessDate: date,
      reasonCode: x.reason_code,
      ...(x.remarks ? { memo: x.remarks } : {}),
    });
    if (negative) loss = add(loss, p.value);
    else gain = add(gain, p.value);
    await tx.query(`UPDATE inventory.stock_adjustment_line SET unit_cost = $3::numeric WHERE adjustment_id = $1 AND line_no = $2`, [id, p.idx + 1, p.unitCost]);
  }
  const lines: { accountCode: string; debit?: string; credit?: string; branchId: string }[] = [];
  const expense = x.reason_code === 'DAMAGE' ? WRITEOFF_EXPENSE : ADJUSTMENT_EXPENSE;
  if (loss > 0n)
    lines.push(
      { accountCode: expense, debit: toFixed(loss, 4), branchId: x.branch_id },
      { accountCode: INVENTORY, credit: toFixed(loss, 4), branchId: x.branch_id },
    );
  if (gain > 0n)
    lines.push(
      { accountCode: INVENTORY, debit: toFixed(gain, 4), branchId: x.branch_id },
      { accountCode: ADJUSTMENT_EXPENSE, credit: toFixed(gain, 4), branchId: x.branch_id },
    );
  let journalId: string | null = null;
  if (lines.length > 0)
    journalId = (await postJournal(tx, { journalDate: date, sourceType: 'stock_adjustment', sourceId: id, purpose: 'STOCK_ADJUSTMENT', lines })).journalId;
  await tx.query(
    `UPDATE inventory.stock_adjustment SET status = 'APPROVED', decided_by = $2, decided_at = now(), total_value = $3::numeric, journal_id = $4, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, toFixed(total, 4), journalId],
  );
  await audit(tx, 'inventory.adjustment.approve', 'inventory.stock_adjustment', id, { number: x.number, totalValue: toFixed(total, 4), reason: x.reason_code });
  await emit(tx, 'StockAdjustment', id, 'AdjustmentApproved', { adjustmentId: id, branchId: x.branch_id });
  await refreshLowStock(tx, { skuIds: priced.map((p) => p.line.skuId), branchIds: [x.branch_id] });
  return getAdjustment(tx, a, id);
}

export async function rejectAdjustment(tx: Tx, a: StockAccess, id: string, note: unknown): Promise<AdjustmentView> {
  const x = await load(tx, a, id, true);
  if (typeof note !== 'string' || note.trim().length < 3 || note.trim().length > 500)
    throw invalid([{ field: 'note', message: 'a reason of 3-500 characters is required' }]);
  if (x.status === 'REJECTED' && x.decided_by === tx.ctx.actorId) return getAdjustment(tx, a, id);
  if (x.status !== 'SUBMITTED') throw new DomainError('INVALID_TRANSITION', `adjustment is ${x.status}; only a submitted adjustment can be rejected`);
  if (x.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the creator cannot decide their own adjustment');
  await tx.query(
    `UPDATE inventory.stock_adjustment SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, note.trim()],
  );
  await audit(tx, 'inventory.adjustment.reject', 'inventory.stock_adjustment', id, { number: x.number });
  return getAdjustment(tx, a, id);
}

export async function cancelAdjustment(tx: Tx, a: StockAccess, id: string): Promise<AdjustmentView> {
  const x = await load(tx, a, id, true);
  if (x.created_by !== tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'only the creator can cancel the adjustment');
  if (x.status === 'CANCELLED') return getAdjustment(tx, a, id);
  if (!['DRAFT', 'SUBMITTED'].includes(x.status)) throw new DomainError('INVALID_TRANSITION', `adjustment is ${x.status}; it can no longer be cancelled`);
  await tx.query(`UPDATE inventory.stock_adjustment SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'inventory.adjustment.cancel', 'inventory.stock_adjustment', id, { number: x.number });
  return getAdjustment(tx, a, id);
}
