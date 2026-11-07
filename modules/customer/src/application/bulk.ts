import {
  DomainError,
  GST_STATE_MESSAGE,
  MOBILE_MESSAGE,
  add,
  dec,
  gstinChecksumOk,
  isGstStateCode,
  isRepeatedDigits,
  normalizeMobile,
  toFixed,
  uuidv7,
} from '#kernel';
import type { Tx } from '#kernel';
import { MAX_IMPORT_ROWS, csvCell, parseCsv, rowsAsObjects, toCsv } from '../domain/csv.ts';
import { IMPORT_COLUMNS, parseImportBody, parseImportCommit } from '../domain/privacy.ts';
import { fieldError, notFound, assertId, audit, today } from './common.ts';
import { createCustomer } from './customers.ts';

// UC-153 bulk customer import: upload -> validation preview (row and column errors, duplicates reported not imported) -> commit all-or-nothing or row-wise. A column `openingDue` brings the
// customer's opening outstanding; `OpeningDues.post` (implemented by M09, passed in) books it to the right ledger. M08 itself never posts a journal.

export interface OpeningDues {
  /** Books `amount` owed by the customer as on `asOnDate` at `branchId` (receivable + ledger). Returns the receivable id. */
  post(tx: Tx, p: { customerId: string; branchId: string; amount: string; asOnDate: string }): Promise<string>;
}
export interface RowError {
  column: string;
  message: string;
}
export interface ImportSummary {
  jobId: string;
  filename: string | null;
  status: 'VALIDATED' | 'COMMITTED';
  totalRows: number;
  validRows: number;
  duplicateRows: number;
  errorRows: number;
  openingTotal: string;
  asOnDate: string | null;
  errors: { row: number; column: string; message: string }[];
  duplicates: { row: number; message: string }[];
  result: { mode: string; created: number; skipped: number; failed: number; openingPosted: string } | null;
}
const FIELD_RE: Record<string, RegExp> = {
  mobile: /^[6-9][0-9]{9}$/,
  altMobile: /^[6-9][0-9]{9}$/,
  pin: /^[0-9]{6}$/,
  stateCode: /^[0-9]{2}$/,
  gstin: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/,
};

export const importTemplateCsv = (): string =>
  toCsv([[...IMPORT_COLUMNS], ['Ramesh Patil', '9822012345', '', 'Wadgaon', 'Haveli', 'Pune', '27', '411001', 'Small Farmer', 'mr', '', '12500.00']]);

