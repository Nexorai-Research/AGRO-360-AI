// DEV-ONLY: creates the franchise directory (system roles + users linked to the Keycloak dev users) for the two demo tenants, so that tenant tokens are
// authorised by the M02 directory instead of the transitional token-role path (CR-025). Idempotent. Requires `env:seed` and `env:keycloak` first.
import { Pool, assertDeveloperDatabase } from '#db';
import { withTenant } from '#kernel';
import { identityProvisioner, SYSTEM_ROLES } from '#identity';
import { orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { customerProvisioner } from '#customer';
import { DEV_USERS, KEYCLOAK as KC, PG, TENANTS } from './dev-constants.ts';

const base = KC.baseUrl;
const tokenRes = await fetch(`${base}/realms/master/protocol/openid-connect/token`, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams({ grant_type: 'password', client_id: 'admin-cli', username: KC.adminUser, password: KC.adminPassword }),
});
const adminToken = ((await tokenRes.json()) as { access_token: string }).access_token;
const kcUser = async (username: string): Promise<string> => {
  const r = await fetch(`${base}/admin/realms/${KC.realm}/users?username=${encodeURIComponent(username)}&exact=true`, {
    headers: { authorization: `Bearer ${adminToken}` },
  });
  const id = ((await r.json()) as { id: string }[])[0]?.id;
  if (!id) throw new Error(`Keycloak user ${username} not found (run npm run env:keycloak)`);
  return id;
};

// Demo plan + subscriptions (admin connection, DEV ONLY): every module on, every limit unlimited. Without a plan a franchise has NO entitlements (default deny).
const admin = new Pool({ connectionString: PG.adminUrl, max: 1 });
try {
  await assertDeveloperDatabase(admin, process.env.AGRO_DEV_DB_TOKEN); // only YOUR marked developer database
  const MODULES = [
    'catalogue',
    'inventory',
    'procurement',
    'sales',
    'customer',
    'credit',
    'finance',
    'compliance',
    'hr',
    'reporting',
    'comms',
    'ai',
    'integration',
  ];
  const LIMITS = ['branches', 'users', 'devices', 'skus', 'invoices_per_month', 'storage_bytes', 'ai_quota_units', 'messages_per_month'];
  await admin.query('BEGIN');
  let plan = (await admin.query<{ id: string }>(`SELECT id FROM platform.plan WHERE code = 'DEMO'`)).rows[0]?.id;
  let version = plan
    ? (await admin.query<{ id: string }>(`SELECT id FROM platform.plan_version WHERE plan_id = $1 AND version_no = 1`, [plan])).rows[0]?.id
    : undefined;
  if (!plan || !version) {
    plan = (
      await admin.query<{ id: string }>(
        `INSERT INTO platform.plan (id, code, name) VALUES (gen_random_uuid(), 'DEMO', 'Demo (all modules, unlimited)') RETURNING id`,
      )
    ).rows[0]!.id;
    version = (
      await admin.query<{ id: string }>(`INSERT INTO platform.plan_version (id, plan_id, version_no) VALUES (gen_random_uuid(), $1, 1) RETURNING id`, [plan])
    ).rows[0]!.id;
    for (const m of MODULES)
      await admin.query(`INSERT INTO platform.plan_version_entitlement (plan_version_id, key, kind, bool_value) VALUES ($1, $2, 'BOOLEAN', true)`, [
        version,
        `module.${m}`,
      ]);
    for (const l of LIMITS)
      await admin.query(`INSERT INTO platform.plan_version_entitlement (plan_version_id, key, kind, limit_value) VALUES ($1, $2, 'LIMIT', NULL)`, [
        version,
        `limit.${l}`,
      ]);
    await admin.query(`UPDATE platform.plan_version SET status = 'PUBLISHED', published_at = now() WHERE id = $1`, [version]);
  }
  for (const t of TENANTS) {
    const has = await admin.query(`SELECT 1 FROM platform.subscription WHERE tenant_id = $1`, [t.tenant]);
    if (has.rowCount) continue;
    const sid = (
      await admin.query<{ id: string }>(
        `INSERT INTO platform.subscription (tenant_id, id, plan_id, plan_version_id, plan_code, version_no, effective_from, reason) VALUES ($1, gen_random_uuid(), $2, $3, 'DEMO', 1, now(), 'dev seed') RETURNING id`,
        [t.tenant, plan, version],
      )
    ).rows[0]!.id;
    await admin.query(
      `INSERT INTO platform.subscription_entitlement (tenant_id, subscription_id, key, kind, bool_value, limit_value) SELECT $1, $2, key, kind, bool_value, limit_value FROM platform.plan_version_entitlement WHERE plan_version_id = $3`,
      [t.tenant, sid, version],
    );
  }
  await admin.query('COMMIT');
} catch (e) {
  await admin.query('ROLLBACK').catch(() => undefined);
  throw e;
} finally {
  await admin.end();
}

const pool = new Pool({ host: PG.host, port: PG.port, user: PG.appUser, password: PG.appPassword, database: PG.database, max: 2 });
let n = 0;
try {
  for (const t of TENANTS) {
    const ctx = { tenantId: t.tenant, actorId: null, correlationId: 'seed-directory' };
    await withTenant(pool, ctx, (tx) => identityProvisioner.run(tx, { tenantId: t.tenant, franchiseId: t.code, code: t.code }));
    // M03 day-one configuration (profile, financial year, series, tax categories, payment modes) for franchises created before M03 existed.
    await withTenant(pool, ctx, (tx) => orgProvisioner.run(tx, { tenantId: t.tenant, franchiseId: t.code, code: t.code }));
    await withTenant(pool, ctx, (tx) => catalogueProvisioner.run(tx));
    // M08 day-one defaults (customer categories, consent purposes, SLA, starter crops): without them the Customers category filter and the New customer form are empty.
    await withTenant(pool, ctx, (tx) => customerProvisioner.run(tx));
    for (const du of DEV_USERS.filter((u) => u.tenant === t.tenant)) {
      const sub = await kcUser(du.username);
      await withTenant(pool, ctx, async (tx) => {
        const role = await tx.query<{ id: string }>(`SELECT id FROM identity.role WHERE system_key = $1`, [du.roles[0]]);
        if (!role.rows[0]) throw new Error(`system role ${du.roles[0]} missing (known: ${SYSTEM_ROLES.map((r) => r.key).join(', ')})`);
        const mobile = `90000${String(10000 + n++)}`;
        const u = await tx.query<{ id: string }>(
          `INSERT INTO identity.user_account (tenant_id, id, keycloak_sub, username, full_name, mobile, email, status, all_branches)
           VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5, 'ACTIVE', $6)
           ON CONFLICT (keycloak_sub) WHERE keycloak_sub IS NOT NULL DO UPDATE SET status = 'ACTIVE' RETURNING id`,
          [sub, du.username, `${du.first} ${du.last}`, mobile, du.email, du.branches.length === 0],
        );
        const id = u.rows[0]!.id;
        await tx.query(`INSERT INTO identity.user_role (tenant_id, user_id, role_id) VALUES (shared.current_tenant(), $1, $2) ON CONFLICT DO NOTHING`, [
          id,
          role.rows[0].id,
        ]);
        for (const b of du.branches)
          await tx.query(`INSERT INTO identity.user_branch (tenant_id, user_id, branch_id) VALUES (shared.current_tenant(), $1, $2) ON CONFLICT DO NOTHING`, [
            id,
            b,
          ]);
      });
    }
  }
  console.log(`directory seeded for ${TENANTS.length} tenants`);
} finally {
  await pool.end();
}
