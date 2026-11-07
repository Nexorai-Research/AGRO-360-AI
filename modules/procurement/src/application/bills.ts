import { DomainError, add, cmp, dec, mul, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, assertBranchActive, assertPostingDateOpen, financialYearLabelFor } from '#org';
import { postJournal } from '#finance';
import { addDays, lineTaxable, normInvoice, parseBill, parseReason } from '../domain/procurement.ts';
import type { BillInput } from '../domain/procurement.ts';
import { assertId, assertInScope, assertNotFuture, audit, emit, fieldError, isIntraState, loadSettings, notFound, scopeClause } from './common.ts';
import { priceLine, totalsOf } from './lines.ts';
import type { PricedLine } from './lines.ts';
import { insertGrnDraft, receiveGrn } from './receipts.ts';
import { requireActiveSupplier } from './suppliers.ts';

// UC-101 purchase bill with three-way match, UC-102 direct purchase, UC-297. The bill is matched line by line against the receipt (quantity) and the order (rate, through the receipt's
// unit cost); a bill that is over-billed is BLOCKED, one outside the price tolerance needs a different user to accept the variance, and a posted bill is immutable.
// Posting reverses the GRNI accrual, books input GST, posts any rate difference to purchase price variance and credits the supplier (party ledger).

/** Outstanding of a bill = total - payments allocated - purchase returns against it. Shared by ledger, ageing and payment allocation so they cannot disagree. */
export const outstandingSql = (alias = 'b'): string =>
  `(${alias}.total - coalesce((SELECT sum(a.amount) FROM procurement.payment_allocation a WHERE a.tenant_id = ${alias}.tenant_id AND a.bill_id = ${alias}.id), 0)
                   - coalesce((SELECT sum(r.total) FROM procurement.purchase_return r WHERE r.tenant_id = ${alias}.tenant_id AND r.bill_id = ${alias}.id), 0))`;

export interface BillLineView {
  id: string;
  lineNo: number;
  grnLineId: string | null;
  grnNumber: string | null;
  skuId: string;
  skuCode: string;
  skuName: string;
  qty: string;
  rate: string;
  discountPct: string;
  netUnitCost: string;
  taxable: string;
  taxCode: string | null;
  taxPct: string;
  taxAmount: string;
  lineTotal: string;
  grnValue: string;
  variance: string;
  poRate: string | null;
  matchStatus: string;
  returnedQty: string;
}
export interface BillView {
  id: string;
  kind: string;
  number: string | null;
  supplierId: string;
  supplierName: string;
  branchId: string;
  supplierInvoiceNo: string;
  invoiceDate: string;
  dueDate: string;
  status: string;
  matchStatus: string;
  matchNotes: unknown[];
  overrideBy: string | null;
  overrideReason: string | null;
  intraState: boolean;
  subtotal: string;
  taxTotal: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
  varianceTotal: string;
  grniTotal: string;
  paid: string;
  returned: string;
  outstanding: string;
  paymentStatus: string;
  notes: string | null;
  createdBy: string;
  version: number;
  lines: BillLineView[];
}
const BCOLS = `b.id, b.kind, b.number, b.supplier_id, s.name AS supplier_name, b.branch_id, b.supplier_invoice_no, to_char(b.invoice_date,'YYYY-MM-DD') AS invoice_date,
  to_char(b.due_date,'YYYY-MM-DD') AS due_date, b.status, b.match_status, b.match_notes, b.override_by, b.override_reason, b.intra_state, b.subtotal::text, b.tax_total::text, b.cgst::text,
  b.sgst::text, b.igst::text, b.total::text, b.variance_total::text, b.grni_total::text, b.notes, b.created_by, b.version,
  coalesce((SELECT sum(a.amount) FROM procurement.payment_allocation a WHERE a.tenant_id = b.tenant_id AND a.bill_id = b.id), 0)::text AS paid,
  coalesce((SELECT sum(r.total) FROM procurement.purchase_return r WHERE r.tenant_id = b.tenant_id AND r.bill_id = b.id), 0)::text AS returned,
  ${outstandingSql('b')}::text AS outstanding`;
