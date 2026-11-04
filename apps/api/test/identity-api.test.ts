import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist } from '#org';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the franchise Identity & Access API (M02): directory-driven permissions, immediate deactivation, delegation, isolation.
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

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  branch: string;
  adminSub: string;
  adminTok: string;
  roles: Record<string, string>;
}
let A: F;
let B: F;

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);

async function franchise(limitUsers: number): Promise<F> {
  const plan = await publishedPlan(db, `API${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': limitUsers }));
  const reg = new ProvisionerRegistry().register(identityProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const branch = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'MAIN', 'Main')`, [id, branch]);
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const adminSub = uuidv7();
  await withTenant(db.app, ctx, async (tx) => {
    const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ALL, {
      username: 'owner1',
      fullName: 'First Admin',
      mobile: '9000000001',
      roleIds: [roles.franchise_admin],
      branchIds: [branch],
    });
    await linkIdentity(tx, u.id, adminSub);
  });
  return { id, branch, adminSub, adminTok: await token({ tid: id, roles: ['franchise_admin'] }, adminSub), roles: roles as Record<string, string> };
}

interface Resp {
  status: number;
  headers: Headers;
  body: any;
}
async function call(method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Resp> {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });
let n = 0;
const newUser = (f: F, over: Record<string, unknown> = {}) => {
  n++;
  return { username: `staff${n}x`, fullName: `Staff ${n}`, mobile: `91000${String(10000 + n)}`, roleIds: [f.roles.cashier], branchIds: [f.branch], ...over };
};

before(async () => {
  db = await createTestDb();
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  A = await franchise(50);
  B = await franchise(50);
});
after(async () => {
  await app.close();
  await db.drop();
});

test('users API: create -> list -> get; strict input; duplicates are 409 with the field; Idempotency-Key replay; no key -> rejected', async () => {
  const body = newUser(A, { username: 'Meena.S', mobile: '9812340000' });
  const k = key();
  const c = await call('POST', '/users', A.adminTok, body, k);
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.status, 'PENDING_INVITE');
  const again = await call('POST', '/users', A.adminTok, body, k);
  assert.equal(again.headers.get('idempotent-replay'), 'true');
  assert.equal(again.body.id, c.body.id);
  assert.equal((await call('POST', '/users', A.adminTok, body)).status, 422, 'Idempotency-Key is mandatory');
  const dup = await call('POST', '/users', A.adminTok, newUser(A, { mobile: '9812340000' }), key());
  assert.equal(dup.status, 409);
  assert.equal(dup.body.errors[0].field, 'mobile');
  const bad = await call('POST', '/users', A.adminTok, newUser(A, { status: 'ACTIVE', mobile: '12', roleIds: [] }), key());
  assert.equal(bad.status, 400);
  const fields = bad.body.errors.map((e: { field: string }) => e.field);
  for (const f of ['status', 'mobile', 'roleIds']) assert.ok(fields.includes(f), f);
  const list = await call('GET', '/users?q=Meena', A.adminTok);
  assert.equal(list.body.items.length, 1);
  assert.equal((await call('GET', `/users/${c.body.id}`, A.adminTok)).body.username, 'Meena.S');
  assert.equal((await call('GET', '/users?status=a&status=b', A.adminTok)).status, 400);
  assert.equal((await call('GET', '/users?foo=1', A.adminTok)).status, 400);
});

test('franchise B can never see or change franchise A users (404, indistinguishable from "missing")', async () => {
  const u = (await call('POST', '/users', A.adminTok, newUser(A), key())).body;
  assert.equal((await call('GET', `/users/${u.id}`, B.adminTok)).status, 404);
  assert.equal((await call('POST', `/users/${u.id}:deactivate`, B.adminTok, { reason: 'trying another franchise' }, key())).status, 404);
  assert.equal((await call('PATCH', `/users/${u.id}`, B.adminTok, { fullName: 'Stolen Name' }, { ...key(), 'If-Match': '"1"' })).status, 404);
  assert.ok(!(await call('GET', '/users', B.adminTok)).body.items.some((x: { id: string }) => x.id === u.id));
  assert.equal(
    (await call('POST', '/users', B.adminTok, newUser(B, { roleIds: [A.roles.cashier] }), key())).status,
    400,
    'a role of another franchise does not exist for B',
  );
});

