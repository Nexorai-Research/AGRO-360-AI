import { DomainError, UUID_RE, add, cmp, dec, mul, toFixed } from '#kernel';

// M04 rules from the refined UC spec (UC-046..065) and D2901. Values are those stated there; anything the source leaves open is marked PROPOSED and recorded in
// ADR 0006 (M04-OD-*), never silently decided. Everything here is pure: no database, no clock.

export interface FieldError {
  field: string;
  message: string;
}
export function validationError(errors: FieldError[]): DomainError {
  return new DomainError('VALIDATION_FAILED', errors.map((e) => `${e.field}: ${e.message}`).join('; '), { errors });
}
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// ---- vocabularies ---------------------------------------------------------------------------------------------------------------------
/** UC-063 "Insecticide, Fertilizer, Seed, None": PESTICIDE is the licence category M03 keeps for insecticides/fungicides/herbicides, so the flag maps 1:1 to a licence. */
export const REGULATED_TYPES = ['NONE', 'FERTILIZER', 'PESTICIDE', 'SEED'] as const;
export type RegulatedType = (typeof REGULATED_TYPES)[number];
export const PRODUCT_STATUSES = ['ACTIVE', 'INACTIVE', 'ARCHIVED'] as const;
export const FORMULATIONS = ['EC', 'WP', 'SC', 'SL', 'WG', 'DP', 'GR', 'FS', 'OTHER'] as const;
export const PRICE_KINDS = ['RETAIL', 'WHOLESALE', 'DEALER', 'SPECIAL'] as const;
export const ASSIGNMENT_SCOPES = ['CUSTOMER', 'CUSTOMER_CATEGORY'] as const;
export const MAX_CATEGORY_LEVEL = 4;
export const MAX_IMPORT_ROWS = 10_000;
export const MAX_EXPORT_ROWS = 10_000;

/** UC-046 default tree. HSN and GST are NOT pre-filled (tax is a tax-advisor decision, M03-OD-12). Batch/expiry/regulated defaults follow UC-055/056/063. */
export interface DefaultCategory {
  name: string;
  batch: boolean;
  expiry: boolean;
  regulated: RegulatedType;
  children?: readonly DefaultCategory[];
}
const cat = (name: string, batch: boolean, expiry: boolean, regulated: RegulatedType, children?: readonly DefaultCategory[]): DefaultCategory => ({
  name,
  batch,
  expiry,
  regulated,
  ...(children ? { children } : {}),
});
export const DEFAULT_CATEGORIES: readonly DefaultCategory[] = [
  cat('Seeds', true, true, 'SEED'),
  cat('Fertilizers', true, false, 'FERTILIZER', [
    cat('Straight', true, false, 'FERTILIZER'),
    cat('Complex', true, false, 'FERTILIZER'),
    cat('Water Soluble', true, false, 'FERTILIZER'),
    cat('Micronutrients', true, false, 'FERTILIZER'),
    cat('Organic and Bio', true, false, 'FERTILIZER'),
  ]),
  cat('Crop Protection', true, true, 'PESTICIDE', [
    cat('Insecticides', true, true, 'PESTICIDE'),
    cat('Fungicides', true, true, 'PESTICIDE'),
    cat('Herbicides', true, true, 'PESTICIDE'),
    cat('Bio-pesticides', true, true, 'PESTICIDE'),
  ]),
  cat('Plant Growth Regulators', false, false, 'NONE'),
  cat('Animal Feed', false, false, 'NONE'),
  cat('Farm Implements and Tools', false, false, 'NONE'),
  cat('Irrigation', false, false, 'NONE'),
  cat('Others', false, false, 'NONE'),
];
/** Agro units (UC-051). Precision = decimals a quantity in that unit may carry (D2901 rule 3). */
export const DEFAULT_UOMS: readonly { code: string; name: string; precision: number }[] = [
  { code: 'BAG', name: 'Bag', precision: 0 },
  { code: 'KG', name: 'Kilogram', precision: 3 },
  { code: 'G', name: 'Gram', precision: 0 },
  { code: 'TONNE', name: 'Tonne', precision: 3 },
  { code: 'L', name: 'Litre', precision: 3 },
  { code: 'ML', name: 'Millilitre', precision: 0 },
  { code: 'PKT', name: 'Packet', precision: 0 },
  { code: 'PC', name: 'Piece', precision: 0 },
];

// ---- patterns ---------------------------------------------------------------------------------------------------------------------------
const HSN_RE = /^[0-9]{4}([0-9]{2}([0-9]{2})?)?$/;
const TAX_CODE_RE = /^[A-Z0-9_]{2,20}$/;
const PHONE_RE = /^[0-9+() -]{6,20}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
export const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

// ---- field reader -----------------------------------------------------------------------------------------------------------------------
/**
 * Validates a JSON body against an allow-list (unknown keys are errors: mass-assignment guard). Getters return `undefined` when the key is absent, `null` for an
 * explicit null (only where allowed), else the validated value. Errors accumulate; `done()` throws them all at once (400 with field errors).
 */
export class Reader {
  readonly errs: FieldError[] = [];
  readonly body: Record<string, unknown>;
  constructor(body: unknown, allowed: readonly string[]) {
    if (!isObj(body)) {
      this.errs.push({ field: 'body', message: 'must be a JSON object' });
      this.body = {};
      return;
    }
    this.body = body;
    for (const k of Object.keys(body)) if (!allowed.includes(k)) this.errs.push({ field: k, message: 'is not an accepted field' });
  }
  has(k: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.body, k);
  }
  private err(k: string, message: string): undefined {
    this.errs.push({ field: k, message });
    return undefined;
  }
  fail(k: string, message: string): void {
    this.errs.push({ field: k, message });
  }
  str(
    k: string,
    o: { min?: number; max: number; pattern?: RegExp; msg?: string; upper?: boolean; nullable?: boolean; required?: boolean },
  ): string | null | undefined {
    if (!this.has(k)) return o.required ? this.err(k, 'is required') : undefined;
    const raw = this.body[k];
    if (raw === null) return o.nullable ? null : this.err(k, 'is required');
    if (typeof raw !== 'string') return this.err(k, 'must be text');
    let v = raw.trim();
    if (o.upper) v = v.toUpperCase();
    if (v === '' && o.nullable) return null;
    if (v.length < (o.min ?? 1) || v.length > o.max) return this.err(k, `must be ${o.min ?? 1}-${o.max} characters`);
    if (o.pattern && !o.pattern.test(v)) return this.err(k, o.msg ?? 'has an invalid format');
    return v;
  }
  bool(k: string, required = false): boolean | undefined {
    if (!this.has(k)) return required ? this.err(k, 'is required') : undefined;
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
  /** Exact decimal as a canonical string with exactly `dp` decimals. JSON numbers are accepted but never used in arithmetic; strings are preferred. */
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
  arr(k: string, max: number, o: { required?: boolean } = {}): unknown[] | undefined {
    if (!this.has(k)) return o.required ? this.err(k, 'is required') : undefined;
    const v = this.body[k];
    if (!Array.isArray(v)) return this.err(k, 'must be a list');
    if (v.length > max) return this.err(k, `can have at most ${max} entries`);
    return v;
  }
  done(): void {
    if (this.errs.length) throw validationError(this.errs);
  }
}
const nonEmpty = (r: Reader, extra: readonly string[] = []): void => {
  if (Object.keys(r.body).filter((k) => k !== 'expectedVersion' && !extra.includes(k)).length === 0) r.fail('body', 'at least one field is required');
};

