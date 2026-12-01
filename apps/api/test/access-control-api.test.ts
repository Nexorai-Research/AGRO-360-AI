import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry } from '#platform';
import { identityProvisioner, linkIdentity } from '#identity';
import type { IdentityProvider } from '#identity';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { publishedPlan, fullEntitlements } from '../../../tests/helpers/platform.ts';

// The owner's login as the platform console sees it (login id, issued password kept sealed, "changed by the owner", switched off and on again by the owner and the console), and access
// control per person (a grant adds a permission, a deny removes one, guarded against lock-out and escalation).
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';

class FakeIdp implements IdentityProvider {
  users = new Map<string, { username: string; enabled: boolean; pwAt: Date | null; password: string | null }>();
  async createUser(u: { username: string }) {
    const sub = uuidv7();
    this.users.set(sub, { username: u.username, enabled: true, pwAt: null, password: null });
    return { sub };
  }
  async sendInvite() {}
  async setTemporaryPassword(sub: string, password: string) {
    const u = this.users.get(sub)!;
    u.password = password;
    u.pwAt = new Date();
  }
  async passwordSetAt(sub: string) {
    return this.users.get(sub)?.pwAt ?? null;
  }
  async setEnabled(sub: string, enabled: boolean) {
    this.users.get(sub)!.enabled = enabled;
  }
  async revokeSessions() {}
  async listSessions() {
    return [];
  }
  async revokeSession() {
    return false;
  }
  async unlock() {}
  async resetMfa() {}
}

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
const idp = new FakeIdp();
const tok = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
let opTok: string;
let supportTok: string;

before(async () => {
  db = await createTestDb();
  await publishedPlan(db, 'ACC', fullEntitlements());
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    provisioners: new ProvisionerRegistry().register(identityProvisioner),
    idp,
    kycKey: Buffer.alloc(32, 7).toString('base64'),
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  opTok = await tok({ roles: ['platform_admin'] }, uuidv7());
  supportTok = await tok({ roles: ['platform_support'] }, uuidv7());
});
after(async () => {
  await app.close();
  await db.drop();
});

async function call(method: string, path: string, t: string, body?: unknown, extra: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${t}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...extra },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });
let seq = 0;

/** A franchise made the way the console makes one: returns its id, the owner's login id and the owner's token. */
async function newFranchise(openAll = true) {
  seq++;
  const r = await call(
    'POST',
    '/platform/franchises',
    opTok,
    {
      legalName: `Access Traders ${seq} Pvt Ltd`,
      displayName: `Access ${seq}`,
      businessType: 'Agro input retailer',
      stateCode: '27',
      contact: { fullName: 'Asha Owner', mobile: `98765432${String(10 + seq)}`, email: `own${seq}@example.test` },
    },
    key(),
  );
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const c = r.body.adminCredentials;
  const ownerSub = [...idp.users].find(([, u]) => u.username === c.loginId)![0];
  // a new franchise starts with the Administration menu only; the tests that need the rest ask for it
  if (openAll) {
    const acc = await call('GET', `/platform/franchises/${r.body.id}/access`, opTok);
    const put = await call('PUT', `/platform/franchises/${r.body.id}/access`, opTok, { permissions: acc.body.catalogue.map((p: { code: string }) => p.code) });
    assert.equal(put.status, 200, JSON.stringify(put.body));
  }
  return {
    id: r.body.id as string,
    loginId: c.loginId as string,
    password: c.temporaryPassword as string,
    ownerSub,
    ownerTok: await tok({ tid: r.body.id, roles: ['franchise_admin'] }, ownerSub),
  };
}

test('the console keeps the owner login: the id and the issued password (sealed), shown to an operator who may see contact data, every look audited', async () => {
  const f = await newFranchise();
  const list = await call('GET', `/platform/franchises?q=Access%20${seq}`, opTok);
  const row = list.body.items.find((x: { id: string }) => x.id === f.id);
  assert.equal(row.adminLogin.loginId, f.loginId);
  assert.equal(row.adminLogin.passwordStatus, 'TEMPORARY');
  assert.equal(row.adminLogin.state, 'ACTIVE');
  assert.ok(!JSON.stringify(list.body).includes(f.password), 'the password is never in a list');
  const raw = await db.admin.query(`SELECT password_enc FROM platform.franchise_admin_login WHERE tenant_id = $1`, [f.id]);
  assert.ok(!raw.rows[0].password_enc.toString('utf8').includes(f.password), 'stored sealed, not as text');
  assert.equal((await call('GET', `/platform/franchises/${f.id}/admin-login`, supportTok)).status, 403, 'support cannot see it');
  const shown = await call('GET', `/platform/franchises/${f.id}/admin-login`, opTok);
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  assert.equal(shown.body.password, f.password);
  assert.equal(shown.body.adminLogin.loginId, f.loginId);
  const audit = await db.admin.query(
    `SELECT count(*)::int AS n FROM platform.audit_event WHERE tenant_id = $1 AND action = 'platform.franchise.admin_password_viewed'`,
    [f.id],
  );
  assert.equal(audit.rows[0].n, 1);
  // a new login replaces the stored password
  const again = await call('POST', `/platform/franchises/${f.id}:issue-admin-login`, opTok, {});
  assert.equal(again.status, 201);
  assert.equal((await call('GET', `/platform/franchises/${f.id}/admin-login`, opTok)).body.password, again.body.temporaryPassword);
});

