import { DomainError, Reader } from '#kernel';
import { AREA_UNITS, parseIds, toAcres } from './agri.ts';
import type { AreaUnit } from './agri.ts';

// M08 domain rules for interactions, complaints, KYC, groups, households, applications, service cases and bookings (UC-146, 149..152, 336, 340, 342..344, 348).
// Pure functions: no database, no clock except where a date is passed in.

// ---- photos (interactions, complaints, service cases): at most 5, 1 MB each, JPEG or PNG judged by the bytes ------------------------------------------------
export const MAX_PHOTOS = 5;
export const MAX_PHOTO_BYTES = 1024 * 1024;
export interface PhotoInput {
  filename: string;
  contentType: 'image/jpeg' | 'image/png';
  bytes: Uint8Array;
}
const starts = (b: Uint8Array, sig: number[]): boolean => sig.every((x, i) => b[i] === x);
export function readPhotos(r: Reader, key = 'photos'): PhotoInput[] {
  const raw = r.arr(key, MAX_PHOTOS) ?? [];
  const out: PhotoInput[] = [];
  raw.forEach((p, i) => {
    const pr = new Reader(p, ['filename', 'contentBase64'], `${key}[${i}]`);
    const filename = pr.str('filename', { min: 1, max: 200, required: true });
    const b64 = pr.str('contentBase64', { min: 1, max: 1_500_000, pattern: /^[A-Za-z0-9+/]*={0,2}$/, msg: 'must be the photo as base64', required: true });
    r.errs.push(...pr.errs);
    if (!filename || !b64) return;
    if (/[\\/\0]/.test(filename)) return r.fail(`${key}[${i}].filename`, 'must not contain a folder path');
    const bytes = new Uint8Array(Buffer.from(b64, 'base64'));
    if (bytes.length === 0 || bytes.length > MAX_PHOTO_BYTES) return r.fail(`${key}[${i}].contentBase64`, 'a photo must be between 1 byte and 1 MB');
    if (starts(bytes, [0xff, 0xd8, 0xff])) out.push({ filename, contentType: 'image/jpeg', bytes });
    else if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) out.push({ filename, contentType: 'image/png', bytes });
    else r.fail(`${key}[${i}].contentBase64`, 'must be a JPEG or PNG photo');
  });
  return out;
}

function geo(r: Reader): { lat: string | null; lng: string | null } | undefined {
  const lat = r.body.geoLat;
  const lng = r.body.geoLng;
  if (lat === undefined && lng === undefined) return undefined;
  const ok = (v: unknown, lim: number): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= lim;
  if (!ok(lat, 90)) r.fail('geoLat', 'must be a number between -90 and 90');
  if (!ok(lng, 180)) r.fail('geoLng', 'must be a number between -180 and 180');
  if (!ok(lat, 90) || !ok(lng, 180)) return undefined;
  // about 1 km: the visit location is personal data, so it is never kept more precisely than a village (D3001)
  return { lat: (Math.round(lat * 100) / 100).toFixed(2), lng: (Math.round(lng * 100) / 100).toFixed(2) };
}

// ---- UC-149 interaction ------------------------------------------------------------------------------------------------------------------------------------------------
export const INTERACTION_KINDS = ['CALL', 'VISIT', 'SHOP_VISIT'] as const;
export interface InteractionInput {
  kind: (typeof INTERACTION_KINDS)[number];
  occurredOn?: string;
  notes: string;
  cropIssue: string | null;
  advice: string | null;
  geo?: { lat: string | null; lng: string | null };
  geoConsent: boolean;
  followUpOn: string | null;
  photos: PhotoInput[];
}
export function parseInteraction(body: unknown): InteractionInput {
  const r = new Reader(body, ['kind', 'occurredOn', 'notes', 'cropIssue', 'advice', 'geoLat', 'geoLng', 'geoConsent', 'followUpOn', 'photos']);
  const kind = r.oneOf('kind', INTERACTION_KINDS, true);
  const occurredOn = r.date('occurredOn');
  const notes = r.str('notes', { min: 1, max: 2000, required: true });
  const cropIssue = r.str('cropIssue', { max: 500, nullable: true });
  const advice = r.str('advice', { max: 1000, nullable: true });
  const g = geo(r);
  const geoConsent = r.bool('geoConsent') ?? false;
  const followUpOn = r.date('followUpOn', { nullable: true });
  const photos = readPhotos(r);
  if (g && kind !== 'VISIT') r.fail('geoLat', 'a location is only recorded for a visit');
  if (g && !geoConsent) r.fail('geoConsent', 'must be true: the farmer has to agree before a location is kept');
  r.done();
  return {
    kind: kind!,
    ...(occurredOn ? { occurredOn } : {}),
    notes: notes!,
    cropIssue: cropIssue ?? null,
    advice: advice ?? null,
    ...(g ? { geo: g } : {}),
    geoConsent,
    followUpOn: followUpOn ?? null,
    photos,
  };
}