// ---- decimals ------------------------------------------------------------------------------------------------------------------------
export const decimalPlaces = (s: string): number => (s.split('.')[1] ?? '').length;
/** price * (100 + pct) / 100 rounded half away from zero to 4 decimals (UC-057 percent markup / discount from the default selling price). */
export function applyAdjustment(basePrice: string, adjustPct: string): string {
  const num = mul(dec(basePrice), add(dec('100'), dec(adjustPct)));
  const neg = num < 0n;
  const a = neg ? -num : num;
  const q = (a * 2n + 100n) / 200n; // divide by 100, rounding half away from zero (still scaled 1e9)
  return toFixed(neg ? -q : q, 4);
}
/** True when `qty` carries no more decimals than the unit allows (D2901 rule 3). */
export const quantityFitsPrecision = (qty: string, precision: number): boolean => decimalPlaces(qty) <= precision;

// ---- dates ---------------------------------------------------------------------------------------------------------------------------
/** UC-056: expiry = manufacturing date + shelf life in months, clamped to the last day of a shorter month (31 Jan + 1 month = 28/29 Feb). */
export function computeExpiry(mfgDate: string, shelfLifeMonths: number): string {
  if (!isIsoDate(mfgDate)) throw new DomainError('VALIDATION_FAILED', 'mfgDate must be a date (YYYY-MM-DD)');
  if (!Number.isInteger(shelfLifeMonths) || shelfLifeMonths < 1 || shelfLifeMonths > 240)
    throw new DomainError('VALIDATION_FAILED', 'shelfLifeMonths must be 1-240');
  const y = Number(mfgDate.slice(0, 4));
  const m = Number(mfgDate.slice(5, 7)) - 1;
  const d = Number(mfgDate.slice(8, 10));
  const total = m + shelfLifeMonths;
  const ty = y + Math.floor(total / 12);
  const tm = total % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ty, tm, Math.min(d, last))).toISOString().slice(0, 10);
}

// ---- EAN-13 (UC-059) ----------------------------------------------------------------------------------------------------------------------
export function ean13CheckDigit(first12: string): number {
  if (!/^[0-9]{12}$/.test(first12)) throw new DomainError('VALIDATION_FAILED', 'an EAN-13 body is 12 digits');
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(first12[i]) * (i % 2 === 0 ? 1 : 3);
  return (10 - (sum % 10)) % 10;
}
export const isValidEan13 = (code: string): boolean => /^[0-9]{13}$/.test(code) && ean13CheckDigit(code.slice(0, 12)) === Number(code[12]);
/**
 * Franchise-internal EAN-13: prefix 2 (GS1 "restricted circulation" 20-29, never issued to a manufacturer) + 11-digit sequence + check digit. Because manufacturers
 * cannot hold a 2x prefix, a generated code can never collide with a real product's barcode.
 */
export function internalEan13(sequence: number): string {
  if (!Number.isSafeInteger(sequence) || sequence < 1 || sequence > 99_999_999_999) throw new DomainError('VALIDATION_FAILED', 'barcode sequence out of range');
  const body = `2${String(sequence).padStart(11, '0')}`;
  return `${body}${ean13CheckDigit(body)}`;
}
export const isInternalEan13 = (code: string): boolean => /^2[0-9]{12}$/.test(code);
const L = ['0001101', '0011001', '0010011', '0111101', '0100011', '0110001', '0101111', '0111011', '0110111', '0001011'];
const G = ['0100111', '0110011', '0011011', '0100001', '0011101', '0111001', '0000101', '0010001', '0001001', '0010111'];
const R = ['1110010', '1100110', '1101100', '1000010', '1011100', '1001110', '1010000', '1000100', '1001000', '1110100'];
const PARITY = ['LLLLLL', 'LLGLGG', 'LLGGLG', 'LLGGGL', 'LGLLGG', 'LGGLLG', 'LGGGLL', 'LGLGLG', 'LGLGGL', 'LGGLGL'];
/** The 95 modules (as a 0/1 string) of an EAN-13 symbol. */
export function ean13Modules(code: string): string {
  if (!isValidEan13(code)) throw new DomainError('VALIDATION_FAILED', 'not a valid EAN-13');
  const parity = PARITY[Number(code[0])]!;
  let out = '101';
  for (let i = 0; i < 6; i++) out += (parity[i] === 'L' ? L : G)[Number(code[i + 1])]!;
  out += '01010';
  for (let i = 0; i < 6; i++) out += R[Number(code[i + 7])]!;
  return `${out}101`;
}
/** Self-contained SVG of the symbol (no external fonts or scripts). Quiet zones of 9 modules each side, as the standard asks. */
export function ean13Svg(code: string, o: { height?: number } = {}): string {
  const modules = ean13Modules(code);
  const h = o.height ?? 60;
  const rects: string[] = [];
  for (let i = 0; i < modules.length;) {
    if (modules[i] === '1') {
      let j = i;
      while (modules[j] === '1') j++;
      rects.push(`<rect x="${i + 9}" y="0" width="${j - i}" height="${h}"/>`);
      i = j;
    } else i++;
  }
  const w = 95 + 18;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h + 12}" role="img" aria-label="EAN-13 ${code}"><rect width="${w}" height="${h + 12}" fill="#fff"/><g fill="#000">${rects.join('')}</g><text x="${w / 2}" y="${h + 10}" font-size="9" text-anchor="middle" font-family="monospace" fill="#000">${code}</text></svg>`;
}

