import { Inject, Injectable } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import type { Pool } from '#db';
import { getCurrentTenantStatus, statusToErrorCode } from '#platform';
import type { FranchiseStatus } from '#platform';
import { PG_POOL } from './tokens.ts';

export const GATE_TTL_MS = 'TENANT_GATE_TTL_MS';

const MESSAGES = {
  FRANCHISE_SUSPENDED: 'this franchise is suspended',
  FRANCHISE_TERMINATED: 'this franchise is terminated',
  FRANCHISE_NOT_ACTIVE: 'this franchise is not active',
} as const;

/**
 * Lifecycle gate for tenant-scope requests (UC-008 §7 "enforce status at login, APIs, refresh"). A token from a SUSPENDED / TERMINATED / DRAFT / unknown
 * franchise is refused with a stable code on every request, even though the token itself is still cryptographically valid. Fail-closed: if the status
 * cannot be read the request fails (no cached "ACTIVE" is trusted past the TTL). The short TTL bounds how long another replica may keep admitting a
 * suspended franchise (UC-008 acceptance: effective within 60 s); suspend/reactivate on this instance invalidate immediately.
 */
@Injectable()
export class TenantGate {
  private readonly pool: Pool;
  private readonly ttlMs: number;
  private readonly cache = new Map<string, { status: FranchiseStatus | null; until: number }>();
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(GATE_TTL_MS) ttlMs: number) {
    this.pool = pool;
    this.ttlMs = ttlMs;
  }

  async assertActive(tenantId: string): Promise<void> {
    const now = Date.now();
    let hit = this.ttlMs > 0 ? this.cache.get(tenantId) : undefined;
    if (!hit || hit.until <= now) {
      const info = await withTenant(this.pool, { tenantId, actorId: null, correlationId: 'tenant-gate' }, (tx) => getCurrentTenantStatus(tx));
      hit = { status: info ? info.status : null, until: now + this.ttlMs };
      if (this.ttlMs > 0) {
        if (this.cache.size > 10_000) for (const [k, v] of this.cache) if (v.until <= now) this.cache.delete(k);
        this.cache.set(tenantId, hit);
      }
    }
    const code = statusToErrorCode(hit.status);
    if (code) throw new DomainError(code, MESSAGES[code]);
  }

  invalidate(tenantId: string): void {
    this.cache.delete(tenantId);
  }
}
