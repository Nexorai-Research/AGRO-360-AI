import { add, cmp, dec, mul, ratio, sub, toFixed } from '#kernel';
import type { Dec } from '#kernel';
import { isValidGstin, splitGst } from './tax.ts';

// M11 return data, pure part (UC-201..206): GSTR-1 sections, GSTR-3B figures, HSN summary, input-credit matching against GSTR-2B, reverse charge and TDS / TCS. No database, no clock, no rate of
// its own: every rate, threshold and limit is handed in as data. The functions build the DATA a qualified person reviews; they do not file anything and never claim legal compliance (D3101).

const Z: Dec = 0n;
const sum = (xs: readonly string[]): Dec => xs.reduce((a, x) => add(a, dec(x)), Z);
const m2 = (v: Dec): string => toFixed(v, 2);
const m4 = (v: Dec): string => toFixed(v, 4);

// ---- periods ------------------------------------------------------------------------------------------------------------------------------
export const PERIOD_RE = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
export function periodRange(period: string): { from: string; to: string } {
  if (!PERIOD_RE.test(period)) throw new RangeError('period must be YYYY-MM');
  const y = Number(period.slice(0, 4));
  const mo = Number(period.slice(5, 7));
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return { from: `${period}-01`, to: `${period}-${String(last).padStart(2, '0')}` };
}
/** Indian financial year label of a date: 2026-11-05 -> 2026-27. */
export function fyLabelOf(date: string): string {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}
export function fyStart(date: string): string {
  const y = Number(date.slice(0, 4));
  return `${Number(date.slice(5, 7)) >= 4 ? y : y - 1}-04-01`;
}
export const normInvoiceNo = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');

// ---- UQC (UC-203) -------------------------------------------------------------------------------------------------------------------------
/** Unit code of the franchise -> the unit quantity code of the return. A built-in guess for common agro units; the franchise can override any of them in the settings. */
export const UQC_DEFAULT: Readonly<Record<string, string>> = {
  KG: 'KGS',
  KGS: 'KGS',
  G: 'GMS',
  GM: 'GMS',
  GMS: 'GMS',
  L: 'LTR',
  LTR: 'LTR',
  LT: 'LTR',
  ML: 'MLT',
  MLT: 'MLT',
  NOS: 'NOS',
  NO: 'NOS',
  PCS: 'PCS',
  PC: 'PCS',
  UNIT: 'NOS',
  BAG: 'BAG',
  BOX: 'BOX',
  BTL: 'BTL',
  BOTTLE: 'BTL',
  PKT: 'PAC',
  PACK: 'PAC',
  PAC: 'PAC',
  MTR: 'MTR',
  M: 'MTR',
  TON: 'TON',
  TNE: 'TNE',
  QTL: 'QTL',
  CAN: 'CAN',
  PAIR: 'PRS',
};
export function uqcOf(uomCode: string, overrides: Readonly<Record<string, string>> = {}): string {
  const k = uomCode.trim().toUpperCase();
  return overrides[k] ?? overrides[uomCode] ?? UQC_DEFAULT[k] ?? 'OTH';
}
export const truncHsn = (hsn: string, digits: number): string => (hsn.length > digits ? hsn.slice(0, digits) : hsn);

// ---- inputs (structural copies of the M07 / M06 read ports; the API layer passes them through) ------------------------------------------------------
export interface TaxRow {
  rate: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
}
export interface OutInvoice {
  id: string;
  number: string;
  date: string;
  docType: string;
  status: string;
  customerId?: string | null;
  customerName: string | null;
  customerGstin: string | null;
  placeOfSupply: string | null;
  isB2b: boolean;
  total: string;
  roundOff: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  taxes: TaxRow[];
}
export interface OutNote {
  id: string;
  number: string;
  date: string;
  invoiceNumber: string;
  invoiceDate: string;
  customerName: string | null;
  customerGstin: string | null;
  placeOfSupply: string | null;
  total: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  taxes: TaxRow[];
}
export interface OutHsn {
  hsn: string;
  uom: string;
  description: string;
  qty: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  rate: string;
}
export interface OutData {
  from: string;
  to: string;
  invoices: OutInvoice[];
  notes: OutNote[];
  hsn: OutHsn[];
  missingHsn: { sku: string; name: string; invoices: number }[];
}
export interface InLine {
  skuId: string;
  categoryId: string | null;
  taxable: string;
  taxPct: string;
  tax: string;
}
export interface InBill {
  id: string;
  number: string;
  supplierInvoiceNo: string;
  date: string;
  branchId: string;
  supplierId: string;
  supplierName: string;
  supplierGstin: string | null;
  supplierPan: string | null;
  tdsApplicable?: boolean;
  intraState: boolean;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
  lines: InLine[];
}
export interface InNote {
  id: string;
  number: string;
  date: string;
  billId: string;
  supplierGstin: string | null;
  intraState: boolean;
  taxable: string;
  tax: string;
}
export interface InData {
  from: string;
  to: string;
  bills: InBill[];
  notes: InNote[];
}

