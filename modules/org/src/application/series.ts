import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { DOC_ABBREVIATION, DOC_TYPES, GST_DOC_TYPES, GST_NUMBER_MAX, parseSeries, seriesNumber } from '../domain/org.ts';
import type { DocType } from '../domain/org.ts';
import { assertInScope, audit, emit } from './common.ts';

/**
 * SeriesAllocator (M03, UC-042). Allocates the next document number inside the caller's transaction.
 * The UPDATE takes a row lock, so numbers are gapless: a rolled-back transaction never consumes a number (ADR-A9 design; the tax-advisor review of A9 is pending).
 * GST invoice-type numbers are refused (and the allocation rolled back with the caller's transaction) if they would exceed 16 characters.
 */
export async function allocateNumber(tx: Tx, p: { branchId: string; docType: string; fy: string }): Promise<string> {
  const r = await tx.query<{ prefix: string; padding: number; n: string }>(
    `UPDATE org.document_series SET next_no = next_no + 1, updated_at = now()
      WHERE tenant_id = shared.current_tenant() AND branch_id = $1 AND doc_type = $2 AND fy = $3
      RETURNING prefix, padding, (next_no - 1)::text AS n`,
    [p.branchId, p.docType, p.fy],
  );
  const row = r.rows[0];
  if (!row) throw new DomainError('SERIES_NOT_CONFIGURED', `no ${p.docType} series for branch ${p.branchId} and FY ${p.fy}`);
  const number = seriesNumber(row.prefix, row.n, row.padding);
  if (GST_DOC_TYPES.includes(p.docType) && number.length > GST_NUMBER_MAX)
    throw new DomainError(
      'SERIES_EXHAUSTED',
      `the next ${p.docType} number would exceed ${GST_NUMBER_MAX} characters; configure a shorter prefix or a new series`,
    );
  return number;
}

/** Indian-style financial year label (April-March), e.g. 2026-04-01 -> "2026-27". Kept for callers that predate M03's financial-year table; prefer financialYearLabelFor. */
export function fyLabel(isoDate: string): string {
  const y = Number(isoDate.slice(0, 4));
  const m = Number(isoDate.slice(5, 7));
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
}

export interface SeriesView {
  id: string;
  branchId: string;
  docType: string;
  fy: string;
  prefix: string;
  padding: number;
  nextNumber: number;
  issued: number;
  nextExample: string;
  version: number;
}

export async function listSeries(tx: Tx, f: { branchId?: string; fy?: string; scope?: readonly string[] }): Promise<SeriesView[]> {
  const where: string[] = [];
  const p: unknown[] = [];
  if (f.branchId) {
    p.push(f.branchId);
    where.push(`branch_id = $${p.length}`);
  }
  if (f.fy) {
    p.push(f.fy);
    where.push(`fy = $${p.length}`);
  }
  if (f.scope && f.scope.length > 0) {
    p.push([...f.scope]);
    where.push(`branch_id = ANY($${p.length}::uuid[])`);
  }
  const r = await tx.query(
    `SELECT id, branch_id, doc_type, fy, prefix, padding, next_no::text AS next_no, version FROM org.document_series
      ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY fy DESC, branch_id, doc_type LIMIT 1000`,
    p,
  );
  return r.rows.map((x) => ({
    id: x.id,
    branchId: x.branch_id,
    docType: x.doc_type,
    fy: x.fy,
    prefix: x.prefix,
    padding: x.padding,
    nextNumber: Number(x.next_no),
    issued: Number(x.next_no) - 1,
    nextExample: seriesNumber(x.prefix, x.next_no, x.padding),
    version: x.version,
  }));
}

/** Default prefix: <doc abbreviation><branch ordinal>/<year start yy>/ - at most 10 characters for any branch up to 999, so GST numbers stay within 16. */
export const defaultPrefix = (docType: DocType, branchSeq: number, fy: string): string => `${DOC_ABBREVIATION[docType]}${branchSeq}/${fy.slice(2, 4)}/`;