const BFROM = `procurement.purchase_bill b JOIN procurement.supplier s ON s.tenant_id = b.tenant_id AND s.id = b.supplier_id`;
const LCOLS = `l.id, l.line_no, l.grn_line_id, g.number AS grn_number, l.sku_id, k.code AS sku_code, k.name AS sku_name, l.qty::text, l.rate::text, l.discount_pct::text, l.net_unit_cost::text,
  l.taxable::text, l.tax_code, l.tax_pct::text, l.tax_amount::text, l.line_total::text, l.grn_value::text, l.variance::text, l.po_rate::text, l.match_status,
  coalesce((SELECT sum(rl.qty) FROM procurement.purchase_return_line rl WHERE rl.tenant_id = l.tenant_id AND rl.bill_line_id = l.id), 0)::text AS returned_qty`;
const paymentStatus = (r: Record<string, unknown>): string => {
  if (r.status !== 'POSTED') return 'UNPOSTED';
  const out = dec(r.outstanding as string);
  return out <= 0n ? 'PAID' : out < dec(r.total as string) ? 'PART_PAID' : 'UNPAID';
};
const bview = (r: Record<string, unknown>): Omit<BillView, 'lines'> => ({
  id: r.id as string,
  kind: r.kind as string,
  number: r.number as string | null,
  supplierId: r.supplier_id as string,
  supplierName: r.supplier_name as string,
  branchId: r.branch_id as string,
  supplierInvoiceNo: r.supplier_invoice_no as string,
  invoiceDate: r.invoice_date as string,
  dueDate: r.due_date as string,
  status: r.status as string,
  matchStatus: r.match_status as string,
  matchNotes: (r.match_notes as unknown[]) ?? [],
  overrideBy: r.override_by as string | null,
  overrideReason: r.override_reason as string | null,
  intraState: r.intra_state as boolean,
  subtotal: r.subtotal as string,
  taxTotal: r.tax_total as string,
  cgst: r.cgst as string,
  sgst: r.sgst as string,
  igst: r.igst as string,
  total: r.total as string,
  varianceTotal: r.variance_total as string,
  grniTotal: r.grni_total as string,
  paid: r.paid as string,
  returned: r.returned as string,
  outstanding: r.outstanding as string,
  paymentStatus: paymentStatus(r),
  notes: r.notes as string | null,
  createdBy: r.created_by as string,
  version: r.version as number,
});
const lview = (r: Record<string, unknown>): BillLineView => ({
  id: r.id as string,
  lineNo: r.line_no as number,
  grnLineId: r.grn_line_id as string | null,
  grnNumber: r.grn_number as string | null,
  skuId: r.sku_id as string,
  skuCode: r.sku_code as string,
  skuName: r.sku_name as string,
  qty: r.qty as string,
  rate: r.rate as string,
  discountPct: r.discount_pct as string,
  netUnitCost: r.net_unit_cost as string,
  taxable: r.taxable as string,
  taxCode: r.tax_code as string | null,
  taxPct: r.tax_pct as string,
  taxAmount: r.tax_amount as string,
  lineTotal: r.line_total as string,
  grnValue: r.grn_value as string,
  variance: r.variance as string,
  poRate: r.po_rate as string | null,
  matchStatus: r.match_status as string,
  returnedQty: r.returned_qty as string,
});

