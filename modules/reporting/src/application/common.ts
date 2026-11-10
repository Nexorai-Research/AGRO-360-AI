import { DomainError } from '#kernel';
import type { Tx } from '#kernel';

// Helpers shared by the M13 report files. Every report reads the reporting.ds_* views (migration 0031); a branch-restricted user is limited in SQL, never after the fact.

/** What the caller may do and see. `scope` empty = every branch; `perms` are the permission codes the API resolved; `roles` are the system role keys (saved-view sharing). */
export interface ReportAccess {
  scope: readonly string[];
  perms: readonly string[];
  roles?: readonly string[];
  userId?: string | undefined;
}
export const can = (a: ReportAccess, perm: string): boolean => a.perms.includes(perm);
/** Cost and margin need `reports.financial` (D2906 section 6). */
export const canMargin = (a: ReportAccess): boolean => can(a, 'reports.financial');
/** Named customers need `customer.view`; without it a customer shows as an anonymous code (PII is masked per role). */
export const canSeeCustomers = (a: ReportAccess): boolean => can(a, 'customer.view');

export const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
export const fieldError = (field: string, message: string): DomainError =>
  new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
export const isRealDate = (v: string): boolean =>
  ISO_RE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;

export const today = async (tx: Tx): Promise<string> =>
  (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;

export interface Range {
  from: string;
  to: string;
}
export const shiftDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const daysIn = (r: Range): number => Math.round((Date.parse(`${r.to}T00:00:00Z`) - Date.parse(`${r.from}T00:00:00Z`)) / 86_400_000) + 1;

/** from / to as dates; missing = the last `defaultDays` days up to today. At most 5 years, from <= to. */
export function resolveRange(f: { from?: string | undefined; to?: string | undefined }, todayIso: string, defaultDays = 30): Range {
  const to = f.to ?? todayIso;
  const from = f.from ?? shiftDays(to, -(defaultDays - 1));
  if (!isRealDate(to)) throw fieldError('to', 'must be a date (YYYY-MM-DD)');
  if (!isRealDate(from)) throw fieldError('from', 'must be a date (YYYY-MM-DD)');
  if (from > to) throw fieldError('from', 'cannot be after the end date');
  if (daysIn({ from, to }) > 1830) throw fieldError('from', 'the period can be at most 5 years');
  return { from, to };
}
/** The period of the same length that ends the day before `r` starts. */
export const previousRange = (r: Range): Range => {
  const n = daysIn(r);
  return { from: shiftDays(r.from, -n), to: shiftDays(r.from, -1) };
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function requireUuid(v: string | undefined, field: string): string | undefined {
  if (v === undefined || v === '') return undefined;
  if (!UUID.test(v)) throw fieldError(field, 'must be an id');
  return v;
}
export function limitOf(v: number | undefined, def = 200, max = 5000): number {
  if (v === undefined) return def;
  if (!Number.isInteger(v) || v < 1 || v > max) throw fieldError('limit', `must be a whole number from 1 to ${max}`);
  return v;
}
export function oneOf<T extends string>(v: string | undefined, list: readonly T[], field: string, def: T): T {
  if (v === undefined || v === '') return def;
  if (!(list as readonly string[]).includes(v)) throw fieldError(field, `must be one of ${list.join(', ')}`);
  return v as T;
}

/** Positional parameters for a dynamic WHERE clause. `add` returns the `$n` placeholder. */
export class Params {
  readonly list: unknown[] = [];
  add(v: unknown): string {
    this.list.push(v);
    return `$${this.list.length}`;
  }
}
/** `AND col = ANY(scope)` for a branch-restricted user, plus an optional single-branch filter that must lie inside the scope. */
export function branchClause(p: Params, col: string, a: ReportAccess, branchId?: string): string {
  let sql = '';
  if (branchId) {
    if (a.scope.length > 0 && !a.scope.includes(branchId)) throw new DomainError('NOT_FOUND', 'branch not found');
    sql += ` AND ${col} = ${p.add(branchId)}::uuid`;
  }
  if (a.scope.length > 0) sql += ` AND ${col} = ANY(${p.add([...a.scope])}::uuid[])`;
  return sql;
}

export const num = (v: unknown): string => (v === null || v === undefined ? '0' : String(v));
/** a / b as a percentage with one decimal, null when b is zero (never a made-up number). */
export function pct(a: string | number, b: string | number): string | null {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || y === 0) return null;
  return (Math.round((x / y) * 1000) / 10).toFixed(1);
}
export function changePct(now: string | number, before: string | number): string | null {
  const x = Number(now);
  const y = Number(before);
  if (!Number.isFinite(x) || !Number.isFinite(y) || y === 0) return null;
  return (Math.round(((x - y) / Math.abs(y)) * 1000) / 10).toFixed(1);
}
/** A short anonymous label for a customer the viewer may not see by name. */
export const maskedCustomer = (id: string | null | undefined): string => (id ? `Customer ${id.slice(-4).toUpperCase()}` : 'Walk-in');

/** Column definition of a report: key in the row, heading, whether it needs a permission (left out otherwise). */
export interface ReportColumn {
  key: string;
  label: string;
  permission?: string;
}
export const columnsFor = (cols: readonly ReportColumn[], a: ReportAccess): { key: string; label: string }[] =>
  cols.filter((c) => !c.permission || can(a, c.permission)).map(({ key, label }) => ({ key, label }));
