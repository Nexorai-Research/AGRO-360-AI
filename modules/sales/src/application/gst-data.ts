import { DomainError } from '#kernel';
import type { Tx } from '#kernel';

// The facts of the sales register that a GST return needs, as plain rows (M07 owns the invoices; M11 turns them into GSTR-1, GSTR-3B and the HSN summary). Read-only; nothing is computed here
// beyond grouping, and every amount is the text the database holds, so no float ever touches money.

export interface TaxByRate {
  rate: string;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
}
export interface OutwardInvoice {
  id: string;
  number: string;
  date: string;
  docType: string;
  status: string;
  customerId: string | null;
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
  taxes: TaxByRate[];
}
export interface OutwardNote {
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
  taxes: TaxByRate[];
}
export interface OutwardHsnRow {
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
export interface OutwardData {
  from: string;
  to: string;
  invoices: OutwardInvoice[];
  notes: OutwardNote[];
  hsn: OutwardHsnRow[];
  /** Products sold without an HSN code in the period (UC-203 errors). */
  missingHsn: { sku: string; name: string; invoices: number }[];
}

function checkDate(v: string, field: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)))
    throw new DomainError('VALIDATION_FAILED', `${field}: must be a date (YYYY-MM-DD)`, { errors: [{ field, message: 'must be a date (YYYY-MM-DD)' }] });
}

