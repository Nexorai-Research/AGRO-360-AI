import { DomainError, Reader, isObj } from '#kernel';
import { LANGUAGES } from './customer.ts';
import { SEASONS } from './agri.ts';

// M08 domain rules for the consent registry and preferences, the event calendar and greetings, bulk import, merge, segments, anonymisation, loyalty and the portal
// (UC-146.., 153..156, 159, 160, 345..347, 350, G01). Pure functions.

const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

// ---- consent registry (UC-346) --------------------------------------------------------------------------------------------------------------------------------------
export const PURPOSE_CODE_RE = /^[A-Z][A-Z0-9_]{1,30}$/;
export function parsePurpose(body: unknown): { code: string; name: string; description: string | null; requiredForService: boolean } {
  const r = new Reader(body, ['code', 'name', 'description', 'requiredForService']);
  const code = r.str('code', {
    min: 2,
    max: 31,
    upper: true,
    pattern: PURPOSE_CODE_RE,
    msg: 'must be capital letters, digits and underscores',
    required: true,
  });
  const name = r.str('name', { min: 2, max: 80, required: true });
  const description = r.str('description', { max: 300, nullable: true });
  const requiredForService = r.bool('requiredForService') ?? false;
  r.done();
  return { code: code!, name: name!, description: description ?? null, requiredForService };
}
export function parseWording(body: unknown): Record<(typeof LANGUAGES)[number], string | undefined> {
  const r = new Reader(body, [...LANGUAGES]);
  const out = { en: r.str('en', { min: 5, max: 1000, required: true }), hi: r.str('hi', { min: 5, max: 1000 }), mr: r.str('mr', { min: 5, max: 1000 }) };
  r.done();
  return { en: out.en ?? undefined, hi: out.hi ?? undefined, mr: out.mr ?? undefined };
}
export const CHANNELS = ['SMS', 'WHATSAPP', 'EMAIL', 'CALL'] as const;

// ---- UC-347 communication preferences -----------------------------------------------------------------------------------------------------------------------------
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export interface PreferenceInput {
  preferredChannel?: (typeof CHANNELS)[number] | null;
  quietStart?: string | null;
  quietEnd?: string | null;
  maxPerWeek?: number | null;
}
export function parsePreference(body: unknown): PreferenceInput {
  const r = new Reader(body, ['preferredChannel', 'quietStart', 'quietEnd', 'maxPerWeek', 'expectedVersion']);
  let preferredChannel: (typeof CHANNELS)[number] | null | undefined;
  if (r.has('preferredChannel')) preferredChannel = r.body.preferredChannel === null ? null : r.oneOf('preferredChannel', CHANNELS);
  const quietStart = r.str('quietStart', { min: 5, max: 5, pattern: TIME_RE, msg: 'must be a time as HH:MM', nullable: true });
  const quietEnd = r.str('quietEnd', { min: 5, max: 5, pattern: TIME_RE, msg: 'must be a time as HH:MM', nullable: true });
  const maxPerWeek = r.int('maxPerWeek', 0, 100, { nullable: true });
  if ((quietStart === undefined) !== (quietEnd === undefined) || (quietStart === null) !== (quietEnd === null))
    r.fail('quietStart', 'quiet hours need both a start and an end');
  r.done();
  return {
    ...(preferredChannel !== undefined ? { preferredChannel } : {}),
    ...(quietStart !== undefined ? { quietStart } : {}),
    ...(quietEnd !== undefined ? { quietEnd } : {}),
    ...(maxPerWeek !== undefined ? { maxPerWeek } : {}),
  };
}
/** Is `time` (HH:MM) inside quiet hours that may wrap midnight (e.g. 21:00 - 07:00)? */
export function inQuietHours(time: string, start: string, end: string): boolean {
  return start <= end ? time >= start && time < end : time >= start || time < end;
}

