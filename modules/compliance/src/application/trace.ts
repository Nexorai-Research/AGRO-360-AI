import { add, dec, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, fieldError, notFound } from './common.ts';

// UC-324 supplier-to-customer batch traceability. It walks documents and the stock ledger only: the goods receipts of the batch, every stock movement, the sales and the returns. Customer names
// are masked unless the caller may see personal data (compliance.trace.pii) and the customer id is then withheld too. `reconciles` says whether the sales in the documents agree with the issues
// in the stock ledger (the acceptance test of the use case).

export interface TraceReceipt {
  grnNumber: string | null;
  supplierId: string;
  supplierName: string;
  receiptDate: string;
  acceptedQty: string;
}
export interface TraceSale {
  invoiceNumber: string;
  invoiceId: string;
  date: string;
  status: string;
  customerId: string | null;
  customerName: string;
  qty: string;
}
export interface TraceReturn {
  returnNumber: string;
  date: string;
  qty: string;
}
export interface Trace {
  batch: { id: string; skuId: string; sku: string; batchNo: string; status: string; expiryDate: string | null };
  receipts: TraceReceipt[];
  movements: { type: string; qty: string; count: number }[];
  sales: TraceSale[];
  returns: TraceReturn[];
  totals: { received: string; sold: string; returned: string; onHand: string };
  reconciles: boolean;
  differences: string[];
}
const mask = (name: string | null): string => {
  const n = (name ?? '').trim();
  return n ? `${n[0]}${'*'.repeat(Math.min(n.length - 1, 6))}` : 'Walk-in';
};
const sum = (xs: readonly string[]): bigint => xs.reduce((a, x) => add(a, dec(x)), 0n);

