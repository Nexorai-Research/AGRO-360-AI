import { DomainError, UUID_RE, add, cmp, dec, mul, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, assertWarehousesUsable, financialYearLabelFor, getSetting } from '#org';
import { ensureAccount, postJournal } from '#finance';
import { Reader, invalid } from '../domain/inventory.ts';
import { WRITEOFF_EXPENSE } from './adjustments.ts';
import { INVENTORY_ACCOUNT } from './opening.ts';
import { assertInScope, audit, businessToday, emit, inScope, notFound, warehouseFacts } from './common.ts';
import type { StockAccess } from './common.ts';
import { fefoCandidates, lockStockKeys, postMovement, splitFefo } from './movements.ts';

// UC-072 inter-branch transfer, UC-087 / UC-300 goods in transit, UC-313 approval matrix.
//   DRAFT -> submit -> PENDING_APPROVAL (estimated value >= setting inventory.transfer_approval_value) | APPROVED -> approve by a DIFFERENT person
//   -> dispatch: stock leaves the source warehouse into the source branch's in-transit warehouse (FEFO batches, source average cost) -> DISPATCHED
//   -> receive at the other branch: what arrived goes to the destination warehouse; value moves between the branches through the inter-branch accounts (Dr 1610 / Cr 1200 at the sender,
//      Dr 1200 / Cr 2610 at the receiver); a shortfall stays in transit -> RECEIVED | RECEIVED_SHORT -> close the shortfall: RETURN to the source warehouse or WRITE_OFF (Dr 5020 / Cr 1200).
// The e-way bill number is only recorded: M11 builds no e-way bill because that needs a GSP provider.

export interface BranchTransferView {
  id: string;
  number: string;
  status: string;
  fromBranchId: string;
  toBranchId: string;
  fromWarehouseId: string;
  transitWarehouseId: string | null;
  toWarehouseId: string;
  estValue: string | null;
  needsApproval: boolean;
  ewayBillNo: string | null;
  vehicleNo: string | null;
  remarks: string | null;
  createdBy: string;
  decidedBy: string | null;
  decisionNote: string | null;
  dispatchedAt: string | null;
  receivedAt: string | null;
  resolution: string | null;
  lines?: { skuId: string; skuCode: string; qty: string; dispatchedQty: string; receivedQty: string; resolvedQty: string; shortQty: string }[];
}

const HEAD = `id::text, number, status, from_branch_id::text, to_branch_id::text, from_warehouse_id::text, transit_warehouse_id::text, to_warehouse_id::text, est_value::text, needs_approval,
  eway_bill_no, vehicle_no, remarks, created_by::text, decided_by::text, decision_note, dispatched_at, received_at, resolution`;

