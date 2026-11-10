// M13 report export (UC-235). CSV is built here and XLSX in xlsx.ts (no library needed); PDF needs a library that is still an open decision (M07-OD-09), so it is refused, not faked.
export interface ExportColumn {
  key: string;
  label: string;
}
export type Cell = string | number | boolean | null | undefined;
export type ExportFormat = 'csv' | 'xlsx';

const BOM = String.fromCharCode(0xfeff); // written as a code so no invisible character sits in the source
export const MAX_EXPORT_ROWS = 50_000;
export const MAX_EXPORT_COLUMNS = 60;

/** A cell that starts with = + - @ tab or CR can run as a formula when opened in Excel (CSV injection). Prefix it with an apostrophe so it stays text. */
const guard = (s: string): string => (/^[=+\-@\t\r]/.test(s) ? `'${s}` : s);

export function csvCell(v: Cell): string {
  if (v === null || v === undefined) return '';
  // numbers are never guarded: a negative amount must stay a number
  const s = typeof v === 'number' || typeof v === 'boolean' ? String(v) : guard(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** CSV with a UTF-8 byte-order mark so Excel opens Hindi and Marathi text correctly, and CRLF line ends. */
export function toCsv(columns: readonly ExportColumn[], rows: readonly Record<string, Cell>[]): string {
  if (columns.length === 0 || columns.length > MAX_EXPORT_COLUMNS) throw new RangeError(`columns must be 1..${MAX_EXPORT_COLUMNS}`);
  if (rows.length > MAX_EXPORT_ROWS) throw new RangeError(`rows must be at most ${MAX_EXPORT_ROWS}; use a narrower filter`);
  const head = columns.map((c) => csvCell(c.label)).join(',');
  const body = rows.map((r) => columns.map((c) => csvCell(r[c.key])).join(','));
  return `${BOM}${[head, ...body].join('\r\n')}\r\n`;
}