export interface Warning {
  code: string;
  message: string;
  ref?: string;
}
const isZeroRate = (r: string): boolean => dec(r) === Z;

// ---- UC-201 GSTR-1 -------------------------------------------------------------------------------------------------------------------------------
export interface Gstr1Options {
  hsnDigits: number;
  b2cLargeLimit: string;
  uqcOverrides?: Readonly<Record<string, string>>;
  /** The franchise's own GSTIN (state code decides intra / inter for nil-rated supplies). */
  gstin?: string | null;
  /** Documents of an earlier frozen snapshot of the same period, to list amendments. */
  previous?: { number: string; value: string; kind: 'INVOICE' | 'NOTE' }[] | null;
}
export interface Gstr1 {
  from: string;
  to: string;
  sections: {
    b2b: { ctin: string; name: string | null; invoices: { number: string; date: string; pos: string | null; value: string; rows: TaxRow[] }[] }[];
    b2cl: { pos: string | null; number: string; date: string; value: string; rows: TaxRow[] }[];
    b2cs: { supply: 'INTRA' | 'INTER'; pos: string | null; rate: string; taxable: string; igst: string; cgst: string; sgst: string }[];
    cdnr: { ctin: string; notes: { number: string; date: string; invoiceNumber: string; value: string; pos: string | null; rows: TaxRow[] }[] }[];
    cdnur: { number: string; date: string; invoiceNumber: string; value: string; pos: string | null; rows: TaxRow[] }[];
    exempt: { supply: 'INTRA' | 'INTER'; registered: boolean; taxable: string }[];
    hsn: {
      hsn: string;
      uqc: string;
      description: string;
      rate: string;
      qty: string;
      taxable: string;
      igst: string;
      cgst: string;
      sgst: string;
      value: string;
    }[];
    docs: { kind: 'INVOICE' | 'CREDIT_NOTE'; from: string; to: string; total: number; cancelled: number; net: number }[];
    amendments: { number: string; kind: string; change: 'ADDED' | 'CHANGED' | 'REMOVED'; before: string | null; after: string | null }[];
  };
  totals: Record<'b2b' | 'b2cl' | 'b2cs' | 'cdn' | 'exempt', { taxable: string; igst: string; cgst: string; sgst: string }> & { documents: number };
  /** Net of credit notes: what the period's outward supplies add up to. */
  summary: { taxable: string; igst: string; cgst: string; sgst: string; tax: string; invoices: number; notes: number };
  checks: { key: string; ok: boolean; expected: string; actual: string }[];
  warnings: Warning[];
}

interface Acc {
  taxable: Dec;
  igst: Dec;
  cgst: Dec;
  sgst: Dec;
}
const acc = (): Acc => ({ taxable: Z, igst: Z, cgst: Z, sgst: Z });
const addRow = (a: Acc, r: TaxRow): void => {
  a.taxable = add(a.taxable, dec(r.taxable));
  a.igst = add(a.igst, dec(r.igst));
  a.cgst = add(a.cgst, dec(r.cgst));
  a.sgst = add(a.sgst, dec(r.sgst));
};
const fmtAcc = (a: Acc): { taxable: string; igst: string; cgst: string; sgst: string } => ({
  taxable: m2(a.taxable),
  igst: m2(a.igst),
  cgst: m2(a.cgst),
  sgst: m2(a.sgst),
});
const rowsOf = (taxes: TaxRow[], fallback: { taxable: string; cgst: string; sgst: string; igst: string }): TaxRow[] =>
  taxes.length
    ? taxes
    : dec(fallback.taxable) === Z
      ? []
      : [{ rate: '0', taxable: fallback.taxable, cgst: fallback.cgst, sgst: fallback.sgst, igst: fallback.igst }];

