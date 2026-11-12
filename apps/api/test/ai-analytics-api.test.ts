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
  await seed();
});
after(async () => {
  await app.close();
  await db.drop();
});

// HTTP contract of M15 UC-G11 (village trends), UC-G12 (crop heatmap and shortage) and UC-G14 (expansion simulator): permissions, franchise isolation, small villages left out, no factors = a stated
// empty state, factors editable by the owner only, a simulation labelled as one and saved per person.
let n = 0;
async function customer(f: F, name: string, village: string): Promise<string> {
  const id = uuidv7();
  n++;
  await db.admin.query(`INSERT INTO customer.customer (tenant_id, id, code, name, name_norm, village) VALUES ($1, $2, $3, $4, $5, $6)`, [
    f.id,
    id,
    `CUS-${30000 + n}`,
    name,
    name.toLowerCase().replace(/\s/g, ''),
    village,
  ]);
  return id;
}
async function bill(f: F, cid: string, qty: number, daysAgo: number): Promise<void> {
  n++;
  const id = uuidv7();
  await db.admin.query(
    `INSERT INTO sales.invoice (tenant_id, id, branch_id, number, doc_type, status, invoice_date, subtotal, total, tender_mode, idempotency_key, finalized_at, customer_id, gross_total, discount_total, credit_amount)
     VALUES ($1, $2, $3, $4, 'TAX_INVOICE', 'FINALIZED', (now() AT TIME ZONE 'Asia/Kolkata')::date - $5::int, $6, $6, 'CASH', $7, now(), $8, $6, 0, 0)`,
    [f.id, id, f.branchId, `INV-G-${n}`, daysAgo, qty * 100, `idem-${id}`, cid],
  );
  await db.admin.query(
    `INSERT INTO sales.invoice_line (tenant_id, id, invoice_id, line_no, sku_id, warehouse_id, qty_base, unit_price, line_total, taxable_value, gross_amount)
     VALUES ($1, gen_random_uuid(), $2, 1, $3, $4, $5, 100, $6, $6, $6)`,
    [f.id, id, f.skuId, f.warehouseId, qty, qty * 100],
  );
}
async function plan(f: F, cid: string, cropId: string, acres: number): Promise<void> {
  await db.admin.query(
    `INSERT INTO customer.crop_plan (tenant_id, id, customer_id, season, season_year, crop_id, area_acres, sowing_date, expected_harvest_date, status)
     VALUES ($1, gen_random_uuid(), $2, 'RABI', 2026, $3, $4, (now() AT TIME ZONE 'Asia/Kolkata')::date - 7, (now() AT TIME ZONE 'Asia/Kolkata')::date + 120, 'SOWN')`,
    [f.id, cid, cropId, acres],
  );
}
let cropA: string;
async function seed(): Promise<void> {
  cropA = uuidv7();
  await db.admin.query(
    `INSERT INTO customer.crop (tenant_id, id, name, name_key, duration_days, seasons, source) VALUES ($1, $2, 'Wheat', 'wheat', 120, '{RABI}', 'test')`,
    [A.id, cropA],
  );
  // Rampur: 6 customers, 2 bills each, 2 acres of wheat each. Tiny: 3 customers, 4 bills each (many bills but too few people).
  for (let i = 0; i < 6; i++) {
    const c = await customer(A, `Farmer Rampur ${i}`, 'Rampur');
    await bill(A, c, 10, 5);
    await bill(A, c, 12, 70);
    await plan(A, c, cropA, 2);
  }
  for (let i = 0; i < 3; i++) {
    const c = await customer(A, `Farmer Tiny ${i}`, 'Tiny');
    for (let k = 0; k < 4; k++) await bill(A, c, 5, 5 + k);
    await plan(A, c, cropA, 1);
  }
}

const EXP = {
  investment: 100000,
  monthlyFixedCost: 20000,
  matureMonthlySales: 100000,
  rampPct: [20, 40, 60, 80, 100],
  grossMarginPct: 30,
  workingCapitalDays: 30,
};

test('permissions: every route needs the AI permission, the data reports need their own, writing factors is the owner', async () => {
  for (const p of ['/ai/villages/trends', '/ai/crops/heatmap', '/ai/crops/shortage', '/ai/crops/factors', '/ai/expansion/scenarios']) {
    assert.equal((await call('GET', p, null)).status, 401, p);
    assert.equal((await call('GET', p, A.cashierTok)).status, 403, `${p} cashier has no AI permission`);
  }
  assert.equal((await call('GET', '/ai/villages/trends', A.keeperTok)).status, 403, 'keeper has no sales report access');
  assert.equal((await call('GET', '/ai/crops/heatmap', A.keeperTok)).status, 403, 'keeper cannot view customers');
  assert.equal((await call('GET', '/ai/crops/shortage', A.keeperTok)).status, 403);
  assert.equal((await call('POST', '/ai/crops/factors', A.bmTok, { crop: 'Wheat' }, key())).status, 403, 'only the owner sets factors');
  assert.equal((await call('POST', '/ai/expansion/simulate', A.cashierTok, EXP)).status, 403);
});

