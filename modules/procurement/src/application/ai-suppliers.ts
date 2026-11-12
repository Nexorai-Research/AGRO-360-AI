import { UUID_RE } from '#kernel';
import type { Tx } from '#kernel';
import { fieldError, scopeClause } from './common.ts';

// M15 read port (UC-253 supplier choice): every ACTIVE supplier the product was really ordered from, with its recent rates and how long it took to deliver. Placed orders only (approved or later,
// not draft or cancelled). Read-only; branch scope applied. Cost figures are the purchase rates the caller may already see on orders.
export interface AiSupplierOption {
  supplierId: string;
  supplierName: string;
  lastRate: number;
  avgRate: number;
  orders: number;
  observedLeadDays: number | null;
  statedLeadDays: number | null;
}
export async function supplierOptions(tx: Tx, skuId: string, scope?: readonly string[]): Promise<AiSupplierOption[]> {
  if (!UUID_RE.test(skuId)) throw fieldError('product', 'must be an id');
  const p: unknown[] = [skuId];
  const sc = scopeClause(scope, 'po.branch_id', p);
  const r = await tx.query<{
    supplier_id: string;
    name: string;
    last_rate: string;
    avg_rate: string;
    orders: string;
    lead: string | null;
    stated: number | null;
  }>(
    `WITH o AS (
       SELECT po.id AS po_id, po.supplier_id, po.order_date, l.net_unit_cost AS rate,
              row_number() OVER (PARTITION BY po.supplier_id ORDER BY po.order_date DESC, po.id) AS rn
         FROM procurement.purchase_order_line l JOIN procurement.purchase_order po ON po.tenant_id = l.tenant_id AND po.id = l.po_id
        WHERE l.sku_id = $1 AND po.status IN ('APPROVED','SENT','PART_RECEIVED','RECEIVED','CLOSED')${sc}),
     lead AS (
       SELECT o2.supplier_id, avg(x.lead) AS lead FROM (
         SELECT po.id, po.supplier_id, (min(g.receipt_date) - po.order_date) AS lead FROM procurement.purchase_order po
           JOIN procurement.grn g ON g.tenant_id = po.tenant_id AND g.po_id = po.id AND g.status = 'RECEIVED'
          WHERE po.id IN (SELECT po_id FROM o) GROUP BY po.id, po.supplier_id, po.order_date) x
         JOIN (SELECT DISTINCT supplier_id FROM o) o2 ON o2.supplier_id = x.supplier_id GROUP BY o2.supplier_id)
     SELECT s.id::text AS supplier_id, s.name, (SELECT rate FROM o o1 WHERE o1.supplier_id = s.id AND o1.rn = 1)::text AS last_rate,
            avg(o.rate) FILTER (WHERE o.rn <= 5)::numeric(19,4)::text AS avg_rate, count(*)::text AS orders, lead.lead::numeric(10,2)::text AS lead, s.lead_time_days AS stated
       FROM o JOIN procurement.supplier s ON s.tenant_id = shared.current_tenant() AND s.id = o.supplier_id AND s.status = 'ACTIVE'
       LEFT JOIN lead ON lead.supplier_id = o.supplier_id
      GROUP BY s.id, s.name, s.lead_time_days, lead.lead ORDER BY s.name`,
    p,
  );
  return r.rows.map((x) => ({
    supplierId: x.supplier_id,
    supplierName: x.name,
    lastRate: Number(x.last_rate),
    avgRate: Number(x.avg_rate),
    orders: Number(x.orders),
    observedLeadDays: x.lead === null ? null : Math.ceil(Number(x.lead)),
    statedLeadDays: x.stated,
  }));
}
