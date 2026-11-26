import { MOBILE_MESSAGE, MOBILE_PATTERN, Reader, normalizeMobile, addDays, dec, ratio } from '#kernel';

// M09 collections domain rules (UC-163..175): parsers for every command, and the pure calculations (interest, promise state, quiet hours). No database here.

export const TASK_OUTCOMES = ['PAID', 'PROMISE', 'NOT_REACHABLE', 'DISPUTE'] as const;
export const REMINDER_CHANNELS = ['SMS', 'WHATSAPP'] as const;
export const LANGUAGES = ['en', 'hi', 'mr'] as const;

// ---- settings ------------------------------------------------------------------------------------------------------------------------------------------
export interface SettingsPatch {
  interestEnabled?: boolean;
  interestRatePa?: string;
  interestGraceDays?: number;
  interestFirst?: boolean;
  autoHoldEnabled?: boolean;
  holdOverdueDays?: number | null;
  holdOverdueAmount?: string | null;
  holdOnBounce?: boolean;
  bounceCharge?: string;
  settlementLimit?: string | null;
}
export function parseSettings(body: unknown): SettingsPatch {
  const r = new Reader(body, [
    'interestEnabled',
    'interestRatePa',
    'interestGraceDays',
    'interestFirst',
    'autoHoldEnabled',
    'holdOverdueDays',
    'holdOverdueAmount',
    'holdOnBounce',
    'bounceCharge',
    'settlementLimit',
    'expectedVersion',
  ]);
  const out: SettingsPatch = {};
  const set = <K extends keyof SettingsPatch>(k: K, v: SettingsPatch[K] | undefined): void => {
    if (v !== undefined) out[k] = v;
  };
  set('interestEnabled', r.bool('interestEnabled'));
  set('interestRatePa', r.decimal('interestRatePa', { dp: 4, max: '100' }) ?? undefined);
  set('interestGraceDays', r.int('interestGraceDays', 0, 365) ?? undefined);
  set('interestFirst', r.bool('interestFirst'));
  set('autoHoldEnabled', r.bool('autoHoldEnabled'));
  set('holdOverdueDays', r.int('holdOverdueDays', 1, 3650, { nullable: true }));
  set('holdOverdueAmount', r.decimal('holdOverdueAmount', { dp: 4, positive: true, nullable: true, max: '999999999999' }));
  set('holdOnBounce', r.bool('holdOnBounce'));
  set('bounceCharge', r.decimal('bounceCharge', { dp: 4, max: '999999999' }) ?? undefined);
  set('settlementLimit', r.decimal('settlementLimit', { dp: 4, nullable: true, max: '999999999999' }));
  r.done();
  return out;
}

// ---- promise to pay (UC-170) ---------------------------------------------------------------------------------------------------------------------------
export interface PromiseInput {
  amount: string;
  promiseDate: string;
  note: string | null;
  /** A schedule instead of one lump sum: amounts add up to `amount`, dates rise, the last date is `promiseDate`. */
  installments: { amount: string; promiseDate: string }[] | null;
  remindDaysBefore: number | null;
}
/** A promised or covered amount is whole rupees: "500" and "500.00" are accepted, "500.50" is refused. */
function wholeAmount(r: Reader, field: string, label: string, value: string | null | undefined): void {
  if (value && !Number.isInteger(Number(value))) r.fail(field, `${label} must be a whole number. Decimal values are not allowed.`);
}

export function parsePromise(body: unknown): PromiseInput {
  const r = new Reader(body, ['amount', 'promiseDate', 'note', 'installments', 'remindDaysBefore']);
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true, max: '999999999999' });
  wholeAmount(r, 'amount', 'Amount', amount);
  const promiseDate = r.date('promiseDate', { required: true });
  const note = r.str('note', { max: 500, nullable: true });
  const remindDaysBefore = r.int('remindDaysBefore', 0, 30, { nullable: true });
  let installments: PromiseInput['installments'] = null;
  const list = r.arr('installments', 12, { min: 2 });
  if (list) {
    installments = list.map((x, i) => {
      const ir = new Reader(x, ['amount', 'promiseDate'], `installments[${i}]`);
      const a = ir.decimal('amount', { dp: 2, positive: true, required: true, max: '999999999999' });
      wholeAmount(ir, 'amount', 'Amount', a);
      const d = ir.date('promiseDate', { required: true });
      ir.done();
      return { amount: a!, promiseDate: d! };
    });
    let sum = 0n;
    for (const [i, x] of installments.entries()) {
      sum += dec(x.amount);
      if (i > 0 && x.promiseDate <= installments[i - 1]!.promiseDate) r.fail('installments', 'dates must be in rising order');
    }
    if (amount && sum !== dec(amount)) r.fail('installments', 'the instalments must add up to the amount promised');
    if (promiseDate && installments.at(-1)!.promiseDate !== promiseDate) r.fail('installments', 'the promised date must be the last instalment date');
  }
  r.done();
  return { amount: amount!, promiseDate: promiseDate!, note: note ?? null, installments, remindDaysBefore: remindDaysBefore ?? null };
}
/** Where a promise stands: kept as soon as enough came in; once its date has passed it is partly kept or broken. Compared as whole amounts (4 decimals). */
export function promiseState(promised: string, received: string, promiseDate: string, asOn: string): 'PENDING' | 'KEPT' | 'PARTIAL' | 'BROKEN' {
  if (dec(received) >= dec(promised)) return 'KEPT';
  if (asOn <= promiseDate) return 'PENDING';
  return dec(received) > 0n ? 'PARTIAL' : 'BROKEN';
}