async function load(tx: Tx, a: StockAccess, id: string, side: 'from' | 'to' | 'either', lock = false): Promise<Record<string, any>> {
  if (!UUID_RE.test(id)) throw notFound('transfer');
  const r = await tx.query(`SELECT ${HEAD}, created_at FROM inventory.branch_transfer WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
  const x = r.rows[0];
  const ok =
    x &&
    (side === 'from'
      ? inScope(a.scope, x.from_branch_id)
      : side === 'to'
        ? inScope(a.scope, x.to_branch_id)
        : inScope(a.scope, x.from_branch_id) || inScope(a.scope, x.to_branch_id));
  if (!ok) throw notFound('transfer');
  return x;
}

export async function getBranchTransfer(tx: Tx, a: StockAccess, id: string): Promise<BranchTransferView> {
  const x = await load(tx, a, id, 'either');
  const l = await tx.query(
    `SELECT l.sku_id::text, s.code, l.qty::text,
            coalesce(sum(sl.qty), 0)::text AS dispatched, coalesce(sum(sl.received_qty), 0)::text AS received, coalesce(sum(sl.resolved_qty), 0)::text AS resolved
       FROM inventory.branch_transfer_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id
       LEFT JOIN inventory.branch_transfer_slice sl ON sl.tenant_id = l.tenant_id AND sl.transfer_id = l.transfer_id AND sl.sku_id = l.sku_id
      WHERE l.transfer_id = $1 GROUP BY l.sku_id, s.code, l.qty ORDER BY s.code`,
    [id],
  );
  return {
    id: x.id,
    number: x.number,
    status: x.status,
    fromBranchId: x.from_branch_id,
    toBranchId: x.to_branch_id,
    fromWarehouseId: x.from_warehouse_id,
    transitWarehouseId: x.transit_warehouse_id ?? null,
    toWarehouseId: x.to_warehouse_id,
    estValue: a.canSeeValue ? x.est_value : null,
    needsApproval: x.needs_approval,
    ewayBillNo: x.eway_bill_no ?? null,
    vehicleNo: x.vehicle_no ?? null,
    remarks: x.remarks ?? null,
    createdBy: x.created_by,
    decidedBy: x.decided_by ?? null,
    decisionNote: x.decision_note ?? null,
    dispatchedAt: x.dispatched_at ? (x.dispatched_at as Date).toISOString() : null,
    receivedAt: x.received_at ? (x.received_at as Date).toISOString() : null,
    resolution: x.resolution ?? null,
    lines: l.rows.map((r) => ({
      skuId: r.sku_id,
      skuCode: r.code,
      qty: r.qty,
      dispatchedQty: r.dispatched,
      receivedQty: r.received,
      resolvedQty: r.resolved,
      shortQty: toFixed(sub(sub(dec(r.dispatched), dec(r.received)), dec(r.resolved)), 6),
    })),
  };
}

export async function listBranchTransfers(
  tx: Tx,
  a: StockAccess,
  f: { status?: string | undefined; direction?: string | undefined },
): Promise<BranchTransferView[]> {
  if (f.status !== undefined && !/^[A-Z_]{3,20}$/.test(f.status)) throw invalid([{ field: 'status', message: 'is not a valid status' }]);
  if (f.direction !== undefined && !['OUT', 'IN'].includes(f.direction)) throw invalid([{ field: 'direction', message: 'must be OUT or IN' }]);
  const scope = a.scope.length > 0 ? [...a.scope] : null;
  const r = await tx.query<{ id: string }>(
    `SELECT id::text FROM inventory.branch_transfer
      WHERE ($1::uuid[] IS NULL OR from_branch_id = ANY($1) OR to_branch_id = ANY($1)) AND ($2::text IS NULL OR status = $2)
        AND ($3::text IS NULL OR ($3 = 'OUT' AND ($1::uuid[] IS NULL OR from_branch_id = ANY($1))) OR ($3 = 'IN' AND ($1::uuid[] IS NULL OR to_branch_id = ANY($1))))
      ORDER BY created_at DESC, id DESC LIMIT 200`,
    [scope, f.status ?? null, f.direction ?? null],
  );
  const out: BranchTransferView[] = [];
  for (const x of r.rows) out.push(await getBranchTransfer(tx, a, x.id));
  return out;
}

/** UC-087: goods dispatched to a branch and not yet received, per product (the stock inquiry shows the same figure per row). */
export async function inTransitReport(
  tx: Tx,
  a: StockAccess,
  f: { toBranchId?: string | undefined } = {},
): Promise<
  { transferId: string; number: string; fromBranchId: string; toBranchId: string; skuId: string; skuCode: string; qty: string; dispatchedAt: string | null }[]
> {
  if (f.toBranchId !== undefined && !UUID_RE.test(f.toBranchId)) throw invalid([{ field: 'toBranchId', message: 'must be an id' }]);
  const r = await tx.query(
    `SELECT t.id::text, t.number, t.from_branch_id::text, t.to_branch_id::text, sl.sku_id::text, s.code, sum(sl.qty - sl.received_qty - sl.resolved_qty)::text AS qty, t.dispatched_at
       FROM inventory.branch_transfer t JOIN inventory.branch_transfer_slice sl ON sl.tenant_id = t.tenant_id AND sl.transfer_id = t.id
       JOIN catalogue.sku s ON s.tenant_id = sl.tenant_id AND s.id = sl.sku_id
      WHERE t.status = 'DISPATCHED' AND ($1::uuid IS NULL OR t.to_branch_id = $1)
        AND ($2::uuid[] IS NULL OR t.from_branch_id = ANY($2) OR t.to_branch_id = ANY($2))
      GROUP BY t.id, t.number, t.from_branch_id, t.to_branch_id, sl.sku_id, s.code, t.dispatched_at ORDER BY t.dispatched_at, s.code`,
    [f.toBranchId ?? null, a.scope.length > 0 ? [...a.scope] : null],
  );
  return r.rows.map((x) => ({
    transferId: x.id,
    number: x.number,
    fromBranchId: x.from_branch_id,
    toBranchId: x.to_branch_id,
    skuId: x.sku_id,
    skuCode: x.code,
    qty: x.qty,
    dispatchedAt: x.dispatched_at ? (x.dispatched_at as Date).toISOString() : null,
  }));
}

function parseLines(r: Reader): { skuId: string; qty: string }[] {
  const lines: { skuId: string; qty: string }[] = [];
  const seen = new Set<string>();
  r.array('lines', 1, 200).forEach((raw, i) => {
    const l = new Reader(raw, ['skuId', 'qty'], `lines[${i}]`);
    const skuId = l.uuid('skuId');
    const qty = l.qty('qty');
    r.errs.push(...l.errs);
    if (skuId && qty) {
      if (seen.has(skuId)) r.fail(`lines[${i}].skuId`, 'the product appears twice');
      seen.add(skuId);
      lines.push({ skuId, qty });
    }
  });
  return lines;
}

export async function createBranchTransfer(tx: Tx, a: StockAccess, body: unknown): Promise<BranchTransferView> {
  const r = new Reader(body, ['fromWarehouseId', 'toWarehouseId', 'ewayBillNo', 'vehicleNo', 'remarks', 'lines']);
  const fromId = r.uuid('fromWarehouseId');
  const toId = r.uuid('toWarehouseId');
  const eway = r.text('ewayBillNo', 6, 20, true);
  const vehicle = r.text('vehicleNo', 3, 20, true);
  const remarks = r.text('remarks', 1, 500, true);
  const lines = parseLines(r);
  if (r.errs.length) throw invalid(r.errs);
  const facts = await warehouseFacts(tx, [fromId!, toId!]);
  const from = facts.get(fromId!)!;
  const to = facts.get(toId!)!;
  assertInScope(a.scope, from.branchId);
  if (from.branchId === to.branchId) throw invalid([{ field: 'toWarehouseId', message: 'is in the same branch; use a warehouse transfer (UC-071)' }]);
  for (const [f, k] of [
    ['fromWarehouseId', from.kind],
    ['toWarehouseId', to.kind],
  ] as const)
    if (['IN_TRANSIT', 'DAMAGED', 'QUARANTINE', 'VENDOR_RETURN', 'TRANSIT_LOSS', 'RETURNABLE'].includes(k))
      throw invalid([{ field: f, message: `a ${k.toLowerCase()} warehouse cannot be a transfer end` }]);
  await assertWarehousesUsable(tx, [from.id, to.id], { sellable: false });
  let est = 0n;
  for (const [i, l] of lines.entries()) {
    const s = await tx.query<{ avail: string; cost: string }>(
      `SELECT coalesce(sum(on_hand - reserved), 0)::text AS avail, round(coalesce(sum(on_hand * avg_cost) / nullif(sum(on_hand), 0), 0), 6)::text AS cost
         FROM inventory.stock_balance WHERE warehouse_id = $1 AND sku_id = $2`,
      [from.id, l.skuId],
    );
    const sku = await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [l.skuId]);
    if (!sku.rows[0]) throw invalid([{ field: `lines[${i}].skuId`, message: 'product not found' }]);
    if (cmp(dec(l.qty), dec(s.rows[0]!.avail)) > 0)
      throw new DomainError('STOCK_INSUFFICIENT', `line ${i + 1}: requested ${l.qty}, available ${s.rows[0]!.avail}`, {
        line: i,
        requested: l.qty,
        available: s.rows[0]!.avail,
      });
    est = add(est, mul(dec(l.qty), dec(s.rows[0]!.cost)));
  }
  const date = await businessToday(tx);
  const fy = await financialYearLabelFor(tx, date);
  if (!fy) throw new DomainError('NO_FINANCIAL_YEAR', `no financial year covers ${date}`);
  const number = await allocateNumber(tx, { branchId: from.branchId, docType: 'TRANSFER', fy });
  const id = uuidv7();
  await tx.query(
    `INSERT INTO inventory.branch_transfer (tenant_id, id, number, from_branch_id, to_branch_id, from_warehouse_id, to_warehouse_id, est_value, eway_bill_no, vehicle_no, remarks, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric, $8, $9, $10, $11)`,
    [id, number, from.branchId, to.branchId, from.id, to.id, toFixed(est, 4), eway ?? null, vehicle ?? null, remarks ?? null, tx.ctx.actorId],
  );
  for (const l of lines)
    await tx.query(
      `INSERT INTO inventory.branch_transfer_line (tenant_id, id, transfer_id, sku_id, qty) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric)`,
      [uuidv7(), id, l.skuId, l.qty],
    );
  await audit(tx, 'inventory.btransfer.create', 'inventory.branch_transfer', id, { number, lines: lines.length });
  return getBranchTransfer(tx, a, id);
}

export async function submitBranchTransfer(tx: Tx, a: StockAccess, id: string): Promise<BranchTransferView> {
  const x = await load(tx, a, id, 'from', true);
  if (x.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `transfer is ${x.status}; only a draft can be submitted`);
  if (x.created_by !== tx.ctx.actorId) throw new DomainError('FORBIDDEN', 'only the person who raised the transfer can submit it');
  const threshold = await getSetting<number>(tx, 'inventory.transfer_approval_value');
  const needs = cmp(dec(x.est_value), dec(String(threshold))) >= 0; // threshold 0: every transfer is approved by a second person
  await tx.query(`UPDATE inventory.branch_transfer SET status = $2, needs_approval = $3, version = version + 1 WHERE id = $1`, [
    id,
    needs ? 'PENDING_APPROVAL' : 'APPROVED',
    needs,
  ]);
  await audit(tx, 'inventory.btransfer.submit', 'inventory.branch_transfer', id, { number: x.number, needsApproval: needs, threshold });
  return getBranchTransfer(tx, a, id);
}

export async function approveBranchTransfer(tx: Tx, a: StockAccess & { approverLimit: string | null }, id: string): Promise<BranchTransferView> {
  const x = await load(tx, a, id, 'from', true);
  if (x.status === 'APPROVED' && x.decided_by === tx.ctx.actorId) return getBranchTransfer(tx, a, id);
  if (x.status !== 'PENDING_APPROVAL') throw new DomainError('INVALID_TRANSITION', `transfer is ${x.status}; only a pending transfer can be approved`);
  if (x.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the person who raised the transfer cannot approve it');
  if (a.approverLimit !== null && cmp(dec(x.est_value), dec(a.approverLimit)) > 0)
    throw new DomainError('APPROVAL_LIMIT_EXCEEDED', 'the transfer value is above your approval limit', { limit: a.approverLimit, value: x.est_value });
  await tx.query(`UPDATE inventory.branch_transfer SET status = 'APPROVED', decided_by = $2, decided_at = now(), version = version + 1 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
  ]);
  await audit(tx, 'inventory.btransfer.approve', 'inventory.branch_transfer', id, { number: x.number });
  return getBranchTransfer(tx, a, id);
}

