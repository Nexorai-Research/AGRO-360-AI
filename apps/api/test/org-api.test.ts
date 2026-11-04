import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, createBranch, listBranches, orgProvisioner } from '#org';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the Organisation & Configuration API (M03): permissions, branch scope, validation, optimistic locking, idempotency, isolation.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set([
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
  ho: string;
  second: string;
  adminTok: string;
  cashierTok: string;
  managerTok: string; // branch_manager restricted to `second` only
}
let A: F;
let B: F;
let n = 0;

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `ORG${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const ho = (await withTenant(db.app, ctx, (tx) => listBranches(tx))).find((b) => b.isHeadOffice)!.id;
  const second = (
    await withTenant(db.app, ctx, (tx) => createBranch(tx, { users: { isActiveUser: async () => true } }, { code: `S${++n}ND`, name: 'Second store' }))
  ).id;
  const mk = async (username: string, mobile: string, role: string, branchIds: string[], allBranches: boolean) => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ADMIN_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roles[role]!],
        ...(allBranches ? { allBranches: true } : { branchIds }),
      });
      await linkIdentity(tx, u.id, sub);
    });
    return sub;
  };
  const adminSub = await mk('owner1', '9000000001', 'franchise_admin', [], true);
  const cashierSub = await mk('cash1', '9000000002', 'cashier', [], true);
  const mgrSub = await mk('mgr1', '9000000003', 'branch_manager', [second], false);
  return {
    id,
    ho,
    second,
    adminTok: await token({ tid: id, roles: ['franchise_admin'] }, adminSub),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, cashierSub),
    managerTok: await token({ tid: id, roles: ['branch_manager'] }, mgrSub),
  };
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
const ifMatch = (v: number) => ({ 'If-Match': `"${v}"`, ...key() });
const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);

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

test('permissions: no token 401; read-only roles can read configuration but not change it (403); the company profile (bank details) needs its own permission', async () => {
  assert.equal((await call('GET', '/branches', null)).status, 401);
  assert.equal((await call('GET', '/branches', A.cashierTok)).status, 200, 'a cashier needs the branch list for the POS switcher');
  for (const [m, p, b] of [
    ['POST', '/branches', { code: 'ZZZ', name: 'Nope' }],
    ['POST', '/warehouses', { branchId: A.ho, code: 'ZZ-1', name: 'Nope' }],
    ['POST', '/licences', {}],
    ['POST', '/financial-years', { startDate: '2040-04-01' }],
    ['PUT', '/settings/number-series', {}],
    ['POST', '/settings/tax-rates', {}],
    ['PUT', '/settings/payment-modes', {}],
    ['PUT', '/settings/general', {}],
    ['PUT', '/settings/print-templates', {}],
    ['PUT', '/settings/company', {}],
  ] as const)
    assert.equal((await call(m, p, A.cashierTok, b, key())).status, 403, `${m} ${p}`);
  assert.equal((await call('GET', '/settings/company', A.cashierTok)).status, 403);
  assert.equal((await call('GET', '/settings/company', A.adminTok)).status, 200);
  assert.equal(
    (await call('GET', '/settings/company', B.adminTok)).body.legalName === (await call('GET', '/settings/company', A.adminTok)).body.legalName,
    false,
    'each franchise sees its own profile',
  );
});

test('company profile (UC-036): ETag/If-Match, stale 409, field errors 400, GSTIN-change warning, replay', async () => {
  const g = await call('GET', '/settings/company', A.adminTok);
  assert.equal(g.status, 200);
  const v = Number(g.headers.get('etag')!.replace(/"/g, ''));
  assert.equal(v, g.body.version);
  const bad = await call('PUT', '/settings/company', A.adminTok, { gstin: 'BADGSTIN', pan: 'x' }, ifMatch(v));
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body.errors.map((e: { field: string }) => e.field).sort(), ['gstin', 'pan']);
  assert.equal((await call('PUT', '/settings/company', A.adminTok, { tradeName: 'No lock' }, key())).status, 400, 'If-Match is mandatory');
  const k = ifMatch(v);
  const ok = await call(
    'PUT',
    '/settings/company',
    A.adminTok,
    { gstin: '27ABCDE1234F1Z5', pan: 'ABCDE1234F', stateCode: '27', bankAccountNumber: '123456789012', bankIfsc: 'HDFC0001234' },
    k,
  );
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.deepEqual(ok.body.warnings, ['GSTIN_CHANGE_APPLIES_TO_NEW_DOCUMENTS_ONLY']);
  const replay = await call(
    'PUT',
    '/settings/company',
    A.adminTok,
    { gstin: '27ABCDE1234F1Z5', pan: 'ABCDE1234F', stateCode: '27', bankAccountNumber: '123456789012', bankIfsc: 'HDFC0001234' },
    k,
  );
  assert.equal(replay.headers.get('idempotent-replay'), 'true');
  const stale = await call('PUT', '/settings/company', A.adminTok, { tradeName: 'Stale' }, ifMatch(v));
  assert.equal(stale.status, 409);
  assert.equal(stale.body.currentVersion, v + 1);
});

test('branches (UC-038) over HTTP: create, duplicate code 409 with field, reason required, scope hides other branches (404) and blocks writes there (403), cross-franchise is 404', async () => {
  const c = await call('POST', '/branches', A.adminTok, { code: 'east', name: 'East Store', stateCode: '27', phone: '020 1234 5678' }, key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.code, 'EAST');
  const dup = await call('POST', '/branches', A.adminTok, { code: 'EAST', name: 'Again' }, key());
  assert.equal(dup.status, 409);
  assert.equal(dup.body.errors[0].field, 'code');
  assert.equal((await call('POST', '/branches', A.adminTok, { code: 'W', name: 'x', extra: 1 }, key())).status, 400);
  assert.equal((await call('POST', `/branches/${c.body.id}:deactivate`, A.adminTok, {}, key())).status, 400, 'a reason is required');
  const off = await call('POST', `/branches/${c.body.id}:deactivate`, A.adminTok, { reason: 'closed for the season' }, key());
  assert.equal(off.status, 200);
  assert.equal(off.body.status, 'INACTIVE');
  const active = await call('GET', '/branches?status=ACTIVE', A.cashierTok);
  assert.ok(!active.body.items.some((b: { id: string }) => b.id === c.body.id), 'hidden from the POS switcher');
  assert.equal((await call('GET', '/branches?status=bogus', A.adminTok)).status, 400);
  assert.equal((await call('GET', '/branches?status[]=ACTIVE', A.adminTok)).status, 400);

  // the manager is restricted to `second`
  const seen = await call('GET', '/branches', A.managerTok);
  assert.deepEqual(
    seen.body.items.map((b: { id: string }) => b.id),
    [A.second],
  );
  assert.equal((await call('GET', `/branches/${A.ho}`, A.managerTok)).status, 404);
  const whs = await call('GET', '/warehouses', A.managerTok);
  assert.ok(whs.body.items.every((w: { branchId: string }) => w.branchId === A.second));
  assert.equal((await call('POST', '/warehouses', A.managerTok, { branchId: A.ho, code: 'HO-X', name: 'Out of scope' }, key())).status, 403);
  const own = await call('POST', '/warehouses', A.managerTok, { branchId: A.second, code: 'S-SHELF', name: 'Own shelf', kind: 'STORE_SHELF' }, key());
  assert.equal(own.status, 201, JSON.stringify(own.body));
  assert.equal(own.body.sellable, true);
  assert.equal((await call('PUT', '/settings/number-series', A.managerTok, {}, key())).status, 403, 'a branch manager cannot configure numbering');

  assert.equal((await call('GET', `/branches/${c.body.id}`, B.adminTok)).status, 404, 'cross-franchise access is indistinguishable from missing');
  assert.equal((await call('PATCH', `/branches/${c.body.id}`, B.adminTok, { name: 'Hijack' }, ifMatch(1))).status, 404);
});

test('warehouses (UC-039) over HTTP: the last sellable warehouse is protected (409), bins are unique, quarantine is not sellable', async () => {
  const list = await call('GET', `/warehouses?branchId=${A.ho}`, A.adminTok);
  const main = list.body.items[0];
  const last = await call('POST', `/warehouses/${main.id}:deactivate`, A.adminTok, { reason: 'trying to remove the only one' }, key());
  assert.equal(last.status, 409);
  assert.match(last.body.title ?? last.body.code ?? JSON.stringify(last.body), /LAST_SELLABLE_WAREHOUSE|sellable/i);
  const q = await call('POST', '/warehouses', A.adminTok, { branchId: A.ho, code: 'HO-Q', name: 'Quarantine', kind: 'QUARANTINE' }, key());
  assert.equal(q.body.sellable, false);
  const bin = await call('POST', `/warehouses/${q.body.id}/bins`, A.adminTok, { label: 'Q-1', rack: 'R1' }, key());
  assert.equal(bin.status, 201);
  assert.equal((await call('POST', `/warehouses/${q.body.id}/bins`, A.adminTok, { label: 'q-1' }, key())).status, 409);
  assert.equal((await call('GET', `/warehouses/${q.body.id}/bins`, A.cashierTok)).body.items.length, 1);
  assert.equal((await call('PATCH', `/bins/${bin.body.id}`, A.adminTok, { active: false }, key())).body.active, false);
  assert.equal((await call('GET', `/warehouses/${q.body.id}/bins`, B.adminTok)).status, 404);
});

test('financial years, periods and numbering over HTTP: overlap 409, lock needs a reason, series are frozen after the first number', async () => {
  const years = (await call('GET', '/financial-years', A.adminTok)).body.items;
  assert.equal(years.length, 1);
  const fy = years[0];
  assert.equal((await call('POST', '/financial-years', A.adminTok, { startDate: addDays(fy.startDate, 10) }, key())).status, 409);
  const next = await call('POST', '/financial-years', A.adminTok, { startDate: addDays(fy.endDate, 1) }, key());
  assert.equal(next.status, 201, JSON.stringify(next.body));
  const periods = (await call('GET', `/financial-years/${next.body.id}/periods`, A.cashierTok)).body.items;
  assert.equal(periods.length, 12);
  assert.equal((await call('POST', `/accounting-periods/${periods[0].id}:lock`, A.adminTok, {}, key())).status, 400);
  assert.equal(
    (await call('POST', `/accounting-periods/${periods[0].id}:lock`, A.adminTok, { reason: 'month closed after return filing' }, key())).body.status,
    'LOCKED',
  );
  assert.equal(
    (await call('POST', `/accounting-periods/${periods[0].id}:lock`, A.adminTok, { reason: 'month closed after return filing' }, key())).status,
    409,
  );
  assert.equal((await call('GET', `/financial-years/${next.body.id}/periods`, B.adminTok)).status, 404);

  const series = (await call('GET', `/settings/number-series?branchId=${A.ho}&fy=${fy.label}`, A.adminTok)).body.items;
  assert.equal(series.length, 15);
  const inv = series.find((s: { docType: string }) => s.docType === 'TAX_INVOICE');
  const set = await call(
    'PUT',
    '/settings/number-series',
    A.adminTok,
    { branchId: A.ho, docType: 'TAX_INVOICE', fy: fy.label, prefix: 'INV/HO/', padding: 4, nextNumber: 100 },
    key(),
  );
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.nextExample, 'INV/HO/0100');
  assert.notEqual(inv.prefix, set.body.prefix);
  assert.equal(
    (
      await call(
        'PUT',
        '/settings/number-series',
        A.adminTok,
        { branchId: A.ho, docType: 'TAX_INVOICE', fy: fy.label, prefix: 'TOO/LONG/PREFIX/', padding: 6 },
        key(),
      )
    ).status,
    400,
  );
  assert.equal(
    (await call('PUT', '/settings/number-series', A.adminTok, { branchId: B.ho, docType: 'TAX_INVOICE', fy: fy.label, prefix: 'X/', padding: 4 }, key()))
      .status,
    404,
    "another franchise's branch does not exist for us",
  );
});

test('tax, payment modes, policies and print templates over HTTP', async () => {
  const rate = await call(
    'POST',
    '/settings/tax-rates',
    A.adminTok,
    { code: 'GSTX', name: 'Slab X', kind: 'GST', ratePct: '18', effectiveFrom: '2025-01-01' },
    key(),
  );
  assert.equal(rate.status, 201, JSON.stringify(rate.body));
  assert.equal(
    (await call('POST', '/settings/tax-rates', A.adminTok, { code: 'GSTX', name: 'Slab X', kind: 'GST', ratePct: '18', effectiveFrom: '2024-01-01' }, key()))
      .status,
    400,
  );
  assert.equal(
    (await call('GET', '/settings/tax-rates', A.cashierTok)).body.current.some((r: { code: string }) => r.code === 'GSTX'),
    true,
  );
  assert.equal((await call('POST', '/settings/hsn-tax', A.adminTok, { hsnCode: '3105', taxCode: 'GSTX', effectiveFrom: '2025-01-01' }, key())).status, 201);
  const tax = (await call('GET', '/settings/tax', A.adminTok)).body;
  assert.equal((await call('PUT', '/settings/tax', A.adminTok, { compositionScheme: true }, ifMatch(tax.version))).body.compositionScheme, true);

  // payment mode: a ledger account is required, and it must be a real active account of THIS franchise
  const modes = (await call('GET', '/settings/payment-modes', A.cashierTok)).body.items;
  assert.equal(modes.length, 7);
  const cash = modes.find((m: { code: string }) => m.code === 'CASH');
  assert.equal((await call('PUT', '/settings/payment-modes', A.adminTok, { code: 'CASH', enabled: true }, ifMatch(cash.version))).status, 400);
  const acct = uuidv7();
  await db.admin.query(`INSERT INTO finance.account (tenant_id, id, code, name, type) VALUES ($1, $2, '1001', 'Cash in hand', 'ASSET')`, [A.id, acct]);
  assert.equal(
    (await call('PUT', '/settings/payment-modes', B.adminTok, { code: 'CASH', enabled: true, ledgerAccountId: acct }, ifMatch(1))).status,
    400,
    'an account of another franchise is refused',
  );
  const on = await call('PUT', '/settings/payment-modes', A.adminTok, { code: 'CASH', enabled: true, ledgerAccountId: acct }, ifMatch(cash.version));
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.equal(on.body.enabled, true);

  const g = (await call('GET', '/settings/general', A.cashierTok)).body;
  assert.equal(g.settings['inventory.allow_negative_stock'].value, false);
  assert.equal(
    (await call('PUT', '/settings/general', A.adminTok, { settings: { 'credit.default_days': 30 } }, key())).body.settings['credit.default_days'].value,
    30,
  );
  assert.equal((await call('PUT', '/settings/general', A.adminTok, { settings: { 'credit.default_days': 'x' } }, key())).status, 400);
  assert.equal((await call('PUT', '/settings/general', A.cashierTok, { settings: { 'credit.default_days': 1 } }, key())).status, 403);

  const saved = await call('PUT', '/settings/print-templates', A.adminTok, { docType: 'TAX_INVOICE', paper: 'THERMAL_3IN' }, ifMatch(0));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal((await call('PUT', '/settings/print-templates', A.adminTok, { docType: 'TAX_INVOICE', showHsn: false }, ifMatch(1))).status, 400);
  const prev = await call('POST', '/settings/print-templates:preview', A.adminTok, { docType: 'TAX_INVOICE' });
  assert.equal(prev.status, 200);
  assert.equal(prev.body.widthMm, 80);
  assert.ok(prev.body.html.includes('width:80mm'));
  assert.equal((await call('POST', '/settings/print-templates:preview', A.cashierTok, { docType: 'TAX_INVOICE' })).status, 403);
});

test('licences (UC-037) over HTTP: status chips, validation, branch scope', async () => {
  const d = new Date().toISOString().slice(0, 10);
  const body = {
    branchId: A.second,
    licenceType: 'PESTICIDE',
    number: 'PEST-001',
    issuingAuthority: 'District Agriculture Office',
    validFrom: addDays(d, -100),
    validTo: addDays(d, 10),
    categories: ['insecticide'],
  };
  const c = await call('POST', '/licences', A.managerTok, body, key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.state, 'EXPIRING');
  assert.equal(
    (await call('POST', '/licences', A.managerTok, { ...body, branchId: A.ho, number: 'PEST-002' }, key())).status,
    403,
    "outside the manager's branch scope",
  );
  assert.equal((await call('POST', '/licences', A.adminTok, { ...body, number: 'PEST-003', validTo: addDays(d, -200) }, key())).status, 400);
  assert.equal((await call('GET', '/licences', A.managerTok)).body.items.length, 1);
  assert.equal((await call('GET', `/licences/${c.body.id}`, B.adminTok)).status, 404);
  const upd = await call('PATCH', `/licences/${c.body.id}`, A.adminTok, { validTo: addDays(d, 365) }, ifMatch(c.body.version));
  assert.equal(upd.body.state, 'VALID');
  assert.equal((await call('GET', '/licences?state[]=VALID', A.adminTok)).status, 400);
});
