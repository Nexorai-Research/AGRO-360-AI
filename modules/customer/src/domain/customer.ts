import {
  GSTIN_CHECKSUM_MESSAGE,
  GST_STATE_MESSAGE,
  MOBILE_MESSAGE,
  MOBILE_PATTERN,
  Reader,
  gstinChecksumOk,
  isGstStateCode,
  isRepeatedDigits,
  normalizeMobile,
} from '#kernel';

// M08 domain rules: field validation for categories, customers and consent. Pure functions - no database.

export const LANGUAGES = ['en', 'hi', 'mr'] as const;
export const CUSTOMER_STATUSES = ['ACTIVE', 'INACTIVE'] as const;
export const CONSENT_PURPOSES = ['TRANSACTIONAL', 'PROMOTIONAL', 'DATA_ADVISORY'] as const;
export const CONSENT_CHANNELS = ['SMS', 'WHATSAPP', 'EMAIL', 'CALL'] as const;
export const CONSENT_SOURCES = ['STAFF', 'OPT_OUT_KEYWORD', 'OPT_OUT_LINK', 'IMPORT', 'PORTAL', 'CUSTOMER_PREFERENCE'] as const;

/** Shared mobile rule: 10 digits starting 6-9 after "+91"/spaces are removed; a repeated digit (9999999999) is a placeholder. */
const MOBILE_OPTS = {
  max: 10,
  min: 10,
  pattern: MOBILE_PATTERN,
  msg: MOBILE_MESSAGE,
  normalize: normalizeMobile,
  check: (v: string): string | null => (isRepeatedDigits(v) ? 'is not a real mobile number' : null),
} as const;
const stateCheck = (v: string): string | null => (isGstStateCode(v) ? null : GST_STATE_MESSAGE);
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const STATE_RE = /^[0-9]{2}$/;
const PIN_RE = /^[0-9]{6}$/;

/** Lower-cased letters and digits only: two spellings of one name compare equal (duplicate detection, UC-154). */
export const normName = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, '');
export const nameKey = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');

export interface CategoryInput {
  name: string;
  defaultCreditDays?: number | null;
  /** a credit term of M09 given to new customers of this category (UC-144); the API checks it exists */
  defaultTermId?: string | null;
  loyaltyEligible?: boolean;
  status?: (typeof CUSTOMER_STATUSES)[number];
}
export function parseCategory(body: unknown, mode: 'create' | 'update'): CategoryInput {
  const r = new Reader(body, ['name', 'defaultCreditDays', 'defaultTermId', 'loyaltyEligible', 'status', 'expectedVersion']);
  const name = r.str('name', { min: 2, max: 60, required: mode === 'create' });
  const defaultCreditDays = r.int('defaultCreditDays', 0, 365, { nullable: true });
  const defaultTermId = r.uuid('defaultTermId', { nullable: true });
  const loyaltyEligible = r.bool('loyaltyEligible');
  const status = r.oneOf('status', CUSTOMER_STATUSES);
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return {
    ...(name ? { name } : {}),
    ...(defaultCreditDays !== undefined ? { defaultCreditDays } : {}),
    ...(defaultTermId !== undefined ? { defaultTermId } : {}),
    ...(loyaltyEligible !== undefined ? { loyaltyEligible } : {}),
    ...(status ? { status } : {}),
  } as CategoryInput;
}

export interface CustomerInput {
  name: string;
  mobile?: string | null;
  altMobile?: string | null;
  sharedMobile?: boolean;
  village?: string | null;
  taluka?: string | null;
  district?: string | null;
  stateCode?: string | null;
  pin?: string | null;
  villageId?: string | null;
  categoryId?: string | null;
  language?: (typeof LANGUAGES)[number];
  gstin?: string | null;
  confirmDuplicate?: boolean;
}
const FIELDS = [
  'name',
  'mobile',
  'altMobile',
  'sharedMobile',
  'village',
  'taluka',
  'district',
  'stateCode',
  'pin',
  'villageId',
  'categoryId',
  'language',
  'gstin',
  'confirmDuplicate',
  'expectedVersion',
];

