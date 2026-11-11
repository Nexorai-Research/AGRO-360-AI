import type { Tx } from '#kernel';
import { getCompanyProfile } from '#org';
import { getOrder } from './orders.ts';
import type { OrderView } from './orders.ts';

// UC-097 printable purchase order. A self-contained HTML page the browser prints or saves as PDF (a PDF library is an open decision, M06-OD-11); the same page is what the DOWNLOAD channel gives.
// Every value is escaped, so a supplier or product name cannot inject markup.
const esc = (s: string | null | undefined): string =>
  (s ?? '').replace(/[&<>"']/g, (c) => (({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }) as Record<string, string>)[c]!);

export function renderOrderHtml(o: OrderView, franchiseName: string): string {
  const rows = o.lines
    .map(
      (l) =>
        `<tr><td>${l.lineNo}</td><td>${esc(l.skuCode)} ${esc(l.skuName)}</td><td class="n">${esc(l.qty)}</td><td class="n">${esc(l.rate)}</td><td class="n">${esc(l.discountPct)}</td><td class="n">${esc(l.taxPct)}</td><td class="n">${esc(l.lineTotal)}</td></tr>`,
    )
    .join('');
  const tax = o.intraState
    ? `<tr><td>CGST</td><td class="n">${esc(o.cgst)}</td></tr><tr><td>SGST</td><td class="n">${esc(o.sgst)}</td></tr>`
    : `<tr><td>IGST</td><td class="n">${esc(o.igst)}</td></tr>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Purchase order ${esc(o.number ?? 'draft')}</title><style>body{font:14px sans-serif;max-width:820px;margin:24px auto}table{width:100%;border-collapse:collapse;margin:12px 0}td,th{padding:4px 8px;border-bottom:1px solid #ddd;text-align:left}.n{text-align:right}h1{font-size:20px}.t{width:40%;margin-left:60%}</style></head><body>
<h1>Purchase order ${esc(o.number ?? '(not numbered yet)')}${o.revision > 1 ? ` (revision ${o.revision})` : ''}</h1>
<p><b>${esc(franchiseName)}</b><br>To: ${esc(o.supplierName)}<br>Order date: ${esc(o.orderDate)}${o.expectedDate ? ` &middot; Expected by: ${esc(o.expectedDate)}` : ''}</p>
<table><tr><th>#</th><th>Item</th><th class="n">Qty</th><th class="n">Rate</th><th class="n">Disc %</th><th class="n">GST %</th><th class="n">Amount</th></tr>${rows}</table>
<table class="t"><tr><td>Taxable</td><td class="n">${esc(o.subtotal)}</td></tr>${tax}<tr><th>Total</th><th class="n">${esc(o.total)}</th></tr></table>
${o.notes ? `<p>Notes: ${esc(o.notes)}</p>` : ''}</body></html>`;
}

/** The printable page of one order, with the franchise's name from the company profile. Only an order that has been numbered (submitted) can be printed. */
export async function orderPrintHtml(tx: Tx, id: string, scope?: readonly string[]): Promise<string> {
  const o = await getOrder(tx, id, scope);
  const profile = await getCompanyProfile(tx);
  return renderOrderHtml(o, profile.tradeName ?? profile.legalName ?? '');
}
