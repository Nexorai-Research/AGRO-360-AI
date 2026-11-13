// API keys, rate settings and usage counters for the public API (UC-272, UC-406).
import { DomainError, withTenant, writeAudit } from '#kernel';
import type { Pool, Tx } from '#kernel';
import { SCOPES, SCOPE_TITLES, checkKey, hashMatches, ipAllowed, isScope, makeKey, parseKey, validAllowEntry } from '../domain/apikey.ts';
import type { Scope } from '../domain/apikey.ts';
import { assertId, bad, iso, int, notFound, obj, text } from './common.ts';

export interface ApiKeyView {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  status: 'ACTIVE' | 'REVOKED';
  expiresAt: string | null;
  perMinute: number | null;
  allowedIps: string[] | null;
  lastUsedAt: string | null;
  useCount: number;
  createdAt: string | null;
  revokedAt: string | null;
}
const view = (r: Record<string, unknown>): ApiKeyView => ({
  id: r.id as string,
  name: r.name as string,
  prefix: r.key_prefix as string,
  scopes: r.scopes as string[],
  status: r.status as 'ACTIVE' | 'REVOKED',
  expiresAt: iso(r.expires_at),
  perMinute: (r.per_minute as number | null) ?? null,
  allowedIps: (r.allowed_ips as string[] | null) ?? null,
  lastUsedAt: iso(r.last_used_at),
  useCount: Number(r.use_count),
  createdAt: iso(r.created_at),
  revokedAt: iso(r.revoked_at),
});
const COLS = `id, name, key_prefix, scopes, status, expires_at, per_minute, allowed_ips, last_used_at, use_count, created_at, revoked_at`;

export const scopeCatalogue = (): { scope: Scope; title: string }[] => SCOPES.map((s) => ({ scope: s, title: SCOPE_TITLES[s] }));

/** Creates a key. The whole key is in the answer once and cannot be read again. */
export async function createApiKey(tx: Tx, body: unknown): Promise<{ key: string } & ApiKeyView> {
  const b = obj(body);
  const name = text(b.name, 'name', 2, 80);
  if (!Array.isArray(b.scopes) || b.scopes.length === 0) throw bad('scopes', 'choose at least one scope');
  const scopes = [...new Set(b.scopes.map(String))];
  for (const s of scopes) if (!isScope(s)) throw bad('scopes', `unknown scope ${s}`);
  let expiresAt: Date | null = null;
  if (b.expiresAt !== undefined && b.expiresAt !== null && b.expiresAt !== '') {
    expiresAt = new Date(String(b.expiresAt));
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) throw bad('expiresAt', 'must be a future date');
  }
  const perMinute = b.perMinute === undefined || b.perMinute === null ? null : int(b.perMinute, 'perMinute', 1, 10000);
  let allowedIps: string[] | null = null;
  if (b.allowedIps !== undefined && b.allowedIps !== null) {
    if (!Array.isArray(b.allowedIps) || b.allowedIps.length > 20) throw bad('allowedIps', 'must be a list of at most 20 addresses or ranges');
    allowedIps = [...new Set(b.allowedIps.map((x) => String(x).trim()))];
    for (const e of allowedIps)
      if (!validAllowEntry(e)) throw bad('allowedIps', `"${e}" is not an IPv4 address, an IPv4 range like 203.0.113.0/24, or an IPv6 address`);
    if (allowedIps.length === 0) allowedIps = null;
  }
  const active = Number((await tx.query<{ n: string }>(`SELECT count(*) AS n FROM integration.api_key WHERE status = 'ACTIVE'`)).rows[0]!.n);
  if (active >= 20) throw new DomainError('PLAN_LIMIT_REACHED', 'at most 20 active API keys; revoke one first');
  const tenantId = (await tx.query<{ t: string }>(`SELECT shared.current_tenant()::text AS t`)).rows[0]!.t;
  const k = makeKey(tenantId);
  const id = (await tx.query<{ id: string }>(`SELECT gen_random_uuid()::text AS id`)).rows[0]!.id;
  const r = await tx.query(
    `INSERT INTO integration.api_key (tenant_id, id, name, key_prefix, key_hash, scopes, expires_at, per_minute, allowed_ips, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING ${COLS}`,
    [id, name, k.prefix, k.hash, scopes, expiresAt, perMinute, allowedIps, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'integration.apikey.create', targetType: 'api_key', targetId: id, detail: { name, scopes, prefix: k.prefix } });
  return { key: k.key, ...view(r.rows[0]!) };
}

export async function listApiKeys(tx: Tx): Promise<ApiKeyView[]> {
  return (await tx.query(`SELECT ${COLS} FROM integration.api_key ORDER BY created_at DESC, id DESC`)).rows.map(view);
}

