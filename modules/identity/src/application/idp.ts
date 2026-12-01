import { DomainError, UUID_RE, withTenant } from '#kernel';
import type { Pool } from '#kernel';
import { linkIdentity } from './users.ts';

// Identity-provider port (ADR-A2: Keycloak behind an adapter). M02 owns WHAT must happen to an IdP account; the adapter (packages/keycloak) owns HOW.
// Every method is idempotent so event redelivery is safe.

export interface IdpSession {
  id: string;
  ip: string | null;
  browser: string | null;
  startedAt: string;
  lastAccessAt: string;
}
export interface IdentityProvider {
  /** Creates (or returns the existing) IdP account and returns its subject id. */
  createUser(u: { username: string; email: string | null; fullName: string; mobile: string; tenantId: string }): Promise<{ sub: string }>;
  /** True when any account (of any franchise) already uses this e-mail; the provider allows an e-mail on one account only. */
  emailExists?(email: string): Promise<boolean>;
  /** Sends the "set your password" invitation (IdP-side required action). */
  sendInvite(sub: string): Promise<void>;
  /** Sets a one-time password the person must change at the first sign-in (used when the platform console hands the first admin their login). */
  setTemporaryPassword?(sub: string, password: string): Promise<void>;
  /** When the person's current password was set (null = unknown). Used to tell that the owner has chosen their own password. */
  passwordSetAt?(sub: string): Promise<Date | null>;
  setEnabled(sub: string, enabled: boolean): Promise<void>;
  revokeSessions(sub: string): Promise<void>;
  listSessions(sub: string): Promise<IdpSession[]>;
  /** Revokes one session ONLY if it belongs to `sub`; returns false otherwise (never reveals other users' sessions). */
  revokeSession(sub: string, sessionId: string): Promise<boolean>;
  /** Clears brute-force lockout. */
  unlock(sub: string): Promise<void>;
  /** Removes the second factor so the user must enrol again. */
  resetMfa(sub: string): Promise<void>;
}

/** Login name in the single realm (ADR-A2): `<username>@<franchise code>`, lower-case. The login screen composes it from the franchise code field (UC-021). Proposed: M02-OD-01. */
export const idpUsername = (username: string, franchiseCode: string): string => `${username}@${franchiseCode}`.toLowerCase();

export interface OutboxEnvelope {
  tenant_id: string;
  id: string;
  event_type: string;
  payload: Record<string, unknown>;
}

/**
 * Consumer for M02's own events (runs in the worker). Exactly-once EFFECT on at-least-once delivery: the processed_event row is written in the same
 * transaction as the local change; if the IdP call fails the transaction rolls back and the relay's retry runs it again (IdP calls are idempotent).
 */
export async function handleIdentityEvent(pool: Pool, idp: IdentityProvider, msg: OutboxEnvelope): Promise<'handled' | 'duplicate' | 'ignored'> {
  if (msg.event_type === 'FranchiseSuspended') return revokeFranchiseSessions(pool, idp, msg);
  if (!['UserCreated', 'UserDeactivated', 'UserReactivated'].includes(msg.event_type)) return 'ignored';
  const userId = msg.payload.userId;
  if (typeof userId !== 'string' || !UUID_RE.test(userId)) throw new DomainError('VALIDATION_FAILED', 'event without a valid userId');
  return withTenant(pool, { tenantId: msg.tenant_id, actorId: null, correlationId: `idp-sync-${msg.id}` }, async (tx) => {
    const seen = await tx.query(
      `INSERT INTO shared.processed_event (tenant_id, consumer, event_id) VALUES (shared.current_tenant(), 'identity.idp-sync', $1) ON CONFLICT DO NOTHING RETURNING event_id`,
      [msg.id],
    );
    if (seen.rowCount === 0) return 'duplicate' as const;
    const u = await tx.query<{
      username: string;
      full_name: string;
      mobile: string;
      email: string | null;
      status: string;
      keycloak_sub: string | null;
      code: string;
    }>(
      `SELECT u.username, u.full_name, u.mobile, u.email, u.status, u.keycloak_sub, t.code
         FROM identity.user_account u JOIN platform.tenant t ON t.id = u.tenant_id WHERE u.id = $1`,
      [userId],
    );
    const row = u.rows[0];
    if (!row) return 'handled' as const;
    if (msg.event_type === 'UserCreated') {
      if (row.status === 'DEACTIVATED' || row.keycloak_sub) return 'handled' as const;
      const { sub } = await idp.createUser({
        username: idpUsername(row.username, row.code),
        email: row.email,
        fullName: row.full_name,
        mobile: row.mobile,
        tenantId: msg.tenant_id,
      });
      await linkIdentity(tx, userId, sub);
      if (row.email) await idp.sendInvite(sub);
    } else if (row.keycloak_sub) {
      const off = msg.event_type === 'UserDeactivated';
      await idp.setEnabled(row.keycloak_sub, !off);
      if (off) await idp.revokeSessions(row.keycloak_sub);
    }
    return 'handled' as const;
  });
}

/**
 * M01 UC-008 / CR-022: a suspended franchise loses its live sessions at the IdP (the request gate already refuses its tokens within seconds; this ends
 * refresh as well). Accounts stay enabled, so reactivation needs no IdP work. Same exactly-once-effect pattern as above.
 */
async function revokeFranchiseSessions(pool: Pool, idp: IdentityProvider, msg: OutboxEnvelope): Promise<'handled' | 'duplicate'> {
  return withTenant(pool, { tenantId: msg.tenant_id, actorId: null, correlationId: `idp-suspend-${msg.id}` }, async (tx) => {
    const seen = await tx.query(
      `INSERT INTO shared.processed_event (tenant_id, consumer, event_id) VALUES (shared.current_tenant(), 'identity.idp-suspend', $1) ON CONFLICT DO NOTHING RETURNING event_id`,
      [msg.id],
    );
    if (seen.rowCount === 0) return 'duplicate' as const;
    const subs = await tx.query<{ keycloak_sub: string }>(
      `SELECT keycloak_sub FROM identity.user_account WHERE keycloak_sub IS NOT NULL AND status <> 'DEACTIVATED'`,
    );
    for (const r of subs.rows) await idp.revokeSessions(r.keycloak_sub);
    return 'handled' as const;
  });
}
