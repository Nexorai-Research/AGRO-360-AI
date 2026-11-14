import { DomainError } from '#kernel';
import type { Tx } from '#kernel';

// The facts of the purchase register that the input-credit side of a GST return needs (M06 owns the bills; M11 decides what is claimable, matches GSTR-2B and works out reverse charge and TDS).
// Read-only plain rows, amounts as the text the database holds.

export interface InwardLine {
  skuId: string;
  categoryId: string | null;
  taxable: string;
  taxPct: string;
  tax: string;
}
export interface InwardBill {
  id: string;
  number: string;
  supplierInvoiceNo: string;
  date: string;
  branchId: string;
  supplierId: string;
  supplierName: string;
  supplierGstin: string | null;
  supplierPan: string | null;
  tdsApplicable: boolean;
  intraState: boolean;
  taxable: string;
  cgst: string;
  sgst: string;
  igst: string;
  total: string;
  lines: InwardLine[];
}
export interface InwardNote {
  id: string;
  number: string;
  date: string;
  billId: string;
  supplierGstin: string | null;
  intraState: boolean;
  taxable: string;
  tax: string;
}
export interface InwardData {
  from: string;
  to: string;
  bills: InwardBill[];
  notes: InwardNote[];
}

function checkDate(v: string, field: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`)))
    throw new DomainError('VALIDATION_FAILED', `${field}: must be a date (YYYY-MM-DD)`, { errors: [{ field, message: 'must be a date (YYYY-MM-DD)' }] });
}

export async function gstInwardData(tx: Tx, f: { from: string; to: string; scope?: readonly string[] }): Promise<InwardData> {
  checkDate(f.from, 'from');
  checkDate(f.to, 'to');
  const sc = f.scope && f.scope.length ? [...f.scope] : null;
  const bills = await tx.query(
    `SELECT b.id::text, b.number, b.supplier_invoice_no, to_char(b.invoice_date,'YYYY-MM-DD') AS d, b.branch_id::text, b.supplier_id::text, s.name, s.gstin, s.pan, s.tds_applicable, b.intra_state,
            b.subtotal::text AS taxable, b.cgst::text, b.sgst::text, b.igst::text, b.total::text
       FROM procurement.purchase_bill b JOIN procurement.supplier s ON s.tenant_id = b.tenant_id AND s.id = b.supplier_id
      WHERE b.status = 'POSTED' AND b.kind NOT IN ('OPENING','ADJUSTMENT') AND b.invoice_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR b.branch_id = ANY($3::uuid[])) ORDER BY b.invoice_date, b.number`,
    [f.from, f.to, sc],
  );
  const lines = await tx.query(
    `SELECT l.bill_id::text, l.sku_id::text, k.category_id::text, l.taxable::text, l.tax_pct::text, l.tax_amount::text
       FROM procurement.purchase_bill_line l JOIN procurement.purchase_bill b ON b.tenant_id = l.tenant_id AND b.id = l.bill_id JOIN catalogue.sku k ON k.tenant_id = l.tenant_id AND k.id = l.sku_id
      WHERE b.status = 'POSTED' AND b.kind NOT IN ('OPENING','ADJUSTMENT') AND b.invoice_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR b.branch_id = ANY($3::uuid[])) ORDER BY l.bill_id, l.line_no`,
    [f.from, f.to, sc],
  );
  const byBill = new Map<string, InwardLine[]>();
  for (const l of lines.rows) {
    const a = byBill.get(l.bill_id) ?? [];
    a.push({ skuId: l.sku_id, categoryId: l.category_id ?? null, taxable: l.taxable, taxPct: l.tax_pct, tax: l.tax_amount });
    byBill.set(l.bill_id, a);
  }
  const notes = await tx.query(
    `SELECT r.id::text, r.number, to_char(r.return_date,'YYYY-MM-DD') AS d, r.bill_id::text, s.gstin, b.intra_state, r.taxable::text, r.tax_total::text AS tax
       FROM procurement.purchase_return r JOIN procurement.supplier s ON s.tenant_id = r.tenant_id AND s.id = r.supplier_id JOIN procurement.purchase_bill b ON b.tenant_id = r.tenant_id AND b.id = r.bill_id
      WHERE r.return_date BETWEEN $1::date AND $2::date AND ($3::uuid[] IS NULL OR r.branch_id = ANY($3::uuid[])) ORDER BY r.return_date, r.number`,
    [f.from, f.to, sc],
  );
  return {
    from: f.from,
    to: f.to,
    bills: bills.rows.map((r) => ({
      id: r.id,
      number: r.number,
      supplierInvoiceNo: r.supplier_invoice_no,
      date: r.d,
      branchId: r.branch_id,
      supplierId: r.supplier_id,
      supplierName: r.name,
      supplierGstin: r.gstin ?? null,
      supplierPan: r.pan ?? null,
      tdsApplicable: r.tds_applicable,
      intraState: r.intra_state,
      taxable: r.taxable,
      cgst: r.cgst,
      sgst: r.sgst,
      igst: r.igst,
      total: r.total,
      lines: byBill.get(r.id) ?? [],
    })),
    notes: notes.rows.map((r) => ({
      id: r.id,
      number: r.number,
      date: r.d,
      billId: r.bill_id,
      supplierGstin: r.gstin ?? null,
      intraState: r.intra_state,
      taxable: r.taxable,
      tax: r.tax,
    })),
  };
}
