import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, assertInScope, audit, emit, fieldError, notFound, scopeClause } from './common.ts';
import { createOrder } from './orders.ts';

// UC-G04 request for quotation: ask several suppliers for a price on the same lines, record each supplier's quote.
// UC-G05 comparison and award: line-by-line comparison (lowest price flagged, missing quotes shown), then an award by a DIFFERENT person than the one who raised the RFQ;
// awarding raises one DRAFT purchase order per winning supplier at the quoted prices (the normal approval of the order still applies). Choosing a dearer quote needs a reason.

type Status = 'DRAFT' | 'SENT' | 'CLOSED' | 'AWARDED' | 'CANCELLED';
export interface RfqLine {
  id: string;
  lineNo: number;
  skuId: string;
  skuCode: string;
  skuName: string;
  qty: string;
}
export interface RfqView {
  id: string;
  number: string;
  branchId: string;
  status: Status;
  quoteBy: string | null;
  neededBy: string | null;
  note: string | null;
  createdBy: string;
  awardedBy: string | null;
  version: number;
  suppliers?: string[];
  lines?: RfqLine[];
}
const HEAD = `id, number, branch_id, status, to_char(quote_by,'YYYY-MM-DD') AS quote_by, to_char(needed_by,'YYYY-MM-DD') AS needed_by, note, created_by, awarded_by, version`;
const head = (x: Record<string, any>): RfqView => ({
  id: x.id,
  number: x.number,
  branchId: x.branch_id,
  status: x.status,
  quoteBy: x.quote_by ?? null,
  neededBy: x.needed_by ?? null,
  note: x.note ?? null,
  createdBy: x.created_by,
  awardedBy: x.awarded_by ?? null,
  version: x.version,
});
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const PRICE = /^\d{1,13}(\.\d{1,4})?$/;

