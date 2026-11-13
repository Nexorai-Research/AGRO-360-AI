// Offline sync (UC-274, 391-396, 408, 409, 410): the server side of the device protocol. A device sends operations; each is applied once through the owning module's own command, which the API
// layer passes in as an OpApplier (this module imports no other module). Whatever cannot be applied is kept as a conflict for a person.
import { DomainError, mapDbError, requestHash, writeAudit } from '#kernel';
import type { PlatformTx, Tx } from '#kernel';
import { DEVICE_ID, classify, compareVersions, opProblem, tooOld, validVersion } from '../domain/sync.ts';
import type { ConflictPolicy, OpStatus } from '../domain/sync.ts';
import { checkGrant, makeGrant, makeManifest, permissionsHash } from '../domain/signing.ts';
import type { SigningKeys } from '../domain/signing.ts';
import { assertId, bad, int, iso, notFound, obj, optText } from './common.ts';

export interface OpApplier {
  kind: string;
  /** The permission the person who sent it must hold. */
  permission: string;
  /** What to do when the owning module refuses: a person decides (money and stock always), or the server's data wins and the operation is dropped with a note. */
  onConflict: 'MANUAL_REVIEW' | 'SERVER_WINS';
  apply(tx: Tx, payload: Record<string, unknown>, op: { clientOpId: string }): Promise<unknown>;
}
export type ApplierSet = ReadonlyMap<string, OpApplier>;
export const applierSet = (list: readonly OpApplier[]): ApplierSet => new Map(list.map((a) => [a.kind, a]));

// ---- settings ----------------------------------------------------------------------------------------------------------------------------------------------------------
export interface SyncSettings {
  minAppVersion: string;
  offlineGraceHours: number;
  maxBatch: number;
  version: number;
  isDefault: boolean;
}
export async function getSyncSettings(tx: Tx): Promise<SyncSettings> {
  const r = (
    await tx.query<{ min_app_version: string; offline_grace_hours: number; max_batch: number; version: number }>(`SELECT * FROM integration.sync_setting`)
  ).rows[0];
  return r
    ? { minAppVersion: r.min_app_version, offlineGraceHours: r.offline_grace_hours, maxBatch: r.max_batch, version: r.version, isDefault: false }
    : { minAppVersion: '0.0.0', offlineGraceHours: 72, maxBatch: 100, version: 1, isDefault: true };
}
export async function putSyncSettings(tx: Tx, body: unknown, expectedVersion: number): Promise<SyncSettings> {
  const b = obj(body);
  const cur = await getSyncSettings(tx);
  if (cur.version !== expectedVersion) throw new DomainError('STALE_VERSION', 'the sync settings changed; reload and try again');
  const min = b.minAppVersion === undefined ? cur.minAppVersion : b.minAppVersion;
  if (!validVersion(min)) throw bad('minAppVersion', 'must look like 1.4.0');
  const grace = b.offlineGraceHours === undefined ? cur.offlineGraceHours : int(b.offlineGraceHours, 'offlineGraceHours', 1, 720);
  const batch = b.maxBatch === undefined ? cur.maxBatch : int(b.maxBatch, 'maxBatch', 1, 500);
  await tx.query(
    `INSERT INTO integration.sync_setting (tenant_id, min_app_version, offline_grace_hours, max_batch, updated_by, version) VALUES (shared.current_tenant(), $1, $2, $3, $4, 2)
     ON CONFLICT (tenant_id) DO UPDATE SET min_app_version = $1, offline_grace_hours = $2, max_batch = $3, version = integration.sync_setting.version + 1, updated_by = $4, updated_at = now()`,
    [min, grace, batch, tx.ctx.actorId],
  );
  await writeAudit(tx, {
    action: 'integration.sync.settings',
    targetType: 'sync_setting',
    detail: { minAppVersion: min, offlineGraceHours: grace, maxBatch: batch },
  });
  return getSyncSettings(tx);
}

