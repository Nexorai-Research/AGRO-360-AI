import { DomainError, Reader, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { DATASETS, validateView } from '../domain/views.ts';
import type { ViewDefinition } from '../domain/views.ts';
import { Params, branchClause, can, fieldError, isRealDate, requireUuid } from './common.ts';
import type { ReportAccess } from './common.ts';

// UC-233 custom report builder. A saved view is a whitelist definition (dataset, fields, filters, grouping, sort), never SQL. It is compiled here to one parameterized query over the
// matching reporting.ds_* view and runs under the VIEWER's permissions and branch scope at run time (D2906 section 6): sharing a view never widens what a person can see.

/** field of a dataset -> the SQL expression in its view. The names come from the domain whitelist; nothing a caller sends is ever put into SQL text. */
const FIELD_SQL: Record<string, { view: string; fields: Record<string, string> }> = {
  sales_lines: {
    view: 'reporting.ds_sales_lines',
    fields: {
      date: `"date"`,
      branch: 'branch',
      product: 'product',
      category: 'category',
      brand: 'brand',
      customer: 'customer',
      village: 'village',
      cashier: 'cashier',
      quantity: 'quantity',
      value: 'value',
      discount: 'discount',
      cost: 'cost',
      margin: 'margin',
    },
  },
  purchase_lines: {
    view: 'reporting.ds_purchase_lines',
    fields: {
      date: `"date"`,
      branch: 'branch',
      supplier: 'supplier',
      product: "coalesce(product, 'Return to supplier')",
      brand: 'brand',
      quantity: 'quantity',
      value: 'value',
    },
  },
  stock: {
    view: 'reporting.ds_stock',
    fields: { branch: 'branch', warehouse: 'warehouse', product: 'product', category: 'category', expiry: 'expiry', quantity: 'quantity', value: 'value' },
  },
  receivables: {
    view: 'reporting.ds_receivables',
    fields: { branch: 'branch', customer: 'customer', village: 'village', due_date: 'due_date', outstanding: 'outstanding' },
  },
};
const OP_SQL: Record<string, string> = { eq: '=', ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };
const MAX_ROWS = 5000;

export interface CompiledView {
  sql: string;
  params: unknown[];
  columns: { key: string; label: string; type: 'text' | 'number' | 'date' }[];
}

/** Compiles a validated definition. Throws VALIDATION_FAILED listing every problem when the definition is not valid for the caller's permissions. */
export function compileView(def: unknown, a: ReportAccess): CompiledView {
  const errors = validateView(def, a.perms);
  if (errors.length)
    throw new DomainError('VALIDATION_FAILED', 'the report definition is not valid', { errors: errors.map((message) => ({ field: 'definition', message })) });
  const d = def as ViewDefinition;
  const ds = DATASETS[d.dataset]!;
  const map = FIELD_SQL[d.dataset]!;
  const expr = (f: string): string => map.fields[f]!;
  const grouped = (d.groupBy?.length ?? 0) > 0;
  const p = new Params();
  const select = d.columns.map((c) => {
    const isMeasure = ds.measures.includes(c);
    const e = grouped && isMeasure ? `round(sum(${expr(c)}), 2)` : expr(c);
    return `${e} AS "${c}"`;
  });
  let where = 'true';
  for (const fl of d.filters ?? []) {
    const type = ds.fields[fl.field]!.type;
    let v: string | number = fl.value;
    if (type === 'date') {
      if (typeof v !== 'string' || !isRealDate(v)) throw fieldError('filters', `${fl.field}: must be a date (YYYY-MM-DD)`);
    }
    if (fl.op === 'contains') {
      where += ` AND ${expr(fl.field)} ILIKE ${p.add(`%${String(v).replace(/[\\%_]/g, (c) => `\\${c}`)}%`)}`;
    } else {
      const cast = type === 'date' ? '::date' : type === 'number' ? '::numeric' : '';
      v = type === 'number' ? Number(v) : v;
      where += ` AND ${expr(fl.field)} ${OP_SQL[fl.op]!} ${p.add(v)}${cast}`;
    }
  }
  where += branchClause(p, 'branch_id', a);
  const sort = d.sort ?? [];
  for (const s of sort) if (!d.columns.includes(s.field)) throw fieldError('definition', `sort: ${s.field} must be one of the selected columns`);
  const order = sort.length ? sort.map((s) => `"${s.field}" ${s.dir === 'desc' ? 'DESC' : 'ASC'}`).join(', ') : `"${d.columns[0]}"`;
  const limit = Math.min(d.limit ?? 1000, MAX_ROWS);
  const groupSql = grouped ? ` GROUP BY ${d.groupBy!.map(expr).join(', ')}` : '';
  return {
    sql: `SELECT ${select.join(', ')} FROM ${map.view} WHERE ${where}${groupSql} ORDER BY ${order} LIMIT ${p.add(limit)}`,
    params: p.list,
    columns: d.columns.map((c) => ({ key: c, label: ds.fields[c]!.label, type: ds.fields[c]!.type })),
  };
}

export async function runDefinition(tx: Tx, a: ReportAccess, def: unknown) {
  const c = compileView(def, a);
  const res = await tx.query(c.sql, c.params);
  const limit = Math.min((def as ViewDefinition).limit ?? 1000, MAX_ROWS);
  const rows = res.rows.map((r) => {
    const o: Record<string, string | number | null> = {};
    for (const col of c.columns) {
      const v = r[col.key];
      o[col.key] = v instanceof Date ? v.toISOString().slice(0, 10) : v === null || v === undefined ? null : typeof v === 'number' ? v : String(v);
    }
    return o;
  });
  return { dataset: (def as ViewDefinition).dataset, columns: c.columns, rows, truncated: rows.length >= limit, asOf: new Date().toISOString() };
}

// ---- storage ------------------------------------------------------------------------------------------------------------------------------------------------------------
export interface SavedView {
  id: string;
  name: string;
  dataset: string;
  definition: ViewDefinition;
  sharedRoles: string[];
  ownerId: string;
  mine: boolean;
  status: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}
const COLS = `id::text, name, dataset, definition, shared_roles, owner_id::text, status, version, created_at, updated_at`;
const view = (r: Record<string, unknown>, a: ReportAccess): SavedView => ({
  id: r.id as string,
  name: r.name as string,
  dataset: r.dataset as string,
  definition: r.definition as ViewDefinition,
  sharedRoles: r.shared_roles as string[],
  ownerId: r.owner_id as string,
  mine: r.owner_id === a.userId,
  status: r.status as string,
  version: r.version as number,
  createdAt: (r.created_at as Date).toISOString(),
  updatedAt: (r.updated_at as Date).toISOString(),
});
const needUser = (a: ReportAccess): string => {
  if (!a.userId) throw new DomainError('FORBIDDEN', 'saved views need a signed-in franchise user');
  return a.userId;
};
const visibleSql = (p: Params, a: ReportAccess): string => `(owner_id = ${p.add(needUser(a))}::uuid OR shared_roles && ${p.add([...(a.roles ?? [])])}::text[])`;

function readBody(body: unknown, partial: boolean) {
  const r = new Reader(body, ['name', 'definition', 'sharedRoles']);
  const name = r.str('name', { min: 2, max: 80, ...(partial ? {} : { required: true }) });
  const definition = r.has('definition') ? r.body.definition : undefined;
  if (!partial && definition === undefined) r.fail('definition', 'is required');
  let sharedRoles: string[] | undefined;
  if (r.has('sharedRoles')) {
    const v = r.body.sharedRoles;
    if (!Array.isArray(v) || v.length > 20 || v.some((x) => typeof x !== 'string' || !/^[a-z][a-z0-9_]{1,40}$/.test(x)))
      r.fail('sharedRoles', 'must be a list of role keys');
    else sharedRoles = [...new Set(v as string[])];
  }
  r.done();
  return { name, definition, sharedRoles };
}

export async function createView(tx: Tx, a: ReportAccess, body: unknown): Promise<SavedView> {
  const owner = needUser(a);
  const b = readBody(body, false);
  compileView(b.definition, a); // full validation under the creator's permissions
  const id = uuidv7();
  const ds = (b.definition as ViewDefinition).dataset;
  try {
    const r = await tx.query(
      `INSERT INTO reporting.saved_view (tenant_id, id, name, dataset, definition, shared_roles, owner_id) VALUES (shared.current_tenant(), $1, $2, $3, $4::jsonb, $5::text[], $6) RETURNING ${COLS}`,
      [id, b.name, ds, JSON.stringify(b.definition), b.sharedRoles ?? [], owner],
    );
    await writeAudit(tx, { action: 'reports.view.create', targetType: 'reporting.saved_view', targetId: id, detail: { dataset: ds } });
    return view(r.rows[0]!, a);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new DomainError('DUPLICATE', 'you already have a saved view with this name');
    throw e;
  }
}

export async function listViews(tx: Tx, a: ReportAccess): Promise<SavedView[]> {
  const p = new Params();
  const r = await tx.query(`SELECT ${COLS} FROM reporting.saved_view WHERE status = 'ACTIVE' AND ${visibleSql(p, a)} ORDER BY lower(name)`, p.list);
  return r.rows.map((x) => view(x, a));
}

async function load(tx: Tx, a: ReportAccess, id: string): Promise<SavedView> {
  requireUuid(id, 'id');
  const p = new Params();
  const r = await tx.query(`SELECT ${COLS} FROM reporting.saved_view WHERE id = ${p.add(id)}::uuid AND status = 'ACTIVE' AND ${visibleSql(p, a)}`, p.list);
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'saved view not found');
  return view(r.rows[0], a);
}
export const getView = load;

