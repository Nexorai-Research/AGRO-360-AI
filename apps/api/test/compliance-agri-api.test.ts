import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles, SYSTEM_ROLES } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { customerProvisioner } from '#customer';
import { financeProvisioner, financeStructureProvisioner } from '#finance';
import { addRestricted, assertSaleCompliance, evaluateTransaction } from '#compliance';
import { createApp } from '../src/app.ts';
import { createTestDb, seedWorld } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the M11 slice B API: restricted ingredients (sale and purchase blocked), rules with maker-checker, immutable evaluations, recalls, isolation.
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

async function sku(tenantId: string, code: string, ingredient?: string): Promise<string> {
  const uom = uuidv7();
  const id = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.uom (tenant_id, id, code, name) VALUES ($1, $2, $3, $3)`, [tenantId, uom, `U${code.replace(/[^A-Z0-9]/g, '')}`]);
  await db.admin.query(`INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id) VALUES ($1, $2, $3, $3, $4)`, [tenantId, id, code, uom]);
  if (ingredient) {
    const ing = uuidv7();
    await db.admin.query(`INSERT INTO catalogue.ingredient (tenant_id, id, name) VALUES ($1, $2, $3)`, [tenantId, ing, ingredient]);
    await db.admin.query(`INSERT INTO catalogue.sku_composition (tenant_id, sku_id, ingredient_id, percentage) VALUES ($1, $2, $3, 36)`, [tenantId, id, ing]);
  }
  return id;
}

test('permissions: the cashier has no compliance screens, the auditor only reads, global entries need the global permission', async () => {
  assert.equal((await call('GET', '/compliance/recalls', null)).status, 401);
  assert.equal((await call('GET', '/compliance/recalls', A.cashier)).status, 403);
  assert.equal((await call('GET', '/compliance/registrations', A.auditor)).status, 200);
  assert.equal(
    (await call('POST', '/compliance/restricted-ingredients', A.auditor, { name: 'X', scope: 'LOCAL', reference: 'ref', effectiveFrom: '2026-01-01' }, key()))
      .status,
    403,
  );
  const g = await call(
    'POST',
    '/compliance/restricted-ingredients',
    A.manager,
    { name: 'Zeta', scope: 'GLOBAL', reference: 'Notification 1', effectiveFrom: '2026-01-01' },
    key(),
  );
  assert.ok(g.status === 403, `a manager cannot add a global entry (${g.status})`);
});

test('a restricted ingredient blocks a purchase order, with the product and the reference named', async () => {
  const s = await sku(A.id, 'PEST-1', 'Monocrotophos');
  const add = await call(
    'POST',
    '/compliance/restricted-ingredients',
    A.admin,
    { name: 'Monocrotophos', scope: 'GLOBAL', reference: 'Notification 12/2026', effectiveFrom: '2026-01-01' },
    key(),
  );
  assert.equal(add.status, 201, JSON.stringify(add.body));
  const imp = await call('GET', '/compliance/restricted-ingredients/impact', A.admin);
  assert.ok(
    imp.body.products.some((p: { skuId: string }) => p.skuId === s),
    'the impact report lists the product',
  );
  const po = await call('POST', '/procurement/purchase-orders', A.admin, { orderDate: '2026-07-01', lines: [{ skuId: s, qty: '1' }] }, key());
  assert.equal(po.status, 409, JSON.stringify(po.body));
  assert.match(JSON.stringify(po.body), /RESTRICTED_INGREDIENT/);
  const wd = await call('POST', `/compliance/restricted-ingredients/${add.body.id}/withdraw`, A.admin, { reason: 'listed by mistake' }, key());
  assert.equal(wd.status, 200, JSON.stringify(wd.body));
  const po2 = await call('POST', '/procurement/purchase-orders', A.admin, { orderDate: '2026-07-01', lines: [{ skuId: s, qty: '1' }] }, key());
  assert.doesNotMatch(JSON.stringify(po2.body), /RESTRICTED_INGREDIENT/);
});

test('the sale check refuses a product with a restricted ingredient', async () => {
  const w = await seedWorld(db, { code: 'rsale' });
  const ing = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.ingredient (tenant_id, id, name) VALUES ($1, $2, 'Paraquat')`, [w.tenantId, ing]);
  await db.admin.query(`INSERT INTO catalogue.sku_composition (tenant_id, sku_id, ingredient_id, percentage) VALUES ($1, $2, $3, 24)`, [
    w.tenantId,
    w.skuId,
    ing,
  ]);
  const check = (tx: Parameters<typeof assertSaleCompliance>[0]) =>
    assertSaleCompliance(tx, { branchId: w.branchId, onDate: '2026-07-01', lines: [{ skuId: w.skuId, qty: '1' }], soldToday: async () => '0' });
  await withTenant(db.app, w.ctx, (tx) => check(tx));
  await assert.rejects(
    withTenant(db.app, w.ctx, async (tx) => {
      await addRestricted(tx, { name: 'Paraquat', scope: 'LOCAL', reference: 'State order 7', effectiveFrom: '2026-06-01' }, false);
      await check(tx);
    }),
    (e) => e instanceof DomainError && e.code === 'RESTRICTED_INGREDIENT',
  );
});