/** UC-408: the server refuses an app older than the franchise minimum with a clear code, before it touches any data. */
export async function assertCompatible(tx: Tx, appVersion: string | undefined): Promise<SyncSettings> {
  const s = await getSyncSettings(tx);
  if (tooOld(appVersion, s.minAppVersion))
    throw new DomainError('UPGRADE_REQUIRED', `this app version is no longer supported; update to ${s.minAppVersion} or newer`, {
      minAppVersion: s.minAppVersion,
      appVersion: appVersion ?? null,
    });
  return s;
}

// ---- push --------------------------------------------------------------------------------------------------------------------------------------------------------------
export interface PushResult {
  clientOpId: string;
  status: OpStatus;
  replayed: boolean;
  result?: unknown;
  error?: { code: string; message: string };
  conflictId?: string;
}
export interface PushActor {
  userId: string | null;
  permissions: readonly string[];
}

async function touchDevice(tx: Tx, deviceId: string, b: Record<string, unknown>, actor: PushActor, push: boolean): Promise<void> {
  const pending = b.pending ? obj(b.pending) : {};
  const count = typeof pending.count === 'number' && Number.isInteger(pending.count) && pending.count >= 0 ? pending.count : 0;
  const oldest = typeof pending.oldestAt === 'string' && !Number.isNaN(Date.parse(pending.oldestAt)) ? new Date(pending.oldestAt) : null;
  await tx.query(
    `INSERT INTO integration.sync_device (tenant_id, device_id, user_id, platform, app_version, last_push_at, pending_reported, oldest_pending_at)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, CASE WHEN $5 THEN now() END, $6, $7)
     ON CONFLICT (tenant_id, device_id) DO UPDATE SET user_id = $2, platform = coalesce($3, integration.sync_device.platform), app_version = coalesce($4, integration.sync_device.app_version),
       last_seen_at = now(), last_push_at = CASE WHEN $5 THEN now() ELSE integration.sync_device.last_push_at END, pending_reported = $6, oldest_pending_at = $7`,
    [
      deviceId,
      actor.userId,
      typeof b.platform === 'string' ? b.platform.slice(0, 20) : null,
      typeof b.appVersion === 'string' ? b.appVersion : null,
      push,
      count,
      oldest,
    ],
  );
}

async function applyInSavepoint(
  tx: Tx,
  a: OpApplier,
  payload: Record<string, unknown>,
  clientOpId: string,
): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string }> {
  await tx.query('SAVEPOINT sync_op');
  try {
    const result = await a.apply(tx, payload, { clientOpId });
    await tx.query('RELEASE SAVEPOINT sync_op');
    return { ok: true, result: result ?? null };
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT sync_op');
    const m = mapDbError(e);
    if (m instanceof DomainError) return { ok: false, code: m.code, message: m.message.replace(/^[A-Z_]+: /, '').slice(0, 500) };
    return { ok: false, code: 'UNEXPECTED', message: (e instanceof Error ? e.message : String(e)).slice(0, 500) };
  }
}

async function recordFailure(
  tx: Tx,
  opId: string,
  kind: string,
  a: OpApplier | undefined,
  code: string,
  message: string,
): Promise<{ status: OpStatus; conflictId?: string }> {
  const c = classify(code);
  const serverWins = c.status === 'CONFLICT' && a?.onConflict === 'SERVER_WINS';
  const status: OpStatus = serverWins ? 'DISCARDED' : c.status;
  await tx.query(`UPDATE integration.sync_op SET status = $2, error_code = $3, error_message = $4, applied_at = NULL WHERE id = $1`, [
    opId,
    status,
    code,
    message,
  ]);
  if (status !== 'CONFLICT') return { status };
  const policy: ConflictPolicy = c.policy;
  const id = (
    await tx.query<{ id: string }>(
      `INSERT INTO integration.sync_conflict (tenant_id, id, op_id, kind, code, policy, detail) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5::jsonb)
       ON CONFLICT (tenant_id, op_id) WHERE status = 'OPEN' DO UPDATE SET code = $3, detail = $5::jsonb RETURNING id`,
      [opId, kind, code, policy, JSON.stringify({ message })],
    )
  ).rows[0]!.id;
  return { status, conflictId: id };
}

