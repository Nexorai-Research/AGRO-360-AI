import { DomainError, dec, requestHash, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, assertBranchActive, assertWarehousesUsable, financialYearLabelFor } from '#org';
import { parseOrder, parseReason, parseSend } from '../domain/procurement.ts';
import type { OrderInput, OrderLineInput } from '../domain/procurement.ts';
import type { Access, ProcurementDeps } from './common.ts';
import { assertId, assertInScope, audit, businessToday, emit, fieldError, isIntraState, notFound, scopeClause, staleVersion } from './common.ts';
import { lastPostedRate, priceLine, totalsOf } from './lines.ts';
import type { PricedLine } from './lines.ts';
import { requireActiveSupplier } from './suppliers.ts';

// UC-095 create, UC-096 approval by value, UC-097 send, UC-099 partial receipt tracking. D2703 section 4 is the state machine; every other transition answers 409 PO_INVALID_TRANSITION.
// One row per REVISION: the number is shared, receipts always run against the last approved revision, and an approved revision is never edited (revise creates revision n+1).

export interface OrderLineView {
  id: string;
  lineNo: number;
  skuId: string;
  skuCode: string;
  skuName: string;
  enteredUomId: string | null;
  enteredQty: string | null;
  qty: string;
  rate: string;
  discountPct: string;
  netUnitCost: string;
  taxable: string;
  taxCode: string | null;
  taxPct: string;
  taxAmount: string;
  lineTotal: string;
  receivedQty: string;
  closedQty: string;
  pendingQty: string;
  lastPrice: string | null;
}
export interface OrderView {
  id: string;
  rootId: string;
  revision: number;
  number: string | null;
  branchId: string;
  supplierId: string;
  supplierName: string;
  warehouseId: string;
  orderDate: string;
  expectedDate: string | null;
  status: string;
  intraState: boolean;
  subtotal: string;
  taxTotal: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
  notes: string | null;
  createdBy: string;
  submittedBy: string | null;
  decidedBy: string | null;
  autoApproved: boolean;
  reason: string | null;
  version: number;
  lines: OrderLineView[];
  sends: { id: string; channel: string; status: string; detail: string | null; sentBy: string; sentAt: string; deliveryStatus: string | null }[];
  revisions: { id: string; revision: number; status: string }[];
}
const HCOLS = `po.id, po.root_id, po.revision, po.number, po.branch_id, po.supplier_id, s.name AS supplier_name, po.warehouse_id, to_char(po.order_date, 'YYYY-MM-DD') AS order_date,
  to_char(po.expected_date, 'YYYY-MM-DD') AS expected_date, po.status, po.intra_state, po.subtotal::text, po.tax_total::text, po.cgst::text, po.sgst::text, po.igst::text, po.total::text,
  po.notes, po.created_by, po.submitted_by, po.decided_by, po.auto_approved, po.reason, po.version, po.payload_hash`;
const HFROM = `procurement.purchase_order po JOIN procurement.supplier s ON s.tenant_id = po.tenant_id AND s.id = po.supplier_id`;
const LCOLS = `l.id, l.line_no, l.sku_id, k.code AS sku_code, k.name AS sku_name, l.entered_uom_id, l.entered_qty::text, l.qty::text, l.rate::text, l.discount_pct::text, l.net_unit_cost::text,
  l.taxable::text, l.tax_code, l.tax_pct::text, l.tax_amount::text, l.line_total::text, l.received_qty::text, l.closed_qty::text, l.last_price::text,
  (l.qty - l.received_qty - l.closed_qty)::text AS pending_qty`;
