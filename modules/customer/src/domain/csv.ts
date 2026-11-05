// Small CSV reader/writer for the customer and village importers. RFC 4180 style: quoted cells, doubled quotes, CRLF or LF.

export const MAX_IMPORT_ROWS = 5000;

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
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
  if (cell !== '' || row.length) {
    row.push(cell);
    if (row.some((x) => x.trim() !== '')) rows.push(row);
  }
  return rows;
}

/** Cells that start with = + - @ get a leading quote so a spreadsheet never runs them as a formula. */
export function csvCell(v: unknown): string {
  let t = String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (/^[=+\-@]/.test(t)) t = `'${t}`;
  return /[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
}
export const toCsv = (rows: unknown[][]): string => rows.map((r) => r.map(csvCell).join(',')).join('\r\n');

/** Turns the rows of a CSV into objects keyed by the header (matched case-insensitively, spaces and underscores ignored). */
export function rowsAsObjects(rows: string[][], columns: readonly string[]): { objects: Record<string, string>[]; missing: string[] } {
  const norm = (s: string): string => s.toLowerCase().replace(/[\s_]+/g, '');
  const header = (rows[0] ?? []).map(norm);
  const index = new Map(columns.map((c) => [c, header.indexOf(norm(c))]));
  const missing = columns.filter((c) => index.get(c) === -1);
  const objects = rows.slice(1).map((r) => Object.fromEntries(columns.map((c) => [c, (r[index.get(c)!] ?? '').trim()])));
  return { objects, missing };
}
