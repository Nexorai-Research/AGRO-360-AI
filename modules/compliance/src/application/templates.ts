import { createHash } from 'node:crypto';
import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { toCsv } from '../domain/csv.ts';
import { assertId, audit, notFound } from './common.ts';

// UC-331 regulator report templates. A template picks a SOURCE (a register or report that is already computed from transactions, never retyped) and the columns and layout a regulator asks for. Versions
// are maker-checker approved and frozen. A run takes the rows from the source through the caller's provider, keeps them with a checksum, and for a closed period always returns the same run.
// Filing is outside the system.

export const SOURCE_COLUMNS: Readonly<Record<string, readonly { key: string; label: string }[]>> = {
  pesticide_register: [
    { key: 'sku', label: 'Product' },
    { key: 'batchNo', label: 'Batch' },
    { key: 'opening', label: 'Opening' },
    { key: 'receipts', label: 'Receipts' },
    { key: 'sales', label: 'Sales' },
    { key: 'closing', label: 'Closing' },
  ],
  fertilizer_register: [
    { key: 'sku', label: 'Product' },
    { key: 'opening', label: 'Opening' },
    { key: 'receipts', label: 'Receipts' },
    { key: 'sales', label: 'Sales' },
    { key: 'subsidised', label: 'Subsidised sales' },
    { key: 'closing', label: 'Closing' },
  ],
  seed_register: [
    { key: 'variety', label: 'Variety' },
    { key: 'lotNo', label: 'Lot' },
    { key: 'germination', label: 'Germination %' },
    { key: 'validTo', label: 'Valid to' },
    { key: 'closing', label: 'Closing' },
  ],
  licence_status: [
    { key: 'type', label: 'Licence' },
    { key: 'number', label: 'Number' },
    { key: 'validTo', label: 'Valid to' },
    { key: 'status', label: 'Status' },
  ],
  restricted_impact: [
    { key: 'sku', label: 'Product' },
    { key: 'ingredient', label: 'Ingredient' },
    { key: 'onHand', label: 'Stock affected' },
  ],
  evaluation_log: [
    { key: 'onDate', label: 'Date' },
    { key: 'subject', label: 'Transaction' },
    { key: 'outcome', label: 'Outcome' },
    { key: 'overrideReason', label: 'Override reason' },
  ],
  recall_summary: [
    { key: 'caseNo', label: 'Recall' },
    { key: 'title', label: 'Title' },
    { key: 'status', label: 'Status' },
    { key: 'unresolved', label: 'Unresolved units' },
  ],
  hsn_summary: [
    { key: 'hsn', label: 'HSN' },
    { key: 'uqc', label: 'UQC' },
    { key: 'qty', label: 'Quantity' },
    { key: 'taxable', label: 'Taxable value' },
  ],
};
export const SOURCE_KEYS = Object.keys(SOURCE_COLUMNS);
export type RowsProvider = (sourceKey: string, from: string, to: string) => Promise<Record<string, unknown>[]>;