export async function getBill(tx: Tx, id: string, scope?: readonly string[]): Promise<BillView> {
  assertId(id, 'purchase bill');
  const h = await tx.query(`SELECT ${BCOLS} FROM ${BFROM} WHERE b.id = $1`, [id]);
  if (!h.rows[0]) throw notFound('purchase bill');
  assertInScope(scope, h.rows[0].branch_id, 'purchase bill');
  const ls = await tx.query(
    `SELECT ${LCOLS} FROM procurement.purchase_bill_line l JOIN catalogue.sku k ON k.tenant_id = l.tenant_id AND k.id = l.sku_id
       LEFT JOIN procurement.grn_line gl ON gl.tenant_id = l.tenant_id AND gl.id = l.grn_line_id LEFT JOIN procurement.grn g ON g.tenant_id = gl.tenant_id AND g.id = gl.grn_id
      WHERE l.bill_id = $1 ORDER BY l.line_no`,
    [id],
  );
  return { ...bview(h.rows[0]), lines: ls.rows.map(lview) };
}

export async function listBills(
  tx: Tx,
  f: {
    supplierId?: string;
    status?: string;
    matchStatus?: string;
    open?: boolean;
    from?: string;
    to?: string;
    branchId?: string;
    limit?: number;
    scope?: readonly string[];
  } = {},
): Promise<Omit<BillView, 'lines'>[]> {
  const p: unknown[] = [];
  let where = `WHERE b.kind <> 'OPENING'` + scopeClause(f.scope, 'b.branch_id', p);
  for (const [col, v] of [
    ['b.supplier_id::text', f.supplierId],
    ['b.status', f.status],
    ['b.match_status', f.matchStatus],
    ['b.branch_id::text', f.branchId],
  ] as const) {
    if (!v) continue;
    p.push(v);
    where += ` AND ${col} = $${p.length}`;
  }
  if (f.from) {
    p.push(f.from);
    where += ` AND b.invoice_date >= $${p.length}::date`;
  }
  if (f.to) {
    p.push(f.to);
    where += ` AND b.invoice_date <= $${p.length}::date`;
  }
  if (f.open) where += ` AND b.status = 'POSTED' AND ${outstandingSql('b')} > 0`;
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  const r = await tx.query(`SELECT ${BCOLS} FROM ${BFROM} ${where} ORDER BY b.invoice_date DESC, b.created_at DESC LIMIT $${p.length}`, p);
  return r.rows.map(bview);
}

type MatchStatus = 'MATCHED' | 'VARIANCE' | 'BLOCKED';
const worst = (a: MatchStatus, b: MatchStatus): MatchStatus =>
  a === 'BLOCKED' || b === 'BLOCKED' ? 'BLOCKED' : a === 'VARIANCE' || b === 'VARIANCE' ? 'VARIANCE' : 'MATCHED';

interface MatchLine {
  grnLineId: string;
  skuId: string;
  qty: string;
  rate: string;
  discountPct: string;
}
interface Evaluated {
  priced: PricedLine;
  grnValue: string;
  variance: string;
  poRate: string | null;
  status: MatchStatus;
  notes: { lineNo: number; issue: string; detail: string }[];
}

/**
 * The three-way match for one bill line (D2704 section 9): receipt must be posted and for the same supplier; billed quantity cannot exceed what was accepted and not yet billed
 * (other bills count; `countDrafts` false at posting so a draft that was never posted cannot block the posting bill); the billed net rate is compared with the receipt's unit cost
 * (= the order's net rate) within the franchise's price tolerance. The variance in value is always computed and posted to purchase price variance.
 */
