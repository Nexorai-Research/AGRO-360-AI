import { createHash, randomBytes } from 'node:crypto';
import { DomainError, UUID_RE, add, dec, toFixed, uuidv7, writeAudit, withTenant } from '#kernel';
import type { Pool, Tx } from '#kernel';
import { getBranch, getCompanyProfile, getPrintTemplate, listLicences } from '#org';
import { amountInWords } from '#compliance';
import { customerAliases } from '#customer';

// Reading and presenting what sales wrote: invoice view and list (UC-111), purchase history (UC-148), print and share (UC-120), the sales register and HSN summary (UC-139 / UC-203).

const notFound = (w: string): DomainError => new DomainError('NOT_FOUND', `${w} not found`);
const inScope = (scope: readonly string[] | undefined, branchId: string, what: string): void => {
  if (scope && scope.length > 0 && !scope.includes(branchId)) throw notFound(what);
};
const ilike = (s: string): string => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export interface InvoiceView {
  id: string;
  number: string;
  docType: string;
  status: string;
  branchId: string;
  invoiceDate: string;
  customerId: string | null;
  customerName: string | null;
  customerGstin: string | null;
  placeOfSupply: string | null;
  isB2b: boolean;
  tenderMode: string;
  subtotal: string;
  discountTotal: string;
  cgstTotal: string;
  sgstTotal: string;
  igstTotal: string;
  taxTotal: string;
  roundOff: string;
  total: string;
  creditAmount: string;
  dueDate: string | null;
  finalizedBy: string | null;
  finalizedAt: string;
  cancelReason: string | null;
  lines: {
    id: string;
    lineNo: number;
    skuId: string;
    skuCode: string;
    skuName: string;
    hsnCode: string | null;
    warehouseId: string;
    batchId: string;
    batchNo: string | null;
    expiryDate: string | null;
    qty: string;
    unitPrice: string;
    grossAmount: string;
    discountAmount: string;
    taxable: string;
    ratePct: string;
    cgst: string;
    sgst: string;
    igst: string;
    total: string;
    returned: string;
    priceOverridden: boolean;
  }[];
  payments: { mode: string; amount: string; tendered: string; reference: string | null }[];
  returns: { id: string; number: string; total: string }[];
}
const ICOLS = `i.id::text, i.number, i.doc_type, i.status, i.branch_id::text, to_char(i.invoice_date,'YYYY-MM-DD') AS d, i.customer_id::text, i.customer_name, i.customer_gstin, i.place_of_supply, i.is_b2b, i.tender_mode,
  i.subtotal::text, i.discount_total::text, i.cgst_total::text, i.sgst_total::text, i.igst_total::text, i.tax_total::text, i.round_off::text, i.total::text, i.credit_amount::text, to_char(i.due_date,'YYYY-MM-DD') AS due,
  i.finalized_by::text, i.finalized_at, i.cancel_reason`;