// ---- UC-150 / 151 / 344 complaints -----------------------------------------------------------------------------------------------------------------------------------
export const COMPLAINT_CATEGORIES = ['PRODUCT_QUALITY', 'GERMINATION', 'EFFICACY', 'SERVICE', 'DELIVERY', 'PRICING', 'OTHER'] as const;
export const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;
export const COMPLAINT_STATUSES = ['OPEN', 'IN_PROGRESS', 'ESCALATED_SUPPLIER', 'RESOLVED', 'CLOSED'] as const;
export type ComplaintStatus = (typeof COMPLAINT_STATUSES)[number];
export const RESOLUTION_TYPES = ['REPLACEMENT', 'CREDIT_NOTE', 'ADVICE', 'REFUND', 'OTHER'] as const;
/** PROPOSED defaults (UC-344-OD-01 is open): hours allowed to resolve a complaint, by severity. A franchise edits them in the SLA policy. */
/** Owner-confirmed defaults (UC-344-OD-01 closed): LOW 120 / MEDIUM 72 / HIGH 48 / CRITICAL 24 hours. Each franchise can still edit its own policy. */
export const DEFAULT_SLA_HOURS: Record<(typeof SEVERITIES)[number], number> = { LOW: 120, MEDIUM: 72, HIGH: 48, CRITICAL: 24 };
export const REOPEN_WINDOW_DAYS = 7;

export const COMPLAINT_NEXT: Record<ComplaintStatus, readonly ComplaintStatus[]> = {
  OPEN: ['IN_PROGRESS', 'ESCALATED_SUPPLIER', 'RESOLVED'],
  IN_PROGRESS: ['ESCALATED_SUPPLIER', 'RESOLVED'],
  ESCALATED_SUPPLIER: ['IN_PROGRESS', 'RESOLVED'],
  RESOLVED: ['CLOSED', 'IN_PROGRESS'],
  CLOSED: ['IN_PROGRESS'],
};
export const complaintCanMove = (from: ComplaintStatus, to: ComplaintStatus): boolean => COMPLAINT_NEXT[from].includes(to);
export const isOpenComplaint = (s: ComplaintStatus): boolean => s === 'OPEN' || s === 'IN_PROGRESS' || s === 'ESCALATED_SUPPLIER';

