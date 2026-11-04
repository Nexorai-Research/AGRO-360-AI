import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { createUser, identityProvisioner, linkIdentity, listRoles } from '#identity';
import type { IdentityProvider, IdpSession } from '#identity';
import { allBranchesExist } from '#org';
import { createApp } from '../src/app.ts';
import { assertBranchAllowed } from '../src/http.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the M02 security surface: IdP-backed sessions / unlock / MFA reset, preferences, policy, devices (header gate), incidents, strict directory mode.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
// Franchise Admin's permissions: identity (M02) plus organisation configuration (M03).
const ALL = new Set([
  'identity.session.view',
  'identity.user.manage',
  'identity.role.manage',
  'identity.security.manage',
  'identity.approval.review',
  'org.config.view',
  'org.company.manage',
  'org.licence.manage',
  'org.licence.override',
  'org.branch.manage',
  'org.warehouse.manage',
  'org.financial_year.manage',
  'org.tax.manage',
  'org.numbering.manage',
  'org.print.manage',
  'org.payment_mode.manage',
  'org.settings.manage',
  'org.document.view',
  'org.document.manage',
  'product.view',
  'product.create',
  'product.update',
  'product.deactivate',
  'product.category.manage',
  'product.brand.manage',
  'product.uom.manage',
  'product.tax.manage',
  'product.barcode',
  'product.import',
  'product.export',
  'product.regulated',
  'pricing.manage',
  'inventory.value.view',
  'inventory.view',
  'inventory.opening',
  'inventory.opening.late',
  'inventory.adjust.create',
  'inventory.adjust.approve',
  'inventory.transfer',
  'inventory.reorder.manage',
  'inventory.batch.manage',
  'inventory.batch.unblock',
  'inventory.batch.extend.approve',
  'inventory.damage',
  'inventory.fefo.override',
  'inventory.jobs.run',
  'purchase.view',
  'purchase.supplier.manage',
  'purchase.supplier.bank.manage',
  'purchase.supplier.bank.verify',
  'purchase.supplier.bank.view',
  'purchase.supplier.ledger.view',
  'purchase.order.create',
  'purchase.order.approve',
  'purchase.order.approve.unlimited',
  'purchase.order.send',
  'purchase.grn.create',
  'purchase.grn.approve_exception',
  'purchase.grn.reverse',
  'purchase.bill.create',
  'purchase.bill.direct',
  'purchase.bill.override',
  'purchase.return.create',
  'purchase.payment.create',
  'purchase.settings.manage',
  'reports.purchase',
  'customer.view',
  'customer.create',
  'customer.update',
  'customer.category.manage',
  'customer.consent',
  'customer.ledger.view',
  'credit.limit.manage',
  'credit.terms.manage',
  'credit.hold',
  'receipt.create',
  'receipt.allocate',
  'reports.receivables',
  'sales.view',
  'sales.pos.use',
  'sales.payment',
  'sales.credit',
  'sales.credit.override',
  'sales.discount',
  'sales.discount.unlimited',
  'sales.below_cost',
  'sales.price.override',
  'sales.price.override.unlimited',
  'sales.batch.override',
  'sales.wholesale',
  'sales.invoice.print',
  'sales.return',
  'sales.return.refund.unlimited',
  'sales.invoice.cancel',
  'sales.settings.manage',
  'pos.shift',
  'pos.dayend',
  'pos.dayend.override',
  'reports.sales',
]);

class FakeIdp implements IdentityProvider {
  calls: string[] = [];
  sessions = new Map<string, IdpSession[]>();
  async createUser() {
    return { sub: uuidv7() };
  }
  async sendInvite() {}
  async setEnabled() {}
  async revokeSessions(sub: string) {
    this.calls.push(`revokeAll:${sub}`);
    this.sessions.set(sub, []);
  }
  async listSessions(sub: string) {
    return this.sessions.get(sub) ?? [];
  }
  async revokeSession(sub: string, id: string) {
    const list = this.sessions.get(sub) ?? [];
    if (!list.some((s) => s.id === id)) return false;
    this.sessions.set(
      sub,
      list.filter((s) => s.id !== id),
    );
    this.calls.push(`revoke:${id}`);
    return true;
  }
  async unlock(sub: string) {
    this.calls.push(`unlock:${sub}`);
  }
  async resetMfa(sub: string) {
    this.calls.push(`mfa:${sub}`);
  }
}

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let strict: Awaited<ReturnType<typeof createApp>>;
let base: string;
let strictBase: string;
let priv: CryptoKey;
const idp = new FakeIdp();

