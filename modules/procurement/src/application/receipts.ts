import { DomainError, ZERO_UUID, add, dec, mul, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, assertBranchActive, assertPostingDateOpen, assertWarehousesUsable, getWarehouse } from '#org';
import { computeExpiry, getTracking, toBaseQuantity } from '#catalogue';
import { ensureBatch, postMovement, refreshLowStock } from '#inventory';
import { postJournal } from '#finance';
import { RECEIVABLE_PO_STATES, parseGrn, parseReason, trimZeros } from '../domain/procurement.ts';
import type { GrnInput } from '../domain/procurement.ts';
import { assertId, assertInScope, audit, businessToday, emit, fieldError, loadSettings, notFound, scopeClause } from './common.ts';
import { requireActiveSupplier } from './suppliers.ts';

// UC-098 goods receipt, UC-099 partial receipts, UC-100 quality split, D2704. A receipt is DRAFT until posted; posting is ONE transaction: batches -> stock movements (accepted
// into the sellable warehouse, rejected / damaged into a non-sellable one) -> PO line quantities -> GRNI accrual journal -> number -> audit + outbox. Nothing is half-posted.

export interface GrnLineView {
  id: string;
  lineNo: number;
  poLineId: string | null;
  skuId: string;
  skuCode: string;
  skuName: string;
  orderedQty: string | null;
  receivedQty: string;
  acceptedQty: string;
  rejectedQty: string;
  damagedQty: string;
  freeQty: string;
  rejectReason: string | null;
  unitCost: string;
  batchNo: string | null;
  mfgDate: string | null;
  expiryDate: string | null;
  batchId: string | null;
  overReceipt: boolean;
  exceptionBy: string | null;
  billedQty: string;
}
export interface GrnView {
  id: string;
  number: string | null;
  poId: string | null;
  poNumber: string | null;
  supplierId: string;
  supplierName: string;
  branchId: string;
  warehouseId: string;
  rejectWarehouseId: string | null;
  receiptDate: string;
  challanNo: string | null;
  status: string;
  direct: boolean;
  value: string;
  notes: string | null;
  createdBy: string;
  receivedBy: string | null;
  version: number;
  lines: GrnLineView[];
}
const GCOLS = `g.id, g.number, g.po_id, po.number AS po_number, g.supplier_id, s.name AS supplier_name, g.branch_id, g.warehouse_id, g.reject_warehouse_id,
  to_char(g.receipt_date,'YYYY-MM-DD') AS receipt_date, g.challan_no, g.status, g.direct, g.value::text, g.notes, g.created_by, g.received_by, g.version`;
const GFROM = `procurement.grn g JOIN procurement.supplier s ON s.tenant_id = g.tenant_id AND s.id = g.supplier_id LEFT JOIN procurement.purchase_order po ON po.tenant_id = g.tenant_id AND po.id = g.po_id`;
const gview = (r: Record<string, unknown>): Omit<GrnView, 'lines'> => ({
  id: r.id as string,
  number: r.number as string | null,
  poId: r.po_id as string | null,
  poNumber: r.po_number as string | null,
  supplierId: r.supplier_id as string,
  supplierName: r.supplier_name as string,
  branchId: r.branch_id as string,
  warehouseId: r.warehouse_id as string,
  rejectWarehouseId: r.reject_warehouse_id as string | null,
  receiptDate: r.receipt_date as string,
  challanNo: r.challan_no as string | null,
  status: r.status as string,
  direct: r.direct as boolean,
  value: r.value as string,
  notes: r.notes as string | null,
  createdBy: r.created_by as string,
  receivedBy: r.received_by as string | null,
  version: r.version as number,
});
const LCOLS = `l.id, l.line_no, l.po_line_id, l.sku_id, k.code AS sku_code, k.name AS sku_name, l.ordered_qty::text, l.received_qty::text, l.accepted_qty::text, l.rejected_qty::text,
  l.damaged_qty::text, l.free_qty::text, l.reject_reason, l.unit_cost::text, l.batch_no, to_char(l.mfg_date,'YYYY-MM-DD') AS mfg_date, to_char(l.expiry_date,'YYYY-MM-DD') AS expiry_date,
  l.batch_id, l.over_receipt, l.exception_by,
  coalesce((SELECT sum(bl.qty) FROM procurement.purchase_bill_line bl WHERE bl.tenant_id = l.tenant_id AND bl.grn_line_id = l.id), 0)::text AS billed_qty`;