export interface ComplaintInput {
  customerId: string;
  category: (typeof COMPLAINT_CATEGORIES)[number];
  severity: (typeof SEVERITIES)[number];
  description: string;
  skuId: string | null;
  batchId: string | null;
  batchNo: string | null;
  invoiceId: string | null;
  assigneeUserId: string | null;
  photos: PhotoInput[];
}
export function parseComplaint(body: unknown): ComplaintInput {
  const r = new Reader(body, ['customerId', 'category', 'severity', 'description', 'skuId', 'batchId', 'batchNo', 'invoiceId', 'assigneeUserId', 'photos']);
  const customerId = r.uuid('customerId', { required: true });
  const category = r.oneOf('category', COMPLAINT_CATEGORIES, true);
  const severity = r.oneOf('severity', SEVERITIES);
  const description = r.str('description', { min: 3, max: 2000, required: true });
  const skuId = r.uuid('skuId', { nullable: true });
  const batchId = r.uuid('batchId', { nullable: true });
  const batchNo = r.str('batchNo', { max: 60, nullable: true });
  const invoiceId = r.uuid('invoiceId', { nullable: true });
  const assigneeUserId = r.uuid('assigneeUserId', { nullable: true });
  const photos = readPhotos(r);
  r.done();
  return {
    customerId: customerId!,
    category: category!,
    severity: severity ?? 'MEDIUM',
    description: description!,
    skuId: skuId ?? null,
    batchId: batchId ?? null,
    batchNo: batchNo ?? null,
    invoiceId: invoiceId ?? null,
    assigneeUserId: assigneeUserId ?? null,
    photos,
  };
}
export interface ComplaintTransitionInput {
  to: ComplaintStatus;
  text?: string;
  resolutionType?: (typeof RESOLUTION_TYPES)[number];
}
export function parseComplaintTransition(body: unknown): ComplaintTransitionInput {
  const r = new Reader(body, ['to', 'text', 'resolutionType', 'expectedVersion']);
  const to = r.oneOf('to', COMPLAINT_STATUSES, true);
  const text = r.str('text', { max: 2000, nullable: true });
  const resolutionType = r.oneOf('resolutionType', RESOLUTION_TYPES);
  if ((to === 'RESOLVED' || to === 'CLOSED') && !text) r.fail('text', 'the resolution text is required to resolve or close a complaint');
  r.done();
  return { to: to!, ...(text ? { text } : {}), ...(resolutionType ? { resolutionType } : {}) };
}
export function parseComplaintText(body: unknown, field = 'text'): string {
  const r = new Reader(body, [field]);
  const t = r.str(field, { min: 1, max: 2000, required: true });
  r.done();
  return t!;
}
export function parseAssign(body: unknown): { assigneeUserId: string | null; text: string | null } {
  const r = new Reader(body, ['assigneeUserId', 'text']);
  const assigneeUserId = r.uuid('assigneeUserId', { nullable: true, required: true });
  const text = r.str('text', { max: 500, nullable: true });
  r.done();
  return { assigneeUserId: assigneeUserId ?? null, text: text ?? null };
}
export function parseRating(body: unknown): { rating: number; text: string | null } {
  const r = new Reader(body, ['rating', 'text']);
  const rating = r.int('rating', 1, 5);
  if (rating === undefined || rating === null) r.fail('rating', 'is required: 1 to 5');
  const text = r.str('text', { max: 500, nullable: true });
  r.done();
  return { rating: rating as number, text: text ?? null };
}
export function parseClaim(body: unknown): { reference: string; text: string | null } {
  const r = new Reader(body, ['reference', 'text']);
  const reference = r.str('reference', { min: 1, max: 80, required: true });
  const text = r.str('text', { max: 500, nullable: true });
  r.done();
  return { reference: reference!, text: text ?? null };
}
export function parseSlaPolicy(body: unknown): Record<(typeof SEVERITIES)[number], number> {
  const r = new Reader(body, [...SEVERITIES]);
  const out = { ...DEFAULT_SLA_HOURS };
  for (const s of SEVERITIES) {
    const h = r.int(s, 1, 2160);
    if (h !== undefined && h !== null) out[s] = h;
  }
  r.done();
  if (!(out.CRITICAL <= out.HIGH && out.HIGH <= out.MEDIUM && out.MEDIUM <= out.LOW))
    r.fail('CRITICAL', 'a more severe complaint cannot get a longer deadline');
  r.done();
  return out;
}

