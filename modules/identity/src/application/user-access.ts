import { DomainError, UUID_RE, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { ADMIN_ROLE_KEY, validationError } from '../domain/identity.ts';
import { listPermissions } from './roles.ts';

// Access control per person. A role gives a set of permissions; a franchise admin can add one more permission for one person, or take one away, without making a new role. The overrides are
// applied when access is resolved (see access.ts): effective = (role permissions + GRANTs) - DENYs. A franchise admin keeps full access (change the role instead), nobody edits their own
// access (no lock-out), and an actor can only grant what the actor holds (no privilege escalation).

export interface UserAccessView {
  userId: string;
  username: string;
  fullName: string;
  status: 'PENDING_INVITE' | 'ACTIVE' | 'DEACTIVATED';
  roles: { id: string; name: string; isSystem: boolean; systemKey: string | null }[];
  /** True for a Franchise Admin: full access by role, nothing to set per person. */
  fullAccess: boolean;
  fromRole: string[];
  granted: string[];
  denied: string[];
  effective: string[];
}

export async function getUserAccess(tx: Tx, userId: string): Promise<UserAccessView> {
  if (!UUID_RE.test(userId)) throw new DomainError('NOT_FOUND', 'user not found');
  const u = await tx.query<{ id: string; username: string; full_name: string; status: UserAccessView['status'] }>(
    `SELECT id, username, full_name, status FROM identity.user_account WHERE id = $1`,
    [userId],
  );
  const row = u.rows[0];
  if (!row) throw new DomainError('NOT_FOUND', 'user not found');
  const roles = await tx.query<{ id: string; name: string; is_system: boolean; system_key: string | null }>(
    `SELECT r.id, r.name, r.is_system, r.system_key FROM identity.user_role ur JOIN identity.role r ON r.id = ur.role_id AND r.tenant_id = ur.tenant_id WHERE ur.user_id = $1 ORDER BY lower(r.name)`,
    [userId],
  );
  const base = await tx.query<{ permission_code: string }>(
    `SELECT DISTINCT rp.permission_code FROM identity.user_role ur
       JOIN identity.role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_id = ur.role_id WHERE ur.user_id = $1 ORDER BY 1`,
    [userId],
  );
  const ov = await tx.query<{ permission_code: string; effect: 'GRANT' | 'DENY' }>(
    `SELECT permission_code, effect FROM identity.user_permission_override WHERE user_id = $1 ORDER BY permission_code`,
    [userId],
  );
  const fromRole = base.rows.map((p) => p.permission_code);
  const granted = ov.rows.filter((o) => o.effect === 'GRANT').map((o) => o.permission_code);
  const denied = ov.rows.filter((o) => o.effect === 'DENY').map((o) => o.permission_code);
  const effective = [...new Set([...fromRole, ...granted])].filter((c) => !denied.includes(c)).sort();
  return {
    userId: row.id,
    username: row.username,
    fullName: row.full_name,
    status: row.status,
    roles: roles.rows.map((r) => ({ id: r.id, name: r.name, isSystem: r.is_system, systemKey: r.system_key })),
    fullAccess: roles.rows.some((r) => r.system_key === ADMIN_ROLE_KEY),
    fromRole,
    granted,
    denied,
    effective,
  };
}

/**
 * Sets what one person can do: `permissions` is the wanted set. Whatever the roles already give stays a role permission; a wanted permission the roles do not give is stored as a GRANT,
 * and a role permission that is not wanted is stored as a DENY. Everything else is cleared.
 */
export async function setUserAccess(tx: Tx, actor: ReadonlySet<string>, actorUserId: string | null, userId: string, wanted: unknown): Promise<UserAccessView> {
  if (!Array.isArray(wanted) || wanted.some((c) => typeof c !== 'string'))
    throw validationError([{ field: 'permissions', message: 'must be a list of permission codes' }]);
  const codes = [...new Set(wanted as string[])];
  if (codes.length > 400) throw validationError([{ field: 'permissions', message: 'at most 400 permissions' }]);
  const cur = await getUserAccess(tx, userId);
  if (actorUserId !== null && actorUserId === userId) throw new DomainError('FORBIDDEN', 'you cannot change your own access');
  if (cur.fullAccess) throw new DomainError('FULL_ACCESS_ROLE', 'a Franchise Admin has full access; change the role to change what this person can do');
  if (cur.status === 'DEACTIVATED') throw new DomainError('INVALID_TRANSITION', 'a deactivated user must be reactivated before changing access');
  const cat = await listPermissions(tx);
  const known = new Map(cat.map((p) => [p.code, p]));
  const unknown = codes.filter((c) => !known.has(c));
  if (unknown.length) throw validationError(unknown.map((c) => ({ field: 'permissions', message: `unknown permission ${c}` })));
  const role = new Set(cur.fromRole);
  const want = new Set(codes);
  const grants = codes.filter((c) => !role.has(c));
  const denies = cur.fromRole.filter((c) => !want.has(c));
  const disabled = grants.filter((c) => !cur.granted.includes(c) && known.get(c)!.enabled !== true);
  if (disabled.length)
    throw new DomainError('MODULE_NOT_ENABLED', 'a permission belongs to a module that is not in the franchise plan', { permissions: disabled });
  // delegation: nobody hands out a permission they do not hold; what is already granted may stay, but is not re-granted by someone who lacks it
  const over = grants.filter((c) => !cur.granted.includes(c) && !actor.has(c));
  if (over.length) throw new DomainError('FORBIDDEN', 'you can only grant permissions you hold yourself', { permissions: over });
  const removedFromOthers = denies.filter((c) => !cur.denied.includes(c) && !actor.has(c));
  if (removedFromOthers.length) throw new DomainError('FORBIDDEN', 'you can only take away permissions you hold yourself', { permissions: removedFromOthers });

  await tx.query(`DELETE FROM identity.user_permission_override WHERE user_id = $1`, [userId]);
  for (const c of grants)
    await tx.query(
      `INSERT INTO identity.user_permission_override (tenant_id, user_id, permission_code, effect, set_by) VALUES (shared.current_tenant(), $1, $2, 'GRANT', $3)`,
      [userId, c, actorUserId],
    );
  for (const c of denies)
    await tx.query(
      `INSERT INTO identity.user_permission_override (tenant_id, user_id, permission_code, effect, set_by) VALUES (shared.current_tenant(), $1, $2, 'DENY', $3)`,
      [userId, c, actorUserId],
    );
  await writeAudit(tx, {
    action: 'identity.user.access.update',
    targetType: 'identity.user',
    targetId: userId,
    detail: {
      granted: grants.filter((c) => !cur.granted.includes(c)),
      revoked: denies.filter((c) => !cur.denied.includes(c)),
      restored: [...cur.granted.filter((c) => !grants.includes(c)), ...cur.denied.filter((c) => !denies.includes(c))],
      extraGrants: grants.length,
      removed: denies.length,
    },
  });
  await writeOutbox(tx, { aggregateType: 'User', aggregateId: userId, eventType: 'UserAccessChanged', payload: { userId } });
  return getUserAccess(tx, userId);
}

// ---- a franchise admin switching their own account off ---------------------------------------------------------------------------------------------

/**
 * A Franchise Admin deactivates their own account (the web asks three times first). This is the one deactivation the last-admin guard lets through: the platform console can switch
 * the account back on. Returns the IdP subject so the caller can disable the login and end the sessions at once.
 */
export async function deactivateOwnAccount(tx: Tx, userId: string): Promise<{ sub: string | null; username: string }> {
  const cur = await tx.query<{ status: string; keycloak_sub: string | null; username: string }>(
    `SELECT status, keycloak_sub, username FROM identity.user_account WHERE id = $1 FOR UPDATE`,
    [userId],
  );
  const row = cur.rows[0];
  if (!row) throw new DomainError('NOT_FOUND', 'user not found');
  if (row.status === 'DEACTIVATED') throw new DomainError('INVALID_TRANSITION', 'the account is already deactivated');
  const admin = await tx.query(`SELECT 1 FROM identity.user_role ur JOIN identity.role r ON r.id = ur.role_id AND r.system_key = $2 WHERE ur.user_id = $1`, [
    userId,
    ADMIN_ROLE_KEY,
  ]);
  if (!admin.rowCount) throw new DomainError('FORBIDDEN', 'only a Franchise Admin can deactivate their own account here');
  await tx.query(`UPDATE identity.user_account SET status = 'DEACTIVATED', deactivated_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [
    userId,
  ]);
  await writeAudit(tx, { action: 'identity.user.self_deactivate', targetType: 'identity.user', targetId: userId, detail: { from: row.status, by: 'owner' } });
  await writeOutbox(tx, { aggregateType: 'User', aggregateId: userId, eventType: 'UserDeactivated', payload: { userId } });
  return { sub: row.keycloak_sub, username: row.username };
}

/** The franchise's owner account (the first Franchise Admin), active or not: what the platform console switches back on. */
export async function findOwnerAccount(tx: Tx): Promise<{ userId: string; username: string; sub: string | null; status: string } | null> {
  const r = await tx.query<{ id: string; username: string; keycloak_sub: string | null; status: string }>(
    `SELECT u.id, u.username, u.keycloak_sub, u.status FROM identity.user_account u
       JOIN identity.user_role ur ON ur.user_id = u.id AND ur.tenant_id = u.tenant_id
       JOIN identity.role r ON r.id = ur.role_id AND r.system_key = $1
      ORDER BY u.created_at LIMIT 1`,
    [ADMIN_ROLE_KEY],
  );
  const x = r.rows[0];
  return x ? { userId: x.id, username: x.username, sub: x.keycloak_sub, status: x.status } : null;
}
