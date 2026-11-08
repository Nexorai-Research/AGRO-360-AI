import { DomainError, UUID_RE, UI_LANGUAGES, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { isObj, validationError } from '../domain/identity.ts';
import type { FieldError } from '../domain/identity.ts';

// UC-033 preferences (own profile only: the user id comes from the verified token's directory entry, never from the request), UC-025/026 franchise security policy.

export const LANGUAGES = UI_LANGUAGES; // the app's own display language: English and the 22 scheduled languages of India
export const DATE_FORMATS = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'] as const; // proposed set: the source names the setting, not the formats
export const THEMES = ['light', 'dark'] as const;

export interface Preferences {
  displayName: string;
  language: string;
  dateFormat: string;
  theme: string;
  printer: string | null;
  defaultBranchId: string | null;
}

export async function getPreferences(tx: Tx, userId: string): Promise<Preferences> {
  const r = await tx.query<{
    full_name: string;
    default_branch_id: string | null;
    language: string | null;
    date_format: string | null;
    theme: string | null;
    printer: string | null;
  }>(
    `SELECT u.full_name, u.default_branch_id, p.language, p.date_format, p.theme, p.printer
       FROM identity.user_account u LEFT JOIN identity.user_preference p ON p.tenant_id = u.tenant_id AND p.user_id = u.id WHERE u.id = $1`,
    [userId],
  );
  const row = r.rows[0];
  if (!row) throw new DomainError('NOT_FOUND', 'user not found');
  return {
    displayName: row.full_name,
    language: row.language ?? 'en',
    dateFormat: row.date_format ?? 'DD/MM/YYYY',
    theme: row.theme ?? 'light',
    printer: row.printer,
    defaultBranchId: row.default_branch_id,
  };
}

/** Unsupported language falls back to English (source); an invalid or unassigned default branch is REJECTED, never silently replaced. Photo upload awaits storage decision M02-OD-14. */
export async function updatePreferences(tx: Tx, userId: string, body: unknown): Promise<Preferences> {
  const errs: FieldError[] = [];
  if (!isObj(body)) throw validationError([{ field: 'body', message: 'must be a JSON object' }]);
  const allowed = ['displayName', 'language', 'dateFormat', 'theme', 'printer', 'defaultBranchId'];
  for (const k of Object.keys(body)) if (!allowed.includes(k)) errs.push({ field: k, message: 'is not an accepted field' });
  const cur = await getPreferences(tx, userId);
  const next = { ...cur };
  if (body.displayName !== undefined) {
    if (typeof body.displayName !== 'string' || body.displayName.trim().length < 2 || body.displayName.trim().length > 120)
      errs.push({ field: 'displayName', message: 'must be 2-120 characters' });
    else next.displayName = body.displayName.trim();
  }
  if (body.language !== undefined)
    next.language = typeof body.language === 'string' && (LANGUAGES as readonly string[]).includes(body.language) ? body.language : 'en';
  if (body.dateFormat !== undefined) {
    if (typeof body.dateFormat !== 'string' || !(DATE_FORMATS as readonly string[]).includes(body.dateFormat))
      errs.push({ field: 'dateFormat', message: `must be one of ${DATE_FORMATS.join(', ')}` });
    else next.dateFormat = body.dateFormat;
  }
  if (body.theme !== undefined) {
    if (typeof body.theme !== 'string' || !(THEMES as readonly string[]).includes(body.theme)) errs.push({ field: 'theme', message: 'must be light or dark' });
    else next.theme = body.theme;
  }
  if (body.printer !== undefined) {
    if (body.printer !== null && (typeof body.printer !== 'string' || body.printer.length > 100))
      errs.push({ field: 'printer', message: 'at most 100 characters' });
    else next.printer = body.printer === null ? null : (body.printer as string).trim() || null;
  }
  if (body.defaultBranchId !== undefined) {
    if (body.defaultBranchId !== null && (typeof body.defaultBranchId !== 'string' || !UUID_RE.test(body.defaultBranchId)))
      errs.push({ field: 'defaultBranchId', message: 'must be a branch id (uuid)' });
    else if (body.defaultBranchId !== null) {
      const ok = await tx.query(
        `SELECT 1 FROM identity.user_account u WHERE u.id = $1 AND (u.all_branches OR EXISTS (SELECT 1 FROM identity.user_branch b WHERE b.user_id = u.id AND b.branch_id = $2))`,
        [userId, body.defaultBranchId],
      );
      if (!ok.rowCount) errs.push({ field: 'defaultBranchId', message: 'is not one of your assigned branches' });
      else next.defaultBranchId = body.defaultBranchId;
    }
  }
  if (errs.length) throw validationError(errs);
  await tx.query(
    `INSERT INTO identity.user_preference (tenant_id, user_id, language, date_format, theme, printer) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)
     ON CONFLICT (tenant_id, user_id) DO UPDATE SET language = $2, date_format = $3, theme = $4, printer = $5, updated_at = now()`,
    [userId, next.language, next.dateFormat, next.theme, next.printer],
  );
  await tx.query(`UPDATE identity.user_account SET full_name = $2, default_branch_id = $3, updated_at = now() WHERE id = $1`, [
    userId,
    next.displayName,
    next.defaultBranchId,
  ]);
  // field names only: the values are personal (name, printer)
  const changed = (Object.keys(next) as (keyof Preferences)[]).filter((k) => next[k] !== cur[k]);
  await writeAudit(tx, { action: 'identity.preferences.update', targetType: 'identity.user', targetId: userId, detail: { fields: changed } });
  return next;
}

// ---- security policy (UC-025 / UC-026) ----------------------------------------------------------------------------------------------------------

export const MFA_ROLE_KEYS = [
  'franchise_admin',
  'branch_manager',
  'accountant',
  'inventory_keeper',
  'purchase_officer',
  'hr_manager',
  'field_officer',
  'auditor',
  'cashier',
] as const;
export interface SecurityPolicy {
  minLength: number;
  requireLettersNumbers: true;
  historyCount: number;
  mfaRequiredRoles: string[];
  version: number;
}

export async function getSecurityPolicy(tx: Tx): Promise<SecurityPolicy> {
  const r = await tx.query<{ min_length: number; history_count: number; mfa_required_roles: string[]; version: number }>(
    `SELECT min_length, history_count, mfa_required_roles, version FROM identity.security_policy`,
  );
  const row = r.rows[0];
  return row
    ? {
        minLength: row.min_length,
        requireLettersNumbers: true,
        historyCount: row.history_count,
        mfaRequiredRoles: row.mfa_required_roles,
        version: row.version,
      }
    : { minLength: 8, requireLettersNumbers: true, historyCount: 3, mfaRequiredRoles: ['franchise_admin', 'accountant'], version: 0 }; // source defaults, not yet customised
}

/** A franchise may only STRENGTHEN the source minimums (8 characters, letters + numbers, last 3 passwords). `expectedVersion` 0 = first customisation. */
export async function updateSecurityPolicy(tx: Tx, body: unknown, expectedVersion: number): Promise<SecurityPolicy> {
  const errs: FieldError[] = [];
  if (!isObj(body)) throw validationError([{ field: 'body', message: 'must be a JSON object' }]);
  for (const k of Object.keys(body))
    if (!['minLength', 'historyCount', 'mfaRequiredRoles', 'requireLettersNumbers', 'expectedVersion'].includes(k))
      errs.push({ field: k, message: 'is not an accepted field' });
  const cur = await getSecurityPolicy(tx);
  if (cur.version !== expectedVersion)
    throw new DomainError('STALE_VERSION', 'the policy was changed by someone else; reload and retry', { currentVersion: cur.version });
  const next = { ...cur };
  if (body.minLength !== undefined) {
    if (!Number.isInteger(body.minLength) || (body.minLength as number) < 8 || (body.minLength as number) > 64)
      errs.push({ field: 'minLength', message: 'must be an integer from 8 (system minimum) to 64' });
    else next.minLength = body.minLength as number;
  }
  if (body.historyCount !== undefined) {
    if (!Number.isInteger(body.historyCount) || (body.historyCount as number) < 3 || (body.historyCount as number) > 24)
      errs.push({ field: 'historyCount', message: 'must be an integer from 3 (system minimum) to 24' });
    else next.historyCount = body.historyCount as number;
  }
  if (body.requireLettersNumbers !== undefined && body.requireLettersNumbers !== true)
    errs.push({ field: 'requireLettersNumbers', message: 'cannot be turned off (system minimum)' });
  if (body.mfaRequiredRoles !== undefined) {
    const v = body.mfaRequiredRoles;
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' && (MFA_ROLE_KEYS as readonly string[]).includes(x)))
      errs.push({ field: 'mfaRequiredRoles', message: `must be a list of: ${MFA_ROLE_KEYS.join(', ')}` });
    else next.mfaRequiredRoles = [...new Set(v as string[])].sort();
  }
  if (errs.length) throw validationError(errs);
  await tx.query(
    `INSERT INTO identity.security_policy (tenant_id, min_length, history_count, mfa_required_roles, version, updated_by) VALUES (shared.current_tenant(), $1, $2, $3, 1, $4)
     ON CONFLICT (tenant_id) DO UPDATE SET min_length = $1, history_count = $2, mfa_required_roles = $3, version = identity.security_policy.version + 1, updated_by = $4, updated_at = now()`,
    [next.minLength, next.historyCount, next.mfaRequiredRoles, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'identity.security.policy', targetType: 'identity.security_policy', detail: { before: cur, after: next } });
  return getSecurityPolicy(tx);
}
