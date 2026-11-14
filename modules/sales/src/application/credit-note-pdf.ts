import { dec, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { getBranch, getCompanyProfile } from '#org';
import { getSalesReturn } from './returns.ts';
import { PdfDoc } from './invoice-pdf.ts';

// UC-127: the credit note of a sales return as a PDF, with the same small built-in writer as the invoice PDF. Figures are the return's own (exact slices of the original invoice),
// English only (Helvetica has no Devanagari glyphs).

const PAGE_W = 595;
const MARGIN = 40;
const money = (s: string): string => toFixed(dec(s), 2);

export async function renderCreditNotePdf(tx: Tx, returnId: string, scope?: readonly string[]): Promise<Buffer> {
  const r = await getSalesReturn(tx, returnId, scope);
  const co = await getCompanyProfile(tx).catch(() => null);
  const br = await getBranch(tx, r.branchId);
  const names = new Map(
    (
      await tx.query<{ id: string; code: string; name: string }>(
        // the name and code the goods were sold under (kept on the invoice line); the catalogue only for a line that predates that
        `SELECT k.id, coalesce(l.sku_code, k.code) AS code, coalesce(l.sku_name, k.name) AS name
           FROM catalogue.sku k LEFT JOIN sales.invoice_line l ON l.tenant_id = k.tenant_id AND l.sku_id = k.id AND l.invoice_id = $2
          WHERE k.id = ANY($1::uuid[])`,
        [r.lines.map((l) => l.skuId), r.invoiceId],
      )
    ).rows.map((x) => [x.id, `${x.name} (${x.code})`]),
  );
  const d = new PdfDoc();
  d.text(MARGIN, (co?.tradeName ?? co?.legalName ?? '') as string, { size: 12, bold: true });
  d.down(15);
  const addr = (br.address ?? co?.address ?? '') as string;
  if (addr) {
    d.text(MARGIN, addr.slice(0, 95));
    d.down(13);
  }
  if (br.gstin ?? co?.gstin) {
    d.text(MARGIN, `GSTIN: ${br.gstin ?? co?.gstin}`);
    d.down(13);
  }
  d.down(6);
  d.text(MARGIN, 'CREDIT NOTE', { size: 14, bold: true });
  d.down(18);
  d.text(MARGIN, `No: ${r.number}      Date: ${r.returnDate}      Against invoice: ${r.invoiceNumber}`);
  d.down(13);
  d.text(MARGIN, `Reason: ${r.reason}`.slice(0, 110));
  d.down(13);
  d.text(MARGIN, `Refund: ${r.refundMode === 'CREDIT_TO_ACCOUNT' ? 'credited to the customer account' : r.refundMode}`);
  d.down(20);
  const head = (): void => {
    d.text(MARGIN, 'Item', { bold: true });
    d.text(PAGE_W - MARGIN - 160, 'Qty', { bold: true, right: true });
    d.text(PAGE_W - MARGIN - 80, 'Taxable', { bold: true, right: true });
    d.text(PAGE_W - MARGIN, 'Amount', { bold: true, right: true });
    d.line();
    d.down(14);
  };
  head();
  for (const l of r.lines) {
    if (d.cursor - 28 < MARGIN + 40) {
      d.newPage();
      head();
    }
    d.text(MARGIN, (names.get(l.skuId) ?? l.skuId).slice(0, 60) + (l.toDamaged ? ' [to damaged stock]' : ''));
    d.text(PAGE_W - MARGIN - 160, String(Number(l.qty)), { right: true });
    d.text(PAGE_W - MARGIN - 80, money(l.taxable), { right: true });
    d.text(PAGE_W - MARGIN, money(l.total), { right: true });
    d.down(13);
  }
  d.ensure(100);
  d.line();
  d.down(16);
  const row = (label: string, v: string, bold = false): void => {
    d.text(PAGE_W - MARGIN - 130, label, { bold });
    d.text(PAGE_W - MARGIN, v, { bold, right: true });
    d.down(13);
  };
  row('Taxable value', money(r.taxable));
  if (dec(r.cgst) > 0n) {
    row('CGST', money(r.cgst));
    row('SGST', money(r.sgst));
  }
  if (dec(r.igst) > 0n) row('IGST', money(r.igst));
  if (dec(r.roundOff) !== 0n) row('Round off', money(r.roundOff));
  row('Credit note total', money(r.total), true);
  return d.build((p, n) => `${r.number} - page ${p} of ${n}`);
}
