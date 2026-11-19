import { DomainError, GST_STATE_MESSAGE, UUID_RE, isGstStateCode } from '#kernel';

// M03 rules from the refined UC spec (UC-036..045). Values come from that spec; anything it leaves open is marked PROPOSED and recorded in ADR 0005 (M03-OD-*).

export interface FieldError {
  field: string;
  message: string;
}
export function validationError(errors: FieldError[]): DomainError {
  return new DomainError('VALIDATION_FAILED', errors.map((e) => `${e.field}: ${e.message}`).join('; '), { errors });
}
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

// ---- vocabularies ---------------------------------------------------------------------------------------------------------------------
export const DOC_TYPES = [
  'TAX_INVOICE',
  'BILL_OF_SUPPLY',
  'CREDIT_NOTE',
  'PURCHASE_ORDER',
  'GRN',
  'PURCHASE_BILL',
  'DEBIT_NOTE',
  'RECEIPT',
  'PAYMENT',
  'JOURNAL',
  'TRANSFER',
  'ADJUSTMENT',
  'QUOTATION',
  'SALES_ORDER',
  'CHALLAN',
] as const;
export type DocType = (typeof DOC_TYPES)[number];
/** Documents whose numbers are GST invoice numbers: at most 16 characters (UC-042). */
export const GST_DOC_TYPES: readonly string[] = ['TAX_INVOICE', 'BILL_OF_SUPPLY', 'CREDIT_NOTE', 'DEBIT_NOTE'];
export const GST_NUMBER_MAX = 16;
export const PRINTABLE_DOC_TYPES = DOC_TYPES.filter((d) => d !== 'JOURNAL');
export const DOC_ABBREVIATION: Readonly<Record<DocType, string>> = {
  TAX_INVOICE: 'INV',
  BILL_OF_SUPPLY: 'BOS',
  CREDIT_NOTE: 'CN',
  PURCHASE_ORDER: 'PO',
  GRN: 'GRN',
  PURCHASE_BILL: 'PB',
  DEBIT_NOTE: 'DN',
  RECEIPT: 'RCT',
  PAYMENT: 'PAY',
  JOURNAL: 'JV',
  TRANSFER: 'TRF',
  ADJUSTMENT: 'ADJ',
  QUOTATION: 'QT',
  SALES_ORDER: 'SO',
  CHALLAN: 'CH',
};
export const PAPERS = ['A4', 'A5', 'THERMAL_3IN', 'THERMAL_2IN'] as const;
export const PAPER_WIDTH_MM: Readonly<Record<(typeof PAPERS)[number], number>> = { A4: 210, A5: 148, THERMAL_3IN: 80, THERMAL_2IN: 58 };
export const PAYMENT_CODES = ['CASH', 'UPI', 'CARD', 'BANK_TRANSFER', 'CHEQUE', 'CREDIT', 'WALLET'] as const;
export const WAREHOUSE_KINDS = [
  'SELLABLE',
  'STORE_SHELF',
  'GODOWN',
  'QUARANTINE',
  'VENDOR_RETURN',
  'IN_TRANSIT',
  'DAMAGED',
  'TRANSIT_LOSS',
  'BUFFER_STOCK',
  'RETURNABLE',
] as const;
export const SELLABLE_KINDS: readonly string[] = ['SELLABLE', 'STORE_SHELF', 'GODOWN'];
export const isSellableKind = (kind: string): boolean => SELLABLE_KINDS.includes(kind);
export const LICENCE_TYPES = ['FERTILIZER', 'PESTICIDE', 'SEED'] as const;
export const TAX_KINDS = ['GST', 'EXEMPT', 'NIL', 'NON_GST'] as const;

// ---- patterns -------------------------------------------------------------------------------------------------------------------------
export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
export const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const VPA_RE = /^[A-Za-z0-9._-]{2,64}@[A-Za-z][A-Za-z0-9]{1,31}$/;
const PHONE_RE = /^[0-9+() -]{6,20}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const STATE_RE = /^[0-9]{2}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HSN_RE = /^[0-9]{4}([0-9]{2}([0-9]{2})?)?$/;