/**
 * Applies a device's operations in the order it sent them. Each runs in its own savepoint: one that fails does not undo the ones that worked. An operation id seen before is not applied again
 * (the stored answer comes back), and the same id with different contents is refused.
 */
export async function pushOps(
  tx: Tx,
  body: unknown,
  appliers: ApplierSet,
  actor: PushActor,
): Promise<{ results: PushResult[]; serverTime: string; settings: SyncSettings }> {
  const b = obj(body);
  if (typeof b.deviceId !== 'string' || !DEVICE_ID.test(b.deviceId)) throw bad('deviceId', 'must be 8-64 characters of letters, digits and . _ : -');
  const settings = await assertCompatible(tx, typeof b.appVersion === 'string' ? b.appVersion : undefined);
  if (!Array.isArray(b.ops) || b.ops.length === 0) throw bad('ops', 'send at least one operation');
  if (b.ops.length > settings.maxBatch) throw bad('ops', `at most ${settings.maxBatch} operations in one push`);
  await touchDevice(tx, b.deviceId, b, actor, true);
  const sorted = [...b.ops].sort((x, y) => (Number((x as { seq?: unknown })?.seq) || 0) - (Number((y as { seq?: unknown })?.seq) || 0));
  const results: PushResult[] = [];
  for (const raw of sorted) {
    const problem = opProblem(raw);
    const o = raw as { clientOpId: string; seq: number; kind: string; payload: Record<string, unknown>; createdAt: string };
    if (problem) {
      results.push({
        clientOpId: typeof (raw as { clientOpId?: unknown } | null)?.clientOpId === 'string' ? o.clientOpId : '',
        status: 'REJECTED',
        replayed: false,
        error: { code: 'VALIDATION_FAILED', message: problem },
      });
      continue;
    }
    const hash = requestHash({ kind: o.kind, payload: o.payload });
    const seen = (
      await tx.query<{ id: string; status: OpStatus; payload_hash: string; result: unknown; error_code: string | null; error_message: string | null }>(
        `SELECT id, status, payload_hash, result, error_code, error_message FROM integration.sync_op WHERE device_id = $1 AND client_op_id = $2`,
        [b.deviceId, o.clientOpId],
      )
    ).rows[0];
    if (seen) {
      if (seen.payload_hash !== hash) {
        results.push({
          clientOpId: o.clientOpId,
          status: 'REJECTED',
          replayed: true,
          error: { code: 'OP_ID_REUSED', message: 'this operation id was used for different contents' },
        });
        continue;
      }
      const conflict =
        seen.status === 'CONFLICT'
          ? (await tx.query<{ id: string }>(`SELECT id FROM integration.sync_conflict WHERE op_id = $1 AND status = 'OPEN'`, [seen.id])).rows[0]
          : undefined;
      results.push({
        clientOpId: o.clientOpId,
        status: seen.status,
        replayed: true,
        ...(seen.result !== null ? { result: seen.result } : {}),
        ...(seen.error_code ? { error: { code: seen.error_code, message: seen.error_message ?? '' } } : {}),
        ...(conflict ? { conflictId: conflict.id } : {}),
      });
      continue;
    }
    const opId = (
      await tx.query<{ id: string }>(
        `INSERT INTO integration.sync_op (tenant_id, id, device_id, client_op_id, seq, kind, payload, payload_hash, client_created_at, status, received_by)
         VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5::jsonb, $6, $7, 'REJECTED', $8) RETURNING id`,
        [b.deviceId, o.clientOpId, o.seq, o.kind, JSON.stringify(o.payload), hash, new Date(o.createdAt), actor.userId],
      )
    ).rows[0]!.id;
    const a = appliers.get(o.kind);
    if (!a) {
      await recordFailure(tx, opId, o.kind, undefined, 'UNKNOWN_KIND', `this server does not know operations of kind ${o.kind}`);
      results.push({ clientOpId: o.clientOpId, status: 'REJECTED', replayed: false, error: { code: 'UNKNOWN_KIND', message: `unknown kind ${o.kind}` } });
      continue;
    }
    if (!actor.permissions.includes(a.permission)) {
      await recordFailure(tx, opId, o.kind, a, 'FORBIDDEN', `needs ${a.permission}`);
      results.push({ clientOpId: o.clientOpId, status: 'REJECTED', replayed: false, error: { code: 'FORBIDDEN', message: `needs ${a.permission}` } });
      continue;
    }
    const r = await applyInSavepoint(tx, a, o.payload, o.clientOpId);
    if (r.ok) {
      await tx.query(
        `UPDATE integration.sync_op SET status = 'APPLIED', result = $2::jsonb, error_code = NULL, error_message = NULL, applied_at = now() WHERE id = $1`,
        [opId, JSON.stringify(r.result)],
      );
      results.push({ clientOpId: o.clientOpId, status: 'APPLIED', replayed: false, result: r.result });
    } else {
      const f = await recordFailure(tx, opId, o.kind, a, r.code, r.message);
      results.push({
        clientOpId: o.clientOpId,
        status: f.status,
        replayed: false,
        error: { code: r.code, message: r.message },
        ...(f.conflictId ? { conflictId: f.conflictId } : {}),
      });
    }
  }
  return { results, serverTime: new Date().toISOString(), settings };
}

