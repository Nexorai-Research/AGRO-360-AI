import { DomainError, UUID_RE, uuidv7, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { loadEntitlements } from '#platform';
import { LIMIT_KEYS, parseLimits, parsePermissionCodes, parseRoleName, validationError } from '../domain/identity.ts';
import type { LimitKey } from '../domain/identity.ts';
import { franchiseCeiling, OPT_IN_PERMISSIONS } from './access.ts';

// UC-028 custom roles, UC-029 permission matrix, UC-034 role limits. System roles are immutable (clone to customise). Delegation: an actor can never put a
// permission into a role that the actor does not hold himself (no privilege escalation, spec UC-028 §7). Callers pass the actor's resolved permissions.

export interface RoleView {
  id: string;
  name: string;
  isSystem: boolean;
  systemKey: string | null;
  version: number;
  permissions: string[];
  assignedUsers: number;
  limits: Record<string, string>;
}

export async function listRoles(tx: Tx): Promise<RoleView[]> {
  const roles = await tx.query<{ id: string; name: string; is_system: boolean; system_key: string | null; version: number; users: string }>(
    `SELECT r.id, r.name, r.is_system, r.system_key, r.version, (SELECT count(*) FROM identity.user_role ur WHERE ur.role_id = r.id)::text AS users
       FROM identity.role r ORDER BY r.is_system DESC, lower(r.name)`,
  );
  const perms = await tx.query<{ role_id: string; permission_code: string }>(
    `SELECT role_id, permission_code FROM identity.role_permission ORDER BY permission_code`,
  );
  const lims = await tx.query<{ role_id: string; limit_key: string; value: string }>(
    `SELECT role_id, limit_key, value::text AS value FROM identity.role_limit`,
  );
  return roles.rows.map((r) => ({
    id: r.id,
    name: r.name,
    isSystem: r.is_system,
    systemKey: r.system_key,
    version: r.version,
    permissions: perms.rows.filter((p) => p.role_id === r.id).map((p) => p.permission_code),
    assignedUsers: Number(r.users),
    limits: Object.fromEntries(lims.rows.filter((l) => l.role_id === r.id).map((l) => [l.limit_key, l.value])),
  }));
}

async function getRole(tx: Tx, id: string, lock = false): Promise<RoleView> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'role not found');
  if (lock) await tx.query(`SELECT 1 FROM identity.role WHERE id = $1 FOR UPDATE`, [id]);
  const r = (await listRoles(tx)).find((x) => x.id === id);
  if (!r) throw new DomainError('NOT_FOUND', 'role not found');
  return r;
}

function assertDelegable(actor: ReadonlySet<string>, codes: readonly string[]): void {
  const over = codes.filter((c) => !actor.has(c));
  if (over.length) throw new DomainError('FORBIDDEN', 'cannot grant permissions you do not hold', { permissions: over });
}

/** Catalogue + licensing state. A permission whose module is not enabled for the franchise is reported `enabled:false` and cannot be newly granted (UC-029). */
export async function listPermissions(tx: Tx): Promise<{ code: string; module: string; description: string; enabled: boolean }[]> {
  const cat = await tx.query<{ code: string; module: string; description: string }>(
    `SELECT code, module, description FROM identity.permission ORDER BY module, code`,
  );
  const ent = (await loadEntitlements(tx, tx.ctx.tenantId)).entitlements;
  const ceiling = await franchiseCeiling(tx); // what the platform allows this franchise to use
  // a franchise-wide switch is never offered for a role or a person
  return cat.rows.map((p) => ({
    ...p,
    enabled: !OPT_IN_PERMISSIONS.includes(p.code) && ent.get(`module.${p.module}`)?.enabled === true && (ceiling === null || ceiling.has(p.code)),
  }));
}