// ---- UC-146 KYC -----------------------------------------------------------------------------------------------------------------------------------------------------------
export const KYC_TYPES = ['AADHAAR', 'PAN', 'VOTER_ID', 'DRIVING_LICENCE', 'PASSPORT', 'LAND_RECORD', 'BANK_PASSBOOK', 'OTHER'] as const;
export const MAX_KYC_BYTES = 10 * 1024 * 1024;
export interface KycInput {
  docType: (typeof KYC_TYPES)[number];
  numberMasked: string | null;
  expiresOn: string | null;
  filename: string;
  contentType: 'application/pdf' | 'image/jpeg' | 'image/png';
  bytes: Uint8Array;
}
export function parseKyc(body: unknown, mask: (s: string) => string): KycInput {
  const r = new Reader(body, ['docType', 'number', 'expiresOn', 'filename', 'contentBase64']);
  const docType = r.oneOf('docType', KYC_TYPES, true);
  const number = r.str('number', { min: 1, max: 40, nullable: true });
  const expiresOn = r.date('expiresOn', { nullable: true });
  // a document that has already expired is not accepted; "today" is the date in India, where the franchise is
  const todayIndia = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  if (expiresOn && expiresOn < todayIndia) r.fail('expiresOn', 'Past dates are not allowed for document expiry.');
  const filename = r.str('filename', { min: 1, max: 200, required: true });
  const b64 = r.str('contentBase64', { min: 1, max: 14_000_000, pattern: /^[A-Za-z0-9+/]*={0,2}$/, msg: 'must be the file as base64', required: true });
  r.done();
  if (filename!.includes('/') || filename!.includes(String.fromCharCode(92)) || filename!.includes(String.fromCharCode(0)))
    throw badField('filename', 'must not contain a folder path');
  const bytes = new Uint8Array(Buffer.from(b64!, 'base64'));
  if (bytes.length === 0 || bytes.length > MAX_KYC_BYTES) throw badField('contentBase64', 'the file must be between 1 byte and 10 MB');
  let contentType: KycInput['contentType'];
  if (starts(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) contentType = 'application/pdf';
  else if (starts(bytes, [0xff, 0xd8, 0xff])) contentType = 'image/jpeg';
  else if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) contentType = 'image/png';
  else throw badField('contentBase64', 'must be a PDF, JPEG or PNG file');
  return { docType: docType!, numberMasked: number ? mask(number) : null, expiresOn: expiresOn ?? null, filename: filename!, contentType, bytes };
}
function badField(field: string, message: string): DomainError {
  return new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
}