async function insertDefaults(tx: Tx, branches: { id: string; seq: number }[], fys: string[]): Promise<void> {
  for (const b of branches)
    for (const fy of fys)
      for (const docType of DOC_TYPES)
        await tx.query(
          `INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix, padding) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, 6)
             ON CONFLICT DO NOTHING`,
          [uuidv7(), b.id, docType, fy, defaultPrefix(docType, b.seq, fy)],
        );
}
/** New financial year: every active branch gets a series per document type (UC-038 "each branch has its own number series"). */
export async function ensureSeriesForFy(tx: Tx, fy: string): Promise<void> {
  const b = await tx.query<{ id: string; seq: number }>(`SELECT id, seq FROM org.branch WHERE status = 'ACTIVE'`);
  await insertDefaults(tx, b.rows, [fy]);
}
/** New (or reactivated) branch: a series per document type for every financial year that is not locked. */
export async function ensureSeriesForBranch(tx: Tx, branchId: string): Promise<void> {
  const b = await tx.query<{ id: string; seq: number }>(`SELECT id, seq FROM org.branch WHERE id = $1`, [branchId]);
  const fys = await tx.query<{ label: string }>(`SELECT label FROM org.financial_year WHERE status = 'OPEN'`);
  await insertDefaults(
    tx,
    b.rows,
    fys.rows.map((x) => x.label),
  );
}

/**
 * UC-042 configure a series. PROPOSED (M03-OD-09): once a number has been issued from a series, its prefix, padding and counter are frozen - changing them
 * mid-year would put two formats into one gapless sequence. Before the first number is issued the franchise may set any prefix and starting number
 * (for example to continue a sequence from a previous system).
 */
export async function configureSeries(tx: Tx, body: unknown, scope?: readonly string[]): Promise<SeriesView> {
  const input = parseSeries(body);
  assertInScope(scope, input.branchId);
  const br = await tx.query(`SELECT 1 FROM org.branch WHERE id = $1`, [input.branchId]);
  if (!br.rowCount) throw new DomainError('NOT_FOUND', 'branch not found');
  const fy = await tx.query<{ status: string }>(`SELECT status FROM org.financial_year WHERE label = $1`, [input.fy]);
  if (!fy.rows[0])
    throw new DomainError('VALIDATION_FAILED', `fy: ${input.fy} is not a configured financial year`, {
      errors: [{ field: 'fy', message: 'is not a configured financial year' }],
    });
  if (fy.rows[0].status === 'LOCKED') throw new DomainError('INVALID_STATE', 'the financial year is locked');
  const cur = await tx.query<{ id: string; next_no: string; prefix: string; padding: number }>(
    `SELECT id, next_no::text AS next_no, prefix, padding FROM org.document_series WHERE branch_id = $1 AND doc_type = $2 AND fy = $3 FOR UPDATE`,
    [input.branchId, input.docType, input.fy],
  );
  let id: string;
  await tx.query('SAVEPOINT series_cfg');
  try {
    if (!cur.rows[0]) {
      id = uuidv7();
      await tx.query(
        `INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix, padding, next_no) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
        [id, input.branchId, input.docType, input.fy, input.prefix, input.padding, input.nextNumber ?? 1],
      );
    } else {
      id = cur.rows[0].id;
      const issued = Number(cur.rows[0].next_no) > 1;
      const same =
        cur.rows[0].prefix === input.prefix &&
        cur.rows[0].padding === input.padding &&
        (input.nextNumber === null || input.nextNumber === Number(cur.rows[0].next_no));
      if (issued && !same)
        throw new DomainError('SERIES_LOCKED', 'numbers have already been issued from this series; its prefix, padding and counter can no longer change');
      if (!same)
        await tx.query(`UPDATE org.document_series SET prefix = $2, padding = $3, next_no = $4, version = version + 1, updated_at = now() WHERE id = $1`, [
          id,
          input.prefix,
          input.padding,
          input.nextNumber ?? Number(cur.rows[0].next_no),
        ]);
    }
    await tx.query('RELEASE SAVEPOINT series_cfg');
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT series_cfg');
    if ((e as { code?: string }).code === '23505')
      throw new DomainError('DUPLICATE', 'another series of this document type already uses that prefix for the year (numbers must be unique per year)', {
        field: 'prefix',
      });
    throw e;
  }
  await audit(tx, 'org.series.configure', 'org.document_series', id, {
    branchId: input.branchId,
    docType: input.docType,
    fy: input.fy,
    prefix: input.prefix,
    padding: input.padding,
  });
  await emit(tx, 'org.document_series', id, 'SeriesConfigured', { seriesId: id, branchId: input.branchId, docType: input.docType, fy: input.fy });
  return (await listSeries(tx, { branchId: input.branchId, fy: input.fy })).find((s) => s.id === id)!;
}
