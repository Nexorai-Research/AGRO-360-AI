import { withPlatform } from '#kernel';
import type { PlatformContext } from '#kernel';
import type { Pool } from '#db';
import { writePlatformAudit } from './infra.ts';

// The first franchise admin's login as the platform console sees it: the login id, the one-time password the console issued, and whether the owner has switched their own account off.
// The password is sealed (AES-256-GCM, key outside the database) the moment it is issued; the console can show it on request (every look is written to the audit trail) until the owner
// chooses their own password, which nobody can see: from then on only "changed by the owner on <date>" is kept. The franchise side can read and change the account state only.

export interface Sealer {
  encrypt(plain: Uint8Array): Buffer;
  decrypt(blob: Buffer): Buffer;
}
export interface AdminLoginView {
  loginId: string;
  /** TEMPORARY: the issued password is still the one in use and can be shown. CHANGED: the owner chose their own. NOT_STORED: no key is set up, or the password was never kept. */
  passwordStatus: 'TEMPORARY' | 'CHANGED' | 'NOT_STORED';
  passwordIssuedAt: string | null;
  passwordChangedAt: string | null;
  state: 'ACTIVE' | 'DEACTIVATED_BY_OWNER';
  stateChangedAt: string | null;
}

interface Row {
  tenant_id: string;
  login_id: string;
  has_password: boolean;
  password_issued_at: Date | null;
  password_changed_at: Date | null;
  state: AdminLoginView['state'];
  state_changed_at: Date | null;
}
const COLS = `tenant_id, login_id, password_enc IS NOT NULL AS has_password, password_issued_at, password_changed_at, state, state_changed_at`;
const view = (r: Row): AdminLoginView => ({
  loginId: r.login_id,
  passwordStatus: r.password_changed_at ? 'CHANGED' : r.has_password ? 'TEMPORARY' : 'NOT_STORED',
  passwordIssuedAt: r.password_issued_at?.toISOString() ?? null,
  passwordChangedAt: r.password_changed_at?.toISOString() ?? null,
  state: r.state,
  stateChangedAt: r.state_changed_at?.toISOString() ?? null,
});

/** Keeps the login id and (when a key is set up) the sealed password of the franchise's first admin. A new password replaces the old one and clears "changed". */
export async function saveAdminLogin(
  pool: Pool,
  ctx: PlatformContext,
  tenantId: string,
  loginId: string,
  password: string,
  sealer: Sealer | null,
): Promise<void> {
  const sealed = sealer ? sealer.encrypt(Buffer.from(password, 'utf8')) : null;
  await withPlatform(pool, ctx, (tx) =>
    tx.query(
      `INSERT INTO platform.franchise_admin_login (tenant_id, login_id, password_enc, password_issued_at, password_changed_at)
       VALUES ($1, $2, $3, now(), NULL)
       ON CONFLICT (tenant_id) DO UPDATE SET login_id = EXCLUDED.login_id, password_enc = EXCLUDED.password_enc, password_issued_at = now(), password_changed_at = NULL, updated_at = now()`,
      [tenantId, loginId, sealed],
    ),
  );
}

export async function adminLoginsFor(pool: Pool, ctx: PlatformContext, tenantIds: readonly string[]): Promise<Map<string, AdminLoginView>> {
  if (!tenantIds.length) return new Map();
  return withPlatform(pool, ctx, async (tx) => {
    const r = await tx.query<Row>(`SELECT ${COLS} FROM platform.franchise_admin_login WHERE tenant_id = ANY($1::uuid[])`, [tenantIds]);
    return new Map(r.rows.map((x) => [x.tenant_id, view(x)]));
  });
}

/** Shows the issued password to the operator. The look is audited. Null password = it is not kept, or the owner has since chosen their own. */
export async function revealAdminPassword(
  pool: Pool,
  ctx: PlatformContext,
  tenantId: string,
  sealer: Sealer | null,
): Promise<{ login: AdminLoginView | null; password: string | null }> {
  return withPlatform(pool, ctx, async (tx) => {
    const r = await tx.query<Row & { password_enc: Buffer | null }>(`SELECT ${COLS}, password_enc FROM platform.franchise_admin_login WHERE tenant_id = $1`, [
      tenantId,
    ]);
    const row = r.rows[0];
    if (!row) return { login: null, password: null };
    let password: string | null = null;
    if (row.password_enc && !row.password_changed_at && sealer) {
      try {
        password = sealer.decrypt(row.password_enc).toString('utf8');
      } catch {
        password = null; // sealed with a key that is no longer in use
      }
    }
    await writePlatformAudit(tx, {
      action: 'platform.franchise.admin_password_viewed',
      tenantId,
      targetType: 'platform.tenant',
      targetId: tenantId,
      outcome: 'SUCCESS',
      detail: { shown: password !== null },
    });
    return { login: view(row), password };
  });
}

/** The owner chose their own password: the issued one is wiped and only the date is kept. */
export async function markOwnerPasswordChanged(pool: Pool, ctx: PlatformContext, tenantId: string, at: Date): Promise<boolean> {
  return withPlatform(pool, ctx, async (tx) => {
    const r = await tx.query(
      `UPDATE platform.franchise_admin_login SET password_enc = NULL, password_changed_at = $2, updated_at = now() WHERE tenant_id = $1 AND password_changed_at IS NULL RETURNING 1`,
      [tenantId, at],
    );
    if (r.rowCount) {
      await writePlatformAudit(tx, {
        action: 'platform.franchise.admin_password_changed',
        tenantId,
        targetType: 'platform.tenant',
        targetId: tenantId,
        outcome: 'SUCCESS',
        detail: { by: 'owner' },
      });
    }
    return (r.rowCount ?? 0) > 0;
  });
}

/** What a sealed password is compared against: when it was issued, and whether the owner has already changed it (so nothing has to ask the identity provider again). */
export async function adminPasswordIssuedAt(pool: Pool, ctx: PlatformContext, tenantId: string): Promise<{ issuedAt: Date; changed: boolean } | null> {
  return withPlatform(pool, ctx, async (tx) => {
    const r = await tx.query<{ password_issued_at: Date | null; password_changed_at: Date | null }>(
      `SELECT password_issued_at, password_changed_at FROM platform.franchise_admin_login WHERE tenant_id = $1`,
      [tenantId],
    );
    const x = r.rows[0];
    return x?.password_issued_at ? { issuedAt: x.password_issued_at, changed: x.password_changed_at !== null } : null;
  });
}

/** The state the platform console set on the owner's account (switched back on by the operator). */
export async function setAdminLoginState(pool: Pool, ctx: PlatformContext, tenantId: string, state: AdminLoginView['state']): Promise<void> {
  await withPlatform(pool, ctx, async (tx) => {
    await tx.query(`UPDATE platform.franchise_admin_login SET state = $2, state_changed_at = now(), state_by = NULL, updated_at = now() WHERE tenant_id = $1`, [
      tenantId,
      state,
    ]);
    await writePlatformAudit(tx, {
      action: state === 'ACTIVE' ? 'platform.franchise.admin_activated' : 'platform.franchise.admin_deactivated',
      tenantId,
      targetType: 'platform.tenant',
      targetId: tenantId,
      outcome: 'SUCCESS',
      detail: {},
    });
  });
}