// ---- dates (pure ISO-date arithmetic in UTC; business dates carry no time zone) ---------------------------------------------------------
export function isIsoDate(v: unknown): v is string {
  if (typeof v !== 'string' || !DATE_RE.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
export const addDays = (iso: string, n: number): string => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
/** Label like "2026-27" from the first and last date of a financial year. */
export function fyLabelOf(start: string, end: string): string {
  return `${start.slice(0, 4)}-${end.slice(2, 4)}`;
}
/** April-March year containing `iso` (India default, UC-040). */
export function defaultFinancialYear(iso: string): { start: string; end: string; label: string } {
  const y = Number(iso.slice(0, 4));
  const startYear = Number(iso.slice(5, 7)) >= 4 ? y : y - 1;
  const start = `${startYear}-04-01`;
  const end = `${startYear + 1}-03-31`;
  return { start, end, label: fyLabelOf(start, end) };
}
/** Calendar-month periods covering [start, end]; the first and last may be partial when a year does not start on the 1st. */
export function monthlyPeriods(start: string, end: string): { label: string; start: string; end: string }[] {
  const out: { label: string; start: string; end: string }[] = [];
  let cur = start;
  while (cur <= end) {
    const y = Number(cur.slice(0, 4));
    const m = Number(cur.slice(5, 7));
    const lastDay = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    const periodEnd = lastDay < end ? lastDay : end;
    out.push({ label: cur.slice(0, 7), start: cur, end: periodEnd });
    cur = addDays(periodEnd, 1);
  }
  return out;
}

// ---- field reader -----------------------------------------------------------------------------------------------------------------------
/**
 * Validates a JSON body against an allow-list. Unknown keys are errors (mass-assignment guard). Every getter returns `undefined` when the key is absent,
 * `null` for an explicit null (only where allowed), otherwise the validated value. Errors accumulate; `done()` throws them all at once.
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
      check?: (v: string) => string | null;
    },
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
    const bad = o.check?.(v);
    if (bad) return this.err(k, bad);
    return v;
  }
  bool(k: string, required = false): boolean | undefined {
    if (!this.has(k)) return required ? this.err(k, 'is required') : undefined;
    return typeof this.body[k] === 'boolean' ? (this.body[k] as boolean) : this.err(k, 'must be true or false');
  }
  int(k: string, min: number, max: number): number | undefined {
    if (!this.has(k)) return undefined;
    const v = this.body[k];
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
  fail(k: string, message: string): void {
    this.errs.push({ field: k, message });
  }
  done(): void {
    if (this.errs.length) throw validationError(this.errs);
  }
}

// ---- cross-field identity checks --------------------------------------------------------------------------------------------------------
/** UC-036: a GSTIN embeds the holder's PAN (characters 3-12) and starts with the 2-digit state code. The GSTIN check digit is NOT verified (M03-OD-04). */
export function checkGstinConsistency(r: Reader, gstin: string | null | undefined, pan: string | null | undefined, state: string | null | undefined): void {
  if (!gstin) return;
  if (pan && gstin.slice(2, 12) !== pan) r.fail('gstin', 'does not match the PAN (characters 3-12 of a GSTIN are the PAN)');
  if (state && gstin.slice(0, 2) !== state) r.fail('gstin', 'does not match the state code');
}

export interface CompanyInput {
  legalName?: string;
  tradeName?: string | null;
  gstin?: string | null;
  pan?: string | null;
  stateCode?: string | null;
  address?: string | null;
  contactPhone?: string | null;
  contactEmail?: string | null;
  bankName?: string | null;
  bankAccountHolder?: string | null;
  bankAccountNumber?: string | null;
  bankIfsc?: string | null;
  signatoryName?: string | null;
  signatoryDesignation?: string | null;
}
export const COMPANY_FIELDS = [
  'legalName',
  'tradeName',
  'gstin',
  'pan',
  'stateCode',
  'address',
  'contactPhone',
  'contactEmail',
  'bankName',
  'bankAccountHolder',
  'bankAccountNumber',
  'bankIfsc',
  'signatoryName',
  'signatoryDesignation',
] as const;
export function parseCompany(body: unknown): CompanyInput {
  const r = new Reader(body, [...COMPANY_FIELDS, 'expectedVersion']);
  const out: CompanyInput = {};
  const set = <K extends keyof CompanyInput>(k: K, v: CompanyInput[K] | undefined): void => {
    if (v !== undefined) out[k] = v;
  };
  set('legalName', r.str('legalName', { min: 2, max: 200 }) as string | undefined);
  set('tradeName', r.str('tradeName', { min: 2, max: 200, nullable: true }));
  set('gstin', r.str('gstin', { min: 15, max: 15, upper: true, pattern: GSTIN_RE, msg: 'is not a valid 15-character GSTIN', nullable: true }));
  set('pan', r.str('pan', { min: 10, max: 10, upper: true, pattern: PAN_RE, msg: 'must be 5 letters, 4 digits, 1 letter', nullable: true }));
  set(
    'stateCode',
    r.str('stateCode', {
      min: 2,
      max: 2,
      pattern: STATE_RE,
      msg: 'must be a 2-digit state code',
      check: (v) => (isGstStateCode(v) ? null : GST_STATE_MESSAGE),
      nullable: true,
    }),
  );
  set('address', r.str('address', { max: 500, nullable: true }));
  set('contactPhone', r.str('contactPhone', { min: 6, max: 20, pattern: PHONE_RE, nullable: true }));
  set('contactEmail', r.str('contactEmail', { max: 200, pattern: EMAIL_RE, msg: 'is not a valid email address', nullable: true }));
  set('bankName', r.str('bankName', { max: 100, nullable: true }));
  set('bankAccountHolder', r.str('bankAccountHolder', { max: 100, nullable: true }));
  set('bankAccountNumber', r.str('bankAccountNumber', { min: 6, max: 20, pattern: /^[0-9]{6,20}$/, msg: 'must be 6-20 digits', nullable: true }));
  set('bankIfsc', r.str('bankIfsc', { min: 11, max: 11, upper: true, pattern: IFSC_RE, msg: 'is not a valid IFSC', nullable: true }));
  set('signatoryName', r.str('signatoryName', { max: 100, nullable: true }));
  set('signatoryDesignation', r.str('signatoryDesignation', { max: 100, nullable: true }));
  if (Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  checkGstinConsistency(r, out.gstin ?? undefined, out.pan ?? undefined, out.stateCode ?? undefined);
  r.done();
  return out;
}

export interface BranchInput {
  code?: string;
  name?: string;
  address?: string | null;
  stateCode?: string | null;
  gstin?: string | null;
  phone?: string | null;
  managerUserId?: string | null;
  openingDate?: string | null;
  timezone?: string;
}
export function parseBranch(body: unknown, mode: 'create' | 'patch'): BranchInput {
  const allowed = [
    'name',
    'address',
    'stateCode',
    'gstin',
    'phone',
    'managerUserId',
    'openingDate',
    'timezone',
    'expectedVersion',
    ...(mode === 'create' ? ['code'] : []),
  ];
  const r = new Reader(body, allowed);
  const req = mode === 'create';
  const out: BranchInput = {};
  const code = r.str('code', { min: 2, max: 10, upper: true, pattern: /^[A-Z0-9]+$/, msg: 'must be 2-10 letters or digits', required: req }) as
    string | undefined;
  if (code !== undefined) out.code = code;
  const name = r.str('name', { min: 2, max: 120, required: req }) as string | undefined;
  if (name !== undefined) out.name = name;
  for (const [k, v] of [
    ['address', r.str('address', { max: 500, nullable: true })],
    [
      'stateCode',
      r.str('stateCode', {
        min: 2,
        max: 2,
        pattern: STATE_RE,
        msg: 'must be a 2-digit state code',
        check: (v) => (isGstStateCode(v) ? null : GST_STATE_MESSAGE),
        nullable: true,
      }),
    ],
    ['gstin', r.str('gstin', { min: 15, max: 15, upper: true, pattern: GSTIN_RE, msg: 'is not a valid 15-character GSTIN', nullable: true })],
    ['phone', r.str('phone', { min: 6, max: 20, pattern: PHONE_RE, nullable: true })],
    ['managerUserId', r.uuid('managerUserId', { nullable: true })],
    ['openingDate', r.date('openingDate', { nullable: true })],
  ] as const)
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  const tz = r.str('timezone', { max: 60, pattern: /^[A-Za-z_]+(\/[A-Za-z_+-]+){0,2}$/, msg: 'must be an IANA time zone, e.g. Asia/Kolkata' });
  if (typeof tz === 'string') out.timezone = tz;
  if (mode === 'patch' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  checkGstinConsistency(r, out.gstin ?? undefined, undefined, out.stateCode ?? undefined);
  r.done();
  return out;
}

export interface WarehouseInput {
  branchId?: string;
  code?: string;
  name?: string;
  kind?: (typeof WAREHOUSE_KINDS)[number];
}
export function parseWarehouse(body: unknown, mode: 'create' | 'patch'): WarehouseInput {
  const r = new Reader(body, mode === 'create' ? ['branchId', 'code', 'name', 'kind'] : ['name', 'kind', 'expectedVersion']);
  const req = mode === 'create';
  const out: WarehouseInput = {};
  const branchId = r.uuid('branchId', { required: req }) as string | undefined;
  if (branchId !== undefined) out.branchId = branchId;
  const code = r.str('code', { min: 2, max: 20, upper: true, pattern: /^[A-Z0-9-]+$/, msg: 'must be 2-20 letters, digits or hyphen', required: req }) as
    string | undefined;
  if (code !== undefined) out.code = code;
  const name = r.str('name', { min: 2, max: 120, required: req }) as string | undefined;
  if (name !== undefined) out.name = name;
  const kind = r.oneOf('kind', WAREHOUSE_KINDS);
  if (kind !== undefined) out.kind = kind;
  if (mode === 'patch' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return out;
}

export interface BinInput {
  label?: string;
  rack?: string | null;
  shelf?: string | null;
  active?: boolean;
}
export function parseBin(body: unknown, mode: 'create' | 'patch'): BinInput {
  const r = new Reader(body, mode === 'create' ? ['label', 'rack', 'shelf'] : ['label', 'rack', 'shelf', 'active']);
  const out: BinInput = {};
  const label = r.str('label', { min: 1, max: 40, required: mode === 'create' }) as string | undefined;
  if (label !== undefined) out.label = label;
  const rack = r.str('rack', { max: 40, nullable: true });
  if (rack !== undefined) out.rack = rack;
  const shelf = r.str('shelf', { max: 40, nullable: true });
  if (shelf !== undefined) out.shelf = shelf;
  const active = r.bool('active');
  if (active !== undefined) out.active = active;
  r.done();
  return out;
}

export interface LicenceInput {
  branchId?: string;
  licenceType?: (typeof LICENCE_TYPES)[number];
  number?: string;
  issuingAuthority?: string;
  validFrom?: string;
  validTo?: string;
  categories?: string[];
  status?: 'ACTIVE' | 'REVOKED';
}
export function parseLicence(body: unknown, mode: 'create' | 'patch'): LicenceInput {
  const r = new Reader(
    body,
    mode === 'create'
      ? ['branchId', 'licenceType', 'number', 'issuingAuthority', 'validFrom', 'validTo', 'categories']
      : ['issuingAuthority', 'validFrom', 'validTo', 'categories', 'status', 'expectedVersion'],
  );
  const req = mode === 'create';
  const out: LicenceInput = {};
  const branchId = r.uuid('branchId', { required: req }) as string | undefined;
  if (branchId !== undefined) out.branchId = branchId;
  const t = r.oneOf('licenceType', LICENCE_TYPES, req);
  if (t !== undefined) out.licenceType = t;
  const number = r.str('number', { min: 2, max: 60, required: req }) as string | undefined;
  if (number !== undefined) out.number = number;
  const auth = r.str('issuingAuthority', { min: 2, max: 200, required: req }) as string | undefined;
  if (auth !== undefined) out.issuingAuthority = auth;
  const vf = r.date('validFrom', { required: req }) as string | undefined;
  if (vf !== undefined) out.validFrom = vf;
  const vt = r.date('validTo', { required: req }) as string | undefined;
  if (vt !== undefined) out.validTo = vt;
  if (r.has('categories')) {
    const c = r.body.categories;
    if (!Array.isArray(c) || c.length === 0 || c.length > 50) r.fail('categories', 'must be a list of 1-50 product category codes');
    else {
      const codes = c.map((x) => (typeof x === 'string' ? x.trim().toUpperCase() : ''));
      if (codes.some((x) => !/^[A-Z0-9_]{2,40}$/.test(x))) r.fail('categories', 'each category code must be 2-40 letters, digits or underscore');
      else out.categories = [...new Set(codes)];
    }
  } else if (req) r.fail('categories', 'is required');
  const st = r.oneOf('status', ['ACTIVE', 'REVOKED'] as const);
  if (st !== undefined) out.status = st;
  if (out.validFrom && out.validTo && out.validTo <= out.validFrom) r.fail('validTo', 'must be after valid from');
  if (mode === 'patch' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return out;
}

export function parseFinancialYear(body: unknown): { startDate: string; endDate: string | null } {
  const r = new Reader(body, ['startDate', 'endDate']);
  const start = r.date('startDate', { required: true }) as string | undefined;
  const end = r.date('endDate', { nullable: true });
  r.done();
  return { startDate: start!, endDate: end ?? null };
}

export function parseReason(body: unknown): string {
  const r = new Reader(body, ['reason']);
  const reason = r.str('reason', { min: 10, max: 500, required: true }) as string | undefined;
  r.done();
  return reason!;
}

export interface TaxRateInput {
  code: string;
  name: string;
  kind: (typeof TAX_KINDS)[number];
  ratePct: string;
  effectiveFrom: string;
  reason: string | null;
}
export function parseTaxRate(body: unknown): TaxRateInput {
  const r = new Reader(body, ['code', 'name', 'kind', 'ratePct', 'effectiveFrom', 'reason']);
  const code = r.str('code', { min: 2, max: 20, upper: true, pattern: /^[A-Z0-9_]+$/, msg: 'must be 2-20 letters, digits or underscore', required: true }) as
    string | undefined;
  const name = r.str('name', { min: 2, max: 80, required: true }) as string | undefined;
  const kind = r.oneOf('kind', TAX_KINDS, true);
  const eff = r.date('effectiveFrom', { required: true }) as string | undefined;
  const reason = r.str('reason', { min: 3, max: 500, nullable: true });
  let rate: string | undefined;
  const raw = r.body.ratePct;
  if (!r.has('ratePct')) r.fail('ratePct', 'is required');
  else {
    const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : '';
    if (!/^(100(\.0{1,2})?|[0-9]{1,2}(\.[0-9]{1,2})?)$/.test(s)) r.fail('ratePct', 'must be a percentage from 0 to 100 with at most 2 decimals');
    else rate = s;
  }
  if (kind && kind !== 'GST' && rate !== undefined && Number(rate) !== 0) r.fail('ratePct', `must be 0 for ${kind}`);
  r.done();
  return { code: code!, name: name!, kind: kind!, ratePct: rate!, effectiveFrom: eff!, reason: reason ?? null };
}

export function parseHsnMap(body: unknown): { hsnCode: string; taxCode: string; effectiveFrom: string } {
  const r = new Reader(body, ['hsnCode', 'taxCode', 'effectiveFrom']);
  const hsn = r.str('hsnCode', { min: 4, max: 8, pattern: HSN_RE, msg: 'must be a 4, 6 or 8 digit HSN code', required: true }) as string | undefined;
  const tax = r.str('taxCode', { min: 2, max: 20, upper: true, pattern: /^[A-Z0-9_]+$/, required: true }) as string | undefined;
  const eff = r.date('effectiveFrom', { required: true }) as string | undefined;
  r.done();
  return { hsnCode: hsn!, taxCode: tax!, effectiveFrom: eff! };
}

export function parseTaxSetting(body: unknown): { compositionScheme?: boolean; rounding?: 'PAISA' | 'RUPEE' } {
  const r = new Reader(body, ['compositionScheme', 'rounding', 'expectedVersion']);
  const out: { compositionScheme?: boolean; rounding?: 'PAISA' | 'RUPEE' } = {};
  const c = r.bool('compositionScheme');
  if (c !== undefined) out.compositionScheme = c;
  const ro = r.oneOf('rounding', ['PAISA', 'RUPEE'] as const);
  if (ro !== undefined) out.rounding = ro;
  if (Object.keys(out).length === 0 && r.errs.length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return out;
}

export interface SeriesInput {
  branchId: string;
  docType: DocType;
  fy: string;
  prefix: string;
  padding: number;
  nextNumber: number | null;
}
export function parseSeries(body: unknown): SeriesInput {
  const r = new Reader(body, ['branchId', 'docType', 'fy', 'prefix', 'padding', 'nextNumber']);
  const branchId = r.uuid('branchId', { required: true }) as string | undefined;
  const docType = r.oneOf('docType', DOC_TYPES, true);
  const fy = r.str('fy', { min: 7, max: 7, pattern: /^[0-9]{4}-[0-9]{2}$/, msg: 'must look like 2026-27', required: true }) as string | undefined;
  const prefix = r.str('prefix', {
    min: 1,
    max: 14,
    pattern: /^[A-Za-z0-9/-]{1,14}$/,
    msg: 'may contain letters, digits, "/" and "-" only (max 14)',
    required: true,
  }) as string | undefined;
  const padding = r.int('padding', 1, 10) ?? 6;
  const next = r.int('nextNumber', 1, 2_000_000_000);
  if (docType && prefix && GST_DOC_TYPES.includes(docType) && prefix.length + padding > GST_NUMBER_MAX)
    r.fail('prefix', `prefix plus padding must be at most ${GST_NUMBER_MAX} characters for GST invoice numbers`);
  r.done();
  return { branchId: branchId!, docType: docType!, fy: fy!, prefix: prefix!, padding, nextNumber: next ?? null };
}
export const seriesNumber = (prefix: string, n: number | string, padding: number): string => `${prefix}${String(n).padStart(padding, '0')}`;

export interface PrintTemplateInput {
  docType: (typeof PRINTABLE_DOC_TYPES)[number];
  paper?: (typeof PAPERS)[number];
  showLogo?: boolean;
  showLicenceNumbers?: boolean;
  showBatch?: boolean;
  showExpiry?: boolean;
  showHsn?: boolean;
  showTerms?: boolean;
  showUpiQr?: boolean;
  terms?: string | null;
  footer?: string | null;
}
/**
 * PROPOSED (M03-OD-06): on tax documents the HSN column and the licence numbers cannot be hidden - HSN because the spec says mandatory GST invoice fields
 * stay visible, licence numbers because UC-037's acceptance criterion says they print on invoices of regulated products. A tax advisor must confirm the list.
 */
export const NON_HIDEABLE: Readonly<Record<string, readonly (keyof PrintTemplateInput)[]>> = {
  TAX_INVOICE: ['showHsn', 'showLicenceNumbers'],
  CREDIT_NOTE: ['showHsn'],
  DEBIT_NOTE: ['showHsn'],
};
export function parsePrintTemplate(body: unknown): PrintTemplateInput {
  const r = new Reader(body, [
    'docType',
    'paper',
    'showLogo',
    'showLicenceNumbers',
    'showBatch',
    'showExpiry',
    'showHsn',
    'showTerms',
    'showUpiQr',
    'terms',
    'footer',
    'expectedVersion',
  ]);
  const docType = r.oneOf('docType', PRINTABLE_DOC_TYPES, true);
  const out: PrintTemplateInput = { docType: docType! };
  const paper = r.oneOf('paper', PAPERS);
  if (paper !== undefined) out.paper = paper;
  for (const k of ['showLogo', 'showLicenceNumbers', 'showBatch', 'showExpiry', 'showHsn', 'showTerms', 'showUpiQr'] as const) {
    const v = r.bool(k);
    if (v !== undefined) out[k] = v;
  }
  const terms = r.str('terms', { max: 2000, nullable: true });
  if (terms !== undefined) out.terms = terms;
  const footer = r.str('footer', { max: 500, nullable: true });
  if (footer !== undefined) out.footer = footer;
  for (const e of mandatoryVisibleErrors(out.docType, out)) r.errs.push(e);
  r.done();
  return out;
}
/** Field errors for any toggle the document type forbids hiding. Used on the submitted values and again on the merged template. */
export function mandatoryVisibleErrors(docType: string, flags: Partial<Record<keyof PrintTemplateInput, unknown>>): FieldError[] {
  return (NON_HIDEABLE[docType] ?? [])
    .filter((f) => flags[f] === false)
    .map((f) => ({ field: String(f), message: `cannot be hidden on a ${docType.replace(/_/g, ' ').toLowerCase()}` }));
}

export function parsePaymentMode(body: unknown): {
  code: (typeof PAYMENT_CODES)[number];
  enabled?: boolean;
  ledgerAccountId?: string | null;
  upiVpa?: string | null;
} {
  const r = new Reader(body, ['code', 'enabled', 'ledgerAccountId', 'upiVpa', 'expectedVersion']);
  const code = r.oneOf('code', PAYMENT_CODES, true);
  const out: { code: (typeof PAYMENT_CODES)[number]; enabled?: boolean; ledgerAccountId?: string | null; upiVpa?: string | null } = { code: code! };
  const e = r.bool('enabled');
  if (e !== undefined) out.enabled = e;
  const l = r.uuid('ledgerAccountId', { nullable: true });
  if (l !== undefined) out.ledgerAccountId = l;
  const v = r.str('upiVpa', { min: 5, max: 100, pattern: VPA_RE, msg: 'is not a valid UPI address (name@bank)', nullable: true });
  if (v !== undefined) out.upiVpa = v;
  if (v !== undefined && v !== null && code !== 'UPI') r.fail('upiVpa', 'applies to the UPI mode only');
  r.done();
  return out;
}

// ---- typed settings (UC-045): every setting has a type, range and default ----------------------------------------------------------------
export type SettingValue = boolean | number | string | null;
interface SettingDef {
  type: 'bool' | 'int' | 'enum' | 'time';
  default: SettingValue;
  min?: number;
  max?: number;
  values?: readonly string[];
  /** true = the source states the default; false = PROPOSED (the source leaves it open, M03-OD-07). */
  specified: boolean;
  description: string;
}
export const SETTINGS: Readonly<Record<string, SettingDef>> = {
  'inventory.allow_negative_stock': { type: 'bool', default: false, specified: true, description: 'Allow selling stock below zero' },
  'inventory.transfer_approval_value': {
    type: 'int',
    default: 50000,
    min: 0,
    max: 100000000,
    specified: false,
    description:
      'Estimated value (rupees) from which an inter-branch transfer needs approval by a second person before dispatch; 0 = every transfer (UC-313, D2902-OD-01)',
  },
  'inventory.fefo_enforced': { type: 'bool', default: false, specified: false, description: 'Issue earliest-expiry batches first and refuse others' },
  'inventory.near_expiry_days': {
    type: 'int',
    default: 60,
    min: 1,
    max: 730,
    specified: false,
    description: 'Days before expiry at which a batch counts as near-expiry',
  },
  'sales.price_includes_tax': { type: 'bool', default: false, specified: false, description: 'Selling prices already include tax' },
  'sales.loyalty_earn_on_sale': {
    type: 'bool',
    default: false,
    specified: false,
    description: 'Credit loyalty points to a registered customer as soon as the invoice is finalised (UC-134); off, the nightly recompute credits them',
  },
  'sales.loyalty_redeem_enabled': {
    type: 'bool',
    default: false,
    specified: true,
    description: 'Let a registered customer pay part of a bill with loyalty points (UC-135); off, no redemption is possible',
  },
  'sales.loyalty_point_value_paise': {
    type: 'int',
    default: 100,
    min: 1,
    max: 100000,
    specified: true,
    description: 'Value of one loyalty point in paise (100 = Re 1); applied when points are redeemed, never to points already redeemed',
  },
  'sales.loyalty_max_redeem_pct': {
    type: 'int',
    default: 50,
    min: 1,
    max: 100,
    specified: true,
    description: 'Highest share of one bill (percent of the total) that points may pay',
  },
  'sales.round_to_rupee': { type: 'bool', default: false, specified: false, description: 'Round invoice totals to the nearest rupee' },
  'sales.invoice_edit_window_hours': {
    type: 'int',
    default: 0,
    min: 0,
    max: 720,
    specified: true,
    description: 'Hours after finalisation during which an invoice may be edited (0 = never)',
  },
  'credit.default_days': { type: 'int', default: 0, min: 0, max: 365, specified: false, description: 'Default credit period in days' },
  'alerts.low_stock_channel': {
    type: 'enum',
    default: 'IN_APP',
    values: ['IN_APP', 'SMS', 'EMAIL', 'WHATSAPP'],
    specified: false,
    description: 'Channel for low-stock alerts',
  },
  'licence.expiring_days': {
    type: 'int',
    default: 30,
    min: 1,
    max: 365,
    specified: true,
    description: 'Days before expiry at which a licence shows as Expiring',
  },
  'licence.allow_override': {
    type: 'bool',
    default: false,
    specified: false,
    description: 'Let a Franchise Admin override an expired-licence sale block with a reason',
  },
  'business.opening_time': { type: 'time', default: null, specified: false, description: 'Opening time (HH:MM)' },
  'business.closing_time': { type: 'time', default: null, specified: false, description: 'Closing time (HH:MM)' },
};
export const COSTING_METHODS = ['WEIGHTED_AVERAGE', 'FIFO'] as const;
export function validateSettingValue(key: string, v: unknown): SettingValue {
  const def = SETTINGS[key];
  if (!def) throw validationError([{ field: key, message: 'is not a known setting' }]);
  const bad = (m: string): never => {
    throw validationError([{ field: key, message: m }]);
  };
  switch (def.type) {
    case 'bool':
      return typeof v === 'boolean' ? v : bad('must be true or false');
    case 'int':
      return typeof v === 'number' && Number.isInteger(v) && v >= (def.min ?? 0) && v <= (def.max ?? 0)
        ? v
        : bad(`must be a whole number from ${def.min} to ${def.max}`);
    case 'enum':
      return typeof v === 'string' && def.values!.includes(v) ? v : bad(`must be one of ${def.values!.join(', ')}`);
    case 'time':
      return v === null || (typeof v === 'string' && /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(v))
        ? (v as string | null)
        : bad('must be a time like 09:30, or null');
  }
}
export function parseSettingsPatch(body: unknown): {
  values: Record<string, SettingValue>;
  costingMethod?: (typeof COSTING_METHODS)[number];
  costingEffectiveFrom?: string;
} {
  const r = new Reader(body, ['settings', 'costingMethod', 'costingEffectiveFrom']);
  const out: { values: Record<string, SettingValue>; costingMethod?: (typeof COSTING_METHODS)[number]; costingEffectiveFrom?: string } = { values: {} };
  if (r.has('settings')) {
    const s = r.body.settings;
    if (!isObj(s)) r.fail('settings', 'must be an object of setting -> value');
    else
      for (const [k, v] of Object.entries(s)) {
        try {
          out.values[k] = validateSettingValue(k, v);
        } catch (e) {
          if (e instanceof DomainError) r.errs.push(...((e.details as { errors?: FieldError[] } | undefined)?.errors ?? [{ field: k, message: 'invalid' }]));
          else throw e;
        }
      }
  }
  const cm = r.oneOf('costingMethod', COSTING_METHODS);
  if (cm !== undefined) out.costingMethod = cm;
  const ce = r.date('costingEffectiveFrom');
  if (typeof ce === 'string') out.costingEffectiveFrom = ce;
  if (out.costingMethod && !out.costingEffectiveFrom)
    r.fail('costingEffectiveFrom', 'is required: the costing method can only change at the start of a financial year');
  if (!out.costingMethod && out.costingEffectiveFrom) r.fail('costingMethod', 'is required with costingEffectiveFrom');
  if (Object.keys(out.values).length === 0 && !out.costingMethod && r.errs.length === 0) r.fail('body', 'nothing to change');
  r.done();
  return out;
}
