import { DomainError, Reader, add, dec, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { checkStructure, computeMonthly } from '../domain/formula.ts';
import type { MonthlyAmount, StructureLine } from '../domain/formula.ts';
import { assertId, audit, can, emit, fieldError, notFound, staleVersion } from './common.ts';
import type { HrAccess } from './common.ts';
import { getEmployee } from './employees.ts';

// UC-216 salary. Components are named earnings and deductions (statutory ones are only LABELLED: no rate is built in, S01-OD-01). A structure is a reusable set of lines; a value is a fixed amount,
// "40 of BASIC" or a formula in the restricted expression language (parsed, never run as code). Assigning a structure to an employee COPIES the resolved lines with an effective date and the rows are
// append-only, so a later change of the structure or a revision never alters what a past payroll run used.

export interface ComponentView {
  id: string;
  code: string;
  name: string;
  kind: 'EARNING' | 'DEDUCTION';
  statutory: boolean;
  prorate: boolean;
  active: boolean;
}
const cview = (r: Record<string, unknown>): ComponentView => ({
  id: r.id as string,
  code: r.code as string,
  name: r.name as string,
  kind: r.kind as ComponentView['kind'],
  statutory: r.statutory as boolean,
  prorate: r.prorate as boolean,
  active: r.active as boolean,
});
const C_COLS = `id::text, code, name, kind, statutory, prorate, active`;
export async function listComponents(tx: Tx): Promise<ComponentView[]> {
  return (await tx.query(`SELECT ${C_COLS} FROM hr.salary_component ORDER BY kind, code`)).rows.map(cview);
}
export async function createComponent(tx: Tx, body: unknown): Promise<ComponentView> {
  const r = new Reader(body, ['code', 'name', 'kind', 'statutory', 'prorate']);
  const code = r.str('code', {
    min: 2,
    max: 20,
    required: true,
    upper: true,
    pattern: /^[A-Z][A-Z0-9_]{1,19}$/,
    msg: 'capital letters, digits and underscore, starting with a letter',
  });
  const name = r.str('name', { min: 2, max: 80, required: true });
  const kind = r.oneOf('kind', ['EARNING', 'DEDUCTION'] as const, true);
  const statutory = r.bool('statutory');
  const prorate = r.bool('prorate');
  r.done();
  if (['MIN', 'MAX', 'ROUND', 'ABS'].includes(code!)) throw fieldError('code', `${code} is a formula function and cannot be a component code`);
  const dup = await tx.query(`SELECT 1 FROM hr.salary_component WHERE code = $1`, [code]);
  if (dup.rows[0]) throw new DomainError('DUPLICATE', `component ${code} already exists`);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO hr.salary_component (tenant_id, id, code, name, kind, statutory, prorate) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [id, code, name, kind, statutory ?? false, prorate ?? kind === 'EARNING'],
  );
  await audit(tx, 'hr.salary_component.create', 'hr.salary_component', id, { code, kind });
  return cview((await tx.query(`SELECT ${C_COLS} FROM hr.salary_component WHERE id = $1`, [id])).rows[0]!);
}
export async function updateComponent(tx: Tx, id: string, body: unknown): Promise<ComponentView> {
  assertId(id, 'component');
  const r = new Reader(body, ['name', 'statutory', 'prorate', 'active']);
  const name = r.str('name', { min: 2, max: 80 });
  const statutory = r.bool('statutory');
  const prorate = r.bool('prorate');
  const active = r.bool('active');
  r.done();
  const u = await tx.query(
    `UPDATE hr.salary_component SET name = coalesce($2, name), statutory = coalesce($3, statutory), prorate = coalesce($4, prorate), active = coalesce($5, active) WHERE id = $1 RETURNING ${C_COLS}`,
    [id, name ?? null, statutory ?? null, prorate ?? null, active ?? null],
  );
  if (!u.rows[0]) throw notFound('component');
  await audit(tx, 'hr.salary_component.update', 'hr.salary_component', id);
  return cview(u.rows[0]);
}