async function load(tx: Tx, id: string, scope: readonly string[] | undefined, lock = false): Promise<Record<string, any>> {
  assertId(id, 'RFQ');
  const x = (await tx.query(`SELECT ${HEAD} FROM procurement.rfq WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
  if (!x) throw notFound('RFQ');
  assertInScope(scope, x.branch_id, 'RFQ');
  return x;
}
const state = (x: Record<string, any>, what: string, ...ok: Status[]): void => {
  if (!ok.includes(x.status)) throw new DomainError('INVALID_TRANSITION', `RFQ is ${x.status}; ${what}`);
};

export async function getRfq(tx: Tx, id: string, scope?: readonly string[]): Promise<RfqView> {
  const x = await load(tx, id, scope);
  const l = await tx.query(
    `SELECT l.id, l.line_no, l.sku_id, s.code AS sku_code, s.name AS sku_name, l.qty::text FROM procurement.rfq_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id WHERE l.rfq_id = $1 ORDER BY l.line_no`,
    [id],
  );
  const s = await tx.query(`SELECT supplier_id FROM procurement.rfq_supplier WHERE rfq_id = $1 ORDER BY supplier_id`, [id]);
  return {
    ...head(x),
    suppliers: s.rows.map((r) => r.supplier_id as string),
    lines: l.rows.map((r) => ({ id: r.id, lineNo: r.line_no, skuId: r.sku_id, skuCode: r.sku_code, skuName: r.sku_name, qty: r.qty })),
  };
}
export async function listRfqs(tx: Tx, f: { status?: string | undefined; scope?: readonly string[] | undefined }): Promise<RfqView[]> {
  if (f.status !== undefined && !['DRAFT', 'SENT', 'CLOSED', 'AWARDED', 'CANCELLED'].includes(f.status)) throw fieldError('status', 'is not a valid status');
  const p: unknown[] = [f.status ?? null];
  const sc = scopeClause(f.scope, 'branch_id', p);
  return (
    await tx.query(`SELECT ${HEAD} FROM procurement.rfq WHERE ($1::text IS NULL OR status = $1)${sc} ORDER BY created_at DESC, id DESC LIMIT 200`, p)
  ).rows.map(head);
}

export async function createRfq(tx: Tx, body: unknown, scope?: readonly string[]): Promise<RfqView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['branchId', 'quoteBy', 'neededBy', 'note', 'supplierIds', 'lines'].includes(k)) throw fieldError(k, 'is not a known field');
  if (typeof b.branchId !== 'string' || !UUID_RE.test(b.branchId)) throw fieldError('branchId', 'is required');
  assertInScope(scope, b.branchId, 'branch');
  for (const k of ['quoteBy', 'neededBy'])
    if (b[k] != null && (typeof b[k] !== 'string' || !DATE.test(b[k] as string))) throw fieldError(k, 'must be a date (YYYY-MM-DD)');
  if (b.note != null && (typeof b.note !== 'string' || b.note.length > 500)) throw fieldError('note', 'must be text up to 500 characters');
  const sup = b.supplierIds;
  if (
    !Array.isArray(sup) ||
    sup.length < 2 ||
    sup.length > 20 ||
    new Set(sup).size !== sup.length ||
    sup.some((s) => typeof s !== 'string' || !UUID_RE.test(s))
  )
    throw fieldError('supplierIds', 'give 2 to 20 different suppliers to compare');
  const raw = b.lines;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 200) throw fieldError('lines', 'give 1 to 200 lines');
  const seen = new Set<string>();
  const lines = raw.map((x, i) => {
    const l = (x ?? {}) as Record<string, unknown>;
    for (const k of Object.keys(l)) if (!['skuId', 'qty'].includes(k)) throw fieldError(`lines[${i}].${k}`, 'is not a known field');
    if (typeof l.skuId !== 'string' || !UUID_RE.test(l.skuId)) throw fieldError(`lines[${i}].skuId`, 'is required');
    if (seen.has(l.skuId)) throw fieldError(`lines[${i}].skuId`, 'appears twice; add the quantities together');
    seen.add(l.skuId);
    if (typeof l.qty !== 'string' || !/^\d{1,12}(\.\d{1,6})?$/.test(l.qty) || Number(l.qty) <= 0)
      throw fieldError(`lines[${i}].qty`, 'must be a quantity above zero, as text');
    return { skuId: l.skuId, qty: l.qty };
  });
  if (!(await tx.query(`SELECT 1 FROM org.branch WHERE id = $1`, [b.branchId])).rows[0]) throw notFound('branch');
  for (const [i, l] of lines.entries())
    if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [l.skuId])).rows[0])
      throw fieldError(`lines[${i}].skuId`, 'is not a product of this franchise', 'NOT_FOUND');
  for (const s of sup as string[])
    if (!(await tx.query(`SELECT 1 FROM procurement.supplier WHERE id = $1`, [s])).rows[0])
      throw fieldError('supplierIds', 'a supplier is not of this franchise', 'NOT_FOUND');
  const id = uuidv7();
  const number = `RFQ-${id.slice(-8).toUpperCase()}`;
  await tx.query(
    `INSERT INTO procurement.rfq (tenant_id, id, number, branch_id, quote_by, needed_by, note, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::date, $5::date, $6, $7)`,
    [id, number, b.branchId, b.quoteBy ?? null, b.neededBy ?? null, b.note ?? null, tx.ctx.actorId],
  );
  for (const [i, l] of lines.entries())
    await tx.query(
      `INSERT INTO procurement.rfq_line (tenant_id, id, rfq_id, line_no, sku_id, qty) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::numeric)`,
      [uuidv7(), id, i + 1, l.skuId, l.qty],
    );
  for (const s of sup as string[])
    await tx.query(`INSERT INTO procurement.rfq_supplier (tenant_id, rfq_id, supplier_id) VALUES (shared.current_tenant(), $1, $2)`, [id, s]);
  await audit(tx, 'procurement.rfq.create', 'procurement.rfq', id, { number, suppliers: sup.length, lines: lines.length });
  return getRfq(tx, id, scope);
}

/** DRAFT -> SENT: the invited suppliers may now quote. (Delivery of the request to the supplier is M14; here it is recorded and the event raised.) */
export async function sendRfq(tx: Tx, id: string, scope?: readonly string[]): Promise<RfqView> {
  const x = await load(tx, id, scope, true);
  state(x, 'only a draft can be sent', 'DRAFT');
  await tx.query(`UPDATE procurement.rfq SET status = 'SENT', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'procurement.rfq.send', 'procurement.rfq', id, { number: x.number });
  await emit(tx, 'Rfq', id, 'RfqSent', { rfqId: id, branchId: x.branch_id });
  return getRfq(tx, id, scope);
}