async function evaluateLine(
  tx: Tx,
  ctx: { billId: string | null; supplierId: string; invoiceDate: string; tolerancePct: string; countDrafts: boolean },
  l: MatchLine,
  lineNo: number,
): Promise<Evaluated> {
  const g = await tx.query<{ accepted_qty: string; unit_cost: string; sku_id: string; status: string; supplier_id: string; po_rate: string | null }>(
    `SELECT l.accepted_qty::text, l.unit_cost::text, l.sku_id::text, g.status, g.supplier_id::text, pl.rate::text AS po_rate
       FROM procurement.grn_line l JOIN procurement.grn g ON g.tenant_id = l.tenant_id AND g.id = l.grn_id
       LEFT JOIN procurement.purchase_order_line pl ON pl.tenant_id = l.tenant_id AND pl.id = l.po_line_id WHERE l.id = $1 FOR UPDATE OF l`,
    [l.grnLineId],
  );
  const row = g.rows[0];
  if (!row) throw fieldError(`lines[${lineNo - 1}].grnLineId`, 'goods receipt line not found');
  if (row.status !== 'RECEIVED')
    throw new DomainError('GRN_NOT_POSTED', `line ${lineNo}: the goods receipt is ${row.status.toLowerCase()}; bill only posted receipts`);
  if (row.supplier_id !== ctx.supplierId) throw fieldError(`lines[${lineNo - 1}].grnLineId`, 'belongs to a receipt from a different supplier');
  const used = await tx.query<{ qty: string }>(
    `SELECT coalesce(sum(bl.qty), 0)::text AS qty FROM procurement.purchase_bill_line bl JOIN procurement.purchase_bill b ON b.tenant_id = bl.tenant_id AND b.id = bl.bill_id
      WHERE bl.grn_line_id = $1 AND ($2::uuid IS NULL OR b.id <> $2) ${ctx.countDrafts ? '' : `AND b.status = 'POSTED'`}`,
    [l.grnLineId, ctx.billId],
  );
  const available = sub(dec(row.accepted_qty), dec(used.rows[0]!.qty));
  const priced = await priceLine(tx, {
    skuId: row.sku_id,
    qty: l.qty,
    rate: l.rate,
    discountPct: l.discountPct,
    onDate: ctx.invoiceDate,
    field: `lines[${lineNo - 1}]`,
  });
  const grnValue = lineTaxable(l.qty, row.unit_cost);
  const variance = toFixed(sub(dec(priced.taxable), dec(grnValue)), 4);
  const notes: Evaluated['notes'] = [];
  let status: MatchStatus = 'MATCHED';
  if (dec(l.qty) > available) {
    status = 'BLOCKED';
    notes.push({
      lineNo,
      issue: 'QTY_OVER_RECEIPT',
      detail: `billed ${l.qty} but only ${toFixed(available > 0n ? available : 0n, 6)} accepted and not yet billed`,
    });
  }
  const diff = dec(priced.netUnitCost) - dec(row.unit_cost);
  const absDiff = diff < 0n ? -diff : diff;
  if (absDiff > 0n) {
    const beyond = dec(row.unit_cost) === 0n ? true : cmp(mul(absDiff, dec('100')), mul(dec(ctx.tolerancePct), dec(row.unit_cost))) > 0;
    if (beyond) {
      status = worst(status, 'VARIANCE');
      notes.push({
        lineNo,
        issue: 'RATE_VARIANCE',
        detail: `billed net rate ${priced.netUnitCost} against the ordered ${row.unit_cost} (tolerance ${ctx.tolerancePct}%)`,
      });
    }
  }
  return { priced, grnValue, variance, poRate: row.po_rate, status, notes };
}

async function assertNotDuplicate(tx: Tx, supplierId: string, fy: string, invoiceNo: string): Promise<void> {
  const d = await tx.query<{ id: string }>(`SELECT id::text FROM procurement.purchase_bill WHERE supplier_id = $1 AND fy_label = $2 AND invoice_norm = $3`, [
    supplierId,
    fy,
    normInvoice(invoiceNo),
  ]);
  if (d.rows[0])
    throw new DomainError('DUPLICATE_INVOICE', `supplier invoice ${invoiceNo} is already entered for this supplier in ${fy}`, { billId: d.rows[0].id });
}