/** The device asks about operations it is not sure of (after a crash, say): the stored answers, without applying anything. */
export async function opStatuses(tx: Tx, deviceId: string, clientOpIds: readonly string[]): Promise<PushResult[]> {
  if (!DEVICE_ID.test(deviceId)) throw bad('deviceId', 'is not valid');
  const ids = clientOpIds.slice(0, 500);
  const rows = (
    await tx.query<{ client_op_id: string; status: OpStatus; result: unknown; error_code: string | null; error_message: string | null }>(
      `SELECT client_op_id, status, result, error_code, error_message FROM integration.sync_op WHERE device_id = $1 AND client_op_id = ANY($2::text[])`,
      [deviceId, ids],
    )
  ).rows;
  return rows.map((r) => ({
    clientOpId: r.client_op_id,
    status: r.status,
    replayed: true,
    ...(r.result !== null ? { result: r.result } : {}),
    ...(r.error_code ? { error: { code: r.error_code, message: r.error_message ?? '' } } : {}),
  }));
}

export async function markPulled(tx: Tx, deviceId: string, actor: PushActor): Promise<void> {
  if (!DEVICE_ID.test(deviceId)) throw bad('deviceId', 'is not valid');
  await tx.query(
    `INSERT INTO integration.sync_device (tenant_id, device_id, user_id, last_pull_at) VALUES (shared.current_tenant(), $1, $2, now())
     ON CONFLICT (tenant_id, device_id) DO UPDATE SET last_seen_at = now(), last_pull_at = now(), user_id = $2`,
    [deviceId, actor.userId],
  );
}