export function buildGstr1(d: OutData, o: Gstr1Options): Gstr1 {
  const warnings: Warning[] = [];
  const own = o.gstin && /^[0-9]{2}/.test(o.gstin) ? o.gstin.slice(0, 2) : null;
  const inter = (x: { igst: string; placeOfSupply: string | null }): boolean =>
    dec(x.igst) > Z || (own !== null && x.placeOfSupply !== null && x.placeOfSupply !== own);
  const limit = dec(o.b2cLargeLimit);
  const live = d.invoices.filter((i) => i.status !== 'CANCELLED');
  const b2bMap = new Map<string, { name: string | null; invoices: Gstr1['sections']['b2b'][number]['invoices'] }>();
  const b2cl: Gstr1['sections']['b2cl'] = [];
  const b2cs = new Map<string, Acc & { supply: 'INTRA' | 'INTER'; pos: string | null; rate: string }>();
  const exempt = new Map<string, { supply: 'INTRA' | 'INTER'; registered: boolean; taxable: Dec }>();
  const tB2b = acc(),
    tB2cl = acc(),
    tB2cs = acc(),
    tCdn = acc(),
    tEx = acc();

  for (const i of live) {
    const registered = !!i.customerGstin && i.isB2b;
    if (i.isB2b && !i.customerGstin)
      warnings.push({
        code: 'B2B_NO_GSTIN',
        message: `invoice ${i.number} is marked business-to-business but has no GSTIN; it is listed as unregistered`,
        ref: i.number,
      });
    if (i.customerGstin && !isValidGstin(i.customerGstin))
      warnings.push({ code: 'GSTIN_INVALID', message: `invoice ${i.number}: customer GSTIN ${i.customerGstin} is not valid`, ref: i.number });
    if (!i.placeOfSupply) warnings.push({ code: 'POS_MISSING', message: `invoice ${i.number} has no place of supply`, ref: i.number });
    const rows = rowsOf(i.taxes, i);
    const taxed = rows.filter((r) => !isZeroRate(r.rate));
    const nil = rows.filter((r) => isZeroRate(r.rate));
    for (const r of nil) {
      const supply = inter(i) ? 'INTER' : 'INTRA';
      const k = `${supply}|${registered}`;
      const e = exempt.get(k) ?? { supply: supply as 'INTRA' | 'INTER', registered, taxable: Z };
      e.taxable = add(e.taxable, dec(r.taxable));
      exempt.set(k, e);
      tEx.taxable = add(tEx.taxable, dec(r.taxable));
    }
    if (!taxed.length) continue;
    if (registered) {
      const e = b2bMap.get(i.customerGstin!) ?? { name: i.customerName, invoices: [] };
      e.invoices.push({ number: i.number, date: i.date, pos: i.placeOfSupply, value: i.total, rows: taxed });
      b2bMap.set(i.customerGstin!, e);
      for (const r of taxed) addRow(tB2b, r);
    } else if (inter(i) && dec(i.total) > limit) {
      b2cl.push({ pos: i.placeOfSupply, number: i.number, date: i.date, value: i.total, rows: taxed });
      for (const r of taxed) addRow(tB2cl, r);
    } else {
      for (const r of taxed) {
        const supply = inter(i) ? 'INTER' : 'INTRA';
        const k = `${supply}|${i.placeOfSupply ?? ''}|${dec(r.rate)}`;
        const e = b2cs.get(k) ?? { ...acc(), supply: supply as 'INTRA' | 'INTER', pos: i.placeOfSupply, rate: r.rate };
        addRow(e, r);
        b2cs.set(k, e);
        addRow(tB2cs, r);
      }
    }
  }
  // credit notes: against a registered customer (cdnr) or an unregistered one (cdnur)
  const cdnr = new Map<string, Gstr1['sections']['cdnr'][number]['notes']>();
  const cdnur: Gstr1['sections']['cdnur'] = [];
  for (const n of d.notes) {
    const rows = rowsOf(n.taxes, n);
    const item = { number: n.number, date: n.date, invoiceNumber: n.invoiceNumber, value: n.total, pos: n.placeOfSupply, rows };
    for (const r of rows) addRow(tCdn, r);
    if (n.customerGstin) cdnr.set(n.customerGstin, [...(cdnr.get(n.customerGstin) ?? []), item]);
    else cdnur.push(item);
  }
  // HSN
  const hsnMap = new Map<string, Acc & { hsn: string; uqc: string; description: string; rate: string; qty: Dec }>();
  for (const h of d.hsn) {
    if (!h.hsn) continue;
    const code = truncHsn(h.hsn, o.hsnDigits);
    const uqc = uqcOf(h.uom, o.uqcOverrides);
    const k = `${code}|${uqc}|${dec(h.rate)}`;
    const e = hsnMap.get(k) ?? { ...acc(), hsn: code, uqc, description: h.description, rate: h.rate, qty: Z };
    e.qty = add(e.qty, dec(h.qty));
    addRow(e, { rate: h.rate, taxable: h.taxable, cgst: h.cgst, sgst: h.sgst, igst: h.igst });
    hsnMap.set(k, e);
  }
  for (const m of d.missingHsn)
    warnings.push({ code: 'HSN_MISSING', message: `${m.sku} ${m.name} was sold on ${m.invoices} invoice(s) without an HSN code`, ref: m.sku });
  // documents issued
  const docs: Gstr1['sections']['docs'] = [];
  if (d.invoices.length) {
    const nums = d.invoices.map((i) => i.number).sort();
    const cancelled = d.invoices.filter((i) => i.status === 'CANCELLED').length;
    docs.push({ kind: 'INVOICE', from: nums[0]!, to: nums[nums.length - 1]!, total: d.invoices.length, cancelled, net: d.invoices.length - cancelled });
  }
  if (d.notes.length) {
    const nums = d.notes.map((n) => n.number).sort();
    docs.push({ kind: 'CREDIT_NOTE', from: nums[0]!, to: nums[nums.length - 1]!, total: d.notes.length, cancelled: 0, net: d.notes.length });
  }
  // amendments against an earlier frozen snapshot
  const amendments: Gstr1['sections']['amendments'] = [];
  if (o.previous) {
    const before = new Map(o.previous.map((p) => [`${p.kind}|${p.number}`, p.value]));
    const now = new Map<string, string>([
      ...live.map((i) => [`INVOICE|${i.number}`, i.total] as const),
      ...d.notes.map((n) => [`NOTE|${n.number}`, n.total] as const),
    ]);
    for (const [k, v] of now) {
      const [kind, number] = k.split('|') as [string, string];
      const b = before.get(k);
      if (b === undefined) amendments.push({ number, kind, change: 'ADDED', before: null, after: v });
      else if (dec(b) !== dec(v)) amendments.push({ number, kind, change: 'CHANGED', before: b, after: v });
    }
    for (const [k, v] of before)
      if (!now.has(k)) amendments.push({ number: k.split('|')[1]!, kind: k.split('|')[0]!, change: 'REMOVED', before: v, after: null });
  }
  // checks: the sections add up to the sales register (invoices that are not cancelled)
  const sectionTaxable = add(add(add(tB2b.taxable, tB2cl.taxable), tB2cs.taxable), tEx.taxable);
  const heads3 = [tB2b, tB2cl, tB2cs];
  const sectionTax = heads3.reduce((t, x) => add(add(add(t, x.igst), x.cgst), x.sgst), Z);
  const regTaxable = sum(live.map((i) => i.taxable));
  const regTax = sum(live.flatMap((i) => [i.igst, i.cgst, i.sgst]));
  const checks = [
    { key: 'taxable-equals-register', ok: sectionTaxable === regTaxable, expected: m2(regTaxable), actual: m2(sectionTaxable) },
    { key: 'tax-equals-register', ok: sectionTax === regTax, expected: m2(regTax), actual: m2(sectionTax) },
  ];
  for (const c of checks)
    if (!c.ok) warnings.push({ code: 'SECTION_MISMATCH', message: `${c.key}: the sections give ${c.actual} but the sales register gives ${c.expected}` });
  const net: Acc = {
    taxable: sub(add(add(add(tB2b.taxable, tB2cl.taxable), tB2cs.taxable), tEx.taxable), tCdn.taxable),
    igst: sub(add(add(tB2b.igst, tB2cl.igst), tB2cs.igst), tCdn.igst),
    cgst: sub(add(add(tB2b.cgst, tB2cl.cgst), tB2cs.cgst), tCdn.cgst),
    sgst: sub(add(add(tB2b.sgst, tB2cl.sgst), tB2cs.sgst), tCdn.sgst),
  };
  return {
    from: d.from,
    to: d.to,
    sections: {
      b2b: [...b2bMap.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([ctin, v]) => ({ ctin, name: v.name, invoices: v.invoices })),
      b2cl,
      b2cs: [...b2cs.values()]
        .map((e) => ({ supply: e.supply, pos: e.pos, rate: e.rate, ...fmtAcc(e) }))
        .sort((a, b) => (`${a.supply}${a.pos}${a.rate}` < `${b.supply}${b.pos}${b.rate}` ? -1 : 1)),
      cdnr: [...cdnr.entries()].map(([ctin, notes]) => ({ ctin, notes })),
      cdnur,
      exempt: [...exempt.values()].map((e) => ({ supply: e.supply, registered: e.registered, taxable: m2(e.taxable) })),
      hsn: [...hsnMap.values()]
        .sort((a, b) => (a.hsn < b.hsn ? -1 : a.hsn > b.hsn ? 1 : a.rate < b.rate ? -1 : 1))
        .map((e) => ({
          hsn: e.hsn,
          uqc: e.uqc,
          description: e.description,
          rate: e.rate,
          qty: toFixed(e.qty, 3),
          ...fmtAcc(e),
          value: m2(add(add(add(e.taxable, e.igst), e.cgst), e.sgst)),
        })),
      docs,
      amendments,
    },
    totals: {
      b2b: fmtAcc(tB2b),
      b2cl: fmtAcc(tB2cl),
      b2cs: fmtAcc(tB2cs),
      cdn: fmtAcc(tCdn),
      exempt: fmtAcc(tEx),
      documents: d.invoices.length + d.notes.length,
    },
    summary: {
      taxable: m2(net.taxable),
      igst: m2(net.igst),
      cgst: m2(net.cgst),
      sgst: m2(net.sgst),
      tax: m2(add(add(net.igst, net.cgst), net.sgst)),
      invoices: live.length,
      notes: d.notes.length,
    },
    checks,
    warnings,
  };
}

