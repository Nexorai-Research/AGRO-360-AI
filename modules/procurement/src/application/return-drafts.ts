import { DomainError, dec, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertBranchActive, assertWarehousesUsable } from '#org';
import { parseReturn } from '../domain/procurement.ts';
import { createReturn } from './returns.ts';
import type { ReturnView } from './returns.ts';
import { assertId, assertInScope, assertNotFuture, audit, emit, fieldError, notFound, scopeClause } from './common.ts';

// A purchase return DRAFT (UC-263, UC-269). A purchase return posts the outward stock, the debit note and the journal in one step (returns.ts), so it cannot wait for a person to look at it.
// The draft is the document that waits: the bill, the lines and quantities, the reason. NOTHING moves until a person POSTS it, and posting runs the normal createReturn, so every rule of a
// real return (open period, warehouse, batch stock, quantity cap) is checked at that moment, not when the draft was made. A draft is decided once: POSTED or DISCARDED, never edited.

export type ReturnDraftSource = 'MANUAL' | 'AI';
export interface ReturnDraftLineView {
  id: string;
  billLineId: string;
  skuId: string;
  skuCode: string;
  qty: string;
  warehouseId: string | null;
}
export interface ReturnDraftView {
  id: string;
  supplierId: string;
  supplierName: string;
  billId: string;
  billNumber: string | null;
  branchId: string;
  returnDate: string;
  reason: string;
  note: string | null;
  source: ReturnDraftSource;
  sourceRef: string | null;
  status: 'DRAFT' | 'POSTED' | 'DISCARDED';
  returnId: string | null;
  decisionNote: string | null;
  createdBy: string;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  lines: ReturnDraftLineView[];
}
const DCOLS = `d.id, d.supplier_id, s.name AS supplier_name, d.bill_id, b.number AS bill_number, d.branch_id, to_char(d.return_date,'YYYY-MM-DD') AS return_date, d.reason, d.note,
  d.source, d.source_ref, d.status, d.return_id, d.decision_note, d.created_by, d.created_at, d.decided_by, d.decided_at`;
const DFROM = `procurement.purchase_return_draft d JOIN procurement.supplier s ON s.tenant_id = d.tenant_id AND s.id = d.supplier_id
  JOIN procurement.purchase_bill b ON b.tenant_id = d.tenant_id AND b.id = d.bill_id`;
const dview = (r: Record<string, any>): Omit<ReturnDraftView, 'lines'> => ({
  id: r.id,
  supplierId: r.supplier_id,
  supplierName: r.supplier_name,
  billId: r.bill_id,
  billNumber: r.bill_number,
  branchId: r.branch_id,
  returnDate: r.return_date,
  reason: r.reason,
  note: r.note,
  source: r.source,
  sourceRef: r.source_ref,
  status: r.status,
  returnId: r.return_id,
  decisionNote: r.decision_note,
  createdBy: r.created_by,
  createdAt: new Date(r.created_at).toISOString(),
  decidedBy: r.decided_by,
  decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
});

export async function getReturnDraft(tx: Tx, id: string, scope?: readonly string[]): Promise<ReturnDraftView> {
  assertId(id, 'purchase return draft');
  const h = await tx.query(`SELECT ${DCOLS} FROM ${DFROM} WHERE d.id = $1`, [id]);
  if (!h.rows[0]) throw notFound('purchase return draft');
  assertInScope(scope, h.rows[0].branch_id, 'purchase return draft');
  const ls = await tx.query(
    `SELECT l.id, l.bill_line_id, bl.sku_id, k.code AS sku_code, l.qty::text, l.warehouse_id
       FROM procurement.purchase_return_draft_line l
       JOIN procurement.purchase_bill_line bl ON bl.tenant_id = l.tenant_id AND bl.id = l.bill_line_id
       JOIN catalogue.sku k ON k.tenant_id = bl.tenant_id AND k.id = bl.sku_id WHERE l.draft_id = $1 ORDER BY l.id`,
    [id],
  );
  return {
    ...dview(h.rows[0]),
    lines: ls.rows.map((x: Record<string, any>) => ({
      id: x.id,
      billLineId: x.bill_line_id,
      skuId: x.sku_id,
      skuCode: x.sku_code,
      qty: x.qty,
      warehouseId: x.warehouse_id,
    })),
  };
}

