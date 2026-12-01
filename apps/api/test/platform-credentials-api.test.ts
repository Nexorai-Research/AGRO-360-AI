import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7 } from '#kernel';
import { ProvisionerRegistry } from '#platform';
import { identityProvisioner } from '#identity';
import type { IdentityProvider } from '#identity';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { publishedPlan } from '../../../tests/helpers/platform.ts';

// A new franchise gets a login for its first admin (an id and a one-time password shown once); the platform console can issue a new one later. The identity provider is a fake that
// records what it was asked: the password must reach it, must never be stored by the platform, and must not appear in the audit trail.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';

class FakeIdp implements IdentityProvider {
  users: { username: string; sub: string }[] = [];
  passwords = new Map<string, string>();
  async createUser(u: { username: string }) {
    const found = this.users.find((x) => x.username === u.username);
    if (found) return { sub: found.sub };
    const sub = uuidv7();
    this.users.push({ username: u.username, sub });
    return { sub };
  }
  takenEmails = new Set<string>();
  unreachable = false;
  async emailExists(email: string) {
    if (this.unreachable) throw new Error('connect ECONNREFUSED');
    await new Promise((done) => setTimeout(done, 100)); // a real provider takes a moment: two creations overlap here
    return this.takenEmails.has(email.toLowerCase());
  }
  async sendInvite() {}
  async setTemporaryPassword(sub: string, password: string) {
    this.passwords.set(sub, password);
  }
  async setEnabled() {}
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
let planVersionId: string;
let adminTok: string;
const idp = new FakeIdp();

before(async () => {
  db = await createTestDb();
  planVersionId = (await publishedPlan(db, 'CRD')).versionId;
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    provisioners: new ProvisionerRegistry().register(identityProvisioner),
    idp,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  adminTok = await new SignJWT({ roles: ['platform_admin'] })
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(ISS)
    .setAudience(AUD)
    .setSubject(uuidv7())
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(priv);
});
after(async () => {
  await app.close();
  await db.drop();
});

async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { Authorization: `Bearer ${adminTok}`, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('creating a franchise returns the first admin login once: an id and a one-time password the provider received; nothing secret is audited', async () => {
  const key = `key-${uuidv7()}`;
  const body = {
    legalName: 'Credential Traders Pvt Ltd',
    displayName: 'Credential Traders',
    businessType: 'Agro input retailer',
    stateCode: '27',
    city: 'Pune',
    planVersionId,
    contact: { fullName: 'Asha Owner', mobile: '9876543210', email: 'asha.owner@example.test' },
  };
  const r = await call('POST', '/platform/franchises', body, { 'Idempotency-Key': key });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.city, 'Pune', 'the location is saved with the franchise');
  const c = r.body.adminCredentials;
  assert.equal(c.status, 'READY', JSON.stringify(c));
  assert.equal(c.loginId, `owner@${r.body.code}`.toLowerCase());
  assert.match(c.temporaryPassword, /^[A-Za-z0-9]{12}$/);
  assert.match(c.temporaryPassword, /[A-Za-z]/);
  assert.match(c.temporaryPassword, /[0-9]/);
  assert.equal(c.mustChangePassword, true);
  const sub = idp.users.find((u) => u.username === c.loginId)?.sub;
  assert.ok(sub, 'the account was made at the identity provider');
  assert.equal(idp.passwords.get(sub!), c.temporaryPassword, 'the provider got the same password the console shows');
  // the directory has the admin with the Franchise Admin role, linked to the provider account
  const dir = await db.admin.query(
    `SELECT u.username, u.keycloak_sub, u.status, r.system_key FROM identity.user_account u JOIN identity.user_role ur ON ur.user_id = u.id JOIN identity.role r ON r.id = ur.role_id WHERE u.tenant_id = $1`,
    [r.body.id],
  );
  assert.deepEqual(
    dir.rows.map((x) => [x.username, x.keycloak_sub, x.status, x.system_key]),
    [['owner', sub, 'ACTIVE', 'franchise_admin']],
  );
  // a replay never shows the password again
  const again = await call('POST', '/platform/franchises', body, { 'Idempotency-Key': key });
  assert.equal(again.status, 200);
  assert.equal(again.body.adminCredentials, undefined);
  // the audit trail says it was done, never the password
  const audit = await db.admin.query(
    `SELECT detail::text AS d, outcome FROM platform.audit_event WHERE tenant_id = $1 AND action = 'platform.franchise.admin_credentials'`,
    [r.body.id],
  );
  assert.equal(audit.rowCount, 1);
  assert.ok(!audit.rows[0]!.d.includes(c.temporaryPassword));
  // issue a new login: a different password, the same account, the old one is replaced at the provider
  const re = await call('POST', `/platform/franchises/${r.body.id}:issue-admin-login`, {});
  assert.equal(re.status, 201, JSON.stringify(re.body));
  assert.equal(re.body.status, 'READY');
  assert.notEqual(re.body.temporaryPassword, c.temporaryPassword);
  assert.equal(re.body.loginId, c.loginId);
  assert.equal(idp.passwords.get(sub!), re.body.temporaryPassword);
  assert.equal(idp.users.filter((u) => u.username === c.loginId).length, 1, 'no second account');
});

test('an admin e-mail that another account already uses is refused on that field and no franchise is created', async () => {
  idp.takenEmails.add('taken@example.test');
  const count = async () => (await db.admin.query(`SELECT count(*)::int AS n FROM platform.tenant`)).rows[0]!.n as number;
  const before = await count();
  const body = {
    legalName: 'Second Traders Pvt Ltd',
    displayName: 'Second Traders',
    businessType: 'Agro input retailer',
    stateCode: '27',
    planVersionId,
    contact: { fullName: 'Meena Owner', mobile: '9876543212', email: 'Taken@example.test' },
  };
  const key = `key-${uuidv7()}`;
  const r = await call('POST', '/platform/franchises', body, { 'Idempotency-Key': key });
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.deepEqual(r.body.errors, [{ field: 'contact.email', message: 'Email already exists' }]);
  assert.equal(await count(), before, 'nothing was created');
  // the refusal used up nothing: the same key works once the e-mail is free
  idp.takenEmails.delete('taken@example.test');
  const ok = await call('POST', '/platform/franchises', body, { 'Idempotency-Key': key });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
});

const franchiseCount = async () => (await db.admin.query(`SELECT count(*)::int AS n FROM platform.tenant`)).rows[0]!.n as number;
const newFranchise = (name: string, email: string) => ({
  legalName: `${name} Pvt Ltd`,
  displayName: name,
  businessType: 'Agro input retailer',
  stateCode: '27',
  planVersionId,
  contact: { fullName: 'Kiran Owner', mobile: '9876543213', email },
});

test('two franchises created at the same moment with one admin e-mail: only one is made', async () => {
  const before = await franchiseCount();
  const results = await Promise.all(
    ['Race One', 'Race Two'].map((name) =>
      call('POST', '/platform/franchises', newFranchise(name, 'race@example.test'), { 'Idempotency-Key': `key-${uuidv7()}` }),
    ),
  );
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409], JSON.stringify(results.map((r) => r.body)));
  assert.deepEqual(results.find((r) => r.status === 409)!.body.errors, [{ field: 'contact.email', message: 'Email already exists' }]);
  assert.equal(await franchiseCount(), before + 1);
});

