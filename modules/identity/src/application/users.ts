import { DomainError, UUID_RE, uuidv7, writeAudit, writeOutbox } from '#kernel';
import type { Tx } from '#kernel';
import { assertWithinLimit } from '#platform';
import { ADMIN_ROLE_KEY, checkBranchScope, parseCreateUser, parsePatchUser, validationError } from '../domain/identity.ts';
import type { FieldError, UserPatch } from '../domain/identity.ts';
import type { BranchDirectory } from './access.ts';

// UC-027 franchise users, UC-030 branch scope. Authentication credentials live in the IdP (Keycloak); this is the franchise's directory entry.
// Created users start PENDING_INVITE; the IdP adapter links the subject (linkIdentity) which activates them. Delivery of the invite is M14/IdP work.

export interface UserView {
  id: string;
  username: string;
  fullName: string;
  mobile: string;
  email: string | null;
  status: 'PENDING_INVITE' | 'ACTIVE' | 'DEACTIVATED';
  allBranches: boolean;
  defaultBranchId: string | null;
  roleIds: string[];
  branchIds: string[];
  version: number;
  createdAt: string;
}

const FIELD_BY_CONSTRAINT: Record<string, string> = {
  user_username_ci_key: 'username',
  user_mobile_key: 'mobile',
  user_email_ci_key: 'email',
  user_sub_key: 'keycloakSub',
};
function conflict(e: unknown): never {
  const pg = e as { code?: string; constraint?: string };
  if (pg.code === '23505') {
    const field = FIELD_BY_CONSTRAINT[pg.constraint ?? ''];
    throw new DomainError('DUPLICATE', `${field ?? 'value'} is already used in this franchise`, field ? { field } : {});
  }
  throw e;
}

const maskedRow = (r: Record<string, unknown>): UserView => ({
  id: r.id as string,
  username: r.username as string,
  fullName: r.full_name as string,
  mobile: r.mobile as string,
  email: (r.email as string | null) ?? null,
  status: r.status as UserView['status'],
  allBranches: r.all_branches as boolean,
  defaultBranchId: (r.default_branch_id as string | null) ?? null,
  roleIds: [],
  branchIds: [],
  version: r.version as number,
  createdAt: (r.created_at as Date).toISOString(),
});

async function load(tx: Tx, ids: readonly string[]): Promise<UserView[]> {
  if (!ids.length) return [];
  const u = await tx.query(`SELECT * FROM identity.user_account WHERE id = ANY($1::uuid[]) ORDER BY created_at, id`, [ids]);
  const roles = await tx.query<{ user_id: string; role_id: string }>(`SELECT user_id, role_id FROM identity.user_role WHERE user_id = ANY($1::uuid[])`, [ids]);
  const brs = await tx.query<{ user_id: string; branch_id: string }>(`SELECT user_id, branch_id FROM identity.user_branch WHERE user_id = ANY($1::uuid[])`, [
    ids,
  ]);
  return u.rows.map((r) => ({
    ...maskedRow(r),
    roleIds: roles.rows.filter((x) => x.user_id === r.id).map((x) => x.role_id),
    branchIds: brs.rows.filter((x) => x.user_id === r.id).map((x) => x.branch_id),
  }));
}

export async function getUser(tx: Tx, id: string): Promise<UserView> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'user not found');
  const u = (await load(tx, [id]))[0];
  if (!u) throw new DomainError('NOT_FOUND', 'user not found'); // another franchise's user is simply invisible (RLS) - indistinguishable from "does not exist"
  return u;
}