export async function revokeApiKey(tx: Tx, id: string): Promise<ApiKeyView> {
  assertId(id, 'API key');
  const r = await tx.query(
    `UPDATE integration.api_key SET status = 'REVOKED', revoked_at = now(), revoked_by = $2 WHERE id = $1 AND status = 'ACTIVE' RETURNING ${COLS}`,
    [id, tx.ctx.actorId],
  );
  if (!r.rows[0]) {
    const ex = await tx.query(`SELECT ${COLS} FROM integration.api_key WHERE id = $1`, [id]);
    if (!ex.rows[0]) throw notFound('API key');
    return view(ex.rows[0]); // already revoked: the same answer again
  }
  await writeAudit(tx, { action: 'integration.apikey.revoke', targetType: 'api_key', targetId: id });
  return view(r.rows[0]);
}

// ---- rate settings (UC-406) -----------------------------------------------------------------------------------------------------------------------------------
export const DEFAULT_API_PER_MINUTE = 120;
export const DEFAULT_WEBHOOK_PER_MINUTE = 60;
export interface RateSetting {
  apiPerMinute: number;
  webhookPerMinute: number;
  version: number;
  isDefault: boolean;
}
export async function getRateSetting(tx: Tx): Promise<RateSetting> {
  const r = (await tx.query<{ api_per_minute: number; webhook_per_minute: number; version: number }>(`SELECT * FROM integration.rate_setting`)).rows[0];
  return r
    ? { apiPerMinute: r.api_per_minute, webhookPerMinute: r.webhook_per_minute, version: r.version, isDefault: false }
    : { apiPerMinute: DEFAULT_API_PER_MINUTE, webhookPerMinute: DEFAULT_WEBHOOK_PER_MINUTE, version: 1, isDefault: true };
}
export async function putRateSetting(tx: Tx, body: unknown, expectedVersion: number): Promise<RateSetting> {
  const b = obj(body);
  const cur = await getRateSetting(tx);
  if (cur.version !== expectedVersion) throw new DomainError('STALE_VERSION', 'the rate settings changed; reload and try again');
  const api = b.apiPerMinute === undefined ? cur.apiPerMinute : int(b.apiPerMinute, 'apiPerMinute', 10, 10000);
  const wh = b.webhookPerMinute === undefined ? cur.webhookPerMinute : int(b.webhookPerMinute, 'webhookPerMinute', 1, 1000);
  await tx.query(
    `INSERT INTO integration.rate_setting (tenant_id, api_per_minute, webhook_per_minute, updated_by, version) VALUES (shared.current_tenant(), $1, $2, $3, 2)
     ON CONFLICT (tenant_id) DO UPDATE SET api_per_minute = $1, webhook_per_minute = $2, version = integration.rate_setting.version + 1, updated_by = $3, updated_at = now()`,
    [api, wh, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'integration.rate.update', targetType: 'rate_setting', detail: { apiPerMinute: api, webhookPerMinute: wh } });
  return getRateSetting(tx);
}

// ---- authentication of a presented key ----------------------------------------------------------------------------------------------------------------------
export interface KeyContext {
  tenantId: string;
  keyId: string;
  name: string;
  perMinute: number;
}
const NIL = '00000000-0000-0000-0000-000000000000';

/** Counts one call in the hourly counter. Never throws into the request: a counter that cannot be written must not take the API down. */
export async function recordUsage(pool: Pool, tenantId: string, keyId: string | null, outcome: 'served' | 'throttled' | 'rejected'): Promise<void> {
  try {
    await withTenant(pool, { tenantId, actorId: null, correlationId: 'api-usage' }, (tx) =>
      tx.query(
        `INSERT INTO integration.api_usage (tenant_id, bucket, key_id, ${outcome}) VALUES (shared.current_tenant(), date_trunc('hour', now()), $1, 1)
         ON CONFLICT (tenant_id, bucket, key_id) DO UPDATE SET ${outcome} = integration.api_usage.${outcome} + 1`,
        [keyId ?? NIL],
      ),
    );
  } catch {
    /* counters are best effort */
  }
}

/**
 * Checks a presented key for a scope and returns who it belongs to. Every refusal says the same thing to the caller (KEY_INVALID) except a missing scope, so a guess learns nothing about which
 * franchises or prefixes exist. Wrong, revoked and expired keys are counted for the franchise when the key was well formed.
 */
