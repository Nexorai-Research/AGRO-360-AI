import { DomainError, UUID_RE, isFutureDay } from '#kernel';

// Pure validation for M05 (no database). Quantities are decimal strings with at most 6 places, costs at most 6 (stored) - money totals are rounded to 4 by the callers.

export interface FieldError {
  field: string;
  message: string;
}
export function invalid(errors: FieldError[]): DomainError {
  return new DomainError('VALIDATION_FAILED', errors.map((e) => `${e.field}: ${e.message}`).join('; '), { errors });
}

export const ZERO_BATCH = '00000000-0000-0000-0000-000000000000';
export const ADJUST_REASONS = ['DAMAGE', 'LEAKAGE', 'THEFT', 'SAMPLE', 'FOUND', 'OTHER'] as const;
// LEAKAGE and OTHER may carry a count correction in either direction; these three can only remove stock
const LOSS_REASONS: readonly string[] = ['DAMAGE', 'THEFT', 'SAMPLE'];
export const DAMAGE_REASONS = ['DAMAGED', 'LEAKAGE', 'PEST', 'MOISTURE', 'EXPIRED', 'OTHER'] as const;
export const TRANSFER_PURPOSES = ['TRANSFER', 'QUARANTINE', 'DAMAGE'] as const;

const QTY_RE = /^\d{1,12}(\.\d{1,6})?$/;
const COST_RE = /^\d{1,13}(\.\d{1,6})?$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export class Reader {
  readonly errs: FieldError[] = [];
  readonly body: Record<string, unknown>;
  constructor(body: unknown, allowed: readonly string[], prefix = '') {
    this.prefix = prefix;
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      this.body = {};
      this.errs.push({ field: prefix || 'body', message: 'must be an object' });
      return;
    }
    this.body = body as Record<string, unknown>;
    for (const k of Object.keys(this.body)) if (!allowed.includes(k)) this.errs.push({ field: this.f(k), message: 'is not an accepted field' });
  }
  private readonly prefix: string;
  private f(name: string): string {
    return this.prefix ? `${this.prefix}.${name}` : name;
  }
  fail(field: string, message: string): void {
    this.errs.push({ field: this.f(field), message });
  }
  has(name: string): boolean {
    return this.body[name] !== undefined && this.body[name] !== null && this.body[name] !== '';
  }
  uuid(name: string, optional = false): string | undefined {
    const v = this.body[name];
    if (!this.has(name)) {
      if (!optional) this.fail(name, 'is required');
      return undefined;
    }
    if (typeof v !== 'string' || !UUID_RE.test(v)) {
      this.fail(name, 'must be an id');
      return undefined;
    }
    return v.toLowerCase();
  }
  text(name: string, min: number, max: number, optional = false): string | undefined {
    const v = this.body[name];
    if (!this.has(name)) {
      if (!optional) this.fail(name, 'is required');
      return undefined;
    }
    if (typeof v !== 'string' || v.trim().length < min || v.trim().length > max) {
      this.fail(name, `must be ${min}-${max} characters`);
      return undefined;
    }
    return v.trim();
  }
  date(name: string, optional = false): string | undefined {
    const v = this.body[name];
    if (!this.has(name)) {
      if (!optional) this.fail(name, 'is required');
      return undefined;
    }
    if (
      typeof v !== 'string' ||
      !DATE_RE.test(v) ||
      Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ||
      new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) !== v
    ) {
      this.fail(name, 'must be a date like 2026-04-01');
      return undefined;
    }
    return v;
  }
  /** Positive quantity (> 0), at most 6 decimals. Numbers are refused: JSON floats are not exact. */
  qty(name: string, optional = false): string | undefined {
    return this.decimal(name, QTY_RE, 'a quantity greater than 0 with at most 6 decimals', true, optional);
  }
  /** Signed quantity (non-zero), for adjustment lines. */
  signedQty(name: string): string | undefined {
    const v = this.body[name];
    if (typeof v !== 'string' || !/^-?\d{1,12}(\.\d{1,6})?$/.test(v) || /^-?0+(\.0+)?$/.test(v)) {
      this.fail(name, 'must be a non-zero quantity with at most 6 decimals, as text, e.g. "-2" or "1.5"');
      return undefined;
    }
    return v;
  }
  /** Cost >= 0, at most 6 decimals. */
  cost(name: string, optional = false): string | undefined {
    return this.decimal(name, COST_RE, 'a cost of 0 or more with at most 6 decimals', false, optional);
  }
  private decimal(name: string, re: RegExp, what: string, positive: boolean, optional: boolean): string | undefined {
    const v = this.body[name];
    if (!this.has(name)) {
      if (!optional) this.fail(name, 'is required');
      return undefined;
    }
    if (typeof v !== 'string' || !re.test(v) || (positive && /^0+(\.0+)?$/.test(v))) {
      this.fail(name, `must be ${what}, written as text`);
      return undefined;
    }
    return v;
  }
  oneOf<T extends string>(name: string, values: readonly T[], optional = false): T | undefined {
    const v = this.body[name];
    if (!this.has(name)) {
      if (!optional) this.fail(name, 'is required');
      return undefined;
    }
    if (typeof v !== 'string' || !(values as readonly string[]).includes(v)) {
      this.fail(name, `must be one of ${values.join(', ')}`);
      return undefined;
    }
    return v as T;
  }
  bool(name: string, optional = true): boolean | undefined {
    const v = this.body[name];
    if (v === undefined || v === null) {
      if (!optional) this.fail(name, 'is required');
      return undefined;
    }
    if (typeof v !== 'boolean') {
      this.fail(name, 'must be true or false');
      return undefined;
    }
    return v;
  }
  array(name: string, min: number, max: number): unknown[] {
    const v = this.body[name];
    if (!Array.isArray(v) || v.length < min || v.length > max) {
      this.fail(name, `must be a list of ${min}-${max} items`);
      return [];
    }
    return v;
  }
  done(): void {
    if (this.errs.length > 0) throw invalid(this.errs);
  }
}

