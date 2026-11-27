import type { webcrypto } from 'node:crypto';
import { generateKeyPair, SignJWT } from 'jose';
import { createUser, identityProvisioner, linkIdentity, listRoles } from '#identity';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { allBranchesExist, orgProvisioner } from '#org';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';
import { startFakeProvider } from '../../../tests/helpers/reasoning-standin.ts';

// WP-F0: a real API (real database, real guards, real row-level security) with a fake reasoning provider on loopback and any number of franchises and users per role. Used by the assistant's
// foundation tests; it never touches the development database (createTestDb refuses anything but the disposable cluster).
type CryptoKey = webcrypto.CryptoKey;
export const ISS = 'http://issuer.test/realms/agro360';
export const AUD = 'agro360-api';

export interface Harness {
  db: TestDb;
  base: string;
  provider: Awaited<ReturnType<typeof startFakeProvider>>;
  tenants: string[];
  /** A signed-in person of that role in that franchise (a new person each call): the token and the directory user id. */
  person(tenantIndex: number, role: string): Promise<{ token: string; userId: string; sub: string }>;
  /** The permissions a system role really holds in that franchise (read from the directory, which is what the API enforces; owning modules add codes to the seeded lists). */
  rolePermissions(tenantIndex: number, role: string): Promise<Set<string>>;
  /** A token for the same subject with other claims (wrong audience, no expiry, ...). */
  forge(claims: Record<string, unknown>, sub: string, opts?: { aud?: string; iss?: string; exp?: string }): Promise<string>;
  close(): Promise<void>;
}

export async function startAssistantHarness(
  opts: { tenants?: number; assistant?: 'configured' | 'none'; allowWrites?: boolean; chatReceiptLimit?: string | null } = {},
): Promise<Harness> {
  const db = await createTestDb();
  const provider = await startFakeProvider();
  const pair = await generateKeyPair('RS256');
  const priv: CryptoKey = pair.privateKey;
  const forge: Harness['forge'] = (claims, sub, o = {}) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(o.iss ?? ISS)
      .setAudience(o.aud ?? AUD)
      .setSubject(sub)
      .setIssuedAt()
      .setExpirationTime(o.exp ?? '5m')
      .sign(priv);
  const app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    tokenRoleFallback: false,
    aiSecret: 'api-foundation-secret-'.padEnd(40, 'x'),
    assistant:
      opts.assistant === 'none'
        ? undefined
        : {
            provider: 'api',
            apiKey: 'test-key',
            model: 'test-model',
            baseUrl: provider.url,
            cliPath: '',
            allowWrites: opts.allowWrites !== false,
            chatReceiptLimit: opts.chatReceiptLimit ?? null,
          },
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  const base = (await app.getUrl()).replace('[::1]', 'localhost');
  const plan = await publishedPlan(db, `AIF${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 60, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
  const tenants: string[] = [];
  const roleIds: Record<string, string>[] = [];
  for (let i = 0; i < (opts.tenants ?? 1); i++) {
    const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
    tenants.push(r.created.tenantId);
    const ctx = { tenantId: r.created.tenantId, actorId: uuidv7(), correlationId: 'seed' };
    roleIds.push(Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id])));
  }
  const rolePermissions: Harness['rolePermissions'] = async (tenantIndex, role) => {
    const ctx = { tenantId: tenants[tenantIndex]!, actorId: uuidv7(), correlationId: 'perm' };
    const r = await withTenant(db.app, ctx, (tx) =>
      tx.query<{ permission_code: string }>(`SELECT DISTINCT permission_code FROM identity.role_permission WHERE role_id = $1`, [roleIds[tenantIndex]![role]]),
    );
    return new Set(r.rows.map((x) => x.permission_code));
  };
  let n = 0;
  const person: Harness['person'] = async (tenantIndex, role) => {
    n++;
    const tenant = tenants[tenantIndex]!;
    const sub = uuidv7();
    const ctx = { tenantId: tenant, actorId: uuidv7(), correlationId: 'seed' };
    // set-up actor: holds every permission of every system role (an admin cannot hand out a code it does not hold, and some roles carry codes the admin does not)
    const adminPerms = new Set<string>();
    for (const key of Object.keys(roleIds[tenantIndex]!)) for (const c of await rolePermissions(tenantIndex, key)) adminPerms.add(c);
    const user = await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, adminPerms, {
        username: `u${n}${role}`.slice(0, 30),
        fullName: `Person ${n}`,
        mobile: `9${String(100000000 + n).padStart(9, '0')}`,
        roleIds: [roleIds[tenantIndex]![role]!],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
      return u;
    });
    return { token: await forge({ tid: tenant, roles: [role] }, sub), userId: user.id, sub };
  };
  return {
    db,
    base,
    provider,
    tenants,
    person,
    rolePermissions,
    forge,
    async close() {
      await app.close();
      await provider.close();
      await db.drop();
    },
  };
}
