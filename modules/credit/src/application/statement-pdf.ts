import { dec, toFixed } from '#kernel';
import type { Tx } from '#kernel';
import { getCompanyProfile } from '#org';
import { customerStatement } from './statement.ts';

// M09 UC-166: the customer statement as a PDF. No PDF library is installed (and none can be added offline), so this is a small self-contained writer: PDF 1.4, A4, the built-in Helvetica
// fonts, plain text and ruled lines, with page breaks. Because Helvetica has no Devanagari glyphs the PDF is always in ENGLISH (the HTML statement and the WhatsApp text keep Hindi and
// Marathi); any character outside Latin-1 (for example a name written in Devanagari) is shown as "?". Embedding a Unicode font is the way to lift that, and needs a font file to be chosen.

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

/** The statement of one customer as a PDF (always English, see above). The figures are the same ones the HTML statement shows: they come from the books. */
export async function renderStatementPdf(tx: Tx, customerId: string, f: { from?: string | null; to?: string | null } = {}): Promise<Buffer> {
  const s = await customerStatement(tx, customerId, { from: f.from ?? null, to: f.to ?? null, language: 'en' });
  const co = await getCompanyProfile(tx).catch(() => null);
  const d = new PdfDoc();
  const col = { date: MARGIN, part: MARGIN + 62, doc: MARGIN + 250, debit: MARGIN + 380, credit: MARGIN + 450, bal: PAGE_W - MARGIN };
  const head = (): void => {
    d.text(col.date, 'Date', { bold: true });
    d.text(col.part, 'Particulars', { bold: true });
    d.text(col.doc, 'Document', { bold: true });
    d.text(col.debit + 55, 'Debit', { bold: true, right: true });
    d.text(col.credit + 55, 'Credit', { bold: true, right: true });
    d.text(col.bal, 'Balance', { bold: true, right: true });
    d.line();
    d.down(14);
  };
  const name = (co as { name?: string } | null)?.name;
  if (name) {
    d.text(MARGIN, name, { size: 12, bold: true });
    d.down(16);
  }
  d.text(MARGIN, 'Statement of account', { size: 14, bold: true });
  d.down(18);
  d.text(MARGIN, `Customer: ${s.customer.name}${s.customer.village ? `, ${s.customer.village}` : ''}${s.customer.mobile ? `  (${s.customer.mobile})` : ''}`);
  d.down(13);
  d.text(MARGIN, `Period: ${s.from ?? 'start'} to ${s.to ?? s.asOn}      As on: ${s.asOn}`);
  d.down(13);
  d.text(MARGIN, `Opening balance: ${money(s.opening)}`);
  d.down(20);
  head();
  for (const l of s.lines) {
    if (d.cursor - 14 < MARGIN + 40) {
      d.newPage();
      head();
    }
    d.text(col.date, l.date);
    d.text(col.part, l.label.slice(0, 40));
    d.text(col.doc, (l.document ?? '').slice(0, 24));
    if (dec(l.debit)) d.text(col.debit + 55, money(l.debit), { right: true });
    if (dec(l.credit)) d.text(col.credit + 55, money(l.credit), { right: true });
    d.text(col.bal, money(l.balance), { right: true });
    d.down(13);
  }
  d.ensure(60);
  d.line();
  d.down(16);
  d.text(MARGIN, `Closing balance: ${money(s.closing)}`, { bold: true });
  d.down(14);
  d.text(MARGIN, `Overdue: ${money(s.overdue)}     Advance on account: ${money(s.onAccount)}`);
  return d.build((p, n) => `${s.customer.name} - statement as on ${s.asOn} - page ${p} of ${n}`);
}