// ---- structures -----------------------------------------------------------------------------------------------------------------------------------
export interface StructureView {
  id: string;
  name: string;
  active: boolean;
  version: number;
  lines: (StructureLine & { componentId: string })[];
  monthly?: { lines: MonthlyAmount[]; gross: string; deductions: string; net: string };
}
async function linesOf(tx: Tx, structureId: string): Promise<(StructureLine & { componentId: string })[]> {
  const r = await tx.query(
    `SELECT l.component_id::text, c.code, c.name, c.kind, l.calc_type, l.value, c.prorate, l.sort_order FROM hr.salary_structure_line l
       JOIN hr.salary_component c ON c.tenant_id = l.tenant_id AND c.id = l.component_id WHERE l.structure_id = $1 ORDER BY l.sort_order, c.code`,
    [structureId],
  );
  return r.rows.map((x) => ({
    componentId: x.component_id,
    code: x.code,
    name: x.name,
    kind: x.kind,
    calcType: x.calc_type,
    value: x.value,
    prorate: x.prorate,
    sort: x.sort_order,
  }));
}
function totals(lines: readonly MonthlyAmount[]): { gross: string; deductions: string; net: string } {
  const sum = (k: string): bigint => lines.filter((l) => l.kind === k).reduce((a, l) => add(a, dec(l.amount)), 0n);
  const g = sum('EARNING');
  const d = sum('DEDUCTION');
  return { gross: toFixed(g, 2), deductions: toFixed(d, 2), net: toFixed(g - d, 2) };
}
export const monthlyTotals = totals;
export async function listStructures(tx: Tx): Promise<StructureView[]> {
  const r = await tx.query(`SELECT id::text, name, active, version FROM hr.salary_structure ORDER BY name`);
  const out: StructureView[] = [];
  for (const s of r.rows) out.push({ id: s.id, name: s.name, active: s.active, version: s.version, lines: await linesOf(tx, s.id) });
  return out;
}
export async function getStructure(tx: Tx, id: string): Promise<StructureView> {
  assertId(id, 'salary structure');
  const s = (await tx.query(`SELECT id::text, name, active, version FROM hr.salary_structure WHERE id = $1`, [id])).rows[0];
  if (!s) throw notFound('salary structure');
  const lines = await linesOf(tx, id);
  let monthly: StructureView['monthly'];
  try {
    const m = computeMonthly(lines);
    monthly = { lines: m, ...totals(m) };
  } catch {
    monthly = undefined;
  }
  return { id: s.id, name: s.name, active: s.active, version: s.version, lines, ...(monthly ? { monthly } : {}) };
}

async function parseLines(tx: Tx, r: Reader): Promise<(StructureLine & { componentId: string })[]> {
  const raw = r.arr('lines', 40, { required: true, min: 1 }) ?? [];
  const comps = new Map((await listComponents(tx)).map((c) => [c.code, c]));
  const out: (StructureLine & { componentId: string })[] = [];
  const seen = new Set<string>();
  raw.forEach((x, i) => {
    const l = new Reader(x, ['code', 'calcType', 'value'], `lines[${i}]`);
    const code = l.str('code', { min: 2, max: 20, required: true, upper: true });
    const calcType = l.oneOf('calcType', ['FIXED', 'PERCENT', 'FORMULA'] as const, true);
    const value = l.str('value', { min: 1, max: 300, required: true });
    r.errs.push(...l.errs);
    if (!code || !calcType || !value) return;
    const c = comps.get(code);
    if (!c) return void r.fail(`lines[${i}].code`, `${code} is not a salary component`);
    if (!c.active) return void r.fail(`lines[${i}].code`, `${code} is switched off`);
    if (seen.has(code)) return void r.fail(`lines[${i}].code`, `${code} appears twice`);
    seen.add(code);
    out.push({ componentId: c.id, code, name: c.name, kind: c.kind, calcType, value, prorate: c.prorate, sort: i });
  });
  return out;
}
function assertStructure(r: Reader, lines: readonly StructureLine[]): void {
  for (const e of checkStructure(lines)) {
    const i = lines.findIndex((l) => l.code === e.code);
    r.fail(`lines[${Math.max(i, 0)}].value`, `${e.code}: ${e.message}`);
  }
}