test('when the owner chooses their own password it is wiped and only the date is kept: the console shows "changed", never the new password', async () => {
  const f = await newFranchise();
  idp.users.get(f.ownerSub)!.pwAt = new Date(Date.now() + 10_000); // the owner changed it at the identity provider
  const d = await call('GET', `/platform/franchises/${f.id}`, opTok);
  assert.equal(d.body.adminLogin.passwordStatus, 'CHANGED');
  assert.ok(d.body.adminLogin.passwordChangedAt);
  const shown = await call('GET', `/platform/franchises/${f.id}/admin-login`, opTok);
  assert.equal(shown.body.password, null);
  const raw = await db.admin.query(`SELECT password_enc FROM platform.franchise_admin_login WHERE tenant_id = $1`, [f.id]);
  assert.equal(raw.rows[0].password_enc, null, 'the issued password is gone');
});

test('the owner switches their own account off (three confirmations), the console sees it and switches it back on, and the same login works again', async () => {
  const f = await newFranchise();
  assert.equal((await call('GET', '/me', f.ownerTok)).status, 200);
  assert.equal((await call('POST', '/me/deactivate-account', f.ownerTok, { confirmations: 2 }, key())).status, 400, 'all three confirmations are needed');
  const off = await call('POST', '/me/deactivate-account', f.ownerTok, { confirmations: 3 }, key());
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(idp.users.get(f.ownerSub)!.enabled, false, 'the login is switched off at the identity provider');
  assert.equal((await call('GET', '/me', f.ownerTok)).status, 403, 'and the franchise stops answering them at once');
  const row = (await call('GET', `/platform/franchises?q=Access%20${seq}`, opTok)).body.items.find((x: { id: string }) => x.id === f.id);
  assert.equal(row.adminLogin.state, 'DEACTIVATED_BY_OWNER');
  assert.ok(row.adminLogin.stateChangedAt);
  const audit = await db.admin.query(`SELECT count(*)::int AS n FROM shared.audit_event WHERE tenant_id = $1 AND action = 'identity.user.self_deactivate'`, [
    f.id,
  ]);
  assert.equal(audit.rows[0].n, 1);
  // only the console can switch it on, and only when it is off
  assert.equal((await call('POST', `/platform/franchises/${f.id}:activate-admin`, supportTok, {}, key())).status, 403);
  const on = await call('POST', `/platform/franchises/${f.id}:activate-admin`, opTok, {}, key());
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.adminLogin.state, 'ACTIVE');
  assert.equal(idp.users.get(f.ownerSub)!.enabled, true);
  assert.equal((await call('GET', '/me', f.ownerTok)).status, 200, 'the same login works again');
  assert.equal((await call('POST', `/platform/franchises/${f.id}:activate-admin`, opTok, {}, key())).status, 409, 'nothing to switch on now');
});