export async function rejectBranchTransfer(tx: Tx, a: StockAccess, id: string, note: unknown): Promise<BranchTransferView> {
  const x = await load(tx, a, id, 'from', true);
  if (typeof note !== 'string' || note.trim().length < 3 || note.trim().length > 500)
    throw invalid([{ field: 'note', message: 'a reason of 3-500 characters is required' }]);
  if (x.status !== 'PENDING_APPROVAL') throw new DomainError('INVALID_TRANSITION', `transfer is ${x.status}; only a pending transfer can be rejected`);
  if (x.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the person who raised the transfer cannot decide it');
  await tx.query(
    `UPDATE inventory.branch_transfer SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, note.trim()],
  );
  await audit(tx, 'inventory.btransfer.reject', 'inventory.branch_transfer', id, { number: x.number });
  return getBranchTransfer(tx, a, id);
}

export async function cancelBranchTransfer(tx: Tx, a: StockAccess, id: string): Promise<BranchTransferView> {
  const x = await load(tx, a, id, 'from', true);
  if (x.status === 'CANCELLED') return getBranchTransfer(tx, a, id);
  if (!['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(x.status))
    throw new DomainError('INVALID_TRANSITION', `transfer is ${x.status}; it can no longer be cancelled`);
  await tx.query(`UPDATE inventory.branch_transfer SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'inventory.btransfer.cancel', 'inventory.branch_transfer', id, { number: x.number });
  return getBranchTransfer(tx, a, id);
}

async function transitWarehouse(tx: Tx, branchId: string): Promise<string> {
  const r = await tx.query<{ id: string }>(
    `SELECT id::text FROM org.warehouse WHERE branch_id = $1 AND kind = 'IN_TRANSIT' AND status = 'ACTIVE' ORDER BY code`,
    [branchId],
  );
  if (r.rows.length !== 1)
    throw new DomainError(
      'IN_TRANSIT_WAREHOUSE_REQUIRED',
      r.rows.length === 0
        ? 'the sending branch has no active in-transit warehouse; create one in Settings'
        : 'the sending branch has several in-transit warehouses; keep one active',
      { count: r.rows.length },
    );
  return r.rows[0]!.id;
}

/** Dispatch: stock leaves the source warehouse for the in-transit warehouse in this transaction. Batches are chosen FEFO; cost is the source average cost. */
export async function dispatchBranchTransfer(tx: Tx, a: StockAccess, id: string, body: unknown = {}): Promise<BranchTransferView> {
  const r = new Reader(body ?? {}, ['ewayBillNo', 'vehicleNo']);
  const eway = r.text('ewayBillNo', 6, 20, true);
  const vehicle = r.text('vehicleNo', 3, 20, true);
  if (r.errs.length) throw invalid(r.errs);
  const x = await load(tx, a, id, 'from', true);
  if (x.status === 'DISPATCHED') return getBranchTransfer(tx, a, id);
  if (x.status !== 'APPROVED') throw new DomainError('INVALID_TRANSITION', `transfer is ${x.status}; only an approved transfer can be dispatched`);
  const transit = await transitWarehouse(tx, x.from_branch_id);
  await assertWarehousesUsable(tx, [x.from_warehouse_id, x.to_warehouse_id], { sellable: false });
  const date = await businessToday(tx);
  const lines = await tx.query<{ sku_id: string; qty: string }>(
    `SELECT sku_id::text, qty::text FROM inventory.branch_transfer_line WHERE transfer_id = $1 ORDER BY sku_id`,
    [id],
  );
  const slices: { skuId: string; batchId: string; qty: string }[] = [];
  for (const l of lines.rows) {
    const cands = await fefoCandidates(tx, { warehouseId: x.from_warehouse_id, skuId: l.sku_id, asOf: date, lock: false });
    for (const s of splitFefo(cands, l.qty, l.sku_id)) slices.push({ skuId: l.sku_id, batchId: s.batchId, qty: s.qty });
  }
  await lockStockKeys(tx, slices);
  for (const s of slices.sort((p, q) => (p.skuId + p.batchId).localeCompare(q.skuId + q.batchId))) {
    const sliceId = uuidv7();
    const common = {
      skuId: s.skuId,
      batchId: s.batchId,
      qty: s.qty,
      sourceType: 'branch_transfer_out',
      sourceId: id,
      sourceLineId: sliceId,
      businessDate: date,
      reasonCode: 'BRANCH_TRANSFER',
    };
    const out = await postMovement(tx, { ...common, warehouseId: x.from_warehouse_id, type: 'TRANSFER_OUT', direction: 'OUT' });
    await postMovement(tx, { ...common, warehouseId: transit, type: 'TRANSFER_IN', direction: 'IN', unitCost: out.unitCost });
    await tx.query(
      `INSERT INTO inventory.branch_transfer_slice (tenant_id, id, transfer_id, sku_id, batch_id, qty, unit_cost) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::numeric, $6::numeric)`,
      [sliceId, id, s.skuId, s.batchId, s.qty, out.unitCost],
    );
  }
  await tx.query(
    `UPDATE inventory.branch_transfer SET status = 'DISPATCHED', transit_warehouse_id = $2, dispatched_by = $3, dispatched_at = now(),
            eway_bill_no = coalesce($4, eway_bill_no), vehicle_no = coalesce($5, vehicle_no), version = version + 1 WHERE id = $1`,
    [id, transit, tx.ctx.actorId, eway ?? null, vehicle ?? null],
  );
  await audit(tx, 'inventory.btransfer.dispatch', 'inventory.branch_transfer', id, { number: x.number, slices: slices.length });
  await emit(tx, 'BranchTransfer', id, 'TransferDispatched', { transferId: id, fromBranchId: x.from_branch_id, toBranchId: x.to_branch_id });
  return getBranchTransfer(tx, a, id);
}

/** Receipt by the receiving branch: per product the quantity that arrived (0 when none). Anything less than dispatched is a shortfall that stays in transit until closed. */
export async function receiveBranchTransfer(tx: Tx, a: StockAccess, id: string, body: unknown): Promise<BranchTransferView> {
  const r = new Reader(body, ['lines', 'remarks']);
  const rem = r.text('remarks', 1, 500, true);
  const recv = new Map<string, string>();
  r.array('lines', 1, 200).forEach((raw, i) => {
    const l = new Reader(raw, ['skuId', 'qty'], `lines[${i}]`);
    const skuId = l.uuid('skuId');
    const qv = l.body.qty;
    if (typeof qv !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(qv)) l.fail('qty', 'must be a quantity of 0 or more, written as text');
    r.errs.push(...l.errs);
    if (skuId && typeof qv === 'string') {
      if (recv.has(skuId)) r.fail(`lines[${i}].skuId`, 'the product appears twice');
      recv.set(skuId, qv);
    }
  });
  if (r.errs.length) throw invalid(r.errs);
  const x = await load(tx, a, id, 'to', true);
  if (['RECEIVED', 'RECEIVED_SHORT', 'CLOSED'].includes(x.status)) return getBranchTransfer(tx, a, id);
  if (x.status !== 'DISPATCHED') throw new DomainError('INVALID_TRANSITION', `transfer is ${x.status}; only a dispatched transfer can be received`);
  await assertWarehousesUsable(tx, [x.to_warehouse_id], { sellable: false });
  const date = await businessToday(tx);
  const sl = await tx.query<{ id: string; sku_id: string; batch_id: string; qty: string; unit_cost: string }>(
    `SELECT sl.id::text, sl.sku_id::text, sl.batch_id::text, sl.qty::text, sl.unit_cost::text FROM inventory.branch_transfer_slice sl
       LEFT JOIN inventory.batch b ON b.tenant_id = sl.tenant_id AND b.id = sl.batch_id WHERE sl.transfer_id = $1 ORDER BY sl.sku_id, b.expiry_date NULLS LAST, sl.batch_id`,
    [id],
  );
  const dispatched = new Map<string, bigint>();
  for (const s of sl.rows) dispatched.set(s.sku_id, add(dispatched.get(s.sku_id) ?? 0n, dec(s.qty)));
  for (const [sku, q] of recv) {
    if (!dispatched.has(sku)) throw invalid([{ field: 'lines', message: 'a product that was not dispatched cannot be received' }]);
    if (cmp(dec(q), dispatched.get(sku)!) > 0)
      throw new DomainError('RECEIVED_MORE_THAN_DISPATCHED', `received ${q} of a product but only ${toFixed(dispatched.get(sku)!, 6)} was dispatched`, {
        skuId: sku,
      });
  }
  await lockStockKeys(
    tx,
    sl.rows.map((s) => ({ skuId: s.sku_id, batchId: s.batch_id })),
  );
  let value = 0n;
  let short = false;
  const left = new Map(recv);
  for (const s of sl.rows) {
    const want = dec(left.get(s.sku_id) ?? '0');
    const take = cmp(want, dec(s.qty)) < 0 ? want : dec(s.qty);
    left.set(s.sku_id, toFixed(sub(want, take), 6));
    if (cmp(take, dec(s.qty)) < 0) short = true;
    if (take <= 0n) continue;
    const common = {
      skuId: s.sku_id,
      batchId: s.batch_id,
      qty: toFixed(take, 6),
      sourceType: 'branch_transfer_in',
      sourceId: id,
      sourceLineId: s.id,
      businessDate: date,
      reasonCode: 'BRANCH_TRANSFER',
    };
    const out = await postMovement(tx, { ...common, warehouseId: x.transit_warehouse_id, type: 'TRANSFER_OUT', direction: 'OUT' });
    await postMovement(tx, { ...common, warehouseId: x.to_warehouse_id, type: 'TRANSFER_IN', direction: 'IN', unitCost: out.unitCost });
    value = add(value, mul(take, dec(out.unitCost)));
    await tx.query(`UPDATE inventory.branch_transfer_slice SET received_qty = $2::numeric WHERE id = $1`, [s.id, toFixed(take, 6)]);
  }
  if (value > 0n) {
    const inv = await ensureAccount(tx, INVENTORY_ACCOUNT);
    const ibr = await ensureAccount(tx, '1610');
    const ibp = await ensureAccount(tx, '2610');
    const v = toFixed(value, 4);
    await postJournal(tx, {
      journalDate: date,
      sourceType: 'branch_transfer',
      sourceId: id,
      purpose: 'BRANCH_TRANSFER_RECEIPT',
      narration: `Inter-branch transfer ${x.number}`,
      lines: [
        { accountId: ibr, debit: v, branchId: x.from_branch_id },
        { accountId: inv, credit: v, branchId: x.from_branch_id },
        { accountId: inv, debit: v, branchId: x.to_branch_id },
        { accountId: ibp, credit: v, branchId: x.to_branch_id },
      ],
    });
  }
  await tx.query(
    `UPDATE inventory.branch_transfer SET status = $2, received_by = $3, received_at = now(), remarks = coalesce($4, remarks), version = version + 1 WHERE id = $1`,
    [id, short ? 'RECEIVED_SHORT' : 'RECEIVED', tx.ctx.actorId, rem ?? null],
  );
  await audit(tx, 'inventory.btransfer.receive', 'inventory.branch_transfer', id, { number: x.number, short, value: toFixed(value, 4) });
  await emit(tx, 'BranchTransfer', id, short ? 'TransferReceivedShort' : 'TransferReceived', { transferId: id, toBranchId: x.to_branch_id });
  return getBranchTransfer(tx, a, id);
}

/** Closes a shortfall: RETURN brings it back to the source warehouse (no accounting entry, the value never left the sender's books); WRITE_OFF is a loss at the sender (Dr 5020 / Cr 1200) and needs a reason and a different person from the dispatcher. */
export async function resolveBranchShortage(tx: Tx, a: StockAccess, id: string, body: unknown): Promise<BranchTransferView> {
  const r = new Reader(body, ['resolution', 'note']);
  const resolution = r.oneOf('resolution', ['RETURN', 'WRITE_OFF'] as const);
  const note = r.text('note', 3, 500, true);
  if (resolution === 'WRITE_OFF' && !note) r.fail('note', 'a reason is required to write off the shortfall');
  if (r.errs.length) throw invalid(r.errs);
  const x = await load(tx, a, id, 'from', true);
  if (x.status === 'CLOSED') return getBranchTransfer(tx, a, id);
  if (x.status !== 'RECEIVED_SHORT')
    throw new DomainError('INVALID_TRANSITION', `transfer is ${x.status}; only a transfer received short has a shortfall to close`);
  const disp = await tx.query<{ dispatched_by: string }>(`SELECT dispatched_by::text FROM inventory.branch_transfer WHERE id = $1`, [id]);
  if (resolution === 'WRITE_OFF' && disp.rows[0]!.dispatched_by === tx.ctx.actorId)
    throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the person who dispatched the goods cannot write off their shortfall');
  const date = await businessToday(tx);
  const sl = await tx.query<{ id: string; sku_id: string; batch_id: string; short: string }>(
    `SELECT id::text, sku_id::text, batch_id::text, (qty - received_qty - resolved_qty)::text AS short FROM inventory.branch_transfer_slice WHERE transfer_id = $1 AND qty - received_qty - resolved_qty > 0`,
    [id],
  );
  let value = 0n;
  for (const s of sl.rows) {
    const common = {
      skuId: s.sku_id,
      batchId: s.batch_id,
      qty: s.short,
      sourceType: 'branch_transfer_short',
      sourceId: id,
      sourceLineId: s.id,
      businessDate: date,
      reasonCode: resolution === 'RETURN' ? 'BRANCH_TRANSFER_RETURN' : 'BRANCH_TRANSFER_LOSS',
    };
    if (resolution === 'RETURN') {
      const out = await postMovement(tx, { ...common, warehouseId: x.transit_warehouse_id, type: 'TRANSFER_OUT', direction: 'OUT' });
      await postMovement(tx, { ...common, warehouseId: x.from_warehouse_id, type: 'TRANSFER_IN', direction: 'IN', unitCost: out.unitCost });
    } else {
      const out = await postMovement(tx, { ...common, warehouseId: x.transit_warehouse_id, type: 'DAMAGE_WRITEOFF', direction: 'OUT' });
      value = add(value, mul(dec(s.short), dec(out.unitCost)));
    }
    await tx.query(`UPDATE inventory.branch_transfer_slice SET resolved_qty = resolved_qty + $2::numeric WHERE id = $1`, [s.id, s.short]);
  }
  if (resolution === 'WRITE_OFF' && value > 0n) {
    const v = toFixed(value, 4);
    await postJournal(tx, {
      journalDate: date,
      sourceType: 'branch_transfer_short',
      sourceId: id,
      purpose: 'BRANCH_TRANSFER_LOSS',
      narration: `Transfer ${x.number} shortfall written off`,
      lines: [
        { accountCode: WRITEOFF_EXPENSE, debit: v, branchId: x.from_branch_id },
        { accountCode: INVENTORY_ACCOUNT, credit: v, branchId: x.from_branch_id },
      ],
    });
  }
  await tx.query(
    `UPDATE inventory.branch_transfer SET status = 'CLOSED', resolution = $2, resolution_note = $3, closed_by = $4, closed_at = now(), version = version + 1 WHERE id = $1`,
    [id, resolution, note ?? null, tx.ctx.actorId],
  );
  await audit(tx, 'inventory.btransfer.close', 'inventory.branch_transfer', id, { number: x.number, resolution, value: toFixed(value, 4) });
  return getBranchTransfer(tx, a, id);
}