export async function getInvoice(tx: Tx, id: string, scope?: readonly string[]): Promise<InvoiceView> {
  if (!UUID_RE.test(id)) throw notFound('invoice');
  const h = (await tx.query(`SELECT ${ICOLS} FROM sales.invoice i WHERE i.id = $1`, [id])).rows[0];
  if (!h) throw notFound('invoice');
  inScope(scope, h.branch_id, 'invoice');
  const ls = await tx.query(
    `SELECT l.id::text, l.line_no, l.sku_id::text, coalesce(l.sku_code, k.code) AS sku_code, coalesce(l.sku_name, k.name) AS sku_name, l.hsn_code, l.warehouse_id::text, l.batch_id::text, b.batch_no, to_char(b.expiry_date,'YYYY-MM-DD') AS expiry, l.qty_base::text, l.unit_price::text,
            l.gross_amount::text, l.discount_amount::text, l.taxable_value::text, l.tax_rate_pct::text, l.cgst::text, l.sgst::text, l.igst::text, l.line_total::text, l.price_overridden,
            coalesce((SELECT sum(rl.qty_base) FROM sales.sales_return_line rl WHERE rl.tenant_id = l.tenant_id AND rl.invoice_line_id = l.id), 0)::text AS returned
       FROM sales.invoice_line l JOIN catalogue.sku k ON k.tenant_id = l.tenant_id AND k.id = l.sku_id LEFT JOIN inventory.batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id WHERE l.invoice_id = $1 ORDER BY l.line_no`,
    [id],
  );
  const ps = await tx.query(`SELECT mode_code, amount::text, tendered::text, reference FROM sales.invoice_payment WHERE invoice_id = $1 ORDER BY id`, [id]);
  const rs = await tx.query(`SELECT id::text, number, total::text FROM sales.sales_return WHERE invoice_id = $1 ORDER BY created_at`, [id]);
  return {
    id: h.id,
    number: h.number,
    docType: h.doc_type,
    status: h.status,
    branchId: h.branch_id,
    invoiceDate: h.d,
    customerId: h.customer_id,
    customerName: h.customer_name,
    customerGstin: h.customer_gstin,
    placeOfSupply: h.place_of_supply,
    isB2b: h.is_b2b,
    tenderMode: h.tender_mode,
    subtotal: h.subtotal,
    discountTotal: h.discount_total,
    cgstTotal: h.cgst_total,
    sgstTotal: h.sgst_total,
    igstTotal: h.igst_total,
    taxTotal: h.tax_total,
    roundOff: h.round_off,
    total: h.total,
    creditAmount: h.credit_amount,
    dueDate: h.due,
    finalizedBy: h.finalized_by,
    finalizedAt: new Date(h.finalized_at).toISOString(),
    cancelReason: h.cancel_reason,
    lines: ls.rows.map((x) => ({
      id: x.id,
      lineNo: x.line_no,
      skuId: x.sku_id,
      skuCode: x.sku_code,
      skuName: x.sku_name,
      hsnCode: x.hsn_code,
      warehouseId: x.warehouse_id,
      batchId: x.batch_id,
      batchNo: x.batch_no,
      expiryDate: x.expiry,
      qty: x.qty_base,
      unitPrice: x.unit_price,
      grossAmount: x.gross_amount,
      discountAmount: x.discount_amount,
      taxable: x.taxable_value,
      ratePct: x.tax_rate_pct,
      cgst: x.cgst,
      sgst: x.sgst,
      igst: x.igst,
      total: x.line_total,
      returned: x.returned,
      priceOverridden: x.price_overridden,
    })),
    payments: ps.rows.map((x) => ({ mode: x.mode_code, amount: x.amount, tendered: x.tendered, reference: x.reference })),
    returns: rs.rows.map((x) => ({ id: x.id, number: x.number, total: x.total })),
  };
}