/** `create` needs a name and a mobile (UC-141); `quick` is the counter form (UC-112): name, mobile and village. `update` takes any subset. */
export function parseCustomer(body: unknown, mode: 'create' | 'quick' | 'update'): CustomerInput {
  const r = new Reader(body, mode === 'quick' ? ['name', 'mobile', 'village', 'confirmDuplicate', 'sharedMobile'] : FIELDS);
  const req = mode !== 'update';
  const name = r.str('name', { min: 2, max: 120, required: req });
  const mobile = r.str('mobile', { ...MOBILE_OPTS, nullable: mode === 'update', required: req });
  const altMobile = r.str('altMobile', { ...MOBILE_OPTS, nullable: true });
  const sharedMobile = r.bool('sharedMobile');
  const village = r.str('village', { max: 80, nullable: true, required: mode === 'quick' });
  const taluka = r.str('taluka', { max: 80, nullable: true });
  const district = r.str('district', { max: 80, nullable: true });
  const stateCode = r.str('stateCode', { min: 2, max: 2, pattern: STATE_RE, msg: GST_STATE_MESSAGE, check: stateCheck, nullable: true });
  const pin = r.str('pin', { min: 6, max: 6, pattern: PIN_RE, msg: 'must be a 6-digit PIN code', nullable: true });
  const categoryId = r.uuid('categoryId', { nullable: true });
  const villageId = r.uuid('villageId', { nullable: true });
  const language = r.oneOf('language', LANGUAGES);
  const gstin = r.str('gstin', {
    min: 15,
    max: 15,
    upper: true,
    pattern: GSTIN_RE,
    msg: 'is not a valid GSTIN',
    check: (v) => (gstinChecksumOk(v) ? null : `${GSTIN_CHECKSUM_MESSAGE}`),
    nullable: true,
  });
  const confirmDuplicate = r.bool('confirmDuplicate');
  if (gstin && stateCode && gstin.slice(0, 2) !== stateCode) r.fail('gstin', 'the first two digits must match the state code');
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries({
    name,
    mobile,
    altMobile,
    sharedMobile,
    village,
    taluka,
    district,
    stateCode,
    pin,
    villageId,
    categoryId,
    language,
    gstin,
    confirmDuplicate,
  }))
    if (v !== undefined) out[k] = v;
  return out as unknown as CustomerInput;
}

export interface ConsentInput {
  /** A purpose code from the franchise's consent registry (UC-346); the three defaults are TRANSACTIONAL, PROMOTIONAL and DATA_ADVISORY. */
  purpose: string;
  evidence?: string | null;
  channel: (typeof CONSENT_CHANNELS)[number];
  granted: boolean;
  source: (typeof CONSENT_SOURCES)[number];
}
export function parseConsents(body: unknown): ConsentInput[] {
  const r0 = new Reader(body, ['consents']);
  const list = r0.arr('consents', 12, { required: true, min: 1 });
  r0.done();
  const out: ConsentInput[] = [];
  const errs: Reader[] = [];
  for (const [i, e] of (list ?? []).entries()) {
    const r = new Reader(e, ['purpose', 'channel', 'granted', 'source', 'evidence'], `consents[${i}]`);
    const purpose = r.str('purpose', { min: 2, max: 31, upper: true, pattern: /^[A-Z][A-Z0-9_]{1,30}$/, msg: 'must be a purpose code', required: true });
    const evidence = r.str('evidence', { max: 300, nullable: true });
    const channel = r.oneOf('channel', CONSENT_CHANNELS, true);
    const granted = r.bool('granted');
    if (granted === undefined) r.fail('granted', 'is required');
    const source = r.oneOf('source', CONSENT_SOURCES) ?? 'STAFF';
    errs.push(r);
    if (purpose && channel && granted !== undefined) out.push({ purpose, channel, granted, source, ...(evidence ? { evidence } : {}) });
  }
  const all = errs.flatMap((r) => r.errs);
  if (all.length) {
    const x = new Reader({}, []);
    x.errs.push(...all);
    x.done();
  }
  return out;
}