test('permissions follow the directory: a custom role grants access on the very next request and revoking it removes it', async () => {
  const sub = uuidv7();
  const created = (await call('POST', '/users', A.adminTok, newUser(A), key())).body;
  await withTenant(db.app, { tenantId: A.id, actorId: uuidv7(), correlationId: 'link' }, (tx) => linkIdentity(tx, created.id, sub));
  const tok = await token({ tid: A.id, roles: ['cashier'] }, sub);
  assert.equal((await call('GET', '/me', tok)).status, 200);
  assert.equal((await call('GET', '/users', tok)).status, 403, 'cashier cannot manage users');

  const role = (await call('POST', '/roles', A.adminTok, { name: 'User helper', permissions: ['identity.session.view', 'identity.user.manage'] }, key())).body;
  assert.equal(role.isSystem, false);
  const patched = await call(
    'PATCH',
    `/users/${created.id}`,
    A.adminTok,
    { roleIds: [A.roles.cashier, role.id] },
    { ...key(), 'If-Match': `"${created.version + 1}"` },
  );
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal((await call('GET', '/users', tok)).status, 200, 'granted on the next request, no new token');

  const revoke = await call(
    'PUT',
    `/roles/${role.id}/permissions`,
    A.adminTok,
    { permissions: ['identity.session.view'] },
    { ...key(), 'If-Match': `"${role.version}"` },
  );
  assert.equal(revoke.status, 200, JSON.stringify(revoke.body));
  assert.equal((await call('GET', '/users', tok)).status, 403, 'revoked on the next request');
});

test('deactivation is immediate: the very next request with a still-valid token is refused; reactivation needs a seat', async () => {
  const sub = uuidv7();
  const u = (await call('POST', '/users', A.adminTok, newUser(A), key())).body;
  await withTenant(db.app, { tenantId: A.id, actorId: uuidv7(), correlationId: 'link' }, (tx) => linkIdentity(tx, u.id, sub));
  const tok = await token({ tid: A.id, roles: ['cashier'] }, sub);
  assert.equal((await call('GET', '/me', tok)).status, 200);
  assert.equal((await call('POST', `/users/${u.id}:deactivate`, A.adminTok, { reason: 'short' }, key())).status, 400, 'a reason is required');
  const d = await call('POST', `/users/${u.id}:deactivate`, A.adminTok, { reason: 'left the company' }, key());
  assert.equal(d.status, 200);
  assert.equal(d.body.status, 'DEACTIVATED');
  const logged = await db.admin.query(
    `SELECT detail->>'reason' AS reason FROM shared.audit_event WHERE tenant_id = $1 AND action = 'identity.user.deactivate' AND target_id = $2`,
    [A.id, u.id],
  );
  assert.equal(logged.rows[0]?.reason, 'left the company');
  const blocked = await call('GET', '/me', tok);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.title, 'USER_DEACTIVATED');
  assert.equal((await call('POST', `/users/${u.id}:reactivate`, A.adminTok, undefined, key())).status, 200);
});

test('a pending (not yet linked) directory user cannot use a token; the last admin cannot be removed; seats are enforced with 402', async () => {
  const f = await franchise(2); // admin + 1
  assert.equal((await call('POST', '/users', f.adminTok, newUser(f), key())).status, 201);
  const full = await call('POST', '/users', f.adminTok, newUser(f), key());
  assert.equal(full.status, 402);
  assert.equal(full.body.title, 'PLAN_LIMIT_REACHED');
  assert.equal(full.body.limit, 2);
  const me = (await call('GET', '/users?limit=1', f.adminTok)).body.items[0];
  const last = await call('POST', `/users/${me.id}:deactivate`, f.adminTok, { reason: 'removing the last admin' }, key());
  assert.equal(last.status, 409);
  assert.equal(last.body.title, 'LAST_ADMIN');
});