/** Records (or replaces) one supplier's quote while the RFQ is SENT. Prices are per line; a supplier may quote some lines only. */
export async function recordQuote(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<RfqView> {
  const x = await load(tx, id, scope, true);
  state(x, 'quotes are taken only while it is sent', 'SENT');
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['supplierId', 'validUntil', 'deliveryDays', 'paymentTerms', 'note', 'prices'].includes(k)) throw fieldError(k, 'is not a known field');
  if (typeof b.supplierId !== 'string' || !UUID_RE.test(b.supplierId)) throw fieldError('supplierId', 'is required');
  if (!(await tx.query(`SELECT 1 FROM procurement.rfq_supplier WHERE rfq_id = $1 AND supplier_id = $2`, [id, b.supplierId])).rows[0])
    throw fieldError('supplierId', 'was not invited to this RFQ', 'NOT_FOUND');
  if (b.validUntil != null && (typeof b.validUntil !== 'string' || !DATE.test(b.validUntil))) throw fieldError('validUntil', 'must be a date (YYYY-MM-DD)');
  if (b.deliveryDays != null && (!Number.isInteger(b.deliveryDays) || (b.deliveryDays as number) < 0 || (b.deliveryDays as number) > 365))
    throw fieldError('deliveryDays', 'must be a whole number from 0 to 365');
  if (b.paymentTerms != null && (typeof b.paymentTerms !== 'string' || b.paymentTerms.length > 200))
    throw fieldError('paymentTerms', 'must be text up to 200 characters');
  if (b.note != null && (typeof b.note !== 'string' || b.note.length > 500)) throw fieldError('note', 'must be text up to 500 characters');
  const prices = b.prices;
  if (!Array.isArray(prices) || prices.length === 0) throw fieldError('prices', 'give at least one line price');
  const lineIds = new Set((await tx.query(`SELECT id FROM procurement.rfq_line WHERE rfq_id = $1`, [id])).rows.map((r) => r.id as string));
  const seen = new Set<string>();
  for (const [i, p] of prices.entries()) {
    const l = (p ?? {}) as Record<string, unknown>;
    if (typeof l.rfqLineId !== 'string' || !lineIds.has(l.rfqLineId)) throw fieldError(`prices[${i}].rfqLineId`, 'is not a line of this RFQ', 'NOT_FOUND');
    if (seen.has(l.rfqLineId)) throw fieldError(`prices[${i}].rfqLineId`, 'appears twice');
    seen.add(l.rfqLineId);
    if (typeof l.unitPrice !== 'string' || !PRICE.test(l.unitPrice))
      throw fieldError(`prices[${i}].unitPrice`, 'must be a price with up to 4 decimals, as text');
  }
  const old = (await tx.query(`SELECT id FROM procurement.rfq_quote WHERE rfq_id = $1 AND supplier_id = $2`, [id, b.supplierId])).rows[0];
  if (old) {
    await tx.query(`DELETE FROM procurement.rfq_quote_line WHERE quote_id = $1`, [old.id]);
    await tx.query(`DELETE FROM procurement.rfq_quote WHERE id = $1`, [old.id]);
  }
  const qid = uuidv7();
  await tx.query(
    `INSERT INTO procurement.rfq_quote (tenant_id, id, rfq_id, supplier_id, valid_until, delivery_days, payment_terms, note, entered_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::date, $5, $6, $7, $8)`,
    [qid, id, b.supplierId, b.validUntil ?? null, b.deliveryDays ?? null, b.paymentTerms ?? null, b.note ?? null, tx.ctx.actorId],
  );
  for (const p of prices as { rfqLineId: string; unitPrice: string }[])
    await tx.query(
      `INSERT INTO procurement.rfq_quote_line (tenant_id, quote_id, rfq_line_id, unit_price) VALUES (shared.current_tenant(), $1, $2, $3::numeric)`,
      [qid, p.rfqLineId, p.unitPrice],
    );
  await audit(tx, 'procurement.rfq.quote', 'procurement.rfq', id, { supplierId: b.supplierId, lines: prices.length, replaced: Boolean(old) });
  return getRfq(tx, id, scope);
}

export async function closeRfq(tx: Tx, id: string, scope?: readonly string[]): Promise<RfqView> {
  const x = await load(tx, id, scope, true);
  state(x, 'only a sent RFQ can be closed', 'SENT');
  if (!(await tx.query(`SELECT 1 FROM procurement.rfq_quote WHERE rfq_id = $1 LIMIT 1`, [id])).rows[0])
    throw new DomainError('NO_QUOTES', 'no supplier has quoted yet');
  await tx.query(`UPDATE procurement.rfq SET status = 'CLOSED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'procurement.rfq.close', 'procurement.rfq', id, { number: x.number });
  return getRfq(tx, id, scope);
}

export async function cancelRfq(tx: Tx, id: string, scope?: readonly string[]): Promise<RfqView> {
  const x = await load(tx, id, scope, true);
  if (x.status === 'CANCELLED') return getRfq(tx, id, scope);
  state(x, 'it can no longer be cancelled', 'DRAFT', 'SENT', 'CLOSED');
  await tx.query(`UPDATE procurement.rfq SET status = 'CANCELLED', version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'procurement.rfq.cancel', 'procurement.rfq', id, { number: x.number });
  return getRfq(tx, id, scope);
}