// ---- opening stock (UC-066) -------------------------------------------------------------------------------------------------------------
export interface OpeningLineInput {
  skuId: string;
  batchNo?: string;
  mfgDate?: string;
  expiryDate?: string;
  qty: string;
  unitCost: string;
}
export interface OpeningInput {
  warehouseId: string;
  asOnDate: string;
  reason?: string;
  lines: OpeningLineInput[];
}
export const MAX_OPENING_LINES = 2000;
export function parseOpening(body: unknown): OpeningInput {
  const r = new Reader(body, ['warehouseId', 'asOnDate', 'reason', 'lines']);
  const warehouseId = r.uuid('warehouseId');
  const asOnDate = r.date('asOnDate');
  if (asOnDate && isFutureDay(asOnDate)) r.fail('asOnDate', 'cannot be in the future');
  const reason = r.text('reason', 3, 500, true);
  const lines: OpeningLineInput[] = [];
  r.array('lines', 1, MAX_OPENING_LINES).forEach((raw, i) => {
    const l = new Reader(raw, ['skuId', 'batchNo', 'mfgDate', 'expiryDate', 'qty', 'unitCost'], `lines[${i}]`);
    const skuId = l.uuid('skuId');
    const batchNo = l.text('batchNo', 1, 60, true);
    const mfgDate = l.date('mfgDate', true);
    const expiryDate = l.date('expiryDate', true);
    const qty = l.qty('qty');
    const unitCost = l.cost('unitCost');
    if (mfgDate && expiryDate && expiryDate < mfgDate) l.fail('expiryDate', 'cannot be before the manufacturing date');
    // zero-cost stock has no value and would block a corrected re-post; stock that has already expired on the opening date is not usable stock
    if (unitCost && /^0+(\.0+)?$/.test(unitCost)) l.fail('unitCost', 'must be greater than 0');
    if (expiryDate && asOnDate && expiryDate < asOnDate) l.fail('expiryDate', `is before the as-on date (${asOnDate}); expired stock cannot be opened`);
    r.errs.push(...l.errs);
    if (skuId && qty && unitCost)
      lines.push({ skuId, qty, unitCost, ...(batchNo ? { batchNo } : {}), ...(mfgDate ? { mfgDate } : {}), ...(expiryDate ? { expiryDate } : {}) });
  });
  r.done();
  return { warehouseId: warehouseId!, asOnDate: asOnDate!, lines, ...(reason ? { reason } : {}) };
}