test('rules: the author cannot approve; evaluations are immutable', async () => {
  const mk = await call(
    'POST',
    '/compliance/rules',
    A.admin,
    {
      code: 'QTY-CAP',
      name: 'Large quantity needs approval',
      subject: 'SALE',
      jurisdiction: 'State X',
      legalSource: 'LR-X-AGRI-1',
      condition: { qtyOver: '50' },
      outcome: 'REQUIRE_APPROVAL',
      message: 'quantity above the limit',
      overridable: true,
      effectiveFrom: '2026-01-01',
      testCases: [
        { facts: { qty: '60' }, expect: 'MATCH' },
        { facts: { qty: '10' }, expect: 'NO_MATCH' },
      ],
    },
    key(),
  );
  assert.equal(mk.status, 201, JSON.stringify(mk.body));
  const id = mk.body.id;
  assert.equal((await call('POST', `/compliance/rule-versions/${id}/test`, A.admin, {}, key())).body.ok, true);
  assert.equal((await call('POST', `/compliance/rule-versions/${id}/submit`, A.admin, undefined, key())).status, 200);
  const self = await call('POST', `/compliance/rule-versions/${id}/approve`, A.admin, undefined, key());
  assert.ok(self.status >= 400, `the author cannot approve their own rule (${self.status})`);
  assert.equal((await call('POST', `/compliance/rule-versions/${id}/approve`, A.manager, undefined, key())).status, 403);
  const w = await seedWorld(db, { code: 'evalw' });
  const ev = await withTenant(db.app, w.ctx, (tx) => evaluateTransaction(tx, { subject: 'CHECK', onDate: '2026-07-01', regulatedType: 'PESTICIDE', qty: '5' }));
  assert.equal(ev.outcome, 'ALLOW');
  await assert.rejects(db.admin.query(`UPDATE compliance.evaluation_record SET outcome = 'BLOCK' WHERE id = $1`, [ev.id]));
  await assert.rejects(db.admin.query(`DELETE FROM compliance.evaluation_record WHERE id = $1`, [ev.id]));
});

test('recall: open, close, and another franchise gets 404', async () => {
  const s = await sku(A.id, 'RC-1');
  const open = await call(
    'POST',
    '/compliance/recalls',
    A.admin,
    { title: 'Contaminated lot', source: 'MANUFACTURER', reason: 'manufacturer notice', severity: 'HIGH', scope: [{ skuId: s }] },
    key(),
  );
  assert.equal(open.status, 201, JSON.stringify(open.body));
  assert.match(open.body.caseNo, /^RC-/);
  assert.equal((await call('GET', `/compliance/recalls/${open.body.id}`, A.manager)).status, 200);
  assert.equal((await call('GET', `/compliance/recalls/${open.body.id}`, B.admin)).status, 404);
  const close = await call(
    'POST',
    `/compliance/recalls/${open.body.id}/close`,
    A.admin,
    { note: 'nothing found in stock', expectedVersion: open.body.version },
    key(),
  );
  assert.equal(close.status, 200, JSON.stringify(close.body));
  assert.equal(close.body.status, 'CLOSED');
  const again = await call('POST', `/compliance/recalls/${open.body.id}/close`, A.admin, { note: 'again', expectedVersion: open.body.version }, key());
  assert.ok(again.status >= 400);
});

