// UC-254/255/256: bulk entry of agronomy knowledge from a spreadsheet saved as CSV. Pure. Every row becomes a DRAFT entry that goes through the same checks as an entry typed on the screen
// (validateEntry) and then through the same sign-off (a reviewer who is not the author); nothing imported is ever approved or shown to anyone until then.
import { DomainError } from '#kernel';

/** The columns of the template, in order. `symptoms` and `ingredients` hold several values separated by a semicolon. */
export const AGRO_CSV_COLUMNS = [
  'kind',
  'crop',
  'nameEn',
  'nameHi',
  'nameMr',
  'stage',
  'season',
  'symptoms',
  'summary',
  'cultural',
  'biological',
  'chemical',
  'ingredients',
  'doseText',
  'source',
  'sourceRef',
] as const;
export const AGRO_CSV_REQUIRED: readonly string[] = ['kind', 'crop', 'nameEn', 'source', 'sourceRef'];
export const AGRO_CSV_TEMPLATE = AGRO_CSV_COLUMNS.join(',') + '\r\n';
export const AGRO_CSV_MAX_ROWS = 500;
export const AGRO_CSV_MAX_CHARS = 1_000_000;

/** Splits CSV text into records of fields. Handles quoted fields with commas, doubled quotes and line breaks inside quotes, CRLF or LF, and a leading byte-order mark. */
export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let i = 0;
  const endField = (): void => {
    row.push(field);
    field = '';
  };
  const endRow = (): void => {
    endField();
    if (row.length > 1 || row[0] !== '') rows.push(row); // a blank line is not a row
    row = [];
  };
  while (i < text.length) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        quoted = false;
      } else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') endField();
    else if (c === '\n') endRow();
    else if (c === '\r') {
      if (text[i + 1] === '\n') i++;
      endRow();
    } else field += c;
    i++;
  }
  if (quoted) throw new DomainError('VALIDATION_FAILED', 'csv: a quoted field is not closed');
  if (field !== '' || row.length > 0) endRow();
  return rows;
}

export interface CsvEntryRow {
  /** The line of the file (the header is line 1), so a person can find the row. */
  line: number;
  body: Record<string, unknown>;
}
const split = (v: string): string[] =>
  v
    .split(';')
    .map((x) => x.trim())
    .filter((x) => x.length > 0);

/** Reads the template file into entry bodies. Unknown or missing required columns and a file that is too big refuse the whole file; an empty cell is left out so the entry check decides. */
export function readKnowledgeCsv(text: string): CsvEntryRow[] {
  if (typeof text !== 'string' || text.trim() === '') throw new DomainError('VALIDATION_FAILED', 'csv: is empty');
  if (text.length > AGRO_CSV_MAX_CHARS) throw new DomainError('VALIDATION_FAILED', `csv: is too large (at most ${AGRO_CSV_MAX_CHARS} characters)`);
  const rows = parseCsv(text);
  const header = (rows[0] ?? []).map((h) => h.trim());
  const unknown = header.filter((h) => !(AGRO_CSV_COLUMNS as readonly string[]).includes(h));
  if (unknown.length) throw new DomainError('VALIDATION_FAILED', `csv: unknown column ${unknown.join(', ')}; use the template`);
  const missing = AGRO_CSV_REQUIRED.filter((h) => !header.includes(h));
  if (missing.length) throw new DomainError('VALIDATION_FAILED', `csv: missing column ${missing.join(', ')}; use the template`);
  if (new Set(header).size !== header.length) throw new DomainError('VALIDATION_FAILED', 'csv: a column appears twice');
  if (rows.length - 1 > AGRO_CSV_MAX_ROWS) throw new DomainError('VALIDATION_FAILED', `csv: at most ${AGRO_CSV_MAX_ROWS} rows in one file`);
  if (rows.length < 2) throw new DomainError('VALIDATION_FAILED', 'csv: has a header but no rows');
  const out: CsvEntryRow[] = [];
  rows.slice(1).forEach((cells, k) => {
    const body: Record<string, unknown> = {};
    header.forEach((h, j) => {
      const raw = (cells[j] ?? '').trim();
      if (raw === '') return;
      body[h] = h === 'symptoms' || h === 'ingredients' ? split(raw) : raw;
    });
    out.push({ line: k + 2, body });
  });
  return out;
}