export interface ComparisonLine {
  rfqLineId: string;
  skuId: string;
  skuCode: string;
  qty: string;
  quotes: { supplierId: string; quoteId: string; unitPrice: string; lineTotal: string; lowest: boolean }[];
  lowestSupplierId: string | null;
  awardedQuoteId: string | null;
}
export interface Comparison {
  rfqId: string;
  status: Status;
  lines: ComparisonLine[];
  suppliers: {
    supplierId: string;
    quoteId: string | null;
    deliveryDays: number | null;
    paymentTerms: string | null;
    validUntil: string | null;
    quotedLines: number;
    total: string;
    coversAll: boolean;
  }[];
}
/** UC-G05: per line every supplier's price (lowest flagged), and per supplier the total of the lines it quoted and whether it covers every line. */
export async function compareRfq(tx: Tx, id: string, scope?: readonly string[]): Promise<Comparison> {
  const x = await load(tx, id, scope);
  const lines = (
    await tx.query(
      `SELECT l.id, l.sku_id, s.code AS sku_code, l.qty::text FROM procurement.rfq_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id WHERE l.rfq_id = $1 ORDER BY l.line_no`,
      [id],
    )
  ).rows;
  const q = (
    await tx.query(
      `SELECT q.id AS quote_id, q.supplier_id, ql.rfq_line_id, ql.unit_price::text AS price, round(ql.unit_price * l.qty, 2)::text AS total
         FROM procurement.rfq_quote q JOIN procurement.rfq_quote_line ql ON ql.tenant_id = q.tenant_id AND ql.quote_id = q.id JOIN procurement.rfq_line l ON l.tenant_id = ql.tenant_id AND l.id = ql.rfq_line_id
        WHERE q.rfq_id = $1`,
      [id],
    )
  ).rows;
  const awards = (await tx.query(`SELECT rfq_line_id, quote_id FROM procurement.rfq_award WHERE rfq_id = $1`, [id])).rows;
  const sup = (
    await tx.query(
      `SELECT rs.supplier_id, q.id AS quote_id, q.delivery_days, q.payment_terms, to_char(q.valid_until,'YYYY-MM-DD') AS valid_until
         FROM procurement.rfq_supplier rs LEFT JOIN procurement.rfq_quote q ON q.tenant_id = rs.tenant_id AND q.rfq_id = rs.rfq_id AND q.supplier_id = rs.supplier_id WHERE rs.rfq_id = $1 ORDER BY rs.supplier_id`,
      [id],
    )
  ).rows;
  const out: ComparisonLine[] = lines.map((l) => {
    const mine = q.filter((r) => r.rfq_line_id === l.id);
    const min = mine.length ? Math.min(...mine.map((r) => Number(r.price))) : null;
    const quotes = mine
      .map((r) => ({
        supplierId: r.supplier_id as string,
        quoteId: r.quote_id as string,
        unitPrice: r.price as string,
        lineTotal: r.total as string,
        lowest: Number(r.price) === min,
      }))
      .sort((a, b) => Number(a.unitPrice) - Number(b.unitPrice) || a.supplierId.localeCompare(b.supplierId));
    return {
      rfqLineId: l.id,
      skuId: l.sku_id,
      skuCode: l.sku_code,
      qty: l.qty,
      quotes,
      lowestSupplierId: quotes.find((r) => r.lowest)?.supplierId ?? null,
      awardedQuoteId: awards.find((a) => a.rfq_line_id === l.id)?.quote_id ?? null,
    };
  });
  return {
    rfqId: id,
    status: x.status,
    lines: out,
    suppliers: sup.map((s) => {
      const mine = q.filter((r) => r.quote_id === s.quote_id);
      const total = mine.reduce((a, r) => a + Math.round(Number(r.total) * 100), 0) / 100;
      return {
        supplierId: s.supplier_id,
        quoteId: s.quote_id ?? null,
        deliveryDays: s.delivery_days ?? null,
        paymentTerms: s.payment_terms ?? null,
        validUntil: s.valid_until ?? null,
        quotedLines: mine.length,
        total: total.toFixed(2),
        coversAll: mine.length === lines.length,
      };
    }),
  };
}