test('when the identity provider cannot be asked about the e-mail, no franchise is created', async () => {
  const before = await franchiseCount();
  const key = `key-${uuidv7()}`;
  const body = newFranchise('Offline Check', 'offline@example.test');
  idp.unreachable = true;
  try {
    const r = await call('POST', '/platform/franchises', body, { 'Idempotency-Key': key });
    assert.equal(r.status, 503, JSON.stringify(r.body));
    assert.equal(r.body.errors[0].field, 'contact.email');
    assert.equal(await franchiseCount(), before, 'nothing was created');
  } finally {
    idp.unreachable = false;
  }
  const ok = await call('POST', '/platform/franchises', body, { 'Idempotency-Key': key });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
});

test('a franchise with no identity provider connected is still created and says why no password was set', async () => {
  const pair = await generateKeyPair('RS256');
  const bare = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    provisioners: new ProvisionerRegistry().register(identityProvisioner),
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await bare.listen(0);
  try {
    const url = (await bare.getUrl()).replace('[::1]', 'localhost');
    const tok = await new SignJWT({ roles: ['platform_admin'] })
      .setProtectedHeader({ alg: 'RS256' })
      .setIssuer(ISS)
      .setAudience(AUD)
      .setSubject(uuidv7())
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(pair.privateKey);
    const res = await fetch(`${url}/api/v1/platform/franchises`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tok}`, 'content-type': 'application/json', 'Idempotency-Key': `key-${uuidv7()}` },
      body: JSON.stringify({
        legalName: 'No Idp Traders Pvt Ltd',
        displayName: 'No Idp Traders',
        businessType: 'Agro input retailer',
        stateCode: '27',
        planVersionId,
        contact: { fullName: 'Ravi Owner', mobile: '9876543211', email: 'ravi.owner@example.test' },
      }),
    });
    const j = (await res.json()) as { status: string; adminCredentials: { status: string; reason: string; loginId: string } };
    assert.equal(res.status, 201);
    assert.equal(j.status, 'ACTIVE');
    assert.equal(j.adminCredentials.status, 'NOT_AVAILABLE');
    assert.match(j.adminCredentials.reason, /identity provider/i);
  } finally {
    await bare.close();
  }
});