export interface InvoiceFilter {
  from?: string | undefined;
  to?: string | undefined;
  branchId?: string | undefined;
  customerId?: string | undefined;
  cashierId?: string | undefined;
  status?: string | undefined;
  q?: string | undefined;
  limit?: number | undefined;
  offset?: number | undefined;
  scope?: readonly string[] | undefined;
}
function invoiceWhere(f: InvoiceFilter, p: unknown[]): string {
  let where = 'WHERE true';
  if (f.scope && f.scope.length) {
    p.push([...f.scope]);
    where += ` AND i.branch_id = ANY($${p.length}::uuid[])`;
  }
  const eq = (col: string, v: string | undefined): void => {
    if (!v) return;
    p.push(v);
    where += ` AND ${col} = $${p.length}`;
  };
  eq('i.branch_id::text', f.branchId);
  eq('i.customer_id::text', f.customerId);
  eq('i.finalized_by::text', f.cashierId);
  eq('i.status', f.status);
  if (f.from) {
    p.push(f.from);
    where += ` AND i.invoice_date >= $${p.length}::date`;
  }
  if (f.to) {
    p.push(f.to);
    where += ` AND i.invoice_date <= $${p.length}::date`;
  }
  if (f.q?.trim()) {
    p.push(ilike(f.q.trim()));
    where += ` AND (i.number ILIKE $${p.length} OR i.customer_name ILIKE $${p.length})`;
  }
  return where;
}
export async function listInvoices(tx: Tx, f: InvoiceFilter = {}) {
  const p: unknown[] = [];
  const where = invoiceWhere(f, p);
  p.push(Math.min(Math.max(f.limit ?? 50, 1), 500), Math.max(f.offset ?? 0, 0));
  const r = await tx.query(
    `SELECT ${ICOLS}, (SELECT coalesce(array_agg(DISTINCT pm.mode_code::text ORDER BY pm.mode_code::text), '{}') FROM sales.invoice_payment pm WHERE pm.invoice_id = i.id AND pm.amount > 0) AS pay_modes
       FROM sales.invoice i ${where} ORDER BY i.invoice_date DESC, i.finalized_at DESC LIMIT $${p.length - 1} OFFSET $${p.length}`,
    p,
  );
  return r.rows.map((h) => ({
    id: h.id as string,
    number: h.number as string,
    docType: h.doc_type as string,
    status: h.status as string,
    branchId: h.branch_id as string,
    invoiceDate: h.d as string,
    customerId: h.customer_id as string | null,
    customerName: h.customer_name as string | null,
    tenderMode: h.tender_mode as string,
    // every way money came in on the bill (CASH, UPI_MANUAL, ...); the part on credit is creditAmount
    payModes: (h.pay_modes ?? []) as string[],
    total: h.total as string,
    creditAmount: h.credit_amount as string,
  }));
}
/** UC-148: what a customer bought (invoices and their returns), franchise-wide unless the caller is branch-scoped. */
export async function customerPurchases(
  tx: Tx,
  customerId: string,
  f: { from?: string; to?: string; skuId?: string; limit?: number; offset?: number; scope?: readonly string[] } = {},
) {
  if (!UUID_RE.test(customerId)) throw notFound('customer');
  // M08 UC-154: invoices stay under the id they were issued to; a merged customer's history is read through everything merged into it
  const p: unknown[] = [await customerAliases(tx, customerId)];
  let where = 'WHERE i.customer_id = ANY($1::uuid[])';
  if (f.scope && f.scope.length) {
    p.push([...f.scope]);
    where += ` AND i.branch_id = ANY($${p.length}::uuid[])`;
  }
  if (f.from) {
    p.push(f.from);
    where += ` AND i.invoice_date >= $${p.length}::date`;
  }
  if (f.to) {
    p.push(f.to);
    where += ` AND i.invoice_date <= $${p.length}::date`;
  }
  if (f.skuId) {
    p.push(f.skuId);
    where += ` AND l.sku_id::text = $${p.length}`;
  }
  p.push(Math.min(Math.max(f.limit ?? 100, 1), 500), Math.max(f.offset ?? 0, 0));
  return (
    await tx.query(
      `SELECT i.id::text AS invoice_id, i.number, to_char(i.invoice_date,'YYYY-MM-DD') AS d, i.status, coalesce(l.sku_code, k.code) AS sku_code, coalesce(l.sku_name, k.name) AS sku_name, l.qty_base::text AS qty, l.unit_price::text, l.line_total::text, b.batch_no,
            coalesce((SELECT sum(rl.qty_base) FROM sales.sales_return_line rl WHERE rl.tenant_id = l.tenant_id AND rl.invoice_line_id = l.id), 0)::text AS returned
       FROM sales.invoice i JOIN sales.invoice_line l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id JOIN catalogue.sku k ON k.tenant_id = l.tenant_id AND k.id = l.sku_id
       LEFT JOIN inventory.batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id ${where} ORDER BY i.invoice_date DESC, i.number DESC, l.line_no LIMIT $${p.length - 1} OFFSET $${p.length}`,
      p,
    )
  ).rows;
}