// ---- conflicts (UC-395, UC-409) -----------------------------------------------------------------------------------------------------------------------------------------
export interface ConflictView {
  id: string;
  opId: string;
  deviceId: string;
  clientOpId: string;
  kind: string;
  code: string;
  policy: string;
  message: string | null;
  status: 'OPEN' | 'RESOLVED';
  resolution: string | null;
  note: string | null;
  createdAt: string | null;
  resolvedAt: string | null;
  payload?: unknown;
}
const CCOLS = `c.id, c.op_id, o.device_id, o.client_op_id, c.kind, c.code, c.policy, c.detail, c.status, c.resolution, c.note, c.created_at, c.resolved_at`;
const cview = (r: Record<string, unknown>, withPayload: boolean, payload?: unknown): ConflictView => ({
  id: r.id as string,
  opId: r.op_id as string,
  deviceId: r.device_id as string,
  clientOpId: r.client_op_id as string,
  kind: r.kind as string,
  code: r.code as string,
  policy: r.policy as string,
  message: ((r.detail as { message?: string } | null)?.message ?? null) as string | null,
  status: r.status as 'OPEN' | 'RESOLVED',
  resolution: (r.resolution as string | null) ?? null,
  note: (r.note as string | null) ?? null,
  createdAt: iso(r.created_at),
  resolvedAt: iso(r.resolved_at),
  ...(withPayload ? { payload } : {}),
});
export async function listConflicts(tx: Tx, f: { status?: string; deviceId?: string; limit?: number }): Promise<ConflictView[]> {
  if (f.status && !['OPEN', 'RESOLVED'].includes(f.status)) throw bad('status', 'must be OPEN or RESOLVED');
  const r = await tx.query(
    `SELECT ${CCOLS} FROM integration.sync_conflict c JOIN integration.sync_op o ON o.tenant_id = c.tenant_id AND o.id = c.op_id
      WHERE ($1::text IS NULL OR c.status = $1) AND ($2::text IS NULL OR o.device_id = $2) ORDER BY c.created_at DESC, c.id LIMIT $3`,
    [f.status ?? null, f.deviceId ?? null, Math.min(Math.max(f.limit ?? 50, 1), 200)],
  );
  return r.rows.map((x) => cview(x, false));
}
export async function getConflict(tx: Tx, id: string): Promise<ConflictView> {
  assertId(id, 'conflict');
  const r = (
    await tx.query(
      `SELECT ${CCOLS}, o.payload FROM integration.sync_conflict c JOIN integration.sync_op o ON o.tenant_id = c.tenant_id AND o.id = c.op_id WHERE c.id = $1`,
      [id],
    )
  ).rows[0];
  if (!r) throw notFound('conflict');
  return cview(r, true, r.payload);
}

