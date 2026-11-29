import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { parseLicence } from '../domain/org.ts';
import { assertInScope, audit, businessToday, emit, inScope, notFound, staleVersion } from './common.ts';
import { getSetting } from './settings.ts';

// UC-037 Agro licence register. Status is derived from the dates, in the database, against the Indian business date - never stored, so it cannot go stale.
// A document module asks `checkLicenceForSale` / `assertLicenceAllowsSale` before selling a regulated category at a branch (UC-207).

export type LicenceState = 'VALID' | 'EXPIRING' | 'EXPIRED' | 'NOT_YET_VALID' | 'REVOKED';
export interface LicenceView {
  id: string;
  branchId: string;
  licenceType: string;
  number: string;
  issuingAuthority: string;
  validFrom: string;
  validTo: string;
  categories: string[];
  scanRef: string | null;
  recordStatus: 'ACTIVE' | 'REVOKED';
  state: LicenceState;
  daysToExpiry: number;
  version: number;
}
const stateSql = (d: string, days: string): string => `CASE
    WHEN l.status = 'REVOKED' THEN 'REVOKED'
    WHEN l.valid_from > ${d}::date THEN 'NOT_YET_VALID'
    WHEN l.valid_to < ${d}::date THEN 'EXPIRED'
    WHEN l.valid_to - ${d}::date <= ${days} THEN 'EXPIRING'
    ELSE 'VALID' END`;
const SELECT = (
  d: string,
  days: string,
): string => `SELECT l.id, l.branch_id, l.licence_type, l.number, l.issuing_authority, to_char(l.valid_from, 'YYYY-MM-DD') AS valid_from,
    to_char(l.valid_to, 'YYYY-MM-DD') AS valid_to, l.scan_ref, l.status, l.version, (l.valid_to - ${d}::date) AS days_to_expiry, ${stateSql(d, days)} AS state,
    coalesce((SELECT array_agg(c.category_code ORDER BY c.category_code) FROM org.licence_category c WHERE c.licence_id = l.id), '{}') AS categories
  FROM org.licence l`;
const view = (r: Record<string, unknown>): LicenceView => ({
  id: r.id as string,
  branchId: r.branch_id as string,
  licenceType: r.licence_type as string,
  number: r.number as string,
  issuingAuthority: r.issuing_authority as string,
  validFrom: r.valid_from as string,
  validTo: r.valid_to as string,
  categories: r.categories as string[],
  scanRef: r.scan_ref as string | null,
  recordStatus: r.status as 'ACTIVE' | 'REVOKED',
  state: r.state as LicenceState,
  daysToExpiry: Number(r.days_to_expiry),
  version: r.version as number,
});
async function clock(tx: Tx): Promise<{ today: string; days: number }> {
  return { today: await businessToday(tx), days: await getSetting<number>(tx, 'licence.expiring_days') };
}

export async function listLicences(tx: Tx, f: { branchId?: string; state?: string; scope?: readonly string[] } = {}): Promise<LicenceView[]> {
  const { today, days } = await clock(tx);
  const p: unknown[] = [today, days];
  const where: string[] = [];
  if (f.branchId) {
    p.push(f.branchId);
    where.push(`l.branch_id = $${p.length}`);
  }
  if (f.scope && f.scope.length > 0) {
    p.push([...f.scope]);
    where.push(`l.branch_id = ANY($${p.length}::uuid[])`);
  }
  const r = await tx.query(`${SELECT('$1', '$2')} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY l.valid_to, l.number`, p);
  const all = r.rows.map(view);
  return f.state ? all.filter((l) => l.state === f.state) : all;
}
export async function getLicence(tx: Tx, id: string, scope?: readonly string[]): Promise<LicenceView> {
  const { today, days } = await clock(tx);
  const r = await tx.query(`${SELECT('$1', '$2')} WHERE l.id = $3`, [today, days, id]);
  if (!r.rows[0]) throw notFound('licence');
  const l = view(r.rows[0]);
  if (!inScope(scope, l.branchId)) throw notFound('licence');
  return l;
}