// ---- print and share (UC-120) --------------------------------------------------------------------------------------------------------------
const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const num = (v: string): string => Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** The printable invoice (A4 or 80 mm). A reprint is marked DUPLICATE. No PDF library is installed (M07-OD-09), so this is a print-ready HTML page: the browser prints or saves it as PDF. */
export async function renderInvoiceHtml(tx: Tx, id: string, o: { paper?: 'A4' | '80mm'; scope?: readonly string[]; logPrint?: boolean } = {}): Promise<string> {
  const inv = await getInvoice(tx, id, o.scope);
  const co = await getCompanyProfile(tx).catch(() => null);
  const br = await getBranch(tx, inv.branchId);
  const prior =
    o.logPrint === false
      ? 0
      : Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM sales.print_log WHERE doc_type = 'INVOICE' AND doc_id = $1`, [id])).rows[0]!.n);
  if (o.logPrint !== false)
    await tx.query(`INSERT INTO sales.print_log (tenant_id, id, doc_type, doc_id, printed_by) VALUES (shared.current_tenant(), $1,'INVOICE',$2,$3)`, [
      uuidv7(),
      id,
      tx.ctx.actorId,
    ]);
  // UC-036 / UC-037: the branch's valid licence numbers are printed when the invoice print template shows them (M03 UC-043 switch).
  const tpl = await getPrintTemplate(tx, inv.docType === 'BILL_OF_SUPPLY' ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE');
  const licences = tpl.showLicenceNumbers
    ? (await listLicences(tx, { branchId: inv.branchId })).filter((l) => l.recordStatus === 'ACTIVE' && (l.state === 'VALID' || l.state === 'EXPIRING'))
    : [];
  const title = inv.docType === 'BILL_OF_SUPPLY' ? 'BILL OF SUPPLY' : 'TAX INVOICE';
  // UC-043: the franchise's print template decides the paper unless the caller names one, and which optional columns and texts show.
  const paper = o.paper === '80mm' ? 'THERMAL_3IN' : o.paper === 'A4' ? 'A4' : tpl.paper;
  const w = { A4: '190mm', A5: '135mm', THERMAL_3IN: '78mm', THERMAL_2IN: '54mm' }[paper];
  const gst = inv.docType === 'TAX_INVOICE';
  const rows = inv.lines
    .map(
      (l) =>
        `<tr><td>${l.lineNo}</td><td>${esc(l.skuName)}<br><small>${esc(l.skuCode)}${tpl.showBatch && l.batchNo ? ` / Batch ${esc(l.batchNo)}` : ''}${tpl.showExpiry && l.expiryDate ? ` / Exp ${esc(l.expiryDate)}` : ''}</small></td>${tpl.showHsn ? `<td>${esc(l.hsnCode ?? '')}</td>` : ''}<td class="r">${Number(l.qty)}</td><td class="r">${num(l.unitPrice)}</td><td class="r">${num(l.discountAmount)}</td><td class="r">${num(l.taxable)}</td>${gst ? `<td class="r">${Number(l.ratePct)}%</td>` : ''}<td class="r">${num(l.total)}</td></tr>`,
    )
    .join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(inv.number)}</title><style>
body{font:12px/1.4 system-ui,sans-serif;max-width:${w};margin:8px auto;color:#111}h1{font-size:16px;text-align:center;margin:4px 0}table{width:100%;border-collapse:collapse}th,td{border-bottom:1px solid #ccc;padding:3px 4px;text-align:left;vertical-align:top}.r{text-align:right}.dup{text-align:center;font-weight:700;border:2px solid #b00;color:#b00;padding:2px;margin:4px 0}small{color:#555}.tot td{font-weight:700}
</style></head><body>
${prior > 0 ? '<div class="dup">DUPLICATE COPY</div>' : ''}${inv.status === 'CANCELLED' ? '<div class="dup">CANCELLED</div>' : ''}
<h1>${title}</h1>
<div><b>${esc(co?.tradeName ?? co?.legalName ?? '')}</b><br>${esc(br.address ?? co?.address ?? '')}${(br.gstin ?? co?.gstin) ? `<br>GSTIN: ${esc(br.gstin ?? co?.gstin)}` : ''}${licences.length ? `<br>Licence: ${licences.map((l) => `${esc(l.licenceType)} ${esc(l.number)} (valid to ${esc(l.validTo)})`).join(' &nbsp; ')}` : ''}</div>
<p>No: <b>${esc(inv.number)}</b> &nbsp; Date: ${esc(inv.invoiceDate)}${inv.placeOfSupply ? ` &nbsp; Place of supply: ${esc(inv.placeOfSupply)}` : ''}<br>
Customer: ${esc(inv.customerName ?? 'Walk-in customer')}${inv.customerGstin ? ` &nbsp; GSTIN: ${esc(inv.customerGstin)}` : ''}</p>
<table><thead><tr><th>#</th><th>Item</th>${tpl.showHsn ? '<th>HSN</th>' : ''}<th class="r">Qty</th><th class="r">Rate</th><th class="r">Disc</th><th class="r">Taxable</th>${gst ? '<th class="r">GST</th>' : ''}<th class="r">Amount</th></tr></thead><tbody>${rows}</tbody></table>
<table><tr><td>Taxable value</td><td class="r">${num(inv.subtotal)}</td></tr>
${gst ? `${dec(inv.cgstTotal) > 0n ? `<tr><td>CGST</td><td class="r">${num(inv.cgstTotal)}</td></tr><tr><td>SGST</td><td class="r">${num(inv.sgstTotal)}</td></tr>` : ''}${dec(inv.igstTotal) > 0n ? `<tr><td>IGST</td><td class="r">${num(inv.igstTotal)}</td></tr>` : ''}` : ''}
${dec(inv.roundOff) !== 0n ? `<tr><td>Round off</td><td class="r">${num(inv.roundOff)}</td></tr>` : ''}
<tr class="tot"><td>Total</td><td class="r">${num(inv.total)}</td></tr></table>
<p>${esc(amountInWords(inv.total))}</p>
<p>Paid: ${inv.payments.map((p) => `${esc(p.mode)} ${num(p.amount)}`).join(', ') || '-'}${dec(inv.creditAmount) > 0n ? ` &nbsp; On credit: ${num(inv.creditAmount)}${inv.dueDate ? ` (due ${esc(inv.dueDate)})` : ''}` : ''}</p>
${tpl.showTerms && tpl.terms ? `<p><small><b>Terms</b><br>${esc(tpl.terms)}</small></p>` : ''}
<p><small>Goods once sold are returnable only as per the return policy. This is a computer generated document.${tpl.footer ? `<br>${esc(tpl.footer)}` : ''}</small></p>
</body></html>`;
}