export async function updateView(tx: Tx, a: ReportAccess, id: string, body: unknown, expectedVersion: number): Promise<SavedView> {
  const cur = await load(tx, a, id);
  if (!cur.mine) throw new DomainError('FORBIDDEN', 'only the owner can change a saved view');
  const b = readBody(body, true);
  if (b.definition !== undefined) compileView(b.definition, a);
  try {
    const r = await tx.query(
      `UPDATE reporting.saved_view SET name = coalesce($2, name), definition = coalesce($3::jsonb, definition), dataset = coalesce($4, dataset), shared_roles = coalesce($5::text[], shared_roles),
              version = version + 1, updated_at = now() WHERE id = $1 AND version = $6 RETURNING ${COLS}`,
      [
        id,
        b.name ?? null,
        b.definition === undefined ? null : JSON.stringify(b.definition),
        b.definition === undefined ? null : (b.definition as ViewDefinition).dataset,
        b.sharedRoles ?? null,
        expectedVersion,
      ],
    );
    if (!r.rows[0])
      throw new DomainError('STALE_VERSION', 'the view was changed by someone else; reload and try again', { currentVersion: (await load(tx, a, id)).version });
    await writeAudit(tx, { action: 'reports.view.update', targetType: 'reporting.saved_view', targetId: id });
    return view(r.rows[0], a);
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw new DomainError('DUPLICATE', 'you already have a saved view with this name');
    throw e;
  }
}

export async function archiveView(tx: Tx, a: ReportAccess, id: string): Promise<{ id: string; status: 'ARCHIVED' }> {
  const cur = await load(tx, a, id);
  if (!cur.mine && !can(a, 'identity.security.manage')) throw new DomainError('FORBIDDEN', 'only the owner can remove a saved view');
  await tx.query(`UPDATE reporting.saved_view SET status = 'ARCHIVED', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
  await writeAudit(tx, { action: 'reports.view.archive', targetType: 'reporting.saved_view', targetId: id });
  return { id, status: 'ARCHIVED' };
}

/** Runs a saved view the caller may see, under the caller's own permissions (a shared view that uses a field the caller lacks fails, it does not leak). */
export async function runView(tx: Tx, a: ReportAccess, id: string) {
  const v = await load(tx, a, id);
  return { view: { id: v.id, name: v.name }, ...(await runDefinition(tx, a, v.definition)) };
}