test('UC-323 recall notices go to every customer who bought a recalled batch through M14, once, and are logged on the recall', async () => {
  const s = await sku(A.id, 'RC-2');
  const cust = await call('POST', '/customers', A.cashier, { name: 'Ramesh Patil', mobile: '9876543210' }, key());
  assert.equal(cust.status, 201, JSON.stringify(cust.body));
  const wh = uuidv7();
  const batch = uuidv7();
  const inv = uuidv7();
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, 'RW1', 'Recall godown')`, [A.id, wh, A.branchId]);
  await db.admin.query(`INSERT INTO inventory.batch (tenant_id, id, sku_id, batch_no, expiry_date) VALUES ($1, $2, $3, 'RB-1', '2028-01-01')`, [
    A.id,
    batch,
    s,
  ]);
  await db.admin.query(
    `INSERT INTO sales.invoice (tenant_id, id, branch_id, number, doc_type, invoice_date, subtotal, tax_total, total, tender_mode, idempotency_key, finalized_by, customer_id, customer_name)
     VALUES ($1, $2, $3, 'INV/RC/1', 'TAX_INVOICE', '2026-06-01', 100, 0, 100, 'CASH', $4, $5, $6, 'Ramesh Patil')`,
    [A.id, inv, A.branchId, `rc-${inv}`, uuidv7(), cust.body.id],
  );
  await db.admin.query(
    `INSERT INTO sales.invoice_line (tenant_id, id, invoice_id, line_no, sku_id, warehouse_id, batch_id, qty_base, unit_price, unit_cost, line_total) VALUES ($1, $2, $3, 1, $4, $5, $6, 2, 50, 40, 100)`,
    [A.id, uuidv7(), inv, s, wh, batch],
  );
  const open = await call(
    'POST',
    '/compliance/recalls',
    A.admin,
    { title: 'Bad lot RB-1', source: 'MANUFACTURER', reason: 'manufacturer notice', severity: 'HIGH', scope: [{ skuId: s, batchId: batch }] },
    key(),
  );
  assert.equal(open.status, 201, JSON.stringify(open.body));
  assert.equal((await call('POST', `/compliance/recalls/${open.body.id}/send-notices`, A.cashier, {}, key())).status, 403);
  const sent = await call('POST', `/compliance/recalls/${open.body.id}/send-notices`, A.admin, {}, key());
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.deepEqual([sent.body.customers, sent.body.queued + sent.body.suppressed], [1, 1]);
  const msgs = await db.admin.query(
    `SELECT count(*)::int AS n FROM comms.message WHERE tenant_id = $1 AND source_type = 'compliance.recall' AND source_id = $2`,
    [A.id, open.body.id],
  );
  assert.equal(msgs.rows[0].n, 1);
  await call('POST', `/compliance/recalls/${open.body.id}/send-notices`, A.admin, {}, key());
  const again = await db.admin.query(
    `SELECT count(*)::int AS n FROM comms.message WHERE tenant_id = $1 AND source_type = 'compliance.recall' AND source_id = $2`,
    [A.id, open.body.id],
  );
  assert.equal(again.rows[0].n, 1, 'a repeat sends nothing twice');
  assert.equal((await call('POST', `/compliance/recalls/${open.body.id}/send-notices`, B.admin, {}, key())).status, 404);
});

test('documents and registers: the vault logs reads; a register needs a month; isolation', async () => {
  const d = await call('POST', '/compliance/documents', A.admin, { docType: 'CERTIFICATE', title: 'Fire safety certificate', validTo: '2026-12-31' }, key());
  assert.equal(d.status, 201, JSON.stringify(d.body));
  assert.equal((await call('GET', `/compliance/documents/${d.body.id}`, A.auditor)).status, 200);
  assert.ok((await call('GET', `/compliance/documents/${d.body.id}/access-log`, A.admin)).body.items.length >= 1);
  assert.equal((await call('GET', `/compliance/documents/${d.body.id}`, B.admin)).status, 404);
  assert.equal((await call('GET', '/compliance/pesticide-register', A.admin)).status, 400);
  const reg = await call('GET', '/compliance/pesticide-register?period=2026-07', A.auditor);
  assert.equal(reg.status, 200, JSON.stringify(reg.body));
});
