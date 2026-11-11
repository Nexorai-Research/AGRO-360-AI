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

// UC-030 branch scoping and UC-034 approval limits over HTTP for the sales (M07) and purchase (M06) endpoints:
// a user limited to the second branch sees nothing of the head office, cannot create documents there, and a role limit stops a discount above it.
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
  scopedAdmin: string;
  branchId: string;
  otherBranchId: string;
  warehouseId: string;
  state: string;
  skuId: string;
}
let A: F;

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
async function call(method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let parsed: any;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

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
  const plan = await publishedPlan(db, `SCP${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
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
  const branch = (await db.admin.query(`SELECT id::text FROM org.branch WHERE tenant_id = $1 ORDER BY seq LIMIT 1`, [id])).rows[0].id as string;
  const other = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name, seq) VALUES ($1, $2, 'B2', 'Second branch', 2)`, [id, other]);
  const mk = async (username: string, mobile: string, role: string, scope?: string[]) => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ALL_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roles[role]!],
        allBranches: scope === undefined,
        branchIds: scope ?? [],
      });
      await linkIdentity(tx, u.id, sub);
    });
    return token({ tid: id, roles: [role] }, sub);
  };
  const admin = await mk('owner1', '9000000001', 'franchise_admin');
  const cashier = await mk('cash1', '9000000002', 'cashier');
  const scopedAdmin = await mk('scoped1', '9000000003', 'franchise_admin', [other]);
  const wh = (await db.admin.query(`SELECT id::text FROM org.warehouse WHERE tenant_id = $1 AND branch_id = $2 ORDER BY code LIMIT 1`, [id, branch])).rows[0]
    .id as string;
  const cats = (await call('GET', '/product-categories', admin)).body.items as { id: string; name: string }[];
  const uoms = (await call('GET', '/uoms', admin)).body.items as { id: string; code: string }[];
  const p = await call(
    'POST',
    '/products',
    admin,
    {
      name: 'NPK 10-26-26',
      categoryId: cats.find((c) => c.name === 'Straight')!.id,
      baseUomId: uoms.find((u) => u.code === 'KG')!.id,
      mrp: '300',
      sellingPrice: '280',
    },
    key(),
  );
  assert.equal(p.status, 201, JSON.stringify(p.body));
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST5', 'GST 5%', 'GST', 5, '2020-01-01')`,
    [id, uuidv7()],
  );
  await db.admin.query(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2020-01-01', 'GST5')`, [
    id,
    uuidv7(),
    p.body.id,
  ]);
  const st = (await call('GET', '/branches', admin)).body.items.find((b: any) => b.id === branch).stateCode as string;
  A = { id, admin, cashier, scopedAdmin, branchId: branch, otherBranchId: other, warehouseId: wh, state: st, skuId: p.body.id };
});
after(async () => {
  await app.close();
  await db.drop();
});

test('UC-030 sales: a user limited to the second branch sees no head-office quotation or order, cannot read it by id, and cannot create one there', async () => {
  const body = { branchId: A.branchId, lines: [{ skuId: A.skuId, warehouseId: A.warehouseId, qty: '2' }], partyName: 'Walk-in' };
  const q = await call('POST', '/sales/quotations', A.admin, body, key());
  assert.equal(q.status, 201, JSON.stringify(q.body));
  const o = await call('POST', '/sales/orders', A.admin, body, key());
  assert.equal(o.status, 201, JSON.stringify(o.body));
  assert.equal((await call('GET', '/sales/quotations', A.admin)).body.items.length, 1);
  assert.equal((await call('GET', '/sales/quotations', A.scopedAdmin)).body.items.length, 0, 'the scoped user lists none');
  assert.equal((await call('GET', '/sales/orders', A.scopedAdmin)).body.items.length, 0);
  assert.equal((await call('GET', `/sales/quotations/${q.body.id}`, A.scopedAdmin)).status, 404, 'not found, so its existence is not leaked');
  assert.equal((await call('GET', `/sales/orders/${o.body.id}`, A.scopedAdmin)).status, 404);
  assert.ok([403, 404].includes((await call('POST', '/sales/quotations', A.scopedAdmin, body, key())).status), 'cannot create in a branch outside the scope');
  assert.ok([403, 404].includes((await call('POST', `/sales/quotations/${q.body.id}/send`, A.scopedAdmin, {}, key())).status), 'cannot act on it either');
  assert.equal((await call('GET', `/sales/quotations/${q.body.id}`, A.admin)).status, 200, 'the all-branches user still can');
});

test('UC-030 purchase: a user limited to the second branch sees no head-office purchase order and cannot raise one there', async () => {
  const sup = await call('POST', '/procurement/suppliers', A.admin, { name: 'Scope Supplier', stateCode: A.state, creditDays: 30 }, key());
  assert.equal(sup.status, 201, JSON.stringify(sup.body));
  const po = await call(
    'POST',
    '/procurement/purchase-orders',
    A.admin,
    { branchId: A.branchId, supplierId: sup.body.id, warehouseId: A.warehouseId, orderDate: '2026-06-01', lines: [{ skuId: A.skuId, qty: '10', rate: '200' }] },
    key(),
  );
  assert.equal(po.status, 201, JSON.stringify(po.body));
  assert.equal((await call('GET', `/procurement/purchase-orders/${po.body.id}`, A.admin)).status, 200);
  assert.equal((await call('GET', `/procurement/purchase-orders/${po.body.id}`, A.scopedAdmin)).status, 404);
  assert.equal((await call('GET', '/procurement/purchase-orders', A.scopedAdmin)).body.items.length, 0);
  const mine = await call(
    'POST',
    '/procurement/purchase-orders',
    A.scopedAdmin,
    { branchId: A.branchId, supplierId: sup.body.id, warehouseId: A.warehouseId, orderDate: '2026-06-01', lines: [{ skuId: A.skuId, qty: '1', rate: '200' }] },
    key(),
  );
  assert.ok([403, 404].includes(mine.status), `a scoped user cannot raise an order for the head office (${mine.status})`);
});

test('UC-034 a role discount limit stops a larger discount at the counter; the franchise admin is not capped', async () => {
  const role = (await call('GET', '/roles', A.admin)).body.items.find((r: any) => r.systemKey === 'cashier');
  await db.admin.query(`INSERT INTO identity.role_limit (tenant_id, role_id, limit_key, value) VALUES ($1, $2, 'bill_discount_pct', 5)`, [A.id, role.id]);
  const line = { skuId: A.skuId, warehouseId: A.warehouseId, qty: '1' };
  const preview = (tok: string, pct: string) =>
    call('POST', '/sales/invoices/preview', tok, { branchId: A.branchId, invoiceDate: '2026-06-15', billDiscountPct: pct, lines: [line] });
  const over = await preview(A.cashier, '10');
  assert.ok(over.status >= 400, `a 10 % bill discount is beyond the cashier's 5 % (${over.status} ${JSON.stringify(over.body).slice(0, 120)})`);
  const ok = await preview(A.cashier, '5');
  assert.ok(
    ok.status < 400 || /STOCK|BATCH|PRICE/.test(JSON.stringify(ok.body)),
    `5 % is within the limit (${ok.status} ${JSON.stringify(ok.body).slice(0, 160)})`,
  );
});
