import type { webcrypto } from 'node:crypto';
import { SYSTEM_ROLES } from '#identity';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { financeProvisioner } from '#finance';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of M15 package C1: permission gating of every new route, the forecast table and village level with small villages left out, the seasonal plan with a franchise season, an owner
// event and the whole catalogue, the quality dashboard, the shadow model that changes nothing until an approved promotion exists, repeat-purchase and consent-checked campaign drafts that send
// nothing, the plan-level quota and the evaluation report.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SECRET = 'api-test-secret-'.padEnd(40, 'x');

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  adminTok: string;
  keeperTok: string;
  bmTok: string;
  cashierTok: string;
  acctTok: string;
  branchId: string;
  warehouseId: string;
  skuId: string;
  batchId: string;
}
let A: F;
let B: F;
let Q: F;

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
  const text = await res.text();
  let parsed: any;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: res.status, headers: res.headers, body: parsed, text };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

async function franchise(extra: Record<string, boolean | number | null> = {}): Promise<F> {
  const plan = await publishedPlan(db, `AIF${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5, ...extra }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner).register(catalogueProvisioner).register(financeProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const branch = (await db.admin.query(`SELECT id::text FROM org.branch WHERE tenant_id = $1 ORDER BY seq LIMIT 1`, [id])).rows[0].id as string;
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
  const keeperSub = await mk('keep1', '9000000003', 'inventory_keeper');
  const bmSub = await mk('bm1', '9000000005', 'branch_manager');
  const cashierSub = await mk('cash1', '9000000002', 'cashier');
  const acctSub = await mk('acct1', '9000000004', 'accountant');
  const adminTok = await token({ tid: id, roles: ['franchise_admin'] }, adminSub);
  const warehouseId = (await db.admin.query(`SELECT id::text FROM org.warehouse WHERE tenant_id = $1 AND branch_id = $2 ORDER BY code LIMIT 1`, [id, branch]))
    .rows[0].id as string;
  const cats = (await call('GET', '/product-categories', adminTok)).body.items as { id: string; name: string }[];
  const uoms = (await call('GET', '/uoms', adminTok)).body.items as { id: string; code: string }[];
  const p = await call(
    'POST',
    '/products',
    adminTok,
    {
      name: 'Urea 45kg',
      categoryId: cats.find((c) => c.name === 'Straight')!.id,
      baseUomId: uoms.find((u) => u.code === 'KG')!.id,
      mrp: '300',
      sellingPrice: '280',
    },
    key(),
  );
  assert.equal(p.status, 201, JSON.stringify(p.body));
  const skuId = p.body.id as string;
  const keeperTok = await token({ tid: id, roles: ['inventory_keeper'] }, keeperSub);
  const open = await call(
    'POST',
    '/inventory/opening',
    keeperTok,
    { warehouseId, asOnDate: '2026-06-01', lines: [{ skuId, batchNo: 'OB-1', expiryDate: '2028-01-31', qty: '500', unitCost: '100' }] },
    key(),
  );
  assert.equal(open.status, 201, JSON.stringify(open.body));
  const batchId = (await db.admin.query(`SELECT id::text FROM inventory.batch WHERE tenant_id = $1 AND sku_id = $2`, [id, skuId])).rows[0].id as string;
  // 110 weeks of sales, 21 units a week: the last 26 weeks as 3 units a day, the older ones as one movement a week
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -3, 100, 'sale', (now() AT TIME ZONE 'Asia/Kolkata')::date - i FROM generate_series(0, 181) i`,
    [id, warehouseId, skuId, batchId],
  );
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -21, 100, 'sale', (now() AT TIME ZONE 'Asia/Kolkata')::date - (7 * i + 1) FROM generate_series(26, 109) i`,
    [id, warehouseId, skuId, batchId],
  );
  return {
    id,
    adminTok,
    keeperTok,
    bmTok: await token({ tid: id, roles: ['branch_manager'] }, bmSub),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, cashierSub),
    acctTok: await token({ tid: id, roles: ['accountant'] }, acctSub),
    branchId: branch,
    warehouseId,
    skuId,
    batchId,
  };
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
    aiSecret: SECRET,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  A = await franchise();
  B = await franchise();
  Q = await franchise({ 'limit.ai_quota_units': 4 });
});
after(async () => {
  await app.close();
  await db.drop();
});

const q = (f: F) => `product=${f.skuId}&branch=${f.branchId}`;
let n = 0;
async function customer(f: F, name: string, village: string | null): Promise<string> {
  const id = uuidv7();
  n++;
  await db.admin.query(`INSERT INTO customer.customer (tenant_id, id, code, name, name_norm, village) VALUES ($1, $2, $3, $4, $5, $6)`, [
    f.id,
    id,
    `CUS-${20000 + n}`,
    name,
    name.toLowerCase().replace(/\s/g, ''),
    village,
  ]);
  return id;
}
async function bill(f: F, cid: string | null, qty: number, daysAgo: number): Promise<void> {
  n++;
  const id = uuidv7();
  await db.admin.query(
    `INSERT INTO sales.invoice (tenant_id, id, branch_id, number, doc_type, status, invoice_date, subtotal, total, tender_mode, idempotency_key, finalized_at, customer_id, gross_total, discount_total, credit_amount)
     VALUES ($1, $2, $3, $4, 'TAX_INVOICE', 'FINALIZED', (now() AT TIME ZONE 'Asia/Kolkata')::date - $5::int, $6, $6, 'CASH', $7, now(), $8, $6, 0, 0)`,
    [f.id, id, f.branchId, `INV-F-${n}`, daysAgo, qty * 100, `idem-${id}`, cid],
  );
  await db.admin.query(
    `INSERT INTO sales.invoice_line (tenant_id, id, invoice_id, line_no, sku_id, warehouse_id, qty_base, unit_price, line_total, taxable_value, gross_amount)
     VALUES ($1, gen_random_uuid(), $2, 1, $3, $4, $5, 100, $6, $6, $6)`,
    [f.id, id, f.skuId, f.warehouseId, qty, qty * 100],
  );
}
async function consent(f: F, cid: string, granted: boolean, secondsAgo = 0): Promise<void> {
  // this test's franchises are created without the customer provisioner, so the consent purposes are seeded the way it does
  await db.admin.query(`SELECT customer.seed_consent($1)`, [f.id]);
  await db.admin.query(
    `INSERT INTO customer.consent (tenant_id, id, customer_id, purpose, channel, granted, captured_at) VALUES ($1, gen_random_uuid(), $2, 'PROMOTIONAL', 'SMS', $3, now() - ($4::int * interval '1 second'))`,
    [f.id, cid, granted, secondsAgo],
  );
}

test('permissions: every new route is gated; a cashier has no AI access; the keeper reads stock forecasts but not sales, customers or governance', async () => {
  assert.equal((await call('GET', `/ai/forecast/table?branch=${A.branchId}`, null)).status, 401);
  assert.equal((await call('GET', `/ai/forecast/table?branch=${A.branchId}`, A.cashierTok)).status, 403);
  assert.equal((await call('GET', `/ai/forecast/table?branch=${A.branchId}`, A.acctTok)).status, 200, 'the accountant may see stock');
  assert.equal(
    (await call('POST', `/ai/campaigns/drafts`, A.acctTok, { name: 'Win back', channel: 'SMS' }, key())).status,
    403,
    'drafting needs the decide permission',
  );
  assert.equal((await call('GET', `/ai/quota`, A.acctTok)).status, 403);
  assert.equal((await call('GET', `/ai/forecast/table?branch=${A.branchId}`, A.keeperTok)).status, 200);
  assert.equal((await call('GET', `/ai/forecast/villages?${q(A)}`, A.keeperTok)).status, 403, 'village demand needs sales report access');
  assert.equal((await call('GET', `/ai/customers/repeat-purchase`, A.keeperTok)).status, 403);
  assert.equal((await call('GET', `/ai/campaigns/drafts`, A.keeperTok)).status, 403);
  assert.equal((await call('POST', `/ai/campaigns/drafts`, A.keeperTok, { name: 'Win back', channel: 'SMS' }, key())).status, 403);
  assert.equal(
    (await call('POST', `/ai/calendar`, A.bmTok, { name: 'Fair', startDate: '2027-01-01', endDate: '2027-01-03', upliftPct: 20 }, key())).status,
    403,
    'only the owner enters events',
  );
  assert.equal((await call('PUT', `/ai/forecast/method`, A.bmTok, { ...{ product: A.skuId, branch: A.branchId }, promotionId: uuidv7() }, key())).status, 403);
  assert.equal((await call('POST', `/ai/forecast/method/reset`, A.bmTok, { product: A.skuId, branch: A.branchId }, key())).status, 403);
  assert.equal(
    (await call('POST', `/ai/forecast/shadow/run`, A.keeperTok, { branch: A.branchId }, key())).status,
    403,
    'running a shadow pass is a decision-level action',
  );
  assert.equal((await call('GET', `/ai/quota`, A.bmTok)).status, 403);
  assert.equal((await call('GET', `/ai/evaluation/report`, A.bmTok)).status, 403);
  assert.equal((await call('GET', `/ai/evaluation/report.csv`, A.keeperTok)).status, 403);
  // a branch outside the caller's scope or an unknown parameter is refused
  assert.equal((await call('GET', `/ai/forecast/table?branch=nope`, A.keeperTok)).status, 400);
  assert.equal((await call('GET', `/ai/forecast/table?branch=${A.branchId}&bogus=1`, A.keeperTok)).status, 400);
  assert.equal((await call('GET', `/ai/forecast/table?branch=${A.branchId}&weeks=40`, A.keeperTok)).status, 400);
});

test('forecast table: next 4 weeks per product with an interval from its back-test error; a single product too; another franchise sees nothing of this one', async () => {
  const t = await call('GET', `/ai/forecast/table?branch=${A.branchId}`, A.keeperTok);
  assert.equal(t.status, 200, t.text);
  assert.equal(t.body.weeks, 4);
  assert.equal(t.body.items.length, 1);
  const it = t.body.items[0];
  assert.equal(it.skuId, A.skuId);
  assert.equal(it.forecast.state, 'OK');
  assert.equal(it.forecast.method, 'baseline');
  assert.equal(it.forecast.weeks.length, 4);
  assert.equal(it.adopted, null);
  for (const w of it.forecast.weeks) {
    assert.ok(w.value > 0);
    if (it.forecast.wape !== null) assert.ok(w.low <= w.value && w.value <= w.high);
  }
  const one = await call('GET', `/ai/forecast/product?${q(A)}&weeks=6`, A.keeperTok);
  assert.equal(one.status, 200, one.text);
  assert.equal(one.body.forecast.weeks.length, 6);
  // the other franchise has a product of its own, not this one
  const other = await call('GET', `/ai/forecast/table?branch=${B.branchId}`, B.keeperTok);
  assert.equal(other.body.items.length, 1);
  assert.notEqual(other.body.items[0].skuId, A.skuId);
  assert.equal((await call('GET', `/ai/forecast/table?branch=${A.branchId}`, B.keeperTok)).status, 200); // a branch id of another franchise has no data for B...
  assert.equal((await call('GET', `/ai/forecast/table?branch=${A.branchId}`, B.keeperTok)).body.items.length, 0); // ...it is simply empty
});

test('village level: villages with too few customers or bills are left out and no customer is identifiable in the answer', async () => {
  for (let i = 0; i < 6; i++) {
    const c = await customer(A, `Rampur Farmer ${i}`, 'Rampur');
    await bill(A, c, 4, 10 + i);
    await bill(A, c, 4, 50 + i);
  }
  for (let i = 0; i < 4; i++) {
    const c = await customer(A, `Tiny Farmer ${i}`, 'Tinyville');
    for (let k = 0; k < 4; k++) await bill(A, c, 2, 5 + k);
  }
  const v = await call('GET', `/ai/forecast/villages?${q(A)}&days=365`, A.bmTok);
  assert.equal(v.status, 200, v.text);
  assert.deepEqual(
    v.body.villages.map((x: { village: string }) => x.village),
    ['Rampur'],
  );
  assert.equal(v.body.villages[0].customers, 6);
  assert.ok(v.body.suppressedVillages >= 1);
  assert.match(v.body.rule, /5 different customers and 10 bills/);
  for (const hidden of ['Tinyville', 'Farmer', 'CUS-2', 'Tiny']) assert.ok(!v.text.includes(hidden), `${hidden} must not be in the answer`);
  assert.ok(!('total' in v.body) && !('totalUnits' in v.body));
  assert.equal((await call('GET', `/ai/forecast/villages?${q(A)}&days=3`, A.bmTok)).status, 400);
  // the other franchise has no villages at all
  assert.deepEqual((await call('GET', `/ai/forecast/villages?product=${B.skuId}&branch=${B.branchId}`, B.bmTok)).body.villages, []);
});

test('seasonal plan: a franchise season name sets the window, an owner event adds demand, the village estimate follows the same rule, and the whole catalogue totals what to buy', async () => {
  const bad = await call('GET', `/ai/planning/season?${q(A)}&season=MONSOON`, A.keeperTok);
  assert.equal(bad.status, 400);
  const plain = await call('GET', `/ai/planning/season?${q(A)}&season=KHARIF`, A.keeperTok);
  assert.equal(plain.status, 200, plain.text);
  assert.equal(plain.body.state, 'OK', plain.text);
  assert.equal(plain.body.season.code, 'KHARIF');
  assert.equal(plain.body.season.assumption, true, 'the default seasons are an assumption until the franchise sets its own');
  assert.deepEqual(plain.body.events, []);
  // the owner enters an event over the window: used, and only because the owner entered it
  const from = plain.body.windowFrom as string;
  const add = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const ev = await call(
    'POST',
    '/ai/calendar',
    A.adminTok,
    { name: 'Sowing fair', startDate: from, endDate: add(from, 13), upliftPct: 50, note: 'owner estimate' },
    key(),
  );
  assert.equal(ev.status, 201, ev.text);
  const withEvent = await call('GET', `/ai/planning/season?${q(A)}&season=KHARIF`, A.keeperTok);
  assert.equal(withEvent.body.events.length, 1);
  assert.equal(withEvent.body.events[0].name, 'Sowing fair');
  assert.ok(withEvent.body.expected > plain.body.expected);
  assert.match(withEvent.body.assumptions.join(' '), /entered by the owner/);
  const list = await call('GET', '/ai/calendar', A.keeperTok);
  assert.equal(list.body.items.length, 1);
  // village estimate: the same suppression, no customer in the answer
  const vil = await call('GET', `/ai/planning/season?${q(A)}&season=KHARIF&villages=true`, A.bmTok);
  assert.equal(vil.status, 200, vil.text);
  assert.ok(['OK', 'INSUFFICIENT_DATA'].includes(vil.body.villageEstimate.state));
  for (const hidden of ['Tinyville', 'Farmer']) assert.ok(!vil.text.includes(hidden));
  assert.equal(
    (await call('GET', `/ai/planning/season?${q(A)}&season=KHARIF&villages=true`, A.keeperTok)).status,
    403,
    'the village estimate needs sales report access',
  );
  // whole catalogue in one call
  const cat = await call('GET', `/ai/planning/season/catalogue?branch=${A.branchId}&season=KHARIF&top=5`, A.keeperTok);
  assert.equal(cat.status, 200, cat.text);
  assert.ok(cat.body.products >= 1);
  assert.ok(cat.body.planned >= 1);
  assert.equal(typeof cat.body.totalUnitsToBuy, 'number');
  assert.equal(cat.body.eventsUsed >= 1, true);
  assert.ok(cat.body.lines.some((l: { skuId: string }) => l.skuId === A.skuId));
  // the owner switches the event off: the plan goes back to what it was
  const del = await call('DELETE', `/ai/calendar/${ev.body.id}`, A.adminTok, undefined, key());
  assert.equal(del.status, 200, del.text);
  const back = await call('GET', `/ai/planning/season?${q(A)}&season=KHARIF`, A.keeperTok);
  assert.equal(back.body.expected, plain.body.expected);
  assert.deepEqual(back.body.events, []);
  // validation: an event needs an owner-entered uplift
  assert.equal((await call('POST', '/ai/calendar', A.adminTok, { name: 'Fair', startDate: '2027-01-01', endDate: '2027-01-03' }, key())).status, 400);
});

test('data-quality dashboard: per source and per branch; sources the caller may not see are named, not hidden', async () => {
  const d = await call('GET', '/ai/data-quality/dashboard', A.adminTok);
  assert.equal(d.status, 200, d.text);
  const sources = d.body.sources.map((s: { source: string }) => s.source);
  assert.deepEqual(sources, ['STOCK_HISTORY', 'CUSTOMERS', 'PRICES', 'SUPPLIERS']);
  assert.equal(d.body.branches.length, 1);
  assert.equal(d.body.branches[0].branchId, A.branchId);
  assert.ok(d.body.branches[0].score !== null);
  assert.ok(!d.text.includes('Rampur Farmer'), 'no customer name in a quality answer');
  const k = await call('GET', '/ai/data-quality/dashboard', A.keeperTok);
  assert.equal(k.status, 200);
  assert.ok(k.body.notScanned.some((x: string) => x.startsWith('customers')));
  assert.ok(!k.body.sources.some((s: { source: string }) => s.source === 'CUSTOMERS'));
  assert.equal((await call('GET', '/ai/data-quality/dashboard', A.cashierTok)).status, 403);
  assert.equal((await call('GET', '/ai/data-quality/history?days=30', A.keeperTok)).status, 200);
});

test('shadow model and applied method: shadow runs change nothing people see; a method is applied only after a different person approves a promotion; one call goes back', async () => {
  const table0 = (await call('GET', `/ai/forecast/table?branch=${A.branchId}`, A.keeperTok)).body;
  // the gradient-boosted comparison is live and storable; a series where nothing beats the baseline is not recommended
  const live = await call('GET', `/ai/forecast/compare/gbm?${q(A)}`, A.keeperTok);
  assert.equal(live.status, 200, live.text);
  assert.ok(['OK', 'INSUFFICIENT_DATA'].includes(live.body.comparison.state));
  assert.notEqual(live.body.comparison.decision, 'REVIEW_CHALLENGER', 'a perfectly steady product gives the challenger nothing to win');
  const saved = await call('POST', '/ai/forecast/compare/gbm/save', A.bmTok, { product: A.skuId, branch: A.branchId }, key());
  assert.ok([200, 409].includes(saved.status), saved.text);
  // a shadow pass records and scores; the forecast table is untouched
  const run = await call('POST', '/ai/forecast/shadow/run', A.bmTok, { branch: A.branchId }, key());
  assert.equal(run.status, 200, run.text);
  assert.match(run.body.note, /not changed/);
  const table1 = (await call('GET', `/ai/forecast/table?branch=${A.branchId}`, A.keeperTok)).body;
  assert.deepEqual(table1.items, table0.items, 'the forecast shown is identical after a shadow run');
  const rep = await call('GET', `/ai/forecast/shadow/report?${q(A)}`, A.keeperTok);
  assert.equal(rep.status, 200);
  assert.equal((await call('GET', `/ai/forecast/method?${q(A)}`, A.keeperTok)).body.method, 'baseline');

  // a clearly better challenger is on record (stored comparison), proposed by the branch manager
  const cmpId = uuidv7();
  await db.admin.query(
    `INSERT INTO ai.model_comparison (tenant_id, id, subject_ref, branch_id, folds, decision, best, scores) VALUES ($1, $2, $3, $4, 12, 'REVIEW_CHALLENGER', 'gbm', '[]')`,
    [A.id, cmpId, A.skuId, A.branchId],
  );
  const prop = await call('POST', '/ai/promotions', A.bmTok, { comparisonId: cmpId }, key());
  assert.equal(prop.status, 201, prop.text);
  const body = { product: A.skuId, branch: A.branchId, promotionId: prop.body.id };
  // proposed only: refused
  const early = await call('PUT', '/ai/forecast/method', A.adminTok, body, key());
  assert.equal(early.status, 409, early.text);
  assert.equal((await call('GET', `/ai/forecast/method?${q(A)}`, A.keeperTok)).body.method, 'baseline');
  // a promotion for another product or an unknown one cannot be used either
  assert.equal((await call('PUT', '/ai/forecast/method', A.adminTok, { ...body, promotionId: uuidv7() }, key())).status, 404);
  // a DIFFERENT person approves
  assert.equal(
    (await call('POST', `/ai/promotions/${prop.body.id}/decision`, A.adminTok, { decision: 'APPROVED', note: 'shadow weeks look better' }, key())).status,
    200,
  );
  assert.equal(
    (await call('PUT', '/ai/forecast/method', A.adminTok, { ...body, product: uuidv7() }, key())).status,
    409,
    'the approval is for another product',
  );
  const applied = await call('PUT', '/ai/forecast/method', A.adminTok, body, key());
  assert.equal(applied.status, 200, applied.text);
  assert.equal(applied.body.method, 'gbm');
  const table2 = (await call('GET', `/ai/forecast/table?branch=${A.branchId}`, A.keeperTok)).body;
  assert.equal(table2.items[0].adopted.method, 'gbm');
  assert.equal(table2.items[0].forecast.method, 'gbm');
  assert.equal((await call('GET', `/ai/forecast/methods?branch=${A.branchId}`, A.keeperTok)).body.items.length, 1);
  // the stock-out forecast uses it too and says so
  const stock = await call('POST', '/ai/forecast/stockout', A.keeperTok, { product: A.skuId, branch: A.branchId, periods: 104 });
  assert.equal(stock.status, 200, stock.text);
  assert.equal(stock.body.forecast.method, 'gbm');
  // back to the baseline in one call
  const reset = await call('POST', '/ai/forecast/method/reset', A.adminTok, { product: A.skuId, branch: A.branchId }, key());
  assert.equal(reset.status, 200, reset.text);
  assert.equal(reset.body.method, 'baseline');
  const table3 = (await call('GET', `/ai/forecast/table?branch=${A.branchId}`, A.keeperTok)).body;
  assert.deepEqual(table3.items, table0.items, 'after the reset the forecast is exactly what it was');
});

test('repeat purchase and campaign drafts: predicted from own gaps, only customers with promotional consent on the channel are drafted, a second person decides, nothing is sent', async () => {
  // a regular buyer: every 30 days, last bought 30 days ago, so the next purchase is due today
  const regular = await customer(A, 'Regular Buyer', 'Shirur');
  for (const d of [120, 90, 60, 30]) await bill(A, regular, 1, d);
  const few = await customer(A, 'New Buyer', 'Shirur');
  await bill(A, few, 1, 20);
  const rp = await call('GET', '/ai/customers/repeat-purchase', A.bmTok);
  assert.equal(rp.status, 200, rp.text);
  const mine = rp.body.items.find((x: { label: string }) => x.label === 'Regular Buyer');
  assert.equal(mine.state, 'DUE_SOON');
  assert.equal(mine.typicalGapDays, 30);
  assert.ok(rp.body.counts.NOT_ENOUGH_PURCHASES >= 1);
  const newcomer = rp.body.items.find((x: { label: string }) => x.label === 'New Buyer');
  assert.equal(newcomer.state, 'NOT_ENOUGH_PURCHASES');
  assert.equal(newcomer.expectedNext, null);
  assert.equal((await call('GET', '/ai/customers/repeat-purchase?state=NOPE', A.bmTok)).status, 400);
  assert.equal((await call('GET', '/ai/customers/repeat-purchase?state=OVERDUE', A.bmTok)).status, 200);

  // three churn-risk customers (nothing bought for over 90 days): one consented to promotional SMS, one withdrew, one never asked
  const yes = await customer(A, 'Consenting Inactive', 'Wadgaon');
  const withdrew = await customer(A, 'Withdrawn Inactive', 'Wadgaon');
  const never = await customer(A, 'Silent Inactive', 'Wadgaon');
  for (const c of [yes, withdrew, never]) {
    await bill(A, c, 1, 200);
    await bill(A, c, 1, 150);
  }
  await consent(A, yes, true);
  await consent(A, withdrew, true, 100);
  await consent(A, withdrew, false, 10); // the latest answer is "no"
  const before = (await db.admin.query(`SELECT count(*)::int AS n FROM comms.message WHERE tenant_id = $1`, [A.id])).rows[0].n as number;
  const d = await call('POST', '/ai/campaigns/drafts', A.bmTok, { name: 'Win back inactive', channel: 'SMS', states: ['INACTIVE'] }, key());
  assert.equal(d.status, 201, d.text);
  assert.equal(d.body.status, 'DRAFT');
  assert.deepEqual(
    d.body.audience.map((m: { label: string }) => m.label),
    ['Consenting Inactive'],
  );
  assert.deepEqual(d.body.excluded, { noConsentOnFile: 1 + 0, consentWithdrawn: 1 }, JSON.stringify(d.body.excluded));
  assert.match(d.body.notice, /Nothing was sent/);
  assert.ok(!d.text.includes('Silent Inactive') && !d.text.includes('Withdrawn Inactive'));
  // a channel nobody consented to gives an empty draft, not an invented one
  const email = await call('POST', '/ai/campaigns/drafts', A.bmTok, { name: 'Email try', channel: 'EMAIL', states: ['INACTIVE'] }, key());
  assert.equal(email.status, 201);
  assert.equal(email.body.audienceSize, 0);
  assert.equal((await call('POST', '/ai/campaigns/drafts', A.bmTok, { name: 'Bad', channel: 'FAX' }, key())).status, 400);
  assert.equal((await call('POST', '/ai/campaigns/drafts', A.bmTok, { name: 'Bad', channel: 'SMS', states: ['ACTIVE'] }, key())).status, 400);
  // the same person cannot decide their own draft; a different one can
  const self = await call('POST', `/ai/campaigns/drafts/${d.body.id}/decision`, A.bmTok, { decision: 'APPROVED', note: 'self approve' }, key());
  assert.equal(self.status, 409, self.text);
  // the customer withdraws AFTER the draft: the approval checks again and drops them
  await consent(A, yes, false, 0);
  const ok = await call('POST', `/ai/campaigns/drafts/${d.body.id}/decision`, A.adminTok, { decision: 'APPROVED', note: 'reviewed the list' }, key());
  assert.equal(ok.status, 200, ok.text);
  assert.equal(ok.body.status, 'APPROVED');
  assert.deepEqual(ok.body.approvedIds, [], 'the customer who withdrew since is not on the approved list');
  assert.equal((await call('POST', `/ai/campaigns/drafts/${d.body.id}/decision`, A.adminTok, { decision: 'DISCARDED', note: 'again' }, key())).status, 409);
  const one = await call('GET', `/ai/campaigns/drafts/${d.body.id}`, A.bmTok);
  assert.equal(one.status, 200);
  assert.equal((await call('GET', '/ai/campaigns/drafts', A.bmTok)).body.items.length, 2);
  // nothing was sent or queued anywhere
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM comms.message WHERE tenant_id = $1`, [A.id])).rows[0].n, before);
  // the other franchise sees no drafts
  assert.equal((await call('GET', '/ai/campaigns/drafts', B.bmTok)).body.items.length, 0);
  assert.equal((await call('GET', `/ai/campaigns/drafts/${d.body.id}`, B.bmTok)).status, 404);
});