const lview = (r: Record<string, unknown>): OrderLineView => ({
  id: r.id as string,
  lineNo: r.line_no as number,
  skuId: r.sku_id as string,
  skuCode: r.sku_code as string,
  skuName: r.sku_name as string,
  enteredUomId: r.entered_uom_id as string | null,
  enteredQty: r.entered_qty as string | null,
  qty: r.qty as string,
  rate: r.rate as string,
  discountPct: r.discount_pct as string,
  netUnitCost: r.net_unit_cost as string,
  taxable: r.taxable as string,
  taxCode: r.tax_code as string | null,
  taxPct: r.tax_pct as string,
  taxAmount: r.tax_amount as string,
  lineTotal: r.line_total as string,
  receivedQty: r.received_qty as string,
  closedQty: r.closed_qty as string,
  pendingQty: r.pending_qty as string,
  lastPrice: r.last_price as string | null,
});
const hview = (r: Record<string, unknown>): Omit<OrderView, 'lines' | 'sends' | 'revisions'> => ({
  id: r.id as string,
  rootId: r.root_id as string,
  revision: r.revision as number,
  number: r.number as string | null,
  branchId: r.branch_id as string,
  supplierId: r.supplier_id as string,
  supplierName: r.supplier_name as string,
  warehouseId: r.warehouse_id as string,
  orderDate: r.order_date as string,
  expectedDate: r.expected_date as string | null,
  status: r.status as string,
  intraState: r.intra_state as boolean,
  subtotal: r.subtotal as string,
  taxTotal: r.tax_total as string,
  cgst: r.cgst as string,
  sgst: r.sgst as string,
  igst: r.igst as string,
  total: r.total as string,
  notes: r.notes as string | null,
  createdBy: r.created_by as string,
  submittedBy: r.submitted_by as string | null,
  decidedBy: r.decided_by as string | null,
  autoApproved: r.auto_approved as boolean,
  reason: r.reason as string | null,
  version: r.version as number,
});

const invalid = (po: { status: string }, action: string): DomainError =>
  new DomainError('PO_INVALID_TRANSITION', `a ${po.status} purchase order cannot be ${action}`, { status: po.status, action });

export async function getOrder(tx: Tx, id: string, scope?: readonly string[]): Promise<OrderView> {
  assertId(id, 'purchase order');
  const h = await tx.query(`SELECT ${HCOLS} FROM ${HFROM} WHERE po.id = $1`, [id]);
  if (!h.rows[0]) throw notFound('purchase order');
  assertInScope(scope, h.rows[0].branch_id, 'purchase order');
  const lines = await tx.query(
    `SELECT ${LCOLS} FROM procurement.purchase_order_line l JOIN catalogue.sku k ON k.tenant_id = l.tenant_id AND k.id = l.sku_id WHERE l.po_id = $1 ORDER BY l.line_no`,
    [id],
  );
  const sends = await tx.query(
    `SELECT id, channel, status, detail, sent_by, sent_at::text, delivery_status FROM procurement.po_send_log WHERE po_id IN (SELECT id FROM procurement.purchase_order WHERE root_id = $1) ORDER BY sent_at`,
    [h.rows[0].root_id],
  );
  const revs = await tx.query(`SELECT id, revision, status FROM procurement.purchase_order WHERE root_id = $1 ORDER BY revision`, [h.rows[0].root_id]);
  return {
    ...hview(h.rows[0]),
    lines: lines.rows.map(lview),
    sends: sends.rows.map((x) => ({
      id: x.id,
      channel: x.channel,
      status: x.status,
      detail: x.detail,
      sentBy: x.sent_by,
      sentAt: x.sent_at,
      deliveryStatus: x.delivery_status ?? null,
    })),
    revisions: revs.rows.map((x) => ({ id: x.id, revision: x.revision, status: x.status })),
  };
}