export async function authenticateKey(pool: Pool, presented: string | undefined, scope: Scope, now: Date = new Date(), ip?: string): Promise<KeyContext> {
  const invalid = new DomainError('KEY_INVALID', 'the API key is missing, wrong, revoked or expired');
  const parsed = presented ? parseKey(presented.trim()) : null;
  if (!parsed) throw invalid;
  const ctx = { tenantId: parsed.tenantId, actorId: null, correlationId: 'api-key' };
  let found: { id: string; name: string; per_minute: number | null; verdict: ReturnType<typeof checkKey> } | null;
  try {
    found = await withTenant(pool, ctx, async (tx) => {
      const r = (
        await tx.query<{
          id: string;
          name: string;
          key_hash: string;
          scopes: string[];
          status: 'ACTIVE' | 'REVOKED';
          expires_at: Date | null;
          per_minute: number | null;
          allowed_ips: string[] | null;
          last_used_at: Date | null;
        }>(`SELECT id, name, key_hash, scopes, status, expires_at, per_minute, allowed_ips, last_used_at FROM integration.api_key WHERE key_prefix = $1`, [
          parsed.prefix,
        ])
      ).rows[0];
      if (!r || !hashMatches(r.key_hash, presented!.trim())) return null;
      // a key used from an address outside its allowlist is treated like a wrong key: the caller learns nothing about which part failed
      const verdict: ReturnType<typeof checkKey> = ipAllowed(ip, r.allowed_ips)
        ? checkKey({ status: r.status, expiresAt: r.expires_at, scopes: r.scopes }, scope, now)
        : { ok: false, code: 'KEY_REVOKED' };
      if (verdict.ok && (!r.last_used_at || now.getTime() - r.last_used_at.getTime() > 60_000))
        await tx.query(`UPDATE integration.api_key SET last_used_at = $2 WHERE id = $1`, [r.id, now]);
      return { id: r.id, name: r.name, per_minute: r.per_minute, verdict };
    });
  } catch (e) {
    // a key that names a franchise that does not exist ends here (foreign key / no rows): indistinguishable from a wrong key
    if (e instanceof DomainError) throw e;
    throw invalid;
  }
  if (!found) {
    await recordUsage(pool, parsed.tenantId, null, 'rejected');
    throw invalid;
  }
  if (!found.verdict.ok) {
    await recordUsage(pool, parsed.tenantId, found.id, 'rejected');
    if (found.verdict.code === 'SCOPE_MISSING') throw new DomainError('SCOPE_MISSING', `this key does not have the scope ${scope}`);
    throw invalid;
  }
  const rate = await withTenant(pool, ctx, (tx) => getRateSetting(tx));
  return { tenantId: parsed.tenantId, keyId: found.id, name: found.name, perMinute: found.per_minute ?? rate.apiPerMinute };
}

export interface UsageRow {
  hour: string;
  keyId: string | null;
  served: number;
  throttled: number;
  rejected: number;
}
export async function usageReport(tx: Tx, hours: number): Promise<{ rows: UsageRow[]; totals: { served: number; throttled: number; rejected: number } }> {
  const h = Math.min(Math.max(hours, 1), 24 * 30);
  const r = await tx.query<{ bucket: Date; key_id: string; served: number; throttled: number; rejected: number }>(
    `SELECT bucket, key_id, served, throttled, rejected FROM integration.api_usage WHERE bucket >= now() - make_interval(hours => $1) ORDER BY bucket DESC, key_id`,
    [h],
  );
  const rows = r.rows.map((x) => ({
    hour: x.bucket.toISOString(),
    keyId: x.key_id === NIL ? null : x.key_id,
    served: x.served,
    throttled: x.throttled,
    rejected: x.rejected,
  }));
  return {
    rows,
    totals: rows.reduce((t, x) => ({ served: t.served + x.served, throttled: t.throttled + x.throttled, rejected: t.rejected + x.rejected }), {
      served: 0,
      throttled: 0,
      rejected: 0,
    }),
  };
}

/**
 * Counts one call against the key's allowance for the current minute and says whether it may go ahead. The counter lives in the database (one atomic upsert), so it is the same for every
 * API instance: two instances cannot each allow the full limit. Old minutes are removed by the retention purge.
 */
export async function consumeRate(
  tx: Tx,
  keyId: string,
  limit: number,
): Promise<{ allowed: boolean; count: number; limit: number; remaining: number; resetSeconds: number }> {
  const r = (
    await tx.query<{ n: number; reset: number }>(
      `INSERT INTO integration.rate_window (tenant_id, key_id, bucket, n) VALUES (shared.current_tenant(), $1, date_trunc('minute', clock_timestamp()), 1)
       ON CONFLICT (tenant_id, key_id, bucket) DO UPDATE SET n = integration.rate_window.n + 1
       RETURNING n, ceil(extract(epoch FROM date_trunc('minute', clock_timestamp()) + interval '1 minute' - clock_timestamp()))::int AS reset`,
      [keyId],
    )
  ).rows[0]!;
  return { allowed: r.n <= limit, count: r.n, limit, remaining: Math.max(0, limit - r.n), resetSeconds: Math.max(1, r.reset) };
}