test('plan quota: a franchise on a plan with 4 AI calls a month is stopped at 4; a plan without a limit leaves the franchise setting', async () => {
  const unlimited = await call('GET', '/ai/quota', A.adminTok);
  assert.equal(unlimited.status, 200, unlimited.text);
  assert.equal(unlimited.body.planQuota, null);
  assert.equal(unlimited.body.limitedBy, 'FRANCHISE_SETTING');
  assert.equal(unlimited.body.effectiveQuota, unlimited.body.franchiseQuota);
  const lim = await call('GET', '/ai/quota', Q.adminTok);
  assert.equal(lim.status, 200, lim.text);
  assert.equal(lim.body.planQuota, 4);
  assert.equal(lim.body.effectiveQuota, 4);
  assert.equal(lim.body.limitedBy, 'PLAN');
  assert.equal(lim.body.franchiseQuota > 4, true);
  for (let i = 0; i < 4; i++) assert.equal((await call('GET', `/ai/forecast/product?${q(Q)}`, Q.keeperTok)).status, 200, `call ${i + 1}`);
  const stop = await call('GET', `/ai/forecast/product?${q(Q)}`, Q.keeperTok);
  assert.equal(stop.status, 429, stop.text);
  assert.equal(stop.body.title, 'AI_QUOTA_EXCEEDED');
  // the core ERP is not affected by the AI quota
  assert.equal((await call('GET', '/product-categories', Q.adminTok)).status, 200);
  const after = await call('GET', '/ai/quota', Q.adminTok);
  assert.equal(after.body.remaining, 0);
  // and the franchise's own setting is reported next to the plan's
  const settings = await call('GET', '/ai/settings', Q.adminTok);
  assert.equal(settings.status, 200);
  assert.equal(settings.body.usage.quota, 4);
  assert.equal(settings.body.usage.planQuota, 4);
});