// ---- adjustments (UC-070) ---------------------------------------------------------------------------------------------------------------
export interface AdjustmentLineInput {
  warehouseId: string;
  skuId: string;
  batchId?: string;
  qtyDelta: string;
  unitCost?: string;
}
export interface AdjustmentInput {
  branchId: string;
  reasonCode: (typeof ADJUST_REASONS)[number];
  remarks?: string;
  adjustmentDate?: string;
  lines: AdjustmentLineInput[];
}
export function parseAdjustment(body: unknown): AdjustmentInput {
  const r = new Reader(body, ['branchId', 'reasonCode', 'remarks', 'adjustmentDate', 'lines']);
  const branchId = r.uuid('branchId');
  const reasonCode = r.oneOf('reasonCode', ADJUST_REASONS);
  const remarks = r.text('remarks', 1, 500, true);
  const adjustmentDate = r.date('adjustmentDate', true);
  if (adjustmentDate && isFutureDay(adjustmentDate)) r.fail('adjustmentDate', 'cannot be in the future');
  const lines: AdjustmentLineInput[] = [];
  r.array('lines', 1, 200).forEach((raw, i) => {
    const l = new Reader(raw, ['warehouseId', 'skuId', 'batchId', 'qtyDelta', 'unitCost'], `lines[${i}]`);
    const warehouseId = l.uuid('warehouseId');
    const skuId = l.uuid('skuId');
    const batchId = l.uuid('batchId', true);
    const qtyDelta = l.signedQty('qtyDelta');
    const unitCost = l.cost('unitCost', true);
    if (qtyDelta) {
      const gain = !qtyDelta.startsWith('-');
      // a loss reason cannot add stock and FOUND cannot remove it; extra stock needs a cost or it is booked at value 0
      if (gain && reasonCode && LOSS_REASONS.includes(reasonCode)) l.fail('qtyDelta', `must be negative for ${reasonCode.toLowerCase()} (stock is leaving)`);
      if (!gain && reasonCode === 'FOUND') l.fail('qtyDelta', 'must be positive for found stock');
      if (gain && (!unitCost || /^0+(\.0+)?$/.test(unitCost))) l.fail('unitCost', 'is required (greater than 0) when stock is added');
    }
    r.errs.push(...l.errs);
    if (warehouseId && skuId && qtyDelta) lines.push({ warehouseId, skuId, qtyDelta, ...(batchId ? { batchId } : {}), ...(unitCost ? { unitCost } : {}) });
  });
  r.done();
  return { branchId: branchId!, reasonCode: reasonCode!, lines, ...(remarks ? { remarks } : {}), ...(adjustmentDate ? { adjustmentDate } : {}) };
}

// ---- transfers (UC-071) -----------------------------------------------------------------------------------------------------------------
export interface TransferLineInput {
  skuId: string;
  batchId?: string;
  qty: string;
  fefoOverrideReason?: string;
}
export interface TransferInput {
  fromWarehouseId: string;
  toWarehouseId: string;
  transferDate?: string;
  reasonCode?: string;
  remarks?: string;
  lines: TransferLineInput[];
}
export function parseTransfer(body: unknown): TransferInput {
  const r = new Reader(body, ['fromWarehouseId', 'toWarehouseId', 'transferDate', 'reasonCode', 'remarks', 'lines']);
  const fromWarehouseId = r.uuid('fromWarehouseId');
  const toWarehouseId = r.uuid('toWarehouseId');
  if (fromWarehouseId && toWarehouseId && fromWarehouseId === toWarehouseId) r.fail('toWarehouseId', 'must differ from the source warehouse');
  const transferDate = r.date('transferDate', true);
  if (transferDate && isFutureDay(transferDate)) r.fail('transferDate', 'cannot be in the future');
  const reasonCode = r.text('reasonCode', 1, 40, true);
  const remarks = r.text('remarks', 1, 500, true);
  const lines: TransferLineInput[] = [];
  r.array('lines', 1, 200).forEach((raw, i) => {
    const l = new Reader(raw, ['skuId', 'batchId', 'qty', 'fefoOverrideReason'], `lines[${i}]`);
    const skuId = l.uuid('skuId');
    const batchId = l.uuid('batchId', true);
    const qty = l.qty('qty');
    const fefoOverrideReason = l.text('fefoOverrideReason', 3, 300, true);
    r.errs.push(...l.errs);
    if (skuId && qty) lines.push({ skuId, qty, ...(batchId ? { batchId } : {}), ...(fefoOverrideReason ? { fefoOverrideReason } : {}) });
  });
  r.done();
  return {
    fromWarehouseId: fromWarehouseId!,
    toWarehouseId: toWarehouseId!,
    lines,
    ...(transferDate ? { transferDate } : {}),
    ...(reasonCode ? { reasonCode } : {}),
    ...(remarks ? { remarks } : {}),
  };
}