/** A link that opens ONE invoice and expires (default 30 days). Only the hash of the secret is stored; the token also names the franchise so the public route can open the right tenant. */
export async function createShareLink(tx: Tx, invoiceId: string, ttlDays = 30, scope?: readonly string[]): Promise<{ token: string; expiresAt: string }> {
  const inv = await getInvoice(tx, invoiceId, scope);
  const secret = randomBytes(24).toString('base64url');
  const expires = new Date(Date.now() + ttlDays * 86_400_000);
  await tx.query(
    `INSERT INTO sales.share_token (tenant_id, id, token_hash, doc_type, doc_id, expires_at, created_by) VALUES (shared.current_tenant(), $1,$2,'INVOICE',$3,$4,$5)`,
    [uuidv7(), createHash('sha256').update(secret).digest('hex'), inv.id, expires, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'sales.invoice.share', targetType: 'sales.invoice', targetId: inv.id, detail: { ttlDays } });
  return { token: `${tx.ctx.tenantId}.${secret}`, expiresAt: expires.toISOString() };
}
/** Public, unauthenticated read of the single invoice a valid unexpired token names. Anything wrong answers the same NOT_FOUND. */
export async function sharedInvoiceHtml(pool: Pool, token: string): Promise<string> {
  const [tenantId, secret] = token.split('.');
  if (!tenantId || !secret || !UUID_RE.test(tenantId) || secret.length < 20) throw notFound('invoice');
  return withTenant(pool, { tenantId, actorId: null, correlationId: 'public-share' }, async (tx) => {
    const t = (
      await tx.query(`SELECT doc_id::text FROM sales.share_token WHERE token_hash = $1 AND expires_at > now()`, [
        createHash('sha256').update(secret).digest('hex'),
      ])
    ).rows[0];
    if (!t) throw notFound('invoice');
    return renderInvoiceHtml(tx, t.doc_id, { paper: 'A4', logPrint: false });
  });
}