async function loadSupplier(tx: Tx, id: string): Promise<{ stateCode: string; creditDays: number }> {
  const r = await tx.query<{ state_code: string; credit_days: number }>(`SELECT state_code, credit_days FROM procurement.supplier WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('supplier');
  return { stateCode: r.rows[0].state_code, creditDays: r.rows[0].credit_days };
}

/** UC-101: enter a supplier bill against posted receipts. Stored as DRAFT with its match result; nothing is booked until it is posted. */
export async function createBill(tx: Tx, body: unknown, scope?: readonly string[]): Promise<BillView> {
  const input = parseBill(body, false);
  await assertNotFuture(tx, input.invoiceDate, 'invoiceDate', 'the supplier invoice date');
  assertInScope(scope, input.branchId, 'branch');
  await assertBranchActive(tx, input.branchId);
  const sup = await loadSupplier(tx, input.supplierId);
  const fy = await financialYearLabelFor(tx, input.invoiceDate);
  if (!fy) throw new DomainError('NO_FINANCIAL_YEAR', `no financial year covers ${input.invoiceDate}`);
  await assertNotDuplicate(tx, input.supplierId, fy, input.supplierInvoiceNo);
  const seen = new Set<string>();
  for (const [i, l] of input.lines.entries()) {
    if (seen.has(l.grnLineId!)) throw fieldError(`lines[${i}].grnLineId`, 'the receipt line appears twice');
    seen.add(l.grnLineId!);
  }
  const st = await loadSettings(tx);
  const intra = await isIntraState(tx, input.branchId, sup.stateCode);
  const id = uuidv7();
  const evals: Evaluated[] = [];
  for (const [i, l] of input.lines.entries())
    evals.push(
      await evaluateLine(
        tx,
        { billId: null, supplierId: input.supplierId, invoiceDate: input.invoiceDate, tolerancePct: st.priceTolerancePct, countDrafts: true },
        { grnLineId: l.grnLineId!, skuId: '', qty: l.qty, rate: l.rate, discountPct: l.discountPct },
        i + 1,
      ),
    );
  await insertBill(tx, {
    id,
    kind: 'BILL',
    input,
    fy,
    dueDate: input.dueDate ?? addDays(input.invoiceDate, sup.creditDays),
    intra,
    evals,
    grnLineIds: input.lines.map((l) => l.grnLineId!),
  });
  await audit(tx, 'procurement.bill.create', 'procurement.purchase_bill', id, {
    supplierId: input.supplierId,
    invoiceNo: input.supplierInvoiceNo,
    lines: evals.length,
  });
  return getBill(tx, id, scope);
}

async function insertBill(
  tx: Tx,
  p: { id: string; kind: 'BILL' | 'DIRECT'; input: BillInput; fy: string; dueDate: string; intra: boolean; evals: Evaluated[]; grnLineIds: string[] },
): Promise<void> {
  const totals = totalsOf(
    p.evals.map((e) => e.priced),
    p.intra,
  );
  let status: MatchStatus = 'MATCHED';
  let variance = 0n;
  let grni = 0n;
  for (const e of p.evals) {
    status = worst(status, e.status);
    variance = add(variance, dec(e.variance));
    grni = add(grni, dec(e.grnValue));
  }
  await tx.query(
    `INSERT INTO procurement.purchase_bill (tenant_id, id, kind, supplier_id, branch_id, supplier_invoice_no, invoice_norm, invoice_date, due_date, fy_label, match_status, match_notes, intra_state,
        subtotal, tax_total, cgst, sgst, igst, total, variance_total, grni_total, notes, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::date, $8::date, $9, $10, $11::jsonb, $12, $13::numeric, $14::numeric, $15::numeric, $16::numeric, $17::numeric, $18::numeric,
        $19::numeric, $20::numeric, $21, $22)`,
    [
      p.id,
      p.kind,
      p.input.supplierId,
      p.input.branchId,
      p.input.supplierInvoiceNo,
      normInvoice(p.input.supplierInvoiceNo),
      p.input.invoiceDate,
      p.dueDate,
      p.fy,
      status,
      JSON.stringify(p.evals.flatMap((e) => e.notes)),
      p.intra,
      totals.subtotal,
      totals.taxTotal,
      totals.cgst,
      totals.sgst,
      totals.igst,
      totals.total,
      toFixed(variance, 4),
      toFixed(grni, 4),
      p.input.notes,
      tx.ctx.actorId,
    ],
  );
  for (const [i, e] of p.evals.entries()) {
    await tx.query(
      `INSERT INTO procurement.purchase_bill_line (tenant_id, id, bill_id, line_no, grn_line_id, sku_id, qty, rate, discount_pct, net_unit_cost, taxable, tax_code, tax_pct, tax_amount, line_total,
          grn_value, variance, po_rate, match_status)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7::numeric, $8::numeric, $9::numeric, $10::numeric, $11, $12::numeric, $13::numeric, $14::numeric, $15::numeric, $16::numeric, $17::numeric, $18)`,
      [
        uuidv7(),
        p.id,
        i + 1,
        p.grnLineIds[i],
        e.priced.skuId,
        e.priced.qty,
        e.priced.rate,
        e.priced.discountPct,
        e.priced.netUnitCost,
        e.priced.taxable,
        e.priced.taxCode,
        e.priced.taxPct,
        e.priced.taxAmount,
        e.priced.lineTotal,
        e.grnValue,
        e.variance,
        e.poRate,
        e.status,
      ],
    );
  }
}

/** A different user (purchase.bill.override) accepts a rate variance, with a reason; a BLOCKED bill (over-billed) cannot be overridden - fix the quantities. */
export async function overrideVariance(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<BillView> {
  const reason = parseReason(body);
  const b = await tx.query<{ status: string; match_status: string; created_by: string; branch_id: string }>(
    `SELECT status, match_status, created_by::text, branch_id::text FROM procurement.purchase_bill WHERE id = $1 FOR UPDATE`,
    [id],
  );
  const row = b.rows[0];
  if (!row) throw notFound('purchase bill');
  assertInScope(scope, row.branch_id, 'purchase bill');
  if (row.status !== 'DRAFT') throw new DomainError('BILL_INVALID_STATE', 'a posted bill cannot take an override');
  if (row.match_status === 'BLOCKED')
    throw new DomainError('BILL_BLOCKED', 'the bill bills more than was received; correct the quantities, an override cannot fix that');
  if (row.match_status === 'MATCHED') throw new DomainError('BILL_NO_VARIANCE', 'the bill matched; there is no variance to accept');
  if (row.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL', 'the person who entered the bill cannot accept its variance');
  await tx.query(`UPDATE procurement.purchase_bill SET override_by = $2, override_reason = $3, version = version + 1 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
    reason,
  ]);
  await audit(tx, 'procurement.bill.override', 'procurement.purchase_bill', id, { reason });
  return getBill(tx, id, scope);
}