// ---- follow-up tasks (UC-169) --------------------------------------------------------------------------------------------------------------------------
export function parseOutcome(body: unknown): {
  outcome: (typeof TASK_OUTCOMES)[number];
  note: string | null;
  promiseAmount: string | null;
  promiseDate: string | null;
} {
  const r = new Reader(body, ['outcome', 'note', 'promiseAmount', 'promiseDate']);
  const outcome = r.oneOf('outcome', TASK_OUTCOMES, true);
  const note = r.str('note', { max: 500, nullable: true });
  const promiseAmount = r.decimal('promiseAmount', { dp: 2, positive: true, nullable: true, max: '999999999999' });
  wholeAmount(r, 'promiseAmount', 'Amount', promiseAmount);
  const promiseDate = r.date('promiseDate', { nullable: true });
  if (outcome === 'PROMISE' && (!promiseAmount || !promiseDate)) r.fail('promiseAmount', 'the amount and the date promised are required for a promise');
  if (outcome === 'DISPUTE' && !note) r.fail('note', 'say what the dispute is about');
  r.done();
  return { outcome: outcome!, note: note ?? null, promiseAmount: promiseAmount ?? null, promiseDate: promiseDate ?? null };
}
export function parseReassign(body: unknown): { assignedTo: string | null } {
  const r = new Reader(body, ['assignedTo']);
  const assignedTo = r.uuid('assignedTo', { nullable: true });
  if (!r.has('assignedTo')) r.fail('assignedTo', 'is required (null puts the task on the branch manager list)');
  r.done();
  return { assignedTo: assignedTo ?? null };
}

// ---- reminders (UC-168) --------------------------------------------------------------------------------------------------------------------------------
export interface ReminderRuleInput {
  id: string | null;
  name: string;
  offsetDays: number;
  channel: (typeof REMINDER_CHANNELS)[number];
  bodyEn: string;
  bodyHi: string | null;
  bodyMr: string | null;
  active: boolean;
}
export function parseReminderRules(body: unknown): ReminderRuleInput[] {
  const r = new Reader(body, ['rules']);
  const list = r.arr('rules', 12, { required: true });
  const out: ReminderRuleInput[] = [];
  for (const [i, e] of (list ?? []).entries()) {
    const x = new Reader(e, ['id', 'name', 'offsetDays', 'channel', 'bodyEn', 'bodyHi', 'bodyMr', 'active'], `rules[${i}]`);
    const id = x.uuid('id', { nullable: true });
    const name = x.str('name', { min: 2, max: 60, required: true });
    const offsetDays = x.int('offsetDays', -30, 365);
    if (offsetDays === undefined) x.fail('offsetDays', 'is required (negative = before the due date)');
    const channel = x.oneOf('channel', REMINDER_CHANNELS, true);
    const bodyEn = x.str('bodyEn', { min: 5, max: 500, required: true });
    const bodyHi = x.str('bodyHi', { max: 500, nullable: true });
    const bodyMr = x.str('bodyMr', { max: 500, nullable: true });
    const active = x.bool('active');
    r.errs.push(...x.errs);
    if (x.errs.length === 0)
      out.push({
        id: id ?? null,
        name: name!,
        offsetDays: offsetDays as number,
        channel: channel!,
        bodyEn: bodyEn!,
        bodyHi: bodyHi ?? null,
        bodyMr: bodyMr ?? null,
        active: active ?? true,
      });
  }
  r.done();
  return out;
}
/** Fills {name}, {amount}, {due_date}, {invoice}; an unknown placeholder is left as written so a typo is visible in the preview. */
export function renderReminder(template: string, v: { name: string; amount: string; dueDate: string; invoice: string }): string {
  return template.replaceAll('{name}', v.name).replaceAll('{amount}', v.amount).replaceAll('{due_date}', v.dueDate).replaceAll('{invoice}', v.invoice);
}
/** UC-168 quiet hours: nothing goes out between 9 PM and 8 AM India time; a message due then waits for 8 AM. */
export function afterQuietHours(now: Date): Date {
  const ist = new Date(now.getTime() + 5.5 * 3_600_000);
  const h = ist.getUTCHours();
  if (h >= 8 && h < 21) return now;
  const day = h >= 21 ? 1 : 0;
  const eight = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + day, 8, 0) - 5.5 * 3_600_000;
  return new Date(eight);
}

