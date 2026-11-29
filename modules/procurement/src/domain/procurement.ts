import { GSTIN_CHECKSUM_MESSAGE, GST_STATE_MESSAGE, DomainError, gstinChecksumOk, isGstStateCode, UUID_RE, cmp, dec, mul, sub, toFixed } from '#kernel';

// M06 domain rules: field validation (allow-lists, exact decimals), money arithmetic shared by order, receipt and bill so the three always agree, GST split and ageing buckets.
// Pure functions - no database - so the same rules run in the API, in workers and in tests.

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

// ---- vocabularies -----------------------------------------------------------------------------------------------------------------------
export const SUPPLIER_TYPES = ['COMPANY', 'DISTRIBUTOR', 'WHOLESALER', 'LOCAL', 'OTHER'] as const;
export const SUPPLIER_STATUSES = ['ACTIVE', 'INACTIVE', 'BLOCKED'] as const;
export const CONTACT_ROLES = ['SALES', 'ACCOUNTS', 'DISPATCH', 'OTHER'] as const;
export const SEND_CHANNELS = ['EMAIL', 'WHATSAPP', 'DOWNLOAD'] as const;
export const REJECT_REASONS = ['DAMAGED', 'SHORT_EXPIRY', 'WRONG_ITEM', 'QUALITY', 'OTHER'] as const;
export const RETURN_REASONS = ['DEFECTIVE', 'EXPIRED', 'NEAR_EXPIRY_AGREEMENT', 'WRONG_ITEM', 'EXCESS', 'RECALL', 'PRICE_DISPUTE'] as const;
/** PO states a goods receipt may be posted against (D2703 section 4). */
export const RECEIVABLE_PO_STATES: readonly string[] = ['APPROVED', 'SENT', 'PART_RECEIVED'];
/** PO states that are "in force": the revision the receipts run against. */
export const LIVE_PO_STATES: readonly string[] = ['APPROVED', 'SENT', 'PART_RECEIVED', 'RECEIVED'];

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const IFSC_RE = /^[A-Z]{4}0[A-Z0-9]{6}$/;
const PHONE_RE = /^[0-9+() -]{6,20}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// ---- field reader -----------------------------------------------------------------------------------------------------------------------
/**
 * Validates a JSON body against an allow-list (unknown keys are errors: mass-assignment guard). Getters return `undefined` when the key is absent, `null` for an
 * explicit null (only where allowed), else the validated value. Errors accumulate; `done()` throws them all at once (400 with field errors).
 */
/** A document date that has not happened yet. One day of slack, so a branch ahead of UTC (India) can still book today. */
const isFutureDay = (d: string): boolean => d > new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);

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
const nonEmpty = (r: Reader, extra: readonly string[] = []): void => {
  if (Object.keys(r.body).filter((k) => k !== 'expectedVersion' && !extra.includes(k)).length === 0) r.fail('body', 'at least one field is required');
};

// ---- money ------------------------------------------------------------------------------------------------------------------------------
const PCT = dec('0.01');
/** Rate after the line discount, 6 decimals: what stock is valued at on receipt. The ONE formula used by order, receipt and bill, so an unchanged rate never shows a variance. */
export function netUnitCost(rate: string, discountPct: string): string {
  return toFixed(mul(dec(rate), mul(sub(dec('100'), dec(discountPct)), PCT)), 6);
}
/** Taxable value of a line: quantity x net unit cost, 4 decimals (half away from zero). */
export function lineTaxable(qty: string, netUnit: string): string {
  return toFixed(mul(dec(qty), dec(netUnit)), 4);
}
export function taxOn(taxable: string, pct: string): string {
  return toFixed(mul(dec(taxable), mul(dec(pct), PCT)), 4);
}
/** GST split of a document's tax: intra-state = CGST + SGST (half each, the odd paisa to SGST), inter-state = IGST (UC-095). */
export function splitGst(tax: string, intraState: boolean): { cgst: string; sgst: string; igst: string } {
  if (!intraState) return { cgst: '0.0000', sgst: '0.0000', igst: tax };
  const cgst = toFixed(mul(dec(tax), dec('0.5')), 4);
  return { cgst, sgst: toFixed(sub(dec(tax), dec(cgst)), 4), igst: '0.0000' };
}
/** '2.000000' -> '2': the unit-precision check (UC-051) counts decimals the user meant, not the padding the parser adds. */
export const trimZeros = (s: string): string => (s.includes('.') ? s.replace(/0+$/, '').replace(/[.]$/, '') : s);
export const normName = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]/g, '');
export const normInvoice = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, '');
export const maskAccount = (n: string): string => (n.length <= 4 ? '****' : `${'*'.repeat(Math.max(4, n.length - 4))}${n.slice(-4)}`);