export async function listOrders(
  tx: Tx,
  f: { status?: string; supplierId?: string; branchId?: string; q?: string; from?: string; to?: string; limit?: number; scope?: readonly string[] } = {},
): Promise<Omit<OrderView, 'lines' | 'sends' | 'revisions'>[]> {
  const p: unknown[] = [];
  let where = 'WHERE true' + scopeClause(f.scope, 'po.branch_id', p);
  const eq = (col: string, v: string | undefined): void => {
    if (!v) return;
    p.push(v);
    where += ` AND ${col} = $${p.length}`;
  };
  eq('po.status', f.status);
  eq('po.supplier_id::text', f.supplierId);
  eq('po.branch_id::text', f.branchId);
  if (f.q?.trim()) {
    p.push(`%${f.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    where += ` AND po.number ILIKE $${p.length}`;
  }
  if (f.from) {
    p.push(f.from);
    where += ` AND po.order_date >= $${p.length}::date`;
  }
  if (f.to) {
    p.push(f.to);
    where += ` AND po.order_date <= $${p.length}::date`;
  }
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  const r = await tx.query(`SELECT ${HCOLS} FROM ${HFROM} ${where} ORDER BY po.order_date DESC, po.created_at DESC LIMIT $${p.length}`, p);
  return r.rows.map(hview);
}

interface HeaderRow {
  id: string;
  root_id: string;
  revision: number;
  number: string | null;
  branch_id: string;
  supplier_id: string;
  warehouse_id: string;
  order_date: string;
  status: string;
  created_by: string;
  submitted_by: string | null;
  payload_hash: string | null;
  total: string;
  version: number;
}
async function lockOrder(tx: Tx, id: string, scope?: readonly string[]): Promise<HeaderRow> {
  assertId(id, 'purchase order');
  const r = await tx.query<HeaderRow>(
    `SELECT id::text, root_id::text, revision, number, branch_id::text, supplier_id::text, warehouse_id::text, to_char(order_date, 'YYYY-MM-DD') AS order_date, status, created_by::text,
            submitted_by::text, payload_hash, total::text, version FROM procurement.purchase_order WHERE id = $1 FOR UPDATE`,
    [id],
  );
  if (!r.rows[0]) throw notFound('purchase order');
  assertInScope(scope, r.rows[0].branch_id, 'purchase order');
  return r.rows[0];
}
const checkVersion = (h: { version: number }, expected: number | undefined): void => {
  if (expected !== undefined && h.version !== expected) throw staleVersion(h.version);
};

/** Prices every line on the order date; the same function runs on create, edit and re-price, so the stored totals always equal a manual calculation (UC-095 acceptance). */
async function priceLines(tx: Tx, orderDate: string, lines: OrderLineInput[]): Promise<PricedLine[]> {
  const out: PricedLine[] = [];
  for (const [i, l] of lines.entries()) {
    out.push(
      await priceLine(tx, {
        skuId: l.skuId,
        qty: l.qty,
        ...(l.uomId ? { uomId: l.uomId } : {}),
        rate: l.rate,
        discountPct: l.discountPct,
        onDate: orderDate,
        field: `lines[${i}]`,
      }),
    );
  }
  return out;
}

async function writeLines(
  tx: Tx,
  poId: string,
  supplierId: string,
  priced: PricedLine[],
  inputs: OrderLineInput[],
  previous: Map<string, { id: string; received: string; closed: string; carried: string | null }>,
): Promise<void> {
  await tx.query(`DELETE FROM procurement.purchase_order_line WHERE po_id = $1`, [poId]);
  for (const [i, l] of priced.entries()) {
    const keep = inputs[i]?.lineId ? previous.get(inputs[i]!.lineId!) : undefined;
    if (inputs[i]?.lineId && !keep) throw fieldError(`lines[${i}].lineId`, 'is not a line of this order');
    if (keep && dec(l.qty) < dec(keep.received))
      throw new DomainError('PO_QTY_BELOW_RECEIVED', `lines[${i}]: ordered quantity ${l.qty} is below the ${keep.received} already received`, {
        errors: [{ field: `lines[${i}].qty`, message: `already received ${keep.received}` }],
      });
    const last = await lastPostedRate(tx, supplierId, l.skuId);
    await tx.query(
      `INSERT INTO procurement.purchase_order_line (tenant_id, id, po_id, line_no, carried_from, sku_id, entered_uom_id, entered_qty, qty, rate, discount_pct, net_unit_cost, taxable, tax_code,
          tax_pct, tax_amount, line_total, received_qty, closed_qty, last_price)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric, $9::numeric, $10::numeric, $11::numeric, $12::numeric, $13, $14::numeric, $15::numeric, $16::numeric, $17::numeric, $18::numeric, $19::numeric)`,
      [
        uuidv7(),
        poId,
        i + 1,
        keep?.carried ?? null,
        l.skuId,
        l.enteredUomId,
        l.enteredQty,
        l.qty,
        l.rate,
        l.discountPct,
        l.netUnitCost,
        l.taxable,
        l.taxCode,
        l.taxPct,
        l.taxAmount,
        l.lineTotal,
        keep?.received ?? '0',
        keep?.closed ?? '0',
        last,
      ],
    );
  }
}

async function writeTotals(tx: Tx, poId: string, intraState: boolean): Promise<void> {
  const ls = await tx.query<{ taxable: string; tax_amount: string }>(
    `SELECT taxable::text, tax_amount::text FROM procurement.purchase_order_line WHERE po_id = $1`,
    [poId],
  );
  const t = totalsOf(
    ls.rows.map((x) => ({ taxable: x.taxable, taxAmount: x.tax_amount })),
    intraState,
  );
  await tx.query(
    `UPDATE procurement.purchase_order SET subtotal = $2::numeric, tax_total = $3::numeric, cgst = $4::numeric, sgst = $5::numeric, igst = $6::numeric, total = $7::numeric WHERE id = $1`,
    [poId, t.subtotal, t.taxTotal, t.cgst, t.sgst, t.igst, t.total],
  );
}

async function checkHeader(
  tx: Tx,
  h: { branchId: string; supplierId: string; warehouseId: string },
  scope?: readonly string[],
): Promise<{ stateCode: string }> {
  assertInScope(scope, h.branchId, 'branch');
  await assertBranchActive(tx, h.branchId);
  // goods are received into a sellable warehouse of the ordering branch; quarantine / damaged warehouses are used for rejected goods only (UC-100)
  await assertWarehousesUsable(tx, [h.warehouseId], { sellable: true, branchId: h.branchId });
  const s = await requireActiveSupplier(tx, h.supplierId);
  return { stateCode: s.stateCode };
}

/** UC-095: a DRAFT order. Totals are computed here (never trusted from the client). */
export async function createOrder(tx: Tx, body: unknown, scope?: readonly string[]): Promise<OrderView> {
  const input = parseOrder(body, 'create') as OrderInput;
  const { stateCode } = await checkHeader(tx, input, scope);
  const intra = await isIntraState(tx, input.branchId, stateCode);
  const priced = await priceLines(tx, input.orderDate, input.lines);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO procurement.purchase_order (tenant_id, id, root_id, branch_id, supplier_id, warehouse_id, order_date, expected_date, intra_state, notes, created_by)
     VALUES (shared.current_tenant(), $1, $1, $2, $3, $4, $5::date, $6::date, $7, $8, $9)`,
    [id, input.branchId, input.supplierId, input.warehouseId, input.orderDate, input.expectedDate, intra, input.notes, tx.ctx.actorId],
  );
  await writeLines(tx, id, input.supplierId, priced, input.lines, new Map());
  await writeTotals(tx, id, intra);
  await audit(tx, 'procurement.order.create', 'procurement.purchase_order', id, { supplierId: input.supplierId, lines: priced.length });
  return getOrder(tx, id, scope);
}

