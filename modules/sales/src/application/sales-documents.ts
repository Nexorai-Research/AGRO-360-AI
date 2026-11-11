import { DomainError, UUID_RE, uuidv7, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, financialYearLabelFor } from '#org';
import { settleAdvancesAgainst } from './m07-extras.ts';
import { finalizeInvoiceInTx, previewInTx } from './finalize-invoice.ts';
import type { FinalizeInvoiceCommand, FinalizeInvoiceResult, TenderInput } from './finalize-invoice.ts';
import { NO_LIMITS, NO_SALES_ACCESS } from '../domain/sales.ts';
import type { SalesAccess, SalesDeps } from '../domain/sales.ts';

// UC-122 quotation, UC-123 sales order / seasonal booking, UC-125 conversion to an invoice. Neither document moves stock or money. Prices, discounts and tax are resolved by the same
// engine the POS uses (previewInTx), so a quotation shows what the invoice would be today. Converting RE-PRICES on the conversion date (a quoted price is information, not an override
// permission) and finalises a normal invoice through the golden path in the SAME transaction that marks the document converted; the invoice keeps source_type / source_id.
//   QUOTATION: DRAFT -> SENT -> ACCEPTED | REJECTED, -> CONVERTED (to an order or an invoice) | CANCELLED. Past its valid-until date it can no longer be accepted or converted.
//   ORDER:     OPEN -> CONVERTED (invoiced) | CANCELLED.