/** Rate table of the HSN summary report (UC-203) for the screen: the same rows as the GSTR-1 table plus the products listed as errors. */
export function hsnReport(
  d: OutData,
  o: Pick<Gstr1Options, 'hsnDigits' | 'uqcOverrides'>,
): { rows: Gstr1['sections']['hsn']; errors: OutData['missingHsn']; totals: { taxable: string; tax: string; value: string } } {
  const g = buildGstr1(
    { ...d, invoices: [], notes: [] },
    { hsnDigits: o.hsnDigits, b2cLargeLimit: '0', ...(o.uqcOverrides ? { uqcOverrides: o.uqcOverrides } : {}) },
  );
  const rows = g.sections.hsn;
  const taxable = sum(rows.map((r) => r.taxable));
  const tax = sum(rows.flatMap((r) => [r.igst, r.cgst, r.sgst]));
  return { rows, errors: d.missingHsn, totals: { taxable: m2(taxable), tax: m2(tax), value: m2(add(taxable, tax)) } };
}

/** JSON in the shape of the government offline tool (field names `b2b`, `inum`, `idt`, `itms` ...). The published schema changes: verify it before any production use (UC-201 acceptance). */
export function gstr1OfflineJson(g: Gstr1, gstin: string, period: string): Record<string, unknown> {
  const dmy = (d: string): string => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;
  const num = (s: string): number => Number(toFixed(dec(s), 2));
  const itms = (rows: TaxRow[]): unknown[] =>
    rows.map((r, i) => ({
      num: i + 1,
      itm_det: { rt: num(r.rate), txval: num(r.taxable), iamt: num(r.igst), camt: num(r.cgst), samt: num(r.sgst), csamt: 0 },
    }));
  return {
    gstin,
    fp: `${period.slice(5, 7)}${period.slice(0, 4)}`,
    version: 'GST3.0.0',
    hash: 'hash',
    b2b: g.sections.b2b.map((c) => ({
      ctin: c.ctin,
      inv: c.invoices.map((v) => ({ inum: v.number, idt: dmy(v.date), val: num(v.value), pos: v.pos ?? '', rchrg: 'N', inv_typ: 'R', itms: itms(v.rows) })),
    })),
    b2cl: g.sections.b2cl.map((v) => ({ pos: v.pos ?? '', inv: [{ inum: v.number, idt: dmy(v.date), val: num(v.value), itms: itms(v.rows) }] })),
    b2cs: g.sections.b2cs.map((e) => ({
      sply_ty: e.supply,
      pos: e.pos ?? '',
      typ: 'OE',
      rt: num(e.rate),
      txval: num(e.taxable),
      iamt: num(e.igst),
      camt: num(e.cgst),
      samt: num(e.sgst),
      csamt: 0,
    })),
    cdnr: g.sections.cdnr.map((c) => ({
      ctin: c.ctin,
      nt: c.notes.map((n) => ({
        ntty: 'C',
        nt_num: n.number,
        nt_dt: dmy(n.date),
        val: num(n.value),
        pos: n.pos ?? '',
        rchrg: 'N',
        inv_typ: 'R',
        itms: itms(n.rows),
      })),
    })),
    cdnur: g.sections.cdnur.map((n) => ({
      ntty: 'C',
      nt_num: n.number,
      nt_dt: dmy(n.date),
      val: num(n.value),
      typ: 'B2CL',
      pos: n.pos ?? '',
      itms: itms(n.rows),
    })),
    exemp: {
      inv: g.sections.exempt.map((e) => ({
        sply_ty: `${e.supply === 'INTER' ? 'INTR' : 'INTRA'}${e.registered ? 'B2B' : 'B2C'}`,
        nil_amt: num(e.taxable),
        expt_amt: 0,
        ngsup_amt: 0,
      })),
    },
    hsn: {
      data: g.sections.hsn.map((h, i) => ({
        num: i + 1,
        hsn_sc: h.hsn,
        desc: h.description.slice(0, 30),
        uqc: h.uqc,
        qty: Number(h.qty),
        val: num(h.value),
        txval: num(h.taxable),
        iamt: num(h.igst),
        camt: num(h.cgst),
        samt: num(h.sgst),
        csamt: 0,
      })),
    },
    doc_issue: {
      doc_det: g.sections.docs.map((d, i) => ({
        doc_num: i + 1,
        docs: [{ num: 1, from: d.from, to: d.to, totnum: d.total, cancel: d.cancelled, net_issue: d.net }],
      })),
    },
  };
}