/** Edit a DRAFT (header and/or the full line list). Approved revisions are never edited: revise instead. */
export async function updateOrder(tx: Tx, id: string, body: unknown, expectedVersion: number | undefined, scope?: readonly string[]): Promise<OrderView> {
  const input = parseOrder(body, 'update');
  const h = await lockOrder(tx, id, scope);
  checkVersion(h, expectedVersion);
  if (h.status !== 'DRAFT') throw invalid(h, 'edited (approved lines are locked; use revise)');
  const cur = await getOrder(tx, id, scope);
  const next = {
    branchId: input.branchId ?? cur.branchId,
    supplierId: input.supplierId ?? cur.supplierId,
    warehouseId: input.warehouseId ?? cur.warehouseId,
    orderDate: input.orderDate ?? cur.orderDate,
    expectedDate: input.expectedDate !== undefined ? input.expectedDate : cur.expectedDate,
    notes: input.notes !== undefined ? input.notes : cur.notes,
  };
  if (next.expectedDate && next.expectedDate < next.orderDate) throw fieldError('expectedDate', 'cannot be before the order date');
  if (h.revision > 1 && (next.supplierId !== cur.supplierId || next.branchId !== cur.branchId))
    throw fieldError('supplierId', 'the supplier and branch of a revision cannot change');
  const { stateCode } = await checkHeader(tx, next, scope);
  const intra = await isIntraState(tx, next.branchId, stateCode);
  const lines: OrderLineInput[] = input.lines ?? cur.lines.map((l) => ({ lineId: l.id, skuId: l.skuId, qty: l.qty, rate: l.rate, discountPct: l.discountPct }));
  const priced = await priceLines(tx, next.orderDate, lines);
  const prev = await tx.query<{ id: string; received_qty: string; closed_qty: string; carried_from: string | null }>(
    `SELECT id::text, received_qty::text, closed_qty::text, carried_from::text FROM procurement.purchase_order_line WHERE po_id = $1`,
    [id],
  );
  await writeLines(
    tx,
    id,
    next.supplierId,
    priced,
    lines,
    new Map(prev.rows.map((x) => [x.id, { id: x.id, received: x.received_qty, closed: x.closed_qty, carried: x.carried_from }])),
  );
  await tx.query(
    `UPDATE procurement.purchase_order SET branch_id = $2, supplier_id = $3, warehouse_id = $4, order_date = $5::date, expected_date = $6::date, notes = $7, intra_state = $8,
            version = version + 1, updated_at = now() WHERE id = $1`,
    [id, next.branchId, next.supplierId, next.warehouseId, next.orderDate, next.expectedDate, next.notes, intra],
  );
  await writeTotals(tx, id, intra);
  await audit(tx, 'procurement.order.update', 'procurement.purchase_order', id, { fields: Object.keys(input) });
  return getOrder(tx, id, scope);
}