export async function listReturnDrafts(
  tx: Tx,
  f: { status?: string; billId?: string; supplierId?: string; limit?: number; scope?: readonly string[] } = {},
): Promise<Omit<ReturnDraftView, 'lines'>[]> {
  const p: unknown[] = [];
  let where = 'WHERE true' + scopeClause(f.scope, 'd.branch_id', p);
  for (const [col, v] of [
    ['d.status', f.status],
    ['d.bill_id::text', f.billId],
    ['d.supplier_id::text', f.supplierId],
  ] as const) {
    if (!v) continue;
    p.push(v);
    where += ` AND ${col} = $${p.length}`;
  }
  p.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  const r = await tx.query(`SELECT ${DCOLS} FROM ${DFROM} ${where} ORDER BY d.created_at DESC, d.id LIMIT $${p.length}`, p);
  return r.rows.map(dview);
}

/** What is still open on a bill line: billed, less what posted returns took, less what other open drafts already hold. */
async function openQty(tx: Tx, billLineId: string): Promise<{ open: bigint; billed: string; skuId: string; grnWarehouse: string | null } | null> {
  const r = await tx.query<{ qty: string; sku_id: string; returned: string; drafted: string; warehouse_id: string | null }>(
    `SELECT bl.qty::text, bl.sku_id::text,
            coalesce((SELECT sum(rl.qty) FROM procurement.purchase_return_line rl WHERE rl.tenant_id = bl.tenant_id AND rl.bill_line_id = bl.id), 0)::text AS returned,
            coalesce((SELECT sum(dl.qty) FROM procurement.purchase_return_draft_line dl JOIN procurement.purchase_return_draft d ON d.tenant_id = dl.tenant_id AND d.id = dl.draft_id
                       WHERE dl.tenant_id = bl.tenant_id AND dl.bill_line_id = bl.id AND d.status = 'DRAFT'), 0)::text AS drafted,
            g.warehouse_id::text
       FROM procurement.purchase_bill_line bl
       LEFT JOIN procurement.grn_line gl ON gl.tenant_id = bl.tenant_id AND gl.id = bl.grn_line_id
       LEFT JOIN procurement.grn g ON g.tenant_id = gl.tenant_id AND g.id = gl.grn_id
      WHERE bl.id = $1`,
    [billLineId],
  );
  const x = r.rows[0];
  if (!x) return null;
  return { open: sub(sub(dec(x.qty), dec(x.returned)), dec(x.drafted)), billed: x.qty, skuId: x.sku_id, grnWarehouse: x.warehouse_id };
}

/**
 * Makes a DRAFT of a purchase return. Takes the same body as a real return (bill, date, reason, lines). Checks what can already be known (the bill is posted and in the caller's branches, the
 * lines are the bill's, the quantity is within what is still open) and writes only the draft: no stock, no debit note, no journal.
 */