// ---- input credit (UC-202 / 204) -----------------------------------------------------------------------------------------------------------------
export interface ItcConfig {
  blockedSkus: ReadonlySet<string>;
  blockedCategories: ReadonlySet<string>;
  /** billId -> person's decision. */
  decisions: ReadonlyMap<string, { decision: 'CLAIM' | 'BLOCK'; reason: string }>;
}
export interface ItcBill {
  billId: string;
  number: string;
  supplierInvoiceNo: string;
  date: string;
  supplierId: string;
  supplierName: string;
  supplierGstin: string | null;
  taxable: string;
  tax: string;
  eligible: { cgst: string; sgst: string; igst: string };
  blocked: { cgst: string; sgst: string; igst: string };
  status: 'ELIGIBLE' | 'PARTLY_BLOCKED' | 'BLOCKED' | 'NO_GSTIN' | 'NO_TAX';
  reason: string | null;
}
/** What part of each bill's input tax may be claimed: a person's decision wins, then the supplier's GSTIN, then the blocked products and categories. */
export function itcOfBills(bills: readonly InBill[], c: ItcConfig): ItcBill[] {
  return bills.map((b): ItcBill => {
    const tax = sum([b.cgst, b.sgst, b.igst]);
    const split = (amount: Dec): { cgst: string; sgst: string; igst: string } => {
      const s = splitGst(m2(amount), b.intraState);
      return { cgst: s.cgst, sgst: s.sgst, igst: s.igst };
    };
    const zero = { cgst: '0.00', sgst: '0.00', igst: '0.00' };
    const own = { cgst: m2(dec(b.cgst)), sgst: m2(dec(b.sgst)), igst: m2(dec(b.igst)) };
    const base = {
      billId: b.id,
      number: b.number,
      supplierInvoiceNo: b.supplierInvoiceNo,
      date: b.date,
      supplierId: b.supplierId,
      supplierName: b.supplierName,
      supplierGstin: b.supplierGstin,
      taxable: m2(dec(b.taxable)),
      tax: m2(tax),
    };
    if (tax === Z) return { ...base, eligible: zero, blocked: zero, status: 'NO_TAX', reason: null };
    const d = c.decisions.get(b.id);
    if (d?.decision === 'BLOCK') return { ...base, eligible: zero, blocked: own, status: 'BLOCKED', reason: d.reason };
    if (d?.decision === 'CLAIM') return { ...base, eligible: own, blocked: zero, status: 'ELIGIBLE', reason: d.reason };
    if (!b.supplierGstin)
      return { ...base, eligible: zero, blocked: own, status: 'NO_GSTIN', reason: 'the supplier has no GSTIN, so the tax is not in GSTR-2B' };
    const blockedTax = sum(
      b.lines.filter((l) => c.blockedSkus.has(l.skuId) || (l.categoryId !== null && c.blockedCategories.has(l.categoryId))).map((l) => l.tax),
    );
    if (blockedTax === Z) return { ...base, eligible: own, blocked: zero, status: 'ELIGIBLE', reason: null };
    const eligibleTax = sub(tax, blockedTax);
    return {
      ...base,
      eligible: eligibleTax > Z ? split(eligibleTax) : zero,
      blocked: split(blockedTax),
      status: eligibleTax > Z ? 'PARTLY_BLOCKED' : 'BLOCKED',
      reason: 'blocked product or category',
    };
  });
}