/** Retry applies the operation again now, as the person who resolves it (the sale is dated and numbered now; the original time is kept on the operation). Discard drops it, with a reason. */
export async function resolveConflict(
  tx: Tx,
  id: string,
  action: 'retry' | 'discard',
  body: unknown,
  appliers: ApplierSet,
  actor: PushActor,
): Promise<{ conflict: ConflictView; applied: boolean }> {
  assertId(id, 'conflict');
  const note = optText(obj(body).note, 'note', 500);
  const row = (
    await tx.query<{ op_id: string; kind: string; status: string; payload: Record<string, unknown>; client_op_id: string }>(
      `SELECT c.op_id, c.kind, c.status, o.payload, o.client_op_id FROM integration.sync_conflict c JOIN integration.sync_op o ON o.tenant_id = c.tenant_id AND o.id = c.op_id WHERE c.id = $1 FOR UPDATE OF c`,
      [id],
    )
  ).rows[0];
  if (!row) throw notFound('conflict');
  if (row.status !== 'OPEN') throw new DomainError('INVALID_TRANSITION', 'the conflict is already resolved');
  if (action === 'discard') {
    if (!note || note.length < 5) throw bad('note', 'say why the operation is dropped (at least 5 characters)');
    await tx.query(`UPDATE integration.sync_op SET status = 'DISCARDED' WHERE id = $1`, [row.op_id]);
    await tx.query(
      `UPDATE integration.sync_conflict SET status = 'RESOLVED', resolution = 'DISCARDED', resolved_by = $2, resolved_at = now(), note = $3 WHERE id = $1`,
      [id, tx.ctx.actorId, note],
    );
    await writeAudit(tx, { action: 'integration.sync.discard', targetType: 'sync_conflict', targetId: id, detail: { kind: row.kind, note } });
    return { conflict: await getConflict(tx, id), applied: false };
  }
  const a = appliers.get(row.kind);
  if (!a) throw new DomainError('UNKNOWN_KIND', `this server does not know operations of kind ${row.kind}`);
  if (!actor.permissions.includes(a.permission)) throw new DomainError('FORBIDDEN', `retrying needs ${a.permission}`);
  const r = await applyInSavepoint(tx, a, row.payload, row.client_op_id);
  if (!r.ok) {
    await tx.query(`UPDATE integration.sync_op SET error_code = $2, error_message = $3 WHERE id = $1`, [row.op_id, r.code, r.message]);
    await tx.query(`UPDATE integration.sync_conflict SET code = $2, detail = $3::jsonb WHERE id = $1`, [id, r.code, JSON.stringify({ message: r.message })]);
    return { conflict: await getConflict(tx, id), applied: false };
  }
  await tx.query(
    `UPDATE integration.sync_op SET status = 'APPLIED', result = $2::jsonb, error_code = NULL, error_message = NULL, applied_at = now() WHERE id = $1`,
    [row.op_id, JSON.stringify(r.result)],
  );
  await tx.query(
    `UPDATE integration.sync_conflict SET status = 'RESOLVED', resolution = 'RETRIED', resolved_by = $2, resolved_at = now(), note = $3 WHERE id = $1`,
    [id, tx.ctx.actorId, note],
  );
  await writeAudit(tx, { action: 'integration.sync.retry', targetType: 'sync_conflict', targetId: id, detail: { kind: row.kind } });
  return { conflict: await getConflict(tx, id), applied: true };
}

/** Operations that were rejected for good, listed for the person who supports the device (UC-409): they are never retried by the server. */
export async function listFailedOps(tx: Tx, f: { deviceId?: string; limit?: number }) {
  const r = await tx.query(
    `SELECT id, device_id, client_op_id, seq, kind, status, error_code, error_message, received_at FROM integration.sync_op
      WHERE status = 'REJECTED' AND ($1::text IS NULL OR device_id = $1) ORDER BY received_at DESC LIMIT $2`,
    [f.deviceId ?? null, Math.min(Math.max(f.limit ?? 50, 1), 200)],
  );
  return r.rows.map((x) => ({
    id: x.id as string,
    deviceId: x.device_id as string,
    clientOpId: x.client_op_id as string,
    seq: Number(x.seq),
    kind: x.kind as string,
    code: x.error_code as string | null,
    message: x.error_message as string | null,
    receivedAt: iso(x.received_at),
  }));
}