/** Validates every row against the real rules; nothing is created. */
export async function validateCustomerImport(tx: Tx, body: unknown, defaultBranchId: string | null): Promise<ImportSummary> {
  const i = parseImportBody(body);
  const { objects, missing } = rowsAsObjects(parseCsv(i.csv), IMPORT_COLUMNS);
  const need = missing.filter(
    (c) => !['altMobile', 'taluka', 'district', 'stateCode', 'pin', 'category', 'language', 'gstin', 'openingDue', 'village'].includes(c),
  );
  if (need.length) throw fieldError('csv', `the column "${need[0]}" is missing`);
  if (objects.length === 0) throw fieldError('csv', 'has no rows');
  if (objects.length > MAX_IMPORT_ROWS) throw fieldError('csv', `at most ${MAX_IMPORT_ROWS} rows per file`);
  const categories = new Map(
    (await tx.query<{ id: string; name_key: string }>(`SELECT id, name_key FROM customer.category WHERE status = 'ACTIVE'`)).rows.map((c) => [
      c.name_key,
      c.id,
    ]),
  );
  const branch = i.branchId ?? defaultBranchId;
  const asOn = i.asOnDate ?? (await today(tx));
  const jobId = uuidv7();
  const seenMobile = new Map<string, number>();
  const rows: { no: number; data: Record<string, unknown>; errors: RowError[]; outcome: 'CREATE' | 'DUPLICATE' | 'ERROR'; dup?: string }[] = [];
  let opening = 0n;
  for (const [n, row] of objects.entries()) {
    const o = row as Record<(typeof IMPORT_COLUMNS)[number], string>;
    const no = n + 2;
    const errors: RowError[] = [];
    const data: Record<string, unknown> = {};
    if (o.name.length < 2 || o.name.length > 120) errors.push({ column: 'name', message: 'must be 2-120 characters' });
    else data.name = o.name;
    for (const c of ['mobile', 'altMobile', 'pin', 'stateCode', 'gstin'] as const) {
      const v = c === 'gstin' ? o[c]!.toUpperCase() : c === 'mobile' || c === 'altMobile' ? normalizeMobile(o[c]!.trim()) : o[c]!;
      if (v === '') continue;
      if (
        !FIELD_RE[c]!.test(v) ||
        (c === 'mobile' || c === 'altMobile' ? isRepeatedDigits(v) : false) ||
        (c === 'stateCode' && !isGstStateCode(v)) ||
        (c === 'gstin' && !gstinChecksumOk(v))
      )
        errors.push({
          column: c,
          message: c === 'gstin' ? 'is not a valid GSTIN' : c === 'pin' ? 'must be 6 digits' : c === 'stateCode' ? GST_STATE_MESSAGE : MOBILE_MESSAGE,
        });
      else data[c] = v;
    }
    if (!o.mobile) errors.push({ column: 'mobile', message: 'is required' });
    for (const c of ['village', 'taluka', 'district'] as const) if (o[c]) data[c] = o[c]!.slice(0, 80);
    if (o.category) {
      const id = categories.get(o.category.trim().toLowerCase().replace(/\s+/g, ' '));
      if (!id) errors.push({ column: 'category', message: `"${o.category}" is not a category of this franchise` });
      else data.categoryId = id;
    }
    if (o.language) {
      if (!['en', 'hi', 'mr'].includes(o.language)) errors.push({ column: 'language', message: 'must be en, hi or mr' });
      else data.language = o.language;
    }
    if (data.gstin && data.stateCode && (data.gstin as string).slice(0, 2) !== data.stateCode)
      errors.push({ column: 'gstin', message: 'the first two digits must match the state code' });
    // 0 (or 0.00) in the optional openingDue column means "nothing owed" and is treated like a blank cell
    if (o.openingDue && !/^0+(\.0+)?$/.test(o.openingDue)) {
      if (!/^\d{1,12}(\.\d{1,2})?$/.test(o.openingDue) || dec(o.openingDue) <= 0n)
        errors.push({ column: 'openingDue', message: 'must be an amount greater than 0, e.g. 12500.00' });
      else if (!branch) errors.push({ column: 'openingDue', message: 'needs a branch: send branchId with the file' });
      else data.openingDue = o.openingDue;
    }
    let outcome: 'CREATE' | 'DUPLICATE' | 'ERROR' = errors.length ? 'ERROR' : 'CREATE';
    let dup: string | undefined;
    if (!errors.length && data.mobile) {
      const first = seenMobile.get(data.mobile as string);
      if (first !== undefined) {
        outcome = 'DUPLICATE';
        dup = `the same mobile as row ${first}`;
      } else {
        seenMobile.set(data.mobile as string, no);
        const ex = (
          await tx.query<{ code: string; name: string }>(
            `SELECT code, name FROM customer.customer WHERE mobile = $1 AND status IN ('ACTIVE','INACTIVE') LIMIT 1`,
            [data.mobile],
          )
        ).rows[0];
        if (ex) {
          outcome = 'DUPLICATE';
          dup = `already exists as ${ex.code} ${ex.name}`;
        }
      }
    }
    if (outcome === 'CREATE' && data.openingDue) opening += dec(data.openingDue as string);
    rows.push({ no, data, errors, outcome, ...(dup ? { dup } : {}) });
  }
  const count = (k: string): number => rows.filter((r) => r.outcome === k).length;
  await tx.query(
    `INSERT INTO customer.import_job (tenant_id, id, filename, branch_id, as_on_date, total_rows, valid_rows, duplicate_rows, error_rows, opening_total, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4::date,$5,$6,$7,$8,$9,$10)`,
    [jobId, i.filename, branch, asOn, rows.length, count('CREATE'), count('DUPLICATE'), count('ERROR'), toFixed(opening, 4), tx.ctx.actorId],
  );
  for (let k = 0; k < rows.length; k += 500) {
    const chunk = rows.slice(k, k + 500);
    await tx.query(
      `INSERT INTO customer.import_row (tenant_id, job_id, row_no, data, errors, outcome)
       SELECT shared.current_tenant(), $1, r.no, r.data, r.errors, r.outcome FROM unnest($2::int[], $3::jsonb[], $4::jsonb[], $5::text[]) AS r(no, data, errors, outcome)`,
      [
        jobId,
        chunk.map((c) => c.no),
        chunk.map((c) => JSON.stringify({ ...c.data, ...(c.dup ? { _duplicate: c.dup } : {}) })),
        chunk.map((c) => JSON.stringify(c.errors)),
        chunk.map((c) => c.outcome),
      ],
    );
  }
  await audit(tx, 'customer.import.validate', 'customer.import_job', jobId, { rows: rows.length });
  return importSummary(tx, jobId);
}
export async function importSummary(tx: Tx, jobId: string): Promise<ImportSummary> {
  assertId(jobId, 'import');
  const j = (
    await tx.query(
      `SELECT id, filename, status, total_rows, valid_rows, duplicate_rows, error_rows, opening_total, to_char(as_on_date,'YYYY-MM-DD') AS as_on, result FROM customer.import_job WHERE id = $1`,
      [jobId],
    )
  ).rows[0];
  if (!j) throw notFound('import');
  const e = await tx.query(`SELECT row_no, errors FROM customer.import_row WHERE job_id = $1 AND jsonb_array_length(errors) > 0 ORDER BY row_no LIMIT 200`, [
    jobId,
  ]);
  const d = await tx.query(
    `SELECT row_no, data->>'_duplicate' AS message FROM customer.import_row WHERE job_id = $1 AND outcome = 'DUPLICATE' ORDER BY row_no LIMIT 200`,
    [jobId],
  );
  return {
    jobId,
    filename: j.filename,
    status: j.status,
    totalRows: j.total_rows,
    validRows: j.valid_rows,
    duplicateRows: j.duplicate_rows,
    errorRows: j.error_rows,
    openingTotal: String(j.opening_total),
    asOnDate: j.as_on,
    errors: e.rows.flatMap((r) => (r.errors as RowError[]).map((x) => ({ row: r.row_no as number, column: x.column, message: x.message }))),
    duplicates: d.rows.map((r) => ({ row: r.row_no as number, message: r.message as string })),
    result: j.result,
  };
}
/**
 * Commit. ALL_OR_NOTHING refuses when any row is an error (duplicates are skipped either way: reported, not imported); ROW_WISE imports the good rows and reports the rest.
 * Each customer and its opening due are created in the same transaction as the commit.
 */