/** The exact content an approval binds to (D2703 section 5): supplier, branch, warehouse, dates, total and every line. Any later change gives a different hash. */
async function payloadHash(tx: Tx, id: string): Promise<string> {
  const h = await tx.query(
    `SELECT supplier_id::text, branch_id::text, warehouse_id::text, to_char(order_date,'YYYY-MM-DD') AS od, total::text, revision FROM procurement.purchase_order WHERE id = $1`,
    [id],
  );
  const ls = await tx.query(
    `SELECT sku_id::text, qty::text, rate::text, discount_pct::text, tax_pct::text FROM procurement.purchase_order_line WHERE po_id = $1 ORDER BY line_no`,
    [id],
  );
  return requestHash({ h: h.rows[0], lines: ls.rows });
}

async function finalizeApproval(tx: Tx, h: HeaderRow, decidedBy: string | null, auto: boolean, note: string | null): Promise<void> {
  const hash = await payloadHash(tx, h.id);
  // receipts that landed on the previous revision while this one was a draft carry over; the new quantities may not drop below what is already received
  const prevLive = await tx.query<{ id: string }>(
    `SELECT id::text FROM procurement.purchase_order WHERE root_id = $1 AND id <> $2 AND status IN ('APPROVED','SENT','PART_RECEIVED','RECEIVED') FOR UPDATE`,
    [h.root_id, h.id],
  );
  if (prevLive.rows[0]) {
    const sync = await tx.query<{ line_no: number; qty: string; received: string }>(
      `UPDATE procurement.purchase_order_line n SET received_qty = o.received_qty, closed_qty = o.closed_qty
         FROM procurement.purchase_order_line o WHERE n.po_id = $1 AND o.id = n.carried_from
       RETURNING n.line_no, n.qty::text, n.received_qty::text AS received`,
      [h.id],
    );
    for (const s of sync.rows)
      if (dec(s.qty) < dec(s.received))
        throw new DomainError(
          'PO_QTY_BELOW_RECEIVED',
          `line ${s.line_no}: ordered quantity ${s.qty} is below the ${s.received} received since this revision was drafted`,
        );
    await tx.query(`UPDATE procurement.purchase_order SET status = 'SUPERSEDED', updated_at = now() WHERE id = $1`, [prevLive.rows[0].id]);
  }
  let number = h.number;
  if (!number) {
    const root = await tx.query<{ number: string | null }>(`SELECT number FROM procurement.purchase_order WHERE id = $1`, [h.root_id]);
    number = root.rows[0]?.number ?? null;
  }
  if (!number) {
    const fy = await financialYearLabelFor(tx, h.order_date);
    if (!fy) throw new DomainError('NO_FINANCIAL_YEAR', `no financial year covers ${h.order_date}`);
    number = await allocateNumber(tx, { branchId: h.branch_id, docType: 'PURCHASE_ORDER', fy });
  }
  const received = await tx.query<{ any: boolean }>(
    `SELECT coalesce(bool_or(received_qty > 0), false) AS any FROM procurement.purchase_order_line WHERE po_id = $1`,
    [h.id],
  );
  await tx.query(
    `UPDATE procurement.purchase_order SET status = $2, number = $3, payload_hash = $4, approved_hash = $4, decided_by = $5, decided_at = now(), auto_approved = $6, decision_note = $7,
            version = version + 1, updated_at = now() WHERE id = $1`,
    [h.id, received.rows[0]!.any ? 'PART_RECEIVED' : 'APPROVED', number, hash, decidedBy, auto, note],
  );
  await audit(tx, 'procurement.order.approve', 'procurement.purchase_order', h.id, { number, revision: h.revision, auto, hash });
  await emit(tx, 'PurchaseOrder', h.id, 'PurchaseOrderApproved', { purchaseOrderId: h.id, number, revision: h.revision, total: h.total, auto });
}

