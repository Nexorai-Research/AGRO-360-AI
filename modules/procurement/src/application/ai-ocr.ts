import type { Tx } from '#kernel';
import { normInvoice } from '../domain/procurement.ts';
import { scopeClause } from './common.ts';

// M15 read port (UC-266 supplier-invoice OCR): what the OCR validator and the reviewer need to know about the purchase side of an invoice that was read from a photo. Read-only. The draft bill
// itself is made by the ordinary createBill (a DRAFT supplier bill against posted receipt lines; nothing is booked until a person posts it).
export interface OcrBillContext {
  supplier: { id: string; name: string; gstin: string } | null;
  /** The bill already entered for this supplier with the same invoice number (any financial year), if any. */
  duplicateBillId: string | null;
  /** Receipt lines of that supplier not fully billed yet: what an invoice line can be drafted against. */
  candidates: OcrReceiptLine[];
}
export interface OcrReceiptLine {
  grnLineId: string;
  grnNumber: string;
  branchId: string;
  receiptDate: string;
  productName: string;
  skuId: string;
  unbilledQty: number;
  unitCost: number;
}

export async function ocrBillContext(
  tx: Tx,
  p: { gstin: string | null; invoiceNo: string | null; supplierId?: string | null; scope?: readonly string[] },
): Promise<OcrBillContext> {
  let supplier: OcrBillContext['supplier'] = null;
  if (p.supplierId) {
    const r = await tx.query<{ id: string; name: string; gstin: string | null }>(
      `SELECT id::text, name, gstin FROM procurement.supplier WHERE id = $1 AND status = 'ACTIVE'`,
      [p.supplierId],
    );
    if (r.rows[0]) supplier = { id: r.rows[0].id, name: r.rows[0].name, gstin: r.rows[0].gstin ?? '' };
  } else if (p.gstin) {
    const r = await tx.query<{ id: string; name: string; gstin: string }>(
      `SELECT id::text, name, gstin FROM procurement.supplier WHERE gstin = $1 AND status = 'ACTIVE' LIMIT 1`,
      [p.gstin],
    );
    if (r.rows[0]) supplier = r.rows[0];
  }
  if (!supplier) return { supplier: null, duplicateBillId: null, candidates: [] };
  let duplicateBillId: string | null = null;
  if (p.invoiceNo && /[A-Za-z0-9]/.test(p.invoiceNo)) {
    const d = await tx.query<{ id: string }>(`SELECT id::text FROM procurement.purchase_bill WHERE supplier_id = $1 AND invoice_norm = $2 LIMIT 1`, [
      supplier.id,
      normInvoice(p.invoiceNo),
    ]);
    duplicateBillId = d.rows[0]?.id ?? null;
  }
  const params: unknown[] = [supplier.id];
  const sc = scopeClause(p.scope, 'g.branch_id', params);
  const r = await tx.query<{ id: string; number: string; branch_id: string; d: string; name: string; sku_id: string; left: string; unit_cost: string }>(
    `SELECT l.id::text, g.number, g.branch_id::text, to_char(g.receipt_date, 'YYYY-MM-DD') AS d, k.name, l.sku_id::text,
            (l.accepted_qty - coalesce((SELECT sum(bl.qty) FROM procurement.purchase_bill_line bl JOIN procurement.purchase_bill b ON b.tenant_id = bl.tenant_id AND b.id = bl.bill_id
                                         WHERE bl.tenant_id = l.tenant_id AND bl.grn_line_id = l.id AND b.status IN ('DRAFT','POSTED')), 0))::text AS left, l.unit_cost::text
       FROM procurement.grn_line l JOIN procurement.grn g ON g.tenant_id = l.tenant_id AND g.id = l.grn_id AND g.status = 'RECEIVED'
       JOIN catalogue.sku k ON k.tenant_id = l.tenant_id AND k.id = l.sku_id
      WHERE g.supplier_id = $1${sc} ORDER BY g.receipt_date DESC, g.number, l.line_no LIMIT 300`,
    params,
  );
  return {
    supplier,
    duplicateBillId,
    candidates: r.rows
      .filter((x) => Number(x.left) > 0)
      .map((x) => ({
        grnLineId: x.id,
        grnNumber: x.number,
        branchId: x.branch_id,
        receiptDate: x.d,
        productName: x.name,
        skuId: x.sku_id,
        unbilledQty: Number(x.left),
        unitCost: Number(x.unit_cost),
      })),
  };
}
