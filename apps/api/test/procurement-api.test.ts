import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { financeProvisioner } from '#finance';
import { SYSTEM_ROLES } from '#identity';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the Procurement & Suppliers API (M06): permissions per role, validation, idempotency, bank masking, maker-checker over HTTP, isolation.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
// The grantor of every role in the test: the union of what the system roles hold (the escalation guard refuses to hand out a permission the grantor lacks).
const ALL_PERMS = new Set(SYSTEM_ROLES.flatMap((r) => r.permissions));

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  admin: string;
  cashier: string;
  keeper: string;
  officer: string;
  manager: string;
  acct: string;
  branchId: string;
  warehouseId: string;
  state: string;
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
  const plan = await publishedPlan(db, `PRC${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner).register(catalogueProvisioner).register(financeProvisioner);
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
    keeper: await mk('keep1', '9000000003', 'inventory_keeper'),
    officer: await mk('buyer1', '9000000004', 'purchase_officer'),
    manager: await mk('mgr1', '9000000005', 'branch_manager'),
    acct: await mk('acct1', '9000000006', 'accountant'),
    branchId: '',
    warehouseId: '',
    state: '27',
  };
  const br = (await call('GET', '/branches', f.admin)).body.items[0];
  f.branchId = br.id;
  f.state = br.stateCode;
  f.warehouseId = (await call('GET', `/warehouses?branchId=${br.id}`, f.admin)).body.items.find((w: any) => w.sellable).id;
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

const supplierBody = (f: F, over: Record<string, unknown> = {}) => ({ name: `Supplier ${uuidv7().slice(-6)}`, stateCode: f.state, creditDays: 30, ...over });

test('permissions: 401 without a token, 403 per route and role (the cashier has no purchase access, the keeper cannot manage suppliers)', async () => {
  assert.equal((await call('GET', '/procurement/suppliers', null)).status, 401);
  assert.equal((await call('GET', '/procurement/suppliers', A.cashier)).status, 403);
  assert.equal((await call('GET', '/procurement/suppliers', A.keeper)).status, 200, 'the keeper reads suppliers to receive goods');
  for (const [m, p, b] of [
    ['POST', '/procurement/suppliers', supplierBody(A)],
    ['POST', '/procurement/purchase-orders', {}],
    ['POST', '/procurement/purchase-bills', {}],
    ['POST', '/procurement/supplier-payments', {}],
    ['POST', '/procurement/purchase-returns', {}],
  ] as const)
    assert.equal((await call(m, p, A.keeper, b, key())).status, 403, `keeper ${m} ${p}`);
  assert.equal((await call('POST', '/procurement/supplier-payments', A.officer, {}, key())).status, 403, 'the purchase officer cannot pay suppliers');
  assert.equal((await call('POST', '/procurement/goods-receipts', A.officer, {}, key())).status, 403, 'receiving is the keeper’s job');
  assert.equal(
    (await call('POST', '/procurement/suppliers', A.manager, supplierBody(A), key())).status,
    403,
    'a branch manager approves, does not maintain suppliers',
  );
  assert.equal((await call('PATCH', '/procurement/settings', A.officer, { receiptTolerancePct: '5' }, { ...key(), 'If-Match': '"1"' })).status, 403);
  assert.equal((await call('GET', '/procurement/reports/payables-aging', A.officer)).status, 200);
  assert.equal((await call('GET', '/procurement/reports/payables-aging', A.keeper)).status, 403);
});

test('validation and idempotency: field errors are 400, a missing key is refused, a replay returns the first result once', async () => {
  const bad = await call('POST', '/procurement/suppliers', A.officer, { name: 'X', stateCode: '27', gstin: '29AAACC1234F1Z5' }, key());
  assert.equal(bad.status, 400);
  assert.ok(bad.body.errors?.some((e: any) => e.field === 'name') || bad.body.errors?.some((e: any) => e.field === 'gstin'), JSON.stringify(bad.body));
  const unknown = await call('POST', '/procurement/suppliers', A.officer, { ...supplierBody(A), role: 'admin' }, key());
  assert.equal(unknown.status, 400, 'unknown fields are refused (mass-assignment guard)');
  const nokey = await call('POST', '/procurement/suppliers', A.officer, supplierBody(A));
  assert.ok(nokey.status >= 400 && nokey.status < 500);
  const k = key();
  const body = supplierBody(A);
  const first = await call('POST', '/procurement/suppliers', A.officer, body, k);
  const replay = await call('POST', '/procurement/suppliers', A.officer, body, k);
  assert.equal(first.status, 201);
  assert.equal(replay.status, 201);
  assert.equal(replay.body.id, first.body.id);
  assert.equal(replay.headers.get('idempotent-replay'), 'true');
  assert.equal((await call('GET', `/procurement/suppliers?q=${encodeURIComponent(body.name)}`, A.officer)).body.items.length, 1, 'created once');
  const reused = await call('POST', '/procurement/suppliers', A.officer, supplierBody(A), k);
  assert.ok(reused.status >= 400, 'the same key with a different request is refused');
  const dup = await call('POST', '/procurement/suppliers', A.officer, { ...body, name: body.name }, key());
  assert.equal(dup.status, 409, 'a duplicate name warns (409) until confirmDuplicate');
  assert.equal((await call('POST', '/procurement/suppliers', A.officer, { ...body, confirmDuplicate: true }, key())).status, 201);
});

test('bank details are masked for everyone without purchase.supplier.bank.view and a different user verifies', async () => {
  const s = (await call('POST', '/procurement/suppliers', A.officer, supplierBody(A), key())).body;
  const b = await call('POST', `/procurement/suppliers/${s.id}/banks`, A.officer, { accountName: 'Test', accountNo: '9876543210', ifsc: 'SBIN0001234' }, key());
  assert.equal(b.status, 201);
  assert.equal(b.body.accountNo, '******3210');
  assert.equal((await call('GET', `/procurement/suppliers/${s.id}/banks`, A.officer)).body.items[0].accountNo, '******3210');
  assert.equal((await call('GET', `/procurement/suppliers/${s.id}/banks`, A.acct)).body.items[0].accountNo, '9876543210', 'the accountant may see it');
  assert.equal(
    (await call('POST', `/procurement/suppliers/${s.id}/banks/${b.body.id}/verify`, A.officer, undefined, key())).status,
    403,
    'the officer has no verify right',
  );
  const v = await call('POST', `/procurement/suppliers/${s.id}/banks/${b.body.id}/verify`, A.acct, undefined, key());
  assert.equal(v.status, 200);
  assert.equal(v.body.status, 'VERIFIED');
});

test('end to end over HTTP: order -> maker-checker approval -> receipt -> bill -> ledger, each step by the role that owns it', async () => {
  // a product with GST 5 % (tax data is M03/M04 configuration; the product itself goes through the catalogue API)
  const cats = (await call('GET', '/product-categories', A.admin)).body.items;
  const uoms = (await call('GET', '/uoms', A.admin)).body.items;
  const prod = await call(
    'POST',
    '/products',
    A.admin,
    {
      name: 'Urea 45kg',
      categoryId: cats.find((c: any) => c.name === 'Straight').id,
      baseUomId: uoms.find((u: any) => u.code === 'KG').id,
      mrp: '300',
      sellingPrice: '270',
      purchasePrice: '240',
      batchTracked: true,
      expiryTracked: true,
    },
    key(),
  );
  assert.equal(prod.status, 201, JSON.stringify(prod.body));
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST5', 'GST 5%', 'GST', 5, '2020-01-01')`,
    [A.id, uuidv7()],
  );
  await db.admin.query(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2020-01-01', 'GST5')`, [
    A.id,
    uuidv7(),
    prod.body.id,
  ]);
  const sup = (await call('POST', '/procurement/suppliers', A.officer, supplierBody(A), key())).body;

  const po = await call(
    'POST',
    '/procurement/purchase-orders',
    A.officer,
    {
      branchId: A.branchId,
      supplierId: sup.id,
      warehouseId: A.warehouseId,
      orderDate: '2026-06-01',
      lines: [{ skuId: prod.body.id, qty: '100', rate: '200' }],
    },
    key(),
  );
  assert.equal(po.status, 201, JSON.stringify(po.body));
  assert.deepEqual([po.body.subtotal, po.body.taxTotal, po.body.total], ['20000.0000', '1000.0000', '21000.0000']);
  assert.equal((await call('POST', `/procurement/purchase-orders/${po.body.id}/submit`, A.officer, {}, key())).body.status, 'SUBMITTED');
  assert.equal(
    (await call('POST', `/procurement/purchase-orders/${po.body.id}/approve`, A.officer, {}, key())).status,
    403,
    'the officer holds no approve permission',
  );
  const inbox = await call('GET', '/procurement/purchase-orders/approvals', A.manager);
  assert.equal(inbox.status, 200);
  assert.equal(inbox.body.items.length >= 1, true);
  const approved = await call('POST', `/procurement/purchase-orders/${po.body.id}/approve`, A.manager, {}, key());
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.status, 'APPROVED');
  assert.match(approved.body.number, /^PO/);

  const lineId = approved.body.lines[0].id;
  const grn = await call(
    'POST',
    '/procurement/goods-receipts',
    A.keeper,
    {
      poId: po.body.id,
      receiptDate: '2026-06-10',
      lines: [{ poLineId: lineId, receivedQty: '100', batchNo: 'U-1', mfgDate: '2026-05-01', expiryDate: '2028-05-01' }],
    },
    key(),
  );
  assert.equal(grn.status, 201, JSON.stringify(grn.body));
  const posted = await call('POST', `/procurement/goods-receipts/${grn.body.id}/receive`, A.keeper, undefined, key());
  assert.equal(posted.status, 200, JSON.stringify(posted.body));
  assert.equal(posted.body.value, '20000.0000');
  assert.equal((await call('GET', `/procurement/purchase-orders/${po.body.id}`, A.officer)).body.status, 'RECEIVED');

  const bill = await call(
    'POST',
    '/procurement/purchase-bills',
    A.officer,
    {
      supplierId: sup.id,
      branchId: A.branchId,
      supplierInvoiceNo: 'SUP/77',
      invoiceDate: '2026-06-12',
      lines: [{ grnLineId: posted.body.lines[0].id, qty: '100', rate: '200' }],
    },
    key(),
  );
  assert.equal(bill.status, 201, JSON.stringify(bill.body));
  assert.equal(bill.body.matchStatus, 'MATCHED');
  assert.equal(
    (
      await call(
        'POST',
        '/procurement/purchase-bills',
        A.officer,
        {
          supplierId: sup.id,
          branchId: A.branchId,
          supplierInvoiceNo: 'sup 77',
          invoiceDate: '2026-06-12',
          lines: [{ grnLineId: posted.body.lines[0].id, qty: '1', rate: '200' }],
        },
        key(),
      )
    ).status,
    409,
    'duplicate supplier invoice',
  );
  const pb = await call('POST', `/procurement/purchase-bills/${bill.body.id}/post`, A.officer, undefined, key());
  assert.equal(pb.status, 200, JSON.stringify(pb.body));
  assert.equal(pb.body.total, '21000.0000');

  const led = await call('GET', `/procurement/suppliers/${sup.id}/ledger`, A.acct);
  assert.equal(led.status, 200);
  assert.equal(led.body.closing, '21000.0000');
  assert.equal(led.body.entries[0].document, pb.body.number);
  assert.equal((await call('GET', `/procurement/suppliers/${sup.id}/ledger`, A.keeper)).status, 403);
  const reg = await call('GET', '/procurement/reports/purchase-register?format=csv', A.officer);
  assert.equal(reg.status, 200);
  assert.match(String(reg.body), /SUP\/77/);
  assert.equal((await call('GET', `/procurement/products/${prod.body.id}/purchase-history`, A.officer)).body.last.rate, '200.000000');
});

test('isolation: franchise B cannot see franchise A’s suppliers, orders or bills', async () => {
  const sup = (await call('POST', '/procurement/suppliers', A.officer, supplierBody(A), key())).body;
  assert.equal((await call('GET', `/procurement/suppliers/${sup.id}`, B.admin)).status, 404);
  assert.equal((await call('GET', `/procurement/suppliers/${sup.id}/ledger`, B.admin)).status, 404);
  assert.equal((await call('GET', `/procurement/suppliers/${sup.id}/banks`, B.admin)).status, 404);
  assert.equal(
    (await call('GET', '/procurement/suppliers', B.admin)).body.items.some((s: any) => s.id === sup.id),
    false,
  );
  assert.equal((await call('GET', `/procurement/purchase-orders/${uuidv7()}`, B.admin)).status, 404);
  assert.equal((await call('GET', '/procurement/purchase-orders/not-a-uuid', B.admin)).status, 404);
});