/** UC-096 submit: an order inside the submitter's `po_value_without_approval` limit is approved at once; anything else waits in the approval inbox. */
export async function submitOrder(
  tx: Tx,
  deps: ProcurementDeps,
  id: string,
  expectedVersion: number | undefined,
  scope?: readonly string[],
): Promise<OrderView> {
  const h = await lockOrder(tx, id, scope);
  checkVersion(h, expectedVersion);
  if (h.status !== 'DRAFT') throw invalid(h, 'submitted');
  await requireActiveSupplier(tx, h.supplier_id);
  await assertBranchActive(tx, h.branch_id);
  const hash = await payloadHash(tx, id);
  await tx.query(
    `UPDATE procurement.purchase_order SET status = 'SUBMITTED', submitted_by = $2, payload_hash = $3, version = version + 1, updated_at = now() WHERE id = $1`,
    [id, tx.ctx.actorId, hash],
  );
  await emit(tx, 'PurchaseOrder', id, 'PurchaseOrderSubmitted', { purchaseOrderId: id, total: h.total });
  const limit = tx.ctx.actorId ? await deps.approvalLimit(tx, tx.ctx.actorId) : null;
  if (limit !== null && dec(h.total) <= dec(limit))
    await finalizeApproval(tx, { ...h, status: 'SUBMITTED', submitted_by: tx.ctx.actorId }, null, true, `within the submitter's limit ${limit}`);
  else await audit(tx, 'procurement.order.submit', 'procurement.purchase_order', id, { total: h.total, limit });
  return getOrder(tx, id, scope);
}

export async function approveOrder(
  tx: Tx,
  deps: ProcurementDeps,
  access: Access,
  id: string,
  body: unknown,
  expectedVersion: number | undefined,
  scope?: readonly string[],
): Promise<OrderView> {
  const note = body && typeof body === 'object' && typeof (body as { note?: unknown }).note === 'string' ? (body as { note: string }).note.slice(0, 500) : null;
  const h = await lockOrder(tx, id, scope);
  checkVersion(h, expectedVersion);
  if (h.status !== 'SUBMITTED') throw invalid(h, 'approved');
  const actor = tx.ctx.actorId;
  if (!actor || actor === h.created_by || actor === h.submitted_by)
    throw new DomainError('PO_SELF_APPROVAL', 'the person who created or submitted an order cannot approve it');
  if ((await payloadHash(tx, id)) !== h.payload_hash) throw new DomainError('PO_APPROVAL_STALE', 'the order changed after it was submitted; submit it again');
  const s = await tx.query<{ status: string; code: string }>(`SELECT status, code FROM procurement.supplier WHERE id = $1`, [h.supplier_id]);
  if (s.rows[0]?.status === 'BLOCKED') throw new DomainError('SUPPLIER_BLOCKED', `supplier ${s.rows[0].code} is blocked`);
  const limit = await deps.approvalLimit(tx, actor);
  if (limit !== null && dec(h.total) > dec(limit) && !access.canApproveUnlimited)
    throw new DomainError('PO_APPROVAL_LIMIT', `the order total ${h.total} is above your approval limit ${limit}`, { total: h.total, limit });
  await finalizeApproval(tx, h, actor, false, note);
  return getOrder(tx, id, scope);
}

export async function rejectOrder(tx: Tx, id: string, body: unknown, expectedVersion: number | undefined, scope?: readonly string[]): Promise<OrderView> {
  const reason = parseReason(body);
  const h = await lockOrder(tx, id, scope);
  checkVersion(h, expectedVersion);
  if (h.status !== 'SUBMITTED') throw invalid(h, 'rejected');
  await tx.query(
    `UPDATE procurement.purchase_order SET status = 'REJECTED', decided_by = $2, decided_at = now(), decision_note = $3, version = version + 1, updated_at = now() WHERE id = $1`,
    [id, tx.ctx.actorId, reason],
  );
  await audit(tx, 'procurement.order.reject', 'procurement.purchase_order', id, { reason });
  return getOrder(tx, id, scope);
}