interface F {
  id: string;
  branch: string;
  admin: { sub: string; userId: string; tok: string };
  cashier: { sub: string; userId: string; tok: string };
}
let A: F;
let B: F;

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `SEC${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 50 }));
  const r = await createFranchise(
    pools(db),
    operator(),
    idem(),
    parseCreateFranchise(franchiseBody(plan.versionId)),
    new ProvisionerRegistry().register(identityProvisioner),
  );
  const id = r.created.tenantId;
  const branch = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'MAIN', 'Main')`, [id, branch]);
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const mk = async (username: string, mobile: string, role: string) => {
    const sub = uuidv7();
    const userId = await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ALL, {
        username,
        fullName: `${username} person`,
        mobile,
        roleIds: [roles[role]],
        branchIds: [branch],
      });
      await linkIdentity(tx, u.id, sub);
      return u.id;
    });
    return { sub, userId, tok: await token({ tid: id, roles: [] }, sub) };
  };
  return { id, branch, admin: await mk('owner1', '9000000001', 'franchise_admin'), cashier: await mk('cash1', '9000000002', 'cashier') };
}

interface Resp {
  status: number;
  headers: Headers;
  body: any;
}
async function call(method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}, root = base): Promise<Resp> {
  const res = await fetch(`${root}/api/v1${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

before(async () => {
  db = await createTestDb();
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  const common = {
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  };
  app = await createApp({ ...common, idp });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  strict = await createApp({ ...common, tokenRoleFallback: false });
  await strict.listen(0);
  strictBase = (await strict.getUrl()).replace('[::1]', 'localhost');
  A = await franchise();
  B = await franchise();
});
after(async () => {
  await app.close();
  await strict.close();
  await db.drop();
});

test("sessions: own list is masked; revoking someone else's session is a quiet no-op; logout-all revokes only the caller; admin can see and revoke a user's session", async () => {
  const mine: IdpSession = {
    id: 's-mine',
    ip: '203.0.113.5',
    browser: 'agro360-web',
    startedAt: new Date().toISOString(),
    lastAccessAt: new Date().toISOString(),
  };
  const theirs: IdpSession = { ...mine, id: 's-theirs' };
  idp.sessions.set(A.cashier.sub, [mine]);
  idp.sessions.set(B.cashier.sub, [theirs]);
  const list = await call('GET', '/auth/sessions', A.cashier.tok);
  assert.equal(list.status, 200);
  assert.equal(list.body.items[0].ip, '203.0.*.*');
  assert.equal((await call('DELETE', '/auth/sessions/s-theirs', A.cashier.tok)).status, 204);
  assert.equal(idp.sessions.get(B.cashier.sub)!.length, 1, "another user's session is untouched");
  assert.equal((await call('GET', `/users/${A.cashier.userId}/sessions`, A.cashier.tok)).status, 403, 'cashier cannot inspect sessions of others');
  assert.equal((await call('GET', `/users/${A.cashier.userId}/sessions`, A.admin.tok)).body.items.length, 1);
  assert.equal((await call('GET', `/users/${A.cashier.userId}/sessions`, B.admin.tok)).status, 404, 'another franchise cannot even tell the user exists');
  assert.equal((await call('DELETE', `/users/${A.cashier.userId}/sessions/s-mine`, A.admin.tok)).status, 204);
  assert.equal(idp.sessions.get(A.cashier.sub)!.length, 0);
  assert.equal((await call('POST', '/auth/logout-all', A.cashier.tok)).status, 204);
  assert.ok(idp.calls.includes(`revokeAll:${A.cashier.sub}`));
  assert.ok(!idp.calls.includes(`revokeAll:${B.cashier.sub}`));
});

test('unlock and MFA reset: need a reason, are audited, are admin-only, and never cross franchises', async () => {
  assert.equal((await call('POST', `/users/${A.cashier.userId}:unlock`, A.admin.tok, { reason: 'short' }, key())).status, 400);
  assert.equal((await call('POST', `/users/${A.cashier.userId}:unlock`, A.cashier.tok, { reason: 'unlocking myself please' }, key())).status, 403);
  const u = await call('POST', `/users/${A.cashier.userId}:unlock`, A.admin.tok, { reason: 'caller verified by phone' }, key());
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.ok(idp.calls.includes(`unlock:${A.cashier.sub}`));
  const m = await call('POST', `/users/${A.cashier.userId}:reset-2fa`, A.admin.tok, { reason: 'lost phone, identity checked' }, key());
  assert.equal(m.status, 200);
  assert.ok(idp.calls.includes(`mfa:${A.cashier.sub}`));
  assert.equal((await call('POST', `/users/${A.cashier.userId}:reset-2fa`, B.admin.tok, { reason: 'trying another franchise' }, key())).status, 404);
  const rows = await db.admin.query(
    `SELECT action FROM shared.audit_event WHERE tenant_id = $1 AND action IN ('identity.user.unlock','identity.user.reset2fa')`,
    [A.id],
  );
  assert.equal(rows.rowCount, 2);
  assert.equal(
    (await call('POST', `/users/${A.cashier.userId}:unlock`, A.admin.tok, { reason: 'idp is not set up here' }, key(), strictBase)).status,
    503,
    'without an IdP adapter: explicit 503, never a silent success',
  );
});

test('preferences and security policy over HTTP: own profile only; policy needs identity.security.manage and keeps the source minimums', async () => {
  const put = await call('PUT', '/me/preferences', A.cashier.tok, { language: 'hi', theme: 'dark', defaultBranchId: A.branch }, key());
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal((await call('GET', '/me/preferences', A.cashier.tok)).body.language, 'hi');
  assert.equal((await call('GET', '/me/preferences', B.cashier.tok)).body.language, 'en', "B's cashier has their own, untouched preferences");
  assert.equal((await call('PUT', '/me/preferences', A.cashier.tok, { defaultBranchId: B.branch }, key())).status, 400);
  assert.equal((await call('GET', '/settings/security', A.cashier.tok)).status, 403);
  const pol = await call('PUT', '/settings/security', A.admin.tok, { minLength: 10 }, { ...key(), 'If-Match': '"0"' });
  assert.equal(pol.status, 200, JSON.stringify(pol.body));
  assert.equal(pol.body.version, 1);
  assert.equal((await call('PUT', '/settings/security', A.admin.tok, { minLength: 4 }, { ...key(), 'If-Match': '"1"' })).status, 400);
  assert.equal((await call('PUT', '/settings/security', A.admin.tok, { minLength: 11 }, { ...key(), 'If-Match': '"0"' })).status, 409);
});

test("devices: header gate - registered device works, wrong key and other users' devices are refused, revoke stops the NEXT request, allow-list narrows permissions", async () => {
  const reg = await call('POST', '/devices', A.admin.tok, { name: 'Office laptop', platform: 'DESKTOP' }, key());
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const { device, deviceKey } = reg.body;
  assert.ok(deviceKey.length >= 40);
  const dh = { 'X-Device-Id': device.id, 'X-Device-Key': deviceKey };
  assert.equal((await call('GET', '/users', A.admin.tok, undefined, dh)).status, 200);
  assert.equal((await call('GET', '/users', A.admin.tok, undefined, { 'X-Device-Id': device.id, 'X-Device-Key': 'nope' })).body.title, 'DEVICE_INVALID');
  assert.equal((await call('GET', '/me', A.cashier.tok, undefined, dh)).body.title, 'DEVICE_INVALID', 'a device belongs to ONE user');
  assert.equal((await call('GET', '/devices', A.cashier.tok)).body.items.length, 0, 'devices of others are not listed');
  assert.equal((await call('GET', `/devices?userId=${A.admin.userId}`, A.cashier.tok)).status, 403);

  const narrow = await call('PUT', `/devices/${device.id}/permissions`, A.admin.tok, { permissions: ['identity.session.view'] }, key());
  assert.equal(narrow.status, 200);
  assert.equal((await call('GET', '/users', A.admin.tok, undefined, dh)).status, 403, 'on this device the admin can only use the allowed permissions');
  assert.equal((await call('GET', '/users', A.admin.tok)).status, 200, 'without the device header the user keeps their own permissions');
  assert.equal((await call('POST', `/devices/${device.id}:revoke`, B.admin.tok, { reason: 'trying to revoke foreign device' }, key())).status, 404);
  assert.equal((await call('POST', `/devices/${device.id}:revoke`, A.admin.tok, { reason: 'laptop was stolen today' }, key())).status, 200);
  const after = await call('GET', '/me', A.admin.tok, undefined, dh);
  assert.equal(after.status, 403);
  assert.equal(after.body.title, 'DEVICE_REVOKED');
});

test('security events and incidents over HTTP: admin-only, anomaly rule opens an incident, workflow transitions with If-Match', async () => {
  assert.equal((await call('GET', '/security/incidents', A.cashier.tok)).status, 403);
  for (const ip of ['10.0.0.1', '10.0.0.2', '10.0.0.3', '10.0.0.4', '10.0.0.5']) {
    const r = await call('POST', '/security/events', A.admin.tok, { type: 'LOGIN_FAILED', userId: A.cashier.userId, ip }, key());
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  const inc = (await call('GET', '/security/incidents?status=OPEN', A.admin.tok)).body.items;
  assert.equal(inc.length, 1);
  assert.equal(inc[0].rule, 'login_failed_multi_ip');
  assert.ok((await call('GET', '/security/events?type=LOGIN_FAILED', A.admin.tok)).body.items.every((e: { ip: string }) => e.ip.endsWith('.*.*')));
  const t = await call(
    'POST',
    `/security/incidents/${inc[0].id}:transition`,
    A.admin.tok,
    { status: 'INVESTIGATING' },
    { ...key(), 'If-Match': `"${inc[0].version}"` },
  );
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal(
    (await call('POST', `/security/incidents/${inc[0].id}:transition`, A.admin.tok, { status: 'CLOSED' }, { ...key(), 'If-Match': `"${t.body.version}"` }))
      .status,
    409,
  );
  assert.equal((await call('POST', `/security/incidents/${inc[0].id}/notes`, A.admin.tok, { note: 'user contacted, password reset' }, key())).status, 201);
  assert.equal((await call('GET', `/security/incidents/${inc[0].id}`, B.admin.tok)).status, 404);
  assert.equal((await call('POST', '/security/incidents', A.admin.tok, { title: 'Manual: lost POS tablet', severity: 'LOW' }, key())).status, 201);
});

test('strict directory mode: a tenant token with no directory entry is refused; a provisioned user still works', async () => {
  const stranger = await token({ tid: A.id, roles: ['franchise_admin'] }, uuidv7());
  const r = await call('GET', '/me', stranger, undefined, {}, strictBase);
  assert.equal(r.status, 403);
  assert.equal(r.body.title, 'USER_NOT_PROVISIONED');
  assert.equal((await call('GET', '/me', stranger)).status, 200, 'transitional mode (default in tests) still honours token roles');
  assert.equal((await call('GET', '/me', A.admin.tok, undefined, {}, strictBase)).status, 200);
});

test('branch scope primitive: restricted subjects only reach their branches; unrestricted reach all', () => {
  const sub = (scope: string[]) => ({ userId: 'u', tenantId: 't', roles: [], branchScope: scope });
  const b1 = uuidv7();
  const b2 = uuidv7();
  assert.doesNotThrow(() => assertBranchAllowed(sub([b1]), b1));
  assert.throws(() => assertBranchAllowed(sub([b1]), b2), /FORBIDDEN/);
  assert.doesNotThrow(() => assertBranchAllowed(sub([]), b2));
});

test('franchise audit trail: admin-only, own franchise only, filterable, paged, validated', async () => {
  assert.equal((await call('GET', '/audit', A.cashier.tok)).status, 403);
  const all = await call('GET', '/audit?limit=1', A.admin.tok);
  assert.equal(all.status, 200, JSON.stringify(all.body));
  assert.equal(all.body.items.length, 1);
  assert.ok(all.body.next_cursor, 'more events exist, so a cursor is returned');
  const next = await call('GET', `/audit?limit=1&cursor=${all.body.next_cursor}`, A.admin.tok);
  assert.equal(next.status, 200);
  assert.notEqual(next.body.items[0].id, all.body.items[0].id);
  const bAll = await call('GET', '/audit?limit=200', B.admin.tok);
  const aIds = new Set((await call('GET', '/audit?limit=200', A.admin.tok)).body.items.map((e: { id: string }) => e.id));
  assert.ok(
    bAll.body.items.every((e: { id: string }) => !aIds.has(e.id)),
    'no event of another franchise is visible',
  );
  assert.equal((await call('GET', '/audit?action=Not%20Valid', A.admin.tok)).status, 400);
  assert.equal((await call('GET', '/audit?cursor=junk', A.admin.tok)).status, 400);
  assert.equal((await call('GET', '/audit?from=yesterday', A.admin.tok)).status, 400);
  assert.ok(!('detail' in (all.body.items[0] as object)), 'detail is not exposed');
});