test('evaluation report: accuracy trend, comparisons, promotions, shadow, drift, quality and usage as JSON and as one CSV, for the owner only', async () => {
  // one accuracy snapshot for the trend
  assert.equal((await call('GET', `/ai/forecast/overview?branch=${A.branchId}`, A.keeperTok)).status, 200);
  const r = await call('GET', '/ai/evaluation/report?days=30', A.adminTok);
  assert.equal(r.status, 200, r.text);
  for (const k of ['accuracyTrend', 'comparisons', 'promotions', 'methodsInForce', 'shadow', 'driftCases', 'qualityTrend', 'usage']) assert.ok(k in r.body, k);
  assert.ok(r.body.accuracyTrend[0].points.length >= 1);
  assert.ok(r.body.promotions.length >= 1);
  assert.equal(r.body.promotions[0].status, 'APPROVED');
  assert.ok(r.body.comparisons.length >= 1);
  assert.equal(typeof r.body.usage.quota, 'number');
  assert.ok('planQuota' in r.body.usage);
  const csv = await call('GET', '/ai/evaluation/report.csv?days=30', A.adminTok);
  assert.equal(csv.status, 200, csv.text);
  assert.match(csv.headers.get('content-type') ?? '', /text\/csv/);
  assert.match(csv.headers.get('content-disposition') ?? '', /ai-evaluation-.*\.csv/);
  for (const h of [
    'AI evaluation report',
    'Forecast accuracy trend',
    'Champion-challenger comparisons',
    'Promotions',
    'Shadow comparison',
    'Drift cases',
    'Usage this month',
  ])
    assert.ok(csv.text.includes(h), h);
  assert.ok(!csv.text.includes('Rampur Farmer'), 'no customer name in the report');
  assert.equal((await call('GET', '/ai/evaluation/report?days=1', A.adminTok)).status, 400);
  assert.equal((await call('GET', '/ai/evaluation/report?bogus=1', A.adminTok)).status, 400);
  // another franchise's report holds none of this franchise's promotions
  const other = await call('GET', '/ai/evaluation/report', B.adminTok);
  assert.equal(other.status, 200);
  assert.equal(other.body.promotions.length, 0);
});