/** Cancel an order that has received nothing; once goods are in, close the balance instead. */
export async function cancelOrder(tx: Tx, id: string, body: unknown, expectedVersion: number | undefined, scope?: readonly string[]): Promise<OrderView> {
  const reason = parseReason(body);
  const h = await lockOrder(tx, id, scope);
  checkVersion(h, expectedVersion);
  if (!['DRAFT', 'SUBMITTED', 'REJECTED', 'APPROVED', 'SENT'].includes(h.status)) throw invalid(h, 'cancelled');
  const rec = await tx.query<{ any: boolean }>(
    `SELECT coalesce(bool_or(received_qty > 0), false) AS any FROM procurement.purchase_order_line WHERE po_id = $1`,
    [id],
  );
  if (rec.rows[0]!.any) throw new DomainError('PO_HAS_RECEIPTS', 'goods have been received against this order; close the remaining quantity instead');
  const grn = await tx.query(`SELECT 1 FROM procurement.grn WHERE po_id = $1 AND status = 'RECEIVED' LIMIT 1`, [id]);
  if (grn.rowCount) throw new DomainError('PO_HAS_RECEIPTS', 'a goods receipt is posted against this order');
  await tx.query(`UPDATE procurement.purchase_order SET status = 'CANCELLED', reason = $2, version = version + 1, updated_at = now() WHERE id = $1`, [
    id,
    reason,
  ]);
  await audit(tx, 'procurement.order.cancel', 'procurement.purchase_order', id, { reason });
  await emit(tx, 'PurchaseOrder', id, 'PurchaseOrderCancelled', { purchaseOrderId: id, number: h.number });
  return getOrder(tx, id, scope);
}

/** UC-099: close the quantity that will never arrive, with a reason. Received quantities stay; the order becomes CLOSED. */
export async function closeOrder(tx: Tx, id: string, body: unknown, expectedVersion: number | undefined, scope?: readonly string[]): Promise<OrderView> {
  const reason = parseReason(body);
  const h = await lockOrder(tx, id, scope);
  checkVersion(h, expectedVersion);
  if (!['APPROVED', 'SENT', 'PART_RECEIVED', 'RECEIVED'].includes(h.status)) throw invalid(h, 'closed');
  const rec = await tx.query<{ any: boolean }>(
    `SELECT coalesce(bool_or(received_qty > 0), false) AS any FROM procurement.purchase_order_line WHERE po_id = $1`,
    [id],
  );
  if (!rec.rows[0]!.any) throw new DomainError('PO_NOTHING_RECEIVED', 'nothing has been received against this order; cancel it instead');
  await tx.query(`UPDATE procurement.purchase_order_line SET closed_qty = closed_qty + greatest(qty - received_qty - closed_qty, 0) WHERE po_id = $1`, [id]);
  await tx.query(`UPDATE procurement.purchase_order SET status = 'CLOSED', reason = $2, version = version + 1, updated_at = now() WHERE id = $1`, [id, reason]);
  await audit(tx, 'procurement.order.close', 'procurement.purchase_order', id, { reason });
  await emit(tx, 'PurchaseOrder', id, 'PurchaseOrderClosed', { purchaseOrderId: id, number: h.number, reason });
  return getOrder(tx, id, scope);
}

/** Revision n+1 of an approved order, as a DRAFT with the lines copied; receipts continue against the last approved revision until this one is approved (D2703 section 4). */
export async function reviseOrder(tx: Tx, id: string, scope?: readonly string[]): Promise<OrderView> {
  const h = await lockOrder(tx, id, scope);
  if (!['APPROVED', 'SENT', 'PART_RECEIVED'].includes(h.status)) throw invalid(h, 'revised');
  const open = await tx.query(`SELECT 1 FROM procurement.purchase_order WHERE root_id = $1 AND status IN ('DRAFT','SUBMITTED')`, [h.root_id]);
  if (open.rowCount) throw new DomainError('PO_REVISION_OPEN', 'there is already a revision of this order waiting to be approved');
  const nid = uuidv7();
  await tx.query(
    `INSERT INTO procurement.purchase_order (tenant_id, id, root_id, revision, number, branch_id, supplier_id, warehouse_id, order_date, expected_date, intra_state, subtotal, tax_total, cgst, sgst, igst, total, notes, created_by)
     SELECT tenant_id, $2, root_id, (SELECT max(revision) FROM procurement.purchase_order WHERE root_id = $4) + 1, number, branch_id, supplier_id, warehouse_id, order_date, expected_date, intra_state, subtotal, tax_total, cgst, sgst, igst, total, notes, $3
       FROM procurement.purchase_order WHERE id = $1`,
    [id, nid, tx.ctx.actorId, h.root_id],
  );
  await tx.query(
    `INSERT INTO procurement.purchase_order_line (tenant_id, id, po_id, line_no, carried_from, sku_id, entered_uom_id, entered_qty, qty, rate, discount_pct, net_unit_cost, taxable, tax_code, tax_pct, tax_amount, line_total, received_qty, closed_qty, last_price)
     SELECT tenant_id, gen_random_uuid(), $2, line_no, id, sku_id, entered_uom_id, entered_qty, qty, rate, discount_pct, net_unit_cost, taxable, tax_code, tax_pct, tax_amount, line_total, received_qty, closed_qty, last_price
       FROM procurement.purchase_order_line WHERE po_id = $1`,
    [id, nid],
  );
  await audit(tx, 'procurement.order.revise', 'procurement.purchase_order', nid, { from: id });
  return getOrder(tx, nid, scope);
}