export async function listUsers(
  tx: Tx,
  q: { status?: string; q?: string; limit?: string; cursor?: string; order?: string },
): Promise<{ items: UserView[]; next_cursor: string | null }> {
  const errs: FieldError[] = [];
  const where: string[] = [];
  const params: unknown[] = [];
  const bind = (v: unknown) => (params.push(v), `$${params.length}`);
  if (q.status !== undefined) {
    if (!['PENDING_INVITE', 'ACTIVE', 'DEACTIVATED'].includes(q.status)) errs.push({ field: 'status', message: 'is not a valid status' });
    else where.push(`status = ${bind(q.status)}`);
  }
  if (q.q !== undefined) {
    if (q.q.length < 1 || q.q.length > 100) errs.push({ field: 'q', message: 'must be 1-100 characters' });
    else {
      const p = bind(`%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
      where.push(`(full_name ILIKE ${p} ESCAPE '\\' OR username ILIKE ${p} ESCAPE '\\' OR mobile LIKE ${p} ESCAPE '\\')`);
    }
  }
  // oldest first is the long-standing default; `order=newest` puts the people added last at the top (and pages on from there)
  if (q.order !== undefined && q.order !== 'newest' && q.order !== 'oldest') errs.push({ field: 'order', message: 'must be newest or oldest' });
  const newest = q.order === 'newest';
  let limit = 50;
  if (q.limit !== undefined) {
    const n = Number(q.limit);
    if (!Number.isInteger(n) || n < 1 || n > 200) errs.push({ field: 'limit', message: 'must be an integer between 1 and 200' });
    else limit = n;
  }
  if (q.cursor !== undefined) {
    try {
      const c = JSON.parse(Buffer.from(q.cursor, 'base64url').toString('utf8')) as { t: string; id: string };
      if (typeof c.t !== 'string' || !UUID_RE.test(c.id)) throw new Error('bad');
      where.push(`(created_at, id) ${newest ? '<' : '>'} (${bind(c.t)}::timestamptz, ${bind(c.id)}::uuid)`);
    } catch {
      errs.push({ field: 'cursor', message: 'is not a valid cursor' });
    }
  }
  if (errs.length) throw validationError(errs);
  const rows = await tx.query<{ id: string; t: string }>(
    `SELECT id, created_at::text AS t FROM identity.user_account ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at ${newest ? 'DESC' : 'ASC'}, id ${newest ? 'DESC' : 'ASC'} LIMIT ${bind(limit + 1)}`,
    params,
  );
  const page = rows.rows.slice(0, limit);
  const last = page[page.length - 1];
  const loaded = await load(
    tx,
    page.map((r) => r.id),
  );
  const at = new Map(page.map((r, i) => [r.id, i]));
  return {
    items: loaded.sort((a, b) => (at.get(a.id) ?? 0) - (at.get(b.id) ?? 0)), // load() answers oldest first; keep the order asked for
    next_cursor: rows.rows.length > limit && last ? Buffer.from(JSON.stringify({ t: last.t, id: last.id })).toString('base64url') : null,
  };
}

/** Serialises everything that counts users or admins in this franchise (PgBouncer-safe, transaction-scoped). */
async function lockUserSpace(tx: Tx): Promise<void> {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('identity.users:' || shared.current_tenant()::text, 0))`);
}

/** Roles must exist in THIS franchise, and the actor cannot hand out permissions he does not hold (UC-027 §7). */
async function checkRoles(tx: Tx, actor: ReadonlySet<string>, roleIds: readonly string[]): Promise<void> {
  const r = await tx.query<{ id: string }>(`SELECT id FROM identity.role WHERE id = ANY($1::uuid[])`, [roleIds]);
  if (r.rows.length !== roleIds.length) throw validationError([{ field: 'roleIds', message: 'contains a role that does not exist in this franchise' }]);
  const perms = await tx.query<{ permission_code: string }>(`SELECT DISTINCT permission_code FROM identity.role_permission WHERE role_id = ANY($1::uuid[])`, [
    roleIds,
  ]);
  const over = perms.rows.map((p) => p.permission_code).filter((c) => !actor.has(c));
  if (over.length) throw new DomainError('FORBIDDEN', 'cannot assign roles that carry permissions you do not hold', { permissions: over });
}
async function checkBranches(tx: Tx, deps: { branches: BranchDirectory }, ids: readonly string[]): Promise<void> {
  if (ids.length && !(await deps.branches.allExist(tx, ids)))
    throw validationError([{ field: 'branchIds', message: 'contains a branch that does not exist in this franchise' }]);
}

async function adminsRemaining(tx: Tx, excludingUser: string): Promise<number> {
  const r = await tx.query<{ n: string }>(
    `SELECT count(DISTINCT u.id)::text AS n FROM identity.user_account u
       JOIN identity.user_role ur ON ur.tenant_id = u.tenant_id AND ur.user_id = u.id
       JOIN identity.role r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id AND r.system_key = $1
      WHERE u.status <> 'DEACTIVATED' AND u.id <> $2`,
    [ADMIN_ROLE_KEY, excludingUser],
  );
  return Number(r.rows[0]!.n);
}
async function isAdmin(tx: Tx, userId: string): Promise<boolean> {
  const r = await tx.query(`SELECT 1 FROM identity.user_role ur JOIN identity.role r ON r.id = ur.role_id AND r.system_key = $2 WHERE ur.user_id = $1`, [
    userId,
    ADMIN_ROLE_KEY,
  ]);
  return (r.rowCount ?? 0) > 0;
}
/** Last-admin protection (UC-027, M02-OD-08 proposed: applies to deactivation AND role removal, not only self-removal). */
async function assertNotLastAdmin(tx: Tx, userId: string): Promise<void> {
  if ((await isAdmin(tx, userId)) && (await adminsRemaining(tx, userId)) === 0)
    throw new DomainError('LAST_ADMIN', 'a franchise must keep at least one active Franchise Admin');
}

export interface Deps {
  branches: BranchDirectory;
}

export async function createUser(tx: Tx, deps: Deps, actor: ReadonlySet<string>, body: unknown): Promise<UserView> {
  const input = parseCreateUser(body);
  await lockUserSpace(tx);
  // Seats: every user that is not deactivated counts (proposed, M01-OD-07). Checked in the same transaction as the insert, under the lock above.
  const used = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM identity.user_account WHERE status <> 'DEACTIVATED'`);
  await assertWithinLimit(tx, 'limit.users', Number(used.rows[0]!.n));
  await checkRoles(tx, actor, input.roleIds);
  await checkBranches(tx, deps, [...input.branchIds, ...(input.defaultBranchId ? [input.defaultBranchId] : [])]);
  const id = uuidv7();
  await tx.query('SAVEPOINT user_ins');
  try {
    await tx.query(
      `INSERT INTO identity.user_account (tenant_id, id, username, full_name, mobile, email, all_branches, default_branch_id, created_by)
       VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, input.username, input.fullName, input.mobile, input.email, input.allBranches, input.defaultBranchId, tx.ctx.actorId],
    );
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT user_ins');
    conflict(e);
  }
  for (const r of input.roleIds)
    await tx.query(`INSERT INTO identity.user_role (tenant_id, user_id, role_id) VALUES (shared.current_tenant(), $1, $2)`, [id, r]);
  for (const b of input.branchIds)
    await tx.query(`INSERT INTO identity.user_branch (tenant_id, user_id, branch_id) VALUES (shared.current_tenant(), $1, $2)`, [id, b]);
  await writeAudit(tx, {
    action: 'identity.user.create',
    targetType: 'identity.user',
    targetId: id,
    detail: { roles: input.roleIds.length, branches: input.branchIds.length, allBranches: input.allBranches },
  });
  await writeOutbox(tx, { aggregateType: 'User', aggregateId: id, eventType: 'UserCreated', payload: { userId: id, status: 'PENDING_INVITE' } });
  return getUser(tx, id);
}

