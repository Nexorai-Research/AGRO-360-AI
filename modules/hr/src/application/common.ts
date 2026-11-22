import { DomainError, Reader, UUID_RE, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { PERIOD_RE, WEEKDAYS } from '../domain/hr.ts';

// Helpers shared by the M12 files: audit, events, ids, the business date, branch scope, counters and the franchise HR settings.

/** What the caller may do and see. `scope` empty = every branch; `perms` are the permission codes the API resolved; `userId` is the signed-in user (self-service). */
export interface HrAccess {
  scope: readonly string[];
  perms: readonly string[];
  userId?: string | undefined;
}
export const FULL_ACCESS: HrAccess = { scope: [], perms: [] };
export const can = (a: HrAccess, perm: string): boolean => a.perms.includes(perm);

export const audit = (tx: Tx, action: string, targetType: string, targetId: string | undefined, detail?: Record<string, unknown>): Promise<void> =>
  writeAudit(tx, { action, targetType, ...(targetId ? { targetId } : {}), ...(detail ? { detail } : {}) });
/** Event payloads carry ids only - never names, salaries or bank details. */
export const emit = (tx: Tx, aggregateType: string, aggregateId: string, eventType: string, payload: Record<string, unknown>): Promise<string> =>
  writeOutbox(tx, { aggregateType, aggregateId, eventType, payload, aggregateVersion: 1 });
export const notFound = (what: string): DomainError => new DomainError('NOT_FOUND', `${what} not found`);
export const assertId = (v: string, what: string): void => {
  if (!UUID_RE.test(v)) throw notFound(what);
};
export const staleVersion = (current: number): DomainError =>
  new DomainError('STALE_VERSION', 'the record was changed by someone else; reload and try again', { currentVersion: current });
export const fieldError = (field: string, message: string): DomainError =>
  new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
export function requirePeriod(v: unknown, field = 'period'): string {
  if (typeof v !== 'string' || !PERIOD_RE.test(v)) throw fieldError(field, 'must be a month as YYYY-MM');
  return v;
}

export const today = async (tx: Tx): Promise<string> =>
  (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;

export const inScope = (scope: readonly string[], branchId: string | null | undefined): boolean =>
  scope.length === 0 || (!!branchId && scope.includes(branchId));
export function assertBranchInScope(a: HrAccess, branchId: string | null | undefined): void {
  if (a.scope.length === 0) return;
  if (!branchId || !a.scope.includes(branchId)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
}
/** SQL fragment + parameter: `col` is a branch id column. */
export const scopeSql = (col: string, n: number, scope: readonly string[]): { sql: string; params: unknown[] } =>
  scope.length > 0 ? { sql: ` AND ${col} = ANY($${n}::uuid[])`, params: [[...scope]] } : { sql: '', params: [] };

/** Next number of a kind (EMP-00001); the counter row lock serialises concurrent callers. */
export async function nextNo(tx: Tx, kind: string, prefix: string, width = 5): Promise<string> {
  const r = await tx.query<{ n: string }>(
    `INSERT INTO hr.counter (tenant_id, kind, last_no) VALUES (shared.current_tenant(), $1, 1)
     ON CONFLICT (tenant_id, kind) DO UPDATE SET last_no = hr.counter.last_no + 1 RETURNING last_no::text AS n`,
    [kind],
  );
  return `${prefix}-${r.rows[0]!.n.padStart(width, '0')}`;
}

/** The cipher the API hands in (the same AES-GCM key as KYC documents). Without it, personal ID and bank numbers cannot be stored. */
export interface HrCipher {
  encrypt(plain: Uint8Array): Buffer;
}
export const cipherNotConfigured = (): DomainError =>
  new DomainError(
    'BANK_NOT_CONFIGURED',
    'Bank account and ID numbers cannot be saved yet because secure storage has not been set up for this system. Please ask your system administrator to complete the setup (the encryption key), then try again. The rest of the form can be saved without these numbers.',
  );

// ---- settings -----------------------------------------------------------------------------------------------------------------------------------
export interface HrSettings {
  netPayFloor: string;
  unpaidLeaveAllowed: boolean;
  geoCaptureAllowed: boolean;
  geoFenceMeters: number | null;
  geoConsentText: string | null;
  autoCloseTime: string;
  weeklyOff: string[];
  halfDayMinutes: number;
  absentMinutes: number;
  version: number;
}
const COLS = `net_pay_floor::text, unpaid_leave_allowed, geo_capture_allowed, geo_fence_meters, geo_consent_text, auto_close_time, weekly_off, half_day_minutes, absent_minutes, version`;
const settingsView = (r: Record<string, unknown>): HrSettings => ({
  netPayFloor: r.net_pay_floor as string,
  unpaidLeaveAllowed: r.unpaid_leave_allowed as boolean,
  geoCaptureAllowed: r.geo_capture_allowed as boolean,
  geoFenceMeters: (r.geo_fence_meters as number | null) ?? null,
  geoConsentText: (r.geo_consent_text as string | null) ?? null,
  autoCloseTime: r.auto_close_time as string,
  weeklyOff: r.weekly_off as string[],
  halfDayMinutes: r.half_day_minutes as number,
  absentMinutes: r.absent_minutes as number,
  version: r.version as number,
});
export async function getHrSettings(tx: Tx): Promise<HrSettings> {
  await tx.query(`INSERT INTO hr.setting (tenant_id) VALUES (shared.current_tenant()) ON CONFLICT DO NOTHING`);
  return settingsView((await tx.query(`SELECT ${COLS} FROM hr.setting`)).rows[0]!);
}
export async function updateHrSettings(tx: Tx, body: unknown, expectedVersion: number, userId?: string): Promise<HrSettings> {
  const r = new Reader(body, [
    'netPayFloor',
    'unpaidLeaveAllowed',
    'geoCaptureAllowed',
    'geoFenceMeters',
    'geoConsentText',
    'autoCloseTime',
    'weeklyOff',
    'halfDayMinutes',
    'absentMinutes',
  ]);
  const floor = r.decimal('netPayFloor', { dp: 4 });
  const unpaid = r.bool('unpaidLeaveAllowed');
  const geo = r.bool('geoCaptureAllowed');
  const fence = r.int('geoFenceMeters', 10, 5000, { nullable: true });
  const consent = r.str('geoConsentText', { max: 1000, nullable: true });
  const close = r.str('autoCloseTime', { min: 5, max: 5, pattern: /^([01][0-9]|2[0-3]):[0-5][0-9]$/, msg: 'must be a time as HH:MM' });
  const half = r.int('halfDayMinutes', 0, 1440);
  const absent = r.int('absentMinutes', 0, 1440);
  let off: string[] | undefined;
  if (r.has('weeklyOff')) {
    const v = r.body.weeklyOff;
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !(WEEKDAYS as readonly string[]).includes(x)))
      r.fail('weeklyOff', `must be a list of ${WEEKDAYS.join(', ')}`);
    else off = [...new Set(v as string[])];
  }
  if (half !== undefined && absent !== undefined && half !== null && absent !== null && absent > half)
    r.fail('absentMinutes', 'cannot be more than the half-day minutes');
  r.done();
  await getHrSettings(tx);
  const u = await tx.query(
    `UPDATE hr.setting SET net_pay_floor = coalesce($1::numeric, net_pay_floor), unpaid_leave_allowed = coalesce($2, unpaid_leave_allowed), geo_capture_allowed = coalesce($3, geo_capture_allowed),
            geo_fence_meters = CASE WHEN $4::boolean THEN $5::int ELSE geo_fence_meters END, geo_consent_text = CASE WHEN $6::boolean THEN $7 ELSE geo_consent_text END,
            auto_close_time = coalesce($8, auto_close_time), weekly_off = coalesce($9::text[], weekly_off), half_day_minutes = coalesce($10::int, half_day_minutes),
            absent_minutes = coalesce($11::int, absent_minutes), version = version + 1, updated_by = $12, updated_at = now()
      WHERE version = $13 RETURNING ${COLS}`,
    [
      floor ?? null,
      unpaid ?? null,
      geo ?? null,
      fence !== undefined,
      fence ?? null,
      consent !== undefined,
      consent ?? null,
      close ?? null,
      off ?? null,
      half ?? null,
      absent ?? null,
      userId ?? null,
      expectedVersion,
    ],
  );
  if (!u.rows[0]) throw staleVersion((await getHrSettings(tx)).version);
  await audit(tx, 'hr.settings.update', 'hr.setting', undefined, { geoCaptureAllowed: geo, netPayFloor: floor });
  return settingsView(u.rows[0]);
}
