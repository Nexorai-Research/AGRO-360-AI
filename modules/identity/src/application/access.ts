import { ZERO_UUID, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { SYSTEM_ROLES } from '../domain/identity.ts';
import type { Provisioner } from '#platform';

// Access resolution (UC-028/029/030/035): permissions and branch scope are resolved SERVER-SIDE from the franchise's own role assignments, so a custom role
// or a deactivation takes effect on the next request (modulo the API's short cache) without touching the IdP token.

export interface BranchDirectory {
  /** True only if EVERY id is a branch of the current franchise. Provided by M03 (above M02 in the DAG), wired at composition. */
  allExist(tx: Tx, branchIds: readonly string[]): Promise<boolean>;
}

export interface SubjectAccess {
  userId: string;
  status: 'PENDING_INVITE' | 'ACTIVE' | 'DEACTIVATED';
  permissions: string[];
  /** Branch ids to enforce. [] never means "all" here: a user with no branch and no all_branches gets [ZERO_UUID], which matches nothing (fail closed). */
  branchScope: string[];
  allBranches: boolean;
  defaultBranchId: string | null;
  /** True when the franchise's security policy (mfaRequiredRoles) names one of this user's roles: the sign-in must then have used a second factor. */
  mfaRequired: boolean;
}

/** Permissions that every person of every franchise keeps (their own profile and sessions), whatever the platform allows. */
export const BASELINE_PERMISSIONS: readonly string[] = ['identity.session.view'];

/**
 * Switches for the whole franchise, not for roles or people: only a franchise whose list has one gets it, and then everyone in it does. A franchise nobody has
 * restricted does not get these by default.
 */
export const OPT_IN_PERMISSIONS: readonly string[] = ['org.screen_look.choose'];

/** The permissions the platform allows the current franchise to use; null = the franchise is not restricted. */
export async function franchiseCeiling(tx: Tx): Promise<Set<string> | null> {
  const r = await tx.query<{ permission_code: string }>(`SELECT permission_code FROM platform.franchise_feature`);
  if (!r.rows.length) return null;
  return new Set([...r.rows.map((x) => x.permission_code), ...BASELINE_PERMISSIONS]);
}

/** Looks the token subject up in the directory of the CURRENT tenant (RLS). Null = no directory entry (transitional path, CR-025). */
export async function resolveSubjectAccess(tx: Tx, sub: string): Promise<SubjectAccess | null> {
  const u = await tx.query<{ id: string; status: SubjectAccess['status']; all_branches: boolean; default_branch_id: string | null }>(
    `SELECT id, status, all_branches, default_branch_id FROM identity.user_account WHERE keycloak_sub = $1`,
    [sub],
  );
  const row = u.rows[0];
  if (!row) return null;
  if (row.status !== 'ACTIVE')
    return { userId: row.id, status: row.status, permissions: [], branchScope: [ZERO_UUID], allBranches: false, defaultBranchId: null, mfaRequired: false };
  const perms = await tx.query<{ permission_code: string }>(
    `SELECT DISTINCT rp.permission_code FROM identity.user_role ur
       JOIN identity.role_permission rp ON rp.tenant_id = ur.tenant_id AND rp.role_id = ur.role_id WHERE ur.user_id = $1 ORDER BY 1`,
    [row.id],
  );
  // per-person access: a grant adds a permission the roles do not give, a deny takes one away (set on the Access control screen)
  const over = await tx.query<{ permission_code: string; effect: 'GRANT' | 'DENY' }>(
    `SELECT permission_code, effect FROM identity.user_permission_override WHERE user_id = $1`,
    [row.id],
  );
  const effective = new Set(perms.rows.map((p) => p.permission_code));
  for (const o of over.rows) if (o.effect === 'GRANT') effective.add(o.permission_code);
  for (const o of over.rows) if (o.effect === 'DENY') effective.delete(o.permission_code);
  // what the platform allows this franchise to use: a franchise the platform has restricted can never hold a permission outside its list (see migration 0095)
  const ceiling = await franchiseCeiling(tx);
  if (ceiling) for (const c of [...effective]) if (!ceiling.has(c)) effective.delete(c);
  for (const c of OPT_IN_PERMISSIONS) {
    if (ceiling?.has(c)) effective.add(c);
    else effective.delete(c);
  }
  const branches = await tx.query<{ branch_id: string }>(`SELECT branch_id FROM identity.user_branch WHERE user_id = $1`, [row.id]);
  // the policy row may not exist yet: the source default (franchise_admin, accountant) applies then, as the Settings screen shows
  const mfa = await tx.query<{ required: boolean }>(
    `SELECT EXISTS (
        SELECT 1 FROM identity.user_role ur JOIN identity.role r ON r.tenant_id = ur.tenant_id AND r.id = ur.role_id
         WHERE ur.user_id = $1 AND r.system_key = ANY(coalesce((SELECT mfa_required_roles FROM identity.security_policy), ARRAY['franchise_admin','accountant']::text[]))) AS required`,
    [row.id],
  );
  const scope = row.all_branches ? [] : branches.rows.length ? branches.rows.map((b) => b.branch_id) : [ZERO_UUID];
  return {
    userId: row.id,
    status: row.status,
    permissions: [...effective].sort(),
    branchScope: scope,
    allBranches: row.all_branches,
    defaultBranchId: row.default_branch_id,
    mfaRequired: mfa.rows[0]?.required ?? false,
  };
}

/**
 * UC-003 provisioner: creates the franchise's system roles and their default permissions. Idempotent and additive: existing roles and any later
 * customisation (custom roles, assignments) are never overwritten. Register it in M01's ProvisionerRegistry at composition time.
 */
export const identityProvisioner: Provisioner = {
  key: 'identity.defaults',
  templateVersion: '1',
  async run(tx) {
    for (const r of SYSTEM_ROLES) {
      await tx.query(
        `INSERT INTO identity.role (tenant_id, id, name, is_system, system_key) VALUES (shared.current_tenant(), $3, $1, true, $2) ON CONFLICT DO NOTHING`,
        [r.name, r.key, uuidv7()],
      );
      for (const code of r.permissions) {
        await tx.query(
          `INSERT INTO identity.role_permission (tenant_id, role_id, permission_code)
           SELECT tenant_id, id, $2 FROM identity.role WHERE system_key = $1 ON CONFLICT DO NOTHING`,
          [r.key, code],
        );
      }
    }
  },
};