test('access control per person: a grant adds, a deny removes, the owner keeps full access, nobody edits themselves, nobody grants what they do not hold', async () => {
  const f = await newFranchise();
  const roles = (await call('GET', '/roles', f.ownerTok)).body.items as { id: string; systemKey: string | null }[];
  const cashierRole = roles.find((r) => r.systemKey === 'cashier')!.id;
  const make = async (username: string, mobile: string) => {
    const c = await call('POST', '/users', f.ownerTok, { username, fullName: `Staff ${username}`, mobile, roleIds: [cashierRole], allBranches: true }, key());
    assert.equal(c.status, 201, JSON.stringify(c.body));
    const sub = uuidv7();
    await withTenant(db.app, { tenantId: f.id, actorId: uuidv7(), correlationId: 't' }, (tx) => linkIdentity(tx, c.body.id, sub));
    return { id: c.body.id as string, tok: await tok({ tid: f.id, roles: ['cashier'] }, sub) };
  };
  const u = await make('till.one', '9111111101');
  const view = await call('GET', `/users/${u.id}/access`, f.ownerTok);
  assert.equal(view.status, 200);
  assert.equal(view.body.fullAccess, false);
  assert.ok(view.body.fromRole.includes('sales.view') && !view.body.fromRole.includes('inventory.value.view'));
  assert.equal((await call('GET', '/inventory/valuation', u.tok)).status, 403, 'a cashier cannot see stock value');
  // grant one, take one away
  const want = [...view.body.effective.filter((c: string) => c !== 'sales.view'), 'inventory.value.view'];
  const set = await call('PUT', `/users/${u.id}/access`, f.ownerTok, { permissions: want }, key());
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.deepEqual(set.body.granted, ['inventory.value.view']);
  assert.deepEqual(set.body.denied, ['sales.view']);
  assert.equal((await call('GET', '/inventory/valuation', u.tok)).status, 200, 'the grant works at once');
  assert.equal((await call('GET', '/sales/invoices?limit=1', u.tok)).status, 403, 'the deny works at once');
  // the same wanted set again changes nothing; the role's own list is untouched
  const roleAfter = (await call('GET', '/roles', f.ownerTok)).body.items.find((r: { id: string }) => r.id === cashierRole);
  assert.ok(roleAfter.permissions.includes('sales.view'));
  // back to the role
  const reset = await call('PUT', `/users/${u.id}/access`, f.ownerTok, { permissions: view.body.fromRole }, key());
  assert.deepEqual([reset.body.granted, reset.body.denied], [[], []]);
  assert.equal((await call('GET', '/inventory/valuation', u.tok)).status, 403);
  // guards
  const me = (await call('GET', '/users?limit=200', f.ownerTok)).body.items.find((x: { username: string }) => x.username === 'owner');
  assert.equal((await call('PUT', `/users/${me.id}/access`, f.ownerTok, { permissions: [] }, key())).status, 403, 'nobody changes their own access');
  const adminRole = roles.find((r) => r.systemKey === 'franchise_admin')!.id;
  const second = await call(
    'POST',
    '/users',
    f.ownerTok,
    { username: 'admin.two', fullName: 'Second Admin', mobile: '9111111103', roleIds: [adminRole], allBranches: true },
    key(),
  );
  assert.equal(
    (await call('PUT', `/users/${second.body.id}/access`, f.ownerTok, { permissions: [] }, key())).status,
    409,
    'a Franchise Admin has full access by role',
  );
  assert.equal((await call('PUT', `/users/${u.id}/access`, f.ownerTok, { permissions: ['nope.nothing'] }, key())).status, 400);
  assert.equal((await call('PUT', `/users/${u.id}/access`, u.tok, { permissions: [] }, key())).status, 403, 'a cashier cannot manage access');
  // a manager may hand out only what they hold
  const mgrRole = roles.find((r) => r.systemKey === 'branch_manager')!.id;
  const m = await call(
    'POST',
    '/users',
    f.ownerTok,
    { username: 'mgr.one', fullName: 'Manager One', mobile: '9111111102', roleIds: [mgrRole], allBranches: true },
    key(),
  );
  const mSub = uuidv7();
  await withTenant(db.app, { tenantId: f.id, actorId: uuidv7(), correlationId: 't' }, (tx) => linkIdentity(tx, m.body.id, mSub));
  const mgrCan = (await call('GET', `/users/${m.body.id}/access`, f.ownerTok)).body.effective as string[];
  assert.ok(mgrCan.includes('identity.user.manage') === false);
  // give the manager the right to manage users, then they try to grant something they do not hold themselves
  await call('PUT', `/users/${m.body.id}/access`, f.ownerTok, { permissions: [...mgrCan, 'identity.user.manage'] }, key());
  const mTok = await tok({ tid: f.id, roles: ['branch_manager'] }, mSub);
  const escalate = await call('PUT', `/users/${u.id}/access`, mTok, { permissions: [...view.body.fromRole, 'finance.account.manage'] }, key());
  assert.equal(escalate.status, 403, JSON.stringify(escalate.body));
});