test('G11 villages: the small village is left out and no customer is named', async () => {
  const r = await call('GET', '/ai/villages/trends?periodMonths=3&periods=4', A.bmTok);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.state, 'OK');
  assert.deepEqual(
    r.body.villages.map((v: { village: string }) => v.village),
    ['Rampur'],
  );
  assert.equal(r.body.suppressedVillages, 1);
  assert.equal(r.body.villages[0].customers, 6);
  assert.equal(r.body.villages[0].periods.length, 4);
  assert.ok(r.body.villages[0].demand.length > 0);
  assert.ok(!r.text.includes('Tiny') && !r.text.includes('Farmer'), 'no suppressed village and no customer in the answer');
  assert.ok(r.body.method.includes('not a forecast'));
  // invalid input is a 400 with the field
  const bad = await call('GET', '/ai/villages/trends?periods=1', A.bmTok);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.errors?.[0]?.field ?? bad.body.error?.details?.errors?.[0]?.field, 'periods');
  assert.equal((await call('GET', '/ai/villages/trends?branch=nope', A.bmTok)).status, 400);
  // another franchise sees nothing of A
  const other = await call('GET', '/ai/villages/trends', B.bmTok);
  assert.equal(other.status, 200);
  assert.equal(other.body.state, 'INSUFFICIENT_DATA');
  assert.deepEqual(other.body.villages, []);
});

test('G12 heatmap: area per village and crop, small village suppressed, other franchise empty', async () => {
  const r = await call('GET', '/ai/crops/heatmap', A.bmTok);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.state, 'OK');
  assert.deepEqual(r.body.crops, ['Wheat']);
  assert.equal(r.body.rows.length, 1);
  assert.equal(r.body.rows[0].village, 'Rampur');
  assert.equal(r.body.rows[0].totalAcres, 12);
  assert.equal(r.body.suppressedVillages, 1);
  assert.ok(!r.text.includes('Tiny'));
  const other = await call('GET', '/ai/crops/heatmap', B.bmTok);
  assert.equal(other.body.state, 'INSUFFICIENT_DATA');
});

test('G12 shortage: no factors is a stated state; the owner sets a factor and the shortage appears with a what-if lead time', async () => {
  const none = await call('GET', '/ai/crops/shortage', A.bmTok);
  assert.equal(none.status, 200, none.text);
  assert.equal(none.body.state, 'NO_FACTORS');
  assert.deepEqual(none.body.rows, []);
  // validation
  const bad = await call(
    'POST',
    '/ai/crops/factors',
    A.adminTok,
    { crop: 'Wheat', skuId: A.skuId, stage: 'basal', fromDas: 10, toDas: 5, unitsPerAcre: 1 },
    key(),
  );
  assert.equal(bad.status, 400);
  assert.equal(
    (await call('POST', '/ai/crops/factors', A.adminTok, { crop: 'Wheat', skuId: uuidv7(), stage: 'basal', fromDas: 0, toDas: 5, unitsPerAcre: 1 }, key()))
      .status,
    400,
    'unknown product',
  );
  const add = await call(
    'POST',
    '/ai/crops/factors',
    A.adminTok,
    { crop: 'Wheat', skuId: A.skuId, stage: 'basal', fromDas: 0, toDas: 60, unitsPerAcre: 100 },
    key(),
  );
  assert.equal(add.status, 201, add.text);
  assert.equal(
    (await call('POST', '/ai/crops/factors', A.adminTok, { crop: 'wheat', skuId: A.skuId, stage: 'Basal', fromDas: 0, toDas: 60, unitsPerAcre: 1 }, key()))
      .status,
    409,
    'same crop, product and stage',
  );
  // window 7 days before today to 53 days after (61 days); 30 days of it are inside the horizon: 15 acres x 100 x 30/61 = 737.70 over 9 plans
  const r = await call('GET', '/ai/crops/shortage?horizonDays=30&leadDays=7', A.bmTok);
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.state, 'OK');
  const row = r.body.rows[0];
  assert.equal(row.product, 'Urea 45kg');
  assert.equal(row.status, 'SHORT');
  assert.equal(row.plans, 9);
  assert.equal(row.confidence, 'MEDIUM');
  assert.equal(row.demand, 737.7);
  assert.equal(row.onHand, 500);
  assert.equal(row.gap, 237.7);
  assert.ok(row.explanation.length > 20);
  const lead = await call('GET', '/ai/crops/shortage?horizonDays=30&leadDays=0', A.bmTok);
  assert.equal(lead.body.rows[0].shortBeforeArrival, 0);
  assert.equal((await call('GET', '/ai/crops/shortage?leadDays=-1', A.bmTok)).status, 400);
  // change with the version, other franchise sees nothing and cannot touch it
  const id = add.body.id as string;
  assert.equal(
    (await call('PUT', `/ai/crops/factors/${id}`, A.adminTok, { crop: 'Wheat', skuId: A.skuId, stage: 'basal', fromDas: 0, toDas: 60, unitsPerAcre: 1 }, key()))
      .status,
    400,
    'version is required',
  );
  const put = await call(
    'PUT',
    `/ai/crops/factors/${id}`,
    A.adminTok,
    { crop: 'Wheat', skuId: A.skuId, stage: 'basal', fromDas: 0, toDas: 60, unitsPerAcre: 1, expectedVersion: add.body.version },
    key(),
  );
  assert.equal(put.status, 200, put.text);
  assert.equal(put.body.version, 2);
  assert.equal(
    (
      await call(
        'PUT',
        `/ai/crops/factors/${id}`,
        A.adminTok,
        { crop: 'Wheat', skuId: A.skuId, stage: 'basal', fromDas: 0, toDas: 60, unitsPerAcre: 2, expectedVersion: 1 },
        key(),
      )
    ).status,
    409,
  );
  assert.equal((await call('GET', '/ai/crops/factors', B.adminTok)).body.items.length, 0);
  assert.equal((await call('DELETE', `/ai/crops/factors/${id}`, B.adminTok, undefined, key())).status, 404);
  assert.equal((await call('DELETE', `/ai/crops/factors/${id}`, A.adminTok, undefined, key())).status, 200);
  assert.equal((await call('GET', '/ai/crops/shortage', A.bmTok)).body.state, 'NO_FACTORS');
});