export async function resolveBatches(tx: Tx, f: { batchId?: string; invoiceId?: string }): Promise<string[]> {
  if (f.batchId) {
    assertId(f.batchId, 'batch');
    return [f.batchId];
  }
  if (f.invoiceId) {
    assertId(f.invoiceId, 'invoice');
    const r = await tx.query(
      `SELECT DISTINCT batch_id::text FROM sales.invoice_line WHERE invoice_id = $1 AND batch_id <> '00000000-0000-0000-0000-000000000000'`,
      [f.invoiceId],
    );
    if (!r.rows.length) throw notFound('invoice with batches');
    return r.rows.map((x) => x.batch_id as string);
  }
  throw fieldError('batch', 'give a batch or an invoice');
}
export async function traceBatch(tx: Tx, batchId: string, o: { showPersonal: boolean; scope?: readonly string[] }): Promise<Trace> {
  assertId(batchId, 'batch');
  const b = await tx.query(
    `SELECT b.id::text, b.sku_id::text, s.code, b.batch_no, b.status, to_char(b.expiry_date,'YYYY-MM-DD') AS e FROM inventory.batch b JOIN catalogue.sku s ON s.tenant_id = b.tenant_id AND s.id = b.sku_id WHERE b.id = $1`,
    [batchId],
  );
  if (!b.rows[0]) throw notFound('batch');
  const sc = o.scope && o.scope.length ? [...o.scope] : null;
  const rec = await tx.query(
    `SELECT g.number, g.supplier_id::text, sp.name, to_char(g.receipt_date,'YYYY-MM-DD') AS d, l.accepted_qty::text AS q
       FROM procurement.grn_line l JOIN procurement.grn g ON g.tenant_id = l.tenant_id AND g.id = l.grn_id JOIN procurement.supplier sp ON sp.tenant_id = g.tenant_id AND sp.id = g.supplier_id
      WHERE l.batch_id = $1 AND g.status = 'RECEIVED' AND ($2::uuid[] IS NULL OR g.branch_id = ANY($2::uuid[])) ORDER BY g.receipt_date, g.number`,
    [batchId, sc],
  );
  const mv = await tx.query(
    `SELECT movement_type AS t, sum(qty_base)::text AS q, count(*)::int AS n FROM inventory.stock_movement WHERE batch_id = $1 GROUP BY movement_type ORDER BY movement_type`,
    [batchId],
  );
  const sales = await tx.query(
    `SELECT i.number, i.id::text, to_char(i.invoice_date,'YYYY-MM-DD') AS d, i.status, i.customer_id::text, i.customer_name, l.qty_base::text AS q
       FROM sales.invoice_line l JOIN sales.invoice i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id WHERE l.batch_id = $1 AND ($2::uuid[] IS NULL OR i.branch_id = ANY($2::uuid[])) ORDER BY i.invoice_date, i.number`,
    [batchId, sc],
  );
  const ret = await tx.query(
    `SELECT r.number, to_char(r.return_date,'YYYY-MM-DD') AS d, rl.qty_base::text AS q FROM sales.sales_return_line rl JOIN sales.sales_return r ON r.tenant_id = rl.tenant_id AND r.id = rl.return_id
      WHERE rl.batch_id = $1 AND ($2::uuid[] IS NULL OR r.branch_id = ANY($2::uuid[])) ORDER BY r.return_date, r.number`,
    [batchId, sc],
  );
  const bal = await tx.query<{ q: string }>(`SELECT coalesce(sum(on_hand), 0)::text AS q FROM inventory.stock_balance WHERE batch_id = $1`, [batchId]);
  const live = sales.rows.filter((s) => s.status !== 'CANCELLED');
  const sold = sum(live.map((s) => s.q));
  const returned = sum(ret.rows.map((r) => r.q));
  const issued = sum(mv.rows.filter((m) => m.t === 'SALE_ISSUE').map((m) => m.q)); // negative
  const back = sum(mv.rows.filter((m) => m.t === 'SALE_RETURN_IN').map((m) => m.q));
  const differences: string[] = [];
  // issues stay in the ledger when an invoice is cancelled (the stock comes back as a separate reversal), so ALL invoice lines are compared with the issues
  const netDocs = sum(sales.rows.map((x) => x.q)) - returned;
  const netLedger = -(issued + back);
  if (sc === null && netDocs !== netLedger) differences.push(`documents show ${toFixed(netDocs, 3)} sold net, the stock ledger shows ${toFixed(netLedger, 3)}`);
  return {
    batch: {
      id: b.rows[0].id,
      skuId: b.rows[0].sku_id,
      sku: b.rows[0].code,
      batchNo: b.rows[0].batch_no,
      status: b.rows[0].status,
      expiryDate: b.rows[0].e ?? null,
    },
    receipts: rec.rows.map((x) => ({ grnNumber: x.number ?? null, supplierId: x.supplier_id, supplierName: x.name, receiptDate: x.d, acceptedQty: x.q })),
    movements: mv.rows.map((m) => ({ type: m.t, qty: m.q, count: m.n })),
    sales: sales.rows.map((s) => ({
      invoiceNumber: s.number,
      invoiceId: s.id,
      date: s.d,
      status: s.status,
      customerId: o.showPersonal ? (s.customer_id ?? null) : null,
      customerName: o.showPersonal ? (s.customer_name ?? 'Walk-in') : mask(s.customer_name),
      qty: s.q,
    })),
    returns: ret.rows.map((r) => ({ returnNumber: r.number, date: r.d, qty: r.q })),
    totals: { received: toFixed(sum(rec.rows.map((r) => r.q)), 3), sold: toFixed(sold, 3), returned: toFixed(returned, 3), onHand: bal.rows[0]!.q },
    reconciles: differences.length === 0,
    differences,
  };
}
export function traceCsv(t: Trace): string {
  const c = (v: unknown): string => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows: unknown[][] = [
    ['Batch', t.batch.sku, t.batch.batchNo, t.batch.status],
    [],
    ['Receipts'],
    ['GRN', 'Supplier', 'Date', 'Accepted'],
    ...t.receipts.map((r) => [r.grnNumber, r.supplierName, r.receiptDate, r.acceptedQty]),
    [],
    ['Sales'],
    ['Invoice', 'Date', 'Customer', 'Quantity', 'Status'],
    ...t.sales.map((s) => [s.invoiceNumber, s.date, s.customerName, s.qty, s.status]),
    [],
    ['Returns'],
    ['Return', 'Date', 'Quantity'],
    ...t.returns.map((r) => [r.returnNumber, r.date, r.qty]),
    [],
    ['Received', t.totals.received, 'Sold', t.totals.sold, 'Returned', t.totals.returned, 'On hand', t.totals.onHand],
  ];
  return rows.map((r) => r.map(c).join(',')).join('\n');
}
