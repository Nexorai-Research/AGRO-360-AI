import { DomainError, UUID_RE } from '#kernel';

// Franchise (tenant) rules from UC-001/002/007/008. Formats are the values stated in the refined use-case spec; where the spec leaves a rule open
// (identity uniqueness, name constraints, state master) nothing is invented - see ADR 0003.

export type FranchiseStatus = 'DRAFT' | 'ACTIVE' | 'SUSPENDED' | 'TERMINATED';
export interface FieldError {
  field: string;
  message: string;
}

export function validationError(errors: FieldError[]): DomainError {
  return new DomainError('VALIDATION_FAILED', errors.map((e) => `${e.field}: ${e.message}`).join('; '), { errors });
}

/** Allowed lifecycle transitions (D2702 states). Mirrored by the database trigger platform.tenant_guard. */
const TRANSITIONS: Record<FranchiseStatus, readonly FranchiseStatus[]> = {
  DRAFT: ['ACTIVE'],
  ACTIVE: ['SUSPENDED', 'TERMINATED'],
  SUSPENDED: ['ACTIVE', 'TERMINATED'],
  TERMINATED: [],
};
export const canTransition = (from: FranchiseStatus, to: FranchiseStatus): boolean => TRANSITIONS[from].includes(to);
export function assertTransition(from: FranchiseStatus, to: FranchiseStatus): void {
  if (!canTransition(from, to)) throw new DomainError('INVALID_TRANSITION', `franchise status ${from} -> ${to} is not allowed`);
}

const CODE_RE = /^[A-Z0-9]{3,12}$/; // UC-001 §7: 3-12 uppercase alphanumeric
const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/; // structure only; the check character is not verified (no legal claim)
const MOBILE_RE = /^[0-9]{10}$/; // UC-001 §7 "source mobile 10 digits" (international formats are an open decision)
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const STATE_RE = /^[0-9]{2}$/; // numeric state code; validated against the global state master once UC-015 exists