test('G14 expansion: a labelled simulation, margin from history only for those who may see margins, saved per person', async () => {
  const r = await call('POST', '/ai/expansion/simulate', A.bmTok, EXP);
  assert.equal(r.status, 200, r.text);
  assert.match(r.body.label, /not a forecast/i);
  assert.equal(r.body.marginSource, 'ENTERED');
  assert.equal(r.body.base.breakEvenMonth, 4);
  assert.equal(r.body.base.paybackMonth, null);
  assert.equal(r.body.base.months.length, 24);
  assert.equal(r.body.sensitivity.length, 8);
  // no margin entered: the inventory keeper has no financial report access
  const { grossMarginPct: _g, ...noMargin } = EXP;
  assert.equal((await call('POST', '/ai/expansion/simulate', A.keeperTok, noMargin)).status, 403);
  const hist = await call('POST', '/ai/expansion/simulate', A.adminTok, noMargin);
  assert.equal(hist.status, 200, hist.text);
  assert.equal(hist.body.marginSource, 'FRANCHISE_HISTORY');
  // a franchise with no sales has no history to take a margin from
  const empty = await call('POST', '/ai/expansion/simulate', B.adminTok, noMargin);
  assert.equal(empty.status, 400);
  // invalid input
  assert.equal((await call('POST', '/ai/expansion/simulate', A.bmTok, { ...EXP, rampPct: [] })).status, 400);
  assert.equal((await call('POST', '/ai/expansion/simulate', A.bmTok, { ...EXP, investment: -5 })).status, 400);
  // save, list, get, delete: per person
  const save = await call('POST', '/ai/expansion/scenarios', A.bmTok, { name: 'New branch east', inputs: EXP }, key());
  assert.equal(save.status, 201, save.text);
  assert.equal(save.body.kind, 'EXPANSION');
  assert.equal(save.body.result.base.breakEvenMonth, 4, 'the server ran the inputs itself');
  assert.equal((await call('POST', '/ai/expansion/scenarios', A.bmTok, { name: 'x', inputs: EXP }, key())).status, 400, 'name too short');
  const id = save.body.id as string;
  const list = await call('GET', '/ai/expansion/scenarios', A.bmTok);
  assert.deepEqual(
    list.body.items.map((x: { id: string }) => x.id),
    [id],
  );
  assert.equal((await call('GET', '/ai/expansion/scenarios', A.adminTok)).body.items.length, 0, 'another person does not see it');
  assert.equal((await call('GET', `/ai/expansion/scenarios/${id}`, A.adminTok)).status, 404);
  assert.equal((await call('GET', `/ai/expansion/scenarios/${id}`, B.bmTok)).status, 404);
  assert.equal((await call('GET', `/ai/expansion/scenarios/${id}`, A.bmTok)).status, 200);
  assert.equal((await call('DELETE', `/ai/expansion/scenarios/${id}`, A.bmTok, undefined, key())).status, 200);
  assert.equal((await call('GET', `/ai/expansion/scenarios/${id}`, A.bmTok)).status, 404);
});