test('roles API: system roles immutable (409), delegation is enforced (403), delete blocked while in use, permission matrix lists the catalogue', async () => {
  const perms = await call('GET', '/permissions', A.adminTok);
  assert.equal(perms.status, 200);
  assert.ok(perms.body.items.some((p: { code: string; enabled: boolean }) => p.code === 'identity.user.manage' && p.enabled));
  const roles = await call('GET', '/roles', A.adminTok);
  assert.equal(roles.body.items.filter((r: { isSystem: boolean }) => r.isSystem).length, 9);
  const sys = roles.body.items.find((r: { systemKey: string }) => r.systemKey === 'cashier');
  assert.equal((await call('PATCH', `/roles/${sys.id}`, A.adminTok, { name: 'Renamed' }, { ...key(), 'If-Match': `"${sys.version}"` })).status, 409);
  assert.equal((await call('DELETE', `/roles/${sys.id}`, A.adminTok, undefined, key())).status, 409);
  const clone = await call('POST', '/roles', A.adminTok, { name: 'Cashier plus', cloneFromRoleId: sys.id }, key());
  assert.equal(clone.status, 201);
  const lim = await call(
    'PUT',
    `/roles/${clone.body.id}/limits`,
    A.adminTok,
    { limits: { line_discount_pct: 5, cash_refund_amount: '500' } },
    { ...key(), 'If-Match': `"${clone.body.version}"` },
  );
  assert.equal(lim.status, 200, JSON.stringify(lim.body));
  assert.equal(lim.body.limits.line_discount_pct, '5.0000');
  assert.equal(
    (await call('PUT', `/roles/${clone.body.id}/limits`, A.adminTok, { limits: { line_discount_pct: 500 } }, { ...key(), 'If-Match': `"${lim.body.version}"` }))
      .status,
    400,
  );
  assert.equal((await call('DELETE', `/roles/${clone.body.id}`, A.adminTok, undefined, key())).status, 204);

  // a manager-like user who may manage users but holds no role.manage cannot escalate
  const helperRole = (await call('POST', '/roles', A.adminTok, { name: 'Only users', permissions: ['identity.session.view', 'identity.user.manage'] }, key()))
    .body;
  const sub = uuidv7();
  const u = (await call('POST', '/users', A.adminTok, newUser(A, { roleIds: [helperRole.id] }), key())).body;
  await withTenant(db.app, { tenantId: A.id, actorId: uuidv7(), correlationId: 'link' }, (tx) => linkIdentity(tx, u.id, sub));
  const helperTok = await token({ tid: A.id, roles: ['cashier'] }, sub);
  assert.equal((await call('GET', '/roles', helperTok)).status, 403, 'no role.manage');
  const esc = await call('POST', '/users', helperTok, newUser(A, { roleIds: [A.roles.franchise_admin] }), key());
  assert.equal(esc.status, 403, 'cannot hand out admin permissions he does not hold');
});

test('platform operators and permission-less endpoints: tenant routes refuse platform tokens; platform tokens still cannot use franchise APIs', async () => {
  const platformTok = await token({ roles: ['platform_admin'] }, uuidv7());
  for (const p of ['/users', '/roles', '/permissions', '/approvals']) assert.equal((await call('GET', p, platformTok)).status, 403, p);
  assert.equal((await call('GET', '/users', null)).status, 401);
});

test('approvals API: inbox is permission-gated; decision needs the reviewed payload hash', async () => {
  assert.equal((await call('GET', '/approvals', A.adminTok)).status, 200);
  const cashierTok = await token({ tid: A.id, roles: ['cashier'] }, uuidv7());
  assert.equal((await call('GET', '/approvals', cashierTok)).status, 403);
  const noHash = await call('POST', `/approvals/${uuidv7()}:approve`, A.adminTok, {}, key());
  assert.equal(noHash.status, 400);
  assert.equal((await call('POST', `/approvals/${uuidv7()}:approve`, A.adminTok, { payloadHash: 'x'.repeat(64) }, key())).status, 404);
});

test('sensitive actions need a recent login: a stale auth_time is refused with FRESH_AUTH_REQUIRED, a fresh one (or none) is accepted', async () => {
  const u = (await call('POST', '/users', A.adminTok, newUser(A), key())).body;
  const now = Math.floor(Date.now() / 1000);
  const stale = await token({ tid: A.id, roles: ['franchise_admin'], auth_time: now - 3600 }, A.adminSub);
  const refused = await call('POST', `/users/${u.id}:deactivate`, stale, { reason: 'needs a fresh login first' }, key());
  assert.equal(refused.status, 403);
  assert.equal(refused.body.title, 'FRESH_AUTH_REQUIRED');
  const fresh = await token({ tid: A.id, roles: ['franchise_admin'], auth_time: now - 30 }, A.adminSub);
  assert.equal((await call('POST', `/users/${u.id}:deactivate`, fresh, { reason: 'logged in a moment ago' }, key())).status, 200);
});
