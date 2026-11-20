import { DomainError, UUID_RE, requestHash as hashOf, withPlatform } from '#kernel';
import type { PlatformContext, PlatformTx, Pool } from '#kernel';
import { assertTransition, parsePatchFranchise, validationError } from '../domain/franchise.ts';
import type { FranchisePatch, FranchiseStatus } from '../domain/franchise.ts';
import { emitTenantEvent, platformIdempotent, writePlatformAudit } from './infra.ts';

// UC-007 edit profile, UC-008 suspend / reactivate. All commands: platform scope, idempotent, audited in the same transaction, optimistic where specified.

export interface Idem {
  key: string;
  requestHash: string;
}

const short = (v: string | null): string | null => (v === null ? null : hashOf(v).slice(0, 12));

interface Row {
  id: string;
  version: number;
  status: FranchiseStatus;
  name: string;
  legal_name: string | null;
  business_type: string | null;
  address: string | null;
  city: string | null;
  state_code: string | null;
  gstin: string | null;
  fn: string | null;
  mobile: string | null;
  email: string | null;
}

async function lockFranchise(tx: PlatformTx, id: string): Promise<Row> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'franchise not found');
  const r = await tx.query<Row>(
    `SELECT t.id, t.version, t.status, t.name, t.legal_name, t.business_type, t.address, t.city, t.state_code, t.gstin,
            c.full_name AS fn, c.mobile, c.email
       FROM platform.tenant t LEFT JOIN platform.franchise_contact c ON c.tenant_id = t.id AND c.kind = 'PRIMARY_ADMIN'
      WHERE t.id = $1 FOR UPDATE OF t`,
    [id],
  );
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'franchise not found');
  return r.rows[0];
}

export interface UpdateResult {
  id: string;
  version: number;
  changed: string[];
  warnings: string[];
}

/** `expectedVersion` is mandatory (If-Match / body): a stale screen can never overwrite a newer edit (UC-007 §7, STALE_VERSION -> 409). */
export function parseExpectedVersion(raw: unknown): number {
  const s = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.replace(/^W\//, '').replace(/"/g, '').trim() : '';
  if (!/^[1-9][0-9]{0,9}$/.test(s))
    throw validationError([{ field: 'expectedVersion', message: 'is required: the franchise version you last read (If-Match header or body field)' }]);
  return Number(s);
}

export async function updateFranchise(
  pool: Pool,
  ctx: PlatformContext,
  idem: Idem,
  id: string,
  body: unknown,
  expectedVersion: number,
): Promise<{ replayed: boolean; result: UpdateResult }> {
  return withPlatform(pool, ctx, (tx) =>
    platformIdempotent<UpdateResult>(tx, 'platform.franchise.update', idem.key, idem.requestHash, async () => {
      const cur = await lockFranchise(tx, id);
      if (cur.status === 'TERMINATED') throw new DomainError('INVALID_TRANSITION', 'a terminated franchise cannot be edited');
      if (cur.version !== expectedVersion)
        throw new DomainError('STALE_VERSION', 'the franchise was changed by someone else; reload and retry', { currentVersion: cur.version });
      const patch: FranchisePatch = parsePatchFranchise(body, { stateCode: cur.state_code, gstin: cur.gstin });
      const diff: Record<string, { old: unknown; new: unknown }> = {};
      const set: string[] = [];
      const params: unknown[] = [id];
      const apply = (col: string, field: string, oldV: string | null, newV: string | null | undefined, sensitive = false) => {
        if (newV === undefined || newV === oldV) return;
        params.push(newV);
        set.push(`${col} = $${params.length}`);
        diff[field] = sensitive ? { old: short(oldV), new: short(newV) } : { old: oldV, new: newV };
      };
      apply('legal_name', 'legalName', cur.legal_name, patch.legalName);
      apply('name', 'displayName', cur.name, patch.displayName);
      apply('business_type', 'businessType', cur.business_type, patch.businessType);
      apply('address', 'address', cur.address, patch.address);
      apply('city', 'city', cur.city, patch.city);
      apply('state_code', 'stateCode', cur.state_code, patch.stateCode);
      apply('gstin', 'gstin', cur.gstin, patch.gstin);

      const cset: string[] = [];
      const cparams: unknown[] = [id];
      const capply = (col: string, field: string, oldV: string | null, newV: string | undefined) => {
        if (newV === undefined || newV === oldV) return;
        cparams.push(newV);
        cset.push(`${col} = $${cparams.length}`);
        diff[`contact.${field}`] = { old: short(oldV), new: short(newV) }; // contact data is PII: audit keeps a hash prefix, never the value
      };
      capply('full_name', 'fullName', cur.fn, patch.contact?.fullName);
      capply('mobile', 'mobile', cur.mobile, patch.contact?.mobile);
      capply('email', 'email', cur.email, patch.contact?.email);

      const changed = Object.keys(diff);
      if (changed.length === 0) return { id, version: cur.version, changed, warnings: [] };

      if (set.length) {
        await tx.query(`UPDATE platform.tenant SET ${set.join(', ')}, version = version + 1 WHERE id = $1`, params);
      } else {
        await tx.query(`UPDATE platform.tenant SET version = version + 1 WHERE id = $1`, [id]);
      }
      if (cset.length)
        await tx.query(`UPDATE platform.franchise_contact SET ${cset.join(', ')}, updated_at = now() WHERE tenant_id = $1 AND kind = 'PRIMARY_ADMIN'`, cparams);
      const version = cur.version + 1;
      await writePlatformAudit(tx, {
        action: 'platform.franchise.update',
        tenantId: id,
        targetType: 'platform.tenant',
        targetId: id,
        detail: { fromVersion: cur.version, toVersion: version, diff },
      });
      const warnings: string[] = [];
      if (diff.stateCode)
        warnings.push('stateCode changed: documents already issued keep their original state; review invoicing and tax setup for this franchise');
      return { id, version, changed, warnings };
    }),
  );
}

export interface LifecycleResult {
  id: string;
  status: FranchiseStatus;
  version: number;
}

function parseReason(body: unknown): string {
  const reason = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>).reason : undefined;
  const s = typeof reason === 'string' ? reason.trim() : '';
  if (s.length < 10 || s.length > 500) throw validationError([{ field: 'reason', message: 'is required: 10-500 characters' }]);
  return s;
}