// ---- UC-G01 events and UC-155 greetings ---------------------------------------------------------------------------------------------------------------------------
export const EVENT_KINDS = ['FESTIVAL', 'MARKET', 'MELA', 'FIELD_DAY', 'SOWING_WINDOW', 'OTHER'] as const;
export function parseEvent(
  body: unknown,
  mode: 'create' | 'update',
): {
  title?: string;
  kind?: (typeof EVENT_KINDS)[number];
  startDate?: string;
  endDate?: string;
  villageId?: string | null;
  territoryId?: string | null;
  notes?: string | null;
  source?: string;
  status?: 'ACTIVE' | 'CANCELLED';
} {
  const r = new Reader(body, ['title', 'kind', 'startDate', 'endDate', 'villageId', 'territoryId', 'notes', 'source', 'status', 'expectedVersion']);
  const create = mode === 'create';
  const title = r.str('title', { min: 2, max: 120, required: create });
  const kind = r.oneOf('kind', EVENT_KINDS, create);
  const startDate = r.date('startDate', { required: create });
  const endDate = r.date('endDate');
  const villageId = r.uuid('villageId', { nullable: true });
  const territoryId = r.uuid('territoryId', { nullable: true });
  const notes = r.str('notes', { max: 500, nullable: true });
  const source = r.str('source', { min: 2, max: 120 });
  const status = r.oneOf('status', ['ACTIVE', 'CANCELLED'] as const);
  if (villageId && territoryId) r.fail('villageId', 'name a village or a territory, not both');
  if (startDate && endDate && endDate < startDate) r.fail('endDate', 'cannot be before the start date');
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return {
    ...(title ? { title } : {}),
    ...(kind ? { kind } : {}),
    ...(startDate ? { startDate } : {}),
    ...(endDate ? { endDate } : startDate && create ? { endDate: startDate } : {}),
    ...(villageId !== undefined ? { villageId } : {}),
    ...(territoryId !== undefined ? { territoryId } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(source ? { source } : {}),
    ...(status ? { status } : {}),
  };
}
export interface GreetingInput {
  name: string;
  occasion: 'BIRTHDAY' | 'EVENT' | 'DATE';
  eventKind?: (typeof EVENT_KINDS)[number] | null;
  month?: number | null;
  day?: number | null;
  channel: 'SMS' | 'WHATSAPP' | 'EMAIL';
  templateEn: string;
  templateHi?: string | null;
  templateMr?: string | null;
  active?: boolean;
}
export function parseGreeting(body: unknown, mode: 'create' | 'update'): Partial<GreetingInput> {
  const r = new Reader(body, [
    'name',
    'occasion',
    'eventKind',
    'month',
    'day',
    'channel',
    'templateEn',
    'templateHi',
    'templateMr',
    'active',
    'expectedVersion',
  ]);
  const create = mode === 'create';
  const name = r.str('name', { min: 2, max: 80, required: create });
  const occasion = r.oneOf('occasion', ['BIRTHDAY', 'EVENT', 'DATE'] as const, create);
  const eventKind = r.oneOf('eventKind', EVENT_KINDS);
  const month = r.int('month', 1, 12, { nullable: true });
  const day = r.int('day', 1, 31, { nullable: true });
  const channel = r.oneOf('channel', ['SMS', 'WHATSAPP', 'EMAIL'] as const, create);
  const templateEn = r.str('templateEn', { min: 3, max: 480, required: create });
  const templateHi = r.str('templateHi', { max: 480, nullable: true });
  const templateMr = r.str('templateMr', { max: 480, nullable: true });
  const active = r.bool('active');
  if (occasion === 'DATE' && (month == null || day == null)) r.fail('month', 'a date greeting needs month and day');
  if (occasion === 'EVENT' && !eventKind) r.fail('eventKind', 'an event greeting needs the kind of event');
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return {
    ...(name ? { name } : {}),
    ...(occasion ? { occasion } : {}),
    ...(eventKind ? { eventKind } : {}),
    ...(month !== undefined ? { month } : {}),
    ...(day !== undefined ? { day } : {}),
    ...(channel ? { channel } : {}),
    ...(templateEn ? { templateEn } : {}),
    ...(templateHi !== undefined ? { templateHi } : {}),
    ...(templateMr !== undefined ? { templateMr } : {}),
    ...(active !== undefined ? { active } : {}),
  };
}
/** Fills {name} (first name only) into a template. Anything else in braces stays as typed. */
export const renderTemplate = (template: string, name: string): string => template.replace(/\{name\}/g, name.trim().split(/\s+/)[0] ?? '');

// ---- UC-153 bulk import -------------------------------------------------------------------------------------------------------------------------------------------------------
export const IMPORT_COLUMNS = [
  'name',
  'mobile',
  'altMobile',
  'village',
  'taluka',
  'district',
  'stateCode',
  'pin',
  'category',
  'language',
  'gstin',
  'openingDue',
] as const;
export function parseImportBody(body: unknown): { csv: string; filename: string | null; branchId: string | null; asOnDate: string | null } {
  const r = new Reader(body, ['csv', 'filename', 'branchId', 'asOnDate']);
  const csv = r.str('csv', { min: 1, max: 4_000_000, required: true });
  const filename = r.str('filename', { max: 200, nullable: true });
  const branchId = r.uuid('branchId', { nullable: true });
  const asOnDate = r.date('asOnDate', { nullable: true });
  r.done();
  return { csv: csv!, filename: filename ?? null, branchId: branchId ?? null, asOnDate: asOnDate ?? null };
}
export function parseImportCommit(body: unknown): { mode: 'ALL_OR_NOTHING' | 'ROW_WISE' } {
  const r = new Reader(body ?? {}, ['mode']);
  const mode = r.oneOf('mode', ['ALL_OR_NOTHING', 'ROW_WISE'] as const) ?? 'ALL_OR_NOTHING';
  r.done();
  return { mode };
}

// ---- UC-154 merge ----------------------------------------------------------------------------------------------------------------------------------------------------------------
export const MERGE_FIELDS = ['name', 'mobile', 'altMobile', 'village', 'taluka', 'district', 'stateCode', 'pin', 'categoryId', 'language', 'gstin'] as const;
export function parseMerge(body: unknown): { survivorId: string; mergedId: string; reason: string; choices: Record<string, 'survivor' | 'merged'> } {
  const r = new Reader(body, ['survivorId', 'mergedId', 'reason', 'fieldChoices']);
  const survivorId = r.uuid('survivorId', { required: true });
  const mergedId = r.uuid('mergedId', { required: true });
  const reason = r.str('reason', { min: 3, max: 500, required: true });
  const choices: Record<string, 'survivor' | 'merged'> = {};
  if (r.has('fieldChoices')) {
    const fc = r.body.fieldChoices;
    if (!isObj(fc)) r.fail('fieldChoices', 'must be an object of field -> "survivor" or "merged"');
    else
      for (const [k, v] of Object.entries(fc)) {
        if (!(MERGE_FIELDS as readonly string[]).includes(k)) r.fail(`fieldChoices.${k}`, 'is not a mergeable field');
        else if (v !== 'survivor' && v !== 'merged') r.fail(`fieldChoices.${k}`, 'must be "survivor" or "merged"');
        else choices[k] = v;
      }
  }
  if (survivorId && survivorId === mergedId) r.fail('mergedId', 'cannot merge a customer into itself');
  r.done();
  return { survivorId: survivorId!, mergedId: mergedId!, reason: reason!, choices };
}
/** Two spellings of a name: the share of edits (Levenshtein) relative to the longer name; 1 = identical. Used for the fuzzy duplicate search (UC-154). */
export function nameSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[b.length]! / Math.max(a.length, b.length);
}
export const MERGE_UNDO_DAYS = 7;