// ---- register (UC-139), HSN summary (UC-203 outward) ------------------------------------------------------------------------------------------
export interface RegisterRow {
  kind: 'INVOICE' | 'BILL_OF_SUPPLY' | 'CREDIT_NOTE';
  id: string;
  number: string;
  date: string;
  branchId: string;
  customerName: string | null;
  customerGstin: string | null;
  status: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  roundOff: string;
  total: string;
  creditAmount: string;
  paymentModes: string;
}
export async function salesRegister(tx: Tx, f: InvoiceFilter) {
  const p: unknown[] = [];
  const where = invoiceWhere(f, p);
  const inv = await tx.query(
    `SELECT i.id::text, i.number, i.doc_type, to_char(i.invoice_date,'YYYY-MM-DD') AS d, i.branch_id::text, i.customer_name, i.customer_gstin, i.status, i.subtotal::text, i.cgst_total::text, i.sgst_total::text, i.igst_total::text, i.round_off::text, i.total::text, i.credit_amount::text,
            coalesce((SELECT string_agg(DISTINCT pm.mode_code, ',') FROM sales.invoice_payment pm WHERE pm.tenant_id = i.tenant_id AND pm.invoice_id = i.id), '') AS modes
       FROM sales.invoice i ${where} ORDER BY i.invoice_date, i.number LIMIT 5000`,
    p,
  );
  const p2: unknown[] = [];
  let w2 = 'WHERE true';
  if (f.scope && f.scope.length) {
    p2.push([...f.scope]);
    w2 += ` AND r.branch_id = ANY($${p2.length}::uuid[])`;
  }
  for (const [col, v] of [
    ['r.branch_id::text', f.branchId],
    ['r.customer_id::text', f.customerId],
  ] as const)
    if (v) {
      p2.push(v);
      w2 += ` AND ${col} = $${p2.length}`;
    }
  if (f.from) {
    p2.push(f.from);
    w2 += ` AND r.return_date >= $${p2.length}::date`;
  }
  if (f.to) {
    p2.push(f.to);
    w2 += ` AND r.return_date <= $${p2.length}::date`;
  }
  const crs =
    f.cashierId || f.status === 'CANCELLED'
      ? { rows: [] as Record<string, any>[] }
      : await tx.query(
          `SELECT r.id::text, r.number, to_char(r.return_date,'YYYY-MM-DD') AS d, r.branch_id::text, i.customer_name, i.customer_gstin, r.taxable::text, r.cgst::text, r.sgst::text, r.igst::text, r.round_off::text, r.total::text, r.refund_mode
       FROM sales.sales_return r JOIN sales.invoice i ON i.tenant_id = r.tenant_id AND i.id = r.invoice_id ${w2} ORDER BY r.return_date, r.number LIMIT 5000`,
          p2,
        );
  const rows: RegisterRow[] = [
    ...inv.rows.map((x) => ({
      kind: (x.doc_type === 'BILL_OF_SUPPLY' ? 'BILL_OF_SUPPLY' : 'INVOICE') as RegisterRow['kind'],
      id: x.id,
      number: x.number,
      date: x.d,
      branchId: x.branch_id,
      customerName: x.customer_name,
      customerGstin: x.customer_gstin,
      status: x.status,
      taxable: x.subtotal,
      cgst: x.cgst_total,
      sgst: x.sgst_total,
      igst: x.igst_total,
      roundOff: x.round_off,
      total: x.total,
      creditAmount: x.credit_amount,
      paymentModes: x.modes,
    })),
    ...crs.rows.map((x) => ({
      kind: 'CREDIT_NOTE' as const,
      id: x.id,
      number: x.number,
      date: x.d,
      branchId: x.branch_id,
      customerName: x.customer_name,
      customerGstin: x.customer_gstin,
      status: 'POSTED',
      taxable: x.taxable,
      cgst: x.cgst,
      sgst: x.sgst,
      igst: x.igst,
      roundOff: x.round_off,
      total: x.total,
      creditAmount: '0.00',
      paymentModes: x.refund_mode,
    })),
  ].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.number < b.number ? -1 : 1));
  // cancelled documents are listed with their status and left out of the totals; credit notes reduce them
  const tot = { taxable: 0n, cgst: 0n, sgst: 0n, igst: 0n, total: 0n };
  for (const r of rows) {
    if (r.status === 'CANCELLED') continue;
    const sign = r.kind === 'CREDIT_NOTE' ? -1n : 1n;
    tot.taxable += sign * dec(r.taxable);
    tot.cgst += sign * dec(r.cgst);
    tot.sgst += sign * dec(r.sgst);
    tot.igst += sign * dec(r.igst);
    tot.total += sign * dec(r.total);
  }
  return { rows, totals: Object.fromEntries(Object.entries(tot).map(([k, v]) => [k, toFixed(v, 2)])) as Record<string, string> };
}
const csvCell = (v: unknown): string => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export function registerCsv(rows: readonly RegisterRow[]): string {
  const head = ['Type', 'Number', 'Date', 'Customer', 'GSTIN', 'Status', 'Taxable', 'CGST', 'SGST', 'IGST', 'Round off', 'Total', 'On credit', 'Payment modes'];
  return [
    head,
    ...rows.map((r) => [
      r.kind,
      r.number,
      r.date,
      r.customerName,
      r.customerGstin,
      r.status,
      r.taxable,
      r.cgst,
      r.sgst,
      r.igst,
      r.roundOff,
      r.total,
      r.creditAmount,
      r.paymentModes,
    ]),
  ]
    .map((l) => l.map(csvCell).join(','))
    .join('\n');
}
/** Outward supplies by HSN, net of returns; products without an HSN are listed separately as errors. */
export async function hsnSummary(tx: Tx, f: { from: string; to: string; scope?: readonly string[] }) {
  const p: unknown[] = [f.from, f.to];
  let sc = '';
  if (f.scope && f.scope.length) {
    p.push([...f.scope]);
    sc = ` AND i.branch_id = ANY($3::uuid[])`;
  }
  const sold = await tx.query(
    `SELECT coalesce(l.hsn_code, '') AS hsn, sum(l.qty_base)::text AS qty, sum(l.taxable_value)::text AS taxable, sum(l.cgst)::text AS cgst, sum(l.sgst)::text AS sgst, sum(l.igst)::text AS igst
       FROM sales.invoice_line l JOIN sales.invoice i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id WHERE i.status = 'FINALIZED' AND i.invoice_date BETWEEN $1::date AND $2::date${sc} GROUP BY 1`,
    p,
  );
  const back = await tx.query(
    `SELECT coalesce(l.hsn_code, '') AS hsn, sum(rl.qty_base)::text AS qty, sum(rl.taxable)::text AS taxable, sum(rl.cgst)::text AS cgst, sum(rl.sgst)::text AS sgst, sum(rl.igst)::text AS igst
       FROM sales.sales_return_line rl JOIN sales.sales_return r ON r.tenant_id = rl.tenant_id AND r.id = rl.return_id JOIN sales.invoice_line l ON l.tenant_id = rl.tenant_id AND l.id = rl.invoice_line_id
       JOIN sales.invoice i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id WHERE r.return_date BETWEEN $1::date AND $2::date${sc} GROUP BY 1`,
    p,
  );
  const m = new Map<string, Record<'qty' | 'taxable' | 'cgst' | 'sgst' | 'igst', bigint>>();
  const z = () => ({ qty: 0n, taxable: 0n, cgst: 0n, sgst: 0n, igst: 0n });
  for (const [rows, sign] of [
    [sold.rows, 1n],
    [back.rows, -1n],
  ] as const)
    for (const x of rows) {
      const e = m.get(x.hsn) ?? z();
      for (const k of ['qty', 'taxable', 'cgst', 'sgst', 'igst'] as const) e[k] = add(e[k], sign * dec(x[k]));
      m.set(x.hsn, e);
    }
  const out = [...m.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([hsn, e]) => ({
      hsn,
      qty: toFixed(e.qty, 6),
      taxable: toFixed(e.taxable, 2),
      cgst: toFixed(e.cgst, 2),
      sgst: toFixed(e.sgst, 2),
      igst: toFixed(e.igst, 2),
    }));
  return { rows: out.filter((r) => r.hsn !== ''), missingHsn: out.filter((r) => r.hsn === '') };
}