// ---- UC-152 / 348 groups --------------------------------------------------------------------------------------------------------------------------------------------------
export const GROUP_KINDS = ['FARMER_GROUP', 'FPO', 'SHG', 'COOPERATIVE', 'OTHER'] as const;
export const GROUP_ROLES = ['MEMBER', 'LEADER', 'TREASURER', 'SECRETARY'] as const;
export interface GroupInput {
  name: string;
  kind: (typeof GROUP_KINDS)[number];
  leaderCustomerId: string | null;
  accountCustomerId?: string | null;
  exposureLimit?: string | null;
  notes?: string | null;
  memberIds?: string[];
}
export function parseGroup(body: unknown, mode: 'create' | 'update'): Partial<GroupInput> {
  const r = new Reader(body, ['name', 'kind', 'leaderCustomerId', 'accountCustomerId', 'exposureLimit', 'notes', 'memberIds', 'expectedVersion']);
  const create = mode === 'create';
  const name = r.str('name', { min: 2, max: 120, required: create });
  const kind = r.oneOf('kind', GROUP_KINDS);
  const leaderCustomerId = r.uuid('leaderCustomerId', { nullable: true });
  const accountCustomerId = r.uuid('accountCustomerId', { nullable: true });
  const exposureLimit = r.decimal('exposureLimit', { dp: 4, nullable: true, max: '999999999999' });
  const notes = r.str('notes', { max: 500, nullable: true });
  const memberIds = parseIds(r, 'memberIds', r.arr('memberIds', 500));
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return {
    ...(name ? { name } : {}),
    ...(kind ? { kind } : create ? { kind: 'FARMER_GROUP' as const } : {}),
    ...(leaderCustomerId !== undefined ? { leaderCustomerId } : {}),
    ...(accountCustomerId !== undefined ? { accountCustomerId } : {}),
    ...(exposureLimit !== undefined ? { exposureLimit } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(memberIds ? { memberIds } : {}),
  };
}
export function parseMembers(body: unknown): { add: { customerId: string; role: (typeof GROUP_ROLES)[number] }[]; remove: string[] } {
  const r = new Reader(body, ['add', 'remove']);
  const add: { customerId: string; role: (typeof GROUP_ROLES)[number] }[] = [];
  (r.arr('add', 200) ?? []).forEach((m, i) => {
    const mr = new Reader(m, ['customerId', 'role'], `add[${i}]`);
    const customerId = mr.uuid('customerId', { required: true });
    const role = mr.oneOf('role', GROUP_ROLES);
    r.errs.push(...mr.errs);
    if (customerId) add.push({ customerId, role: role ?? 'MEMBER' });
  });
  const remove = parseIds(r, 'remove', r.arr('remove', 200)) ?? [];
  if (!add.length && !remove.length) r.fail('add', 'add or remove at least one member');
  r.done();
  return { add, remove };
}

// ---- UC-336 households and contacts ---------------------------------------------------------------------------------------------------------------------------------
export const RELATIONSHIPS = ['SELF', 'SPOUSE', 'PARENT', 'CHILD', 'SIBLING', 'RELATIVE', 'OTHER'] as const;
export function parseHousehold(
  body: unknown,
  mode: 'create' | 'update',
): {
  name?: string;
  decisionMakerId?: string | null;
  payerId?: string | null;
  notes?: string | null;
  members?: { customerId: string; relationship: (typeof RELATIONSHIPS)[number] }[];
} {
  const r = new Reader(body, ['name', 'decisionMakerId', 'payerId', 'notes', 'members', 'expectedVersion']);
  const name = r.str('name', { min: 2, max: 120, required: mode === 'create' });
  const decisionMakerId = r.uuid('decisionMakerId', { nullable: true });
  const payerId = r.uuid('payerId', { nullable: true });
  const notes = r.str('notes', { max: 500, nullable: true });
  let members: { customerId: string; relationship: (typeof RELATIONSHIPS)[number] }[] | undefined;
  const raw = r.arr('members', 50);
  if (raw) {
    members = [];
    raw.forEach((m, i) => {
      const mr = new Reader(m, ['customerId', 'relationship'], `members[${i}]`);
      const customerId = mr.uuid('customerId', { required: true });
      const relationship = mr.oneOf('relationship', RELATIONSHIPS);
      r.errs.push(...mr.errs);
      if (customerId) members!.push({ customerId, relationship: relationship ?? 'OTHER' });
    });
    if (new Set(members.map((m) => m.customerId)).size !== members.length) r.fail('members', 'lists the same customer twice');
  }
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return {
    ...(name ? { name } : {}),
    ...(decisionMakerId !== undefined ? { decisionMakerId } : {}),
    ...(payerId !== undefined ? { payerId } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(members ? { members } : {}),
  };
}
/** The relations offered for another phone number of a customer. */
export const CONTACT_RELATIONS = [
  'Father',
  'Mother',
  'Brother',
  'Sister',
  'Son',
  'Daughter',
  'Spouse',
  'Relative',
  'Friend',
  'Business Partner',
  'Other',
] as const;
/** Letters of any language with their vowel signs, spaces and the marks names use. No digits. */
const PERSON_NAME = /^[\p{L}\p{M}][\p{L}\p{M} .'’-]*$/u;

export function parseContact(body: unknown): { name: string; phone: string; relation: string | null; isPrimary: boolean } {
  const r = new Reader(body, ['name', 'phone', 'relation', 'isPrimary']);
  const name = r.str('name', { min: 1, max: 120, required: true, pattern: PERSON_NAME, msg: 'Name can contain letters only.' });
  const phone = r.str('phone', {
    min: 10,
    max: 10,
    pattern: /^[6-9][0-9]{9}$/,
    msg: 'Enter a valid 10-digit mobile number starting with 6, 7, 8, or 9.',
    required: true,
  });
  const typed = r.str('relation', { max: 40, nullable: true });
  const relation = typed ? CONTACT_RELATIONS.find((x) => x.toLowerCase() === typed.toLowerCase()) : null;
  if (typed && !relation) r.fail('relation', `must be one of: ${CONTACT_RELATIONS.join(', ')}`);
  const isPrimary = r.bool('isPrimary') ?? false;
  r.done();
  return { name: name!, phone: phone!, relation: relation ?? null, isPrimary };
}

// ---- UC-340 application records -----------------------------------------------------------------------------------------------------------------------------------
export interface ApplicationInput {
  plotId: string | null;
  cropPlanId: string | null;
  skuId: string | null;
  productName?: string;
  batchNo: string | null;
  invoiceId: string | null;
  qty: string;
  unit: string;
  areaAcres: string | null;
  appliedOn: string;
  method: string | null;
  applicator: string | null;
  source: 'REPORTED' | 'STAFF_OBSERVED';
  regulatedCheck: string | null;
}
export function parseApplication(body: unknown): ApplicationInput {
  const r = new Reader(body, [
    'plotId',
    'cropPlanId',
    'skuId',
    'productName',
    'batchNo',
    'invoiceId',
    'qty',
    'unit',
    'areaValue',
    'areaUnit',
    'appliedOn',
    'method',
    'applicator',
    'source',
    'regulatedCheck',
  ]);
  const plotId = r.uuid('plotId', { nullable: true });
  const cropPlanId = r.uuid('cropPlanId', { nullable: true });
  const skuId = r.uuid('skuId', { nullable: true });
  const productName = r.str('productName', { min: 1, max: 160 });
  const batchNo = r.str('batchNo', { max: 60, nullable: true });
  const invoiceId = r.uuid('invoiceId', { nullable: true });
  const qty = r.decimal('qty', { dp: 3, positive: true, required: true, max: '999999999' });
  if (qty && !Number.isInteger(Number(qty))) r.fail('qty', 'Quantity must be a whole number. Decimal values are not allowed.');
  const unit = r.str('unit', { min: 1, max: 20, required: true });
  const areaValue = r.decimal('areaValue', { dp: 4, positive: true, nullable: true, max: '1000000' });
  const areaUnit = r.oneOf('areaUnit', AREA_UNITS);
  const appliedOn = r.date('appliedOn', { required: true });
  const method = r.str('method', { max: 60, nullable: true });
  const applicator = r.str('applicator', { max: 80, nullable: true });
  const source = r.oneOf('source', ['REPORTED', 'STAFF_OBSERVED'] as const);
  const regulatedCheck = r.str('regulatedCheck', { max: 300, nullable: true });
  if (!skuId && !productName) r.fail('productName', 'name the product, or pick it from the catalogue (skuId)');
  if (areaValue && !areaUnit) r.fail('areaUnit', 'is required with areaValue');
  r.done();
  return {
    plotId: plotId ?? null,
    cropPlanId: cropPlanId ?? null,
    skuId: skuId ?? null,
    ...(productName ? { productName } : {}),
    batchNo: batchNo ?? null,
    invoiceId: invoiceId ?? null,
    qty: qty!,
    unit: unit!,
    areaAcres: areaValue ? toAcres(areaValue, (areaUnit ?? 'ACRE') as AreaUnit) : null,
    appliedOn: appliedOn!,
    method: method ?? null,
    applicator: applicator ?? null,
    // farmer-reported entries are marked as reported (UC-340 rule); staff mark what they saw themselves
    source: source ?? 'REPORTED',
    regulatedCheck: regulatedCheck ?? null,
  };
}

// ---- UC-342 service cases ----------------------------------------------------------------------------------------------------------------------------------------------
export const CASE_KINDS = ['QUERY', 'VISIT', 'ADVICE'] as const;
export const ADVICE_SOURCES = ['APPROVED_SOURCE', 'EXPERT_PROVIDED'] as const;
export interface CaseInput {
  kind: (typeof CASE_KINDS)[number];
  queryText: string;
  adviceText: string | null;
  adviceSource: (typeof ADVICE_SOURCES)[number] | null;
  adviceReference: string | null;
  outcome: string | null;
  cropPlanId: string | null;
  followUpOn: string | null;
  photos: PhotoInput[];
}
export function parseCase(body: unknown): CaseInput {
  const r = new Reader(body, ['kind', 'queryText', 'adviceText', 'adviceSource', 'adviceReference', 'outcome', 'cropPlanId', 'followUpOn', 'photos']);
  const kind = r.oneOf('kind', CASE_KINDS, true);
  const queryText = r.str('queryText', { min: 1, max: 2000, required: true });
  const adviceText = r.str('adviceText', { max: 2000, nullable: true });
  const adviceSource = r.oneOf('adviceSource', ADVICE_SOURCES);
  const adviceReference = r.str('adviceReference', { max: 200, nullable: true });
  const outcome = r.str('outcome', { max: 500, nullable: true });
  const cropPlanId = r.uuid('cropPlanId', { nullable: true });
  const followUpOn = r.date('followUpOn', { nullable: true });
  const photos = readPhotos(r);
  // advice must name where it comes from: an approved source (with its reference) or an expert (UC-342 rule)
  if (adviceText && !adviceSource) r.fail('adviceSource', 'is required with advice: APPROVED_SOURCE or EXPERT_PROVIDED');
  if (adviceText && !adviceReference) r.fail('adviceReference', 'is required with advice: the source document, or the name of the expert');
  r.done();
  return {
    kind: kind!,
    queryText: queryText!,
    adviceText: adviceText ?? null,
    adviceSource: adviceSource ?? null,
    adviceReference: adviceReference ?? null,
    outcome: outcome ?? null,
    cropPlanId: cropPlanId ?? null,
    followUpOn: followUpOn ?? null,
    photos,
  };
}

// ---- UC-343 bookings -------------------------------------------------------------------------------------------------------------------------------------------------------
export const SERVICE_KINDS = ['CONSULTATION', 'DEMONSTRATION', 'SAMPLING'] as const;
/** A booking can be cancelled free of charge until this many hours before it starts; later is flagged as a late cancellation (UC-343 cancellation rule). */
export const LATE_CANCEL_HOURS = 4;
export function parseServiceType(
  body: unknown,
  mode: 'create' | 'update',
): { name?: string; kind?: (typeof SERVICE_KINDS)[number]; durationMinutes?: number; fee?: string; status?: 'ACTIVE' | 'INACTIVE' } {
  const r = new Reader(body, ['name', 'kind', 'durationMinutes', 'fee', 'status', 'expectedVersion']);
  const create = mode === 'create';
  const name = r.str('name', { min: 2, max: 80, required: create });
  const kind = r.oneOf('kind', SERVICE_KINDS, create);
  const durationMinutes = r.int('durationMinutes', 15, 480);
  if (create && durationMinutes === undefined && !r.has('durationMinutes')) r.fail('durationMinutes', 'is required');
  const fee = r.decimal('fee', { dp: 4, max: '999999999' });
  const status = r.oneOf('status', ['ACTIVE', 'INACTIVE'] as const);
  r.done();
  return {
    ...(name ? { name } : {}),
    ...(kind ? { kind } : {}),
    ...(durationMinutes !== undefined && durationMinutes !== null ? { durationMinutes } : {}),
    ...(fee ? { fee } : {}),
    ...(status ? { status } : {}),
  };
}
export function parseSlots(body: unknown): { expertUserId: string; slots: { startsAt: string; endsAt: string }[] } {
  const r = new Reader(body, ['expertUserId', 'slots']);
  const expertUserId = r.uuid('expertUserId', { required: true });
  const slots: { startsAt: string; endsAt: string }[] = [];
  (r.arr('slots', 50, { required: true, min: 1 }) ?? []).forEach((s, i) => {
    const sr = new Reader(s, ['startsAt', 'endsAt'], `slots[${i}]`);
    const a = sr.str('startsAt', { min: 16, max: 40, required: true });
    const b = sr.str('endsAt', { min: 16, max: 40, required: true });
    r.errs.push(...sr.errs);
    if (!a || !b) return;
    const ta = Date.parse(a);
    const tb = Date.parse(b);
    if (Number.isNaN(ta) || !/[zZ]|[+-]\d{2}:?\d{2}$/.test(a))
      return r.fail(`slots[${i}].startsAt`, 'must be a timestamp with a time zone, e.g. 2026-11-10T10:00:00+05:30');
    if (Number.isNaN(tb) || !/[zZ]|[+-]\d{2}:?\d{2}$/.test(b))
      return r.fail(`slots[${i}].endsAt`, 'must be a timestamp with a time zone, e.g. 2026-11-10T11:00:00+05:30');
    if (tb <= ta) return r.fail(`slots[${i}].endsAt`, 'must be after the start');
    if (tb - ta > 8 * 3_600_000) return r.fail(`slots[${i}].endsAt`, 'a slot is at most 8 hours long');
    slots.push({ startsAt: new Date(ta).toISOString(), endsAt: new Date(tb).toISOString() });
  });
  r.done();
  return { expertUserId: expertUserId!, slots };
}
export function parseBooking(body: unknown): { slotId: string; customerId: string; serviceTypeId: string; notes: string | null } {
  const r = new Reader(body, ['slotId', 'customerId', 'serviceTypeId', 'notes']);
  const slotId = r.uuid('slotId', { required: true });
  const customerId = r.uuid('customerId', { required: true });
  const serviceTypeId = r.uuid('serviceTypeId', { required: true });
  const notes = r.str('notes', { max: 500, nullable: true });
  r.done();
  return { slotId: slotId!, customerId: customerId!, serviceTypeId: serviceTypeId!, notes: notes ?? null };
}
export const hoursBetween = (aIso: string, bIso: string): number => (Date.parse(bIso) - Date.parse(aIso)) / 3_600_000;