async function validateCodes(tx: Tx, codes: readonly string[], alreadyHeld: ReadonlySet<string>): Promise<void> {
  const cat = await listPermissions(tx);
  const byCode = new Map(cat.map((p) => [p.code, p]));
  const unknown = codes.filter((c) => !byCode.has(c));
  if (unknown.length) throw validationError(unknown.map((c) => ({ field: 'permissions', message: `unknown permission ${c}` })));
  const disabled = codes.filter((c) => !alreadyHeld.has(c) && byCode.get(c)!.enabled !== true);
  if (disabled.length) throw new DomainError('MODULE_NOT_ENABLED', 'a permission belongs to a module that is not enabled', { permissions: disabled });
}

const dupName = (e: unknown): never => {
  if ((e as { code?: string }).code === '23505') throw new DomainError('DUPLICATE', 'a role with this name already exists', { field: 'name' });
  throw e;
};

export async function createRole(
  tx: Tx,
  actor: ReadonlySet<string>,
  input: { name?: unknown; cloneFromRoleId?: unknown; permissions?: unknown },
): Promise<RoleView> {
  const name = parseRoleName(input.name);
  let codes: string[] = [];
  if (input.cloneFromRoleId !== undefined && input.cloneFromRoleId !== null) {
    if (typeof input.cloneFromRoleId !== 'string') throw validationError([{ field: 'cloneFromRoleId', message: 'must be a role id' }]);
    codes = (await getRole(tx, input.cloneFromRoleId)).permissions;
  }
  if (input.permissions !== undefined) codes = parsePermissionCodes(input.permissions);
  await validateCodes(tx, codes, new Set()); // unknown / unlicensed codes are reported first: more useful than a delegation error
  assertDelegable(actor, codes);
  const id = uuidv7();
  await tx.query('SAVEPOINT role_ins');
  try {
    await tx.query(`INSERT INTO identity.role (tenant_id, id, name) VALUES (shared.current_tenant(), $1, $2)`, [id, name]);
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT role_ins');
    dupName(e);
  }
  for (const c of codes)
    await tx.query(`INSERT INTO identity.role_permission (tenant_id, role_id, permission_code) VALUES (shared.current_tenant(), $1, $2)`, [id, c]);
  await writeAudit(tx, { action: 'identity.role.create', targetType: 'identity.role', targetId: id, detail: { name, permissions: codes.length } });
  await writeOutbox(tx, { aggregateType: 'Role', aggregateId: id, eventType: 'RoleChanged', payload: { roleId: id, change: 'created' } });
  return getRole(tx, id);
}

function assertMutable(r: RoleView): void {
  if (r.isSystem) throw new DomainError('SYSTEM_ROLE_IMMUTABLE', 'system roles cannot be changed; clone the role to customise it');
}
function assertVersion(r: RoleView, expected: number): void {
  if (r.version !== expected) throw new DomainError('STALE_VERSION', 'the role was changed by someone else; reload and retry', { currentVersion: r.version });
}

export async function renameRole(tx: Tx, id: string, nameRaw: unknown, expectedVersion: number): Promise<RoleView> {
  const name = parseRoleName(nameRaw);
  const r = await getRole(tx, id, true);
  assertMutable(r);
  assertVersion(r, expectedVersion);
  await tx.query('SAVEPOINT role_up');
  try {
    await tx.query(`UPDATE identity.role SET name = $2, version = version + 1 WHERE id = $1`, [id, name]);
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT role_up');
    dupName(e);
  }
  await writeAudit(tx, { action: 'identity.role.rename', targetType: 'identity.role', targetId: id, detail: { from: r.name, to: name } });
  return getRole(tx, id);
}

/** Deletion is blocked while any user holds the role (UC-028 §3). */
export async function deleteRole(tx: Tx, id: string): Promise<void> {
  const r = await getRole(tx, id, true);
  assertMutable(r);
  if (r.assignedUsers > 0) throw new DomainError('ROLE_IN_USE', 'reassign the users of this role before deleting it', { users: r.assignedUsers });
  await tx.query(`DELETE FROM identity.role_limit WHERE role_id = $1`, [id]);
  await tx.query(`DELETE FROM identity.role_permission WHERE role_id = $1`, [id]);
  await tx.query(`DELETE FROM identity.role WHERE id = $1`, [id]);
  await writeAudit(tx, { action: 'identity.role.delete', targetType: 'identity.role', targetId: id, detail: { name: r.name } });
  await writeOutbox(tx, { aggregateType: 'Role', aggregateId: id, eventType: 'RoleChanged', payload: { roleId: id, change: 'deleted' } });
}