const lview = (r: Record<string, unknown>): GrnLineView => ({
  id: r.id as string,
  lineNo: r.line_no as number,
  poLineId: r.po_line_id as string | null,
  skuId: r.sku_id as string,
  skuCode: r.sku_code as string,
  skuName: r.sku_name as string,
  orderedQty: r.ordered_qty as string | null,
  receivedQty: r.received_qty as string,
  acceptedQty: r.accepted_qty as string,
  rejectedQty: r.rejected_qty as string,
  damagedQty: r.damaged_qty as string,
  freeQty: r.free_qty as string,
  rejectReason: r.reject_reason as string | null,
  unitCost: r.unit_cost as string,
  batchNo: r.batch_no as string | null,
  mfgDate: r.mfg_date as string | null,
  expiryDate: r.expiry_date as string | null,
  batchId: r.batch_id as string | null,
  overReceipt: r.over_receipt as boolean,
  exceptionBy: r.exception_by as string | null,
  billedQty: r.billed_qty as string,
});

export async function getGrn(tx: Tx, id: string, scope?: readonly string[]): Promise<GrnView> {
  assertId(id, 'goods receipt');
  const h = await tx.query(`SELECT ${GCOLS} FROM ${GFROM} WHERE g.id = $1`, [id]);
  if (!h.rows[0]) throw notFound('goods receipt');
  assertInScope(scope, h.rows[0].branch_id, 'goods receipt');
  const ls = await tx.query(
    `SELECT ${LCOLS} FROM procurement.grn_line l JOIN catalogue.sku k ON k.tenant_id = l.tenant_id AND k.id = l.sku_id WHERE l.grn_id = $1 ORDER BY l.line_no`,
    [id],
  );
  return { ...gview(h.rows[0]), lines: ls.rows.map(lview) };
}
export async function listGrns(
  tx: Tx,
  f: { status?: string; supplierId?: string; poId?: string; branchId?: string; limit?: number; scope?: readonly string[] } = {},
): Promise<Omit<GrnView, 'lines'>[]> {
  const p: unknown[] = [];
  let where = 'WHERE true' + scopeClause(f.scope, 'g.branch_id', p);
  for (const [col, v] of [
    ['g.status', f.status],
    ['g.supplier_id::text', f.supplierId],
    ['g.po_id::text', f.poId],
    ['g.branch_id::text', f.branchId],
  ] as const) {
    if (!v) continue;
    p.push(v);
    where += ` AND ${col} = $${p.length}`;
  }
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  const r = await tx.query(`SELECT ${GCOLS} FROM ${GFROM} ${where} ORDER BY g.receipt_date DESC, g.created_at DESC LIMIT $${p.length}`, p);
  return r.rows.map(gview);
}

/** A non-sellable warehouse of the branch for rejected / damaged goods (UC-100 "kept physically: Damaged warehouse"). */
async function assertRejectWarehouse(tx: Tx, id: string, branchId: string): Promise<void> {
  await assertWarehousesUsable(tx, [id], { sellable: false, branchId });
  const w = await getWarehouse(tx, id);
  if (w.sellable)
    throw fieldError(
      'rejectWarehouseId',
      'rejected or damaged goods must go to a quarantine / damaged / vendor-return warehouse, not a sellable one',
      'WAREHOUSE_SELLABLE',
    );
}

