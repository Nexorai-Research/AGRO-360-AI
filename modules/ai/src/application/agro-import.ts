// UC-254/255/256: the CSV import of agronomy knowledge. All or nothing: a file with one bad row imports nothing and says which lines are wrong, so a half-loaded knowledge base never exists.
// Imported rows are DRAFT entries by the person who imports (the author); someone else must still approve each one.
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { validateEntry } from '../domain/agro.ts';
import { readKnowledgeCsv } from '../domain/agro-import.ts';
import { createEntry } from './agro.ts';

export interface ImportRowResult {
  line: number;
  ok: boolean;
  /** What is wrong, as the entry check words it (field and message); empty when the row is fine. */
  errors: { field: string; message: string }[];
  name: string;
  crop: string;
}
export interface ImportResult {
  dryRun: boolean;
  rows: ImportRowResult[];
  valid: number;
  invalid: number;
  /** Ids of the DRAFT entries made; empty for a dry run or when any row was wrong. */
  created: string[];
}
const key = (kind: unknown, crop: unknown, name: unknown): string =>
  `${String(kind)}|${String(crop).trim().toLowerCase()}|${String(name).trim().toLowerCase()}`;

/** Checks every row (and repeats, and entries that already exist) and, unless it is a dry run and every row is fine, creates them all as DRAFTs. */
export async function importKnowledge(tx: Tx, csv: unknown, dryRun: boolean): Promise<ImportResult> {
  if (typeof csv !== 'string') throw new DomainError('VALIDATION_FAILED', 'csv: is required (the text of the file)');
  const parsed = readKnowledgeCsv(csv);
  const existing = new Set(
    (await tx.query<{ kind: string; crop: string; name_en: string }>(`SELECT kind, crop, name_en FROM ai.agro_knowledge WHERE status <> 'RETIRED'`)).rows.map(
      (r) => key(r.kind, r.crop, r.name_en),
    ),
  );
  const seen = new Set<string>();
  const rows: ImportRowResult[] = parsed.map((p) => {
    const v = validateEntry(p.body);
    const errors = v.ok ? [] : [...v.errors];
    const k = key(p.body.kind, p.body.crop, p.body.nameEn);
    if (errors.length === 0) {
      if (existing.has(k)) errors.push({ field: 'nameEn', message: 'an entry with this kind, crop and name already exists' });
      else if (seen.has(k)) errors.push({ field: 'nameEn', message: 'this kind, crop and name appear twice in the file' });
    }
    seen.add(k);
    return { line: p.line, ok: errors.length === 0, errors, name: String(p.body.nameEn ?? ''), crop: String(p.body.crop ?? '') };
  });
  const invalid = rows.filter((r) => !r.ok).length;
  const created: string[] = [];
  if (!dryRun && invalid === 0) for (const p of parsed) created.push((await createEntry(tx, p.body)).id);
  return { dryRun, rows, valid: rows.length - invalid, invalid, created };
}