/** Replaces the permission set of a custom role (UC-029): delegation-checked, catalogue-checked, licence-checked, optimistic. Takes effect on the next request. */
export async function setRolePermissions(tx: Tx, actor: ReadonlySet<string>, id: string, permissionsRaw: unknown, expectedVersion: number): Promise<RoleView> {
  const codes = parsePermissionCodes(permissionsRaw);
  const r = await getRole(tx, id, true);
  assertMutable(r);
  assertVersion(r, expectedVersion);
  const held = new Set(r.permissions);
  const added = codes.filter((c) => !held.has(c));
  await validateCodes(tx, codes, held);
  assertDelegable(actor, added);
  await tx.query(`DELETE FROM identity.role_permission WHERE role_id = $1`, [id]);
  for (const c of codes)
    await tx.query(`INSERT INTO identity.role_permission (tenant_id, role_id, permission_code) VALUES (shared.current_tenant(), $1, $2)`, [id, c]);
  await tx.query(`UPDATE identity.role SET version = version + 1 WHERE id = $1`, [id]);
  await writeAudit(tx, {
    action: 'identity.role.permissions',
    targetType: 'identity.role',
    targetId: id,
    detail: { added, removed: r.permissions.filter((c) => !codes.includes(c)) },
  });
  await writeOutbox(tx, { aggregateType: 'Role', aggregateId: id, eventType: 'RoleChanged', payload: { roleId: id, change: 'permissions' } });
  return getRole(tx, id);
}

/** UC-034: replaces the approval limits of a custom role. Unset limits stay unset (what "unset" means for enforcement is open: M02-OD-15). */
export async function setRoleLimits(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<RoleView> {
  const limits = parseLimits(body);
  const r = await getRole(tx, id, true);
  assertMutable(r);
  assertVersion(r, expectedVersion);
  await tx.query(`DELETE FROM identity.role_limit WHERE role_id = $1`, [id]);
  for (const [k, v] of limits)
    await tx.query(`INSERT INTO identity.role_limit (tenant_id, role_id, limit_key, value) VALUES (shared.current_tenant(), $1, $2, $3::numeric)`, [id, k, v]);
  await tx.query(`UPDATE identity.role SET version = version + 1 WHERE id = $1`, [id]);
  await writeAudit(tx, {
    action: 'identity.role.limits',
    targetType: 'identity.role',
    targetId: id,
    detail: { before: r.limits, after: Object.fromEntries(limits) },
  });
  return getRole(tx, id);
}

/** Highest limit among the user's roles for one key, or null when none of the roles defines it (domain services decide what unset means). */
/** `userId` may be the directory user id or the identity-provider subject of the token (RequestContext.actorId): both find the same user (CR-54). */
export async function getEffectiveLimit(tx: Tx, userId: string, key: LimitKey): Promise<string | null> {
  if (!(LIMIT_KEYS as readonly string[]).includes(key)) throw new DomainError('VALIDATION_FAILED', `unknown limit ${key}`);
  const r = await tx.query<{ v: string | null }>(
    `SELECT max(rl.value)::text AS v FROM identity.user_role ur JOIN identity.role_limit rl ON rl.tenant_id = ur.tenant_id AND rl.role_id = ur.role_id
      WHERE (ur.user_id::text = $1::text OR ur.user_id IN (SELECT ua.id FROM identity.user_account ua WHERE ua.keycloak_sub::text = $1::text)) AND rl.limit_key = $2`,
    [userId, key],
  );
  return r.rows[0]?.v ?? null;
}