/** UC-097: record that the order was sent. Delivery through email / WhatsApp is M14's job (queued for it); a failed or queued delivery is visible on the order. */
export async function sendOrder(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<OrderView> {
  const input = parseSend(body);
  const h = await lockOrder(tx, id, scope);
  if (!['APPROVED', 'SENT', 'PART_RECEIVED'].includes(h.status))
    throw new DomainError('PO_NOT_APPROVED', 'only an approved order can be sent to the supplier', { status: h.status });
  const status = input.channel === 'DOWNLOAD' ? 'DOWNLOADED' : 'QUEUED';
  await tx.query(
    `INSERT INTO procurement.po_send_log (tenant_id, id, po_id, channel, status, detail, sent_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [uuidv7(), id, input.channel, status, input.detail, tx.ctx.actorId],
  );
  if (h.status === 'APPROVED')
    await tx.query(`UPDATE procurement.purchase_order SET status = 'SENT', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
  await audit(tx, 'procurement.order.send', 'procurement.purchase_order', id, { channel: input.channel });
  await emit(tx, 'PurchaseOrder', id, 'PurchaseOrderSent', { purchaseOrderId: id, number: h.number, channel: input.channel });
  return getOrder(tx, id, scope);
}

/** The approval inbox: orders waiting for a decision (UC-096 "approval inbox"). */
export const approvalInbox = (tx: Tx, scope?: readonly string[]): Promise<Omit<OrderView, 'lines' | 'sends' | 'revisions'>[]> =>
  listOrders(tx, { status: 'SUBMITTED', scope });

export interface PendingLine {
  poId: string;
  number: string | null;
  supplierName: string;
  expectedDate: string | null;
  overdue: boolean;
  lineId: string;
  skuId: string;
  skuCode: string;
  ordered: string;
  received: string;
  closed: string;
  pending: string;
}
/** UC-099: ordered / received / pending per line of every order still in force, with overdue flagged against the expected date. */
export async function pendingLines(tx: Tx, f: { supplierId?: string; scope?: readonly string[] } = {}): Promise<PendingLine[]> {
  const today = await businessToday(tx);
  const p: unknown[] = [today];
  let where = `WHERE po.status IN ('APPROVED','SENT','PART_RECEIVED') AND l.qty - l.received_qty - l.closed_qty > 0` + scopeClause(f.scope, 'po.branch_id', p);
  if (f.supplierId) {
    p.push(f.supplierId);
    where += ` AND po.supplier_id = $${p.length}`;
  }
  const r = await tx.query(
    `SELECT po.id AS po_id, po.number, s.name AS supplier_name, to_char(po.expected_date,'YYYY-MM-DD') AS expected_date, (po.expected_date IS NOT NULL AND po.expected_date < $1::date) AS overdue,
            l.id AS line_id, l.sku_id, k.code AS sku_code, l.qty::text AS ordered, l.received_qty::text AS received, l.closed_qty::text AS closed, (l.qty - l.received_qty - l.closed_qty)::text AS pending
       FROM procurement.purchase_order_line l JOIN procurement.purchase_order po ON po.tenant_id = l.tenant_id AND po.id = l.po_id
       JOIN procurement.supplier s ON s.tenant_id = po.tenant_id AND s.id = po.supplier_id JOIN catalogue.sku k ON k.tenant_id = l.tenant_id AND k.id = l.sku_id
       ${where} ORDER BY po.expected_date NULLS LAST, po.number, l.line_no LIMIT 1000`,
    p,
  );
  return r.rows.map((x) => ({
    poId: x.po_id,
    number: x.number,
    supplierName: x.supplier_name,
    expectedDate: x.expected_date,
    overdue: x.overdue,
    lineId: x.line_id,
    skuId: x.sku_id,
    skuCode: x.sku_code,
    ordered: x.ordered,
    received: x.received,
    closed: x.closed,
    pending: x.pending,
  }));
}
