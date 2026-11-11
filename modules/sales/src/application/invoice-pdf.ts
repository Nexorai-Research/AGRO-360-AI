import { dec, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { getBranch, getCompanyProfile, getPrintTemplate, listLicences } from '#org';
import { getInvoice } from './documents.ts';

// M03 UC-043 / M07 UC-120: the invoice as a real PDF. No PDF library can be installed offline, so this is the same small self-contained writer as the customer statement PDF in M09
// (copied, because modules never import each other's internals): PDF 1.4, A4, built-in Helvetica, plain text and ruled lines. Helvetica has no Devanagari glyphs, so any character outside
// Latin-1 is shown as "?". It prints the same figures as the HTML invoice, with the branch licence numbers when the print template shows them. A UPI QR needs a QR encoder (not built).

const PAGE_W = 595;
const PAGE_H = 842;
const MARGIN = 40;

/** Latin-1 only; everything else becomes "?". Parentheses and backslashes are escaped for a PDF string. */
function pdfText(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const safe = c >= 32 && c <= 255 && !(c >= 127 && c <= 159) ? ch : '?';
    out += safe === '(' || safe === ')' || safe === '\\' ? `\\${safe}` : safe;
  }
  return out;
}
/** Helvetica widths are close to 0.5 em for digits and capitals; good enough to right-align money and cut long text. */
const approxWidth = (s: string, size: number): number => s.length * size * 0.5;

export class PdfDoc {
  private pages: string[][] = [[]];
  private y = PAGE_H - MARGIN;
  get cursor(): number {
    return this.y;
  }
  private cur(): string[] {
    return this.pages[this.pages.length - 1]!;
  }
  newPage(): void {
    this.pages.push([]);
    this.y = PAGE_H - MARGIN;
  }
  ensure(h: number): void {
    if (this.y - h < MARGIN) this.newPage();
  }
  text(x: number, s: string, opt: { size?: number; bold?: boolean; right?: boolean } = {}): void {
    const size = opt.size ?? 10;
    const px = opt.right ? x - approxWidth(s, size) : x;
    this.cur().push(`BT /${opt.bold ? 'F2' : 'F1'} ${size} Tf ${px.toFixed(1)} ${this.y.toFixed(1)} Td (${pdfText(s)}) Tj ET`);
  }
  line(): void {
    this.cur().push(`0.5 w ${MARGIN} ${(this.y - 3).toFixed(1)} m ${PAGE_W - MARGIN} ${(this.y - 3).toFixed(1)} l S`);
  }
  down(h: number): void {
    this.y -= h;
  }
  build(footer: (page: number, of: number) => string): Buffer {
    const n = this.pages.length;
    const objs: string[] = [];
    // 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold, then per page: page object and content stream
    objs.push('<< /Type /Catalog /Pages 2 0 R >>');
    const kids = this.pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ');
    objs.push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`);
    objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    this.pages.forEach((ops, i) => {
      const foot = `BT /F1 8 Tf ${MARGIN} 22 Td (${pdfText(footer(i + 1, n))}) Tj ET`;
      const stream = [...ops, foot].join('\n');
      objs.push(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`,
      );
      objs.push(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    });
    let out = '%PDF-1.4\n';
    const offsets: number[] = [];
    objs.forEach((o, i) => {
      offsets.push(Buffer.byteLength(out, 'latin1'));
      out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    });
    const xref = Buffer.byteLength(out, 'latin1');
    out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
    out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    return Buffer.from(out, 'latin1');
  }
}

const money = (s: string): string => toFixed(dec(s), 2);

