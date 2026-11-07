import { cmp, dec, toFixed } from './decimal.ts';
import { DomainError } from './errors.ts';
import { UUID_RE } from './ids.ts';

// Request-body reader shared by the modules built after M06 (customer, credit, sales). Same rules as the readers inside M03 and M06: an allow-list (unknown keys are errors: a
// mass-assignment guard), exact decimals as strings, errors collected and thrown together as one VALIDATION_FAILED with field errors.

export interface FieldError {
  field: string;
  message: string;
}
export function validationError(errors: FieldError[]): DomainError {
  return new DomainError('VALIDATION_FAILED', errors.map((e) => `${e.field}: ${e.message}`).join('; '), { errors });
}
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
export const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export class Reader {
  readonly errs: FieldError[] = [];
  readonly body: Record<string, unknown>;
  private readonly prefix: string;
  constructor(body: unknown, allowed: readonly string[], prefix = '') {
    this.prefix = prefix;
    if (!isObj(body)) {
      this.errs.push({ field: prefix || 'body', message: 'must be a JSON object' });
      this.body = {};
      return;
    }
    this.body = body;
    for (const k of Object.keys(body)) if (!allowed.includes(k)) this.errs.push({ field: this.f(k), message: 'is not an accepted field' });
  }
  private f(k: string): string {
    return this.prefix ? `${this.prefix}.${k}` : k;
  }
  has(k: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.body, k);
  }
  private err(k: string, message: string): undefined {
    this.errs.push({ field: this.f(k), message });
    return undefined;
  }
  fail(k: string, message: string): void {
    this.errs.push({ field: this.f(k), message });
  }
  str(
    k: string,
    o: {
      min?: number;
      max: number;
      pattern?: RegExp;
      msg?: string;
      upper?: boolean;
      nullable?: boolean;
      required?: boolean;
      /** Rewrites the trimmed text before it is measured and matched (for example a mobile typed as "+91 90000 66120"). */
      normalize?: (v: string) => string;
      /** Extra rule after the pattern: return a message to reject the value. */
      check?: (v: string) => string | null;
    },
  ): string | null | undefined {
    if (!this.has(k)) return o.required ? this.err(k, 'is required') : undefined;
    const raw = this.body[k];
    if (raw === null) return o.nullable ? null : this.err(k, 'is required');
    if (typeof raw !== 'string') return this.err(k, 'must be text');
    let v = raw.trim();
    if (o.upper) v = v.toUpperCase();
    if (o.normalize) v = o.normalize(v);
    if (v === '' && o.nullable) return null;
    if (v.length < (o.min ?? 1) || v.length > o.max) return this.err(k, `must be ${o.min ?? 1}-${o.max} characters`);
    if (o.pattern && !o.pattern.test(v)) return this.err(k, o.msg ?? 'has an invalid format');
    const bad = o.check?.(v);
    if (bad) return this.err(k, bad);
    return v;
  }
  bool(k: string): boolean | undefined {
    if (!this.has(k)) return undefined;
    return typeof this.body[k] === 'boolean' ? (this.body[k] as boolean) : this.err(k, 'must be true or false');
  }
  int(k: string, min: number, max: number, o: { nullable?: boolean } = {}): number | null | undefined {
    if (!this.has(k)) return undefined;
    const v = this.body[k];
    if (v === null && o.nullable) return null;
    return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? v : this.err(k, `must be a whole number from ${min} to ${max}`);
  }
  date(k: string, o: { nullable?: boolean; required?: boolean } = {}): string | null | undefined {
    if (!this.has(k)) return o.required ? this.err(k, 'is required') : undefined;
    const v = this.body[k];
    if (v === null) return o.nullable ? null : this.err(k, 'is required');
    return isIsoDate(v) ? v : this.err(k, 'must be a date (YYYY-MM-DD)');
  }
  oneOf<T extends string>(k: string, list: readonly T[], required = false): T | undefined {
    if (!this.has(k)) return required ? this.err(k, 'is required') : undefined;
    const v = this.body[k];
    return typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : this.err(k, `must be one of ${list.join(', ')}`);
  }
  uuid(k: string, o: { nullable?: boolean; required?: boolean } = {}): string | null | undefined {
    if (!this.has(k)) return o.required ? this.err(k, 'is required') : undefined;
    const v = this.body[k];
    if (v === null) return o.nullable ? null : this.err(k, 'is required');
    return typeof v === 'string' && UUID_RE.test(v) ? v : this.err(k, 'must be an id (uuid)');
  }
  /** Exact non-negative decimal as a canonical string with exactly `dp` decimals. Strings are preferred; JSON numbers are accepted but never used in arithmetic. */
  decimal(k: string, o: { dp: number; max?: string; positive?: boolean; nullable?: boolean; required?: boolean }): string | null | undefined {
    if (!this.has(k)) return o.required ? this.err(k, 'is required') : undefined;
    const raw = this.body[k];
    if (raw === null) return o.nullable ? null : this.err(k, 'is required');
    const s = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
    if (!/^\d{1,12}(\.\d{1,9})?$/.test(s)) return this.err(k, 'must be a non-negative number without exponent, e.g. 125.50');
    const frac = s.split('.')[1] ?? '';
    if (frac.length > o.dp) return this.err(k, `can have at most ${o.dp} decimal places`);
    const v = dec(s);
    if (o.positive && v <= 0n) return this.err(k, 'must be greater than 0');
    if (o.max !== undefined && cmp(v, dec(o.max)) > 0) return this.err(k, `must not exceed ${o.max}`);
    return toFixed(v, o.dp);
  }
  arr(k: string, max: number, o: { required?: boolean; min?: number } = {}): unknown[] | undefined {
    if (!this.has(k)) return o.required ? this.err(k, 'is required') : undefined;
    const v = this.body[k];
    if (!Array.isArray(v)) return this.err(k, 'must be a list');
    if (v.length > max) return this.err(k, `can have at most ${max} entries`);
    if (v.length < (o.min ?? 0)) return this.err(k, `needs at least ${o.min} entr${o.min === 1 ? 'y' : 'ies'}`);
    return v;
  }
  done(): void {
    if (this.errs.length) throw validationError(this.errs);
  }
}
