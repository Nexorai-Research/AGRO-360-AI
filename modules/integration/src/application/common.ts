import { DomainError, UUID_RE } from '#kernel';

export const fail = (code: string, message: string, details?: Record<string, unknown>): DomainError => new DomainError(code, message, details);
export const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} not found`);
export const bad = (field: string, message: string): DomainError =>
  new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
export function assertId(id: unknown, what: string): asserts id is string {
  if (typeof id !== 'string' || !UUID_RE.test(id)) throw notFound(what);
}
export const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
export const text = (v: unknown, field: string, min: number, max: number): string => {
  if (typeof v !== 'string' || v.trim().length < min || v.trim().length > max) throw bad(field, `must be ${min} to ${max} characters`);
  return v.trim();
};
export const optText = (v: unknown, field: string, max: number): string | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.trim().length > max) throw bad(field, `must be at most ${max} characters`);
  return v.trim();
};
export const int = (v: unknown, field: string, min: number, max: number): number => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isInteger(n) || n < min || n > max) throw bad(field, `must be a whole number from ${min} to ${max}`);
  return n;
};
export const isoDate = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw bad(field, 'must be a date (YYYY-MM-DD)');
  return v;
};
export const iso = (d: unknown): string | null => (d instanceof Date ? d.toISOString() : d === null || d === undefined ? null : String(d));
