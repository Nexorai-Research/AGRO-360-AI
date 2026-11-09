import type { Gstr1, Gstr3b } from './returns.ts';

// Plain CSV (opens in Excel). A cell that could be read as a formula is prefixed so a spreadsheet never runs it.
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+@]/.test(s) || (/^-/.test(s) && !/^-?\d+(\.\d+)?$/.test(s))) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export const toCsv = (rows: readonly (readonly unknown[])[]): string => rows.map((r) => r.map(csvCell).join(',')).join('\n');

/** Minimal CSV reader: quoted cells, doubled quotes, CRLF. Returns rows of cells. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let q = false;
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (q) {
      if (c === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

export function gstr1Csv(g: Gstr1, period: string): string {
  const out: unknown[][] = [[`GSTR-1 data ${period}`, g.from, g.to], []];
  out.push(['B2B'], ['GSTIN', 'Customer', 'Invoice', 'Date', 'Place of supply', 'Value', 'Rate', 'Taxable', 'IGST', 'CGST', 'SGST']);
  for (const c of g.sections.b2b)
    for (const i of c.invoices) for (const r of i.rows) out.push([c.ctin, c.name, i.number, i.date, i.pos, i.value, r.rate, r.taxable, r.igst, r.cgst, r.sgst]);
  out.push([], ['B2C large'], ['Invoice', 'Date', 'Place of supply', 'Value', 'Rate', 'Taxable', 'IGST']);
  for (const i of g.sections.b2cl) for (const r of i.rows) out.push([i.number, i.date, i.pos, i.value, r.rate, r.taxable, r.igst]);
  out.push([], ['B2C small'], ['Supply', 'Place of supply', 'Rate', 'Taxable', 'IGST', 'CGST', 'SGST']);
  for (const e of g.sections.b2cs) out.push([e.supply, e.pos, e.rate, e.taxable, e.igst, e.cgst, e.sgst]);
  out.push([], ['Credit notes'], ['GSTIN', 'Note', 'Date', 'Invoice', 'Value', 'Rate', 'Taxable', 'IGST', 'CGST', 'SGST']);
  for (const c of g.sections.cdnr)
    for (const n of c.notes) for (const r of n.rows) out.push([c.ctin, n.number, n.date, n.invoiceNumber, n.value, r.rate, r.taxable, r.igst, r.cgst, r.sgst]);
  for (const n of g.sections.cdnur)
    for (const r of n.rows) out.push(['', n.number, n.date, n.invoiceNumber, n.value, r.rate, r.taxable, r.igst, r.cgst, r.sgst]);
  out.push([], ['Exempt, nil-rated and non-GST'], ['Supply', 'Registered', 'Taxable']);
  for (const e of g.sections.exempt) out.push([e.supply, e.registered ? 'yes' : 'no', e.taxable]);
  out.push([], ['HSN summary'], ['HSN', 'UQC', 'Description', 'Rate', 'Quantity', 'Taxable', 'IGST', 'CGST', 'SGST', 'Value']);
  for (const h of g.sections.hsn) out.push([h.hsn, h.uqc, h.description, h.rate, h.qty, h.taxable, h.igst, h.cgst, h.sgst, h.value]);
  out.push([], ['Documents issued'], ['Kind', 'From', 'To', 'Total', 'Cancelled', 'Net']);
  for (const d of g.sections.docs) out.push([d.kind, d.from, d.to, d.total, d.cancelled, d.net]);
  if (g.sections.amendments.length) {
    out.push([], ['Amendments since the last snapshot'], ['Document', 'Kind', 'Change', 'Before', 'After']);
    for (const a of g.sections.amendments) out.push([a.number, a.kind, a.change, a.before, a.after]);
  }
  if (g.warnings.length) out.push([], ['Warnings'], ...g.warnings.map((w) => [w.code, w.message]));
  return toCsv(out);
}
export function gstr3bCsv(g: Gstr3b, period: string): string {
  const row = (label: string, v: { igst: string; cgst: string; sgst: string }, extra: string = ''): unknown[] => [label, extra, v.igst, v.cgst, v.sgst];
  return toCsv([
    [`GSTR-3B figures ${period}`, g.from, g.to],
    ['Section', 'Taxable', 'IGST', 'CGST', 'SGST'],
    row('3.1(a) Outward taxable supplies (net of credit notes)', g.outward, g.outward.taxable),
    ['3.1(c) Exempt, nil-rated and non-GST', g.exempt.taxable, '', '', ''],
    row('3.1(d) Inward supplies under reverse charge', g.reverseCharge, g.reverseCharge.taxable),
    row('4(A) Input credit available', g.itc.eligible),
    row('4(B) Credit reversed (debit notes)', g.itc.reversed),
    row('Input credit blocked / ineligible (not claimed)', g.itc.blocked),
    row('Net input credit', g.itc.net),
    row('Liability (outward + reverse charge)', g.liability),
    row('Payable after credit', g.payable),
    row('Credit carried forward', g.creditCarried),
    [],
    ...g.notes.map((n) => ['Note', n]),
  ]);
}