export interface TemplateView {
  id: string;
  code: string;
  name: string;
  jurisdiction: string;
  legalRef: string;
  sourceKey: string;
  periodKind: string;
  versions: {
    id: string;
    version: number;
    status: string;
    columns: { key: string; label: string }[];
    layout: Record<string, unknown>;
    approvedBy: string | null;
  }[];
}
export async function listTemplates(tx: Tx): Promise<TemplateView[]> {
  const t = await tx.query(`SELECT id::text, code, name, jurisdiction, legal_ref, source_key, period_kind FROM compliance.report_template ORDER BY code`);
  const v = await tx.query(
    `SELECT id::text, template_id::text, version, status, columns, layout, approved_by::text FROM compliance.report_template_version ORDER BY version DESC`,
  );
  return t.rows.map((x) => ({
    id: x.id,
    code: x.code,
    name: x.name,
    jurisdiction: x.jurisdiction,
    legalRef: x.legal_ref,
    sourceKey: x.source_key,
    periodKind: x.period_kind,
    versions: v.rows
      .filter((y) => y.template_id === x.id)
      .map((y) => ({ id: y.id, version: y.version, status: y.status, columns: y.columns, layout: y.layout, approvedBy: y.approved_by ?? null })),
  }));
}
function parseDesign(r: Reader, sourceKey: string): { columns: { key: string; label: string }[]; layout: Record<string, unknown> } {
  const avail = SOURCE_COLUMNS[sourceKey] ?? [];
  const columns: { key: string; label: string }[] = [];
  (r.arr('columns', 30, { required: true, min: 1 }) ?? []).forEach((raw, i) => {
    const c = new Reader(raw, ['key', 'label'], `columns[${i}]`);
    const key = c.str('key', { min: 1, max: 40, required: true });
    const label = c.str('label', { min: 1, max: 60, nullable: true });
    r.errs.push(...c.errs);
    if (key && !avail.some((a) => a.key === key)) r.fail(`columns[${i}].key`, `${key} is not a column of ${sourceKey}`);
    else if (key) columns.push({ key, label: label ?? avail.find((a) => a.key === key)!.label });
  });
  const layout: Record<string, unknown> = {};
  if (r.has('layout')) {
    const l = new Reader(r.body.layout, ['title', 'headerLines', 'footer', 'landscape'], 'layout');
    const title = l.str('title', { min: 1, max: 120, nullable: true });
    const footer = l.str('footer', { min: 1, max: 200, nullable: true });
    const landscape = l.bool('landscape');
    const lines = (l.arr('headerLines', 6) ?? []).filter((x): x is string => typeof x === 'string' && x.length <= 120);
    r.errs.push(...l.errs);
    if (title) layout.title = title;
    if (footer) layout.footer = footer;
    if (landscape !== undefined) layout.landscape = landscape;
    if (lines.length) layout.headerLines = lines;
  }
  return { columns, layout };
}
export async function createTemplate(tx: Tx, body: unknown, userId?: string): Promise<TemplateView> {
  const r = new Reader(body, ['code', 'name', 'jurisdiction', 'legalRef', 'sourceKey', 'periodKind', 'columns', 'layout']);
  const code = r.str('code', { min: 2, max: 40, required: true, upper: true, pattern: /^[A-Z0-9_-]{2,40}$/, msg: 'capital letters, digits, _ and - only' });
  const name = r.str('name', { min: 2, max: 120, required: true });
  const jurisdiction = r.str('jurisdiction', { min: 2, max: 60, required: true });
  const legalRef = r.str('legalRef', { min: 2, max: 300, required: true });
  const sourceKey = r.oneOf('sourceKey', SOURCE_KEYS as [string, ...string[]], true);
  const periodKind = r.oneOf('periodKind', ['MONTH', 'QUARTER', 'YEAR', 'ANY'] as const) ?? 'MONTH';
  const d = parseDesign(r, sourceKey ?? '');
  r.done();
  if ((await tx.query(`SELECT 1 FROM compliance.report_template WHERE code = $1`, [code])).rows[0])
    throw new DomainError('DUPLICATE', `template ${code} already exists; add a version to it`);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO compliance.report_template (tenant_id, id, code, name, jurisdiction, legal_ref, source_key, period_kind, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, code, name, jurisdiction, legalRef, sourceKey, periodKind, userId ?? null],
  );
  await tx.query(
    `INSERT INTO compliance.report_template_version (tenant_id, id, template_id, version, columns, layout, created_by) VALUES (shared.current_tenant(), $1, $2, 1, $3::jsonb, $4::jsonb, $5)`,
    [uuidv7(), id, JSON.stringify(d.columns), JSON.stringify(d.layout), userId ?? null],
  );
  await audit(tx, 'compliance.template.create', 'compliance.report_template', id, { code });
  return (await listTemplates(tx)).find((t) => t.id === id)!;
}
export async function addTemplateVersion(tx: Tx, templateId: string, body: unknown, userId?: string): Promise<TemplateView> {
  assertId(templateId, 'template');
  const t = await tx.query<{ source_key: string }>(`SELECT source_key FROM compliance.report_template WHERE id = $1`, [templateId]);
  if (!t.rows[0]) throw notFound('template');
  const r = new Reader(body, ['columns', 'layout']);
  const d = parseDesign(r, t.rows[0].source_key);
  r.done();
  const n = (
    await tx.query<{ n: number }>(`SELECT coalesce(max(version), 0)::int + 1 AS n FROM compliance.report_template_version WHERE template_id = $1`, [templateId])
  ).rows[0]!.n;
  await tx.query(
    `INSERT INTO compliance.report_template_version (tenant_id, id, template_id, version, columns, layout, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::jsonb, $5::jsonb, $6)`,
    [uuidv7(), templateId, n, JSON.stringify(d.columns), JSON.stringify(d.layout), userId ?? null],
  );
  await audit(tx, 'compliance.template.version', 'compliance.report_template', templateId, { version: n });
  return (await listTemplates(tx)).find((x) => x.id === templateId)!;
}
/** Preview with sample rows: the draft's columns over the first rows of the source for the last 30 days, nothing stored. */
export async function previewVersion(
  tx: Tx,
  versionId: string,
  provider: RowsProvider,
  f: { from: string; to: string },
): Promise<{ columns: { key: string; label: string }[]; rows: Record<string, unknown>[] }> {
  const v = await versionOf(tx, versionId);
  const rows = (await provider(v.source_key, f.from, f.to)).slice(0, 10);
  return { columns: v.columns, rows: rows.map((r) => Object.fromEntries(v.columns.map((c) => [c.key, r[c.key] ?? '']))) };
}
async function versionOf(
  tx: Tx,
  versionId: string,
): Promise<{
  id: string;
  template_id: string;
  status: string;
  created_by: string | null;
  columns: { key: string; label: string }[];
  layout: Record<string, unknown>;
  source_key: string;
  code: string;
  period_kind: string;
}> {
  assertId(versionId, 'template version');
  const r = await tx.query(
    `SELECT v.id::text, v.template_id::text, v.status, v.created_by::text, v.columns, v.layout, t.source_key, t.code, t.period_kind
       FROM compliance.report_template_version v JOIN compliance.report_template t ON t.tenant_id = v.tenant_id AND t.id = v.template_id WHERE v.id = $1`,
    [versionId],
  );
  if (!r.rows[0]) throw notFound('template version');
  return r.rows[0] as never;
}
export async function approveTemplateVersion(tx: Tx, versionId: string, userId?: string): Promise<TemplateView> {
  const v = await versionOf(tx, versionId);
  if (v.status !== 'DRAFT') throw new DomainError('INVALID_STATE', 'only a draft version is approved');
  if (userId && v.created_by === userId) throw new DomainError('MAKER_CHECKER', 'a template version must be approved by someone other than its author');
  await tx.query(`UPDATE compliance.report_template_version SET status = 'RETIRED' WHERE template_id = $1 AND status = 'APPROVED'`, [v.template_id]);
  await tx.query(`UPDATE compliance.report_template_version SET status = 'APPROVED', approved_by = $2, approved_at = now() WHERE id = $1`, [
    versionId,
    userId ?? null,
  ]);
  await audit(tx, 'compliance.template.approve', 'compliance.report_template_version', versionId);
  return (await listTemplates(tx)).find((t) => t.id === v.template_id)!;
}
export interface RunView {
  id: string;
  versionId: string;
  templateCode: string;
  from: string;
  to: string;
  columns: { key: string; label: string }[];
  rows: Record<string, unknown>[];
  checksum: string;
  generatedAt: string;
  reused: boolean;
}
const RUN_Q = `SELECT r.id::text, r.version_id::text, t.code, to_char(r.period_from,'YYYY-MM-DD') AS f, to_char(r.period_to,'YYYY-MM-DD') AS t, r.columns, r.rows, r.checksum, r.generated_at
  FROM compliance.report_run r JOIN compliance.report_template_version v ON v.tenant_id = r.tenant_id AND v.id = r.version_id JOIN compliance.report_template t ON t.tenant_id = v.tenant_id AND t.id = v.template_id`;