interface PoRow {
  id: string;
  status: string;
  supplier_id: string;
  branch_id: string;
  warehouse_id: string;
}
export interface DraftOptions {
  direct?: boolean;
  scope?: readonly string[];
}
/** Validates and stores a DRAFT receipt. Returns the id and the line ids in input order (direct purchase links its bill lines to them). */
export async function insertGrnDraft(tx: Tx, input: GrnInput, opts: DraftOptions = {}): Promise<{ id: string; lineIds: string[] }> {
  let po: PoRow | null = null;
  let supplierId = input.supplierId;
  let branchId = input.branchId;
  let warehouseId = input.warehouseId;
  if (input.poId) {
    const r = await tx.query<PoRow>(
      `SELECT id::text, status, supplier_id::text, branch_id::text, warehouse_id::text FROM procurement.purchase_order WHERE id = $1`,
      [input.poId],
    );
    po = r.rows[0] ?? null;
    if (!po) throw notFound('purchase order');
    if (!RECEIVABLE_PO_STATES.includes(po.status))
      throw new DomainError(
        'GRN_PO_CLOSED',
        `the purchase order is ${po.status.toLowerCase()}; goods can be received only against an approved, sent or part-received order`,
        { status: po.status },
      );
    if (input.supplierId && input.supplierId !== po.supplier_id) throw fieldError('supplierId', 'does not match the purchase order');
    supplierId = po.supplier_id;
    branchId = po.branch_id;
    warehouseId = input.warehouseId ?? po.warehouse_id;
  } else {
    const st = await loadSettings(tx);
    if (!st.allowDirectPurchase && !opts.direct) throw new DomainError('PO_REQUIRED', 'this franchise requires a purchase order for every receipt');
  }
  assertInScope(opts.scope, branchId!, 'branch');
  await assertBranchActive(tx, branchId!);
  await requireActiveSupplier(tx, supplierId!);
  await assertWarehousesUsable(tx, [warehouseId!], { sellable: true, branchId: branchId! });
  const anyReject = input.lines.some((l) => dec(l.rejectedQty) + dec(l.damagedQty) > 0n);
  if (anyReject) {
    if (!input.rejectWarehouseId) throw fieldError('rejectWarehouseId', 'is required when goods are rejected or damaged');
    await assertRejectWarehouse(tx, input.rejectWarehouseId, branchId!);
  }
  const grnId = uuidv7();
  await tx.query(
    `INSERT INTO procurement.grn (tenant_id, id, po_id, supplier_id, branch_id, warehouse_id, reject_warehouse_id, receipt_date, challan_no, direct, notes, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::date, $8, $9, $10, $11)`,
    [
      grnId,
      input.poId,
      supplierId,
      branchId,
      warehouseId,
      anyReject ? input.rejectWarehouseId : null,
      input.receiptDate,
      input.challanNo,
      opts.direct ?? false,
      input.notes,
      tx.ctx.actorId,
    ],
  );
  const lineIds: string[] = [];
  const seenPoLines = new Set<string>();
  for (const [i, l] of input.lines.entries()) {
    const f = `lines[${i}]`;
    let skuId = l.skuId;
    let unitCost = l.unitCost;
    let ordered: string | null = null;
    if (po) {
      if (!l.poLineId) throw fieldError(`${f}.poLineId`, 'is required on a receipt against a purchase order');
      if (seenPoLines.has(l.poLineId)) throw fieldError(`${f}.poLineId`, 'the order line appears twice in this receipt');
      seenPoLines.add(l.poLineId);
      const pl = await tx.query<{ sku_id: string; net_unit_cost: string; qty: string }>(
        `SELECT sku_id::text, net_unit_cost::text, qty::text FROM procurement.purchase_order_line WHERE id = $1 AND po_id = $2`,
        [l.poLineId, po.id],
      );
      if (!pl.rows[0]) throw fieldError(`${f}.poLineId`, 'is not a line of this purchase order');
      if (l.skuId && l.skuId !== pl.rows[0].sku_id)
        throw fieldError(`${f}.skuId`, 'does not match the order line (a substitution needs a revised order)', 'GRN_SUBSTITUTION');
      if (l.unitCost) throw fieldError(`${f}.unitCost`, 'is taken from the order; change the order to change the price');
      skuId = pl.rows[0].sku_id;
      unitCost = pl.rows[0].net_unit_cost;
      ordered = pl.rows[0].qty;
    } else if (l.poLineId) throw fieldError(`${f}.poLineId`, 'send a purchaseOrderId to receive against order lines');
    // quantities may be entered in another unit; the ledger always holds the base unit (UC-051)
    const conv = async (q: string): Promise<string> =>
      dec(q) === 0n || !l.uomId ? q : (await toBaseQuantity(tx, { skuId: skuId!, uomId: l.uomId, qty: trimZeros(q) })).baseQty;
    const received = await conv(l.receivedQty);
    const rejected = await conv(l.rejectedQty);
    const damaged = await conv(l.damagedQty);
    const free = await conv(l.freeQty);
    const accepted = l.acceptedQty !== null ? await conv(l.acceptedQty) : toFixed(sub(sub(dec(received), dec(rejected)), dec(damaged)), 6);
    if (add(add(dec(accepted), dec(rejected)), dec(damaged)) !== dec(received))
      throw fieldError(`${f}.receivedQty`, 'accepted + rejected + damaged must equal the received quantity', 'GRN_QUANTITY_MISMATCH');
    const lineId = uuidv7();
    lineIds.push(lineId);
    await tx.query(
      `INSERT INTO procurement.grn_line (tenant_id, id, grn_id, line_no, po_line_id, sku_id, ordered_qty, received_qty, accepted_qty, rejected_qty, damaged_qty, free_qty, reject_reason, unit_cost,
          batch_no, mfg_date, expiry_date, accepted_source_id, free_source_id, reject_source_id)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8::numeric, $9::numeric, $10::numeric, $11::numeric, $12, $13::numeric, $14, $15::date, $16::date, $17, $18, $19)`,
      [
        lineId,
        grnId,
        i + 1,
        l.poLineId,
        skuId,
        ordered,
        received,
        accepted,
        rejected,
        damaged,
        free,
        l.rejectReason,
        unitCost,
        l.batchNo,
        l.mfgDate,
        l.expiryDate,
        uuidv7(),
        uuidv7(),
        uuidv7(),
      ],
    );
  }
  return { id: grnId, lineIds };
}