export async function createStructure(tx: Tx, body: unknown, userId?: string): Promise<StructureView> {
  const r = new Reader(body, ['name', 'lines']);
  const name = r.str('name', { min: 2, max: 80, required: true });
  const lines = await parseLines(tx, r);
  if (!r.errs.length) assertStructure(r, lines);
  r.done();
  const dup = await tx.query(`SELECT 1 FROM hr.salary_structure WHERE lower(name) = lower($1)`, [name]);
  if (dup.rows[0]) throw new DomainError('DUPLICATE', `a structure named "${name}" already exists`);
  const id = uuidv7();
  await tx.query(`INSERT INTO hr.salary_structure (tenant_id, id, name, created_by) VALUES (shared.current_tenant(), $1, $2, $3)`, [id, name, userId ?? null]);
  for (const l of lines)
    await tx.query(
      `INSERT INTO hr.salary_structure_line (tenant_id, structure_id, component_id, calc_type, value, sort_order) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`,
      [id, l.componentId, l.calcType, l.value, l.sort],
    );
  await audit(tx, 'hr.salary_structure.create', 'hr.salary_structure', id, { name, lines: lines.length });
  return getStructure(tx, id);
}
/** Replaces the lines. Employees already assigned keep the snapshot they were given; assign again from a date to move them. */
export async function updateStructure(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<StructureView> {
  const cur = await getStructure(tx, id);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const r = new Reader(body, ['name', 'active', 'lines', 'expectedVersion']);
  const name = r.str('name', { min: 2, max: 80 });
  const active = r.bool('active');
  const lines = r.has('lines') ? await parseLines(tx, r) : null;
  if (lines && !r.errs.length) assertStructure(r, lines);
  r.done();
  const u = await tx.query(
    `UPDATE hr.salary_structure SET name = coalesce($2, name), active = coalesce($3, active), version = version + 1 WHERE id = $1 AND version = $4 RETURNING id`,
    [id, name ?? null, active ?? null, expectedVersion],
  );
  if (!u.rows[0]) throw staleVersion((await getStructure(tx, id)).version);
  if (lines) {
    await tx.query(`DELETE FROM hr.salary_structure_line WHERE structure_id = $1`, [id]);
    for (const l of lines)
      await tx.query(
        `INSERT INTO hr.salary_structure_line (tenant_id, structure_id, component_id, calc_type, value, sort_order) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`,
        [id, l.componentId, l.calcType, l.value, l.sort],
      );
  }
  await audit(tx, 'hr.salary_structure.update', 'hr.salary_structure', id);
  return getStructure(tx, id);
}

// ---- assignment ---------------------------------------------------------------------------------------------------------------------------------------
export interface EmployeeSalaryView {
  id: string;
  employeeId: string;
  structureId: string | null;
  structureName: string | null;
  effectiveFrom: string;
  reason: string | null;
  lines: StructureLine[];
  monthly: MonthlyAmount[];
  gross: string;
  deductions: string;
  net: string;
}
function salaryView(r: Record<string, unknown>): EmployeeSalaryView {
  const lines = r.lines as StructureLine[];
  const m = computeMonthly(lines);
  return {
    id: r.id as string,
    employeeId: r.employee_id as string,
    structureId: (r.structure_id as string | null) ?? null,
    structureName: (r.structure_name as string | null) ?? null,
    effectiveFrom: r.d as string,
    reason: (r.reason as string | null) ?? null,
    lines,
    monthly: m,
    ...totals(m),
  };
}
const S_COLS = `s.id::text, s.employee_id::text, s.structure_id::text, st.name AS structure_name, to_char(s.effective_from,'YYYY-MM-DD') AS d, s.reason, s.lines`;
const S_FROM = `FROM hr.employee_salary s LEFT JOIN hr.salary_structure st ON st.tenant_id = s.tenant_id AND st.id = s.structure_id`;

/** Salary history of an employee, newest first. Restricted: hr.salary.view. */
export async function salaryHistory(tx: Tx, a: HrAccess, employeeId: string): Promise<EmployeeSalaryView[]> {
  if (!can(a, 'hr.salary.view')) throw new DomainError('FORBIDDEN', 'salary details are restricted');
  await getEmployee(tx, a, employeeId);
  const r = await tx.query(`SELECT ${S_COLS} ${S_FROM} WHERE s.employee_id = $1 ORDER BY s.effective_from DESC`, [employeeId]);
  return r.rows.map(salaryView);
}
/** The salary in force on a date (no access check: payroll uses it). Null when none is assigned yet. */
export async function salaryOn(tx: Tx, employeeId: string, onDate: string): Promise<EmployeeSalaryView | null> {
  const r = await tx.query(`SELECT ${S_COLS} ${S_FROM} WHERE s.employee_id = $1 AND s.effective_from <= $2::date ORDER BY s.effective_from DESC LIMIT 1`, [
    employeeId,
    onDate,
  ]);
  return r.rows[0] ? salaryView(r.rows[0]) : null;
}

/**
 * Assign a structure (optionally with per-employee values for some components) from a date. A revision is a new row from a later date; the same date twice is refused because nothing is edited.
 */
export async function assignSalary(tx: Tx, a: HrAccess, employeeId: string, body: unknown): Promise<EmployeeSalaryView> {
  const emp = await getEmployee(tx, a, employeeId);
  if (emp.status === 'EXITED') throw new DomainError('EMPLOYEE_EXITED', 'an exited employee cannot be given a salary');
  const r = new Reader(body, ['structureId', 'effectiveFrom', 'overrides', 'reason']);
  const structureId = r.uuid('structureId', { required: true });
  const from = r.date('effectiveFrom', { required: true });
  const reason = r.str('reason', { max: 300, nullable: true });
  const overrides: Record<string, string> = {};
  if (r.has('overrides')) {
    const o = r.body.overrides;
    if (typeof o !== 'object' || o === null || Array.isArray(o)) r.fail('overrides', 'must be an object of component code to amount');
    else
      for (const [k, v] of Object.entries(o as Record<string, unknown>)) {
        if (typeof v !== 'string' && typeof v !== 'number') r.fail('overrides', `${k}: must be an amount`);
        else if (!/^\d+(\.\d{1,4})?$/.test(String(v))) r.fail('overrides', `${k}: must be an amount like 25000 or 1500.50`);
        else overrides[k.toUpperCase()] = String(v);
      }
  }
  r.done();
  if (from! < emp.joinDate) throw fieldError('effectiveFrom', 'cannot be before the joining date');
  const st = await getStructure(tx, structureId!);
  if (!st.active) throw fieldError('structureId', 'this structure is switched off');
  for (const k of Object.keys(overrides)) if (!st.lines.some((l) => l.code === k)) throw fieldError('overrides', `${k} is not in the structure`);
  const lines: StructureLine[] = st.lines.map((l) => ({
    code: l.code,
    name: l.name,
    kind: l.kind,
    calcType: overrides[l.code] ? 'FIXED' : l.calcType,
    value: overrides[l.code] ?? l.value,
    prorate: l.prorate,
    sort: l.sort,
  }));
  const bad = checkStructure(lines);
  if (bad.length) throw fieldError('overrides', `${bad[0]!.code}: ${bad[0]!.message}`);
  const dup = await tx.query(`SELECT 1 FROM hr.employee_salary WHERE employee_id = $1 AND effective_from = $2::date`, [employeeId, from]);
  if (dup.rows[0]) throw new DomainError('DUPLICATE', `a salary already starts on ${from}; choose a later date for a revision`);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO hr.employee_salary (tenant_id, id, employee_id, structure_id, effective_from, lines, reason, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4::date, $5::jsonb, $6, $7)`,
    [id, employeeId, structureId, from, JSON.stringify(lines), reason ?? null, a.userId ?? null],
  );
  await audit(tx, 'hr.salary.assign', 'hr.employee_salary', id, { employeeId, effectiveFrom: from, structureId });
  await emit(tx, 'hr.employee_salary', id, 'SalaryAssigned', { employeeId, effectiveFrom: from });
  return (await salaryOn(tx, employeeId, from!))!;
}