// ---- sync health (UC-396) -----------------------------------------------------------------------------------------------------------------------------------------------
export interface DeviceHealth {
  deviceId: string;
  platform: string | null;
  appVersion: string | null;
  lastSeenAt: string | null;
  lastPushAt: string | null;
  lastPullAt: string | null;
  pendingReported: number;
  oldestPendingHours: number | null;
  openConflicts: number;
  state: 'OK' | 'BEHIND' | 'SILENT' | 'CONFLICTS' | 'OUTDATED';
}
export async function syncHealth(
  tx: Tx,
): Promise<{ devices: DeviceHealth[]; totals: { devices: number; attention: number; openConflicts: number; rejected7d: number; applied24h: number } }> {
  const s = await getSyncSettings(tx);
  const rows = (
    await tx.query<{
      device_id: string;
      platform: string | null;
      app_version: string | null;
      last_seen_at: Date;
      last_push_at: Date | null;
      last_pull_at: Date | null;
      pending_reported: number;
      oldest_pending_at: Date | null;
      conflicts: string;
    }>(
      `SELECT d.*, (SELECT count(*) FROM integration.sync_conflict c JOIN integration.sync_op o ON o.tenant_id = c.tenant_id AND o.id = c.op_id WHERE o.device_id = d.device_id AND c.status = 'OPEN') AS conflicts
         FROM integration.sync_device d ORDER BY d.last_seen_at DESC LIMIT 500`,
    )
  ).rows;
  const now = Date.now();
  const devices: DeviceHealth[] = rows.map((d) => {
    const oldestH = d.oldest_pending_at ? (now - d.oldest_pending_at.getTime()) / 3_600_000 : null;
    const conflicts = Number(d.conflicts);
    const silentH = (now - d.last_seen_at.getTime()) / 3_600_000;
    const state: DeviceHealth['state'] =
      d.app_version && tooOld(d.app_version, s.minAppVersion)
        ? 'OUTDATED'
        : conflicts > 0
          ? 'CONFLICTS'
          : d.pending_reported > 0 && silentH > 24
            ? 'SILENT'
            : d.pending_reported > 0 && oldestH !== null && oldestH > 6
              ? 'BEHIND'
              : 'OK';
    return {
      deviceId: d.device_id,
      platform: d.platform,
      appVersion: d.app_version,
      lastSeenAt: iso(d.last_seen_at),
      lastPushAt: iso(d.last_push_at),
      lastPullAt: iso(d.last_pull_at),
      pendingReported: d.pending_reported,
      oldestPendingHours: oldestH === null ? null : Math.round(oldestH * 10) / 10,
      openConflicts: conflicts,
      state,
    };
  });
  const t = (
    await tx.query<{ open: string; rej: string; app: string }>(
      `SELECT (SELECT count(*) FROM integration.sync_conflict WHERE status = 'OPEN') AS open,
              (SELECT count(*) FROM integration.sync_op WHERE status = 'REJECTED' AND received_at > now() - interval '7 days') AS rej,
              (SELECT count(*) FROM integration.sync_op WHERE status = 'APPLIED' AND applied_at > now() - interval '24 hours') AS app`,
    )
  ).rows[0]!;
  return {
    devices,
    totals: {
      devices: devices.length,
      attention: devices.filter((x) => x.state !== 'OK').length,
      openConflicts: Number(t.open),
      rejected7d: Number(t.rej),
      applied24h: Number(t.app),
    },
  };
}

// ---- offline grant (UC-392) -------------------------------------------------------------------------------------------------------------------------------------------
export interface OfflineGrant {
  grant: string;
  signature: string;
  publicKey: string;
  expiresAt: string;
  graceHours: number;
}
/**
 * A signed statement that this person, on this device, may keep working offline until the time shown. The device checks the signature with the public key and refuses to work past the expiry; the
 * server checks nothing more until the device syncs, and then every operation is applied under the person's CURRENT permissions, so a right taken away offline is taken away at sync.
 */
export async function issueOfflineGrant(tx: Tx, keys: SigningKeys, deviceId: string, actor: PushActor, now: Date = new Date()): Promise<OfflineGrant> {
  if (!DEVICE_ID.test(deviceId)) throw bad('deviceId', 'is not valid');
  if (!actor.userId || !tx.ctx.tenantId) throw new DomainError('FORBIDDEN', 'an offline grant needs a signed-in person');
  const s = await getSyncSettings(tx);
  const expiresAt = new Date(now.getTime() + s.offlineGraceHours * 3_600_000);
  const g = makeGrant(keys, {
    tenantId: tx.ctx.tenantId,
    userId: actor.userId,
    deviceId,
    permissionsHash: permissionsHash(actor.permissions),
    issuedAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  });
  await writeAudit(tx, { action: 'integration.sync.grant', targetType: 'sync_device', detail: { deviceId, expiresAt: expiresAt.toISOString() } });
  return { ...g, publicKey: keys.publicKey, expiresAt: expiresAt.toISOString(), graceHours: s.offlineGraceHours };
}
export { checkGrant };