export async function renderInvoicePdf(tx: Tx, id: string, scope?: readonly string[]): Promise<Buffer> {
  const inv = await getInvoice(tx, id, scope);
  const co = await getCompanyProfile(tx).catch(() => null);
  const br = await getBranch(tx, inv.branchId);
  const tpl = await getPrintTemplate(tx, inv.docType === 'BILL_OF_SUPPLY' ? 'BILL_OF_SUPPLY' : 'TAX_INVOICE');
  const licences = tpl.showLicenceNumbers
    ? (await listLicences(tx, { branchId: inv.branchId })).filter((l) => l.recordStatus === 'ACTIVE' && (l.state === 'VALID' || l.state === 'EXPIRING'))
    : [];
  const gst = inv.docType === 'TAX_INVOICE';
  const d = new PdfDoc();
  const c = { n: MARGIN, item: MARGIN + 22, hsn: MARGIN + 250, qty: MARGIN + 330, rate: MARGIN + 385, tax: MARGIN + 450, amt: PAGE_W - MARGIN };
  const head = (): void => {
    d.text(c.n, '#', { bold: true });
    d.text(c.item, 'Item', { bold: true });
    d.text(c.hsn, 'HSN', { bold: true });
    d.text(c.qty + 30, 'Qty', { bold: true, right: true });
    d.text(c.rate + 40, 'Rate', { bold: true, right: true });
    d.text(c.tax + 45, 'Taxable', { bold: true, right: true });
    d.text(c.amt, 'Amount', { bold: true, right: true });
    d.line();
    d.down(14);
  };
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
  if (licences.length) {
    d.text(MARGIN, `Licence: ${licences.map((l) => `${l.licenceType} ${l.number}`).join('   ')}`.slice(0, 110));
    d.down(13);
  }
  d.down(6);
  d.text(MARGIN, inv.docType === 'BILL_OF_SUPPLY' ? 'BILL OF SUPPLY' : 'TAX INVOICE', { size: 14, bold: true });
  if (inv.status === 'CANCELLED') d.text(PAGE_W - MARGIN, 'CANCELLED', { size: 14, bold: true, right: true });
  d.down(18);
  d.text(MARGIN, `No: ${inv.number}      Date: ${inv.invoiceDate}${inv.placeOfSupply ? `      Place of supply: ${inv.placeOfSupply}` : ''}`);
  d.down(13);
  d.text(MARGIN, `Customer: ${inv.customerName ?? 'Walk-in customer'}${inv.customerGstin ? `      GSTIN: ${inv.customerGstin}` : ''}`);
  d.down(20);
  head();
  for (const l of inv.lines) {
    if (d.cursor - 28 < MARGIN + 40) {
      d.newPage();
      head();
    }
    d.text(c.n, String(l.lineNo));
    d.text(c.item, `${l.skuName}`.slice(0, 40));
    d.text(c.hsn, String(l.hsnCode ?? ''));
    d.text(c.qty + 30, String(Number(l.qty)), { right: true });
    d.text(c.rate + 40, money(l.unitPrice), { right: true });
    d.text(c.tax + 45, money(l.taxable), { right: true });
    d.text(c.amt, money(l.total), { right: true });
    d.down(12);
    const sub = `${l.skuCode}${l.batchNo ? ` / Batch ${l.batchNo}` : ''}${l.expiryDate ? ` / Exp ${l.expiryDate}` : ''}${gst ? ` / GST ${Number(l.ratePct)}%` : ''}`;
    d.text(c.item, sub.slice(0, 80), { size: 8 });
    d.down(12);
  }
  d.ensure(120);
  d.line();
  d.down(16);
  const row = (label: string, v: string, bold = false): void => {
    d.text(PAGE_W - MARGIN - 130, label, { bold });
    d.text(PAGE_W - MARGIN, v, { bold, right: true });
    d.down(13);
  };
  row('Taxable value', money(inv.subtotal));
  if (gst) {
    if (dec(inv.cgstTotal) > 0n) {
      row('CGST', money(inv.cgstTotal));
      row('SGST', money(inv.sgstTotal));
    }
    if (dec(inv.igstTotal) > 0n) row('IGST', money(inv.igstTotal));
  }
  if (dec(inv.roundOff) !== 0n) row('Round off', money(inv.roundOff));
  row('Total', money(inv.total), true);
  d.down(6);
  d.text(
    MARGIN,
    `Paid: ${inv.payments.map((p) => `${p.mode} ${money(p.amount)}`).join(', ') || '-'}${dec(inv.creditAmount) > 0n ? `      On credit: ${money(inv.creditAmount)}${inv.dueDate ? ` (due ${inv.dueDate})` : ''}` : ''}`,
  );
  if (tpl.showTerms && tpl.terms) {
    d.down(16);
    d.text(MARGIN, tpl.terms.slice(0, 110), { size: 8 });
  }
  return d.build((p, n) => `${inv.number} - page ${p} of ${n}${tpl.footer ? ` - ${tpl.footer}` : ''}`);
}