async function setCategories(tx: Tx, id: string, cats: string[]): Promise<void> {
  await tx.query(`DELETE FROM org.licence_category WHERE licence_id = $1`, [id]);
  for (const c of cats)
    await tx.query(`INSERT INTO org.licence_category (tenant_id, licence_id, category_code) VALUES (shared.current_tenant(), $1, $2)`, [id, c]);
}

export async function createLicence(tx: Tx, body: unknown, scope?: readonly string[]): Promise<LicenceView> {
  const input = parseLicence(body, 'create');
  assertInScope(scope, input.branchId!);
  const br = await tx.query(`SELECT 1 FROM org.branch WHERE id = $1`, [input.branchId]);
  if (!br.rowCount) throw notFound('branch');
  const id = uuidv7();
  await tx.query('SAVEPOINT lic_create');
  try {
    await tx.query(
      `INSERT INTO org.licence (tenant_id, id, branch_id, licence_type, number, issuing_authority, valid_from, valid_to, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, input.branchId, input.licenceType, input.number, input.issuingAuthority, input.validFrom, input.validTo, tx.ctx.actorId],
    );
    await tx.query('RELEASE SAVEPOINT lic_create');
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT lic_create');
    if ((e as { code?: string }).code === '23505')
      throw new DomainError('DUPLICATE', 'this licence number is already registered for the branch', { field: 'number' });
    throw e;
  }
  await setCategories(tx, id, input.categories!);
  await audit(tx, 'org.licence.create', 'org.licence', id, { branchId: input.branchId, type: input.licenceType });
  await emit(tx, 'org.licence', id, 'LicenceRegistered', { licenceId: id, branchId: input.branchId, licenceType: input.licenceType });
  return getLicence(tx, id);
}

export async function updateLicence(tx: Tx, id: string, body: unknown, expectedVersion: number, scope?: readonly string[]): Promise<LicenceView> {
  const patch = parseLicence(body, 'patch');
  const cur = await getLicence(tx, id, scope);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const from = patch.validFrom ?? cur.validFrom;
  const to = patch.validTo ?? cur.validTo;
  if (to <= from)
    throw new DomainError('VALIDATION_FAILED', 'validTo: must be after valid from', { errors: [{ field: 'validTo', message: 'must be after valid from' }] });
  const sets = ['version = version + 1', 'updated_at = now()'];
  const vals: unknown[] = [id];
  for (const [k, col] of [
    ['issuingAuthority', 'issuing_authority'],
    ['validFrom', 'valid_from'],
    ['validTo', 'valid_to'],
    ['status', 'status'],
  ] as const) {
    if (patch[k] !== undefined) {
      vals.push(patch[k]);
      sets.push(`${col} = $${vals.length}`);
    }
  }
  await tx.query(`UPDATE org.licence SET ${sets.join(', ')} WHERE id = $1`, vals);
  if (patch.categories) await setCategories(tx, id, patch.categories);
  await audit(tx, 'org.licence.update', 'org.licence', id, { fields: Object.keys(patch) });
  await emit(tx, 'org.licence', id, 'LicenceChanged', { licenceId: id, fields: Object.keys(patch) }, cur.version + 1);
  return getLicence(tx, id);
}

export interface SaleLicenceCheck {
  /** NONE = no licence record covers the category at the branch. */
  state: 'VALID' | 'EXPIRING' | 'EXPIRED' | 'NONE';
  /** Numbers to print on the invoice (only licences in force on the date). */
  licenceNumbers: string[];
  licenceIds: string[];
}
/**
 * Port for sales (UC-207): may `categoryCode` be sold at `branchId` on `onDate`? The CALLER decides whether the product is regulated; for a regulated category
 * both EXPIRED and NONE must block the sale. `onDate` is the document's business date (defaults to today).
 */
export async function checkLicenceForSale(tx: Tx, p: { branchId: string; categoryCode: string; onDate?: string }): Promise<SaleLicenceCheck> {
  const today = p.onDate ?? (await businessToday(tx));
  const days = await getSetting<number>(tx, 'licence.expiring_days');
  const r = await tx.query<{ id: string; number: string; in_force: boolean; expiring: boolean }>(
    `SELECT l.id, l.number, (l.valid_from <= $3::date AND l.valid_to >= $3::date) AS in_force, (l.valid_to - $3::date <= $4) AS expiring
       FROM org.licence l JOIN org.licence_category c ON c.licence_id = l.id
      WHERE l.branch_id = $1 AND c.category_code = $2 AND l.status = 'ACTIVE' ORDER BY l.valid_to DESC`,
    [p.branchId, p.categoryCode.toUpperCase(), today, days],
  );
  if (r.rows.length === 0) return { state: 'NONE', licenceNumbers: [], licenceIds: [] };
  const live = r.rows.filter((x) => x.in_force);
  if (live.length === 0) return { state: 'EXPIRED', licenceNumbers: [], licenceIds: [] };
  return { state: live.some((x) => !x.expiring) ? 'VALID' : 'EXPIRING', licenceNumbers: live.map((x) => x.number), licenceIds: live.map((x) => x.id) };
}

/**
 * Blocks the sale (LICENCE_INVALID) unless a licence is in force. The only way past an EXPIRED/NONE result is an explicit override by a Franchise Admin,
 * which requires the franchise policy `licence.allow_override`, the permission `org.licence.override` (checked by the caller via `canOverride`) and a reason.
 */
export async function assertLicenceAllowsSale(
  tx: Tx,
  p: { branchId: string; categoryCode: string; onDate?: string },
  override?: { canOverride: boolean; reason: string },
): Promise<SaleLicenceCheck> {
  const res = await checkLicenceForSale(tx, p);
  if (res.state === 'VALID' || res.state === 'EXPIRING') return res;
  const allowed = override && override.canOverride && (await getSetting<boolean>(tx, 'licence.allow_override')) && override.reason.trim().length >= 10;
  if (!allowed)
    throw new DomainError(
      'LICENCE_INVALID',
      `no valid licence for category ${p.categoryCode} at this branch (${res.state}) - add or renew it in Settings, under Licences`,
      {
        state: res.state,
        categoryCode: p.categoryCode,
      },
    );
  await audit(tx, 'org.licence.override', 'org.branch', p.branchId, { categoryCode: p.categoryCode, state: res.state, reason: override!.reason.trim() });
  return res;
}

/**
 * UC-037 renewal reminders: every ACTIVE licence that is Expiring or Expired and has not been reminded for this validity end date raises one outbox event
 * (`LicenceExpiring` / `LicenceExpired`, ids and dates only). Safe to run daily or repeatedly. Delivery to the admin is M14.
 */
export async function licenceRenewalSweep(tx: Tx, scope?: readonly string[]): Promise<{ raised: number; expiring: number; expired: number }> {
  const all = await listLicences(tx, scope ? { scope } : {});
  let expiring = 0;
  let expired = 0;
  for (const l of all) {
    if (l.recordStatus !== 'ACTIVE' || (l.state !== 'EXPIRING' && l.state !== 'EXPIRED')) continue;
    const r = await tx.query(
      `INSERT INTO org.licence_reminder (tenant_id, licence_id, valid_to, kind) VALUES (shared.current_tenant(), $1, $2::date, $3) ON CONFLICT DO NOTHING`,
      [l.id, l.validTo, l.state],
    );
    if (!r.rowCount) continue;
    await emit(tx, 'org.licence', l.id, l.state === 'EXPIRED' ? 'LicenceExpired' : 'LicenceExpiring', {
      licenceId: l.id,
      branchId: l.branchId,
      licenceType: l.licenceType,
      validTo: l.validTo,
      daysToExpiry: l.daysToExpiry,
    });
    if (l.state === 'EXPIRED') expired++;
    else expiring++;
  }
  if (expiring + expired > 0) await audit(tx, 'org.licence.reminders', 'org.licence', undefined, { expiring, expired });
  return { raised: expiring + expired, expiring, expired };
}