export async function updateUser(tx: Tx, deps: Deps, actor: ReadonlySet<string>, id: string, body: unknown, expectedVersion: number): Promise<UserView> {
  const patch: UserPatch = parsePatchUser(body);
  await lockUserSpace(tx);
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'user not found');
  const cur = await tx.query<{ version: number; status: string; all_branches: boolean; default_branch_id: string | null; email: string | null }>(
    `SELECT version, status, all_branches, default_branch_id, email FROM identity.user_account WHERE id = $1 FOR UPDATE`,
    [id],
  );
  const row = cur.rows[0];
  if (!row) throw new DomainError('NOT_FOUND', 'user not found');
  if (row.version !== expectedVersion)
    throw new DomainError('STALE_VERSION', 'the user was changed by someone else; reload and retry', { currentVersion: row.version });
  if (row.status === 'DEACTIVATED') throw new DomainError('INVALID_TRANSITION', 'a deactivated user must be reactivated before editing');
  const before = (await load(tx, [id]))[0]!;

  if (patch.roleIds) {
    await checkRoles(tx, actor, patch.roleIds);
    const keepsAdmin = await tx.query(`SELECT 1 FROM identity.role WHERE id = ANY($1::uuid[]) AND system_key = $2`, [patch.roleIds, ADMIN_ROLE_KEY]);
    if (!keepsAdmin.rowCount) await assertNotLastAdmin(tx, id);
  }
  const allBranches = patch.allBranches ?? row.all_branches;
  const branchIds = patch.branchIds ?? before.branchIds;
  const def = patch.defaultBranchId !== undefined ? patch.defaultBranchId : row.default_branch_id;
  const errs: FieldError[] = [];
  checkBranchScope(allBranches, branchIds, def, errs);
  if (errs.length) throw validationError(errs);
  await checkBranches(tx, deps, [...(patch.branchIds ?? []), ...(patch.defaultBranchId ? [patch.defaultBranchId] : [])]);

  await tx.query('SAVEPOINT user_up');
  try {
    await tx.query(
      `UPDATE identity.user_account SET full_name = COALESCE($2, full_name), email = CASE WHEN $3::boolean THEN $4 ELSE email END,
              all_branches = $5, default_branch_id = $6, mobile = COALESCE($7, mobile), version = version + 1, updated_at = now() WHERE id = $1`,
      [id, patch.fullName ?? null, patch.email !== undefined, patch.email ?? null, allBranches, def, patch.mobile ?? null],
    );
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT user_up');
    conflict(e);
  }
  if (patch.roleIds) {
    await tx.query(`DELETE FROM identity.user_role WHERE user_id = $1`, [id]);
    for (const r of patch.roleIds)
      await tx.query(`INSERT INTO identity.user_role (tenant_id, user_id, role_id) VALUES (shared.current_tenant(), $1, $2)`, [id, r]);
  }
  if (patch.branchIds) {
    await tx.query(`DELETE FROM identity.user_branch WHERE user_id = $1`, [id]);
    for (const b of patch.branchIds)
      await tx.query(`INSERT INTO identity.user_branch (tenant_id, user_id, branch_id) VALUES (shared.current_tenant(), $1, $2)`, [id, b]);
  }
  const after = (await load(tx, [id]))[0]!;
  await writeAudit(tx, {
    action: 'identity.user.update',
    targetType: 'identity.user',
    targetId: id,
    detail: {
      fromVersion: before.version,
      roles: patch.roleIds ? { from: before.roleIds, to: after.roleIds } : undefined,
      branches:
        patch.branchIds || patch.allBranches !== undefined ? { from: before.branchIds, to: after.branchIds, allBranches: after.allBranches } : undefined,
      fields: [patch.fullName !== undefined && 'fullName', patch.mobile !== undefined && 'mobile', patch.email !== undefined && 'email'].filter(Boolean), // values are PII: names only
    },
  });
  if (patch.roleIds || patch.branchIds || patch.allBranches !== undefined)
    await writeOutbox(tx, { aggregateType: 'User', aggregateId: id, eventType: 'UserAccessChanged', payload: { userId: id } });
  return after;
}