test('no plan is chosen: a new franchise starts with Administration only, and the platform decides what else its people can use (menus, pages, single features)', async () => {
  const f = await newFranchise(false);
  const start = await call('GET', `/platform/franchises/${f.id}/access`, opTok);
  assert.equal(start.status, 200, JSON.stringify(start.body));
  assert.equal(start.body.restricted, true);
  assert.ok(start.body.allowed.includes('identity.user.manage') && !start.body.allowed.includes('sales.view'));
  assert.ok(start.body.catalogue.length > 200 && !('plan' in start.body));
  // the owner has the role's permissions, but only inside what the platform allows
  const mine = (await call('GET', '/me', f.ownerTok)).body;
  assert.ok(mine.permissions.includes('identity.user.manage'));
  assert.ok(!mine.permissions.includes('sales.view'), 'sales is not allowed yet');
  assert.equal((await call('GET', '/sales/invoices?limit=1', f.ownerTok)).status, 403);
  // the franchise cannot hand out what it does not have: the catalogue it sees marks the rest as not enabled
  const seen = (await call('GET', '/permissions', f.ownerTok)).body.items as { code: string; enabled: boolean }[];
  assert.equal(seen.find((p) => p.code === 'sales.view')!.enabled, false);
  assert.equal(seen.find((p) => p.code === 'identity.user.manage')!.enabled, true);
  // only the platform changes it, with the right permission
  assert.equal((await call('PUT', `/platform/franchises/${f.id}/access`, supportTok, { permissions: ['sales.view'] }, key())).status, 403);
  assert.equal((await call('PUT', `/platform/franchises/${f.id}/access`, opTok, { permissions: ['nope.nothing'] }, key())).status, 400);
  assert.equal((await call('PUT', `/franchise-access`, f.ownerTok, { permissions: ['sales.view'] }, key())).status, 404);
  // give the sales menu: the owner sees it on the next request
  const sales = start.body.catalogue
    .filter((p: { code: string }) => /^(sales|pos|receipt)\./.test(p.code) || p.code === 'inventory.view')
    .map((p: { code: string }) => p.code);
  const put = await call('PUT', `/platform/franchises/${f.id}/access`, opTok, { permissions: [...start.body.allowed, ...sales] }, key());
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.ok((await call('GET', '/me', f.ownerTok)).body.permissions.includes('sales.view'));
  assert.equal((await call('GET', '/sales/invoices?limit=1', f.ownerTok)).status, 200);
  // take everything but the baseline away: nothing is left to use
  assert.equal((await call('PUT', `/platform/franchises/${f.id}/access`, opTok, { permissions: [] }, key())).status, 200);
  const none = (await call('GET', '/me', f.ownerTok)).body.permissions as string[];
  assert.deepEqual(none, ['identity.session.view']);
  const audit = await db.admin.query(
    `SELECT count(*)::int AS n FROM platform.audit_event WHERE tenant_id = $1 AND action = 'platform.franchise.access.update'`,
    [f.id],
  );
  assert.ok(audit.rows[0].n >= 3);
});

test('screen look: off for a franchise until the platform switches it on, also for a franchise with no feature list', async () => {
  const LOOK = 'org.screen_look.choose';
  const f = await newFranchise(false);
  const mine = async () => (await call('GET', '/me', f.ownerTok)).body.permissions as string[];
  const start = (await call('GET', `/platform/franchises/${f.id}/access`, opTok)).body;
  assert.ok(
    start.catalogue.some((p: { code: string }) => p.code === LOOK),
    'the platform can see the switch',
  );
  assert.ok(!start.allowed.includes(LOOK) && !(await mine()).includes(LOOK), 'a new franchise does not start with it');
  assert.equal((await call('PUT', `/platform/franchises/${f.id}/access`, opTok, { permissions: [...start.allowed, LOOK] }, key())).status, 200);
  assert.ok((await mine()).includes(LOOK), 'switched on');
  // it is a franchise-wide switch: no role holds it, and the franchise is not offered it for a role or a person
  const roles = (await call('GET', '/roles', f.ownerTok)).body.items as { permissions: string[] }[];
  assert.ok(roles.every((r) => !r.permissions.includes(LOOK)));
  const offered = (await call('GET', '/permissions', f.ownerTok)).body.items as { code: string; enabled: boolean }[];
  assert.equal(offered.find((p) => p.code === LOOK)!.enabled, false);
  // a franchise made before feature lists existed has none: everything else is allowed, this one is not
  await db.admin.query(`DELETE FROM platform.franchise_feature WHERE tenant_id = $1`, [f.id]);
  const open = (await call('GET', `/platform/franchises/${f.id}/access`, opTok)).body;
  assert.equal(open.restricted, false);
  assert.ok(open.allowed.includes('sales.view') && !open.allowed.includes(LOOK));
  assert.ok((await mine()).includes('sales.view') && !(await mine()).includes(LOOK));
});