/**
 * UC-150 / UC-340: do the customer's purchases (or those of any record merged into it) contain this invoice, product or batch? Returns the facts of the most recent matching line, or null.
 * M08 uses it so a complaint or an application record can only name a batch the customer really bought.
 */
export async function customerPurchaseFacts(
  tx: Tx,
  customerIds: readonly string[],
  f: { invoiceId?: string | null; skuId?: string | null; batchId?: string | null; batchNo?: string | null },
): Promise<{ invoiceId: string; invoiceNumber: string; skuId: string; batchId: string | null; batchNo: string | null } | null> {
  const ids = customerIds.filter((c) => UUID_RE.test(c));
  if (!ids.length) return null;
  const r = await tx.query(
    `SELECT i.id::text AS invoice_id, i.number, l.sku_id::text AS sku_id, l.batch_id::text AS batch_id, b.batch_no
       FROM sales.invoice i JOIN sales.invoice_line l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id LEFT JOIN inventory.batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id
      WHERE i.customer_id = ANY($1::uuid[]) AND i.status <> 'CANCELLED'
        AND ($2::uuid IS NULL OR i.id = $2) AND ($3::uuid IS NULL OR l.sku_id = $3) AND ($4::uuid IS NULL OR l.batch_id = $4) AND ($5::text IS NULL OR lower(b.batch_no) = lower($5))
      ORDER BY i.invoice_date DESC, i.number DESC LIMIT 1`,
    [ids, f.invoiceId ?? null, f.skuId ?? null, f.batchId ?? null, f.batchNo ?? null],
  );
  const x = r.rows[0];
  return x ? { invoiceId: x.invoice_id, invoiceNumber: x.number, skuId: x.sku_id, batchId: x.batch_id, batchNo: x.batch_no } : null;
}