export async function createGrn(tx: Tx, body: unknown, scope?: readonly string[]): Promise<GrnView> {
  const input = parseGrn(body);
  const { id } = await insertGrnDraft(tx, input, scope ? { scope } : {});
  await audit(tx, 'procurement.grn.create', 'procurement.grn', id, { poId: input.poId, lines: input.lines.length });
  return getGrn(tx, id, scope);
}
export async function cancelGrn(tx: Tx, id: string, scope?: readonly string[]): Promise<GrnView> {
  const g = await lockGrn(tx, id, scope);
  if (g.status !== 'DRAFT') throw new DomainError('GRN_INVALID_STATE', `a ${g.status} receipt cannot be cancelled`);
  await tx.query(`UPDATE procurement.grn SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'procurement.grn.cancel', 'procurement.grn', id);
  return getGrn(tx, id, scope);
}

interface GrnRow {
  id: string;
  status: string;
  po_id: string | null;
  supplier_id: string;
  branch_id: string;
  warehouse_id: string;
  reject_warehouse_id: string | null;
  receipt_date: string;
  created_by: string;
  direct: boolean;
}
async function lockGrn(tx: Tx, id: string, scope?: readonly string[]): Promise<GrnRow> {
  assertId(id, 'goods receipt');
  const r = await tx.query<GrnRow>(
    `SELECT id::text, status, po_id::text, supplier_id::text, branch_id::text, warehouse_id::text, reject_warehouse_id::text, to_char(receipt_date,'YYYY-MM-DD') AS receipt_date, created_by::text, direct
       FROM procurement.grn WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!r.rows[0]) throw notFound('goods receipt');
  assertInScope(scope, r.rows[0].branch_id, 'goods receipt');
  return r.rows[0];
}