// ---- reorder rules (UC-075) -------------------------------------------------------------------------------------------------------------
export interface ReorderRuleInput {
  skuId: string;
  branchId?: string;
  minQty: string;
  reorderLevel: string;
  maxQty: string;
  reorderQty: string;
}
const QTY0 = /^\d{1,12}(\.\d{1,6})?$/;
export function parseReorderRules(body: unknown): { rules: ReorderRuleInput[] } {
  const r = new Reader(body, ['rules']);
  const rules: ReorderRuleInput[] = [];
  r.array('rules', 1, 500).forEach((raw, i) => {
    const l = new Reader(raw, ['skuId', 'branchId', 'minQty', 'reorderLevel', 'maxQty', 'reorderQty'], `rules[${i}]`);
    const skuId = l.uuid('skuId');
    const branchId = l.uuid('branchId', true);
    const vals: Record<string, string | undefined> = {};
    for (const k of ['minQty', 'reorderLevel', 'maxQty', 'reorderQty']) {
      const v = l.body[k];
      if (typeof v !== 'string' || !QTY0.test(v)) l.fail(k, 'must be a quantity of 0 or more with at most 6 decimals, written as text');
      else vals[k] = v;
    }
    if (vals.minQty && vals.reorderLevel && vals.maxQty) {
      const [a, b, c] = [vals.minQty, vals.reorderLevel, vals.maxQty].map(Number) as [number, number, number];
      if (!(a <= b && b <= c)) l.fail('reorderLevel', 'minimum must be <= reorder level <= maximum');
    }
    r.errs.push(...l.errs);
    if (skuId && vals.minQty && vals.reorderLevel && vals.maxQty && vals.reorderQty)
      rules.push({
        skuId,
        ...(branchId ? { branchId } : {}),
        minQty: vals.minQty,
        reorderLevel: vals.reorderLevel,
        maxQty: vals.maxQty,
        reorderQty: vals.reorderQty,
      });
  });
  r.done();
  return { rules };
}

export const MOVEMENT_TYPES = [
  'OPENING',
  'GRN_RECEIPT',
  'SALE_ISSUE',
  'SALE_RETURN_IN',
  'PURCHASE_RETURN_OUT',
  'TRANSFER_OUT',
  'TRANSFER_IN',
  'ADJUST_PLUS',
  'ADJUST_MINUS',
  'COUNT_VARIANCE',
  'QUARANTINE_OUT',
  'QUARANTINE_IN',
  'DAMAGE_WRITEOFF',
  'REVERSAL',
] as const;
export type MovementType = (typeof MOVEMENT_TYPES)[number];

/** What the cashier reads when a sale asks for more than the warehouse holds: the product and the warehouse by name, never an internal id. */
export function shortStockMessage(p: { code: string; name: string; warehouse: string; requested: string; available: string }): string {
  const plain = (q: string): string => (q.includes('.') ? q.replace(/\.?0+$/, '') : q);
  return `not enough stock of ${p.code} ${p.name} in ${p.warehouse}: requested ${plain(p.requested)}, available ${plain(p.available)}`;
}
