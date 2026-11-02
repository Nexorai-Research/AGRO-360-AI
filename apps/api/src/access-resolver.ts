import { Inject, Injectable } from '@nestjs/common';
import { UUID_RE, withTenant } from '#kernel';
import type { Pool } from '#db';
import { resolveSubjectAccess, verifyDevice } from '#identity';
import type { DeviceCheck, SubjectAccess } from '#identity';
import { PG_POOL } from './tokens.ts';

export const ACCESS_TTL_MS = 'ACCESS_TTL_MS';

/**
 * Resolves a tenant token's subject to the franchise directory (M02): permissions from the user's roles, branch scope, and ACTIVE/DEACTIVATED state.
 * Cached per API instance for a few seconds (registers: permission decisions <= 60 s); every identity write on this instance invalidates the tenant at once,
 * other replicas converge within the TTL. `null` = the subject has no directory entry (transitional token-role path, CR-025).
 */
@Injectable()
export class AccessResolver {
  private readonly pool: Pool;
  private readonly ttlMs: number;
  private readonly cache = new Map<string, { value: SubjectAccess | null; until: number }>();
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(ACCESS_TTL_MS) ttlMs: number) {
    this.pool = pool;
    this.ttlMs = ttlMs;
  }

  async resolve(tenantId: string, sub: string): Promise<SubjectAccess | null> {
    if (!UUID_RE.test(sub)) return null;
    const key = `${tenantId}:${sub}`;
    const now = Date.now();
    const hit = this.ttlMs > 0 ? this.cache.get(key) : undefined;
    if (hit && hit.until > now) return hit.value;
    const value = await withTenant(this.pool, { tenantId, actorId: null, correlationId: 'access-resolver' }, (tx) => resolveSubjectAccess(tx, sub));
    if (this.ttlMs > 0) {
      if (this.cache.size > 10_000) for (const [k, v] of this.cache) if (v.until <= now) this.cache.delete(k);
      this.cache.set(key, { value, until: now + this.ttlMs });
    }
    return value;
  }

  /** Device-bound request check (UC-398/399). Never cached: a revoked device must stop on the very next request. */
  device(tenantId: string, userId: string, deviceId: string, key: string): Promise<DeviceCheck> {
    return withTenant(this.pool, { tenantId, actorId: null, correlationId: 'device-check' }, (tx) => verifyDevice(tx, userId, deviceId, key));
  }

  invalidateTenant(tenantId: string): void {
    for (const k of this.cache.keys()) if (k.startsWith(`${tenantId}:`)) this.cache.delete(k);
  }
}