export interface B2bLine {
  supplierGstin: string;
  invoiceNo: string;
  invoiceDate: string | null;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
}
export type MatchStatus = 'MATCHED' | 'MISMATCH' | 'MISSING_IN_2B' | 'MISSING_IN_BOOKS';
export interface MatchRow {
  status: MatchStatus;
  supplierGstin: string;
  supplierName: string | null;
  invoiceNo: string;
  billId: string | null;
  bookTax: string | null;
  portalTax: string | null;
  difference: string | null;
  note: string;
}
/**
 * UC-204: books against GSTR-2B by supplier GSTIN and invoice number (letters and digits only, any case). Tax within the tolerance is a match; a different amount is a mismatch; a bill the
 * portal does not show is missing in 2B (only the bills of the period are reported, an earlier one that now shows up is matched quietly); a portal line with no bill is missing in books.
 */
export function matchGstr2b(bills: readonly ItcBill[], periodBillIds: ReadonlySet<string>, lines: readonly B2bLine[], tolerance: string): MatchRow[] {
  const tol = dec(tolerance);
  const key = (g: string, n: string): string => `${g.toUpperCase()}|${normInvoiceNo(n)}`;
  const portal = new Map(lines.map((l) => [key(l.supplierGstin, l.invoiceNo), l]));
  const used = new Set<string>();
  const out: MatchRow[] = [];
  for (const b of bills) {
    if (!b.supplierGstin) continue;
    const k = key(b.supplierGstin, b.supplierInvoiceNo);
    const p = portal.get(k);
    if (!p) {
      if (periodBillIds.has(b.billId))
        out.push({
          status: 'MISSING_IN_2B',
          supplierGstin: b.supplierGstin,
          supplierName: b.supplierName,
          invoiceNo: b.supplierInvoiceNo,
          billId: b.billId,
          bookTax: b.tax,
          portalTax: null,
          difference: null,
          note: 'the supplier has not reported this invoice; ask them to file or hold the credit',
        });
      continue;
    }
    used.add(k);
    const pt = sum([p.cgst, p.sgst, p.igst]);
    const diff = sub(dec(b.tax), pt);
    const within = cmp(diff < Z ? -diff : diff, tol) <= 0;
    out.push({
      status: within ? 'MATCHED' : 'MISMATCH',
      supplierGstin: b.supplierGstin,
      supplierName: b.supplierName,
      invoiceNo: b.supplierInvoiceNo,
      billId: b.billId,
      bookTax: b.tax,
      portalTax: m2(pt),
      difference: m2(diff),
      note: within ? '' : diff > Z ? 'books claim more tax than the supplier reported' : 'the supplier reported more tax than the books carry',
    });
  }
  for (const [k, p] of portal)
    if (!used.has(k))
      out.push({
        status: 'MISSING_IN_BOOKS',
        supplierGstin: p.supplierGstin,
        supplierName: null,
        invoiceNo: p.invoiceNo,
        billId: null,
        bookTax: null,
        portalTax: m2(sum([p.cgst, p.sgst, p.igst])),
        difference: null,
        note: 'the portal shows an invoice with no purchase bill; record the bill or ignore it with a reason',
      });
  const order: Record<MatchStatus, number> = { MISMATCH: 0, MISSING_IN_2B: 1, MISSING_IN_BOOKS: 2, MATCHED: 3 };
  return out.sort((a, b) => order[a.status] - order[b.status] || (a.invoiceNo < b.invoiceNo ? -1 : 1));
}

