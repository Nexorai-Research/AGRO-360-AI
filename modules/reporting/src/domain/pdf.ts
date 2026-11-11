import { MAX_EXPORT_COLUMNS } from './export.ts';
import type { Cell, ExportColumn } from './export.ts';

// M13 report export as PDF (UC-235). No PDF library is installed, so this is a small self-contained writer: PDF 1.4, A4 landscape, the built-in Helvetica fonts, a ruled table that
// repeats its heading on every page, and "page n of m" in the footer. Helvetica has no Devanagari glyphs, so any character outside Latin-1 is shown as "?" (use CSV or Excel for Hindi
// and Marathi text). The row limit is lower than for CSV because a PDF is for reading, not for further work.

export const PDF_MIME = 'application/pdf';
export const MAX_PDF_ROWS = 5_000;
const W = 842;
const H = 595;
const M = 30;
const ROW = 13;

function esc(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.codePointAt(0)!;
    const safe = c >= 32 && c <= 255 && !(c >= 127 && c <= 159) ? ch : '?';
    out += safe === '(' || safe === ')' || safe === '\\' ? `\\${safe}` : safe;
  }
  return out;
}
const show = (v: Cell): string => (v === null || v === undefined ? '' : String(v));
const isNumber = (s: string): boolean => /^-?\d+(\.\d+)?$/.test(s);

export function toPdf(columns: readonly ExportColumn[], rows: readonly Record<string, Cell>[], title: string): Buffer {
  if (columns.length === 0 || columns.length > MAX_EXPORT_COLUMNS) throw new RangeError(`columns must be 1..${MAX_EXPORT_COLUMNS}`);
  if (rows.length > MAX_PDF_ROWS) throw new RangeError(`rows must be at most ${MAX_PDF_ROWS} for a PDF; use CSV or Excel for more`);
  // column widths follow the longest text (capped) so wide columns get room and the table fills the page width
  const longest = columns.map((c) => Math.min(Math.max(c.label.length, ...rows.slice(0, 500).map((r) => show(r[c.key]).length), 4), 40));
  const total = longest.reduce((a, b) => a + b, 0);
  const avail = W - 2 * M;
  const widths = longest.map((l) => (l / total) * avail);
  const xs = widths.map((_, i) => M + widths.slice(0, i).reduce((a, b) => a + b, 0));
  const size = columns.length > 10 ? 6.5 : columns.length > 7 ? 7.5 : 9;
  const fit = (s: string, w: number): string => {
    const max = Math.max(1, Math.floor(w / (size * 0.5)) - 1);
    return s.length > max ? `${s.slice(0, Math.max(1, max - 1))}~` : s;
  };
  const pages: string[][] = [];
  let ops: string[] = [];
  let y = 0;
  const cell = (i: number, s: string, bold: boolean): void => {
    const t = fit(s, widths[i]!);
    const right = !bold && isNumber(s);
    const x = right ? xs[i]! + widths[i]! - 3 - t.length * size * 0.5 : xs[i]! + 2;
    ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${x.toFixed(1)} ${y.toFixed(1)} Td (${esc(t)}) Tj ET`);
  };
  const head = (first: boolean): void => {
    if (first) {
      ops.push(`BT /F2 13 Tf ${M} ${H - M} Td (${esc(title)}) Tj ET`);
      y = H - M - 24;
    } else y = H - M;
    columns.forEach((c, i) => cell(i, c.label, true));
    ops.push(`0.6 w ${M} ${(y - 3).toFixed(1)} m ${W - M} ${(y - 3).toFixed(1)} l S`);
    y -= ROW;
  };
  head(true);
  for (const r of rows) {
    if (y < M + 20) {
      pages.push(ops);
      ops = [];
      head(false);
    }
    columns.forEach((c, i) => cell(i, show(r[c.key]), false));
    y -= ROW;
  }
  if (rows.length === 0) {
    ops.push(`BT /F1 ${size} Tf ${M} ${y.toFixed(1)} Td (No rows for this selection.) Tj ET`);
  }
  pages.push(ops);
  const n = pages.length;
  const objs: string[] = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_p, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${n} >>`];
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
  pages.forEach((p, i) => {
    const foot = `BT /F1 8 Tf ${M} 16 Td (${esc(`${title} - page ${i + 1} of ${n}`)}) Tj ET`;
    const stream = [...p, foot].join('\n');
    objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`);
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