// ---- UC-156 / 350 segments ----------------------------------------------------------------------------------------------------------------------------------------------
/**
 * The only things a segment rule can look at. There is no free-form field and no sensitive attribute (caste, religion, health ...): a rule is `{ field, op, value }` over this list,
 * compiled to parameterised SQL (local fields) or evaluated against figures the owning module computes (purchases, dues), never as text pasted into a query (UC-156 rule).
 */
export const SEGMENT_FIELDS = {
  crop: { ops: ['eq', 'in'], type: 'text' },
  season: { ops: ['eq'], type: 'season' },
  landAcres: { ops: ['gt', 'gte', 'lt', 'lte'], type: 'number' },
  village: { ops: ['eq', 'in'], type: 'text' },
  territoryId: { ops: ['eq'], type: 'uuid' },
  categoryId: { ops: ['eq'], type: 'uuid' },
  language: { ops: ['eq'], type: 'language' },
  purchasedCategoryWithinDays: { ops: ['eq'], type: 'purchase' },
  purchasedSkuWithinDays: { ops: ['eq'], type: 'purchase' },
  lastPurchaseOlderThanDays: { ops: ['gt'], type: 'days' },
  purchaseValueGt: { ops: ['gt'], type: 'number' },
  outstandingGt: { ops: ['gt'], type: 'number' },
  creditHold: { ops: ['eq'], type: 'bool' },
} as const;
export type SegmentField = keyof typeof SEGMENT_FIELDS;
export interface SegmentRule {
  field: SegmentField;
  op: string;
  value: unknown;
}
export const MIN_COHORT = 5;
export function parseSegment(body: unknown, mode: 'create' | 'update'): { name?: string; rules?: SegmentRule[]; status?: 'ACTIVE' | 'ARCHIVED' } {
  const r = new Reader(body, ['name', 'rules', 'status', 'expectedVersion']);
  const name = r.str('name', { min: 2, max: 80, required: mode === 'create' });
  const status = r.oneOf('status', ['ACTIVE', 'ARCHIVED'] as const);
  let rules: SegmentRule[] | undefined;
  const raw = r.arr('rules', 20, { required: mode === 'create', min: mode === 'create' ? 1 : 0 });
  if (raw) {
    rules = [];
    raw.forEach((x, i) => {
      const rr = new Reader(x, ['field', 'op', 'value'], `rules[${i}]`);
      const field = rr.str('field', { min: 1, max: 40, required: true });
      const op = rr.str('op', { min: 1, max: 10, required: true });
      r.errs.push(...rr.errs);
      if (!field || !op) return;
      const def = (SEGMENT_FIELDS as Record<string, { ops: readonly string[]; type: string }>)[field];
      if (!def) return r.fail(`rules[${i}].field`, `is not a segment field (${Object.keys(SEGMENT_FIELDS).join(', ')})`);
      if (!def.ops.includes(op)) return r.fail(`rules[${i}].op`, `must be ${def.ops.join(' or ')} for ${field}`);
      const v = (x as Record<string, unknown>).value;
      const okValue = (): boolean => {
        switch (def.type) {
          case 'text':
            return op === 'in'
              ? Array.isArray(v) && v.length > 0 && v.length <= 100 && v.every((s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 80)
              : typeof v === 'string' && v.trim().length > 0 && v.length <= 80;
          case 'season':
            return typeof v === 'string' && (SEASONS as readonly string[]).includes(v);
          case 'number':
            return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1e12;
          case 'days':
            return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 3650;
          case 'uuid':
            return typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v);
          case 'language':
            return typeof v === 'string' && (LANGUAGES as readonly string[]).includes(v);
          case 'bool':
            return typeof v === 'boolean';
          case 'purchase':
            return (
              isObj(v) &&
              typeof v.days === 'number' &&
              Number.isInteger(v.days) &&
              v.days >= 1 &&
              v.days <= 3650 &&
              typeof v.id === 'string' &&
              /^[0-9a-f-]{36}$/i.test(v.id)
            );
          default:
            return false;
        }
      };
      if (!okValue()) return r.fail(`rules[${i}].value`, def.type === 'purchase' ? 'must be { id, days }' : `is not a valid ${def.type}`);
      rules!.push({ field: field as SegmentField, op, value: v });
    });
  }
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return { ...(name ? { name } : {}), ...(rules ? { rules } : {}), ...(status ? { status } : {}) };
}