interface OverLine {
  lineId: string;
  lineNo: number;
  pending: string;
  accepted: string;
  allowed: string;
}
/** D2704 section 6: accepted quantity beyond what is still open on the order plus the franchise's tolerance is an over-receipt. */
async function overReceipts(tx: Tx, grnId: string): Promise<OverLine[]> {
  const st = await loadSettings(tx);
  const r = await tx.query<{ id: string; line_no: number; accepted: string; qty: string; received: string; closed: string }>(
    `SELECT l.id::text, l.line_no, l.accepted_qty::text AS accepted, pl.qty::text, pl.received_qty::text AS received, pl.closed_qty::text AS closed
       FROM procurement.grn_line l JOIN procurement.purchase_order_line pl ON pl.tenant_id = l.tenant_id AND pl.id = l.po_line_id WHERE l.grn_id = $1 ORDER BY l.line_no FOR UPDATE OF pl`,
    [grnId],
  );
  const out: OverLine[] = [];
  for (const x of r.rows) {
    const pending = sub(sub(dec(x.qty), dec(x.received)), dec(x.closed));
    const allowed = add(pending > 0n ? pending : 0n, mul(dec(x.qty), mul(dec(st.receiptTolerancePct), dec('0.01'))));
    if (dec(x.accepted) > allowed)
      out.push({ lineId: x.id, lineNo: x.line_no, pending: toFixed(pending, 6), accepted: x.accepted, allowed: toFixed(allowed, 6) });
  }
  return out;
}

