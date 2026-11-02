import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { DomainError, UUID_RE, uuidv7, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { isObj, validationError } from '../domain/identity.ts';

// UC-398 device registration / revocation, UC-399 device-level permissions. The raw device key is returned ONCE at registration and only its SHA-256 is stored.
// A device authenticates requests with (X-Device-Id, X-Device-Key) in addition to the user token; REVOKED is final.

const PLATFORMS = ['WEB', 'ANDROID', 'IOS', 'POS_TERMINAL', 'DESKTOP'] as const;
const sha = (s: string): string => createHash('sha256').update(s).digest('hex');

export interface DeviceView {
  id: string;
  userId: string;
  name: string;
  platform: string;
  status: 'REGISTERED' | 'REVOKED';
  registeredAt: string;
  lastSeenAt: string | null;
  revokedAt: string | null;
  permissions: string[];
}
const COLS = `id, user_id, name, platform, status, registered_at, last_seen_at, revoked_at`;

async function views(tx: Tx, rows: Record<string, unknown>[]): Promise<DeviceView[]> {
  const ids = rows.map((r) => r.id as string);
  const perms = ids.length
    ? await tx.query<{ device_id: string; permission_code: string }>(
        `SELECT device_id, permission_code FROM identity.device_permission WHERE device_id = ANY($1::uuid[]) ORDER BY 2`,
        [ids],
      )
    : { rows: [] };
  return rows.map((r) => ({
    id: r.id as string,
    userId: r.user_id as string,
    name: r.name as string,
    platform: r.platform as string,
    status: r.status as DeviceView['status'],
    registeredAt: (r.registered_at as Date).toISOString(),
    lastSeenAt: r.last_seen_at ? (r.last_seen_at as Date).toISOString() : null,
    revokedAt: r.revoked_at ? (r.revoked_at as Date).toISOString() : null,
    permissions: perms.rows.filter((p) => p.device_id === r.id).map((p) => p.permission_code),
  }));
}

export async function registerDevice(tx: Tx, userId: string, body: unknown): Promise<{ device: DeviceView; deviceKey: string }> {
  if (!isObj(body)) throw validationError([{ field: 'body', message: 'must be a JSON object' }]);
  const errs = [];
  for (const k of Object.keys(body)) if (!['name', 'platform'].includes(k)) errs.push({ field: k, message: 'is not an accepted field' });
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (name.length < 2 || name.length > 80) errs.push({ field: 'name', message: 'must be 2-80 characters' });
  if (typeof body.platform !== 'string' || !(PLATFORMS as readonly string[]).includes(body.platform))
    errs.push({ field: 'platform', message: `must be one of ${PLATFORMS.join(', ')}` });
  if (errs.length) throw validationError(errs);
  const open = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM identity.device WHERE user_id = $1 AND status = 'REGISTERED'`, [userId]);
  if (Number(open.rows[0]!.n) >= 20) throw new DomainError('DEVICE_LIMIT_REACHED', 'too many registered devices; revoke one first'); // abuse bound, not a plan limit (limit.devices is enforced by the caller when licensed)
  const id = uuidv7();
  const key = randomBytes(32).toString('base64url');
  await tx.query(`INSERT INTO identity.device (tenant_id, id, user_id, name, platform, key_hash) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5)`, [
    id,
    userId,
    name,
    body.platform,
    sha(key),
  ]);
  await writeAudit(tx, { action: 'identity.device.register', targetType: 'identity.device', targetId: id, detail: { userId, platform: body.platform } });
  const d = (await listDevices(tx, { deviceId: id }))[0]!;
  return { device: d, deviceKey: key };
}

export async function listDevices(tx: Tx, f: { userId?: string; deviceId?: string }): Promise<DeviceView[]> {
  // A malformed id can match nothing; answering [] (-> 404 / empty list) instead of letting PostgreSQL raise a 500.
  if ((f.userId !== undefined && !UUID_RE.test(f.userId)) || (f.deviceId !== undefined && !UUID_RE.test(f.deviceId))) return [];
  const where: string[] = [];
  const p: unknown[] = [];
  if (f.userId) {
    p.push(f.userId);
    where.push(`user_id = $${p.length}`);
  }
  if (f.deviceId) {
    p.push(f.deviceId);
    where.push(`id = $${p.length}`);
  }
  const r = await tx.query(
    `SELECT ${COLS} FROM identity.device ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY registered_at DESC LIMIT 200`,
    p,
  );
  return views(tx, r.rows);
}

/** Owner or an authorised admin (the caller decides which) revokes; reason is mandatory and audited. Revocation is final and effective on the next request. */
export async function revokeDevice(tx: Tx, deviceId: string, reasonRaw: unknown): Promise<DeviceView> {
  if (!UUID_RE.test(deviceId)) throw new DomainError('NOT_FOUND', 'device not found');
  const reason = typeof reasonRaw === 'string' ? reasonRaw.trim() : '';
  if (reason.length < 5 || reason.length > 300) throw validationError([{ field: 'reason', message: 'is required: 5-300 characters' }]);
  const cur = await tx.query<{ status: string; user_id: string }>(`SELECT status, user_id FROM identity.device WHERE id = $1 FOR UPDATE`, [deviceId]);
  if (!cur.rows[0]) throw new DomainError('NOT_FOUND', 'device not found');
  if (cur.rows[0].status === 'REVOKED') return (await listDevices(tx, { deviceId }))[0]!; // idempotent
  await tx.query(`UPDATE identity.device SET status = 'REVOKED', revoked_at = now(), revoked_by = $2, revoke_reason = $3 WHERE id = $1`, [
    deviceId,
    tx.ctx.actorId,
    reason,
  ]);
  await writeAudit(tx, {
    action: 'identity.device.revoke',
    targetType: 'identity.device',
    targetId: deviceId,
    detail: { userId: cur.rows[0].user_id, reason },
  });
  await writeOutbox(tx, { aggregateType: 'Device', aggregateId: deviceId, eventType: 'DeviceRevoked', payload: { deviceId, userId: cur.rows[0].user_id } });
  return (await listDevices(tx, { deviceId }))[0]!;
}

/** UC-399: the allow-list can never exceed what the OWNER holds (a device is not a privilege escalation). An empty list = inherit the user's permissions. */
export async function setDevicePermissions(tx: Tx, deviceId: string, codes: unknown): Promise<DeviceView> {
  if (!UUID_RE.test(deviceId)) throw new DomainError('NOT_FOUND', 'device not found');
  if (!Array.isArray(codes) || codes.length > 100 || !codes.every((c) => typeof c === 'string' && /^[a-z]+(\.[a-z_]+){1,3}$/.test(c)))
    throw validationError([{ field: 'permissions', message: 'must be a list of permission codes' }]);
  const dev = await tx.query<{ user_id: string; status: string }>(`SELECT user_id, status FROM identity.device WHERE id = $1 FOR UPDATE`, [deviceId]);
  if (!dev.rows[0]) throw new DomainError('NOT_FOUND', 'device not found');
  if (dev.rows[0].status !== 'REGISTERED') throw new DomainError('INVALID_TRANSITION', 'a revoked device cannot be changed');
  const owner = await tx.query<{ permission_code: string }>(
    `SELECT DISTINCT rp.permission_code FROM identity.user_role ur JOIN identity.role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_id = ur.role_id WHERE ur.user_id = $1`,
    [dev.rows[0].user_id],
  );
  const held = new Set(owner.rows.map((r) => r.permission_code));
  const over = (codes as string[]).filter((c) => !held.has(c));
  if (over.length) throw new DomainError('FORBIDDEN', 'a device cannot hold permissions its owner does not have', { permissions: over });
  await tx.query(`DELETE FROM identity.device_permission WHERE device_id = $1`, [deviceId]);
  for (const c of new Set(codes as string[]))
    await tx.query(`INSERT INTO identity.device_permission (tenant_id, device_id, permission_code) VALUES (shared.current_tenant(), $1, $2)`, [deviceId, c]);
  await writeAudit(tx, {
    action: 'identity.device.permissions',
    targetType: 'identity.device',
    targetId: deviceId,
    detail: { count: new Set(codes as string[]).size },
  });
  return (await listDevices(tx, { deviceId }))[0]!;
}

export type DeviceCheck = { ok: true; permissions: string[] | null } | { ok: false; reason: 'UNKNOWN' | 'REVOKED' | 'KEY_MISMATCH' | 'NOT_OWNER' };

/** Request-time check. Constant-time key comparison; `last_seen_at` is touched at most every 5 minutes. permissions=null means "inherit the user's". */
export async function verifyDevice(tx: Tx, userId: string, deviceId: string, key: string): Promise<DeviceCheck> {
  if (!UUID_RE.test(deviceId)) return { ok: false, reason: 'UNKNOWN' };
  const r = await tx.query<{ user_id: string; status: string; key_hash: string; stale: boolean }>(
    `SELECT user_id, status, key_hash, (last_seen_at IS NULL OR last_seen_at < now() - interval '5 minutes') AS stale FROM identity.device WHERE id = $1`,
    [deviceId],
  );
  const d = r.rows[0];
  if (!d) return { ok: false, reason: 'UNKNOWN' };
  const a = Buffer.from(sha(key), 'hex');
  const b = Buffer.from(d.key_hash, 'hex');
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, reason: 'KEY_MISMATCH' };
  if (d.user_id !== userId) return { ok: false, reason: 'NOT_OWNER' };
  if (d.status !== 'REGISTERED') return { ok: false, reason: 'REVOKED' };
  if (d.stale) await tx.query(`UPDATE identity.device SET last_seen_at = now() WHERE id = $1`, [deviceId]);
  const p = await tx.query<{ permission_code: string }>(`SELECT permission_code FROM identity.device_permission WHERE device_id = $1`, [deviceId]);
  return { ok: true, permissions: p.rows.length ? p.rows.map((x) => x.permission_code) : null };
}