export type DocKind = 'QUOTATION' | 'ORDER';
export interface DocLine {
  lineNo: number;
  skuId: string;
  skuCode: string;
  skuName: string;
  warehouseId: string;
  qty: string;
  unitPrice: string;
  discountPct: string | null;
}
export interface DocView {
  id: string;
  kind: DocKind;
  number: string;
  branchId: string;
  customerId: string | null;
  partyName: string | null;
  status: string;
  expired: boolean;
  validUntil: string | null;
  expectedDate: string | null;
  notes: string | null;
  reason: string | null;
  taxTotal: string;
  total: string;
  fromQuotationId: string | null;
  convertedType: 'ORDER' | 'INVOICE' | null;
  convertedId: string | null;
  createdBy: string;
  version: number;
  lines?: DocLine[];
}
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} not found`);
const inScope = (scope: readonly string[] | undefined, branchId: string): void => {
  if (scope && scope.length > 0 && !scope.includes(branchId)) throw notFound('document');
};
const audit = (tx: Tx, action: string, id: string, detail: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType: 'sales.sales_document', targetId: id, detail });
const today = async (tx: Tx): Promise<string> =>
  (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;

const HEAD = `id, kind, number, branch_id, customer_id, party_name, status, to_char(valid_until,'YYYY-MM-DD') AS valid_until, to_char(expected_date,'YYYY-MM-DD') AS expected_date, notes, reason,
  tax_total::numeric(19,2)::text AS tax_total, total::numeric(19,2)::text AS total, from_quotation_id, converted_type, converted_id, created_by, version`;
const head = (x: Record<string, any>, t: string): DocView => ({
  id: x.id,
  kind: x.kind,
  number: x.number,
  branchId: x.branch_id,
  customerId: x.customer_id ?? null,
  partyName: x.party_name ?? null,
  status: x.status,
  expired: x.kind === 'QUOTATION' && ['DRAFT', 'SENT'].includes(x.status) && x.valid_until !== null && x.valid_until < t,
  validUntil: x.valid_until ?? null,
  expectedDate: x.expected_date ?? null,
  notes: x.notes ?? null,
  reason: x.reason ?? null,
  taxTotal: x.tax_total,
  total: x.total,
  fromQuotationId: x.from_quotation_id ?? null,
  convertedType: x.converted_type ?? null,
  convertedId: x.converted_id ?? null,
  createdBy: x.created_by,
  version: x.version,
});

async function load(tx: Tx, id: string, kind: DocKind, scope: readonly string[] | undefined, lock = false): Promise<Record<string, any>> {
  if (!UUID_RE.test(id)) throw notFound(kind.toLowerCase());
  const r = await tx.query(`SELECT ${HEAD} FROM sales.sales_document WHERE id = $1 AND kind = $2 ${lock ? 'FOR UPDATE' : ''}`, [id, kind]);
  if (!r.rows[0]) throw notFound(kind.toLowerCase());
  inScope(scope, r.rows[0].branch_id);
  return r.rows[0];
}

export async function getDocument(tx: Tx, id: string, kind: DocKind, scope?: readonly string[]): Promise<DocView> {
  const x = await load(tx, id, kind, scope);
  const l = await tx.query(
    `SELECT l.line_no, l.sku_id, s.code AS sku_code, s.name AS sku_name, l.warehouse_id, l.qty::text, l.unit_price::text, l.discount_pct::text
       FROM sales.sales_document_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id WHERE l.document_id = $1 ORDER BY l.line_no`,
    [id],
  );
  return {
    ...head(x, await today(tx)),
    lines: l.rows.map((r) => ({
      lineNo: r.line_no,
      skuId: r.sku_id,
      skuCode: r.sku_code,
      skuName: r.sku_name,
      warehouseId: r.warehouse_id,
      qty: r.qty,
      unitPrice: r.unit_price,
      discountPct: r.discount_pct ?? null,
    })),
  };
}

export async function listDocuments(
  tx: Tx,
  kind: DocKind,
  f: { status?: string | undefined; customerId?: string | undefined; scope?: readonly string[] | undefined },
): Promise<DocView[]> {
  if (f.status !== undefined && !['DRAFT', 'SENT', 'ACCEPTED', 'REJECTED', 'OPEN', 'CONVERTED', 'CANCELLED'].includes(f.status))
    throw bad('status', 'is not a valid status');
  if (f.customerId !== undefined && !UUID_RE.test(f.customerId)) throw bad('customerId', 'must be an id');
  const r = await tx.query(
    `SELECT ${HEAD} FROM sales.sales_document WHERE kind = $1 AND ($2::text IS NULL OR status = $2) AND ($3::uuid IS NULL OR customer_id = $3) AND ($4::uuid[] IS NULL OR branch_id = ANY($4))
      ORDER BY created_at DESC, id DESC LIMIT 200`,
    [kind, f.status ?? null, f.customerId ?? null, f.scope && f.scope.length > 0 ? [...f.scope] : null],
  );
  const t = await today(tx);
  return r.rows.map((x) => head(x, t));
}

const KEYS = ['branchId', 'customerId', 'partyName', 'validUntil', 'expectedDate', 'notes', 'lines'];
interface Parsed {
  branchId: string;
  customerId: string | null;
  partyName: string | null;
  validUntil: string | null;
  expectedDate: string | null;
  notes: string | null;
  lines: { skuId: string; warehouseId: string; qty: string; uomId?: string; discountPct?: string }[];
}
function parse(body: unknown, kind: DocKind): Parsed {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!KEYS.includes(k)) throw bad(k, 'is not an accepted field');
  if (typeof b.branchId !== 'string' || !UUID_RE.test(b.branchId)) throw bad('branchId', 'is required');
  if (b.customerId != null && (typeof b.customerId !== 'string' || !UUID_RE.test(b.customerId))) throw bad('customerId', 'must be an id');
  if (b.partyName != null && (typeof b.partyName !== 'string' || b.partyName.trim().length < 2 || b.partyName.length > 120))
    throw bad('partyName', 'must be 2-120 characters');
  if (!b.customerId && !b.partyName) throw bad('customerId', 'give a registered customer or a party name');
  for (const k of ['validUntil', 'expectedDate'] as const)
    if (b[k] != null && (typeof b[k] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(b[k] as string))) throw bad(k, 'must be a date (YYYY-MM-DD)');
  if (kind === 'ORDER' && b.validUntil != null) throw bad('validUntil', 'applies to a quotation only');
  if (b.notes != null && (typeof b.notes !== 'string' || b.notes.length > 1000)) throw bad('notes', 'must be text up to 1000 characters');
  if (!Array.isArray(b.lines) || b.lines.length === 0 || b.lines.length > 100) throw bad('lines', 'give 1 to 100 lines');
  const lines = b.lines.map((raw, i) => {
    const l = (raw ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(l))
      if (!['skuId', 'warehouseId', 'qty', 'uomId', 'discountPct'].includes(k)) throw bad(`lines[${i}].${k}`, 'is not an accepted field');
    if (typeof l.skuId !== 'string' || !UUID_RE.test(l.skuId)) throw bad(`lines[${i}].skuId`, 'is required');
    if (typeof l.warehouseId !== 'string' || !UUID_RE.test(l.warehouseId)) throw bad(`lines[${i}].warehouseId`, 'is required');
    if (typeof l.qty !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(l.qty) || Number(l.qty) <= 0)
      throw bad(`lines[${i}].qty`, 'must be a quantity above zero, as text');
    return {
      skuId: l.skuId,
      warehouseId: l.warehouseId,
      qty: l.qty,
      ...(typeof l.uomId === 'string' ? { uomId: l.uomId } : {}),
      ...(typeof l.discountPct === 'string' ? { discountPct: l.discountPct } : {}),
    };
  });
  return {
    branchId: b.branchId,
    customerId: (b.customerId as string | null | undefined) ?? null,
    partyName: (b.partyName as string | null | undefined)?.trim() ?? null,
    validUntil: (b.validUntil as string | null | undefined) ?? null,
    expectedDate: (b.expectedDate as string | null | undefined) ?? null,
    notes: (b.notes as string | null | undefined) ?? null,
    lines,
  };
}

async function insertDoc(
  tx: Tx,
  kind: DocKind,
  p: Parsed,
  status: string,
  access: SalesAccess,
  deps: SalesDeps,
  fromQuotationId: string | null,
  scope?: readonly string[],
): Promise<string> {
  inScope(scope, p.branchId);
  const t = await today(tx);
  if (p.validUntil && p.validUntil < t) throw bad('validUntil', 'is in the past');
  const prev = await previewInTx(
    tx,
    { branchId: p.branchId, invoiceDate: t, ...(p.customerId ? { customerId: p.customerId } : {}), lines: p.lines },
    access,
    deps,
  );
  const fy = await financialYearLabelFor(tx, t);
  if (!fy) throw new DomainError('NO_FINANCIAL_YEAR', `no financial year covers ${t}`);
  const number = await allocateNumber(tx, { branchId: p.branchId, docType: kind === 'QUOTATION' ? 'QUOTATION' : 'SALES_ORDER', fy });
  const id = uuidv7();
  await tx.query(
    `INSERT INTO sales.sales_document (tenant_id, id, kind, number, branch_id, customer_id, party_name, status, valid_until, expected_date, notes, tax_total, total, from_quotation_id, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8::date, $9::date, $10, $11::numeric, $12::numeric, $13, $14)`,
    [
      id,
      kind,
      number,
      p.branchId,
      p.customerId,
      p.partyName,
      status,
      p.validUntil,
      p.expectedDate,
      p.notes,
      prev.totals.tax,
      prev.totals.total,
      fromQuotationId,
      tx.ctx.actorId,
    ],
  );
  for (const [i, l] of p.lines.entries()) {
    const priced = prev.lines[i]!;
    await tx.query(
      `INSERT INTO sales.sales_document_line (tenant_id, id, document_id, line_no, sku_id, warehouse_id, uom_id, qty, unit_price, discount_pct) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7::numeric, $8::numeric, $9::numeric)`,
      [uuidv7(), id, i + 1, l.skuId, l.warehouseId, l.uomId ?? null, l.qty, priced.unitPrice, l.discountPct ?? null],
    );
  }
  await audit(tx, `sales.${kind.toLowerCase()}.create`, id, { number, lines: p.lines.length, total: prev.totals.total });
  return id;
}

export async function createQuotation(
  tx: Tx,
  body: unknown,
  access: SalesAccess = NO_SALES_ACCESS,
  deps: SalesDeps = NO_LIMITS,
  scope?: readonly string[],
): Promise<DocView> {
  return getDocument(tx, await insertDoc(tx, 'QUOTATION', parse(body, 'QUOTATION'), 'DRAFT', access, deps, null, scope), 'QUOTATION', scope);
}
export async function createSalesOrder(
  tx: Tx,
  body: unknown,
  access: SalesAccess = NO_SALES_ACCESS,
  deps: SalesDeps = NO_LIMITS,
  scope?: readonly string[],
): Promise<DocView> {
  return getDocument(tx, await insertDoc(tx, 'ORDER', parse(body, 'ORDER'), 'OPEN', access, deps, null, scope), 'ORDER', scope);
}

const setStatus = (tx: Tx, id: string, status: string, extra = ''): Promise<unknown> =>
  tx.query(`UPDATE sales.sales_document SET status = $2, version = version + 1${extra} WHERE id = $1`, [id, status]);

export async function sendQuotation(tx: Tx, id: string, scope?: readonly string[]): Promise<DocView> {
  const x = await load(tx, id, 'QUOTATION', scope, true);
  if (x.status !== 'DRAFT') throw new DomainError('INVALID_TRANSITION', `quotation is ${x.status}; only a draft can be sent`);
  await setStatus(tx, id, 'SENT');
  await audit(tx, 'sales.quotation.send', id, { number: x.number });
  return getDocument(tx, id, 'QUOTATION', scope);
}
export async function acceptQuotation(tx: Tx, id: string, scope?: readonly string[]): Promise<DocView> {
  const x = await load(tx, id, 'QUOTATION', scope, true);
  if (x.status === 'ACCEPTED') return getDocument(tx, id, 'QUOTATION', scope);
  if (x.status !== 'SENT') throw new DomainError('INVALID_TRANSITION', `quotation is ${x.status}; only a sent quotation can be accepted`);
  if (head(x, await today(tx)).expired) throw new DomainError('QUOTATION_EXPIRED', `quotation ${x.number} was valid until ${x.valid_until}`);
  await setStatus(tx, id, 'ACCEPTED');
  await audit(tx, 'sales.quotation.accept', id, { number: x.number });
  return getDocument(tx, id, 'QUOTATION', scope);
}
export async function rejectQuotation(tx: Tx, id: string, reason: unknown, scope?: readonly string[]): Promise<DocView> {
  const x = await load(tx, id, 'QUOTATION', scope, true);
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.trim().length > 500) throw bad('reason', 'a reason of 3-500 characters is required');
  if (!['DRAFT', 'SENT'].includes(x.status))
    throw new DomainError('INVALID_TRANSITION', `quotation is ${x.status}; only a draft or sent quotation can be rejected`);
  await tx.query(`UPDATE sales.sales_document SET status = 'REJECTED', reason = $2, version = version + 1 WHERE id = $1`, [id, reason.trim()]);
  await audit(tx, 'sales.quotation.reject', id, { number: x.number });
  return getDocument(tx, id, 'QUOTATION', scope);
}
export async function cancelDocument(tx: Tx, id: string, kind: DocKind, scope?: readonly string[]): Promise<DocView> {
  const x = await load(tx, id, kind, scope, true);
  if (x.status === 'CANCELLED') return getDocument(tx, id, kind, scope);
  if (!['DRAFT', 'SENT', 'ACCEPTED', 'OPEN'].includes(x.status))
    throw new DomainError('INVALID_TRANSITION', `${kind.toLowerCase()} is ${x.status}; it can no longer be cancelled`);
  await setStatus(tx, id, 'CANCELLED');
  await audit(tx, `sales.${kind.toLowerCase()}.cancel`, id, { number: x.number });
  return getDocument(tx, id, kind, scope);
}

/** UC-123: an accepted (or sent, still valid) quotation becomes a sales order with the same party and lines, re-priced today. */
export async function quotationToOrder(
  tx: Tx,
  id: string,
  access: SalesAccess = NO_SALES_ACCESS,
  deps: SalesDeps = NO_LIMITS,
  scope?: readonly string[],
): Promise<DocView> {
  const q = await load(tx, id, 'QUOTATION', scope, true);
  if (q.status === 'CONVERTED' && q.converted_type === 'ORDER') return getDocument(tx, q.converted_id, 'ORDER', scope);
  if (!['SENT', 'ACCEPTED'].includes(q.status))
    throw new DomainError('INVALID_TRANSITION', `quotation is ${q.status}; only a sent or accepted quotation becomes an order`);
  if (head(q, await today(tx)).expired) throw new DomainError('QUOTATION_EXPIRED', `quotation ${q.number} was valid until ${q.valid_until}`);
  const lines = (await getDocument(tx, id, 'QUOTATION', scope)).lines!;
  const orderId = await insertDoc(
    tx,
    'ORDER',
    {
      branchId: q.branch_id,
      customerId: q.customer_id ?? null,
      partyName: q.party_name ?? null,
      validUntil: null,
      expectedDate: null,
      notes: q.notes ?? null,
      lines: lines.map((l) => ({ skuId: l.skuId, warehouseId: l.warehouseId, qty: l.qty, ...(l.discountPct ? { discountPct: l.discountPct } : {}) })),
    },
    'OPEN',
    access,
    deps,
    id,
    scope,
  );
  await tx.query(`UPDATE sales.sales_document SET status = 'CONVERTED', converted_type = 'ORDER', converted_id = $2, version = version + 1 WHERE id = $1`, [
    id,
    orderId,
  ]);
  await audit(tx, 'sales.quotation.to_order', id, { number: q.number, orderId });
  return getDocument(tx, orderId, 'ORDER', scope);
}

export interface ConvertExtras {
  invoiceDate?: string;
  tenders?: TenderInput[];
  vehicleNo?: string;
  transporter?: string;
  wholesale?: boolean;
}
/** UC-125: invoices a quotation (sent or accepted, still valid) or an open order in one transaction: golden-path invoice + the link on the document. A repeated call returns the same invoice. */
export async function convertToInvoice(
  tx: Tx,
  id: string,
  kind: DocKind,
  idempotencyKey: string,
  extras: ConvertExtras,
  access: SalesAccess = NO_SALES_ACCESS,
  deps: SalesDeps = NO_LIMITS,
  scope?: readonly string[],
): Promise<{ document: DocView; invoice: FinalizeInvoiceResult; replayed: boolean }> {
  const x = await load(tx, id, kind, scope, true);
  if (x.status === 'CONVERTED' && x.converted_type === 'INVOICE')
    throw new DomainError('ALREADY_CONVERTED', `${kind.toLowerCase()} ${x.number} was already invoiced`, { invoiceId: x.converted_id });
  const okStatus = kind === 'ORDER' ? ['OPEN'] : ['SENT', 'ACCEPTED'];
  if (!okStatus.includes(x.status)) throw new DomainError('INVALID_TRANSITION', `${kind.toLowerCase()} is ${x.status}; it cannot be invoiced`);
  if (head(x, await today(tx)).expired) throw new DomainError('QUOTATION_EXPIRED', `quotation ${x.number} was valid until ${x.valid_until}`);
  for (const k of Object.keys(extras))
    if (!['invoiceDate', 'tenders', 'vehicleNo', 'transporter', 'wholesale'].includes(k)) throw bad(k, 'is not an accepted field');
  const lines = (await getDocument(tx, id, kind, scope)).lines!;
  const cmd: FinalizeInvoiceCommand = {
    idempotencyKey,
    branchId: x.branch_id,
    invoiceDate: extras.invoiceDate ?? (await today(tx)),
    ...(x.customer_id ? { customerId: x.customer_id } : {}),
    ...(extras.tenders ? { tenders: extras.tenders } : {}),
    ...(extras.vehicleNo ? { vehicleNo: extras.vehicleNo } : {}),
    ...(extras.transporter ? { transporter: extras.transporter } : {}),
    ...(extras.wholesale ? { wholesale: true } : {}),
    sourceType: kind === 'ORDER' ? 'sales_order' : 'quotation',
    sourceId: id,
    lines: lines.map((l) => ({ skuId: l.skuId, warehouseId: l.warehouseId, qty: l.qty, ...(l.discountPct ? { discountPct: l.discountPct } : {}) })),
  };
  const r = await finalizeInvoiceInTx(tx, cmd, access, deps);
  await tx.query(`UPDATE sales.sales_document SET status = 'CONVERTED', converted_type = 'INVOICE', converted_id = $2, version = version + 1 WHERE id = $1`, [
    id,
    r.result.invoiceId,
  ]);
  if (kind === 'ORDER') await settleAdvancesAgainst(tx, id, r.result.invoiceId);
  await audit(tx, `sales.${kind.toLowerCase()}.to_invoice`, id, {
    number: x.number,
    invoiceId: r.result.invoiceId,
    quotedTotal: x.total,
    invoiceTotal: r.result.total,
  });
  await writeOutbox(tx, {
    aggregateType: 'SalesDocument',
    aggregateId: id,
    eventType: 'SalesDocumentInvoiced',
    payload: { documentId: id, kind, invoiceId: r.result.invoiceId },
  });
  return { document: await getDocument(tx, id, kind, scope), invoice: r.result, replayed: r.replayed };
}