/** Deactivation takes effect on the next request (the access resolver denies a non-ACTIVE user) and the IdP adapter revokes sessions on UserDeactivated. */
export async function deactivateUser(tx: Tx, id: string, expectedVersion?: number, reason?: string): Promise<UserView> {
  await lockUserSpace(tx);
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'user not found');
  const cur = await tx.query<{ version: number; status: string }>(`SELECT version, status FROM identity.user_account WHERE id = $1 FOR UPDATE`, [id]);
  const row = cur.rows[0];
  if (!row) throw new DomainError('NOT_FOUND', 'user not found');
  if (expectedVersion !== undefined && row.version !== expectedVersion)
    throw new DomainError('STALE_VERSION', 'the user was changed by someone else', { currentVersion: row.version });
  if (row.status === 'DEACTIVATED') throw new DomainError('INVALID_TRANSITION', 'user is already deactivated');
  await assertNotLastAdmin(tx, id);
  await tx.query(`UPDATE identity.user_account SET status = 'DEACTIVATED', deactivated_at = now(), version = version + 1, updated_at = now() WHERE id = $1`, [
    id,
  ]);
  await writeAudit(tx, {
    action: 'identity.user.deactivate',
    targetType: 'identity.user',
    targetId: id,
    detail: { from: row.status, ...(reason ? { reason } : {}) },
  });
  await writeOutbox(tx, { aggregateType: 'User', aggregateId: id, eventType: 'UserDeactivated', payload: { userId: id } });
  return getUser(tx, id);
}

