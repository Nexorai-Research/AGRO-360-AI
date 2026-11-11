import { DomainError, dec, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { listTaxRates } from '#org';
import {
  IMPORT_COLUMNS,
  MAX_EXPORT_ROWS,
  MAX_IMPORT_ROWS,
  Reader,
  csvUnguard,
  parseCsv,
  parseProductCreate,
  parseProductPatch,
  toCsv,
} from '../domain/catalogue.ts';
import type { ImportColumn } from '../domain/catalogue.ts';
import { XlsxError, xlsxToGrid } from '../domain/xlsx-read.ts';
import { businessToday, fieldError, notFound } from './common.ts';
import type { Access, CatalogueDeps } from './common.ts';
import { setTaxMapping, writeBarcode } from './parts.ts';
import { createProduct, listAllProducts, updateProduct } from './products.ts';
import type { ProductFilter, ProductView } from './products.ts';
import { loadSku } from './sku-core.ts';

// UC-061 bulk import (validate -> preview with row/column errors -> commit all-or-nothing or row-wise) and UC-062 export in the SAME column layout.
// CSV or XLSX (read by a small built-in reader, no library). Blank cells mean "leave unchanged" for existing products.

type Cells = Partial<Record<ImportColumn, string>>;
export interface RowError {
  column: string;
  message: string;
}
type Stored =
  | { kind: 'CREATE'; body: Record<string, unknown> }
  | { kind: 'UPDATE'; skuId: string; patch: Record<string, unknown>; tax?: { hsnCode?: string | null; taxCode?: string | null }; barcode?: string }
  | { kind: 'UNCHANGED' };
export interface ImportSummary {
  jobId: string;
  filename: string | null;
  status: 'VALIDATED' | 'COMMITTED';
  totalRows: number;
  createRows: number;
  updateRows: number;
  unchangedRows: number;
  errorRows: number;
  errors: { row: number; column: string; message: string }[];
  errorsTruncated: boolean;
  result?: ImportResult | null;
}
export interface ImportResult {
  mode: 'ALL_OR_NOTHING' | 'ROW_WISE';
  created: number;
  updated: number;
  unchanged: number;
  failed: number;
}

const FIELD_TO_COLUMN: Record<string, ImportColumn> = {
  code: 'code',
  name: 'name',
  localName: 'localName',
  categoryId: 'category',
  brandId: 'brand',
  baseUomId: 'baseUnit',
  packSize: 'packSize',
  packUomId: 'packUnit',
  hsnCode: 'hsnCode',
  taxCode: 'taxCode',
  mrp: 'mrp',
  sellingPrice: 'sellingPrice',
  purchasePrice: 'purchasePrice',
  reorderLevel: 'reorderLevel',
  batchTracked: 'batchTracked',
  expiryTracked: 'expiryTracked',
  shelfLifeMonths: 'shelfLifeMonths',
  regulatedType: 'regulatedType',
  barcode: 'barcode',
};
function errorsOf(e: unknown): RowError[] {
  if (e instanceof DomainError) {
    const list = e.details?.errors;
    if (Array.isArray(list))
      return (list as { field: string; message: string }[]).map((x) => ({
        column: FIELD_TO_COLUMN[x.field.replace(/^price\./, '')] ?? x.field,
        message: x.message,
      }));
    return [{ column: '', message: e.message.replace(`${e.code}: `, '') }];
  }
  throw e;
}

/** Template (UC-061 step 1) - the header every import and export uses, with one example row. */
export function importTemplateCsv(): string {
  return toCsv([
    [...IMPORT_COLUMNS],
    ['', 'Example NPK 10:26:26 50 kg', '', 'Fertilizers > Complex', '', 'BAG', '', '', '', '', '1350', '1300', '', '10', 'true', 'false', '', '', ''],
  ]);
}

const parseBool = (v: string): boolean | undefined => (/^(true|yes|y|1)$/i.test(v) ? true : /^(false|no|n|0)$/i.test(v) ? false : undefined);

interface Lookups {
  catByPath: Map<string, string>;
  catByName: Map<string, string[]>;
  catDefault: Map<string, { regulated: string }>;
  brands: Map<string, string[]>;
  uoms: Map<string, string>;
  skus: Map<string, ProductView>;
  barcodes: Map<string, string>;
  catPathById: Map<string, string>;
  taxCodes: Set<string>;
}
async function lookups(tx: Tx, access: Access): Promise<Lookups> {
  const cats = (
    await tx.query<{ id: string; parent_id: string | null; name: string; regulated_type: string }>(
      `SELECT id, parent_id, name, regulated_type FROM catalogue.category WHERE status = 'ACTIVE'`,
    )
  ).rows;
  const byId = new Map(cats.map((c) => [c.id, c]));
  const pathOf = (id: string): string => {
    const c = byId.get(id)!;
    return c.parent_id && byId.has(c.parent_id) ? `${pathOf(c.parent_id)} > ${c.name}` : c.name;
  };
  const catByPath = new Map<string, string>();
  const catByName = new Map<string, string[]>();
  const catPathById = new Map<string, string>();
  const catDefault = new Map<string, { regulated: string }>();
  for (const c of cats) {
    const p = pathOf(c.id);
    catPathById.set(c.id, p);
    catByPath.set(p.toLowerCase(), c.id);
    catByName.set(c.name.toLowerCase(), [...(catByName.get(c.name.toLowerCase()) ?? []), c.id]);
    catDefault.set(c.id, { regulated: c.regulated_type });
  }
  const brands = new Map<string, string[]>();
  for (const b of (await tx.query<{ id: string; name: string }>(`SELECT id, name FROM catalogue.brand WHERE status = 'ACTIVE'`)).rows)
    brands.set(b.name.toLowerCase(), [...(brands.get(b.name.toLowerCase()) ?? []), b.id]);
  const uoms = new Map(
    (await tx.query<{ id: string; code: string }>(`SELECT id, code FROM catalogue.uom WHERE active`)).rows.map((u) => [u.code.toLowerCase(), u.id]),
  );
  const skus = new Map((await listAllProducts(tx, { status: 'ALL' }, access, 1_000_000)).map((p) => [p.code.toLowerCase(), p]));
  const barcodes = new Map(
    (
      await tx.query<{ barcode: string; code: string }>(
        `SELECT b.barcode, s.code FROM catalogue.sku_barcode b JOIN catalogue.sku s ON s.tenant_id = b.tenant_id AND s.id = b.sku_id`,
      )
    ).rows.map((b) => [b.barcode, b.code]),
  );
  const taxCodes = new Set((await listTaxRates(tx)).current.map((t) => t.code));
  return { catByPath, catByName, catDefault, brands, uoms, skus, barcodes, catPathById, taxCodes };
}

function resolveRow(cells: Cells, L: Lookups, access: Access, confirmUnknownHsn: boolean): { stored: Stored; errors: RowError[]; key: string | null } {
  const errors: RowError[] = [];
  const bad = (column: string, message: string): void => void errors.push({ column, message });
  const v = (c: ImportColumn): string | undefined => {
    const x = cells[c];
    return x === undefined || x.trim() === '' ? undefined : csvUnguard(x.trim());
  };

  const code = v('code');
  const existing = code ? L.skus.get(code.toLowerCase()) : undefined;
  let categoryId: string | undefined;
  const catCell = v('category');
  if (catCell) {
    categoryId = L.catByPath.get(catCell.toLowerCase());
    if (!categoryId) {
      const byName = L.catByName.get(catCell.toLowerCase()) ?? [];
      if (byName.length === 1) categoryId = byName[0];
      else if (byName.length > 1) bad('category', `"${catCell}" is ambiguous; write the full path, e.g. Crop Protection > Insecticides`);
      else bad('category', `category "${catCell}" not found (write it as Parent > Child)`);
    }
  }
  let brandId: string | undefined;
  const brandCell = v('brand');
  if (brandCell) {
    const b = L.brands.get(brandCell.toLowerCase()) ?? [];
    if (b.length === 1) brandId = b[0];
    else bad('brand', b.length > 1 ? `brand "${brandCell}" is ambiguous` : `brand "${brandCell}" not found (create it under Brands first)`);
  }
  const unit = (col: 'baseUnit' | 'packUnit'): string | undefined => {
    const c = v(col);
    if (!c) return undefined;
    const id = L.uoms.get(c.toLowerCase());
    if (!id) bad(col, `unit "${c}" not found`);
    return id;
  };
  const baseUomId = unit('baseUnit');
  const packUomId = unit('packUnit');
  const bool = (col: 'batchTracked' | 'expiryTracked'): boolean | undefined => {
    const c = v(col);
    if (c === undefined) return undefined;
    const b = parseBool(c);
    if (b === undefined) bad(col, 'must be true or false');
    return b;
  };
  const batchTracked = bool('batchTracked');
  const expiryTracked = bool('expiryTracked');
  let shelf: number | undefined;
  const shelfCell = v('shelfLifeMonths');
  if (shelfCell !== undefined) {
    if (/^\d{1,3}$/.test(shelfCell)) shelf = Number(shelfCell);
    else bad('shelfLifeMonths', 'must be a whole number of months');
  }
  const purchase = v('purchasePrice');
  if (purchase !== undefined && !access.canSeeCost) bad('purchasePrice', 'you are not allowed to import cost prices (needs inventory.value.view)');
  const regulated = v('regulatedType');
  const barcode = v('barcode');
  // an unknown tax code used to pass the preview and fail only at commit
  if (v('taxCode') && !L.taxCodes.has(v('taxCode')!.toUpperCase())) bad('taxCode', `${v('taxCode')} is not a configured tax category (Settings > Tax)`);
  // a regulated type that merely repeats the default is not a change, so it must not demand the permission to change it
  const regBase = existing?.regulatedType ?? (categoryId ? L.catDefault.get(categoryId)?.regulated : undefined) ?? 'NONE';
  const regChange = regulated !== undefined && regulated.toUpperCase() !== regBase ? regulated.toUpperCase() : undefined;
  const common = {
    ...(v('name') ? { name: v('name') } : {}),
    ...(v('localName') ? { localName: v('localName') } : {}),
    ...(categoryId ? { categoryId } : {}),
    ...(brandId ? { brandId } : {}),
    ...(baseUomId ? { baseUomId } : {}),
    ...(v('packSize') ? { packSize: v('packSize') } : {}),
    ...(packUomId ? { packUomId } : {}),
    ...(v('reorderLevel') ? { reorderLevel: v('reorderLevel') } : {}),
    ...(batchTracked !== undefined ? { batchTracked } : {}),
    ...(expiryTracked !== undefined ? { expiryTracked } : {}),
    ...(shelf !== undefined ? { shelfLifeMonths: shelf } : {}),
    ...(regChange ? { regulatedType: regChange } : {}),
  };
  if (regChange && !access.canRegulate) bad('regulatedType', 'changing the regulated type needs the product.regulated permission');
  if ((v('packSize') === undefined) !== (v('packUnit') === undefined)) bad('packSize', 'pack size and pack unit are given together');

  if (!existing) {
    const body: Record<string, unknown> = {
      ...common,
      ...(code ? { code } : {}),
      ...(v('hsnCode') ? { hsnCode: v('hsnCode'), ...(confirmUnknownHsn ? { hsnConfirmed: true } : {}) } : {}),
      ...(v('taxCode') ? { taxCode: v('taxCode') } : {}),
      ...(v('mrp') ? { mrp: v('mrp') } : {}),
      ...(v('sellingPrice') ? { sellingPrice: v('sellingPrice') } : {}),
      ...(purchase !== undefined && access.canSeeCost ? { purchasePrice: purchase } : {}),
      ...(barcode ? { barcode } : {}),
    };
    try {
      parseProductCreate(body);
    } catch (e) {
      for (const x of errorsOf(e)) if (!(x.message === 'is required' && errors.some((y) => y.column === x.column))) errors.push(x); // "not found" already says it; do not add "is required" on the same cell
    }
    if (barcode && L.barcodes.has(barcode)) bad('barcode', `already belongs to product ${L.barcodes.get(barcode)}`);
    return { stored: { kind: 'CREATE', body }, errors, key: code ? code.toLowerCase() : null };
  }

  // existing product: only the non-blank cells that differ become a change
  const patch: Record<string, unknown> = {};
  const same = (a: string | null, b: string | undefined): boolean =>
    a === null ? false : /^-?\d+(\.\d+)?$/.test(a) && b !== undefined && /^-?\d+(\.\d+)?$/.test(b) ? dec(a) === dec(b) : a === b;
  const diffText = (k: keyof ProductView, key: string, val: string | undefined): void => {
    if (val !== undefined && !same(existing[k] as string | null, val)) patch[key] = val;
  };
  diffText('name', 'name', v('name'));
  diffText('localName', 'localName', v('localName'));
  if (categoryId && categoryId !== existing.categoryId) patch.categoryId = categoryId;
  if (brandId && brandId !== existing.brandId) patch.brandId = brandId;
  if (baseUomId && baseUomId !== existing.baseUomId) patch.baseUomId = baseUomId;
  if (v('packSize') !== undefined && packUomId && (!same(existing.packSize, v('packSize')) || packUomId !== existing.packUomId)) {
    patch.packSize = v('packSize');
    patch.packUomId = packUomId;
  }
  diffText('reorderLevel', 'reorderLevel', v('reorderLevel'));
  if (batchTracked !== undefined && batchTracked !== existing.batchTracked) patch.batchTracked = batchTracked;
  if (expiryTracked !== undefined && expiryTracked !== existing.expiryTracked) patch.expiryTracked = expiryTracked;
  if (shelf !== undefined && shelf !== existing.shelfLifeMonths) patch.shelfLifeMonths = shelf;
  if (regChange) patch.regulatedType = regChange;
  const price: Record<string, string> = {};
  if (v('mrp') !== undefined && !same(existing.mrp, v('mrp'))) price.mrp = v('mrp')!;
  if (v('sellingPrice') !== undefined && !same(existing.sellingPrice, v('sellingPrice'))) price.sellingPrice = v('sellingPrice')!;
  if (purchase !== undefined && access.canSeeCost && !same(existing.purchasePrice, purchase)) price.purchasePrice = purchase;
  if (Object.keys(price).length) patch.price = price;
  const tax: { hsnCode?: string | null; taxCode?: string | null } = {};
  if (v('hsnCode') !== undefined && v('hsnCode') !== existing.hsnCode) tax.hsnCode = v('hsnCode')!;
  if (v('taxCode') !== undefined && v('taxCode') !== existing.taxCode) tax.taxCode = v('taxCode')!;
  let newBarcode: string | undefined;
  if (barcode && barcode !== existing.primaryBarcode) {
    if (existing.primaryBarcode) bad('barcode', 'this product already has a different barcode; change barcodes on the product itself');
    else if (L.barcodes.has(barcode)) bad('barcode', `already belongs to product ${L.barcodes.get(barcode)}`);
    else newBarcode = barcode;
  }
  if (Object.keys(patch).length) {
    try {
      parseProductPatch(patch);
    } catch (e) {
      for (const x of errorsOf(e)) if (!(x.message === 'is required' && errors.some((y) => y.column === x.column))) errors.push(x); // "not found" already says it; do not add "is required" on the same cell
    }
  }
  const nothing = Object.keys(patch).length === 0 && Object.keys(tax).length === 0 && !newBarcode;
  return {
    stored: nothing
      ? { kind: 'UNCHANGED' }
      : { kind: 'UPDATE', skuId: existing.id, patch, ...(Object.keys(tax).length ? { tax } : {}), ...(newBarcode ? { barcode: newBarcode } : {}) },
    errors,
    key: code!.toLowerCase(),
  };
}

export async function validateImport(tx: Tx, body: unknown, access: Access): Promise<ImportSummary> {
  const r = new Reader(body, ['filename', 'csv', 'xlsx', 'confirmUnknownHsn']);
  const filename = r.str('filename', { max: 200, nullable: true });
  const csvText = r.str('csv', { min: 1, max: 12_000_000 });
  const xlsx = r.str('xlsx', { min: 1, max: 5_500_000 }); // the .xlsx file, base64 (UC-061: the same columns as the CSV)
  const confirmUnknownHsn = r.bool('confirmUnknownHsn') === true;
  r.done();
  if ((csvText == null) === (xlsx == null)) throw fieldError('csv', 'send either csv (text) or xlsx (the file, base64), not both and not neither');
  let grid: string[][];
  if (xlsx != null) {
    try {
      grid = xlsxToGrid(Buffer.from(xlsx, 'base64'));
    } catch (e) {
      if (e instanceof XlsxError) throw fieldError('xlsx', e.message);
      throw e;
    }
  } else grid = parseCsv(csvText as string);
  if (grid.length < 2) throw fieldError('csv', 'the file needs a header row and at least one product row');
  const header = grid[0]!.map((h) => h.trim());
  const unknown = header.filter((h) => !(IMPORT_COLUMNS as readonly string[]).includes(h));
  if (unknown.length) throw fieldError('csv', `unknown column(s): ${unknown.join(', ')}; download the template for the accepted layout`);
  if (new Set(header).size !== header.length) throw fieldError('csv', 'a column appears twice');
  for (const need of ['name', 'category', 'baseUnit', 'sellingPrice'] as const)
    if (!header.includes(need)) throw fieldError('csv', `the column "${need}" is missing`);
  const dataRows = grid.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) throw fieldError('csv', `a file can have at most ${MAX_IMPORT_ROWS} rows (this one has ${dataRows.length})`);

  const L = await lookups(tx, access);
  const jobId = uuidv7();
  const seenCode = new Map<string, number>();
  const seenBarcode = new Map<string, number>();
  const seenIdentity = new Map<string, number>();
  const stored: { rowNo: number; data: Stored; errors: RowError[]; outcome: 'CREATE' | 'UPDATE' | 'UNCHANGED' | 'ERROR' }[] = [];
  dataRows.forEach((cells, i) => {
    const rowNo = i + 2; // spreadsheet row number (header = 1)
    const obj: Cells = {};
    header.forEach((h, j) => (obj[h as ImportColumn] = cells[j] ?? ''));
    const res = resolveRow(obj, L, access, confirmUnknownHsn);
    if (cells.length > header.length) res.errors.push({ column: '', message: 'the row has more values than the header has columns' });
    if (res.key) {
      const prev = seenCode.get(res.key);
      if (prev !== undefined) res.errors.push({ column: 'code', message: `repeats the code on row ${prev}` });
      else seenCode.set(res.key, rowNo);
    }
    const bc = obj.barcode?.trim();
    if (bc) {
      const prev = seenBarcode.get(bc);
      if (prev !== undefined) res.errors.push({ column: 'barcode', message: `repeats the barcode on row ${prev}` });
      else seenBarcode.set(bc, rowNo);
    }
    if (res.stored.kind === 'CREATE') {
      const b = res.stored.body;
      const id = `${String(b.name ?? '').toLowerCase()}|${String(b.brandId ?? '')}|${String(b.packSize ?? '')}|${String(b.packUomId ?? '')}`;
      const prev = seenIdentity.get(id);
      if (prev !== undefined) res.errors.push({ column: 'name', message: `same name, brand and pack size as row ${prev}` });
      else seenIdentity.set(id, rowNo);
    }
    stored.push({ rowNo, data: res.stored, errors: res.errors, outcome: res.errors.length ? 'ERROR' : res.stored.kind });
  });

  const count = (o: string): number => stored.filter((s) => s.outcome === o).length;
  await tx.query(
    `INSERT INTO catalogue.import_job (tenant_id, id, filename, total_rows, valid_rows, error_rows, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [jobId, filename ?? null, stored.length, stored.length - count('ERROR'), count('ERROR'), tx.ctx.actorId],
  );
  for (let i = 0; i < stored.length; i += 1000) {
    const chunk = stored.slice(i, i + 1000);
    await tx.query(
      `INSERT INTO catalogue.import_job_row (tenant_id, job_id, row_no, data, errors, outcome)
       SELECT shared.current_tenant(), $1, n, d::jsonb, e::jsonb, o FROM unnest($2::int[], $3::text[], $4::text[], $5::text[]) AS t(n, d, e, o)`,
      [jobId, chunk.map((s) => s.rowNo), chunk.map((s) => JSON.stringify(s.data)), chunk.map((s) => JSON.stringify(s.errors)), chunk.map((s) => s.outcome)],
    );
  }
  return importSummary(tx, jobId);
}

export async function importSummary(tx: Tx, jobId: string): Promise<ImportSummary> {
  const j = (await tx.query(`SELECT id, filename, status, total_rows, error_rows, result FROM catalogue.import_job WHERE id = $1`, [jobId])).rows[0];
  if (!j) throw notFound('import');
  const counts = await tx.query<{ outcome: string; n: number }>(
    `SELECT outcome, count(*)::int AS n FROM catalogue.import_job_row WHERE job_id = $1 GROUP BY outcome`,
    [jobId],
  );
  const n = (o: string[]): number => counts.rows.filter((c) => o.includes(c.outcome)).reduce((a, c) => a + c.n, 0);
  const errs = await tx.query(
    `SELECT row_no, errors FROM catalogue.import_job_row WHERE job_id = $1 AND jsonb_array_length(errors) > 0 ORDER BY row_no LIMIT 500`,
    [jobId],
  );
  const out: ImportSummary['errors'] = [];
  for (const e of errs.rows) for (const x of e.errors as RowError[]) out.push({ row: e.row_no, column: x.column, message: x.message });
  return {
    jobId,
    filename: j.filename,
    status: j.status,
    totalRows: j.total_rows,
    createRows: n(['CREATE', 'CREATED']),
    updateRows: n(['UPDATE', 'UPDATED']),
    unchangedRows: n(['UNCHANGED']),
    errorRows: j.error_rows,
    errors: out,
    errorsTruncated: errs.rows.length === 500,
    result: j.result ?? null,
  };
}

export async function commitImport(tx: Tx, deps: CatalogueDeps, jobId: string, body: unknown, access: Access): Promise<ImportSummary> {
  const r = new Reader(body, ['mode']);
  const mode = r.oneOf('mode', ['ALL_OR_NOTHING', 'ROW_WISE'] as const, true)!;
  r.done();
  const job = (await tx.query(`SELECT status, error_rows FROM catalogue.import_job WHERE id = $1 FOR UPDATE`, [jobId])).rows[0];
  if (!job) throw notFound('import');
  if (job.status === 'COMMITTED') throw new DomainError('IMPORT_ALREADY_COMMITTED', 'this import was already committed');
  if (mode === 'ALL_OR_NOTHING' && job.error_rows > 0)
    throw new DomainError('VALIDATION_FAILED', `${job.error_rows} row(s) have errors; fix the file, or import the valid rows only (row-wise mode)`, {
      errors: [{ field: 'mode', message: `${job.error_rows} row(s) have errors` }],
    });
  const rows = (
    await tx.query(
      `SELECT row_no, data, outcome FROM catalogue.import_job_row WHERE job_id = $1 AND outcome IN ('CREATE','UPDATE','UNCHANGED') ORDER BY row_no`,
      [jobId],
    )
  ).rows;
  const res: ImportResult = { mode, created: 0, updated: 0, unchanged: 0, failed: 0 };
  for (const row of rows) {
    const data = row.data as Stored;
    if (data.kind === 'UNCHANGED') {
      res.unchanged++;
      continue;
    }
    if (mode === 'ROW_WISE') await tx.query('SAVEPOINT import_row');
    try {
      if (data.kind === 'CREATE') {
        await createProduct(tx, deps, data.body, access);
        res.created++;
      } else {
        const sku = await loadSku(tx, data.skuId, true);
        if (Object.keys(data.patch).length) await updateProduct(tx, deps, data.skuId, data.patch, sku.version, access);
        if (data.tax) await setTaxMapping(tx, await loadSku(tx, data.skuId), { effectiveFrom: await businessToday(tx), ...data.tax });
        if (data.barcode) await writeBarcode(tx, await loadSku(tx, data.skuId), { barcode: data.barcode });
        res.updated++;
      }
      if (mode === 'ROW_WISE') {
        await tx.query('RELEASE SAVEPOINT import_row');
        await tx.query(`UPDATE catalogue.import_job_row SET outcome = $3 WHERE job_id = $1 AND row_no = $2`, [
          jobId,
          row.row_no,
          data.kind === 'CREATE' ? 'CREATED' : 'UPDATED',
        ]);
      }
    } catch (e) {
      if (mode === 'ALL_OR_NOTHING') {
        const msg = errorsOf(e)
          .map((x) => `${x.column ? `${x.column}: ` : ''}${x.message}`)
          .join('; ');
        throw new DomainError(e instanceof DomainError ? e.code : 'VALIDATION_FAILED', `row ${row.row_no}: ${msg}; nothing was imported`, {
          errors: [{ field: `row ${row.row_no}`, message: msg }],
        });
      }
      await tx.query('ROLLBACK TO SAVEPOINT import_row');
      await tx.query('RELEASE SAVEPOINT import_row');
      res.failed++;
      await tx.query(`UPDATE catalogue.import_job_row SET outcome = 'FAILED', errors = $3::jsonb WHERE job_id = $1 AND row_no = $2`, [
        jobId,
        row.row_no,
        JSON.stringify(errorsOf(e)),
      ]);
    }
  }
  if (mode === 'ALL_OR_NOTHING')
    await tx.query(
      `UPDATE catalogue.import_job_row SET outcome = CASE outcome WHEN 'CREATE' THEN 'CREATED' WHEN 'UPDATE' THEN 'UPDATED' ELSE outcome END WHERE job_id = $1`,
      [jobId],
    );
  await tx.query(`UPDATE catalogue.import_job SET status = 'COMMITTED', mode = $2, committed_at = now(), result = $3::jsonb WHERE id = $1`, [
    jobId,
    mode,
    JSON.stringify(res),
  ]);
  return importSummary(tx, jobId);
}

/** UC-061 step 4: the downloadable report - one line per row with its outcome and any errors. */
export async function importReportCsv(tx: Tx, jobId: string): Promise<string> {
  const job = (await tx.query(`SELECT 1 FROM catalogue.import_job WHERE id = $1`, [jobId])).rows[0];
  if (!job) throw notFound('import');
  const rows = await tx.query(`SELECT row_no, outcome, errors FROM catalogue.import_job_row WHERE job_id = $1 ORDER BY row_no`, [jobId]);
  return toCsv([
    ['row', 'outcome', 'column', 'message'],
    ...rows.rows.flatMap((x) =>
      (x.errors as RowError[]).length ? (x.errors as RowError[]).map((e) => [x.row_no, x.outcome, e.column, e.message]) : [[x.row_no, x.outcome, '', '']],
    ),
  ]);
}

/** UC-062: the products matching the filter, in exactly the import layout (so the file can be edited and imported back). Cost is exported only with the permission. */
export async function exportProductsCsv(tx: Tx, f: ProductFilter, access: Access): Promise<{ csv: string; rows: number }> {
  const products = await listAllProducts(tx, f, access, MAX_EXPORT_ROWS);
  if (products.length > MAX_EXPORT_ROWS)
    throw new DomainError('EXPORT_TOO_LARGE', `more than ${MAX_EXPORT_ROWS} products match; narrow the filter (background export jobs are not available yet)`);
  const L = await lookups(tx, access);
  const brandNames = new Map((await tx.query<{ id: string; name: string }>(`SELECT id, name FROM catalogue.brand`)).rows.map((b) => [b.id, b.name]));
  const lines = products.map((p) => [
    p.code,
    p.name,
    p.localName,
    p.categoryId ? (L.catPathById.get(p.categoryId) ?? p.categoryName) : null,
    p.brandId ? (brandNames.get(p.brandId) ?? p.brandName) : null,
    p.baseUomCode,
    p.packSize,
    p.packUomCode,
    p.hsnCode,
    p.taxCode,
    p.mrp,
    p.sellingPrice,
    access.canSeeCost ? p.purchasePrice : null,
    p.reorderLevel,
    p.batchTracked,
    p.expiryTracked,
    p.shelfLifeMonths,
    p.regulatedType,
    p.primaryBarcode,
  ]);
  return { csv: toCsv([[...IMPORT_COLUMNS], ...lines]), rows: products.length };
}

export interface ImportJobRow {
  id: string;
  entity: 'products';
  filename: string | null;
  status: 'VALIDATED' | 'COMMITTED';
  mode: string | null;
  totalRows: number;
  errorRows: number;
  result: ImportResult | null;
  createdBy: string | null;
  createdAt: string;
  committedAt: string | null;
}
/** History of bulk imports, newest first (cursor on creation time + id). The per-row detail stays behind GET products/import/:id and the error report. */
export async function listImportJobs(tx: Tx, q: { limit?: string; cursor?: string }): Promise<{ items: ImportJobRow[]; next_cursor: string | null }> {
  let limit = 50;
  if (q.limit !== undefined) {
    const n = Number(q.limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) throw fieldError('limit', 'must be an integer between 1 and 200');
    limit = n;
  }
  const p: unknown[] = [];
  let where = '';
  if (q.cursor !== undefined) {
    try {
      const c = JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) as { t: string; id: string };
      if (typeof c.t !== 'string' || Number.isNaN(Date.parse(c.t)) || !/^[0-9a-f-]{36}$/.test(c.id)) throw new Error('bad');
      p.push(c.t, c.id);
      where = 'WHERE (created_at, id) < ($1::timestamptz, $2::uuid)';
    } catch {
      throw fieldError('cursor', 'is not a valid cursor');
    }
  }
  p.push(limit + 1);
  const r = await tx.query(
    `SELECT id, filename, status, mode, total_rows, error_rows, result, created_by, created_at, committed_at FROM catalogue.import_job ${where}
      ORDER BY created_at DESC, id DESC LIMIT $${p.length}`,
    p,
  );
  const rows = r.rows.slice(0, limit);
  const last = rows[rows.length - 1];
  return {
    items: rows.map((x) => ({
      id: x.id as string,
      entity: 'products' as const,
      filename: x.filename as string | null,
      status: x.status as 'VALIDATED' | 'COMMITTED',
      mode: x.mode as string | null,
      totalRows: x.total_rows as number,
      errorRows: x.error_rows as number,
      result: x.result as ImportResult | null,
      createdBy: x.created_by as string | null,
      createdAt: (x.created_at as Date).toISOString(),
      committedAt: x.committed_at ? (x.committed_at as Date).toISOString() : null,
    })),
    next_cursor:
      r.rows.length > limit && last ? Buffer.from(JSON.stringify({ t: (last.created_at as Date).toISOString(), id: last.id })).toString('base64url') : null,
  };
}
