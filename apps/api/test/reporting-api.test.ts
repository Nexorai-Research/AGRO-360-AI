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
import { financeProvisioner } from '#finance';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the M13 reports: permissions per role, validation, masking of margin, CSV export (audited), XLSX / PDF refused, saved views, seasons, dashboards, platform dashboard, isolation.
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
  acct: string;
  manager: string;
  officer: string;
  cashier: string;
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
  text: string;
}
async function call(method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Resp> {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const raw = Buffer.from(await res.arrayBuffer());
  const text = raw.toString('utf8');
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, headers: res.headers, body: parsed, text };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `RPT${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry()
    .register(identityProvisioner)
    .register(orgProvisioner)
    .register(catalogueProvisioner)
    .register(financeProvisioner)
    .register(customerProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const mk = async (username: string, mobile: string, role: string): Promise<string> => {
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
    acct: await mk('acct1', '9000000002', 'accountant'),
    manager: await mk('mgr1', '9000000003', 'branch_manager'),
    officer: await mk('buyer1', '9000000006', 'purchase_officer'),
    cashier: await mk('cash1', '9000000004', 'cashier'),
    auditor: await mk('aud1', '9000000005', 'auditor'),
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

const ROUTES = [
  '/reports/dashboard/owner',
  '/reports/dashboard/branch',
  '/reports/sales/analysis',
  '/reports/purchases/analysis',
  '/reports/inventory/stock',
  '/reports/profitability',
  '/reports/collections/efficiency',
  '/reports/seasonal',
  '/reports/tax/summary',
  '/reports/losses',
  '/reports/customers/analytics',
  '/reports/staff/productivity',
  '/reports/branches/comparison',
  '/reports/audit',
  '/reports/views',
  '/reports/seasons',
];

test('permissions: every report refuses no token (401) and a cashier (403, except the stock report the cashier already holds inventory.view for); the owner reads them all', async () => {
  for (const r of ROUTES) {
    assert.equal((await call('GET', r, null)).status, 401, `no token ${r}`);
    if (r === '/reports/inventory/stock') continue;
    assert.equal((await call('GET', r, A.cashier)).status, 403, `cashier ${r}`);
  }
  const stock = await call('GET', '/reports/inventory/stock', A.cashier);
  assert.equal(stock.status, 200);
  assert.equal(stock.body.totals.value, null, 'the cashier sees quantities but no stock value');
  for (const r of ROUTES) {
    const path = r === '/reports/dashboard/branch' ? `${r}?branchId=${A.branchId}` : r;
    const res = await call('GET', path, A.admin);
    assert.equal(res.status, 200, `${r}: ${res.text.slice(0, 200)}`);
  }
});

test('roles: the purchase officer reads purchase analysis only; the branch manager and the accountant read sales with margin; the auditor reads', async () => {
  assert.equal((await call('GET', '/reports/sales/analysis', A.officer)).status, 403);
  assert.equal((await call('GET', '/reports/profitability', A.officer)).status, 403);
  assert.equal((await call('GET', '/reports/branches/comparison', A.officer)).status, 403);
  assert.equal((await call('GET', '/reports/metrics', A.officer)).status, 403);
  assert.equal((await call('GET', '/reports/purchases/analysis', A.officer)).status, 200);
  for (const t of [A.manager, A.acct, A.auditor]) {
    const r = await call('GET', '/reports/sales/analysis', t);
    assert.equal(r.status, 200);
    assert.notEqual(r.body.totals.cost, null);
  }
  assert.equal((await call('GET', '/reports/profitability', A.acct)).status, 200);
  const dash = await call('GET', '/reports/dashboard/owner', A.acct);
  assert.ok(dash.body.tiles.some((t: any) => t.id === 'gross_margin'));
  assert.ok(
    dash.body.tiles.every((t: any) => t.permission === undefined),
    'the permission is not leaked in the tile',
  );
});

test('validation: unknown parameters, bad group-by, bad dates and bad formats are 400', async () => {
  const bad = [
    '/reports/sales/analysis?nope=1',
    '/reports/sales/analysis?groupBy=password',
    '/reports/sales/analysis?from=2026-13-01',
    '/reports/sales/analysis?from=2026-07-02&to=2026-07-01',
    '/reports/sales/analysis?limit=0',
    '/reports/sales/analysis?branchId=not-an-id',
    '/reports/inventory/secrets',
    '/reports/sales/analysis?groupBy=product&groupBy=brand',
    '/reports/dashboard/owner?period=decade',
    '/reports/audit?action=x%27%3B%20drop',
  ];
  for (const p of bad) assert.equal((await call('GET', p, A.admin)).status, 400, p);
  assert.equal((await call('GET', '/reports/dashboard/branch', A.admin)).status, 400, 'a branch id is needed');
  assert.equal(
    (await call('GET', `/reports/sales/analysis?branchId=${uuidv7()}&groupBy=brand`, A.admin)).status,
    200,
    'an unknown branch just has no sales for a full-access user',
  );
});

test('export: CSV carries a byte-order mark and a header row, is audited, and XLSX and PDF are produced', async () => {
  const csv = await call('GET', '/reports/sales/analysis?groupBy=category&format=csv', A.acct);
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
  assert.match(csv.headers.get('content-disposition') ?? '', /sales-analysis\.csv/);
  assert.equal(csv.text.charCodeAt(0), 0xfeff, 'a byte-order mark so Hindi and Marathi open correctly');
  assert.match(csv.text, /Net sales/);
  const pdf = await call('GET', '/reports/sales/analysis?groupBy=category&format=pdf', A.acct);
  assert.equal(pdf.status, 200);
  assert.match(pdf.headers.get('content-type') ?? '', /pdf/);
  assert.equal(pdf.text.slice(0, 4), '%PDF', 'a real PDF');
  const xlsx = await call('GET', '/reports/sales/analysis?groupBy=category&format=xlsx', A.acct);
  assert.equal(xlsx.status, 200);
  assert.match(xlsx.headers.get('content-type') ?? '', /spreadsheetml/);
  assert.match(xlsx.headers.get('content-disposition') ?? '', /\.xlsx/);
  assert.equal(xlsx.text.slice(0, 2), 'PK', 'a zip container');
  const audit = await call('GET', '/reports/audit?action=reports.export', A.admin);
  assert.ok(
    audit.body.items.some((i: any) => i.action === 'reports.export' && i.detail?.report === 'sales-analysis'),
    'the export is in the audit trail',
  );
  assert.equal((await call('GET', '/reports/audit', A.acct)).status, 403, 'the audit report is for the people who manage security');
});

test('saved views over HTTP: create needs an Idempotency-Key, run, csv, version lock, archive, and a validation error lists the field', async () => {
  const def = { dataset: 'sales_lines', columns: ['product', 'value'], groupBy: ['product'], limit: 10 };
  assert.equal((await call('POST', '/reports/views', A.admin, { name: 'Sales by product', definition: def })).status, 422, 'no Idempotency-Key');
  const bad = await call('POST', '/reports/views', A.admin, { name: 'Bad', definition: { dataset: 'sales_lines', columns: ['nope'] } }, key());
  assert.equal(bad.status, 400);
  assert.ok(bad.body.errors?.length);
  const made = await call('POST', '/reports/views', A.admin, { name: 'Sales by product', definition: def, sharedRoles: ['accountant'] }, key());
  assert.equal(made.status, 201, made.text);
  const id = made.body.id;
  assert.equal((await call('GET', '/reports/views', A.admin)).body.items.length, 1);
  assert.equal((await call('GET', '/reports/views', A.acct)).body.items.length, 1, 'shared with the accountant role');
  assert.equal((await call('GET', '/reports/views', A.manager)).body.items.length, 0, 'not shared with the manager role');
  assert.equal((await call('GET', `/reports/views/${id}`, B.admin)).status, 404, 'another franchise cannot see it');
  const run = await call('POST', `/reports/views/${id}/run`, A.acct);
  assert.equal(run.status, 200);
  assert.deepEqual(
    run.body.columns.map((c: any) => c.key),
    ['product', 'value'],
  );
  const csv = await call('POST', `/reports/views/${id}/run?format=csv`, A.acct);
  assert.equal(csv.status, 200);
  assert.match(csv.text, /Product,Taxable value/);
  assert.equal((await call('PATCH', `/reports/views/${id}`, A.acct, { name: 'x1' }, { ...key(), 'If-Match': '"1"' })).status, 403, 'only the owner edits');
  assert.equal((await call('PATCH', `/reports/views/${id}`, A.admin, { name: 'Renamed' }, { ...key(), 'If-Match': '"9"' })).status, 409);
  const ok = await call('PATCH', `/reports/views/${id}`, A.admin, { name: 'Renamed' }, { ...key(), 'If-Match': '"1"' });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.version, 2);
  const adhoc = await call('POST', '/reports/custom/run', A.admin, { dataset: 'stock', columns: ['product', 'quantity'], groupBy: ['product'] });
  assert.equal(adhoc.status, 200);
  assert.equal((await call('DELETE', `/reports/views/${id}`, A.admin, undefined, key())).status, 200);
  assert.equal((await call('GET', '/reports/views', A.admin)).body.items.length, 0);
});

test('seasons over HTTP: defaults are an assumption, the owner saves their own with a version, a clash is 400, the purchase officer may not save', async () => {
  const d = await call('GET', '/reports/seasons', A.admin);
  assert.equal(d.body.assumption, true);
  const own = {
    seasons: [
      { code: 'KHARIF', name: 'Kharif', startMonth: 6, endMonth: 10 },
      { code: 'RABI', name: 'Rabi', startMonth: 11, endMonth: 3 },
    ],
  };
  assert.equal((await call('PUT', '/reports/seasons', A.officer, own, { ...key(), 'If-Match': '"1"' })).status, 403);
  assert.equal(
    (
      await call(
        'PUT',
        '/reports/seasons',
        A.admin,
        {
          seasons: [
            { code: 'A1', name: 'One', startMonth: 1, endMonth: 6 },
            { code: 'B1', name: 'Two', startMonth: 5, endMonth: 9 },
          ],
        },
        { ...key(), 'If-Match': '"1"' },
      )
    ).status,
    400,
  );
  const ok = await call('PUT', '/reports/seasons', A.admin, own, { ...key(), 'If-Match': '"1"' });
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.custom, true);
  assert.equal((await call('GET', '/reports/seasonal?season=RABI', A.admin)).status, 200);
  assert.equal((await call('GET', '/reports/seasonal?season=ZAID', A.admin)).status, 400, 'a season this franchise does not have');
  assert.equal((await call('GET', '/reports/seasons', B.admin)).body.custom, false, 'franchise B still has the defaults');
});

test('dashboards and inventory over HTTP: tiles, branch scope, and isolation', async () => {
  const d = await call('GET', '/reports/dashboard/owner?period=month', A.admin);
  assert.equal(d.status, 200);
  const net = d.body.tiles.find((t: any) => t.id === 'net_sales');
  assert.equal(net.state, 'NO_ACTIVITY');
  assert.ok(net.asOf && net.link);
  const b = await call('GET', `/reports/dashboard/branch?branchId=${A.branchId}`, A.manager);
  assert.equal(b.status, 200);
  assert.equal(b.body.salesByHour.length, 24);
  assert.equal(
    (await call('GET', `/reports/dashboard/branch?branchId=${B.branchId}`, A.manager)).status,
    404,
    "another franchise's branch does not exist for this user",
  );
  for (const t of ['stock', 'expiry', 'ageing', 'movement', 'slow', 'lowstock'])
    assert.equal((await call('GET', `/reports/inventory/${t}`, A.admin)).status, 200, t);
  const csv = await call('GET', '/reports/inventory/stock?format=csv', A.admin);
  assert.equal(csv.status, 200);
});

test('platform dashboard: platform staff read it, a franchise user is refused', async () => {
  assert.equal((await call('GET', '/platform/dashboard', A.admin)).status, 403);
  assert.equal((await call('GET', '/platform/dashboard', null)).status, 401);
  const staff = await token({ roles: ['platform_admin'] }, uuidv7());
  const ok = await call('GET', '/platform/dashboard', staff);
  assert.equal(ok.status, 200, ok.text);
  assert.ok(ok.body.franchises.total >= 2, 'both test franchises are counted');
  assert.ok(Array.isArray(ok.body.unavailable));
  assert.equal((await call('GET', '/reports/dashboard/owner', staff)).status, 403, 'platform staff do not read franchise business reports');
});

test('metrics registry answers for report users and shows every metric to a user who holds all the permissions', async () => {
  const m = await call('GET', '/reports/metrics', A.acct);
  assert.equal(m.status, 200);
  assert.ok(m.body.metrics.some((x: any) => x.id === 'gross_margin'));
  assert.equal((await call('GET', '/reports/metrics/gross_margin', A.acct)).status, 200);
  assert.equal((await call('GET', '/reports/metrics/nope', A.acct)).status, 404);
});