// ---- interest (UC-163) ---------------------------------------------------------------------------------------------------------------------------------
export function parseInterestRun(body: unknown): { periodTo: string; periodFrom: string | null } {
  const r = new Reader(body, ['periodTo', 'periodFrom']);
  const periodTo = r.date('periodTo', { required: true });
  const periodFrom = r.date('periodFrom', { nullable: true });
  if (periodTo && periodFrom && periodFrom > periodTo) r.fail('periodFrom', 'cannot be after the end of the period');
  r.done();
  return { periodTo: periodTo!, periodFrom: periodFrom ?? null };
}
export function parseReason(body: unknown, min = 3): { reason: string } {
  const r = new Reader(body, ['reason']);
  const reason = r.str('reason', { min, max: 500, required: true });
  r.done();
  return { reason: reason! };
}
export interface InterestItemInput {
  amount: string;
  dueDate: string;
  /** every settlement against the item, dated, signed (an allocation taken back is negative) */
  entries: { date: string; amount: string }[];
}
/**
 * Simple interest on the overdue balance, per day: a day is charged when it is later than the due date plus the grace days, on the balance still open at the START of that day
 * (a payment made on a day only stops interest from the next day). Returns the days charged and the sum of the daily balances, exactly (no rounding yet); the caller turns
 * sum(balance x days) into money once per customer so the rounding is paid once, not per day.
 */
export function overdueBalanceDays(item: InterestItemInput, from: string, to: string, graceDays: number): { days: number; balanceDays: bigint } {
  const first = addDays(item.dueDate, graceDays + 1);
  const start = first > from ? first : from;
  let days = 0;
  let balanceDays = 0n;
  const entries = [...item.entries].sort((a, b) => a.date.localeCompare(b.date));
  for (let d = start; d <= to; d = addDays(d, 1)) {
    let bal = dec(item.amount);
    for (const e of entries) {
      if (e.date >= d) break;
      bal -= dec(e.amount);
    }
    if (bal > 0n) {
      days++;
      balanceDays += bal;
    }
  }
  return { days, balanceDays };
}
/** sum(daily balance) x rate % per annum / 100 / 365, as an exact decimal (9 places) */
export function interestFromBalanceDays(balanceDays: bigint, ratePa: string): bigint {
  return ratio(balanceDays, dec(ratePa), dec('36500'));
}

