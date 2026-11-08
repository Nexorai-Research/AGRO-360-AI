import { Reader, addDays, daysBetween, isFutureDay } from '#kernel';

// M09 domain rules: terms, limits, receipts and ageing. Pure functions.

export const TERM_KINDS = ['NET_DAYS', 'FIXED_DATE', 'CROP_HARVEST'] as const;
export const AGING_BUCKETS = ['NOT_DUE', '0-30', '31-60', '61-90', '91-180', '180+'] as const;
export type AgingBucket = (typeof AGING_BUCKETS)[number];

/** Days past the due date -> UC-167 bucket (Not due, 0-30, 31-60, 61-90, 91-180, over 180). Due today counts as not yet overdue. */
export function agingBucket(dueDate: string, asOn: string): AgingBucket {
  const late = daysBetween(dueDate, asOn);
  return late <= 0 ? 'NOT_DUE' : late <= 30 ? '0-30' : late <= 60 ? '31-60' : late <= 90 ? '61-90' : late <= 180 ? '91-180' : '180+';
}

export interface TermShape {
  kind: (typeof TERM_KINDS)[number];
  days: number | null;
  fixedMonth: number | null;
  fixedDay: number | null;
}
const lastDay = (y: number, m: number): number => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** UC-162: Net N days, or the next occurrence of a calendar date on or after the invoice date (31 Feb becomes the last day of February). Never before the invoice date. */
export function dueDateFor(t: TermShape, invoiceDate: string, expectedHarvest?: string | null, fallbackDays = 0): string {
  if (t.kind === 'NET_DAYS') return addDays(invoiceDate, t.days ?? 0);
  // Crop-linked term (UC-162 with M08 UC-143): `days` after the expected harvest of the customer's current crop. With no crop plan the franchise default applies.
  if (t.kind === 'CROP_HARVEST') {
    if (!expectedHarvest) return addDays(invoiceDate, fallbackDays);
    const due = addDays(expectedHarvest, t.days ?? 0);
    return due >= invoiceDate ? due : invoiceDate;
  }
  const y = Number(invoiceDate.slice(0, 4));
  const pick = (yy: number): string =>
    `${yy}-${String(t.fixedMonth).padStart(2, '0')}-${String(Math.min(t.fixedDay!, lastDay(yy, t.fixedMonth!))).padStart(2, '0')}`;
  const d = pick(y);
  return d >= invoiceDate ? d : pick(y + 1);
}

export function parseTerm(body: unknown): { name: string; kind: (typeof TERM_KINDS)[number]; days?: number; fixedMonth?: number; fixedDay?: number } {
  const r = new Reader(body, ['name', 'kind', 'days', 'fixedMonth', 'fixedDay']);
  const name = r.str('name', { min: 2, max: 60, required: true });
  const kind = r.oneOf('kind', TERM_KINDS, true);
  const days = r.int('days', 0, 730);
  const fixedMonth = r.int('fixedMonth', 1, 12);
  const fixedDay = r.int('fixedDay', 1, 31);
  if (kind === 'NET_DAYS' && days === undefined) r.fail('days', 'is required for Net N days');
  if (kind === 'CROP_HARVEST' && days === undefined) r.fail('days', 'is required: the grace in days after the expected harvest (0 for the harvest day itself)');
  if (kind === 'FIXED_DATE' && (fixedMonth === undefined || fixedDay === undefined)) r.fail('fixedMonth', 'month and day are required for a fixed date');
  r.done();
  return {
    name: name!,
    kind: kind!,
    ...(kind === 'NET_DAYS' || kind === 'CROP_HARVEST' ? { days: days as number } : { fixedMonth: fixedMonth as number, fixedDay: fixedDay as number }),
  };
}

export function parseLimit(body: unknown): { creditLimit: string; seasonLimit: string | null; termId: string | null | undefined; reason: string | null } {
  const r = new Reader(body, ['creditLimit', 'seasonLimit', 'termId', 'reason', 'expectedVersion']);
  const creditLimit = r.decimal('creditLimit', { dp: 4, required: true, max: '999999999999' });
  const seasonLimit = r.decimal('seasonLimit', { dp: 4, nullable: true });
  const termId = r.uuid('termId', { nullable: true });
  const reason = r.str('reason', { max: 500, nullable: true });
  r.done();
  return { creditLimit: creditLimit!, seasonLimit: seasonLimit ?? null, termId, reason: reason ?? null };
}
export function parseHold(body: unknown): { reason: string } {
  const r = new Reader(body, ['reason']);
  const reason = r.str('reason', { min: 3, max: 500, required: true });
  r.done();
  return { reason: reason! };
}

export interface ReceiptInput {
  customerId: string;
  branchId: string;
  receiptDate: string;
  modeCode: string;
  amount: string;
  reference: string | null;
  chequeNo: string | null;
  chequeBank: string | null;
  chequeDate: string | null;
  allocations: { receivableId: string; amount: string }[] | null;
}
export function parseReceipt(body: unknown): ReceiptInput {
  const r = new Reader(body, [
    'customerId',
    'branchId',
    'receiptDate',
    'modeCode',
    'amount',
    'reference',
    'chequeNo',
    'chequeBank',
    'chequeDate',
    'allocations',
  ]);
  const customerId = r.uuid('customerId', { required: true });
  const branchId = r.uuid('branchId', { required: true });
  const receiptDate = r.date('receiptDate', { required: true });
  if (receiptDate && isFutureDay(receiptDate)) r.fail('receiptDate', 'cannot be in the future');
  const modeCode = r.str('modeCode', { max: 20, upper: true, required: true });
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true, max: '999999999999' });
  const reference = r.str('reference', { max: 100, nullable: true });
  const chequeNo = r.str('chequeNo', { max: 20, nullable: true });
  const chequeBank = r.str('chequeBank', { max: 80, nullable: true });
  const chequeDate = r.date('chequeDate', { nullable: true });
  if (modeCode === 'CHEQUE' && (!chequeNo || !chequeBank || !chequeDate)) r.fail('chequeNo', 'cheque number, bank and date are required for a cheque');
  if (modeCode === 'CREDIT') r.fail('modeCode', 'a receipt cannot be on credit');
  const allocations = parseAllocationList(r, 'allocations');
  r.done();
  return {
    customerId: customerId!,
    branchId: branchId!,
    receiptDate: receiptDate!,
    modeCode: modeCode!,
    amount: amount!,
    reference: reference ?? null,
    chequeNo: chequeNo ?? null,
    chequeBank: chequeBank ?? null,
    chequeDate: chequeDate ?? null,
    allocations: allocations ?? null,
  };
}
function parseAllocationList(r: Reader, key: string): { receivableId: string; amount: string }[] | undefined {
  const list = r.arr(key, 200);
  if (!list) return undefined;
  const out: { receivableId: string; amount: string }[] = [];
  const seen = new Set<string>();
  for (const [i, e] of list.entries()) {
    const x = new Reader(e, ['receivableId', 'amount'], `${key}[${i}]`);
    const receivableId = x.uuid('receivableId', { required: true });
    const amount = x.decimal('amount', { dp: 2, positive: true, required: true });
    r.errs.push(...x.errs);
    if (receivableId && seen.has(receivableId)) r.fail(`${key}[${i}].receivableId`, 'is listed twice');
    if (receivableId) seen.add(receivableId);
    if (receivableId && amount) out.push({ receivableId, amount });
  }
  return out;
}
export function parseAllocations(body: unknown): { receivableId: string; amount: string }[] | null {
  const r = new Reader(body, ['allocations']);
  const a = parseAllocationList(r, 'allocations');
  r.done();
  return a ?? null;
}