// ---- signed releases (UC-410) -----------------------------------------------------------------------------------------------------------------------------------------
export interface ReleaseView {
  id: string;
  platform: string;
  version: string;
  sha256: string;
  url: string;
  notes: string | null;
  manifest: string;
  signature: string;
  status: string;
  publishedAt: string | null;
}
const RCOLS = `id, platform, version, sha256, url, notes, manifest, signature, status, published_at`;
const rview = (r: Record<string, unknown>): ReleaseView => ({
  id: r.id as string,
  platform: r.platform as string,
  version: r.version as string,
  sha256: r.sha256 as string,
  url: r.url as string,
  notes: (r.notes as string | null) ?? null,
  manifest: r.manifest as string,
  signature: r.signature as string,
  status: r.status as string,
  publishedAt: iso(r.published_at),
});
const PLATFORMS = ['WEB', 'ANDROID', 'IOS', 'POS_TERMINAL', 'DESKTOP'];

/** Platform operator only. The manifest text is what is signed and what the device is given back unchanged. */
export async function publishRelease(tx: PlatformTx, keys: SigningKeys, body: unknown): Promise<ReleaseView> {
  const b = obj(body);
  if (typeof b.platform !== 'string' || !PLATFORMS.includes(b.platform)) throw bad('platform', `must be one of ${PLATFORMS.join(', ')}`);
  if (!validVersion(b.version)) throw bad('version', 'must look like 1.4.0');
  if (typeof b.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.sha256)) throw bad('sha256', 'must be the SHA-256 of the file, 64 hexadecimal characters');
  if (typeof b.url !== 'string' || !/^https:\/\/[^\s]{4,480}$/.test(b.url)) throw bad('url', 'must be an https address');
  const notes = optText(b.notes, 'notes', 1000);
  const latest = (
    await tx.query<{ version: string }>(
      `SELECT version FROM integration.app_release WHERE platform = $1 AND status = 'PUBLISHED' ORDER BY string_to_array(version, '.')::int[] DESC LIMIT 1`,
      [b.platform],
    )
  ).rows[0];
  if (latest && compareVersions(b.version, latest.version) <= 0)
    throw new DomainError('INVALID_TRANSITION', `version ${b.version} is not newer than the published ${latest.version}`);
  const publishedAt = new Date().toISOString();
  const manifest = makeManifest({ platform: b.platform, version: b.version, sha256: b.sha256, url: b.url, notes, publishedAt });
  const r = await tx.query(
    `INSERT INTO integration.app_release (id, platform, version, sha256, url, notes, manifest, signature, published_by, published_at) VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${RCOLS}`,
    [b.platform, b.version, b.sha256, b.url, notes, manifest, keys.sign(manifest), tx.ctx.actorId, publishedAt],
  );
  return rview(r.rows[0]!);
}
export async function withdrawRelease(tx: PlatformTx, id: string): Promise<ReleaseView> {
  assertId(id, 'release');
  const r = await tx.query(`UPDATE integration.app_release SET status = 'WITHDRAWN' WHERE id = $1 RETURNING ${RCOLS}`, [id]);
  if (!r.rows[0]) throw notFound('release');
  return rview(r.rows[0]);
}
export async function latestRelease(tx: Tx | PlatformTx, platform: string, keys: SigningKeys): Promise<{ release: ReleaseView | null; publicKey: string }> {
  if (!PLATFORMS.includes(platform)) throw bad('platform', `must be one of ${PLATFORMS.join(', ')}`);
  const r = (
    await tx.query(
      `SELECT ${RCOLS} FROM integration.app_release WHERE platform = $1 AND status = 'PUBLISHED' ORDER BY string_to_array(version, '.')::int[] DESC LIMIT 1`,
      [platform],
    )
  ).rows[0];
  return { release: r ? rview(r) : null, publicKey: keys.publicKey };
}