export async function createReturnDraft(
  tx: Tx,
  body: unknown,
  scope?: readonly string[],
  origin: { source: ReturnDraftSource; sourceRef?: string | null } = { source: 'MANUAL' },
): Promise<ReturnDraftView> {
  const input = parseReturn(body);
  await assertNotFuture(tx, input.returnDate, 'returnDate', 'the return date');
  const b = await tx.query<{ status: string; kind: string; supplier_id: string; branch_id: string; invoice_date: string }>(
    `SELECT status, kind, supplier_id::text, branch_id::text, to_char(invoice_date, 'YYYY-MM-DD') AS invoice_date FROM procurement.purchase_bill WHERE id = $1`,
    [input.billId],
  );
  const bill = b.rows[0];
  if (!bill) throw notFound('purchase bill');
  assertInScope(scope, bill.branch_id, 'purchase bill');
  if (bill.status !== 'POSTED' || bill.kind === 'OPENING' || bill.kind === 'ADJUSTMENT')
    throw new DomainError('BILL_NOT_POSTED', 'goods can be returned only against a posted purchase bill');
  await assertBranchActive(tx, bill.branch_id);
  if (input.returnDate < bill.invoice_date) throw fieldError('returnDate', `cannot be before the bill date (${bill.invoice_date})`);
  const id = uuidv7();
  const lines: { id: string; billLineId: string; qty: string; warehouseId: string | null }[] = [];
  for (const [i, l] of input.lines.entries()) {
    const f = `lines[${i}]`;
    const q = await openQty(tx, l.billLineId);
    // the bill line must be one of THIS bill (the join above does not say which bill)
    const own = await tx.query(`SELECT 1 FROM procurement.purchase_bill_line WHERE id = $1 AND bill_id = $2`, [l.billLineId, input.billId]);
    if (!q || !own.rows[0]) throw fieldError(`${f}.billLineId`, 'is not a line of this bill');
    if (dec(l.qty) > q.open)
      throw new DomainError(
        'RETURN_EXCEEDS_BILLED',
        `${f}: only ${toFixed(q.open > 0n ? q.open : 0n, 6)} can still be returned from this bill line (posted returns and open drafts count)`,
        {
          errors: [{ field: `${f}.qty`, message: `at most ${toFixed(q.open > 0n ? q.open : 0n, 6)}` }],
        },
      );
    const warehouseId = l.warehouseId ?? q.grnWarehouse;
    if (!warehouseId) throw fieldError(`${f}.warehouseId`, 'is required');
    await assertWarehousesUsable(tx, [warehouseId], { sellable: false, branchId: bill.branch_id });
    lines.push({ id: uuidv7(), billLineId: l.billLineId, qty: l.qty, warehouseId });
  }
  await tx.query(
    `INSERT INTO procurement.purchase_return_draft (tenant_id, id, supplier_id, bill_id, branch_id, return_date, reason, note, source, source_ref, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::date, $6, $7, $8, $9, $10)`,
    [id, bill.supplier_id, input.billId, bill.branch_id, input.returnDate, input.reason, input.note, origin.source, origin.sourceRef ?? null, tx.ctx.actorId],
  );
  for (const l of lines)
    await tx.query(
      `INSERT INTO procurement.purchase_return_draft_line (tenant_id, id, draft_id, bill_line_id, qty, warehouse_id) VALUES (shared.current_tenant(), $1, $2, $3, $4::numeric, $5)`,
      [l.id, id, l.billLineId, l.qty, l.warehouseId],
    );
  await audit(tx, 'procurement.return_draft.create', 'procurement.purchase_return_draft', id, {
    billId: input.billId,
    reason: input.reason,
    source: origin.source,
    lines: lines.length,
  });
  await emit(tx, 'PurchaseReturnDraft', id, 'PurchaseReturnDrafted', {
    draftId: id,
    billId: input.billId,
    supplierId: bill.supplier_id,
    source: origin.source,
  });
  return getReturnDraft(tx, id, scope);
}