// ---- UC-160 anonymisation -----------------------------------------------------------------------------------------------------------------------------------------------------
export function parseAnonymize(body: unknown, code: string): { reason: string } {
  const r = new Reader(body, ['reason', 'confirm']);
  const reason = r.str('reason', { min: 3, max: 500, required: true });
  const confirm = r.str('confirm', { min: 1, max: 60, required: true });
  r.done();
  if (confirm !== `ANONYMIZE ${code}`) throw bad('confirm', `type exactly "ANONYMIZE ${code}" to confirm; this cannot be undone`);
  return { reason: reason! };
}

// ---- UC-345 loyalty -----------------------------------------------------------------------------------------------------------------------------------------------------------------
export function parseTier(
  body: unknown,
  mode: 'create' | 'update',
): {
  name?: string;
  rank?: number;
  minSpend?: string;
  minInvoices?: number;
  discountPct?: string;
  benefits?: string | null;
  graceDays?: number;
  status?: 'ACTIVE' | 'INACTIVE';
} {
  const r = new Reader(body, ['name', 'rank', 'minSpend', 'minInvoices', 'discountPct', 'benefits', 'graceDays', 'status', 'expectedVersion']);
  const create = mode === 'create';
  const name = r.str('name', { min: 2, max: 40, required: create });
  const rank = r.int('rank', 1, 20);
  if (create && rank === undefined) r.fail('rank', 'is required: 1 is the lowest tier');
  const minSpend = r.decimal('minSpend', { dp: 4, max: '999999999999' });
  const minInvoices = r.int('minInvoices', 0, 100000);
  const discountPct = r.decimal('discountPct', { dp: 2, max: '100' });
  const benefits = r.str('benefits', { max: 300, nullable: true });
  const graceDays = r.int('graceDays', 0, 365);
  const status = r.oneOf('status', ['ACTIVE', 'INACTIVE'] as const);
  if (create && minSpend === undefined && minInvoices === undefined)
    r.fail('minSpend', 'set the spend or the number of invoices a customer needs for this tier');
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return {
    ...(name ? { name } : {}),
    ...(rank != null ? { rank } : {}),
    ...(minSpend ? { minSpend } : {}),
    ...(minInvoices != null ? { minInvoices } : {}),
    ...(discountPct ? { discountPct } : {}),
    ...(benefits !== undefined ? { benefits } : {}),
    ...(graceDays != null ? { graceDays } : {}),
    ...(status ? { status } : {}),
  };
}
export function parsePointsAdjustment(body: unknown): { points: number; reason: string } {
  const r = new Reader(body, ['points', 'reason']);
  const points = r.int('points', -100000, 100000);
  if (points === undefined || points === null || points === 0) r.fail('points', 'is required: a whole number, not zero');
  const reason = r.str('reason', { min: 3, max: 200, required: true });
  r.done();
  return { points: points as number, reason: reason! };
}

// ---- UC-159 portal -----------------------------------------------------------------------------------------------------------------------------------------------------------------
export function parseOtpRequest(body: unknown): { mobile: string } {
  const r = new Reader(body, ['mobile']);
  const mobile = r.str('mobile', { min: 10, max: 10, pattern: /^[0-9]{10}$/, msg: 'must be a 10-digit mobile number', required: true });
  r.done();
  return { mobile: mobile! };
}
export function parseOtpVerify(body: unknown): { mobile: string; code: string } {
  const r = new Reader(body, ['mobile', 'code']);
  const mobile = r.str('mobile', { min: 10, max: 10, pattern: /^[0-9]{10}$/, msg: 'must be a 10-digit mobile number', required: true });
  const code = r.str('code', { min: 6, max: 6, pattern: /^[0-9]{6}$/, msg: 'must be the 6-digit code', required: true });
  r.done();
  return { mobile: mobile!, code: code! };
}