// ---- UC-205 reverse charge ---------------------------------------------------------------------------------------------------------------------------
export interface RcmRule {
  id: string;
  appliesTo: 'UNREGISTERED_SUPPLIER' | 'SUPPLIER' | 'CATEGORY';
  refId: string | null;
}
/** The first active rule that puts this bill under reverse charge, or null. Applicability is configuration, never hard-coded. */
export function rcmRuleFor(b: Pick<InBill, 'supplierGstin' | 'supplierId' | 'lines'>, rules: readonly RcmRule[]): RcmRule | null {
  for (const r of rules) {
    if (r.appliesTo === 'UNREGISTERED_SUPPLIER' && !b.supplierGstin) return r;
    if (r.appliesTo === 'SUPPLIER' && r.refId === b.supplierId) return r;
    if (r.appliesTo === 'CATEGORY' && r.refId && b.lines.some((l) => l.categoryId === r.refId)) return r;
  }
  return null;
}
/** Tax payable by the buyer on the taxable value of each line at its rate, split by the place of supply. */
export function rcmTax(
  lines: readonly { taxable: string; ratePct: string }[],
  intraState: boolean,
): { taxable: string; cgst: string; sgst: string; igst: string } {
  let taxable = Z,
    tax = Z;
  for (const l of lines) {
    taxable = add(taxable, dec(l.taxable));
    tax = add(tax, ratio(dec(l.taxable), dec(l.ratePct), dec('100')));
  }
  const s = splitGst(m2(tax), intraState);
  return { taxable: m2(taxable), cgst: s.cgst, sgst: s.sgst, igst: s.igst };
}

// ---- GSTR-3B (UC-202) --------------------------------------------------------------------------------------------------------------------------------------
export interface RcmFigure {
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  claimable: boolean;
}
export interface Gstr3b {
  from: string;
  to: string;
  outward: { taxable: string; igst: string; cgst: string; sgst: string };
  exempt: { taxable: string };
  reverseCharge: { taxable: string; igst: string; cgst: string; sgst: string };
  itc: {
    eligible: { igst: string; cgst: string; sgst: string };
    blocked: { igst: string; cgst: string; sgst: string };
    reversed: { igst: string; cgst: string; sgst: string };
    net: { igst: string; cgst: string; sgst: string };
  };
  liability: { igst: string; cgst: string; sgst: string };
  payable: { igst: string; cgst: string; sgst: string; total: string };
  creditCarried: { igst: string; cgst: string; sgst: string };
  matchesGstr1: boolean;
  notes: string[];
}
/**
 * UC-202: outward supplies (net of credit notes), reverse-charge liability, eligible input credit (net of debit notes) and what is left to pay or carry per head. The per-head result is arithmetic
 * on the figures; the order in which the portal sets one head off against another is not applied here, so the payable figure is for review, not for filing.
 */