/** DRAFT -> POSTED: runs the real return with the draft's lines. If any rule fails now (period closed, no stock left in the batch), nothing is posted and the draft stays a draft. */
export async function postReturnDraft(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<{ draft: ReturnDraftView; return: ReturnView }> {
  const o = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  for (const k of Object.keys(o)) if (k !== 'returnDate') throw fieldError(k, 'is not a known field');
  assertId(id, 'purchase return draft');
  const h = await tx.query<{ status: string; branch_id: string; bill_id: string; return_date: string; reason: string; note: string | null }>(
    `SELECT status, branch_id::text, bill_id::text, to_char(return_date,'YYYY-MM-DD') AS return_date, reason, note FROM procurement.purchase_return_draft WHERE id = $1 FOR UPDATE`,
    [id],
  );
  const d = h.rows[0];
  if (!d) throw notFound('purchase return draft');
  assertInScope(scope, d.branch_id, 'purchase return draft');
  if (d.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `a ${d.status.toLowerCase()} purchase return draft cannot be posted`);
  const ls = await tx.query<{ bill_line_id: string; qty: string; warehouse_id: string | null }>(
    `SELECT bill_line_id::text, qty::text, warehouse_id::text FROM procurement.purchase_return_draft_line WHERE draft_id = $1 ORDER BY id`,
    [id],
  );
  const ret = await createReturn(
    tx,
    {
      billId: d.bill_id,
      returnDate: typeof o.returnDate === 'string' ? o.returnDate : d.return_date,
      reason: d.reason,
      note: d.note,
      lines: ls.rows.map((l) => ({ billLineId: l.bill_line_id, qty: l.qty, warehouseId: l.warehouse_id })),
    },
    scope,
  );
  await tx.query(`UPDATE procurement.purchase_return_draft SET status = 'POSTED', return_id = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [
    id,
    ret.id,
    tx.ctx.actorId,
  ]);
  await audit(tx, 'procurement.return_draft.post', 'procurement.purchase_return_draft', id, { returnId: ret.id, number: ret.number });
  return { draft: await getReturnDraft(tx, id, scope), return: ret };
}

/** DRAFT -> DISCARDED with a reason. Nothing was ever posted, so nothing is reversed. */
export async function discardReturnDraft(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<ReturnDraftView> {
  const o = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
  for (const k of Object.keys(o)) if (k !== 'reason') throw fieldError(k, 'is not a known field');
  const reason = typeof o.reason === 'string' ? o.reason.trim() : '';
  if (reason.length < 3 || reason.length > 500) throw fieldError('reason', 'is required, 3 to 500 characters');
  assertId(id, 'purchase return draft');
  const h = await tx.query<{ status: string; branch_id: string }>(
    `SELECT status, branch_id::text FROM procurement.purchase_return_draft WHERE id = $1 FOR UPDATE`,
    [id],
  );
  const d = h.rows[0];
  if (!d) throw notFound('purchase return draft');
  assertInScope(scope, d.branch_id, 'purchase return draft');
  if (d.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `a ${d.status.toLowerCase()} purchase return draft cannot be discarded`);
  await tx.query(`UPDATE procurement.purchase_return_draft SET status = 'DISCARDED', decision_note = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [
    id,
    reason,
    tx.ctx.actorId,
  ]);
  await audit(tx, 'procurement.return_draft.discard', 'procurement.purchase_return_draft', id, { reason });
  return getReturnDraft(tx, id, scope);
}

export interface ReturnableLine {
  billId: string;
  billNumber: string | null;
  billLineId: string;
  supplierId: string;
  supplierName: string;
  /** What can still be returned from this bill line: billed, less posted returns, less open drafts. */
  open: string;
  warehouseId: string | null;
}
/**
 * The purchase bill line a batch was bought on, with what is still open to return (UC-263). Looks only at POSTED bills of the branch, newest first, and returns the first that still has
 * something open; null when the batch has no posted bill (stock received without a bill, or an opening balance), which is why the AI then proposes no return.
 */
export async function findReturnableBillLine(
  tx: Tx,
  f: { skuId: string; branchId: string; batchId: string },
  scope?: readonly string[],
): Promise<ReturnableLine | null> {
  assertId(f.skuId, 'product');
  assertId(f.branchId, 'branch');
  assertId(f.batchId, 'batch');
  assertInScope(scope, f.branchId, 'branch');
  const r = await tx.query<{
    bill_id: string;
    number: string | null;
    line_id: string;
    supplier_id: string;
    supplier_name: string;
    warehouse_id: string | null;
  }>(
    `SELECT b.id::text AS bill_id, b.number, bl.id::text AS line_id, b.supplier_id::text, s.name AS supplier_name, g.warehouse_id::text
       FROM procurement.purchase_bill_line bl
       JOIN procurement.purchase_bill b ON b.tenant_id = bl.tenant_id AND b.id = bl.bill_id
       JOIN procurement.supplier s ON s.tenant_id = b.tenant_id AND s.id = b.supplier_id
       JOIN procurement.grn_line gl ON gl.tenant_id = bl.tenant_id AND gl.id = bl.grn_line_id
       JOIN procurement.grn g ON g.tenant_id = gl.tenant_id AND g.id = gl.grn_id
      WHERE b.status = 'POSTED' AND b.kind <> 'OPENING' AND b.branch_id = $1 AND bl.sku_id = $2 AND gl.batch_id = $3
      ORDER BY b.invoice_date DESC, b.created_at DESC LIMIT 20`,
    [f.branchId, f.skuId, f.batchId],
  );
  for (const x of r.rows) {
    const q = await openQty(tx, x.line_id);
    if (q && q.open > 0n)
      return {
        billId: x.bill_id,
        billNumber: x.number,
        billLineId: x.line_id,
        supplierId: x.supplier_id,
        supplierName: x.supplier_name,
        open: toFixed(q.open, 6),
        warehouseId: x.warehouse_id,
      };
  }
  return null;
}
