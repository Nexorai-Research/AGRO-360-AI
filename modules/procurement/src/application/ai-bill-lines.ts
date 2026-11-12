import type { Tx } from '#kernel';
import { scopeClause } from './common.ts';

// Read-only feed for M15 (UC-376): the rates on POSTED supplier bill lines, with the supplier, so a new rate can be checked against what was really billed and a supplier can be compared with
// the usual price of the products it sells. Draft bills are not counted. Branch scope applied. Nothing is written.
export interface BillLineRate {
  lineId: string;
  billId: string;
  skuId: string;
  skuName: string;
  supplierId: string;
  supplierName: string;
  branchId: string;
  invoiceDate: string;
  postedAt: string;
  /** Net unit cost on the bill (after the line discount), per base unit. */
  rate: number;
}
export async function billLineRates(
  tx: Tx,
  f: { scope?: readonly string[]; skuId?: string; postedWithinDays?: number; invoiceWithinDays?: number; limit?: number } = {},
): Promise<BillLineRate[]> {
  const p: unknown[] = [];
  let where = `WHERE b.status = 'POSTED' AND l.net_unit_cost > 0`;
  if (f.skuId) {
    p.push(f.skuId);
    where += ` AND l.sku_id = $${p.length}::uuid`;
  }
  if (f.postedWithinDays !== undefined) {
    p.push(Math.min(Math.max(Math.trunc(f.postedWithinDays), 1), 3650));
    where += ` AND b.posted_at >= now() - ($${p.length}::int * interval '1 day')`;
  }
  if (f.invoiceWithinDays !== undefined) {
    p.push(Math.min(Math.max(Math.trunc(f.invoiceWithinDays), 1), 3650));
    where += ` AND b.invoice_date >= (now() AT TIME ZONE 'Asia/Kolkata')::date - $${p.length}::int`;
  }
  where += scopeClause(f.scope, 'b.branch_id', p);
  p.push(Math.min(Math.max(f.limit ?? 5000, 1), 20000));
  const r = await tx.query<Record<string, any>>(
    `SELECT l.id AS line_id, b.id AS bill_id, l.sku_id, s.name AS sku_name, b.supplier_id, su.name AS supplier_name, b.branch_id,
            to_char(b.invoice_date,'YYYY-MM-DD') AS invoice_date, b.posted_at, l.net_unit_cost::text AS rate
       FROM procurement.purchase_bill_line l
       JOIN procurement.purchase_bill b ON b.tenant_id = l.tenant_id AND b.id = l.bill_id
       JOIN procurement.supplier su ON su.tenant_id = b.tenant_id AND su.id = b.supplier_id
       JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id
      ${where} ORDER BY b.invoice_date DESC, l.id LIMIT $${p.length}`,
    p,
  );
  return r.rows.map((x) => ({
    lineId: x.line_id,
    billId: x.bill_id,
    skuId: x.sku_id,
    skuName: x.sku_name,
    supplierId: x.supplier_id,
    supplierName: x.supplier_name,
    branchId: x.branch_id,
    invoiceDate: x.invoice_date,
    postedAt: new Date(x.posted_at).toISOString(),
    rate: Number(x.rate),
  }));
}
