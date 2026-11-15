import { add, dec, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { partyLedger } from '#finance';
import type { LedgerEntry } from '#finance';
import { AGING_BUCKETS, agingBucket, csvCell, isIsoDate, parseSettings, splitGst } from '../domain/procurement.ts';
import type { AgingBucket } from '../domain/procurement.ts';
import { assertId, businessToday, fieldError, loadSettings, notFound, scopeClause, staleVersion } from './common.ts';
import { audit } from './common.ts';
import { outstandingSql } from './payables-sql.ts';

// UC-105 supplier ledger and ageing, UC-108 purchase price history, UC-110 purchase register, and the franchise's procurement settings. Reports are queries over the documents and the
// journals; the ledger comes from M10's party sub-ledger so it can never disagree with the books.

export interface SupplierLedgerRow extends LedgerEntry {
  document: string | null;
  reference: string | null;
}
export async function supplierLedger(
  tx: Tx,
  supplierId: string,
  f: { from?: string; to?: string } = {},
): Promise<{
  supplierId: string;
  name: string;
  code: string;
  opening: string;
  entries: SupplierLedgerRow[];
  closing: string;
  outstandingBills: string;
  unallocatedAdvance: string;
}> {
  assertId(supplierId, 'supplier');
  for (const k of ['from', 'to'] as const) if (f[k] !== undefined && !isIsoDate(f[k])) throw fieldError(k, 'must be a date (YYYY-MM-DD)');
  const s = await tx.query<{ name: string; code: string }>(`SELECT name, code FROM procurement.supplier WHERE id = $1`, [supplierId]);
  if (!s.rows[0]) throw notFound('supplier');
  const l = await partyLedger(tx, { partyType: 'SUPPLIER', partyId: supplierId, ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}) });
  const ids = (t: string): string[] => [...new Set(l.entries.filter((e) => e.sourceType === t).map((e) => e.sourceId))];
  const bills = await tx.query<{ id: string; number: string | null; supplier_invoice_no: string; kind: string }>(
    `SELECT id::text, number, supplier_invoice_no, kind FROM procurement.purchase_bill WHERE id = ANY($1::uuid[])`,
    [ids('procurement.bill')],
  );
  const rets = await tx.query<{ id: string; number: string }>(`SELECT id::text, number FROM procurement.purchase_return WHERE id = ANY($1::uuid[])`, [
    ids('procurement.return'),
  ]);
  const pays = await tx.query<{ id: string; number: string; reference: string | null }>(
    `SELECT id::text, number, reference FROM procurement.supplier_payment WHERE id = ANY($1::uuid[])`,
    [ids('procurement.payment')],
  );
  const adjs = await tx.query<{ id: string; number: string; supplier_doc_no: string | null }>(
    `SELECT id::text, number, supplier_doc_no FROM procurement.supplier_adjustment WHERE id = ANY($1::uuid[])`,
    [ids('procurement.adjustment')],
  );
  const am = new Map(adjs.rows.map((a) => [a.id, { number: a.number, reference: a.supplier_doc_no }]));
  const bm = new Map(bills.rows.map((b) => [b.id, b]));
  const rm = new Map(rets.rows.map((r) => [r.id, r]));
  const pm = new Map(pays.rows.map((p) => [p.id, p]));
  const entries = l.entries.map((e): SupplierLedgerRow => {
    if (e.sourceType === 'procurement.bill') {
      const b = bm.get(e.sourceId);
      return {
        ...e,
        document: b?.kind === 'OPENING' ? 'Opening balance' : (b?.number ?? null),
        reference: b?.kind === 'OPENING' ? null : (b?.supplier_invoice_no ?? null),
      };
    }
    if (e.sourceType === 'procurement.adjustment')
      return { ...e, document: am.get(e.sourceId)?.number ?? null, reference: am.get(e.sourceId)?.reference ?? null };
    if (e.sourceType === 'procurement.return') return { ...e, document: rm.get(e.sourceId)?.number ?? null, reference: null };
    if (e.sourceType === 'procurement.payment') return { ...e, document: pm.get(e.sourceId)?.number ?? null, reference: pm.get(e.sourceId)?.reference ?? null };
    return { ...e, document: null, reference: null };
  });
  const open = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(${outstandingSql('b')}), 0)::text AS v FROM procurement.purchase_bill b WHERE b.supplier_id = $1 AND b.status = 'POSTED'`,
    [supplierId],
  );
  const adv = await tx.query<{ v: string }>(
    `SELECT coalesce(sum(p.amount - coalesce((SELECT sum(a.amount) FROM procurement.payment_allocation a WHERE a.tenant_id = p.tenant_id AND a.payment_id = p.id), 0)), 0)::text AS v FROM procurement.supplier_payment p WHERE p.supplier_id = $1`,
    [supplierId],
  );
  return {
    supplierId,
    name: s.rows[0].name,
    code: s.rows[0].code,
    opening: l.opening,
    entries,
    closing: l.closing,
    outstandingBills: open.rows[0]!.v,
    unallocatedAdvance: adv.rows[0]!.v,
  };
}

export interface AgingRow {
  supplierId: string;
  supplierName: string;
  buckets: Record<AgingBucket, string>;
  total: string;
  unallocatedAdvance: string;
}
/** UC-105 outstanding with ageing buckets from the due date. Advances that are not yet allocated are shown beside, not netted silently. */
export async function payablesAging(
  tx: Tx,
  f: { asOf?: string; supplierId?: string; scope?: readonly string[] } = {},
): Promise<{ asOf: string; rows: AgingRow[]; totals: Record<AgingBucket, string>; total: string }> {
  const asOf = f.asOf ?? (await businessToday(tx));
  if (!isIsoDate(asOf)) throw fieldError('asOf', 'must be a date (YYYY-MM-DD)');
  const p: unknown[] = [asOf];
  const out = outstandingSql('b', '$1::date'); // only what was settled by the as-of date counts, so a back-dated ageing agrees with the ledger of that date
  let where = `WHERE b.status = 'POSTED' AND b.invoice_date <= $1::date AND ${out} > 0` + scopeClause(f.scope, 'b.branch_id', p);
  if (f.supplierId) {
    p.push(f.supplierId);
    where += ` AND b.supplier_id = $${p.length}`;
  }
  const r = await tx.query<{ supplier_id: string; name: string; due: string; out: string }>(
    `SELECT b.supplier_id::text, s.name, to_char(b.due_date,'YYYY-MM-DD') AS due, ${out}::text AS out FROM procurement.purchase_bill b
       JOIN procurement.supplier s ON s.tenant_id = b.tenant_id AND s.id = b.supplier_id ${where} ORDER BY s.name, b.due_date`,
    p,
  );
  const by = new Map<string, { name: string; b: Record<AgingBucket, bigint> }>();
  const zero = (): Record<AgingBucket, bigint> => ({ NOT_DUE: 0n, '1-30': 0n, '31-60': 0n, '61-90': 0n, '90+': 0n });
  for (const x of r.rows) {
    const e = by.get(x.supplier_id) ?? { name: x.name, b: zero() };
    const k = agingBucket(x.due, asOf);
    e.b[k] = add(e.b[k], dec(x.out));
    by.set(x.supplier_id, e);
  }
  const ap: unknown[] = [asOf];
  let advWhere = 'WHERE p.payment_date <= $1::date' + scopeClause(f.scope, 'p.branch_id', ap);
  if (f.supplierId) {
    ap.push(f.supplierId);
    advWhere += ` AND p.supplier_id = $${ap.length}`;
  }
  const adv = await tx.query<{ supplier_id: string; v: string }>(
    `SELECT p.supplier_id::text, sum(p.amount - coalesce((SELECT sum(a.amount) FROM procurement.payment_allocation a JOIN procurement.purchase_bill ab ON ab.tenant_id = a.tenant_id AND ab.id = a.bill_id
         WHERE a.tenant_id = p.tenant_id AND a.payment_id = p.id AND ab.invoice_date <= $1::date), 0))::text AS v
       FROM procurement.supplier_payment p ${advWhere} GROUP BY p.supplier_id`,
    ap,
  );
  const advBy = new Map(adv.rows.map((x) => [x.supplier_id, x.v]));
  const totals = zero();
  const rows: AgingRow[] = [];
  for (const [supplierId, e] of by) {
    let total = 0n;
    const buckets = {} as Record<AgingBucket, string>;
    for (const k of AGING_BUCKETS) {
      buckets[k] = toFixed(e.b[k], 4);
      total = add(total, e.b[k]);
      totals[k] = add(totals[k], e.b[k]);
    }
    rows.push({ supplierId, supplierName: e.name, buckets, total: toFixed(total, 4), unallocatedAdvance: advBy.get(supplierId) ?? '0.0000' });
  }
  // A supplier that is paid up but holds an unallocated advance has no open bill, yet the advance is real money on the supplier's account (it is in the control account): list it, or the
  // payables reconciliation reports a variance that is not there.
  const orphan = adv.rows.filter((x) => !by.has(x.supplier_id) && dec(x.v) !== 0n);
  if (orphan.length) {
    const names = await tx.query<{ id: string; name: string }>(`SELECT id::text, name FROM procurement.supplier WHERE id = ANY($1::uuid[])`, [
      orphan.map((x) => x.supplier_id),
    ]);
    const nm = new Map(names.rows.map((x) => [x.id, x.name]));
    const none = {} as Record<AgingBucket, string>;
    for (const k of AGING_BUCKETS) none[k] = toFixed(0n, 4);
    for (const x of orphan)
      rows.push({ supplierId: x.supplier_id, supplierName: nm.get(x.supplier_id) ?? '', buckets: { ...none }, total: toFixed(0n, 4), unallocatedAdvance: x.v });
  }
  const grand = AGING_BUCKETS.reduce((s, k) => add(s, totals[k]), 0n);
  return {
    asOf,
    rows,
    totals: Object.fromEntries(AGING_BUCKETS.map((k) => [k, toFixed(totals[k], 4)])) as Record<AgingBucket, string>,
    total: toFixed(grand, 4),
  };
}

export interface PriceHistory {
  skuId: string;
  last: { supplierId: string; supplierName: string; rate: string; date: string } | null;
  lowest: { supplierId: string; supplierName: string; rate: string; date: string } | null;
  history: { supplierId: string; supplierName: string; rate: string; netUnitCost: string; qty: string; date: string; billNumber: string | null }[];
}
/** UC-108: the last N purchase rates of a product by supplier, from POSTED bills only. No history shows nothing, never a made-up price. */
export async function priceHistory(tx: Tx, skuId: string, f: { supplierId?: string; limit?: number; scope?: readonly string[] } = {}): Promise<PriceHistory> {
  assertId(skuId, 'product');
  const p: unknown[] = [skuId];
  let where = `WHERE l.sku_id = $1 AND b.status = 'POSTED' AND b.kind NOT IN ('OPENING','ADJUSTMENT')` + scopeClause(f.scope, 'b.branch_id', p);
  if (f.supplierId) {
    p.push(f.supplierId);
    where += ` AND b.supplier_id = $${p.length}`;
  }
  p.push(Math.min(Math.max(f.limit ?? 10, 1), 100));
  const r = await tx.query(
    `SELECT b.supplier_id::text, s.name AS supplier_name, l.rate::text, l.net_unit_cost::text, l.qty::text, to_char(b.invoice_date,'YYYY-MM-DD') AS d, b.number
       FROM procurement.purchase_bill_line l JOIN procurement.purchase_bill b ON b.tenant_id = l.tenant_id AND b.id = l.bill_id JOIN procurement.supplier s ON s.tenant_id = b.tenant_id AND s.id = b.supplier_id
       ${where} ORDER BY b.invoice_date DESC, b.posted_at DESC LIMIT $${p.length}`,
    p,
  );
  const history = r.rows.map((x) => ({
    supplierId: x.supplier_id,
    supplierName: x.supplier_name,
    rate: x.rate,
    netUnitCost: x.net_unit_cost,
    qty: x.qty,
    date: x.d,
    billNumber: x.number,
  }));
  let lowest: PriceHistory['lowest'] = null;
  for (const h of history)
    if (!lowest || dec(h.netUnitCost) < dec(lowest.rate))
      lowest = { supplierId: h.supplierId, supplierName: h.supplierName, rate: h.netUnitCost, date: h.date };
  const first = history[0];
  return {
    skuId,
    last: first ? { supplierId: first.supplierId, supplierName: first.supplierName, rate: first.netUnitCost, date: first.date } : null,
    lowest,
    history,
  };
}

export interface RegisterRow {
  type: 'BILL' | 'DIRECT' | 'DEBIT_NOTE';
  date: string;
  number: string | null;
  supplierId: string;
  supplierName: string;
  gstin: string | null;
  invoiceNo: string | null;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
  status: string;
}
/** UC-110: posted bills (positive) and debit notes (negative) with the GST split, so the register totals tie to the purchase and input-tax ledgers. */
export async function purchaseRegister(
  tx: Tx,
  f: { from?: string; to?: string; supplierId?: string; branchId?: string; scope?: readonly string[] } = {},
): Promise<{ rows: RegisterRow[]; totals: { taxable: string; cgst: string; sgst: string; igst: string; total: string } }> {
  for (const k of ['from', 'to'] as const) if (f[k] !== undefined && !isIsoDate(f[k])) throw fieldError(k, 'must be a date (YYYY-MM-DD)');
  const p: unknown[] = [];
  let bw = `WHERE b.status = 'POSTED' AND b.kind NOT IN ('OPENING','ADJUSTMENT')` + scopeClause(f.scope, 'b.branch_id', p);
  const add2 = (cond: string, v: unknown): void => {
    p.push(v);
    bw += ` AND ${cond.replace('$$', `$${p.length}`)}`;
  };
  if (f.from) add2('b.invoice_date >= $$::date', f.from);
  if (f.to) add2('b.invoice_date <= $$::date', f.to);
  if (f.supplierId) add2('b.supplier_id = $$', f.supplierId);
  if (f.branchId) add2('b.branch_id = $$', f.branchId);
  const bills = await tx.query(
    `SELECT b.kind, to_char(b.invoice_date,'YYYY-MM-DD') AS d, b.number, b.supplier_id::text, s.name, s.gstin, b.supplier_invoice_no, b.subtotal::text AS taxable, b.cgst::text, b.sgst::text, b.igst::text, b.total::text, b.status
       FROM procurement.purchase_bill b JOIN procurement.supplier s ON s.tenant_id = b.tenant_id AND s.id = b.supplier_id ${bw} ORDER BY b.invoice_date, b.number`,
    p,
  );
  const q: unknown[] = [];
  let rw = 'WHERE true' + scopeClause(f.scope, 'r.branch_id', q);
  const add3 = (cond: string, v: unknown): void => {
    q.push(v);
    rw += ` AND ${cond.replace('$$', `$${q.length}`)}`;
  };
  if (f.from) add3('r.return_date >= $$::date', f.from);
  if (f.to) add3('r.return_date <= $$::date', f.to);
  if (f.supplierId) add3('r.supplier_id = $$', f.supplierId);
  if (f.branchId) add3('r.branch_id = $$', f.branchId);
  const rets = await tx.query(
    `SELECT to_char(r.return_date,'YYYY-MM-DD') AS d, r.number, r.supplier_id::text, s.name, s.gstin, b.supplier_invoice_no, r.taxable::text, r.tax_total::text, r.total::text, b.intra_state
       FROM procurement.purchase_return r JOIN procurement.supplier s ON s.tenant_id = r.tenant_id AND s.id = r.supplier_id JOIN procurement.purchase_bill b ON b.tenant_id = r.tenant_id AND b.id = r.bill_id ${rw} ORDER BY r.return_date, r.number`,
    q,
  );
  const neg = (s: string): string => toFixed(-dec(s), 4);
  const rows: RegisterRow[] = [
    ...bills.rows.map((x): RegisterRow => ({
      type: x.kind,
      date: x.d,
      number: x.number,
      supplierId: x.supplier_id,
      supplierName: x.name,
      gstin: x.gstin,
      invoiceNo: x.supplier_invoice_no,
      taxable: x.taxable,
      cgst: x.cgst,
      sgst: x.sgst,
      igst: x.igst,
      total: x.total,
      status: x.status,
    })),
    ...rets.rows.map((x): RegisterRow => {
      const g = splitGst(x.tax_total, x.intra_state);
      return {
        type: 'DEBIT_NOTE',
        date: x.d,
        number: x.number,
        supplierId: x.supplier_id,
        supplierName: x.name,
        gstin: x.gstin,
        invoiceNo: x.supplier_invoice_no,
        taxable: neg(x.taxable),
        cgst: neg(g.cgst),
        sgst: neg(g.sgst),
        igst: neg(g.igst),
        total: neg(x.total),
        status: 'POSTED',
      };
    }),
  ].sort((a, b) => a.date.localeCompare(b.date) || (a.number ?? '').localeCompare(b.number ?? ''));
  const sum = (k: 'taxable' | 'cgst' | 'sgst' | 'igst' | 'total'): string =>
    toFixed(
      rows.reduce((s, r) => add(s, dec(r[k])), 0n),
      4,
    );
  return { rows, totals: { taxable: sum('taxable'), cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst'), total: sum('total') } };
}
export function registerCsv(r: Awaited<ReturnType<typeof purchaseRegister>>): string {
  const head = ['Type', 'Date', 'Number', 'Supplier', 'GSTIN', 'Supplier invoice', 'Taxable value', 'CGST', 'SGST', 'IGST', 'Total', 'Status'];
  const lines = [head.map(csvCell).join(',')];
  for (const x of r.rows)
    lines.push([x.type, x.date, x.number, x.supplierName, x.gstin, x.invoiceNo, x.taxable, x.cgst, x.sgst, x.igst, x.total, x.status].map(csvCell).join(','));
  lines.push(['TOTAL', '', '', '', '', '', r.totals.taxable, r.totals.cgst, r.totals.sgst, r.totals.igst, r.totals.total, ''].map(csvCell).join(','));
  return lines.join('\r\n') + '\r\n';
}

// ---- settings -------------------------------------------------------------------------------------------------------------------------
export interface SettingsView {
  allowDirectPurchase: boolean;
  receiptTolerancePct: string;
  priceTolerancePct: string;
  version: number;
}
export const getSettings = (tx: Tx): Promise<SettingsView> => loadSettings(tx);
export async function updateSettings(tx: Tx, body: unknown, expectedVersion: number): Promise<SettingsView> {
  const input = parseSettings(body);
  const cur = await loadSettings(tx);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  await tx.query(
    `UPDATE procurement.setting SET allow_direct_purchase = coalesce($1, allow_direct_purchase), receipt_tolerance_pct = coalesce($2::numeric, receipt_tolerance_pct),
            price_tolerance_pct = coalesce($3::numeric, price_tolerance_pct), version = version + 1, updated_at = now()`,
    [input.allowDirectPurchase ?? null, input.receiptTolerancePct ?? null, input.priceTolerancePct ?? null],
  );
  await audit(tx, 'procurement.settings.update', 'procurement.setting', undefined, { fields: Object.keys(input), before: cur });
  return loadSettings(tx);
}