export async function discardBill(tx: Tx, id: string, scope?: readonly string[]): Promise<void> {
  const b = await tx.query<{ status: string; branch_id: string }>(`SELECT status, branch_id::text FROM procurement.purchase_bill WHERE id = $1 FOR UPDATE`, [
    id,
  ]);
  if (!b.rows[0]) throw notFound('purchase bill');
  assertInScope(scope, b.rows[0].branch_id, 'purchase bill');
  if (b.rows[0].status !== 'DRAFT') throw new DomainError('BILL_INVALID_STATE', 'a posted bill is immutable; correct it with a purchase return');
  await tx.query(`DELETE FROM procurement.purchase_bill_line WHERE bill_id = $1`, [id]);
  await tx.query(`DELETE FROM procurement.purchase_bill WHERE id = $1`, [id]);
  await audit(tx, 'procurement.bill.discard', 'procurement.purchase_bill', id);
}

/** Post the bill (UC-101 step 4): re-evaluates the match against the current state, then books GRNI release, input GST, price variance and the supplier credit in one transaction. */
export async function postBill(tx: Tx, id: string, scope?: readonly string[]): Promise<BillView> {
  const h = await tx.query<{
    status: string;
    kind: string;
    supplier_id: string;
    branch_id: string;
    invoice_date: string;
    fy_label: string;
    override_by: string | null;
    supplier_invoice_no: string;
    total: string;
  }>(
    `SELECT status, kind, supplier_id::text, branch_id::text, to_char(invoice_date,'YYYY-MM-DD') AS invoice_date, fy_label, override_by::text, supplier_invoice_no, total::text FROM procurement.purchase_bill WHERE id = $1 FOR UPDATE`,
    [id],
  );
  const b = h.rows[0];
  if (!b) throw notFound('purchase bill');
  assertInScope(scope, b.branch_id, 'purchase bill');
  if (b.status !== 'DRAFT') throw new DomainError('BILL_INVALID_STATE', 'the bill is already posted');
  const st = await loadSettings(tx);
  const ls = await tx.query<{ id: string; line_no: number; grn_line_id: string; sku_id: string; qty: string; rate: string; discount_pct: string }>(
    `SELECT id::text, line_no, grn_line_id::text, sku_id::text, qty::text, rate::text, discount_pct::text FROM procurement.purchase_bill_line WHERE bill_id = $1 ORDER BY line_no`,
    [id],
  );
  let status: MatchStatus = 'MATCHED';
  let grni = 0n;
  let variance = 0n;
  let tax = 0n;
  let taxable = 0n;
  const evals: Evaluated[] = [];
  for (const l of ls.rows) {
    const e = await evaluateLine(
      tx,
      { billId: id, supplierId: b.supplier_id, invoiceDate: b.invoice_date, tolerancePct: st.priceTolerancePct, countDrafts: false },
      { grnLineId: l.grn_line_id, skuId: l.sku_id, qty: l.qty, rate: l.rate, discountPct: l.discount_pct },
      l.line_no,
    );
    evals.push(e);
    status = worst(status, e.status);
    grni = add(grni, dec(e.grnValue));
    variance = add(variance, dec(e.variance));
    tax = add(tax, dec(e.priced.taxAmount));
    taxable = add(taxable, dec(e.priced.taxable));
  }
  if (status === 'BLOCKED')
    throw new DomainError('BILL_BLOCKED', 'the bill bills more than was received and not yet billed', { notes: evals.flatMap((e) => e.notes) });
  if (status === 'VARIANCE' && !b.override_by)
    throw new DomainError('BILL_VARIANCE_UNAPPROVED', 'the bill is outside the price tolerance; a different user must accept the variance first', {
      notes: evals.flatMap((e) => e.notes),
    });
  const period = await assertPostingDateOpen(tx, b.invoice_date);
  const total = toFixed(add(taxable, tax), 4);
  const lines = [
    ...(grni > 0n ? [{ accountCode: '2100', debit: toFixed(grni, 4), branchId: b.branch_id }] : []),
    ...(variance > 0n
      ? [{ accountCode: '5040', debit: toFixed(variance, 4), branchId: b.branch_id }]
      : variance < 0n
        ? [{ accountCode: '5040', credit: toFixed(-variance, 4), branchId: b.branch_id }]
        : []),
    ...(tax > 0n ? [{ accountCode: '1300', debit: toFixed(tax, 4), branchId: b.branch_id }] : []),
    { accountCode: '2010', credit: total, branchId: b.branch_id, partyType: 'SUPPLIER' as const, partyId: b.supplier_id },
  ];
  await postJournal(tx, { journalDate: b.invoice_date, sourceType: 'procurement.bill', sourceId: id, purpose: 'BILL', lines });
  const number = await allocateNumber(tx, { branchId: b.branch_id, docType: 'PURCHASE_BILL', fy: period.fyLabel });
  await tx.query(
    `UPDATE procurement.purchase_bill SET status = 'POSTED', number = $2, match_status = $3, variance_total = $4::numeric, grni_total = $5::numeric, posted_by = $6, posted_at = now(), version = version + 1 WHERE id = $1`,
    [id, number, status, toFixed(variance, 4), toFixed(grni, 4), tx.ctx.actorId],
  );
  await audit(tx, 'procurement.bill.post', 'procurement.purchase_bill', id, { number, total, variance: toFixed(variance, 4) });
  await emit(tx, 'PurchaseBill', id, 'BillMatched', { billId: id, number, supplierId: b.supplier_id, total, matchStatus: status });
  return getBill(tx, id, scope);
}