const runView = (x: Record<string, unknown>, reused: boolean): RunView => ({
  id: x.id as string,
  versionId: x.version_id as string,
  templateCode: x.code as string,
  from: x.f as string,
  to: x.t as string,
  columns: x.columns as RunView['columns'],
  rows: x.rows as RunView['rows'],
  checksum: x.checksum as string,
  generatedAt: (x.generated_at as Date).toISOString(),
  reused,
});
/** Generate the report for a period from the approved version. `periodClosed(to)` tells whether the books are closed through that date: then an earlier run of the same period is returned as it was. */
export async function generateRun(
  tx: Tx,
  templateId: string,
  body: unknown,
  provider: RowsProvider,
  periodClosed?: (to: string) => Promise<boolean>,
  userId?: string,
): Promise<RunView> {
  const r = new Reader(body, ['from', 'to']);
  const from = r.date('from', { required: true });
  const to = r.date('to', { required: true });
  if (from && to && to < from) r.fail('to', 'cannot be before from');
  r.done();
  assertId(templateId, 'template');
  const v = await tx.query(
    `SELECT v.id::text, v.columns, t.source_key, t.code FROM compliance.report_template_version v JOIN compliance.report_template t ON t.tenant_id = v.tenant_id AND t.id = v.template_id
      WHERE t.id = $1 AND v.status = 'APPROVED'`,
    [templateId],
  );
  if (!v.rows[0]) throw new DomainError('TEMPLATE_NOT_APPROVED', 'the template has no approved version yet');
  if (periodClosed && (await periodClosed(to!))) {
    const old = await tx.query(`${RUN_Q} WHERE r.version_id = $1 AND r.period_from = $2::date AND r.period_to = $3::date ORDER BY r.generated_at LIMIT 1`, [
      v.rows[0].id,
      from,
      to,
    ]);
    if (old.rows[0]) return runView(old.rows[0], true);
  }
  const cols = v.rows[0].columns as { key: string; label: string }[];
  const src = await provider(v.rows[0].source_key as string, from!, to!);
  const rows = src.map((s) => Object.fromEntries(cols.map((c) => [c.key, s[c.key] ?? ''])));
  const checksum = createHash('sha256').update(JSON.stringify({ cols, rows })).digest('hex');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO compliance.report_run (tenant_id, id, version_id, period_from, period_to, rows, columns, checksum, generated_by) VALUES (shared.current_tenant(), $1, $2, $3::date, $4::date, $5::jsonb, $6::jsonb, $7, $8)`,
    [id, v.rows[0].id, from, to, JSON.stringify(rows), JSON.stringify(cols), checksum, userId ?? null],
  );
  await audit(tx, 'compliance.report.generate', 'compliance.report_run', id, { template: v.rows[0].code, from, to });
  const got = await tx.query(`${RUN_Q} WHERE r.id = $1`, [id]);
  return runView(got.rows[0]!, false);
}
export async function listRuns(tx: Tx, templateId?: string): Promise<Omit<RunView, 'rows' | 'columns'>[]> {
  const r = await tx.query(`${RUN_Q} WHERE ($1::uuid IS NULL OR v.template_id = $1) ORDER BY r.generated_at DESC LIMIT 100`, [templateId ?? null]);
  return r.rows.map((x) => {
    const { rows: _r, columns: _c, ...rest } = runView(x, false);
    return rest;
  });
}
export async function getRun(tx: Tx, id: string): Promise<RunView> {
  assertId(id, 'report run');
  const r = await tx.query(`${RUN_Q} WHERE r.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('report run');
  return runView(r.rows[0], false);
}
export function runCsv(run: RunView): string {
  return toCsv([run.columns.map((c) => c.label), ...run.rows.map((row) => run.columns.map((c) => row[c.key]))]);
}