export const AGING_BUCKETS = ['NOT_DUE', '1-30', '31-60', '61-90', '90+'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];
export function agingBucket(dueDate: string, asOf: string): AgingBucket {
  const late = daysBetween(dueDate, asOf);
  return late <= 0 ? 'NOT_DUE' : late <= 30 ? '1-30' : late <= 60 ? '31-60' : late <= 90 ? '61-90' : '90+';
}

/** Guards a CSV cell against spreadsheet formula injection (a supplier named "=HYPERLINK(...)" must not run on export). */
export const csvCell = (v: unknown): string => {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// ---- supplier (UC-091) ------------------------------------------------------------------------------------------------------------------
export interface SupplierInput {
  name: string;
  type?: (typeof SUPPLIER_TYPES)[number];
  gstin?: string | null;
  pan?: string | null;
  stateCode: string;
  address?: string | null;
  creditDays?: number;
  creditLimit?: string;
  leadTimeDays?: number | null;
  paymentTerms?: string | null;
  brandIds?: string[];
  tdsApplicable?: boolean;
  tcsApplicable?: boolean;
  openingBalance?: string;
  openingBalanceDate?: string;
  openingBranchId?: string;
  confirmDuplicate?: boolean;
}
export function parseSupplier(body: unknown, mode: 'create' | 'update'): SupplierInput {
  const create = mode === 'create';
  const r = new Reader(body, [
    'name',
    'type',
    'gstin',
    'pan',
    'stateCode',
    'address',
    'creditDays',
    'creditLimit',
    'leadTimeDays',
    'paymentTerms',
    'brandIds',
    'tdsApplicable',
    'tcsApplicable',
    'confirmDuplicate',
    ...(create ? ['openingBalance', 'openingBalanceDate', 'openingBranchId'] : []),
  ]);
  const out = {} as SupplierInput;
  const name = r.str('name', { min: 2, max: 120, required: create, check: (v) => (/[<>]/.test(v) ? 'cannot contain < or >' : null) });
  if (name !== undefined) out.name = name as string;
  const type = r.oneOf('type', SUPPLIER_TYPES);
  if (type !== undefined) out.type = type;
  const gstin = r.str('gstin', {
    min: 15,
    max: 15,
    upper: true,
    pattern: GSTIN_RE,
    msg: 'is not a valid GSTIN',
    check: (v) => (gstinChecksumOk(v) ? null : GSTIN_CHECKSUM_MESSAGE),
    nullable: true,
  });
  if (gstin !== undefined) out.gstin = gstin;
  const pan = r.str('pan', { min: 10, max: 10, upper: true, pattern: PAN_RE, msg: 'is not a valid PAN', nullable: true });
  if (pan !== undefined) out.pan = pan;
  const state = r.str('stateCode', {
    min: 2,
    max: 2,
    pattern: /^[0-9]{2}$/,
    msg: GST_STATE_MESSAGE,
    check: (v) => (isGstStateCode(v) ? null : GST_STATE_MESSAGE),
    required: create,
  });
  if (state !== undefined) out.stateCode = state as string;
  // UC-091: the GSTIN state must match the state
  const stateForCheck = out.stateCode;
  if (out.gstin && stateForCheck && out.gstin.slice(0, 2) !== stateForCheck)
    r.fail('gstin', `the GSTIN state (${out.gstin.slice(0, 2)}) does not match the state ${stateForCheck}`);
  if (out.gstin && !stateForCheck && !create) r.fail('stateCode', 'send the state together with the GSTIN so they can be checked');
  const address = r.str('address', { max: 500, nullable: true });
  if (address !== undefined) out.address = address;
  const cd = r.int('creditDays', 0, 365);
  if (cd !== undefined && cd !== null) out.creditDays = cd;
  const cl = r.decimal('creditLimit', { dp: 4 });
  if (cl !== undefined && cl !== null) out.creditLimit = cl;
  const lt = r.int('leadTimeDays', 0, 365, { nullable: true });
  if (lt !== undefined) out.leadTimeDays = lt;
  const pt = r.str('paymentTerms', { max: 200, nullable: true });
  if (pt !== undefined) out.paymentTerms = pt;
  const brands = r.arr('brandIds', 100);
  if (brands) {
    if (brands.some((b) => typeof b !== 'string' || !UUID_RE.test(b))) r.fail('brandIds', 'must be a list of ids');
    else out.brandIds = [...new Set(brands as string[])];
  }
  for (const k of ['tdsApplicable', 'tcsApplicable'] as const) {
    const v = r.bool(k);
    if (v !== undefined) out[k] = v;
  }
  const cdup = r.bool('confirmDuplicate');
  if (cdup !== undefined) out.confirmDuplicate = cdup;
  if (create) {
    const ob = r.decimal('openingBalance', { dp: 4 });
    if (ob !== undefined && ob !== null) out.openingBalance = ob;
    const obd = r.date('openingBalanceDate');
    if (obd) out.openingBalanceDate = obd;
    const obb = r.uuid('openingBranchId');
    if (obb) out.openingBranchId = obb;
    if (out.openingBalance && dec(out.openingBalance) > 0n && !out.openingBranchId) r.fail('openingBranchId', 'is required when there is an opening balance');
  } else nonEmpty(r);
  r.done();
  return out;
}
export interface ContactInput {
  role: (typeof CONTACT_ROLES)[number];
  name: string;
  phone: string | null;
  email: string | null;
  isPrimary: boolean;
}
export function parseContact(body: unknown): ContactInput {
  const r = new Reader(body, ['role', 'name', 'phone', 'email', 'isPrimary']);
  const role = r.oneOf('role', CONTACT_ROLES) ?? 'SALES';
  const name = r.str('name', { max: 100, required: true }) as string | undefined;
  const phone = r.str('phone', { max: 20, pattern: PHONE_RE, msg: 'is not a valid phone number', nullable: true });
  const email = r.str('email', { max: 120, pattern: EMAIL_RE, msg: 'is not a valid email address', nullable: true });
  const isPrimary = r.bool('isPrimary');
  r.done();
  return { role, name: name!, phone: phone ?? null, email: email ?? null, isPrimary: isPrimary ?? false };
}
export interface BankInput {
  accountName: string;
  accountNo: string;
  ifsc: string;
  bankName: string | null;
}
export function parseBank(body: unknown): BankInput {
  const r = new Reader(body, ['accountName', 'accountNo', 'ifsc', 'bankName']);
  const accountName = r.str('accountName', { min: 2, max: 120, required: true }) as string | undefined;
  const accountNo = r.str('accountNo', { min: 6, max: 34, pattern: /^[0-9A-Za-z]{6,34}$/, msg: 'must be 6-34 letters or digits', required: true }) as
    string | undefined;
  const ifsc = r.str('ifsc', {
    min: 11,
    max: 11,
    upper: true,
    pattern: IFSC_RE,
    msg: 'must be 4 letters, 0 and 6 letters or digits (e.g. HDFC0001234)',
    required: true,
  }) as string | undefined;
  const bankName = r.str('bankName', { max: 80, nullable: true });
  r.done();
  return { accountName: accountName!, accountNo: accountNo!, ifsc: ifsc!, bankName: bankName ?? null };
}

// ---- purchase order (UC-095) ------------------------------------------------------------------------------------------------------------
export interface OrderLineInput {
  lineId?: string;
  skuId: string;
  qty: string;
  uomId?: string;
  rate: string;
  discountPct: string;
}
export interface OrderInput {
  branchId: string;
  supplierId: string;
  warehouseId: string;
  orderDate: string;
  expectedDate: string | null;
  notes: string | null;
  lines: OrderLineInput[];
}
export function parseOrder(body: unknown, mode: 'create' | 'update'): Partial<OrderInput> & { lines?: OrderLineInput[] } {
  const create = mode === 'create';
  const r = new Reader(body, ['branchId', 'supplierId', 'warehouseId', 'orderDate', 'expectedDate', 'notes', 'lines']);
  const out: Partial<OrderInput> = {};
  for (const k of ['branchId', 'supplierId', 'warehouseId'] as const) {
    const v = r.uuid(k, { required: create });
    if (v) out[k] = v;
  }
  const od = r.date('orderDate', { required: create }); // an order may be dated ahead (a planned order); receipts, bills and payments record what has happened and may not be
  if (od) out.orderDate = od;
  const ed = r.date('expectedDate', { nullable: true });
  if (ed !== undefined) out.expectedDate = ed;
  const notes = r.str('notes', { max: 1000, nullable: true });
  if (notes !== undefined) out.notes = notes;
  if (out.expectedDate && out.orderDate && out.expectedDate < out.orderDate) r.fail('expectedDate', 'cannot be before the order date');
  const arr = r.arr('lines', 200, { required: create, min: 1 });
  if (arr) {
    const seen = new Set<string>();
    out.lines = arr.map((raw, i) => {
      const c = new Reader(raw, ['lineId', 'skuId', 'qty', 'uomId', 'rate', 'discountPct'], `lines[${i}]`);
      const sku = c.uuid('skuId', { required: true }) as string | undefined;
      const qty = c.decimal('qty', { dp: 6, positive: true, required: true }) as string | undefined;
      const uomId = c.uuid('uomId');
      const rate = c.decimal('rate', { dp: 4, required: true }) as string | undefined;
      const disc = (c.decimal('discountPct', { dp: 4, max: '100' }) as string | undefined) ?? '0.0000';
      const lineId = c.uuid('lineId');
      r.errs.push(...c.errs);
      if (sku && seen.has(sku)) r.fail(`lines[${i}].skuId`, 'the product appears twice; merge the quantities');
      if (sku) seen.add(sku);
      return { ...(lineId ? { lineId } : {}), skuId: sku!, qty: qty!, ...(uomId ? { uomId } : {}), rate: rate!, discountPct: disc };
    });
  }
  if (!create && Object.keys(r.body).length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return out as Partial<OrderInput> & { lines?: OrderLineInput[] };
}
export function parseReason(body: unknown, min = 5): string {
  const r = new Reader(body, ['reason']);
  const reason = r.str('reason', { min, max: 500, required: true }) as string | undefined;
  r.done();
  return reason!;
}
export function parseSend(body: unknown): { channel: (typeof SEND_CHANNELS)[number]; detail: string | null } {
  const r = new Reader(body, ['channel', 'detail']);
  const channel = r.oneOf('channel', SEND_CHANNELS, true);
  const detail = r.str('detail', { max: 200, nullable: true });
  r.done();
  return { channel: channel!, detail: detail ?? null };
}

// ---- goods receipt (UC-098..100) --------------------------------------------------------------------------------------------------------
export interface GrnLineInput {
  poLineId: string | null;
  skuId: string | null;
  uomId: string | null;
  receivedQty: string;
  acceptedQty: string | null;
  rejectedQty: string;
  damagedQty: string;
  freeQty: string;
  rejectReason: (typeof REJECT_REASONS)[number] | null;
  unitCost: string | null;
  batchNo: string | null;
  mfgDate: string | null;
  expiryDate: string | null;
}
export interface GrnInput {
  poId: string | null;
  supplierId: string | null;
  branchId: string | null;
  warehouseId: string | null;
  rejectWarehouseId: string | null;
  receiptDate: string;
  challanNo: string | null;
  notes: string | null;
  lines: GrnLineInput[];
}
export function parseGrn(body: unknown): GrnInput {
  const r = new Reader(body, ['poId', 'supplierId', 'branchId', 'warehouseId', 'rejectWarehouseId', 'receiptDate', 'challanNo', 'notes', 'lines']);
  const poId = r.uuid('poId', { nullable: true });
  const supplierId = r.uuid('supplierId', { nullable: true });
  const branchId = r.uuid('branchId', { nullable: true });
  const warehouseId = r.uuid('warehouseId', { nullable: true });
  const rejectWarehouseId = r.uuid('rejectWarehouseId', { nullable: true });
  const receiptDate = r.date('receiptDate', { required: true }) as string | undefined;
  if (receiptDate && isFutureDay(receiptDate)) r.fail('receiptDate', 'cannot be in the future');
  const challanNo = r.str('challanNo', { max: 60, nullable: true });
  const notes = r.str('notes', { max: 1000, nullable: true });
  if (!poId && !(supplierId && branchId && warehouseId))
    r.fail('poId', 'send a purchase order, or supplierId + branchId + warehouseId for a receipt without one');
  const arr = r.arr('lines', 200, { required: true, min: 1 });
  const lines = (arr ?? []).map((raw, i): GrnLineInput => {
    const c = new Reader(
      raw,
      [
        'poLineId',
        'skuId',
        'uomId',
        'receivedQty',
        'acceptedQty',
        'rejectedQty',
        'damagedQty',
        'freeQty',
        'rejectReason',
        'unitCost',
        'batchNo',
        'mfgDate',
        'expiryDate',
      ],
      `lines[${i}]`,
    );
    const poLineId = c.uuid('poLineId', { nullable: true });
    const skuId = c.uuid('skuId', { nullable: true });
    const uomId = c.uuid('uomId', { nullable: true });
    const rec = c.decimal('receivedQty', { dp: 6, positive: true, required: true }) as string | undefined;
    const acc = c.decimal('acceptedQty', { dp: 6, nullable: true });
    const rej = (c.decimal('rejectedQty', { dp: 6 }) as string | undefined) ?? '0.000000';
    const dmg = (c.decimal('damagedQty', { dp: 6 }) as string | undefined) ?? '0.000000';
    const free = (c.decimal('freeQty', { dp: 6 }) as string | undefined) ?? '0.000000';
    const reason = c.oneOf('rejectReason', REJECT_REASONS);
    const unitCost = c.decimal('unitCost', { dp: 6, nullable: true });
    const batchNo = c.str('batchNo', { max: 60, nullable: true });
    const mfg = c.date('mfgDate', { nullable: true });
    const exp = c.date('expiryDate', { nullable: true });
    if (!poLineId && !skuId) c.fail('skuId', 'is required when the line is not on a purchase order');
    if (!poId && !unitCost) c.fail('unitCost', 'is required for a receipt without a purchase order');
    if (!poId && !skuId) c.fail('skuId', 'is required for a receipt without a purchase order');
    if (rec) {
      if (dec(rej) + dec(dmg) > dec(rec)) c.fail('rejectedQty', 'rejected + damaged cannot exceed the received quantity');
      else if (acc !== null && acc !== undefined && dec(acc) + dec(rej) + dec(dmg) !== dec(rec))
        c.fail('acceptedQty', 'accepted + rejected + damaged must equal the received quantity');
      if (dec(rej) + dec(dmg) > 0n && !reason) c.fail('rejectReason', 'is required when goods are rejected or damaged');
    }
    if (mfg && exp && exp < mfg) c.fail('expiryDate', 'cannot be before the manufacturing date');
    r.errs.push(...c.errs);
    return {
      poLineId: poLineId ?? null,
      skuId: skuId ?? null,
      uomId: uomId ?? null,
      receivedQty: rec!,
      acceptedQty: acc ?? null,
      rejectedQty: rej,
      damagedQty: dmg,
      freeQty: free,
      rejectReason: reason ?? null,
      unitCost: unitCost ?? null,
      batchNo: batchNo ?? null,
      mfgDate: mfg ?? null,
      expiryDate: exp ?? null,
    };
  });
  r.done();
  return {
    poId: poId ?? null,
    supplierId: supplierId ?? null,
    branchId: branchId ?? null,
    warehouseId: warehouseId ?? null,
    rejectWarehouseId: rejectWarehouseId ?? null,
    receiptDate: receiptDate!,
    challanNo: challanNo ?? null,
    notes: notes ?? null,
    lines,
  };
}

// ---- purchase bill (UC-101/102) ---------------------------------------------------------------------------------------------------------
export interface BillLineInput {
  grnLineId?: string;
  qty: string;
  rate: string;
  discountPct: string;
  // direct purchase only
  skuId?: string;
  uomId?: string;
  batchNo?: string | null;
  mfgDate?: string | null;
  expiryDate?: string | null;
}
export interface BillInput {
  supplierId: string;
  branchId: string;
  supplierInvoiceNo: string;
  invoiceDate: string;
  dueDate: string | null;
  notes: string | null;
  warehouseId?: string;
  lines: BillLineInput[];
}
export function parseBill(body: unknown, direct: boolean): BillInput {
  const r = new Reader(body, ['supplierId', 'branchId', 'supplierInvoiceNo', 'invoiceDate', 'dueDate', 'notes', 'lines', ...(direct ? ['warehouseId'] : [])]);
  const supplierId = r.uuid('supplierId', { required: true }) as string | undefined;
  const branchId = r.uuid('branchId', { required: true }) as string | undefined;
  const invNo = r.str('supplierInvoiceNo', { max: 60, required: true }) as string | undefined;
  if (invNo && !/[A-Za-z0-9]/.test(invNo)) r.fail('supplierInvoiceNo', 'must contain letters or digits');
  const invoiceDate = r.date('invoiceDate', { required: true }) as string | undefined;
  if (invoiceDate && isFutureDay(invoiceDate)) r.fail('invoiceDate', 'cannot be in the future');
  const dueDate = r.date('dueDate', { nullable: true });
  if (dueDate && invoiceDate && dueDate < invoiceDate) r.fail('dueDate', 'cannot be before the invoice date');
  const notes = r.str('notes', { max: 1000, nullable: true });
  const warehouseId = direct ? (r.uuid('warehouseId', { required: true }) as string | undefined) : undefined;
  const arr = r.arr('lines', 200, { required: true, min: 1 });
  const lines = (arr ?? []).map((raw, i): BillLineInput => {
    const c = new Reader(
      raw,
      direct ? ['skuId', 'uomId', 'qty', 'rate', 'discountPct', 'batchNo', 'mfgDate', 'expiryDate'] : ['grnLineId', 'qty', 'rate', 'discountPct'],
      `lines[${i}]`,
    );
    const qty = c.decimal('qty', { dp: 6, positive: true, required: true }) as string | undefined;
    const rate = c.decimal('rate', { dp: 4, required: true }) as string | undefined;
    const disc = (c.decimal('discountPct', { dp: 4, max: '100' }) as string | undefined) ?? '0.0000';
    const base = { qty: qty!, rate: rate!, discountPct: disc };
    let line: BillLineInput;
    if (direct) {
      const skuId = c.uuid('skuId', { required: true }) as string | undefined;
      const uomId = c.uuid('uomId');
      const batchNo = c.str('batchNo', { max: 60, nullable: true });
      const mfg = c.date('mfgDate', { nullable: true });
      const exp = c.date('expiryDate', { nullable: true });
      if (mfg && exp && exp < mfg) c.fail('expiryDate', 'cannot be before the manufacturing date');
      line = { ...base, skuId: skuId!, ...(uomId ? { uomId } : {}), batchNo: batchNo ?? null, mfgDate: mfg ?? null, expiryDate: exp ?? null };
    } else {
      const grnLineId = c.uuid('grnLineId', { required: true }) as string | undefined;
      line = { ...base, grnLineId: grnLineId! };
    }
    r.errs.push(...c.errs);
    return line;
  });
  r.done();
  return {
    supplierId: supplierId!,
    branchId: branchId!,
    supplierInvoiceNo: invNo!,
    invoiceDate: invoiceDate!,
    dueDate: dueDate ?? null,
    notes: notes ?? null,
    ...(warehouseId ? { warehouseId } : {}),
    lines,
  };
}

// ---- return, payment, settings ----------------------------------------------------------------------------------------------------------
export interface ReturnInput {
  billId: string;
  returnDate: string;
  reason: (typeof RETURN_REASONS)[number];
  note: string | null;
  lines: { billLineId: string; qty: string; warehouseId: string | null }[];
}
export function parseReturn(body: unknown): ReturnInput {
  const r = new Reader(body, ['billId', 'returnDate', 'reason', 'note', 'lines']);
  const billId = r.uuid('billId', { required: true }) as string | undefined;
  const returnDate = r.date('returnDate', { required: true }) as string | undefined;
  if (returnDate && isFutureDay(returnDate)) r.fail('returnDate', 'cannot be in the future');
  const reason = r.oneOf('reason', RETURN_REASONS, true);
  const note = r.str('note', { max: 1000, nullable: true });
  const arr = r.arr('lines', 200, { required: true, min: 1 });
  const seen = new Set<string>();
  const lines = (arr ?? []).map((raw, i) => {
    const c = new Reader(raw, ['billLineId', 'qty', 'warehouseId'], `lines[${i}]`);
    const billLineId = c.uuid('billLineId', { required: true }) as string | undefined;
    const qty = c.decimal('qty', { dp: 6, positive: true, required: true }) as string | undefined;
    const warehouseId = c.uuid('warehouseId', { nullable: true });
    r.errs.push(...c.errs);
    if (billLineId && seen.has(billLineId)) r.fail(`lines[${i}].billLineId`, 'the bill line appears twice');
    if (billLineId) seen.add(billLineId);
    return { billLineId: billLineId!, qty: qty!, warehouseId: warehouseId ?? null };
  });
  r.done();
  return { billId: billId!, returnDate: returnDate!, reason: reason!, note: note ?? null, lines };
}
export interface PaymentInput {
  supplierId: string;
  branchId: string;
  paymentDate: string;
  modeCode: string;
  reference: string | null;
  bankId: string | null;
  amount: string;
  allocations: { billId: string; amount: string }[] | null;
}
export function parsePayment(body: unknown): PaymentInput {
  const r = new Reader(body, ['supplierId', 'branchId', 'paymentDate', 'modeCode', 'reference', 'bankId', 'amount', 'allocations']);
  const supplierId = r.uuid('supplierId', { required: true }) as string | undefined;
  const branchId = r.uuid('branchId', { required: true }) as string | undefined;
  const paymentDate = r.date('paymentDate', { required: true }) as string | undefined;
  if (paymentDate && isFutureDay(paymentDate)) r.fail('paymentDate', 'cannot be in the future');
  const modeCode = r.str('modeCode', { max: 20, upper: true, pattern: /^[A-Z_]{2,20}$/, msg: 'is not a payment mode code', required: true }) as
    string | undefined;
  const reference = r.str('reference', { max: 80, nullable: true });
  const bankId = r.uuid('bankId', { nullable: true });
  const amount = r.decimal('amount', { dp: 4, positive: true, required: true }) as string | undefined;
  const arr = r.arr('allocations', 200);
  let allocations: { billId: string; amount: string }[] | null = null;
  if (arr) {
    const seen = new Set<string>();
    allocations = arr.map((raw, i) => {
      const c = new Reader(raw, ['billId', 'amount'], `allocations[${i}]`);
      const billId = c.uuid('billId', { required: true }) as string | undefined;
      const a = c.decimal('amount', { dp: 4, positive: true, required: true }) as string | undefined;
      r.errs.push(...c.errs);
      if (billId && seen.has(billId)) r.fail(`allocations[${i}].billId`, 'the bill appears twice');
      if (billId) seen.add(billId);
      return { billId: billId!, amount: a! };
    });
    if (amount && allocations.reduce((s, a) => s + (a.amount ? dec(a.amount) : 0n), 0n) > dec(amount))
      r.fail('allocations', 'the allocations add up to more than the payment');
  }
  r.done();
  return {
    supplierId: supplierId!,
    branchId: branchId!,
    paymentDate: paymentDate!,
    modeCode: modeCode!,
    reference: reference ?? null,
    bankId: bankId ?? null,
    amount: amount!,
    allocations,
  };
}
export function parseAllocations(body: unknown): { billId: string; amount: string }[] {
  const r = new Reader(body, ['allocations']);
  const arr = r.arr('allocations', 200, { required: true, min: 1 });
  const out = (arr ?? []).map((raw, i) => {
    const c = new Reader(raw, ['billId', 'amount'], `allocations[${i}]`);
    const billId = c.uuid('billId', { required: true }) as string | undefined;
    const a = c.decimal('amount', { dp: 4, positive: true, required: true }) as string | undefined;
    r.errs.push(...c.errs);
    return { billId: billId!, amount: a! };
  });
  r.done();
  return out;
}
export interface SettingsInput {
  allowDirectPurchase?: boolean;
  receiptTolerancePct?: string;
  priceTolerancePct?: string;
}
export function parseSettings(body: unknown): SettingsInput {
  const r = new Reader(body, ['allowDirectPurchase', 'receiptTolerancePct', 'priceTolerancePct']);
  const out: SettingsInput = {};
  const a = r.bool('allowDirectPurchase');
  if (a !== undefined) out.allowDirectPurchase = a;
  for (const k of ['receiptTolerancePct', 'priceTolerancePct'] as const) {
    const v = r.decimal(k, { dp: 4, max: '100' });
    if (v !== undefined && v !== null) out[k] = v;
  }
  nonEmpty(r);
  r.done();
  return out;
}