/**
 * UC-102 direct purchase: one transaction books the stock receipt (batch, expiry, GRNI), the matching bill, and the accounting - the same result as order + receipt + bill. Switched off by
 * the franchise setting for those that require a purchase order.
 */
export async function directPurchase(tx: Tx, body: unknown, scope?: readonly string[]): Promise<BillView> {
  const st = await loadSettings(tx);
  if (!st.allowDirectPurchase) throw new DomainError('DIRECT_PURCHASE_DISABLED', 'this franchise requires a purchase order; direct purchase is switched off');
  const input = parseBill(body, true);
  await assertNotFuture(tx, input.invoiceDate, 'invoiceDate', 'the supplier invoice date');
  for (const [i, l] of input.lines.entries()) await assertNotFuture(tx, l.mfgDate, `lines[${i}].mfgDate`, 'the manufacturing date');
  assertInScope(scope, input.branchId, 'branch');
  const sup = await requireActiveSupplier(tx, input.supplierId);
  const fy = await financialYearLabelFor(tx, input.invoiceDate);
  if (!fy) throw new DomainError('NO_FINANCIAL_YEAR', `no financial year covers ${input.invoiceDate}`);
  await assertNotDuplicate(tx, input.supplierId, fy, input.supplierInvoiceNo);
  const priced: PricedLine[] = [];
  for (const [i, l] of input.lines.entries())
    priced.push(
      await priceLine(tx, {
        skuId: l.skuId!,
        qty: l.qty,
        ...(l.uomId ? { uomId: l.uomId } : {}),
        rate: l.rate,
        discountPct: l.discountPct,
        onDate: input.invoiceDate,
        field: `lines[${i}]`,
      }),
    );
  const draft = await insertGrnDraft(
    tx,
    {
      poId: null,
      supplierId: input.supplierId,
      branchId: input.branchId,
      warehouseId: input.warehouseId!,
      rejectWarehouseId: null,
      receiptDate: input.invoiceDate,
      challanNo: input.supplierInvoiceNo.slice(0, 60),
      notes: 'Direct purchase',
      lines: input.lines.map((l, i) => ({
        poLineId: null,
        skuId: l.skuId!,
        uomId: null,
        receivedQty: priced[i]!.qty,
        acceptedQty: null,
        rejectedQty: '0.000000',
        damagedQty: '0.000000',
        freeQty: '0.000000',
        rejectReason: null,
        unitCost: priced[i]!.netUnitCost,
        batchNo: l.batchNo ?? null,
        mfgDate: l.mfgDate ?? null,
        expiryDate: l.expiryDate ?? null,
      })),
    },
    { direct: true, ...(scope ? { scope } : {}) },
  );
  await receiveGrn(tx, draft.id, scope, { skipExceptions: true });
  const intra = await isIntraState(tx, input.branchId, sup.stateCode);
  const evals: Evaluated[] = priced.map((p) => ({ priced: p, grnValue: p.taxable, variance: '0.0000', poRate: null, status: 'MATCHED', notes: [] }));
  const id = uuidv7();
  await insertBill(tx, {
    id,
    kind: 'DIRECT',
    input,
    fy,
    dueDate: input.dueDate ?? addDays(input.invoiceDate, sup.creditDays),
    intra,
    evals,
    grnLineIds: draft.lineIds,
  });
  const bill = await postBill(tx, id, scope);
  await audit(tx, 'procurement.bill.direct', 'procurement.purchase_bill', id, { grnId: draft.id, number: bill.number });
  return bill;
}