/**
 * UC-G05 award. `awards` maps each line to the winning supplier. A different person than the creator awards (DB CHECK too); every line must be awarded; a winner that is not the lowest quote
 * needs a reason. One DRAFT purchase order per winning supplier is raised at the quoted prices into `warehouseId`.
 */
export async function awardRfq(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<{ rfq: RfqView; orderIds: string[] }> {
  const x = await load(tx, id, scope, true);
  if (x.status === 'AWARDED' && x.awarded_by === tx.ctx.actorId) {
    const done = await tx.query(`SELECT DISTINCT po_id FROM procurement.rfq_award WHERE rfq_id = $1 AND po_id IS NOT NULL`, [id]);
    return { rfq: await getRfq(tx, id, scope), orderIds: done.rows.map((r) => r.po_id as string) };
  }
  state(x, 'only a closed RFQ can be awarded', 'CLOSED');
  if (x.created_by === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'the person who raised the RFQ cannot award it');
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['warehouseId', 'awards'].includes(k)) throw fieldError(k, 'is not a known field');
  if (typeof b.warehouseId !== 'string' || !UUID_RE.test(b.warehouseId)) throw fieldError('warehouseId', 'is required');
  if (!Array.isArray(b.awards) || b.awards.length === 0) throw fieldError('awards', 'award every line');
  const cmp = await compareRfq(tx, id, scope);
  const chosen = new Map<string, { supplierId: string; quoteId: string; price: string; qty: string; skuId: string }>();
  for (const [i, a] of (b.awards as Record<string, unknown>[]).entries()) {
    const line = cmp.lines.find((l) => l.rfqLineId === a?.rfqLineId);
    if (!line) throw fieldError(`awards[${i}].rfqLineId`, 'is not a line of this RFQ', 'NOT_FOUND');
    if (chosen.has(line.rfqLineId)) throw fieldError(`awards[${i}].rfqLineId`, 'appears twice');
    const quote = line.quotes.find((qq) => qq.supplierId === a.supplierId);
    if (!quote) throw fieldError(`awards[${i}].supplierId`, 'has not quoted this line', 'NOT_FOUND');
    if (!quote.lowest) {
      if (typeof a.reason !== 'string' || a.reason.trim().length < 3 || a.reason.trim().length > 300)
        throw fieldError(`awards[${i}].reason`, 'a reason of 3-300 characters is needed to choose a quote that is not the lowest');
    }
    chosen.set(line.rfqLineId, { supplierId: quote.supplierId, quoteId: quote.quoteId, price: quote.unitPrice, qty: line.qty, skuId: line.skuId });
    (a as Record<string, unknown>).__q = quote.quoteId;
  }
  if (chosen.size !== cmp.lines.length) throw fieldError('awards', 'every line of the RFQ must be awarded');
  const today = (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
  const bySupplier = new Map<string, { skuId: string; qty: string; rate: string; discountPct: string }[]>();
  for (const c of chosen.values())
    bySupplier.set(c.supplierId, [...(bySupplier.get(c.supplierId) ?? []), { skuId: c.skuId, qty: c.qty, rate: c.price, discountPct: '0' }]);
  const orderIds: string[] = [];
  const poOf = new Map<string, string>();
  for (const [supplierId, lines] of bySupplier) {
    const po = await createOrder(
      tx,
      { branchId: x.branch_id, supplierId, warehouseId: b.warehouseId, orderDate: today, notes: `From ${x.number}`, lines },
      scope,
    );
    orderIds.push(po.id);
    poOf.set(supplierId, po.id);
  }
  for (const [i, a] of (b.awards as Record<string, unknown>[]).entries()) {
    const c = chosen.get(a.rfqLineId as string)!;
    await tx.query(
      `INSERT INTO procurement.rfq_award (tenant_id, rfq_id, rfq_line_id, quote_id, reason, po_id) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`,
      [id, a.rfqLineId, c.quoteId, typeof a.reason === 'string' ? a.reason.trim() : null, poOf.get(c.supplierId)],
    );
    void i;
  }
  await tx.query(`UPDATE procurement.rfq SET status = 'AWARDED', awarded_by = $2, awarded_at = now(), version = version + 1 WHERE id = $1`, [
    id,
    tx.ctx.actorId,
  ]);
  await audit(tx, 'procurement.rfq.award', 'procurement.rfq', id, { number: x.number, orders: orderIds.length });
  await emit(tx, 'Rfq', id, 'RfqAwarded', { rfqId: id, orderIds });
  return { rfq: await getRfq(tx, id, scope), orderIds };
}