export interface FranchiseProfile {
  legalName: string;
  displayName: string;
  businessType: string;
  address: string | null;
  /** The city or district the franchise operates from (shown as its Location). */
  city: string | null;
  stateCode: string;
  gstin: string | null;
  contact: { fullName: string; mobile: string; email: string };
}
export interface CreateFranchiseInput extends FranchiseProfile {
  /** Plans are no longer chosen when a franchise is made (what it may use is set on the Access control screen); null = the default plan, which has every module. */
  planVersionId: string | null;
  code: string | null;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

function str(o: Obj, field: string, errs: FieldError[], opts: { min: number; max: number; optional?: boolean }): string | null {
  const raw = o[field];
  if (raw === undefined || raw === null || raw === '') {
    if (!opts.optional) errs.push({ field, message: 'is required' });
    return null;
  }
  if (typeof raw !== 'string') {
    errs.push({ field, message: 'must be text' });
    return null;
  }
  const v = raw.trim();
  if (v.length < opts.min || v.length > opts.max) {
    errs.push({ field, message: `must be ${opts.min}-${opts.max} characters` });
    return null;
  }
  // No control characters (log/CSV injection hygiene).
  // eslint-disable-next-line no-control-regex -- matching control characters is the purpose of this check
  if (/[\u0000-\u001f\u007f]/.test(v)) {
    errs.push({ field, message: 'contains control characters' });
    return null;
  }
  return v;
}

function parseContact(c: unknown, errs: FieldError[], partial: boolean): { fullName?: string; mobile?: string; email?: string } {
  const out: { fullName?: string; mobile?: string; email?: string } = {};
  if (!isObj(c)) {
    if (!partial) errs.push({ field: 'contact', message: 'is required' });
    return out;
  }
  const take = <K extends 'fullName' | 'mobile' | 'email'>(k: K, v: string | null) => {
    if (v !== null) out[k] = v as never;
  };
  const sub: FieldError[] = [];
  if (!partial || c.fullName !== undefined) take('fullName', str(c, 'fullName', sub, { min: 2, max: 120 }));
  if (!partial || c.mobile !== undefined) {
    const m = str(c, 'mobile', sub, { min: 10, max: 10 });
    if (m !== null && !MOBILE_RE.test(m)) sub.push({ field: 'mobile', message: 'must be 10 digits' });
    else take('mobile', m);
  }
  if (!partial || c.email !== undefined) {
    const e = str(c, 'email', sub, { min: 3, max: 254 });
    if (e !== null && !EMAIL_RE.test(e)) sub.push({ field: 'email', message: 'is not a valid email address' });
    else take('email', e === null ? null : e.toLowerCase());
  }
  for (const s of sub) errs.push({ field: `contact.${s.field}`, message: s.message });
  return out;
}

function checkGstinState(gstin: string | null, stateCode: string | null, errs: FieldError[]): void {
  if (gstin !== null && stateCode !== null && gstin.slice(0, 2) !== stateCode)
    errs.push({ field: 'gstin', message: 'state code in the GSTIN does not match stateCode' });
}

/** Validates a POST /platform/franchises body. Throws VALIDATION_FAILED with field-level errors (UC spec §2: field-level validation details). */
export function parseCreateFranchise(body: unknown): CreateFranchiseInput {
  const errs: FieldError[] = [];
  if (!isObj(body)) throw validationError([{ field: 'body', message: 'must be a JSON object' }]);
  const legalName = str(body, 'legalName', errs, { min: 2, max: 200 });
  const displayName = str(body, 'displayName', errs, { min: 2, max: 120 });
  const businessType = str(body, 'businessType', errs, { min: 2, max: 60 });
  const address = str(body, 'address', errs, { min: 2, max: 500, optional: true });
  const city = str(body, 'city', errs, { min: 2, max: 80, optional: true });
  const stateCode = str(body, 'stateCode', errs, { min: 2, max: 2 });
  if (stateCode !== null && !STATE_RE.test(stateCode)) errs.push({ field: 'stateCode', message: 'must be a 2-digit state code' });
  let gstin = str(body, 'gstin', errs, { min: 15, max: 15, optional: true });
  if (gstin !== null) {
    gstin = gstin.toUpperCase();
    if (!GSTIN_RE.test(gstin)) errs.push({ field: 'gstin', message: 'is not a valid 15-character GSTIN' });
  }
  checkGstinState(gstin, stateCode, errs);
  let code = str(body, 'code', errs, { min: 3, max: 12, optional: true });
  if (code !== null) {
    code = code.toUpperCase();
    if (!CODE_RE.test(code)) errs.push({ field: 'code', message: 'must be 3-12 uppercase letters or digits' });
  }
  const planGiven = typeof body.planVersionId === 'string' && body.planVersionId !== '';
  const planVersionId = planGiven ? (body.planVersionId as string) : null;
  if (planGiven && !UUID_RE.test(planVersionId!)) errs.push({ field: 'planVersionId', message: 'must be a plan version id (uuid)' });
  const contact = parseContact(body.contact, errs, false);
  // Mass-assignment guard (AB-11): anything outside the allow-list is rejected, never silently stored (tenant id, status, version, ids...).
  const allowed = new Set(['legalName', 'displayName', 'businessType', 'address', 'city', 'stateCode', 'gstin', 'code', 'planVersionId', 'contact']);
  for (const k of Object.keys(body)) if (!allowed.has(k)) errs.push({ field: k, message: 'is not an accepted field' });
  if (errs.length) throw validationError(errs);
  return {
    legalName: legalName!,
    displayName: displayName!,
    businessType: businessType!,
    address,
    city,
    stateCode: stateCode!,
    gstin,
    code,
    planVersionId,
    contact: { fullName: contact.fullName!, mobile: contact.mobile!, email: contact.email! },
  };
}

export interface FranchisePatch {
  legalName?: string;
  displayName?: string;
  businessType?: string;
  address?: string | null;
  city?: string | null;
  stateCode?: string;
  gstin?: string | null;
  contact?: { fullName?: string; mobile?: string; email?: string };
}

/** Validates a PATCH body (UC-007). Only profile fields are editable: id, code, status, version, plan are not (they are rejected, not ignored). */
export function parsePatchFranchise(body: unknown, current: { stateCode: string | null; gstin: string | null }): FranchisePatch {
  const errs: FieldError[] = [];
  if (!isObj(body)) throw validationError([{ field: 'body', message: 'must be a JSON object' }]);
  const patch: FranchisePatch = {};
  const allowed = new Set(['legalName', 'displayName', 'businessType', 'address', 'city', 'stateCode', 'gstin', 'contact', 'expectedVersion']);
  for (const k of Object.keys(body))
    if (!allowed.has(k)) errs.push({ field: k, message: k === 'code' || k === 'id' || k === 'franchiseId' ? 'is immutable' : 'is not an accepted field' });
  if (body.legalName !== undefined) {
    const v = str(body, 'legalName', errs, { min: 2, max: 200 });
    if (v !== null) patch.legalName = v;
  }
  if (body.displayName !== undefined) {
    const v = str(body, 'displayName', errs, { min: 2, max: 120 });
    if (v !== null) patch.displayName = v;
  }
  if (body.businessType !== undefined) {
    const v = str(body, 'businessType', errs, { min: 2, max: 60 });
    if (v !== null) patch.businessType = v;
  }
  if (body.address !== undefined) patch.address = body.address === null ? null : str(body, 'address', errs, { min: 2, max: 500 });
  if (body.city !== undefined) patch.city = body.city === null ? null : str(body, 'city', errs, { min: 2, max: 80 });
  if (body.stateCode !== undefined) {
    const v = str(body, 'stateCode', errs, { min: 2, max: 2 });
    if (v !== null && !STATE_RE.test(v)) errs.push({ field: 'stateCode', message: 'must be a 2-digit state code' });
    else if (v !== null) patch.stateCode = v;
  }
  if (body.gstin !== undefined) {
    if (body.gstin === null) patch.gstin = null;
    else {
      const v = str(body, 'gstin', errs, { min: 15, max: 15 });
      if (v !== null) {
        const g = v.toUpperCase();
        if (!GSTIN_RE.test(g)) errs.push({ field: 'gstin', message: 'is not a valid 15-character GSTIN' });
        else patch.gstin = g;
      }
    }
  }
  if (body.contact !== undefined) patch.contact = parseContact(body.contact, errs, true);
  const mergedGstin = patch.gstin !== undefined ? patch.gstin : current.gstin;
  const mergedState = patch.stateCode ?? current.stateCode;
  if (mergedGstin !== null && mergedState === null) errs.push({ field: 'stateCode', message: 'is required when a GSTIN is set' });
  checkGstinState(mergedGstin, mergedState, errs);
  if (errs.length) throw validationError(errs);
  return patch;
}

// ---- Franchise code derivation (UC-002: "derive from display name plus numeric suffix") ------------------------------------------------------------

/** Uppercase alphanumeric prefix of the display name, at most 8 characters, padded with X to the 3-character minimum. */
export function codeBase(displayName: string): string {
  const base = displayName
    .normalize('NFKD')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  return base.padEnd(3, 'X');
}
/** First candidate code `<base><NN>` (01..99, then up to 4 digits) not present in `taken` (compared case-insensitively). Total length stays <= 12. */
export function firstFreeCode(base: string, taken: ReadonlySet<string>): string {
  for (let n = 1; n <= 9999; n++) {
    const cand = `${base}${String(n).padStart(2, '0')}`;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  throw new DomainError('CODE_SPACE_EXHAUSTED', 'could not derive a unique franchise code; supply one explicitly');
}

// ---- PII masking (UC-005/006: support sees masked contacts unless it holds platform.franchise.pii) -------------------------------------------------

export const maskMobile = (m: string | null): string | null => (m === null ? null : `${'*'.repeat(Math.max(0, m.length - 2))}${m.slice(-2)}`);
export function maskEmail(e: string | null): string | null {
  if (e === null) return null;
  const at = e.indexOf('@');
  return at <= 0 ? '***' : `${e[0]}***${e.slice(at)}`;
}
export const maskName = (n: string | null): string | null => (n === null ? null : `${n.slice(0, 1)}***`);