// ---- write-off, settlement, guarantor, cheque, statement -------------------------------------------------------------------------------------------------
export function parseWriteOff(body: unknown): { customerId: string; amount: string; reason: string; evidence: string; receivableIds: string[] | null } {
  const r = new Reader(body, ['customerId', 'amount', 'reason', 'evidence', 'receivableIds']);
  const customerId = r.uuid('customerId', { required: true });
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true, max: '999999999999' });
  const reason = r.str('reason', { min: 3, max: 500, required: true });
  const evidence = r.str('evidence', { min: 10, max: 2000, required: true });
  const ids = parseIdList(r, 'receivableIds');
  r.done();
  return { customerId: customerId!, amount: amount!, reason: reason!, evidence: evidence!, receivableIds: ids ?? null };
}
function parseIdList(r: Reader, key: string): string[] | undefined {
  const list = r.arr(key, 200);
  if (!list) return undefined;
  const out: string[] = [];
  for (const [i, v] of list.entries()) {
    if (typeof v !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) r.fail(`${key}[${i}]`, 'must be an id (uuid)');
    else if (out.includes(v)) r.fail(`${key}[${i}]`, 'is listed twice');
    else out.push(v);
  }
  return out;
}
/** An approval or rejection: an optional note, and the business date the postings carry (default today; never in the future, checked by the caller). */
export function parseDecision(body: unknown): { note: string | null; date: string | null } {
  const r = new Reader(body ?? {}, ['note', 'date']);
  const note = r.str('note', { max: 500, nullable: true });
  const date = r.date('date', { nullable: true });
  r.done();
  return { note: note ?? null, date: date ?? null };
}
export function parseRecovery(body: unknown): { amount: string; modeCode: string; recoveryDate: string; reference: string | null } {
  const r = new Reader(body, ['amount', 'modeCode', 'recoveryDate', 'reference']);
  const amount = r.decimal('amount', { dp: 2, positive: true, required: true, max: '999999999999' });
  const modeCode = r.str('modeCode', { max: 20, upper: true, required: true });
  const recoveryDate = r.date('recoveryDate', { required: true });
  const reference = r.str('reference', { max: 100, nullable: true });
  if (modeCode === 'CREDIT') r.fail('modeCode', 'a recovery cannot be on credit');
  r.done();
  return { amount: amount!, modeCode: modeCode!, recoveryDate: recoveryDate!, reference: reference ?? null };
}
export function parseSettlement(body: unknown): { customerId: string; reason: string; receivableIds: string[] | null } {
  const r = new Reader(body, ['customerId', 'reason', 'receivableIds']);
  const customerId = r.uuid('customerId', { required: true });
  const reason = r.str('reason', { min: 3, max: 500, required: true });
  const ids = parseIdList(r, 'receivableIds');
  r.done();
  return { customerId: customerId!, reason: reason!, receivableIds: ids ?? null };
}
export interface GuarantorInput {
  guarantorCustomerId: string | null;
  name: string | null;
  mobile: string | null;
  relationship: string;
  documentRef: string | null;
  limitCovered: string | null;
}
export function parseGuarantor(body: unknown): GuarantorInput {
  const r = new Reader(body, ['guarantorCustomerId', 'name', 'mobile', 'relationship', 'documentRef', 'limitCovered']);
  const guarantorCustomerId = r.uuid('guarantorCustomerId', { nullable: true });
  const name = r.str('name', { min: 2, max: 120, nullable: true });
  const mobile = r.str('mobile', { min: 10, max: 10, pattern: MOBILE_PATTERN, msg: MOBILE_MESSAGE, normalize: normalizeMobile, nullable: true });
  const relationship = r.str('relationship', { min: 2, max: 60, required: true });
  const documentRef = r.str('documentRef', { max: 200, nullable: true });
  const limitCovered = r.decimal('limitCovered', { dp: 4, nullable: true, max: '999999999999' });
  wholeAmount(r, 'limitCovered', 'Amount Covered', limitCovered);
  if (!guarantorCustomerId && (!name || !mobile) && !r.errs.some((e) => e.field === 'mobile'))
    r.fail('name', 'name and mobile are required for a guarantor who is not a customer');
  r.done();
  return {
    guarantorCustomerId: guarantorCustomerId ?? null,
    name: name ?? null,
    mobile: mobile ?? null,
    relationship: relationship!,
    documentRef: documentRef ?? null,
    limitCovered: limitCovered ?? null,
  };
}
export function parseChequeDate(body: unknown): { date: string | null } {
  const r = new Reader(body, ['date']);
  const date = r.date('date', { nullable: true });
  r.done();
  return { date: date ?? null };
}
export function parseBounce(body: unknown): { reason: string; date: string | null; charge: string | null } {
  const r = new Reader(body, ['reason', 'date', 'charge']);
  const reason = r.str('reason', { min: 3, max: 500, required: true });
  const date = r.date('date', { nullable: true });
  const charge = r.decimal('charge', { dp: 2, nullable: true, max: '999999999' });
  r.done();
  return { reason: reason!, date: date ?? null, charge: charge ?? null };
}
export function parseStatementShare(body: unknown): {
  from: string | null;
  to: string | null;
  language: (typeof LANGUAGES)[number] | null;
  ttlDays: number;
  send: boolean;
} {
  const r = new Reader(body, ['from', 'to', 'language', 'ttlDays', 'send']);
  const from = r.date('from', { nullable: true });
  const to = r.date('to', { nullable: true });
  const language = r.oneOf('language', LANGUAGES);
  const ttl = r.int('ttlDays', 1, 90);
  const send = r.bool('send');
  if (from && to && from > to) r.fail('from', 'cannot be after the end date');
  r.done();
  return { from: from ?? null, to: to ?? null, language: language ?? null, ttlDays: (ttl as number | undefined) ?? 30, send: send ?? false };
}