/** D2704 section 6: a DIFFERENT user (grn.approve_exception) accepts the over-receipt; the receiver cannot approve their own exception. */
export async function approveGrnException(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<GrnView> {
  const note = parseReason(body);
  const g = await lockGrn(tx, id, scope);
  if (g.status !== 'DRAFT') throw new DomainError('GRN_INVALID_STATE', `a ${g.status} receipt cannot take an exception`);
  if (tx.ctx.actorId === g.created_by) throw new DomainError('GRN_SELF_APPROVAL', 'the person who recorded the receipt cannot approve its over-receipt');
  const over = await overReceipts(tx, id);
  if (!over.length) throw new DomainError('GRN_NO_EXCEPTION', 'no line of this receipt exceeds the order plus tolerance');
  await tx.query(`UPDATE procurement.grn_line SET over_receipt = true, exception_by = $2, exception_note = $3 WHERE grn_id = $1 AND id = ANY($4::uuid[])`, [
    id,
    tx.ctx.actorId,
    note,
    over.map((o) => o.lineId),
  ]);
  await audit(tx, 'procurement.grn.exception', 'procurement.grn', id, { lines: over.map((o) => o.lineNo), note });
  return getGrn(tx, id, scope);
}

/** Post the receipt (UC-098). Atomic and idempotent at the API: a replay returns the first result and posts nothing twice (the movement ledger also refuses a repeated source line). */
export async function receiveGrn(tx: Tx, id: string, scope?: readonly string[], opts: { skipExceptions?: boolean } = {}): Promise<GrnView> {
  const g = await lockGrn(tx, id, scope);
  if (g.status !== 'DRAFT') throw new DomainError('GRN_INVALID_STATE', `a ${g.status} receipt cannot be posted`);
  await requireActiveSupplier(tx, g.supplier_id);
  const period = await assertPostingDateOpen(tx, g.receipt_date);
  await assertWarehousesUsable(tx, [g.warehouse_id], { sellable: true, branchId: g.branch_id });
  if (g.reject_warehouse_id) await assertRejectWarehouse(tx, g.reject_warehouse_id, g.branch_id);
  if (g.po_id) {
    const po = await tx.query<{ status: string }>(`SELECT status FROM procurement.purchase_order WHERE id = $1 FOR UPDATE`, [g.po_id]);
    if (!RECEIVABLE_PO_STATES.includes(po.rows[0]!.status)) throw new DomainError('GRN_PO_CLOSED', `the purchase order is ${po.rows[0]!.status.toLowerCase()}`);
    if (!opts.skipExceptions) {
      const over = await overReceipts(tx, id);
      const approved = await tx.query<{ id: string }>(`SELECT id::text FROM procurement.grn_line WHERE grn_id = $1 AND exception_by IS NOT NULL`, [id]);
      const ok = new Set(approved.rows.map((x) => x.id));
      const open = over.filter((o) => !ok.has(o.lineId));
      if (open.length)
        throw new DomainError('GRN_OVER_RECEIPT', `receiving more than ordered plus tolerance needs approval (line ${open.map((o) => o.lineNo).join(', ')})`, {
          lines: open,
        });
      const ex = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM procurement.grn_line WHERE grn_id = $1 AND exception_by = $2`, [
        id,
        tx.ctx.actorId,
      ]);
      if (Number(ex.rows[0]!.n) > 0) throw new DomainError('GRN_SELF_APPROVAL', 'the receiver cannot be the person who approved the over-receipt');
    }
  }
  const lines = await tx.query<{
    id: string;
    line_no: number;
    po_line_id: string | null;
    sku_id: string;
    accepted_qty: string;
    rejected_qty: string;
    damaged_qty: string;
    free_qty: string;
    unit_cost: string;
    batch_no: string | null;
    mfg_date: string | null;
    expiry_date: string | null;
    accepted_source_id: string;
    free_source_id: string;
    reject_source_id: string;
  }>(
    `SELECT id::text, line_no, po_line_id::text, sku_id::text, accepted_qty::text, rejected_qty::text, damaged_qty::text, free_qty::text, unit_cost::text, batch_no,
            to_char(mfg_date,'YYYY-MM-DD') AS mfg_date, to_char(expiry_date,'YYYY-MM-DD') AS expiry_date, accepted_source_id::text, free_source_id::text, reject_source_id::text
       FROM procurement.grn_line WHERE grn_id = $1 ORDER BY sku_id, line_no`,
    [id],
  );
  let value = 0n;
  for (const l of lines.rows) {
    const trk = await getTracking(tx, l.sku_id);
    if (trk.status !== 'ACTIVE' || !trk.purchasable)
      throw new DomainError(
        'PRODUCT_INACTIVE',
        `line ${l.line_no}: product ${trk.code} cannot be purchased (${trk.status.toLowerCase()}${trk.purchasable ? '' : ', not purchasable'})`,
        { lineNo: l.line_no },
      );
    // M04 UC-055/056: a batch-tracked product needs a batch, an expiring one an expiry date (given, or worked out from the manufacturing date and shelf life)
    if (trk.batchTracked && !l.batch_no)
      throw new DomainError('GRN_BATCH_REQUIRED', `line ${l.line_no}: product ${trk.code} is batch tracked; a batch number is required`, { lineNo: l.line_no });
    let expiry = l.expiry_date;
    if (trk.expiryTracked && !expiry) {
      if (l.mfg_date && trk.shelfLifeMonths) expiry = computeExpiry(l.mfg_date, trk.shelfLifeMonths);
      else throw new DomainError('GRN_EXPIRY_REQUIRED', `line ${l.line_no}: product ${trk.code} expires; an expiry date is required`, { lineNo: l.line_no });
    }
    if (expiry && expiry < g.receipt_date)
      throw new DomainError('GRN_EXPIRY_INVALID', `line ${l.line_no}: the expiry date ${expiry} is before the receipt date`, { lineNo: l.line_no });
    let batchId = ZERO_UUID;
    if (l.batch_no) {
      batchId = await ensureBatch(tx, {
        skuId: l.sku_id,
        batchNo: l.batch_no,
        mfgDate: l.mfg_date ?? undefined,
        expiryDate: expiry ?? undefined,
        receivedDate: g.receipt_date,
        unitCost: l.unit_cost,
      });
      await tx.query(`UPDATE procurement.grn_line SET batch_id = $2, expiry_date = $3::date WHERE id = $1`, [l.id, batchId, expiry]);
    }
    // every stock change is one movement through M05's engine, stamped with the receipt date (the accounting date), at the order's net cost; scheme (free) and rejected goods carry no cost
    const inward = (warehouseId: string, qty: string, unitCost: string, sourceLineId: string): Promise<unknown> =>
      postMovement(tx, {
        warehouseId,
        skuId: l.sku_id,
        batchId,
        type: 'GRN_RECEIPT',
        direction: 'IN',
        qty,
        unitCost,
        sourceType: 'procurement.grn',
        sourceId: id,
        sourceLineId,
        businessDate: g.receipt_date,
      });
    if (dec(l.accepted_qty) > 0n) await inward(g.warehouse_id, l.accepted_qty, l.unit_cost, l.accepted_source_id);
    if (dec(l.free_qty) > 0n) await inward(g.warehouse_id, l.free_qty, '0', l.free_source_id);
    const bad = add(dec(l.rejected_qty), dec(l.damaged_qty));
    if (bad > 0n) await inward(g.reject_warehouse_id!, toFixed(bad, 6), '0', l.reject_source_id);
    value = add(value, dec(toFixed(mul(dec(l.accepted_qty), dec(l.unit_cost)), 4)));
    if (l.po_line_id && dec(l.accepted_qty) > 0n)
      await tx.query(`UPDATE procurement.purchase_order_line SET received_qty = received_qty + $2::numeric WHERE id = $1`, [l.po_line_id, l.accepted_qty]);
  }
  await refreshLowStock(tx, { skuIds: lines.rows.map((x) => x.sku_id), branchIds: [g.branch_id] }); // UC-076: a receipt can close an open low-stock alert
  const valueStr = toFixed(value, 4);
  if (value > 0n)
    await postJournal(tx, {
      journalDate: g.receipt_date,
      sourceType: 'procurement.grn',
      sourceId: id,
      purpose: 'GRN',
      lines: [
        { accountCode: '1200', debit: valueStr, branchId: g.branch_id },
        { accountCode: '2100', credit: valueStr, branchId: g.branch_id },
      ],
    });
  const number = await allocateNumber(tx, { branchId: g.branch_id, docType: 'GRN', fy: period.fyLabel });
  await tx.query(
    `UPDATE procurement.grn SET status = 'RECEIVED', number = $2, value = $3::numeric, received_by = $4, received_at = now(), version = version + 1 WHERE id = $1`,
    [id, number, valueStr, tx.ctx.actorId],
  );
  if (g.po_id) await refreshOrderStatus(tx, g.po_id);
  await audit(tx, 'procurement.grn.receive', 'procurement.grn', id, { number, value: valueStr, lines: lines.rows.length });
  await emit(tx, 'GoodsReceipt', id, 'GoodsReceived', {
    goodsReceiptId: id,
    number,
    poId: g.po_id,
    supplierId: g.supplier_id,
    branchId: g.branch_id,
    value: valueStr,
  });
  return getGrn(tx, id, scope);
}

/** After a receipt or a reversal: RECEIVED when nothing is pending on any line, PART_RECEIVED when something was received, back to APPROVED/SENT when nothing is. */
async function refreshOrderStatus(tx: Tx, poId: string): Promise<void> {
  const r = await tx.query<{ pending: boolean; received: boolean; status: string }>(
    `SELECT bool_or(l.qty - l.received_qty - l.closed_qty > 0) AS pending, bool_or(l.received_qty > 0) AS received, po.status
       FROM procurement.purchase_order_line l JOIN procurement.purchase_order po ON po.tenant_id = l.tenant_id AND po.id = l.po_id WHERE po.id = $1 GROUP BY po.status`,
    [poId],
  );
  const x = r.rows[0]!;
  if (!['APPROVED', 'SENT', 'PART_RECEIVED', 'RECEIVED'].includes(x.status)) return;
  const sent = await tx.query(
    `SELECT 1 FROM procurement.po_send_log l JOIN procurement.purchase_order p ON p.tenant_id = l.tenant_id AND p.id = l.po_id WHERE p.root_id = (SELECT root_id FROM procurement.purchase_order WHERE id = $1) LIMIT 1`,
    [poId],
  );
  const next = !x.received ? (sent.rowCount ? 'SENT' : 'APPROVED') : x.pending ? 'PART_RECEIVED' : 'RECEIVED';
  if (next !== x.status)
    await tx.query(`UPDATE procurement.purchase_order SET status = $2, version = version + 1, updated_at = now() WHERE id = $1`, [poId, next]);
}

/** D2704 section 10: a posted receipt is reversed (never deleted) while nothing has been billed against it and the stock is still there; otherwise correct it with a purchase return. */
export async function reverseGrn(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<GrnView> {
  const reason = parseReason(body);
  const g = await lockGrn(tx, id, scope);
  if (g.status !== 'RECEIVED') throw new DomainError('GRN_INVALID_STATE', `a ${g.status} receipt cannot be reversed`);
  const billed = await tx.query(
    `SELECT 1 FROM procurement.purchase_bill_line bl JOIN procurement.grn_line l ON l.tenant_id = bl.tenant_id AND l.id = bl.grn_line_id WHERE l.grn_id = $1 LIMIT 1`,
    [id],
  );
  if (billed.rowCount) throw new DomainError('GRN_BILLED', 'a bill refers to this receipt; correct it with a purchase return or reverse the bill first');
  const lines = await tx.query<{
    id: string;
    sku_id: string;
    po_line_id: string | null;
    accepted_qty: string;
    rejected_qty: string;
    damaged_qty: string;
    free_qty: string;
    batch_id: string | null;
    unit_cost: string;
    accepted_source_id: string;
    free_source_id: string;
    reject_source_id: string;
  }>(
    `SELECT id::text, sku_id::text, po_line_id::text, accepted_qty::text, rejected_qty::text, damaged_qty::text, free_qty::text, batch_id::text, unit_cost::text, accepted_source_id::text, free_source_id::text, reject_source_id::text
       FROM procurement.grn_line WHERE grn_id = $1 ORDER BY sku_id, line_no`,
    [id],
  );
  const blocked = (e: unknown): never => {
    if (e instanceof DomainError && e.code === 'STOCK_INSUFFICIENT')
      throw new DomainError('GRN_REVERSAL_BLOCKED', 'part of this stock has already been sold or moved; correct the receipt with a purchase return', e.details);
    throw e;
  };
  const today = await businessToday(tx);
  let value = 0n;
  for (const l of lines.rows) {
    const outward = (warehouseId: string, qty: string, sourceLineId: string): Promise<unknown> =>
      postMovement(tx, {
        warehouseId,
        skuId: l.sku_id,
        batchId: l.batch_id ?? ZERO_UUID,
        type: 'REVERSAL',
        direction: 'OUT',
        qty,
        sourceType: 'procurement.grn',
        sourceId: id,
        sourceLineId,
        businessDate: today,
      });
    try {
      if (dec(l.accepted_qty) > 0n) await outward(g.warehouse_id, l.accepted_qty, l.accepted_source_id);
      if (dec(l.free_qty) > 0n) await outward(g.warehouse_id, l.free_qty, l.free_source_id);
      const bad = add(dec(l.rejected_qty), dec(l.damaged_qty));
      if (bad > 0n) await outward(g.reject_warehouse_id!, toFixed(bad, 6), l.reject_source_id);
    } catch (e) {
      blocked(e);
    }
    value = add(value, dec(toFixed(mul(dec(l.accepted_qty), dec(l.unit_cost)), 4)));
    if (l.po_line_id && dec(l.accepted_qty) > 0n)
      await tx.query(`UPDATE procurement.purchase_order_line SET received_qty = received_qty - $2::numeric WHERE id = $1`, [l.po_line_id, l.accepted_qty]);
  }
  if (value > 0n)
    await postJournal(tx, {
      journalDate: today,
      sourceType: 'procurement.grn',
      sourceId: id,
      purpose: 'GRN_REVERSAL',
      lines: [
        { accountCode: '2100', debit: toFixed(value, 4), branchId: g.branch_id },
        { accountCode: '1200', credit: toFixed(value, 4), branchId: g.branch_id },
      ],
    });
  await tx.query(
    `UPDATE procurement.grn SET status = 'REVERSED', reversed_by = $2, reversed_at = now(), reversal_reason = $3, version = version + 1 WHERE id = $1`,
    [id, tx.ctx.actorId, reason],
  );
  if (g.po_id) await refreshOrderStatus(tx, g.po_id);
  await audit(tx, 'procurement.grn.reverse', 'procurement.grn', id, { reason, value: toFixed(value, 4) });
  await emit(tx, 'GoodsReceipt', id, 'GoodsReceiptReversed', { goodsReceiptId: id, reason });
  return getGrn(tx, id, scope);
}
