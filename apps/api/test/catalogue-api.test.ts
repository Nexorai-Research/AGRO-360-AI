import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the Product Catalogue API (M04): permissions, validation, optimistic locking, idempotency, cost masking, isolation.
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
  adminTok: string;
  cashierTok: string;
  keeperTok: string;
  acctTok: string;
}
let A: F;
let B: F;
let n = 0;

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `CAT${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner).register(catalogueProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const mk = async (username: string, mobile: string, role: string) => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ADMIN_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roles[role]!],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
    });
    return sub;
  };
  const adminSub = await mk('owner1', '9000000001', 'franchise_admin');
  const cashierSub = await mk('cash1', '9000000002', 'cashier');
  const keeperSub = await mk('keep1', '9000000003', 'inventory_keeper');
  const acctSub = await mk('acct1', '9000000004', 'accountant');
  return {
    id,
    adminTok: await token({ tid: id, roles: ['franchise_admin'] }, adminSub),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, cashierSub),
    keeperTok: await token({ tid: id, roles: ['inventory_keeper'] }, keeperSub),
    acctTok: await token({ tid: id, roles: ['accountant'] }, acctSub),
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
const items = (r: Resp): any[] => r.body.items;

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

async function setup(f: F) {
  const cats = items(await call('GET', '/product-categories', f.adminTok));
  const uoms = items(await call('GET', '/uoms', f.adminTok));
  return {
    cat: cats.find((c) => c.name === 'Straight').id as string,
    kg: uoms.find((u) => u.code === 'KG').id as string,
    bag: uoms.find((u) => u.code === 'BAG').id as string,
  };
}
const pbody = (s: { cat: string; kg: string }, over: Record<string, unknown> = {}) =>
  Object.fromEntries(
    Object.entries({ name: `P${++n}`, categoryId: s.cat, baseUomId: s.kg, mrp: '120', sellingPrice: '100', purchasePrice: '80', ...over }).filter(
      ([, v]) => v !== undefined,
    ),
  );

test('permissions: 401 without token, 403 per route, read-only roles can read', async () => {
  assert.equal((await call('GET', '/products', null)).status, 401);
  const s = await setup(A);
  assert.equal((await call('GET', '/products', A.cashierTok)).status, 200);
  for (const [m, p, b] of [
    ['POST', '/products', pbody(s)],
    ['POST', '/product-categories', { name: 'X' }],
    ['POST', '/brands', { name: 'X' }],
    ['POST', '/uoms', { code: 'XX', name: 'X' }],
    ['POST', '/price-lists', { code: 'AA', name: 'AA', kind: 'RETAIL' }],
    ['POST', '/products/bulk-tax-update', {}],
    ['POST', '/products/import', { csv: 'x' }],
  ] as const)
    assert.equal((await call(m, p, A.cashierTok, b, key())).status, 403, `${m} ${p}`);
  assert.equal((await call('GET', '/products/export', A.cashierTok)).status, 403);
  assert.equal((await call('POST', '/products', A.acctTok, pbody(s), key())).status, 403); // accountant cannot create
  assert.equal((await call('POST', '/products/bulk-tax-update', A.keeperTok, {}, key())).status, 403); // keeper cannot map tax
});

test('create + read + validation (400 with field errors) + idempotent replay', async () => {
  const s = await setup(A);
  const k = key();
  const r1 = await call('POST', '/products', A.adminTok, pbody(s, { name: 'Replay' }), k);
  assert.equal(r1.status, 201);
  const r2 = await call('POST', '/products', A.adminTok, pbody(s, { name: 'Replay' }), k);
  assert.equal(r2.headers.get('Idempotent-Replay'), 'true');
  assert.equal(r2.body.id, r1.body.id);
  const bad = await call('POST', '/products', A.adminTok, { name: '', categoryId: 'nope', sellingPrice: 'abc', surprise: 1 }, key());
  assert.equal(bad.status, 400);
  const fields = bad.body.errors.map((e: any) => e.field);
  for (const f of ['name', 'categoryId', 'sellingPrice', 'surprise']) assert.ok(fields.includes(f), f);
  assert.equal((await call('POST', '/products', A.adminTok, pbody(s, { sellingPrice: '130' }), key())).status, 400); // above MRP
  const got = await call('GET', `/products/${r1.body.id}`, A.adminTok);
  assert.equal(got.status, 200);
  assert.equal(got.headers.get('etag'), `"${got.body.version}"`);
});

test('optimistic locking: stale If-Match is 409; matching one passes and bumps the version', async () => {
  const s = await setup(A);
  const p = (await call('POST', '/products', A.adminTok, pbody(s), key())).body;
  const ok = await call('PATCH', `/products/${p.id}`, A.adminTok, { name: 'Edited' }, ifMatch(p.version));
  assert.equal(ok.status, 200);
  assert.equal(ok.body.version, p.version + 1);
  const stale = await call('PATCH', `/products/${p.id}`, A.adminTok, { name: 'Again' }, ifMatch(p.version));
  assert.equal(stale.status, 409);
  assert.equal(stale.body.title, 'STALE_VERSION');
});

test('cost masking: without inventory.value.view cost is hidden and cannot be written', async () => {
  const s = await setup(A);
  const p = (await call('POST', '/products', A.adminTok, pbody(s), key())).body;
  assert.equal(p.purchasePrice, '80.0000');
  assert.equal((await call('GET', `/products/${p.id}`, A.keeperTok)).body.purchasePrice, null);
  assert.equal((await call('GET', `/products/${p.id}`, A.acctTok)).body.purchasePrice, '80.0000');
  assert.equal(items(await call('GET', `/products?q=${p.code}`, A.keeperTok))[0].purchasePrice, null);
  assert.equal((await call('POST', '/products', A.keeperTok, pbody(s, { purchasePrice: '70' }), key())).status, 403);
  assert.equal((await call('PATCH', `/products/${p.id}`, A.keeperTok, { price: { purchasePrice: '60' } }, ifMatch(p.version))).status, 403);
  const hist = await call('GET', `/products/${p.id}/history`, A.keeperTok);
  assert.ok(hist.body.items.filter((x: any) => x.field.startsWith('purchasePrice')).every((x: any) => x.newValue === '(hidden)'));
  // regulated flags need product.regulated, which the inventory keeper lacks
  assert.equal((await call('POST', '/products', A.keeperTok, pbody(s, { purchasePrice: undefined, saleBlocked: true }), key())).status, 403);
  const csv = await fetch(`${base}/api/v1/products/export`, { headers: { Authorization: `Bearer ${A.keeperTok}` } });
  assert.equal(csv.status, 200);
  assert.ok(!(await csv.text()).includes('80.0000'));
});

test('tenant isolation: another franchise gets 404 on every id route and sees none of the data', async () => {
  const s = await setup(A);
  const p = (await call('POST', '/products', A.adminTok, pbody(s), key())).body;
  assert.equal((await call('GET', `/products/${p.id}`, B.adminTok)).status, 404);
  assert.equal((await call('PATCH', `/products/${p.id}`, B.adminTok, { name: 'x' }, ifMatch(1))).status, 404);
  assert.equal((await call('POST', `/products/${p.id}/deactivate`, B.adminTok, {}, key())).status, 404);
  assert.equal((await call('GET', `/products/${p.id}/history`, B.adminTok)).status, 404);
  assert.equal((await call('GET', `/products?q=${p.code}`, B.adminTok)).body.total, 0);
  assert.ok([400, 404, 422].includes((await call('POST', '/products', B.adminTok, pbody(s), key())).status)); // A's category/unit ids are invisible to B
  const sb = await setup(B);
  assert.equal((await call('POST', '/products', B.adminTok, pbody(sb), key())).status, 201);
});

test('lifecycle, units, convert and price lists over HTTP', async () => {
  const s = await setup(A);
  const p = (await call('POST', '/products', A.adminTok, pbody(s), key())).body;
  const u = await call('PUT', `/products/${p.id}/units`, A.adminTok, { units: [{ uomId: s.bag, factor: '50' }] }, key());
  assert.equal(u.status, 200);
  const conv = await call('GET', `/products/${p.id}/convert?uomId=${s.bag}&qty=2`, A.adminTok);
  assert.equal(conv.body.baseQty, '100.000000');
  const d = await call('POST', `/products/${p.id}/deactivate`, A.adminTok, {}, key());
  assert.equal(d.body.status, 'INACTIVE');
  assert.equal((await call('POST', `/products/${p.id}/deactivate`, A.adminTok, {}, key())).status, 409);
  assert.equal((await call('POST', `/products/${p.id}/deactivate`, A.keeperTok, {}, key())).status, 403);
  assert.equal(items(await call('GET', `/products?sellable=true&q=${p.code}`, A.adminTok)).length, 0);
  await call('POST', `/products/${p.id}/activate`, A.adminTok, {}, key());
  const l = (await call('POST', '/price-lists', A.adminTok, { code: 'DEALERX', name: 'Dealer', kind: 'DEALER' }, key())).body;
  const withItems = (await call('PUT', `/price-lists/${l.id}/items`, A.adminTok, { items: [{ skuId: p.id, price: '95' }] }, ifMatch(l.version))).body;
  const today = (await call('GET', `/products/${p.id}`, A.adminTok)).body.priceEffectiveFrom as string;
  const pub = await call('POST', `/price-lists/${l.id}/publish`, A.adminTok, { effectiveFrom: today }, ifMatch(withItems.version));
  assert.ok(pub.status === 200 || pub.status === 201, `publish ${pub.status}`);
  assert.equal((await call('PUT', `/price-lists/${l.id}/items`, A.adminTok, { items: [] }, ifMatch(pub.body.version))).status, 409);
});