export function buildGstr3b(g1: Gstr1, itc: readonly ItcBill[], rcm: readonly RcmFigure[], notes: readonly InNote[]): Gstr3b {
  const outward = {
    taxable: m2(sub(sum([g1.summary.taxable]), sum([g1.totals.exempt.taxable]))),
    igst: g1.summary.igst,
    cgst: g1.summary.cgst,
    sgst: g1.summary.sgst,
  };
  const eligible = { igst: sum(itc.map((b) => b.eligible.igst)), cgst: sum(itc.map((b) => b.eligible.cgst)), sgst: sum(itc.map((b) => b.eligible.sgst)) };
  const blocked = { igst: sum(itc.map((b) => b.blocked.igst)), cgst: sum(itc.map((b) => b.blocked.cgst)), sgst: sum(itc.map((b) => b.blocked.sgst)) };
  const reversed = { igst: Z, cgst: Z, sgst: Z };
  for (const n of notes) {
    const s = splitGst(m2(dec(n.tax)), n.intraState);
    reversed.igst = add(reversed.igst, dec(s.igst));
    reversed.cgst = add(reversed.cgst, dec(s.cgst));
    reversed.sgst = add(reversed.sgst, dec(s.sgst));
  }
  const rc = {
    taxable: sum(rcm.map((r) => r.taxable)),
    igst: sum(rcm.map((r) => r.igst)),
    cgst: sum(rcm.map((r) => r.cgst)),
    sgst: sum(rcm.map((r) => r.sgst)),
  };
  const rcClaim = {
    igst: sum(rcm.filter((r) => r.claimable).map((r) => r.igst)),
    cgst: sum(rcm.filter((r) => r.claimable).map((r) => r.cgst)),
    sgst: sum(rcm.filter((r) => r.claimable).map((r) => r.sgst)),
  };
  const heads = ['igst', 'cgst', 'sgst'] as const;
  const net = { igst: Z, cgst: Z, sgst: Z };
  const liab = { igst: Z, cgst: Z, sgst: Z };
  const pay = { igst: Z, cgst: Z, sgst: Z };
  const carry = { igst: Z, cgst: Z, sgst: Z };
  for (const h of heads) {
    net[h] = sub(add(eligible[h], rcClaim[h]), reversed[h]);
    liab[h] = add(dec(outward[h]), rc[h]);
    const diff = sub(liab[h], net[h]);
    pay[h] = diff > Z ? diff : Z;
    carry[h] = diff < Z ? -diff : Z;
  }
  const f = (o: Record<'igst' | 'cgst' | 'sgst', Dec>): { igst: string; cgst: string; sgst: string } => ({
    igst: m2(o.igst),
    cgst: m2(o.cgst),
    sgst: m2(o.sgst),
  });
  const nt: string[] = ['Set-off between heads (IGST credit against CGST and SGST and so on) follows the portal and is not applied here.'];
  if (add(add(blocked.igst, blocked.cgst), blocked.sgst) > Z) nt.push('Blocked or ineligible input tax is left out of the credit.');
  return {
    from: g1.from,
    to: g1.to,
    outward,
    exempt: { taxable: g1.totals.exempt.taxable },
    reverseCharge: { taxable: m2(rc.taxable), igst: m2(rc.igst), cgst: m2(rc.cgst), sgst: m2(rc.sgst) },
    itc: { eligible: f(eligible), blocked: f(blocked), reversed: f(reversed), net: f(net) },
    liability: f(liab),
    payable: { ...f(pay), total: m2(add(add(pay.igst, pay.cgst), pay.sgst)) },
    creditCarried: f(carry),
    matchesGstr1: g1.checks.every((c) => c.ok),
    notes: nt,
  };
}

// ---- UC-206 TDS / TCS ----------------------------------------------------------------------------------------------------------------------------
export interface TdsSectionRule {
  ratePct: string;
  ratePctNoPan: string;
  annualThreshold: string;
}
export interface TdsResult {
  deductOn: string;
  ratePct: string;
  amount: string;
  panMissing: boolean;
  crossedThreshold: boolean;
}
/**
 * The deduction for one document: the party's total this financial year before it, the threshold, and the document's value. Below the threshold nothing is deducted; the document that crosses
 * it is charged on the part above the threshold; every document after that is charged in full. A party without a PAN is charged the higher configured rate.
 */
export function tdsFor(rule: TdsSectionRule, base: string, cumulativeBefore: string, pan: string | null): TdsResult {
  const b = dec(base);
  const before = dec(cumulativeBefore);
  const thr = dec(rule.annualThreshold);
  const after = add(before, b);
  let on: Dec;
  if (thr === Z || before >= thr) on = b;
  else if (after > thr) on = sub(after, thr);
  else on = Z;
  const panMissing = !pan;
  const rate = panMissing ? rule.ratePctNoPan : rule.ratePct;
  const amount = on === Z ? Z : mul(on, ratio(dec(rate), dec('1'), dec('100')));
  return { deductOn: m4(on), ratePct: toFixed(dec(rate), 4), amount: m2(amount), panMissing, crossedThreshold: thr !== Z && before < thr && after > thr };
}
