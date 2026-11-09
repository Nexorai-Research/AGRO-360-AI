import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles, SYSTEM_ROLES } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { customerProvisioner } from '#customer';
import { financeProvisioner, financeStructureProvisioner } from '#finance';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the M11 slice A API: permissions, validation, GSTR-1 / 3B / HSN, GSTR-2B import and match, TDS configuration, isolation.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ALL_PERMS = new Set(SYSTEM_ROLES.flatMap((r) => r.permissions));

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  admin: string;
  cashier: string;
  manager: string;
  acct: string;
  auditor: string;
  branchId: string;
}
let A: F;
let B: F;

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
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
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, body: parsed };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `CMP${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry()
    .register(identityProvisioner)
    .register(orgProvisioner)
    .register(catalogueProvisioner)
    .register(financeProvisioner)
    .register(financeStructureProvisioner)
    .register(customerProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const mk = async (username: string, mobile: string, role: string) => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ALL_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roles[role]!],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
    });
    return token({ tid: id, roles: [role] }, sub);
  };
  const f: F = {
    id,
    admin: await mk('owner1', '9000000001', 'franchise_admin'),
    cashier: await mk('cash1', '9000000002', 'cashier'),
    manager: await mk('mgr1', '9000000005', 'branch_manager'),
    acct: await mk('acct1', '9000000006', 'accountant'),
    auditor: await mk('aud1', '9000000008', 'auditor'),
    branchId: '',
  };
  f.branchId = (await call('GET', '/branches', f.admin)).body.items[0].id;
  return f;
}

before(async () => {
  db = await createTestDb();
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    tokenRoleFallback: false,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
    kycKey: Buffer.alloc(32, 9).toString('base64'),
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  A = await franchise();
  B = await franchise();
});
after(async () => {
  await app.close();
  await db.drop();
});

test('permissions: the cashier sees no returns, the auditor only reads, the accountant works', async () => {
  assert.equal((await call('GET', '/gst/gstr1?period=2026-06', null)).status, 401);
  assert.equal((await call('GET', '/gst/gstr1?period=2026-06', A.cashier)).status, 403);
  assert.equal((await call('GET', '/gst/gstr1?period=2026-06', A.auditor)).status, 200);
  assert.equal((await call('POST', '/gst/gstr1/snapshot', A.auditor, { period: '2026-06' }, key())).status, 403);
  assert.equal((await call('PUT', '/compliance/settings', A.acct, { hsnDigits: 4 }, { ...key(), 'If-Match': '"1"' })).status, 403);
  assert.equal((await call('GET', '/gst/gstr3b?period=2026-06', A.acct)).status, 200);
});

test('validation: a period is YYYY-MM; unknown fields are refused', async () => {
  assert.equal((await call('GET', '/gst/gstr1?period=2026-13', A.admin)).status, 400);
  assert.equal((await call('GET', '/gst/gstr1', A.admin)).status, 400);
  assert.equal((await call('GET', '/gst/hsn-summary?from=2026-06-01', A.admin)).status, 400);
  const bad = await call('POST', '/gst/gstr2b/import', A.acct, { period: '2026-06', fileName: 'a.csv', content: 'x', extra: 1 }, key());
  assert.equal(bad.status, 400);
});

test('GSTR-1, GSTR-3B and the HSN summary of an empty month are zero and consistent; a snapshot freezes and versions', async () => {
  const g1 = await call('GET', '/gst/gstr1?period=2026-06', A.admin);
  assert.equal(g1.status, 200, JSON.stringify(g1.body));
  assert.equal(g1.body.summary.taxable, '0.00');
  assert.ok(g1.body.checks.every((c: { ok: boolean }) => c.ok));
  const hsn = await call('GET', '/gst/hsn-summary?from=2026-06-01&to=2026-06-30', A.admin);
  assert.equal(hsn.status, 200);
  assert.equal(hsn.body.totals.taxable, '0.00');
  const b3 = await call('GET', '/gst/gstr3b?period=2026-06', A.admin);
  assert.equal(b3.body.matchesGstr1, true);
  const s1 = await call('POST', '/gst/gstr1/snapshot', A.acct, { period: '2026-06', note: 'first' }, key());
  assert.equal(s1.status, 201, JSON.stringify(s1.body));
  const s2 = await call('POST', '/gst/gstr1/snapshot', A.acct, { period: '2026-06' }, key());
  assert.equal(s2.body.version, 2);
  assert.equal((await call('GET', '/gst/snapshots?period=2026-06', A.auditor)).body.items.length, 2);
  assert.equal((await call('GET', `/gst/snapshots/${s1.body.id}`, B.admin)).status, 404, 'another franchise cannot read it');
  const csv = await call('GET', '/gst/gstr1/export?period=2026-06&format=csv', A.admin);
  assert.match(csv.body.content, /GSTR-1 data/);
});

test('GSTR-2B import: a CSV is read, a repeat is refused, unmatched portal lines are missing in the books', async () => {
  const csv = ['GSTIN,Invoice No,Date,Taxable,CGST,SGST,IGST', '27AAPFU0939F1ZV,INV-001,2026-06-10,1000,90,90,0', 'BADGSTIN,INV-2,2026-06-11,1,0,0,0', ''].join(
    String.fromCharCode(10),
  );
  const imp = await call('POST', '/gst/gstr2b/import', A.acct, { period: '2026-06', fileName: 'jun.csv', content: csv }, key());
  assert.equal(imp.status, 201, JSON.stringify(imp.body));
  assert.equal(imp.body.imported, 1);
  assert.equal(imp.body.rejected.length, 1);
  assert.equal((await call('POST', '/gst/gstr2b/import', A.acct, { period: '2026-06', fileName: 'jun.csv', content: csv }, key())).status, 409);
  const rec = await call('GET', '/gst/itc-reconciliation?period=2026-06', A.admin);
  assert.equal(rec.status, 200);
  assert.equal(rec.body.counts.MISSING_IN_BOOKS, 1);
  assert.equal((await call('GET', '/gst/itc-reconciliation?period=2026-06', B.admin)).body.imported, false, 'isolated');
});

test('TDS: sections are append-only data, switched off by default, and the report is empty without documents', async () => {
  const sec = {
    code: '194Q',
    kind: 'TDS',
    partyType: 'SUPPLIER',
    name: 'Purchase of goods',
    ratePct: '0.1',
    ratePctNoPan: '5',
    annualThreshold: '5000000',
    effectiveFrom: '2026-04-01',
  };
  assert.equal((await call('PUT', '/tax/tds-config', A.acct, sec, key())).status, 201);
  assert.equal((await call('PUT', '/tax/tds-config', A.acct, sec, key())).status, 409, 'same code and date');
  assert.equal(
    (await call('PUT', '/tax/tds-config', A.acct, { ...sec, code: 'X', ratePctNoPan: '0.01' }, key())).status,
    400,
    'no-PAN rate below the normal rate',
  );
  assert.equal((await call('POST', '/tax/tds/run', A.acct, { from: '2026-06-01', to: '2026-06-30' }, key())).status, 409, 'TDS is off');
  const st = await call('GET', '/compliance/settings', A.admin);
  const on = await call('PUT', '/compliance/settings', A.admin, { tdsEnabled: true }, { ...key(), 'If-Match': `"${st.body.version}"` });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  const run = await call('POST', '/tax/tds/run', A.acct, { from: '2026-06-01', to: '2026-06-30' }, key());
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.equal(run.body.recorded, 0);
  assert.equal((await call('GET', '/reports/tds?from=2026-06-01&to=2026-06-30', A.auditor)).body.total, '0.00');
  assert.equal((await call('GET', '/tax/tds-config', B.admin)).body.items.length, 0, 'sections are per franchise');
});