export async function gstOutwardData(tx: Tx, f: { from: string; to: string; scope?: readonly string[] }): Promise<OutwardData> {
  checkDate(f.from, 'from');
  checkDate(f.to, 'to');
  const sc = f.scope && f.scope.length ? f.scope : null;
  const inv = await tx.query(
    `SELECT i.id::text, i.number, to_char(i.invoice_date,'YYYY-MM-DD') AS d, i.doc_type, i.status, i.customer_id::text AS customer_id, i.customer_name, i.customer_gstin, i.place_of_supply, i.is_b2b,
            i.total::text, i.round_off::text, (i.gross_total - i.discount_total)::text AS taxable, i.cgst_total::text AS cgst, i.sgst_total::text AS sgst, i.igst_total::text AS igst
       FROM sales.invoice i WHERE i.invoice_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR i.branch_id = ANY($3::uuid[])) ORDER BY i.invoice_date, i.number`,
    [f.from, f.to, sc ? [...sc] : null],
  );
  const taxRows = await tx.query(
    `SELECT t.invoice_id::text, t.rate_pct::text AS rate, t.taxable::text, t.cgst::text, t.sgst::text, t.igst::text
       FROM sales.invoice_tax t JOIN sales.invoice i ON i.tenant_id = t.tenant_id AND i.id = t.invoice_id
      WHERE i.invoice_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR i.branch_id = ANY($3::uuid[]))
      ORDER BY t.invoice_id, t.rate_pct`,
    [f.from, f.to, sc ? [...sc] : null],
  );
  const byInv = new Map<string, TaxByRate[]>();
  for (const t of taxRows.rows) {
    const a = byInv.get(t.invoice_id) ?? [];
    a.push({ rate: t.rate, taxable: t.taxable, cgst: t.cgst, sgst: t.sgst, igst: t.igst });
    byInv.set(t.invoice_id, a);
  }
  const invoices: OutwardInvoice[] = inv.rows.map((r) => ({
    id: r.id,
    number: r.number,
    date: r.d,
    docType: r.doc_type,
    status: r.status,
    customerId: r.customer_id ?? null,
    customerName: r.customer_name ?? null,
    customerGstin: r.customer_gstin ?? null,
    placeOfSupply: r.place_of_supply ?? null,
    isB2b: r.is_b2b,
    total: r.total,
    roundOff: r.round_off,
    taxable: r.taxable,
    cgst: r.cgst,
    sgst: r.sgst,
    igst: r.igst,
    taxes: byInv.get(r.id) ?? [],
  }));
  const ret = await tx.query(
    `SELECT r.id::text, r.number, to_char(r.return_date,'YYYY-MM-DD') AS d, i.number AS inv_no, to_char(i.invoice_date,'YYYY-MM-DD') AS inv_d, i.customer_name, i.customer_gstin, i.place_of_supply,
            r.total::text, r.taxable::text, r.cgst::text, r.sgst::text, r.igst::text
       FROM sales.sales_return r JOIN sales.invoice i ON i.tenant_id = r.tenant_id AND i.id = r.invoice_id
      WHERE r.return_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR r.branch_id = ANY($3::uuid[])) ORDER BY r.return_date, r.number`,
    [f.from, f.to, sc ? [...sc] : null],
  );
  const retTax = await tx.query(
    `SELECT rl.return_id::text, l.tax_rate_pct::text AS rate, sum(rl.taxable)::text AS taxable, sum(rl.cgst)::text AS cgst, sum(rl.sgst)::text AS sgst, sum(rl.igst)::text AS igst
       FROM sales.sales_return_line rl JOIN sales.sales_return r ON r.tenant_id = rl.tenant_id AND r.id = rl.return_id
       JOIN sales.invoice_line l ON l.tenant_id = rl.tenant_id AND l.id = rl.invoice_line_id
      WHERE r.return_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR r.branch_id = ANY($3::uuid[]))
      GROUP BY rl.return_id, l.tax_rate_pct ORDER BY rl.return_id, l.tax_rate_pct`,
    [f.from, f.to, sc ? [...sc] : null],
  );
  const byRet = new Map<string, TaxByRate[]>();
  for (const t of retTax.rows) {
    const a = byRet.get(t.return_id) ?? [];
    a.push({ rate: t.rate, taxable: t.taxable, cgst: t.cgst, sgst: t.sgst, igst: t.igst });
    byRet.set(t.return_id, a);
  }
  const notes: OutwardNote[] = ret.rows.map((r) => ({
    id: r.id,
    number: r.number,
    date: r.d,
    invoiceNumber: r.inv_no,
    invoiceDate: r.inv_d,
    customerName: r.customer_name ?? null,
    customerGstin: r.customer_gstin ?? null,
    placeOfSupply: r.place_of_supply ?? null,
    total: r.total,
    taxable: r.taxable,
    cgst: r.cgst,
    sgst: r.sgst,
    igst: r.igst,
    taxes: byRet.get(r.id) ?? [],
  }));
  // HSN rows are per code, unit and rate: sold lines less returned lines
  const hsnSold = await tx.query(
    `SELECT coalesce(l.hsn_code,'') AS hsn, u.code AS uom, min(s.name) AS descr, l.tax_rate_pct::text AS rate, sum(l.qty_base)::text AS qty, sum(l.taxable_value)::text AS taxable,
            sum(l.cgst)::text AS cgst, sum(l.sgst)::text AS sgst, sum(l.igst)::text AS igst
       FROM sales.invoice_line l JOIN sales.invoice i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id
       JOIN catalogue.uom u ON u.tenant_id = s.tenant_id AND u.id = s.base_uom_id
      WHERE i.status = 'FINALIZED' AND i.invoice_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR i.branch_id = ANY($3::uuid[])) GROUP BY 1, 2, 4`,
    [f.from, f.to, sc ? [...sc] : null],
  );
  const hsnBack = await tx.query(
    `SELECT coalesce(l.hsn_code,'') AS hsn, u.code AS uom, min(s.name) AS descr, l.tax_rate_pct::text AS rate, sum(rl.qty_base)::text AS qty, sum(rl.taxable)::text AS taxable,
            sum(rl.cgst)::text AS cgst, sum(rl.sgst)::text AS sgst, sum(rl.igst)::text AS igst
       FROM sales.sales_return_line rl JOIN sales.sales_return r ON r.tenant_id = rl.tenant_id AND r.id = rl.return_id
       JOIN sales.invoice_line l ON l.tenant_id = rl.tenant_id AND l.id = rl.invoice_line_id JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id
       JOIN catalogue.uom u ON u.tenant_id = s.tenant_id AND u.id = s.base_uom_id
      WHERE r.return_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR r.branch_id = ANY($3::uuid[])) GROUP BY 1, 2, 4`,
    [f.from, f.to, sc ? [...sc] : null],
  );
  const hsn: OutwardHsnRow[] = [];
  for (const [rows, sign] of [
    [hsnSold.rows, 1],
    [hsnBack.rows, -1],
  ] as const)
    for (const r of rows)
      hsn.push({
        hsn: r.hsn,
        uom: r.uom,
        description: r.descr,
        rate: r.rate,
        qty: sign === 1 ? r.qty : `-${r.qty}`,
        taxable: sign === 1 ? r.taxable : `-${r.taxable}`,
        cgst: sign === 1 ? r.cgst : `-${r.cgst}`,
        sgst: sign === 1 ? r.sgst : `-${r.sgst}`,
        igst: sign === 1 ? r.igst : `-${r.igst}`,
      });
  const miss = await tx.query(
    `SELECT s.code AS sku, s.name, count(DISTINCT i.id)::int AS n FROM sales.invoice_line l JOIN sales.invoice i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id
       JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id
      WHERE i.status = 'FINALIZED' AND coalesce(l.hsn_code, '') = '' AND i.invoice_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR i.branch_id = ANY($3::uuid[]))
      GROUP BY s.tenant_id, s.id ORDER BY s.code`,
    [f.from, f.to, sc ? [...sc] : null],
  );
  return { from: f.from, to: f.to, invoices, notes, hsn, missingHsn: miss.rows.map((r) => ({ sku: r.sku, name: r.name, invoices: r.n })) };
}