// ---- CSV (UC-061 / UC-062) ---------------------------------------------------------------------------------------------------------------
/** RFC 4180 reader: quoted fields, doubled quotes, CRLF/LF, BOM. Throws on an unterminated quote. */
export function parseCsv(text: string): string[][] {
  const s = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let touched = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += c;
    } else if (c === '"' && cell === '') {
      quoted = true;
      touched = true;
    } else if (c === ',') {
      row.push(cell);
      cell = '';
      touched = true;
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      if (touched || cell !== '') {
        row.push(cell);
        rows.push(row);
      }
      row = [];
      cell = '';
      touched = false;
    } else cell += c;
  }
  if (quoted) throw new DomainError('VALIDATION_FAILED', 'csv: a quoted value is not closed');
  if (touched || cell !== '') {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}
/** Spreadsheet formula injection guard: a text cell that would be read as a formula is prefixed with an apostrophe (removed again on import). */
export const csvGuard = (v: string): string => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
export const csvUnguard = (v: string): string => (/^'[=+\-@\t\r]/.test(v) ? v.slice(1) : v);
export function toCsv(rows: readonly (readonly (string | number | boolean | null | undefined)[])[]): string {
  const cell = (v: string | number | boolean | null | undefined): string => {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'string' ? csvGuard(v) : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}

// ---- parsers ---------------------------------------------------------------------------------------------------------------------------
export interface CategoryInput {
  name?: string;
  parentId?: string | null;
  sortOrder?: number;
  defaultHsn?: string | null;
  defaultTaxCode?: string | null;
  batchRequired?: boolean;
  expiryRequired?: boolean;
  regulatedType?: RegulatedType;
}
export function parseCategory(body: unknown, mode: 'create' | 'patch'): CategoryInput {
  const r = new Reader(body, [
    'name',
    'parentId',
    'sortOrder',
    'defaultHsn',
    'defaultTaxCode',
    'batchRequired',
    'expiryRequired',
    'regulatedType',
    'expectedVersion',
  ]);
  const out: CategoryInput = {};
  const name = r.str('name', { min: 1, max: 80, required: mode === 'create' });
  if (typeof name === 'string') out.name = name;
  const parent = r.uuid('parentId', { nullable: true });
  if (parent !== undefined) out.parentId = parent;
  const so = r.int('sortOrder', 0, 100_000);
  if (typeof so === 'number') out.sortOrder = so;
  const hsn = r.str('defaultHsn', { min: 4, max: 8, pattern: HSN_RE, msg: 'must be a 4, 6 or 8 digit HSN code', nullable: true });
  if (hsn !== undefined) out.defaultHsn = hsn;
  const tc = r.str('defaultTaxCode', { min: 2, max: 20, upper: true, pattern: TAX_CODE_RE, msg: 'must be a tax code like EXEMPT or GST5', nullable: true });
  if (tc !== undefined) out.defaultTaxCode = tc;
  const b = r.bool('batchRequired');
  if (b !== undefined) out.batchRequired = b;
  const e = r.bool('expiryRequired');
  if (e !== undefined) out.expiryRequired = e;
  const rt = r.oneOf('regulatedType', REGULATED_TYPES);
  if (rt !== undefined) out.regulatedType = rt;
  if (mode === 'patch') nonEmpty(r);
  r.done();
  return out;
}

export interface ManufacturerInput {
  name?: string;
  registrationNo?: string | null;
  contactName?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  confirmDuplicate?: boolean;
}
export function parseManufacturer(body: unknown, mode: 'create' | 'patch'): ManufacturerInput {
  const r = new Reader(body, ['name', 'registrationNo', 'contactName', 'phone', 'email', 'address', 'confirmDuplicate', 'expectedVersion']);
  const out: ManufacturerInput = {};
  const name = r.str('name', { min: 1, max: 120, required: mode === 'create' });
  if (typeof name === 'string') out.name = name;
  for (const [k, v] of [
    ['registrationNo', r.str('registrationNo', { max: 60, nullable: true })],
    ['contactName', r.str('contactName', { max: 100, nullable: true })],
    ['phone', r.str('phone', { min: 6, max: 20, pattern: PHONE_RE, nullable: true })],
    ['email', r.str('email', { max: 200, pattern: EMAIL_RE, msg: 'is not a valid email address', nullable: true })],
    ['address', r.str('address', { max: 500, nullable: true })],
  ] as const)
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  const cd = r.bool('confirmDuplicate');
  if (cd !== undefined) out.confirmDuplicate = cd;
  if (mode === 'patch') nonEmpty(r, ['confirmDuplicate']);
  r.done();
  return out;
}

export interface BrandInput {
  name?: string;
  manufacturerId?: string | null;
  /** Create a manufacturer together with the brand (UC-050 step 1: "brand with manufacturer name, marketing company, contact, registration number"). */
  manufacturer?: ManufacturerInput;
  marketingCompany?: string | null;
  contactName?: string | null;
  phone?: string | null;
  registrationNo?: string | null;
  status?: 'ACTIVE' | 'INACTIVE';
  confirmDuplicate?: boolean;
}
export function parseBrand(body: unknown, mode: 'create' | 'patch'): BrandInput {
  const r = new Reader(body, [
    'name',
    'manufacturerId',
    'manufacturer',
    'marketingCompany',
    'contactName',
    'phone',
    'registrationNo',
    'status',
    'confirmDuplicate',
    'expectedVersion',
  ]);
  const out: BrandInput = {};
  const name = r.str('name', { min: 1, max: 120, required: mode === 'create' });
  if (typeof name === 'string') out.name = name;
  const mid = r.uuid('manufacturerId', { nullable: true });
  if (mid !== undefined) out.manufacturerId = mid;
  if (r.has('manufacturer')) {
    if (mode === 'patch') r.fail('manufacturer', 'can only be given when the brand is created');
    else if (out.manufacturerId) r.fail('manufacturer', 'give either manufacturerId or manufacturer, not both');
    else {
      try {
        out.manufacturer = parseManufacturer(r.body.manufacturer, 'create');
      } catch (e) {
        if (e instanceof DomainError && Array.isArray(e.details?.errors))
          for (const x of e.details.errors as FieldError[]) r.fail(`manufacturer.${x.field}`, x.message);
        else throw e;
      }
    }
  }
  for (const [k, v] of [
    ['marketingCompany', r.str('marketingCompany', { max: 120, nullable: true })],
    ['contactName', r.str('contactName', { max: 100, nullable: true })],
    ['phone', r.str('phone', { min: 6, max: 20, pattern: PHONE_RE, nullable: true })],
    ['registrationNo', r.str('registrationNo', { max: 60, nullable: true })],
  ] as const)
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  const st = r.oneOf('status', ['ACTIVE', 'INACTIVE'] as const);
  if (st !== undefined) out.status = st;
  const cd = r.bool('confirmDuplicate');
  if (cd !== undefined) out.confirmDuplicate = cd;
  if (mode === 'patch') nonEmpty(r, ['confirmDuplicate']);
  r.done();
  return out;
}

export interface UomInput {
  code?: string;
  name?: string;
  precision?: number;
  active?: boolean;
}
export function parseUom(body: unknown, mode: 'create' | 'patch'): UomInput {
  const r = new Reader(body, mode === 'create' ? ['code', 'name', 'precision'] : ['name', 'precision', 'active']);
  const out: UomInput = {};
  const code = r.str('code', {
    min: 1,
    max: 12,
    upper: true,
    pattern: /^[A-Z0-9_]+$/,
    msg: 'must be letters, digits or underscore',
    required: mode === 'create',
  });
  if (typeof code === 'string') out.code = code;
  const name = r.str('name', { min: 1, max: 40, required: mode === 'create' });
  if (typeof name === 'string') out.name = name;
  const p = r.int('precision', 0, 6);
  if (typeof p === 'number') out.precision = p;
  const a = r.bool('active');
  if (a !== undefined) out.active = a;
  if (mode === 'patch') nonEmpty(r);
  r.done();
  return out;
}

export interface RegulatedInput {
  regulatedType?: RegulatedType;
  requiresRecommendation?: boolean;
  requiresFarmerId?: boolean;
  maxQtyPerCustomerDay?: string | null;
  saleBlocked?: boolean;
  banned?: boolean;
  isSubsidized?: boolean;
  subsidyNote?: string | null;
}
export const REGULATED_FIELDS = [
  'regulatedType',
  'requiresRecommendation',
  'requiresFarmerId',
  'maxQtyPerCustomerDay',
  'saleBlocked',
  'banned',
  'isSubsidized',
  'subsidyNote',
] as const;
function readRegulated(r: Reader): RegulatedInput {
  const out: RegulatedInput = {};
  const t = r.oneOf('regulatedType', REGULATED_TYPES);
  if (t !== undefined) out.regulatedType = t;
  for (const k of ['requiresRecommendation', 'requiresFarmerId', 'saleBlocked', 'banned', 'isSubsidized'] as const) {
    const v = r.bool(k);
    if (v !== undefined) out[k] = v;
  }
  const m = r.decimal('maxQtyPerCustomerDay', { dp: 4, positive: true, nullable: true });
  if (m !== undefined) out.maxQtyPerCustomerDay = m;
  const note = r.str('subsidyNote', { max: 300, nullable: true });
  if (note !== undefined) out.subsidyNote = note;
  return out;
}
export function parseRegulated(body: unknown): RegulatedInput {
  const r = new Reader(body, [...REGULATED_FIELDS, 'expectedVersion']);
  const out = readRegulated(r);
  nonEmpty(r);
  r.done();
  return out;
}

export interface PriceInput {
  effectiveFrom?: string;
  mrp?: string | null;
  sellingPrice?: string;
  purchasePrice?: string | null;
  reason?: string | null;
}
/** Retail prices (MRP, selling price) are rupees and paise: more than 2 decimals is a typing slip, not a price. Stored with 4 decimals like every other amount. */
function rupeesAndPaise(src: Reader, field: string): void {
  const raw = src.body[field];
  const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
  if (/^\d+\.\d*[1-9]\d*$/.test(s) && (s.split('.')[1] ?? '').replace(/0+$/, '').length > 2)
    src.fail(field, 'can have at most 2 decimal places (rupees and paise)');
}
function readPrice(src: Reader, o: { requireSelling: boolean }): PriceInput {
  const out: PriceInput = {};
  const ef = src.date('effectiveFrom');
  if (typeof ef === 'string') out.effectiveFrom = ef;
  const mrp = src.decimal('mrp', { dp: 4, positive: true, nullable: true });
  rupeesAndPaise(src, 'mrp');
  if (mrp !== undefined) out.mrp = mrp;
  const sp = src.decimal('sellingPrice', { dp: 4, positive: true, required: o.requireSelling });
  rupeesAndPaise(src, 'sellingPrice');
  if (typeof sp === 'string') out.sellingPrice = sp;
  const pp = src.decimal('purchasePrice', { dp: 4, nullable: true });
  if (pp !== undefined) out.purchasePrice = pp;
  const reason = src.str('reason', { max: 500, nullable: true });
  if (reason !== undefined) out.reason = reason;
  return out;
}
const PRICE_FIELDS = ['effectiveFrom', 'mrp', 'sellingPrice', 'purchasePrice', 'reason'] as const;
export function parsePriceChange(body: unknown): PriceInput {
  const r = new Reader(body, [...PRICE_FIELDS, 'expectedVersion']);
  const out = readPrice(r, { requireSelling: false });
  if (out.mrp === undefined && out.sellingPrice === undefined && out.purchasePrice === undefined)
    r.fail('body', 'give at least one of mrp, sellingPrice, purchasePrice');
  r.done();
  return out;
}

export interface ProductInput extends RegulatedInput {
  code?: string;
  name?: string;
  localName?: string | null;
  categoryId?: string;
  brandId?: string | null;
  manufacturerId?: string | null;
  groupId?: string | null;
  baseUomId?: string;
  packSize?: string | null;
  packUomId?: string | null;
  hsnCode?: string | null;
  hsnConfirmed?: boolean;
  taxCode?: string | null;
  mrpControlled?: boolean;
  reorderLevel?: string | null;
  batchTracked?: boolean;
  expiryTracked?: boolean;
  shelfLifeMonths?: number | null;
  sellable?: boolean;
  purchasable?: boolean;
  grade?: string | null;
  npkN?: string | null;
  npkP?: string | null;
  npkK?: string | null;
  crop?: string | null;
  variety?: string | null;
  barcode?: string | null;
  generateBarcode?: boolean;
  composition?: CompositionRow[];
  confirmDuplicate?: boolean;
  price?: PriceInput;
}
const COMMON_FIELDS = [
  'name',
  'localName',
  'categoryId',
  'brandId',
  'manufacturerId',
  'baseUomId',
  'packSize',
  'packUomId',
  'mrpControlled',
  'reorderLevel',
  'batchTracked',
  'expiryTracked',
  'shelfLifeMonths',
  'sellable',
  'purchasable',
  'grade',
  'npkN',
  'npkP',
  'npkK',
  'crop',
  'variety',
  'expectedVersion',
  'confirmDuplicate',
  ...REGULATED_FIELDS,
] as const;
function readProduct(r: Reader, mode: 'create' | 'patch', inherit = false): ProductInput {
  const out: ProductInput = {};
  const req = mode === 'create';
  const name = r.str('name', { min: 1, max: 160, required: req });
  if (typeof name === 'string') out.name = name;
  const set = (k: string, v: unknown): void => {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  };
  set('localName', r.str('localName', { max: 160, nullable: true }));
  set('categoryId', r.uuid('categoryId', { required: req && !inherit }));
  set('brandId', r.uuid('brandId', { nullable: true }));
  set('manufacturerId', r.uuid('manufacturerId', { nullable: true }));
  set('baseUomId', r.uuid('baseUomId', { required: req && !inherit }));
  set('packSize', r.decimal('packSize', { dp: 4, positive: true, nullable: true }));
  set('packUomId', r.uuid('packUomId', { nullable: true }));
  if (r.has('packSize') !== r.has('packUomId') && !(mode === 'patch')) r.fail('packSize', 'pack size and pack unit are given together');
  set('mrpControlled', r.bool('mrpControlled'));
  set('reorderLevel', r.decimal('reorderLevel', { dp: 6, nullable: true }));
  set('batchTracked', r.bool('batchTracked'));
  set('expiryTracked', r.bool('expiryTracked'));
  set('shelfLifeMonths', r.int('shelfLifeMonths', 1, 240, { nullable: true }));
  set('sellable', r.bool('sellable'));
  set('purchasable', r.bool('purchasable'));
  set('grade', r.str('grade', { max: 60, nullable: true }));
  for (const k of ['npkN', 'npkP', 'npkK'] as const) set(k, r.decimal(k, { dp: 2, max: '100', nullable: true }));
  set('crop', r.str('crop', { max: 80, nullable: true }));
  set('variety', r.str('variety', { max: 80, nullable: true }));
  set('confirmDuplicate', r.bool('confirmDuplicate'));
  Object.assign(out, readRegulated(r));
  if (out.expiryTracked === true && out.batchTracked === false)
    r.fail('expiryTracked', 'an expiring product must be batch tracked (expiry dates live on batches)');
  return out;
}
/**
 * New product body. As a VARIANT of a group (UC-052) the URL names the group, so `groupId` is not accepted, a pack size and unit are mandatory, and category / brand /
 * manufacturer / base unit may be left out - the application then takes them from the group (a variant "inherits group attributes unless overridden").
 */
export function parseProductCreate(body: unknown, o: { variant?: boolean } = {}): ProductInput {
  const r = new Reader(body, [
    ...COMMON_FIELDS,
    'code',
    ...(o.variant ? [] : ['groupId']),
    'hsnCode',
    'hsnConfirmed',
    'taxCode',
    'mrp',
    'sellingPrice',
    'purchasePrice',
    'barcode',
    'generateBarcode',
    'composition',
    'effectiveFrom',
  ]);
  const out = readProduct(r, 'create', o.variant === true);
  if (o.variant && (!out.packSize || !out.packUomId)) r.fail('packSize', 'a variant needs a pack size and a pack unit');
  const code = r.str('code', {
    min: 1,
    max: 40,
    upper: true,
    pattern: /^[A-Z0-9][A-Z0-9._/-]*$/,
    msg: 'may contain letters, digits and . _ / -',
    nullable: true,
  });
  if (typeof code === 'string') out.code = code;
  const gid = r.uuid('groupId', { nullable: true });
  if (gid !== undefined) out.groupId = gid;
  const hsn = r.str('hsnCode', { min: 4, max: 8, pattern: HSN_RE, msg: 'must be a 4, 6 or 8 digit HSN code', nullable: true });
  if (hsn !== undefined) out.hsnCode = hsn;
  const hc = r.bool('hsnConfirmed');
  if (hc !== undefined) out.hsnConfirmed = hc;
  const tc = r.str('taxCode', { min: 2, max: 20, upper: true, pattern: TAX_CODE_RE, msg: 'must be a tax code like EXEMPT or GST5', nullable: true });
  if (tc !== undefined) out.taxCode = tc;
  out.price = readPrice(r, { requireSelling: true });
  const bc = r.str('barcode', { min: 4, max: 48, pattern: /^[0-9A-Za-z._-]+$/, msg: 'may contain letters, digits and . _ -', nullable: true });
  if (bc !== undefined) out.barcode = bc;
  const gb = r.bool('generateBarcode');
  if (gb !== undefined) out.generateBarcode = gb;
  if (out.barcode && out.generateBarcode) r.fail('barcode', 'give a barcode or ask for one to be generated, not both');
  if (out.barcode && !/^[0-9]+$/.test(out.barcode)) r.fail('barcode', 'a manufacturer barcode is digits only (add text codes afterwards with kind OTHER)');
  if (r.has('composition')) {
    const rows = r.arr('composition', 50);
    if (rows) out.composition = readComposition(r, rows, 'composition');
  }
  if (out.price.mrp === undefined && out.mrpControlled !== false)
    r.fail('mrp', 'is required for an MRP-controlled item (set mrpControlled to false for items sold without an MRP)');
  if (out.price.mrp && out.price.sellingPrice && out.mrpControlled !== false && cmp(dec(out.price.sellingPrice), dec(out.price.mrp)) > 0)
    r.fail('sellingPrice', 'cannot exceed the MRP');
  if (out.hsnConfirmed && !out.hsnCode) r.fail('hsnConfirmed', 'only applies when hsnCode is given');
  r.done();
  return out;
}
export function parseProductPatch(body: unknown): ProductInput {
  const r = new Reader(body, [...COMMON_FIELDS, 'price']);
  const out = readProduct(r, 'patch');
  if (r.has('price')) {
    const pr = new Reader(r.body.price, PRICE_FIELDS);
    out.price = readPrice(pr, { requireSelling: false });
    if (out.price.mrp === undefined && out.price.sellingPrice === undefined && out.price.purchasePrice === undefined)
      pr.fail('price', 'give at least one of mrp, sellingPrice, purchasePrice');
    for (const e of pr.errs) r.fail(e.field === 'body' || e.field === 'price' ? 'price' : `price.${e.field}`, e.message);
  }
  nonEmpty(r, ['confirmDuplicate']);
  r.done();
  return out;
}

export interface CompositionRow {
  ingredientId: string;
  percentage: string;
  formulation: (typeof FORMULATIONS)[number] | null;
}
function readComposition(r: Reader, rows: unknown[], field: string): CompositionRow[] {
  const out: CompositionRow[] = [];
  const seen = new Set<string>();
  rows.forEach((row, i) => {
    const rr = new Reader(row, ['ingredientId', 'percentage', 'formulation']);
    const ingredientId = rr.uuid('ingredientId', { required: true });
    const percentage = rr.decimal('percentage', { dp: 4, max: '100', required: true });
    const formulation = rr.oneOf('formulation', FORMULATIONS);
    for (const e of rr.errs) r.fail(`${field}[${i}].${e.field}`, e.message);
    if (typeof ingredientId === 'string' && seen.has(ingredientId)) r.fail(`${field}[${i}].ingredientId`, 'is listed twice');
    if (typeof ingredientId === 'string') seen.add(ingredientId);
    if (typeof ingredientId === 'string' && typeof percentage === 'string') out.push({ ingredientId, percentage, formulation: formulation ?? null });
  });
  return out;
}
export function parseComposition(body: unknown): { rows: CompositionRow[] } {
  const r = new Reader(body, ['rows', 'expectedVersion']);
  const rows = r.arr('rows', 50, { required: true });
  const out = rows ? readComposition(r, rows, 'rows') : [];
  r.done();
  return { rows: out };
}

export interface UnitRow {
  uomId: string;
  factor: string;
}
/** UC-051 PUT body: the complete list of alternate units. Factor > 0 with at most 4 decimals ("non-integer conversion allowed up to 4 decimals"). */
export function parseUnits(body: unknown): { units: UnitRow[] } {
  const r = new Reader(body, ['units', 'expectedVersion']);
  const rows = r.arr('units', 30, { required: true });
  const out: UnitRow[] = [];
  const seen = new Set<string>();
  (rows ?? []).forEach((row, i) => {
    const rr = new Reader(row, ['uomId', 'factor']);
    const uomId = rr.uuid('uomId', { required: true });
    const factor = rr.decimal('factor', { dp: 4, positive: true, required: true });
    for (const e of rr.errs) r.fail(`units[${i}].${e.field}`, e.message);
    if (typeof uomId === 'string') {
      if (seen.has(uomId)) r.fail(`units[${i}].uomId`, 'is listed twice');
      seen.add(uomId);
    }
    if (typeof uomId === 'string' && typeof factor === 'string') out.push({ uomId, factor });
  });
  r.done();
  return { units: out };
}

export interface BarcodeInput {
  barcode?: string;
  kind?: 'EAN13' | 'UPC' | 'INTERNAL' | 'OTHER';
  generate?: boolean;
  primary?: boolean;
}
export function parseBarcode(body: unknown): BarcodeInput {
  const r = new Reader(body, ['barcode', 'kind', 'generate', 'primary']);
  const out: BarcodeInput = {};
  const b = r.str('barcode', { min: 4, max: 48, pattern: /^[0-9A-Za-z._-]+$/, msg: 'may contain letters, digits and . _ -' });
  if (typeof b === 'string') out.barcode = b;
  const k = r.oneOf('kind', ['EAN13', 'UPC', 'INTERNAL', 'OTHER'] as const);
  if (k !== undefined) out.kind = k;
  const g = r.bool('generate');
  if (g !== undefined) out.generate = g;
  const p = r.bool('primary');
  if (p !== undefined) out.primary = p;
  if (out.generate && (out.barcode || out.kind)) r.fail('generate', 'a generated barcode takes no barcode or kind');
  if (!out.generate && !out.barcode) r.fail('barcode', 'is required unless generate is true');
  if (out.kind === 'EAN13' && out.barcode && !isValidEan13(out.barcode)) r.fail('barcode', 'is not a valid EAN-13 (13 digits with a correct check digit)');
  if (out.kind === 'EAN13' && out.barcode && isInternalEan13(out.barcode))
    r.fail('barcode', 'starts with 2, the range reserved for in-store codes; use generate instead');
  if (out.kind === 'UPC' && out.barcode && !/^[0-9]{12}$/.test(out.barcode)) r.fail('barcode', 'a UPC is 12 digits');
  // a manufacturer barcode is numeric; any other text code must say so (kind OTHER), otherwise a typo becomes the printed primary barcode
  if (!out.kind && out.barcode && !/^[0-9]+$/.test(out.barcode)) r.fail('barcode', 'a manufacturer barcode is digits only; choose kind OTHER for a text code');
  r.done();
  return out;
}

export interface TaxMappingInput {
  effectiveFrom: string;
  hsnCode?: string | null;
  taxCode?: string | null;
  hsnConfirmed?: boolean;
  reason?: string | null;
}
export function parseTaxMapping(body: unknown): TaxMappingInput {
  const r = new Reader(body, ['effectiveFrom', 'hsnCode', 'taxCode', 'hsnConfirmed', 'reason']);
  const ef = r.date('effectiveFrom', { required: true });
  const out: TaxMappingInput = { effectiveFrom: typeof ef === 'string' ? ef : '' };
  const hsn = r.str('hsnCode', { min: 4, max: 8, pattern: HSN_RE, msg: 'must be a 4, 6 or 8 digit HSN code', nullable: true });
  if (hsn !== undefined) out.hsnCode = hsn;
  const tc = r.str('taxCode', { min: 2, max: 20, upper: true, pattern: TAX_CODE_RE, msg: 'must be a tax code like EXEMPT or GST5', nullable: true });
  if (tc !== undefined) out.taxCode = tc;
  const hc = r.bool('hsnConfirmed');
  if (hc !== undefined) out.hsnConfirmed = hc;
  const reason = r.str('reason', { max: 500, nullable: true });
  if (reason !== undefined) out.reason = reason;
  if (!out.hsnCode && !out.taxCode) r.fail('hsnCode', 'give an HSN code, a tax category, or both');
  r.done();
  return out;
}
export interface BulkTaxInput {
  effectiveFrom: string;
  categoryId?: string;
  fromHsn?: string;
  skuIds?: string[];
  set: { hsnCode?: string | null; taxCode?: string | null };
  hsnConfirmed?: boolean;
  dryRun: boolean;
  reason?: string | null;
}
/** UC-053 bulk update "by category or HSN" with a mandatory effective date. */
export function parseBulkTax(body: unknown): BulkTaxInput {
  const r = new Reader(body, ['effectiveFrom', 'categoryId', 'fromHsn', 'skuIds', 'set', 'hsnConfirmed', 'dryRun', 'reason']);
  const ef = r.date('effectiveFrom', { required: true });
  const out: BulkTaxInput = { effectiveFrom: typeof ef === 'string' ? ef : '', set: {}, dryRun: false };
  const cid = r.uuid('categoryId');
  if (typeof cid === 'string') out.categoryId = cid;
  const fh = r.str('fromHsn', { min: 4, max: 8, pattern: /^[0-9]{4,8}$/, msg: 'must be 4 to 8 digits' });
  if (typeof fh === 'string') out.fromHsn = fh;
  const ids = r.arr('skuIds', 1000);
  if (ids) {
    if (ids.every((x) => typeof x === 'string' && UUID_RE.test(x))) out.skuIds = ids as string[];
    else r.fail('skuIds', 'must be a list of ids');
  }
  if (!out.categoryId && !out.fromHsn && !out.skuIds) r.fail('categoryId', 'choose what to update: a category, an HSN prefix or a list of products');
  if (r.has('set')) {
    const sr = new Reader(r.body.set, ['hsnCode', 'taxCode']);
    const hsn = sr.str('hsnCode', { min: 4, max: 8, pattern: HSN_RE, msg: 'must be a 4, 6 or 8 digit HSN code', nullable: true });
    const tc = sr.str('taxCode', { min: 2, max: 20, upper: true, pattern: TAX_CODE_RE, msg: 'must be a tax code like EXEMPT or GST5', nullable: true });
    if (hsn !== undefined) out.set.hsnCode = hsn;
    if (tc !== undefined) out.set.taxCode = tc;
    if (!out.set.hsnCode && !out.set.taxCode && sr.errs.length === 0) sr.fail('set', 'give a new HSN code, a tax category, or both');
    for (const e of sr.errs) r.fail(e.field === 'set' ? 'set' : `set.${e.field}`, e.message);
  } else r.fail('set', 'is required');
  const hc = r.bool('hsnConfirmed');
  if (hc !== undefined) out.hsnConfirmed = hc;
  const dr = r.bool('dryRun');
  if (dr !== undefined) out.dryRun = dr;
  const reason = r.str('reason', { max: 500, nullable: true });
  if (reason !== undefined) out.reason = reason;
  r.done();
  return out;
}

export interface GroupInput {
  name?: string;
  localName?: string | null;
  categoryId?: string | null;
  brandId?: string | null;
  manufacturerId?: string | null;
  status?: 'ACTIVE' | 'INACTIVE';
}
export function parseGroup(body: unknown, mode: 'create' | 'patch'): GroupInput {
  const r = new Reader(body, ['name', 'localName', 'categoryId', 'brandId', 'manufacturerId', 'status', 'expectedVersion']);
  const out: GroupInput = {};
  const name = r.str('name', { min: 1, max: 160, required: mode === 'create' });
  if (typeof name === 'string') out.name = name;
  for (const [k, v] of [
    ['localName', r.str('localName', { max: 160, nullable: true })],
    ['categoryId', r.uuid('categoryId', { nullable: true })],
    ['brandId', r.uuid('brandId', { nullable: true })],
    ['manufacturerId', r.uuid('manufacturerId', { nullable: true })],
  ] as const)
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  const st = r.oneOf('status', ['ACTIVE', 'INACTIVE'] as const);
  if (st !== undefined) out.status = st;
  if (mode === 'patch') nonEmpty(r);
  r.done();
  return out;
}
export interface IngredientInput {
  name?: string;
  banned?: boolean;
  banReason?: string | null;
}
export function parseIngredient(body: unknown, mode: 'create' | 'patch'): IngredientInput {
  const r = new Reader(body, ['name', 'banned', 'banReason', 'expectedVersion']);
  const out: IngredientInput = {};
  const name = r.str('name', { min: 1, max: 120, required: mode === 'create' });
  if (typeof name === 'string') out.name = name;
  const b = r.bool('banned');
  if (b !== undefined) out.banned = b;
  const br = r.str('banReason', { max: 500, nullable: true });
  if (br !== undefined) out.banReason = br;
  if (out.banned === true && !out.banReason) r.fail('banReason', 'a reason is required when an ingredient is banned');
  if (mode === 'patch') nonEmpty(r);
  r.done();
  return out;
}

export interface PriceListInput {
  code?: string;
  name?: string;
  kind?: (typeof PRICE_KINDS)[number];
  notes?: string | null;
}
export function parsePriceList(body: unknown, mode: 'create' | 'patch'): PriceListInput {
  const r = new Reader(body, mode === 'create' ? ['code', 'name', 'kind', 'notes'] : ['name', 'notes', 'expectedVersion']);
  const out: PriceListInput = {};
  const code = r.str('code', { min: 2, max: 30, upper: true, pattern: /^[A-Z0-9_-]+$/, msg: 'must be letters, digits, - or _', required: mode === 'create' });
  if (typeof code === 'string') out.code = code;
  const name = r.str('name', { min: 2, max: 80, required: mode === 'create' });
  if (typeof name === 'string') out.name = name;
  const kind = r.oneOf('kind', PRICE_KINDS, mode === 'create');
  if (kind !== undefined) out.kind = kind;
  const notes = r.str('notes', { max: 500, nullable: true });
  if (notes !== undefined) out.notes = notes;
  if (mode === 'patch') nonEmpty(r);
  r.done();
  return out;
}
export interface PriceItemInput {
  skuId: string;
  price: string | null;
  adjustPct: string | null;
}
export function parsePriceItems(body: unknown): { items: PriceItemInput[] } {
  const r = new Reader(body, ['items', 'expectedVersion']);
  const rows = r.arr('items', 5000, { required: true });
  const out: PriceItemInput[] = [];
  const seen = new Set<string>();
  (rows ?? []).forEach((row, i) => {
    const rr = new Reader(row, ['skuId', 'price', 'adjustPct']);
    const skuId = rr.uuid('skuId', { required: true });
    const price = rr.decimal('price', { dp: 4, nullable: true });
    let adjust: string | null | undefined;
    if (rr.has('adjustPct')) {
      const raw = rr.body.adjustPct;
      const s = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : typeof raw === 'string' ? raw.trim() : raw === null ? null : '';
      if (s === null) adjust = null;
      else if (!/^-?\d{1,4}(\.\d{1,4})?$/.test(s)) rr.fail('adjustPct', 'must be a percentage such as 10 (markup) or -5.5 (discount)');
      else if (dec(s) <= dec('-100') || dec(s) > dec('1000')) rr.fail('adjustPct', 'must be above -100 and at most 1000');
      else adjust = toFixed(dec(s), 4);
    }
    if ((price ?? null) === null && (adjust ?? null) === null) rr.fail('price', 'give either a price or adjustPct');
    if ((price ?? null) !== null && (adjust ?? null) !== null) rr.fail('price', 'give either a price or adjustPct, not both');
    for (const e of rr.errs) r.fail(`items[${i}].${e.field}`, e.message);
    if (typeof skuId === 'string') {
      if (seen.has(skuId)) r.fail(`items[${i}].skuId`, 'is listed twice');
      seen.add(skuId);
      out.push({ skuId, price: price ?? null, adjustPct: adjust ?? null });
    }
  });
  r.done();
  return { items: out };
}
export interface AssignmentInput {
  scope: (typeof ASSIGNMENT_SCOPES)[number];
  refId: string;
}
export function parseAssignments(body: unknown): { assignments: AssignmentInput[] } {
  const r = new Reader(body, ['assignments', 'expectedVersion']);
  const rows = r.arr('assignments', 500, { required: true });
  const out: AssignmentInput[] = [];
  const seen = new Set<string>();
  (rows ?? []).forEach((row, i) => {
    const rr = new Reader(row, ['scope', 'refId']);
    const scope = rr.oneOf('scope', ASSIGNMENT_SCOPES, true);
    const refId = rr.uuid('refId', { required: true });
    for (const e of rr.errs) r.fail(`assignments[${i}].${e.field}`, e.message);
    if (scope && typeof refId === 'string') {
      const key = `${scope}:${refId}`;
      if (seen.has(key)) r.fail(`assignments[${i}].refId`, 'is listed twice');
      seen.add(key);
      out.push({ scope, refId });
    }
  });
  r.done();
  return { assignments: out };
}
export function parsePublish(body: unknown): { effectiveFrom: string } {
  const r = new Reader(body, ['effectiveFrom', 'expectedVersion']);
  const ef = r.date('effectiveFrom', { required: true });
  r.done();
  return { effectiveFrom: ef as string };
}
export function parseEndList(body: unknown): { effectiveTo: string } {
  const r = new Reader(body, ['effectiveTo', 'expectedVersion']);
  const et = r.date('effectiveTo', { required: true });
  r.done();
  return { effectiveTo: et as string };
}

/** UC-049 deactivate/archive body. `confirmStock` acknowledges the on-hand warning. */
export function parseDeactivate(body: unknown): { reason: string | null; confirmStock: boolean } {
  const r = new Reader(body ?? {}, ['reason', 'confirmStock', 'expectedVersion']);
  const reason = r.str('reason', { max: 500, nullable: true });
  const cs = r.bool('confirmStock');
  r.done();
  return { reason: typeof reason === 'string' ? reason : null, confirmStock: cs === true };
}

/** Labels (UC-059): which products and how many labels of each. */
export function parseLabelRequest(items: string): { skuId: string; copies: number }[] {
  const out: { skuId: string; copies: number }[] = [];
  const errs: FieldError[] = [];
  for (const part of items.split(',').filter(Boolean)) {
    const [id, n] = part.split(':');
    const copies = n === undefined ? 1 : Number(n);
    if (!id || !UUID_RE.test(id)) errs.push({ field: 'items', message: `"${part}" does not start with a product id` });
    else if (!Number.isInteger(copies) || copies < 1 || copies > 500) errs.push({ field: 'items', message: `copies for ${id} must be 1-500` });
    else out.push({ skuId: id, copies });
  }
  if (out.length === 0 && errs.length === 0) errs.push({ field: 'items', message: 'is required (productId:copies, comma separated)' });
  if (out.length > 200) errs.push({ field: 'items', message: 'can list at most 200 products' });
  if (errs.length) throw validationError(errs);
  return out;
}

// ---- import template ------------------------------------------------------------------------------------------------------------------
/** Columns shared by the import template and the export (UC-062 "export columns match import template"). */
export const IMPORT_COLUMNS = [
  'code',
  'name',
  'localName',
  'category',
  'brand',
  'baseUnit',
  'packSize',
  'packUnit',
  'hsnCode',
  'taxCode',
  'mrp',
  'sellingPrice',
  'purchasePrice',
  'reorderLevel',
  'batchTracked',
  'expiryTracked',
  'shelfLifeMonths',
  'regulatedType',
  'barcode',
] as const;
export type ImportColumn = (typeof IMPORT_COLUMNS)[number];

/** Why a document date has no tax for a product. A mapping that starts later is a different problem from a product that never had one. */
export function taxGapMessage(startsOn: string | null, onDate: string): string {
  if (!startsOn) return 'this product has no HSN code or tax category on the document date';
  return `this product's HSN code and tax category start on ${startsOn}, but the document is dated ${onDate}. Use a document date of ${startsOn} or later`;
}