/** Reactivation takes a seat again, so the plan limit is re-checked. Previously revoked IdP sessions are not restored. */
export async function reactivateUser(tx: Tx, id: string): Promise<UserView> {
  await lockUserSpace(tx);
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'user not found');
  const cur = await tx.query<{ status: string; keycloak_sub: string | null }>(
    `SELECT status, keycloak_sub FROM identity.user_account WHERE id = $1 FOR UPDATE`,
    [id],
  );
  const row = cur.rows[0];
  if (!row) throw new DomainError('NOT_FOUND', 'user not found');
  if (row.status !== 'DEACTIVATED') throw new DomainError('INVALID_TRANSITION', 'only a deactivated user can be reactivated');
  const used = await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM identity.user_account WHERE status <> 'DEACTIVATED'`);
  await assertWithinLimit(tx, 'limit.users', Number(used.rows[0]!.n));
  const to = row.keycloak_sub ? 'ACTIVE' : 'PENDING_INVITE';
  await tx.query(`UPDATE identity.user_account SET status = $2, deactivated_at = NULL, version = version + 1, updated_at = now() WHERE id = $1`, [id, to]);
  await writeAudit(tx, { action: 'identity.user.reactivate', targetType: 'identity.user', targetId: id, detail: { to } });
  await writeOutbox(tx, { aggregateType: 'User', aggregateId: id, eventType: 'UserReactivated', payload: { userId: id } });
  return getUser(tx, id);
}

/** IdP adapter command: binds the directory entry to the IdP subject and activates it (first successful sign-in / invite acceptance). */
export async function linkIdentity(tx: Tx, userId: string, sub: string): Promise<UserView> {
  if (!UUID_RE.test(userId) || !UUID_RE.test(sub)) throw validationError([{ field: 'sub', message: 'must be uuids' }]);
  const cur = await tx.query<{ status: string }>(`SELECT status FROM identity.user_account WHERE id = $1 FOR UPDATE`, [userId]);
  if (!cur.rows[0]) throw new DomainError('NOT_FOUND', 'user not found');
  if (cur.rows[0].status === 'DEACTIVATED') throw new DomainError('INVALID_TRANSITION', 'a deactivated user cannot be linked');
  await tx.query('SAVEPOINT link');
  try {
    await tx.query(`UPDATE identity.user_account SET keycloak_sub = $2, status = 'ACTIVE', version = version + 1, updated_at = now() WHERE id = $1`, [
      userId,
      sub,
    ]);
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT link');
    conflict(e);
  }
  await writeAudit(tx, { action: 'identity.user.link', targetType: 'identity.user', targetId: userId });
  return getUser(tx, userId);
}

/**
 * The first Franchise Admin of a franchise, created by the platform console right after the franchise is provisioned. Idempotent: when an active Franchise Admin
 * already exists it is returned instead of making a second one. The login name is `owner` (the sign-in id is `owner@<franchise code>`, see idpUsername).
 */
export async function createFirstAdmin(
  tx: Tx,
  input: { fullName: string; mobile: string; email: string | null },
): Promise<{ userId: string; username: string; created: boolean }> {
  await lockUserSpace(tx);
  const role = (await tx.query<{ id: string }>(`SELECT id FROM identity.role WHERE system_key = $1`, [ADMIN_ROLE_KEY])).rows[0];
  if (!role) throw new DomainError('NOT_READY', 'the Franchise Admin role is not set up yet');
  const have = (
    await tx.query<{ id: string; username: string }>(
      `SELECT u.id, u.username FROM identity.user_account u JOIN identity.user_role ur ON ur.user_id = u.id AND ur.tenant_id = u.tenant_id
        WHERE ur.role_id = $1 AND u.status <> 'DEACTIVATED' ORDER BY u.created_at LIMIT 1`,
      [role.id],
    )
  ).rows[0];
  if (have) return { userId: have.id, username: have.username, created: false };
  const id = uuidv7();
  const username = 'owner';
  await tx.query(
    `INSERT INTO identity.user_account (tenant_id, id, username, full_name, mobile, email, all_branches, default_branch_id, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, true, NULL, $6)`,
    [id, username, input.fullName, input.mobile, input.email ? input.email.toLowerCase() : null, tx.ctx.actorId],
  );
  await tx.query(`INSERT INTO identity.user_role (tenant_id, user_id, role_id) VALUES (shared.current_tenant(), $1, $2)`, [id, role.id]);
  await writeAudit(tx, {
    action: 'identity.user.create',
    targetType: 'identity.user',
    targetId: id,
    detail: { roles: 1, branches: 0, allBranches: true, firstAdmin: true },
  });
  await writeOutbox(tx, { aggregateType: 'User', aggregateId: id, eventType: 'UserCreated', payload: { userId: id, status: 'PENDING_INVITE' } });
  return { userId: id, username, created: true };
}

/** The first active Franchise Admin: the account whose login the platform console can re-issue. */
export async function findPrimaryAdmin(tx: Tx): Promise<{ userId: string; username: string; sub: string | null } | null> {
  const r = await tx.query<{ id: string; username: string; keycloak_sub: string | null }>(
    `SELECT u.id, u.username, u.keycloak_sub FROM identity.user_account u
       JOIN identity.user_role ur ON ur.user_id = u.id AND ur.tenant_id = u.tenant_id
       JOIN identity.role r ON r.id = ur.role_id AND r.system_key = $1
      WHERE u.status <> 'DEACTIVATED' ORDER BY u.created_at LIMIT 1`,
    [ADMIN_ROLE_KEY],
  );
  const x = r.rows[0];
  return x ? { userId: x.id, username: x.username, sub: x.keycloak_sub } : null;
}

/** The IdP subject of a directory user (null until the account is linked). Used by IdP-backed admin actions (unlock, MFA reset, sessions). */
export async function getIdpSubject(tx: Tx, userId: string): Promise<string | null> {
  if (!UUID_RE.test(userId)) throw new DomainError('NOT_FOUND', 'user not found');
  const r = await tx.query<{ keycloak_sub: string | null }>(`SELECT keycloak_sub FROM identity.user_account WHERE id = $1`, [userId]);
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'user not found');
  return r.rows[0].keycloak_sub;
}