async function transition(
  pool: Pool,
  ctx: PlatformContext,
  idem: Idem,
  scope: string,
  id: string,
  body: unknown,
  to: 'SUSPENDED' | 'ACTIVE',
  event: string,
): Promise<{ replayed: boolean; result: LifecycleResult }> {
  const reason = parseReason(body);
  return withPlatform(pool, ctx, (tx) =>
    platformIdempotent<LifecycleResult>(tx, scope, idem.key, idem.requestHash, async () => {
      const cur = await lockFranchise(tx, id);
      assertTransition(cur.status, to); // INVALID_TRANSITION: only ACTIVE can be suspended, only SUSPENDED can be reactivated (a DRAFT is never "reactivated")
      const version = cur.version + 1;
      await tx.query(
        `UPDATE platform.tenant SET status = $2, status_reason = $3, status_changed_at = now(), status_changed_by = $4, version = $5 WHERE id = $1`,
        [id, to, reason, ctx.actorId, version],
      );
      await writePlatformAudit(tx, {
        action: to === 'SUSPENDED' ? 'platform.franchise.suspend' : 'platform.franchise.reactivate',
        tenantId: id,
        targetType: 'platform.tenant',
        targetId: id,
        detail: { from: cur.status, to, reason, version },
      });
      await emitTenantEvent(tx, id, {
        aggregateType: 'Franchise',
        aggregateId: id,
        aggregateVersion: version,
        eventType: event,
        payload: { tenantId: id, status: to },
      });
      return { id, status: to, version };
    }),
  );
}

/** ACTIVE -> SUSPENDED (data is never deleted). The request gate rejects the franchise's API calls from then on (FRANCHISE_SUSPENDED). */
export const suspendFranchise = (pool: Pool, ctx: PlatformContext, idem: Idem, id: string, body: unknown) =>
  transition(pool, ctx, idem, 'platform.franchise.suspend', id, body, 'SUSPENDED', 'FranchiseSuspended');

/** SUSPENDED -> ACTIVE. Sessions revoked by the suspension are NOT restored (UC-008 §3): users sign in again. */
export const reactivateFranchise = (pool: Pool, ctx: PlatformContext, idem: Idem, id: string, body: unknown) =>
  transition(pool, ctx, idem, 'platform.franchise.reactivate', id, body, 'ACTIVE', 'FranchiseReactivated');