/**
 * Figures per customer over the last `sinceDays` days, for loyalty tiers (UC-345) and segments (UC-156): what they spent (invoice totals of invoices that were not cancelled, GROSS of returns),
 * how many invoices, and the date of the last one. A record merged into another customer (UC-154) is counted for the customer it was merged into.
 */
export async function customerPurchaseStats(tx: Tx, sinceDays = 365): Promise<Map<string, { spend: string; invoices: number; lastDate: string | null }>> {
  const r = await tx.query<{ cid: string; spend: string; n: number; last: string | null }>(
    `SELECT coalesce(c.merged_into, i.customer_id)::text AS cid, sum(i.total)::text AS spend, count(*)::int AS n, to_char(max(i.invoice_date),'YYYY-MM-DD') AS last
       FROM sales.invoice i JOIN customer.customer c ON c.tenant_id = i.tenant_id AND c.id = i.customer_id
      WHERE i.customer_id IS NOT NULL AND i.status <> 'CANCELLED' AND i.invoice_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date - $1::int GROUP BY 1`,
    [sinceDays],
  );
  return new Map(r.rows.map((x) => [x.cid, { spend: x.spend, invoices: x.n, lastDate: x.last }]));
}
/** Customers who bought a product, or any product of a category, in the last `days` days (segment rule "purchased fungicide in the last 60 days"). */
export async function customersWhoBought(tx: Tx, f: { categoryId?: string; skuId?: string; days: number }): Promise<Set<string>> {
  const r = await tx.query<{ cid: string }>(
    `SELECT DISTINCT coalesce(c.merged_into, i.customer_id)::text AS cid FROM sales.invoice i JOIN sales.invoice_line l ON l.tenant_id = i.tenant_id AND l.invoice_id = i.id
       JOIN customer.customer c ON c.tenant_id = i.tenant_id AND c.id = i.customer_id JOIN catalogue.sku k ON k.tenant_id = l.tenant_id AND k.id = l.sku_id
      WHERE i.customer_id IS NOT NULL AND i.status <> 'CANCELLED' AND i.invoice_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date - $1::int
        AND ($2::uuid IS NULL OR k.category_id = $2) AND ($3::uuid IS NULL OR k.id = $3)`,
    [f.days, f.categoryId ?? null, f.skuId ?? null],
  );
  return new Set(r.rows.map((x) => x.cid));
}

/** UC-350 retention cohorts: customers grouped by the month of their first invoice; for each cohort, how many bought again k months later (k = 0 is the cohort size). Gross of returns. */
export async function customerCohorts(tx: Tx, months = 6): Promise<{ cohort: string; counts: number[] }[]> {
  const r = await tx.query<{ cohort: string; k: number; n: number }>(
    `WITH act AS (
       SELECT coalesce(c.merged_into, i.customer_id) AS cid, date_trunc('month', i.invoice_date)::date AS m
         FROM sales.invoice i JOIN customer.customer c ON c.tenant_id = i.tenant_id AND c.id = i.customer_id
        WHERE i.customer_id IS NOT NULL AND i.status <> 'CANCELLED' GROUP BY 1, 2),
     first AS (SELECT cid, min(m) AS fm FROM act GROUP BY cid)
     SELECT to_char(f.fm, 'YYYY-MM') AS cohort, ((extract(year FROM a.m) - extract(year FROM f.fm)) * 12 + extract(month FROM a.m) - extract(month FROM f.fm))::int AS k, count(DISTINCT a.cid)::int AS n
       FROM first f JOIN act a ON a.cid = f.cid
      WHERE f.fm >= (date_trunc('month', (now() AT TIME ZONE 'Asia/Kolkata')::date) - make_interval(months => $1))::date
      GROUP BY 1, 2 ORDER BY 1, 2`,
    [months],
  );
  const out = new Map<string, number[]>();
  for (const x of r.rows) {
    const a = out.get(x.cohort) ?? [];
    a[x.k] = x.n;
    out.set(x.cohort, a);
  }
  return [...out.entries()].map(([cohort, counts]) => ({ cohort, counts: Array.from(counts, (v) => v ?? 0) }));
}