export async function commitCustomerImport(tx: Tx, jobId: string, body: unknown, deps: OpeningDues): Promise<ImportSummary> {
  assertId(jobId, 'import');
  const { mode } = parseImportCommit(body);
  const job = (
    await tx.query(`SELECT status, error_rows, branch_id, to_char(as_on_date,'YYYY-MM-DD') AS as_on FROM customer.import_job WHERE id = $1 FOR UPDATE`, [jobId])
  ).rows[0];
  if (!job) throw notFound('import');
  if (job.status !== 'VALIDATED') throw new DomainError('INVALID_TRANSITION', 'this import has already been committed');
  if (mode === 'ALL_OR_NOTHING' && job.error_rows > 0)
    throw new DomainError('IMPORT_HAS_ERRORS', `${job.error_rows} row(s) have errors: fix the file, or commit row by row`);
  const rows = (await tx.query(`SELECT row_no, data FROM customer.import_row WHERE job_id = $1 AND outcome = 'CREATE' ORDER BY row_no`, [jobId])).rows;
  let created = 0;
  let failed = 0;
  let opening = 0n;
  for (const r of rows) {
    const data = r.data as Record<string, unknown>;
    const { openingDue, _duplicate: _d, ...fields } = data;
    try {
      await tx.query('SAVEPOINT import_row');
      const c = await createCustomer(tx, { ...fields, confirmDuplicate: true });
      if (openingDue) {
        await deps.post(tx, { customerId: c.id, branchId: job.branch_id as string, amount: openingDue as string, asOnDate: job.as_on as string });
        opening = add(opening, dec(openingDue as string));
      }
      await tx.query('RELEASE SAVEPOINT import_row');
      await tx.query(`UPDATE customer.import_row SET outcome = 'CREATED', customer_id = $3 WHERE job_id = $1 AND row_no = $2`, [jobId, r.row_no, c.id]);
      created++;
    } catch (e) {
      await tx.query('ROLLBACK TO SAVEPOINT import_row');
      if (!(e instanceof DomainError) || mode === 'ALL_OR_NOTHING') throw e;
      failed++;
      await tx.query(`UPDATE customer.import_row SET outcome = 'FAILED', errors = $3::jsonb WHERE job_id = $1 AND row_no = $2`, [
        jobId,
        r.row_no,
        JSON.stringify([{ column: 'row', message: e.message.replace(/^[A-Z_]+: /, '') }]),
      ]);
    }
  }
  const skipped = Number(
    (await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM customer.import_row WHERE job_id = $1 AND outcome IN ('DUPLICATE','ERROR')`, [jobId]))
      .rows[0]!.n,
  );
  await tx.query(`UPDATE customer.import_job SET status = 'COMMITTED', mode = $2, committed_at = now(), result = $3::jsonb WHERE id = $1`, [
    jobId,
    mode,
    JSON.stringify({ mode, created, skipped, failed, openingPosted: toFixed(opening, 4) }),
  ]);
  await audit(tx, 'customer.import.commit', 'customer.import_job', jobId, { created, skipped, failed });
  return importSummary(tx, jobId);
}
/** Error report CSV: one line per row that was not created, with the reason. */
export async function importReportCsv(tx: Tx, jobId: string): Promise<string> {
  assertId(jobId, 'import');
  if (!(await tx.query(`SELECT 1 FROM customer.import_job WHERE id = $1`, [jobId])).rowCount) throw notFound('import');
  const r = await tx.query(
    `SELECT row_no, outcome, errors, data->>'_duplicate' AS dup FROM customer.import_row WHERE job_id = $1 AND outcome IN ('DUPLICATE','ERROR','FAILED') ORDER BY row_no`,
    [jobId],
  );
  return [
    'row,outcome,column,message',
    ...r.rows.flatMap((x) =>
      x.outcome === 'DUPLICATE'
        ? [`${x.row_no},DUPLICATE,mobile,${csvCell(x.dup)}`]
        : (x.errors as RowError[]).map((e) => `${x.row_no},${x.outcome},${e.column},${csvCell(e.message)}`),
    ),
  ].join('\r\n');
}
export async function listCustomerImports(
  tx: Tx,
  limit = 50,
): Promise<
  {
    id: string;
    filename: string | null;
    status: string;
    totalRows: number;
    errorRows: number;
    duplicateRows: number;
    openingTotal: string;
    result: unknown;
    createdAt: string;
  }[]
> {
  const r = await tx.query(
    `SELECT id, filename, status, total_rows, error_rows, duplicate_rows, opening_total, result, created_at FROM customer.import_job ORDER BY created_at DESC, id DESC LIMIT $1`,
    [Math.min(Math.max(limit, 1), 200)],
  );
  return r.rows.map((x) => ({
    id: x.id,
    filename: x.filename,
    status: x.status,
    totalRows: x.total_rows,
    errorRows: x.error_rows,
    duplicateRows: x.duplicate_rows,
    openingTotal: String(x.opening_total),
    result: x.result,
    createdAt: new Date(x.created_at).toISOString(),
  }));
}
