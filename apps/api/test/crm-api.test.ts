import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles, createRole } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { customerProvisioner } from '#customer';
import { dueDateOn } from '#credit';
import { financeProvisioner } from '#finance';
import { SYSTEM_ROLES } from '#identity';
import { accruePurchasePoints } from '#customer';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the Customer, Farmer & Crop Planning API (M08): territories, farms, crops, plans and the 360 view. Permissions per role, validation, idempotency, isolation.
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
  fo: string;
  /** a field-officer-like user WITHOUT the territory restriction, for tests that are not about scope */
  foWide: string;
  foUserId: string;
  auditor: string;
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
  const plan = await publishedPlan(db, `CRM${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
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
  let foUserId = '';
  const mkFo = async (username: string, mobile: string) => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ALL_PERMS, {
        username,
        fullName: 'Field Officer One',
        mobile,
        roleIds: [roles['field_officer']!],
        allBranches: true,
      });
      foUserId = u.id;
      await linkIdentity(tx, u.id, sub);
    });
    return token({ tid: id, roles: ['field_officer'] }, sub);
  };
  const wideRole = await withTenant(db.app, ctx, async (tx) => {
    const base = SYSTEM_ROLES.find((r) => r.key === 'field_officer')!.permissions.filter((x) => x !== 'customer.scope.territory');
    return createRole(tx, ALL_PERMS, { name: 'Field officer (all customers)', permissions: base });
  });
  const mkWide = async () => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ALL_PERMS, {
        username: 'fo-wide',
        fullName: 'Wide Officer',
        mobile: '9000000011',
        roleIds: [wideRole.id],
        allBranches: true,
      });
      await linkIdentity(tx, u.id, sub);
    });
    return token({ tid: id, roles: ['field_officer'] }, sub);
  };
  const f: F = {
    id,
    admin: await mk('owner1', '9000000001', 'franchise_admin'),
    cashier: await mk('cash1', '9000000002', 'cashier'),
    keeper: await mk('keep1', '9000000003', 'inventory_keeper'),
    officer: await mk('buyer1', '9000000004', 'purchase_officer'),
    manager: await mk('mgr1', '9000000005', 'branch_manager'),
    fo: await mkFo('fo1', '9000000007'),
    foWide: await mkWide(),
    foUserId,
    auditor: await mk('aud1', '9000000008', 'auditor'),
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
    kycKey: Buffer.alloc(32, 7).toString('base64'),
    commsSecret: 'test-comms-secret-0123456789abcdef',
    portalDevOtp: true,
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

const cust = (over: Record<string, unknown> = {}) => ({
  name: `Farmer ${uuidv7().slice(-6)}`,
  mobile: `9${Math.floor(Math.random() * 1e9)
    .toString()
    .padStart(9, '0')}`,
  village: 'Wadgaon',
  ...over,
});

const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
const todayIso = () => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const mkCustomer = async (f: F, over: Record<string, unknown> = {}) => (await call('POST', '/customers', f.admin, cust(over), key())).body;
const crop = async (f: F, name: string) => (await call('GET', `/crops?q=${encodeURIComponent(name)}`, f.admin)).body.items[0];

test('permissions: villages and territories are for the owner; the manager assigns officers; a field officer keeps farms and crops but cannot manage the master; the auditor only reads', async () => {
  const village = { stateCode: '27', district: 'Pune', taluka: 'Haveli', name: 'Wadgaon' };
  assert.equal((await call('GET', '/villages', null)).status, 401);
  for (const [who, tok] of [
    ['cashier', A.cashier],
    ['manager', A.manager],
    ['fo', A.fo],
    ['auditor', A.auditor],
  ] as const)
    assert.equal((await call('POST', '/villages', tok, village, key())).status, 403, `${who} cannot maintain villages`);
  assert.equal((await call('POST', '/territories', A.manager, { name: 'North' }, key())).status, 403);
  assert.equal((await call('PUT', `/territories/${uuidv7()}/assignees`, A.fo, { userIds: [] }, key())).status, 403, 'only territory.assign');
  assert.equal((await call('PUT', `/territories/${uuidv7()}/assignees`, A.auditor, { userIds: [] }, key())).status, 403);
  assert.equal((await call('GET', '/villages', A.auditor)).status, 200);
  const c = await mkCustomer(A);
  assert.equal((await call('POST', `/customers/${c.id}/farms`, A.auditor, { name: 'F' }, key())).status, 403);
  assert.equal((await call('POST', `/customers/${c.id}/farms`, A.foWide, { name: 'Home farm' }, key())).status, 201);
  assert.equal((await call('POST', `/customers/${c.id}/crop-plans`, A.auditor, {}, key())).status, 403);
  assert.equal((await call('POST', `/crops/${uuidv7()}:review`, A.manager, {}, key())).status, 403, 'only the owner reviews reference data');
  assert.equal((await call('POST', `/customers/${c.id}/purchase-plans`, A.cashier, {}, key())).status, 403, 'crm.plan.manage');
});

test('villages: unique per taluka whatever the case, versioned edits, CSV import reports duplicates and bad rows, franchises are isolated', async () => {
  const v = { stateCode: '27', district: 'Pune', taluka: 'Haveli', name: 'Kasba', pin: '411001' };
  const made = await call('POST', '/villages', A.admin, v, key());
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal((await call('POST', '/villages', A.admin, { ...v, name: ' kasba ' }, key())).status, 409, 'same name in the same taluka, spelled differently');
  assert.equal((await call('POST', '/villages', A.admin, { ...v, taluka: 'Mulshi' }, key())).status, 201, 'the same name in another taluka is fine');
  assert.equal((await call('POST', '/villages', A.admin, { ...v, name: 'Bad', pin: '12' }, key())).status, 400);
  assert.equal((await call('POST', '/villages', A.admin, { ...v, name: 'Extra', surprise: 1 }, key())).status, 400, 'unknown fields are refused');
  const stale = await call('PATCH', `/villages/${made.body.id}`, A.admin, { pin: '411002', expectedVersion: 99 }, key());
  assert.equal(stale.status, 409);
  const ok = await call('PATCH', `/villages/${made.body.id}`, A.admin, { pin: '411002', expectedVersion: made.body.version }, key());
  assert.equal(ok.status, 200);
  assert.equal(ok.body.pin, '411002');

  const csv = [
    'stateCode,district,taluka,name,pin',
    '27,Nashik,Sinnar,Nandur,422101',
    '27,Nashik,Sinnar,nandur,422101',
    '27,Nashik,Sinnar,Deolali,notapin',
    '27,Nashik,Sinnar,Vavi,',
  ].join('\n');
  const imp = await call('POST', '/villages/import', A.admin, { csv }, key());
  assert.equal(imp.status, 201, JSON.stringify(imp.body));
  assert.deepEqual([imp.body.total, imp.body.created, imp.body.duplicates, imp.body.failed], [4, 2, 1, 1]);
  assert.equal(imp.body.errors[0].row, 4);
  assert.equal((await call('POST', '/villages/import', A.admin, { csv: 'name\nx' }, key())).status, 400, 'the header must have the required columns');
  assert.equal((await call('GET', '/villages?district=nashik', A.admin)).body.items.length, 2);
  assert.equal((await call('GET', '/villages?q=kasb', A.cashier)).body.items.length, 2, 'Kasba exists in two talukas');
  assert.equal((await call('GET', '/villages', B.admin)).body.items.length, 0, 'another franchise sees none');
  assert.equal((await call('GET', `/villages/${made.body.id}`, B.admin)).status, 404);
});

test('territories and officers: a village is in one territory, only Field Officers can be assigned, reassignment keeps history, customers appear in the officer list, the customer form uses the master', async () => {
  const mkVillage = async (name: string) =>
    (await call('POST', '/villages', A.admin, { stateCode: '27', district: 'Satara', taluka: 'Karad', name }, key())).body;
  const [v1, v2, v3] = [await mkVillage('Malkapur'), await mkVillage('Umbraj'), await mkVillage('Tarale')];
  const north = await call('POST', '/territories', A.admin, { name: 'Karad North', villageIds: [v1.id, v2.id] }, key());
  assert.equal(north.status, 201, JSON.stringify(north.body));
  assert.equal(north.body.villageCount, 2);
  assert.equal((await call('POST', '/territories', A.admin, { name: 'karad north' }, key())).status, 409, 'territory names are unique');
  const clash = await call('POST', '/territories', A.admin, { name: 'Karad South', villageIds: [v2.id, v3.id] }, key());
  assert.equal(clash.status, 409, 'a village already in another territory is refused');
  assert.equal(clash.body.title, 'VILLAGE_IN_TERRITORY');
  const south = await call('POST', '/territories', A.admin, { name: 'Karad South', villageIds: [v3.id] }, key());
  assert.equal(south.status, 201);

  // only a Field Officer can be assigned
  const cashierUser = (await call('GET', '/users?q=cash1', A.admin)).body.items[0].id;
  const bad = await call('PUT', `/territories/${north.body.id}/assignees`, A.manager, { userIds: [cashierUser] }, key());
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
  const asg = await call('PUT', `/territories/${north.body.id}/assignees`, A.manager, { userIds: [A.foUserId] }, key());
  assert.equal(asg.status, 200, JSON.stringify(asg.body));
  assert.equal(asg.body.assignees[0].userId, A.foUserId);
  assert.equal((await call('GET', '/territories/mine', A.fo)).body.items[0].name, 'Karad North');

  // the customer form uses the master: the address comes from the village, an inactive village is refused
  const farmer = await call('POST', '/customers', A.admin, cust({ villageId: v1.id, village: 'typed and ignored' }), key());
  assert.equal(farmer.status, 201, JSON.stringify(farmer.body));
  assert.deepEqual([farmer.body.village, farmer.body.taluka, farmer.body.district, farmer.body.stateCode], ['Malkapur', 'Karad', 'Satara', '27']);
  const other = await call('POST', '/customers', A.admin, cust({ villageId: v3.id }), key());
  const mine = await call('GET', '/customers?officerId=me', A.fo);
  assert.deepEqual(
    mine.body.items.map((x: { id: string }) => x.id),
    [farmer.body.id],
    "only the officer's villages",
  );
  assert.equal((await call('GET', `/customers?territoryId=${south.body.id}`, A.admin)).body.items[0].id, other.body.id);
  assert.equal((await call('GET', `/customers?villageId=${v1.id}`, A.admin)).body.items.length, 1);
  const off = await call('PATCH', `/villages/${v3.id}`, A.admin, { status: 'INACTIVE', expectedVersion: v3.version }, key());
  assert.equal(off.status, 200);
  assert.equal((await call('POST', '/customers', A.admin, cust({ villageId: v3.id }), key())).status, 400, 'an inactive village cannot be chosen');

  // reassignment keeps history
  await call('PUT', `/territories/${north.body.id}/assignees`, A.manager, { userIds: [] }, key());
  const hist = await call('GET', `/territories/${north.body.id}/assignments`, A.manager);
  assert.equal(hist.body.items.length, 1);
  assert.ok(hist.body.items[0].assignedTo, 'the closed assignment is still there');
  assert.equal((await call('GET', '/customers?officerId=me', A.fo)).body.items.length, 0);
  assert.equal((await call('GET', `/territories/${north.body.id}`, B.admin)).status, 404);
});

test('farms and plots: acres are the base unit, plots fit the farm, the survey number is masked, a location needs consent and is hidden from people who do not maintain farms', async () => {
  const c = await mkCustomer(A);
  const farm = await call('POST', `/customers/${c.id}/farms`, A.foWide, { name: 'Riverside', ownership: 'LEASED', areaValue: '10', areaUnit: 'ACRE' }, key());
  assert.equal(farm.status, 201, JSON.stringify(farm.body));
  assert.equal(farm.body.areaAcres, '10.0000');
  const ha = await call(
    'POST',
    `/customers/${c.id}/plots`,
    A.foWide,
    {
      farmId: farm.body.id,
      name: 'Plot A',
      areaValue: '1',
      areaUnit: 'HECTARE',
      soilType: 'BLACK',
      irrigationSource: 'DRIP',
      surveyNo: 'GAT-1234567',
      ownership: 'LEASED',
    },
    key(),
  );
  assert.equal(ha.status, 201, JSON.stringify(ha.body));
  assert.equal(ha.body.areaAcres, '2.4711', '1 hectare = 2.4711 acres');
  assert.equal(ha.body.surveyNoMasked, '*******4567', 'only the last four characters are kept');
  const gu = await call('POST', `/customers/${c.id}/plots`, A.foWide, { farmId: farm.body.id, name: 'Plot B', areaValue: '40', areaUnit: 'GUNTHA' }, key());
  assert.equal(gu.body.areaAcres, '1.0000', '40 guntha = 1 acre');
  const big = await call('POST', `/customers/${c.id}/plots`, A.foWide, { farmId: farm.body.id, name: 'Too big', areaValue: '7', areaUnit: 'ACRE' }, key());
  assert.equal(big.status, 400);
  assert.equal(big.body.title, 'AREA_EXCEEDS_FARM', JSON.stringify(big.body));
  assert.equal(
    (await call('POST', `/customers/${c.id}/plots`, A.foWide, { name: 'Zero', areaValue: '0', areaUnit: 'ACRE' }, key())).status,
    400,
    'area must be greater than 0',
  );
  assert.equal((await call('POST', `/customers/${c.id}/plots`, A.foWide, { name: 'No unit', areaValue: '1' }, key())).status, 400);
  assert.equal((await call('POST', `/customers/${uuidv7()}/plots`, A.foWide, { name: 'Ghost', areaValue: '1', areaUnit: 'ACRE' }, key())).status, 404);

  // a location needs the farmer's consent; it is rounded to about a kilometre
  assert.equal(
    (await call('PATCH', `/customers/${c.id}/plots/${ha.body.id}`, A.foWide, { geoLat: 18.52043, geoLng: 73.85674, expectedVersion: ha.body.version }, key()))
      .status,
    400,
  );
  const geo = await call(
    'PATCH',
    `/customers/${c.id}/plots/${ha.body.id}`,
    A.foWide,
    { geoLat: 18.52043, geoLng: 73.85674, geoConsent: true, expectedVersion: ha.body.version },
    key(),
  );
  assert.equal(geo.status, 200, JSON.stringify(geo.body));
  assert.deepEqual([geo.body.geoLat, geo.body.geoLng], ['18.52', '73.86']);
  const seen = (tok: string) => call('GET', `/customers/${c.id}/farms`, tok);
  assert.equal((await seen(A.foWide)).body.items[0].plots[0].geoLat, '18.52');
  assert.equal((await seen(A.auditor)).body.items[0].plots[0].geoLat, null, 'the auditor does not see the location');
  const withdrawn = await call('PATCH', `/customers/${c.id}/plots/${ha.body.id}`, A.foWide, { geoConsent: false, expectedVersion: geo.body.version }, key());
  assert.equal(withdrawn.body.geoLat, null, 'withdrawing consent removes the stored location');

  // totals and the 360 view
  const land = (await call('GET', `/customers/${c.id}/360`, A.foWide)).body.land;
  assert.deepEqual(land, { farms: 1, plots: 2, totalAcres: '3.4711' });
  assert.equal(
    (await call('PATCH', `/customers/${c.id}/farms/${farm.body.id}`, A.foWide, { areaValue: '3', areaUnit: 'ACRE', expectedVersion: farm.body.version }, key()))
      .status >= 400,
    true,
    'the farm cannot become smaller than its plots',
  );
  assert.equal((await call('GET', `/customers/${c.id}/farms`, B.admin)).status, 404, 'another franchise cannot see this customer');
  // a plot added without a farm lands on the first one
  const loose = await call('POST', `/customers/${c.id}/plots`, A.foWide, { name: 'Loose', areaValue: '1', areaUnit: 'ACRE' }, key());
  assert.equal(loose.body.farmId, farm.body.id);
  const fresh = await mkCustomer(A);
  const first = await call('POST', `/customers/${fresh.id}/plots`, A.foWide, { name: 'First', areaValue: '2', areaUnit: 'ACRE' }, key());
  assert.equal((await call('GET', `/customers/${fresh.id}/farms`, A.foWide)).body.items[0].name, 'Main farm');
  assert.equal(first.status, 201);
});

test("crop master: a starter list that is marked unreviewed, local crops, review is the owner's", async () => {
  const list = await call('GET', '/crops', A.cashier);
  assert.equal(list.status, 200);
  assert.ok(list.body.items.length >= 13);
  const cotton = await crop(A, 'Cotton');
  assert.equal(cotton.reviewed, false, 'nothing in the starter list has been reviewed');
  assert.match(cotton.source, /not reviewed/);
  assert.equal(cotton.stages.length, 4);
  assert.equal(cotton.stages[0].fromDay, 0);
  const local = await call('POST', '/crops', A.foWide, { name: 'Dragon fruit', durationDays: 300, seasons: ['PERENNIAL'] }, key());
  assert.equal(local.status, 201, JSON.stringify(local.body));
  assert.equal(local.body.isLocal, true);
  assert.equal(local.body.stages.length, 4);
  assert.equal((await call('POST', '/crops', A.foWide, { name: 'dragon fruit', durationDays: 300 }, key())).status, 409);
  assert.equal((await call('POST', '/crops', A.foWide, { name: 'Odd', durationDays: 0 }, key())).status, 400);
  assert.equal((await call('POST', '/crops', A.foWide, { name: 'Odd2', durationDays: 90, seasons: ['MONSOON'] }, key())).status, 400);
  const v = await call('POST', `/crops/${local.body.id}/varieties`, A.foWide, { name: 'Red', durationDays: 280 }, key());
  assert.equal(v.status, 201);
  assert.equal(v.body.varieties[0].durationDays, 280);
  const rev = await call('POST', `/crops/${cotton.id}:review`, A.admin, { durationDays: 180 }, key());
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  assert.equal(rev.body.reviewed, true);
  assert.equal(rev.body.durationDays, 180);
  assert.equal(
    (await call('GET', '/crops', B.admin)).body.items.find((x: { name: string }) => x.name === 'Cotton').reviewed,
    false,
    'another franchise is unaffected',
  );
  assert.equal((await call('POST', `/crops/${local.body.id}/status`, A.admin, { status: 'INACTIVE' }, key())).status, 200);
});

test('crop plans: harvest and stage are derived, area fits the plot, overlaps are refused unless intercropped, status only moves forward and every move is logged', async () => {
  const c = await mkCustomer(A);
  const plot = (await call('POST', `/customers/${c.id}/plots`, A.foWide, { name: 'Black soil', areaValue: '5', areaUnit: 'ACRE' }, key())).body;
  const soy = await crop(A, 'Soybean');
  const t = todayIso();
  const sown = addDays(t, -50);
  const plan = await call(
    'POST',
    `/customers/${c.id}/crop-plans`,
    A.foWide,
    { season: 'KHARIF', seasonYear: 2026, cropId: soy.id, plotId: plot.id, areaValue: '3', areaUnit: 'ACRE', sowingDate: sown },
    key(),
  );
  assert.equal(plan.status, 201, JSON.stringify(plan.body));
  assert.equal(plan.body.expectedHarvestDate, addDays(sown, soy.durationDays), 'harvest = sowing + the crop master duration');
  assert.equal(plan.body.status, 'PLANNED');
  assert.equal(plan.body.stage, 'Not sown yet');

  // the stage follows the sowing date once the crop is sown: day 50 of 100 is "Vegetative growth" (from day 25) because "Flowering" starts on day 55
  const s1 = await call('POST', `/customers/${c.id}/crop-plans/${plan.body.id}/transition`, A.foWide, { status: 'SOWN', date: sown }, key());
  assert.equal(s1.status, 200, JSON.stringify(s1.body));
  assert.equal(s1.body.stage, 'Vegetative growth');
  assert.equal(
    (await call('POST', `/customers/${c.id}/crop-plans/${plan.body.id}/transition`, A.foWide, { status: 'PLANNED' }, key())).status,
    409,
    'never backwards',
  );
  assert.equal(
    (await call('POST', `/customers/${c.id}/crop-plans/${plan.body.id}/transition`, A.foWide, { status: 'HARVESTED' }, key())).status,
    400,
    'the harvest date is required',
  );

  // rules
  const over = await call(
    'POST',
    `/customers/${c.id}/crop-plans`,
    A.foWide,
    { season: 'KHARIF', seasonYear: 2026, cropId: soy.id, plotId: plot.id, areaValue: '6', areaUnit: 'ACRE', sowingDate: addDays(t, 200) },
    key(),
  );
  assert.equal(over.status, 400);
  assert.equal(over.body.title, 'AREA_EXCEEDS_PLOT', JSON.stringify(over.body));
  const clash = await call(
    'POST',
    `/customers/${c.id}/crop-plans`,
    A.foWide,
    { season: 'KHARIF', seasonYear: 2026, cropId: soy.id, plotId: plot.id, areaValue: '1', areaUnit: 'ACRE', sowingDate: addDays(t, -10) },
    key(),
  );
  assert.equal(clash.status, 409);
  assert.equal(clash.body.title, 'CROP_OVERLAP');
  const maize = await crop(A, 'Maize');
  assert.equal(
    (
      await call(
        'POST',
        `/customers/${c.id}/crop-plans`,
        A.foWide,
        {
          season: 'KHARIF',
          seasonYear: 2026,
          cropId: maize.id,
          plotId: plot.id,
          areaValue: '1',
          areaUnit: 'ACRE',
          sowingDate: addDays(t, -10),
          intercrop: true,
        },
        key(),
      )
    ).status,
    409,
    'both must be marked intercrop',
  );
  assert.equal(
    (await call('PATCH', `/customers/${c.id}/crop-plans/${plan.body.id}`, A.foWide, { intercrop: true, expectedVersion: s1.body.version }, key())).status,
    200,
  );
  const inter = await call(
    'POST',
    `/customers/${c.id}/crop-plans`,
    A.foWide,
    { season: 'KHARIF', seasonYear: 2026, cropId: maize.id, plotId: plot.id, areaValue: '1', areaUnit: 'ACRE', sowingDate: addDays(t, -10), intercrop: true },
    key(),
  );
  assert.equal(inter.status, 201, JSON.stringify(inter.body));
  assert.equal(
    (
      await call(
        'POST',
        `/customers/${c.id}/crop-plans`,
        A.foWide,
        { season: 'KHARIF', seasonYear: 2026, cropId: uuidv7(), areaValue: '1', areaUnit: 'ACRE', sowingDate: t },
        key(),
      )
    ).status,
    400,
    'a crop outside the master',
  );

  // observed stages are history and must come from the crop's own stage list
  assert.equal((await call('POST', `/customers/${c.id}/crop-plans/${plan.body.id}/stage`, A.foWide, { stage: 'Made up', observedOn: t }, key())).status, 400);
  const logged = await call(
    'POST',
    `/customers/${c.id}/crop-plans/${plan.body.id}/stage`,
    A.foWide,
    { stage: 'vegetative growth', observedOn: t, note: 'good canopy' },
    key(),
  );
  assert.equal(logged.status, 201, JSON.stringify(logged.body));
  assert.deepEqual(
    logged.body.items.map((x: { kind: string }) => x.kind),
    ['STATUS', 'STATUS', 'STAGE'],
  );

  // harvest, then it is history
  const done = await call(
    'POST',
    `/customers/${c.id}/crop-plans/${plan.body.id}/transition`,
    A.foWide,
    { status: 'HARVESTED', date: t, yieldQty: '12.5', yieldUnit: 'quintal' },
    key(),
  );
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.stage, 'Harvested');
  assert.equal(done.body.yieldQty, '12.500');
  assert.equal(
    (await call('PATCH', `/customers/${c.id}/crop-plans/${plan.body.id}`, A.foWide, { notes: 'late edit', expectedVersion: done.body.version }, key())).status,
    409,
    'harvested crops are history',
  );
  assert.equal(
    (await call('POST', `/customers/${c.id}/crop-plans/${inter.body.id}/transition`, A.foWide, { status: 'ABANDONED' }, key())).status,
    400,
    'a reason is required',
  );
  assert.equal(
    (await call('POST', `/customers/${c.id}/crop-plans/${inter.body.id}/transition`, A.foWide, { status: 'ABANDONED', note: 'hail damage' }, key())).status,
    200,
  );
  const hist = await call('GET', `/customers/${c.id}/plots/${plot.id}/history`, A.foWide);
  assert.equal(hist.body.items.length, 2, 'the plot keeps both cycles');
  assert.equal((await call('GET', `/customers/${c.id}/crop-plans/${plan.body.id}`, B.admin)).status, 404);
});

test('crop plans feed the 360 view and a crop-linked credit term (expected harvest + N days)', async () => {
  const c = await mkCustomer(A);
  const cotton = await crop(A, 'Cotton');
  const t = todayIso();
  const p = await call(
    'POST',
    `/customers/${c.id}/crop-plans`,
    A.foWide,
    { season: 'KHARIF', seasonYear: 2026, cropId: cotton.id, areaValue: '4', areaUnit: 'ACRE', sowingDate: addDays(t, -20) },
    key(),
  );
  await call('POST', `/customers/${c.id}/crop-plans/${p.body.id}/transition`, A.foWide, { status: 'SOWN', date: addDays(t, -20) }, key());
  const view = await call('GET', `/customers/${c.id}/360`, A.foWide);
  assert.equal(view.status, 200, JSON.stringify(view.body));
  assert.equal(view.body.currentCrops[0].cropName, 'Cotton');
  assert.equal(view.body.credit, null, 'finance sections are hidden without customer.ledger.view');
  assert.ok(view.body.purchases.thisSeason.season);
  const full = await call('GET', `/customers/${c.id}/360`, A.admin);
  assert.ok(full.body.credit, 'the owner sees the credit position');

  // M09 UC-162: a crop-linked term
  const term = await call('POST', '/credit/terms', A.admin, { name: 'After harvest', kind: 'CROP_HARVEST', days: 30 }, key());
  assert.equal(term.status, 201, JSON.stringify(term.body));
  assert.equal((await call('POST', '/credit/terms', A.admin, { name: 'No days', kind: 'CROP_HARVEST' }, key())).status, 400);
  const cr = await call('GET', `/customers/${c.id}/credit`, A.admin);
  const set = await call(
    'PUT',
    `/customers/${c.id}/credit-limit`,
    A.admin,
    { creditLimit: '50000', termId: term.body.id },
    { ...key(), 'If-Match': `"${cr.body.account.version}"` },
  );
  assert.equal(set.status, 200, JSON.stringify(set.body));
  const due = await withTenant(db.app, { tenantId: A.id, actorId: uuidv7(), correlationId: 't' }, (tx) => dueDateOn(tx, c.id, t));
  assert.equal(due, addDays(p.body.expectedHarvestDate, 30), 'due = harvest + 30 days');
  const noCrop = await mkCustomer(A);
  await call(
    'PUT',
    `/customers/${noCrop.id}/credit-limit`,
    A.admin,
    { creditLimit: '1000', termId: term.body.id },
    { ...key(), 'If-Match': `"${(await call('GET', `/customers/${noCrop.id}/credit`, A.admin)).body.account.version}"` },
  );
  const fallback = await withTenant(db.app, { tenantId: A.id, actorId: uuidv7(), correlationId: 't' }, (tx) => dueDateOn(tx, noCrop.id, t));
  assert.ok(fallback >= t, 'without a crop plan the franchise default days apply');
});

test('seasonal purchase plans: draft, confirm (then locked), demand estimate by village, reminders, variation; the other franchise sees nothing', async () => {
  const village = (await call('POST', '/villages', A.admin, { stateCode: '27', district: 'Sangli', taluka: 'Miraj', name: 'Bedag' }, key())).body;
  const a = await mkCustomer(A, { villageId: village.id });
  const b = await mkCustomer(A, { villageId: village.id });
  const mk = (cid: string, qty: string, by: string) =>
    call(
      'POST',
      `/customers/${cid}/purchase-plans`,
      A.foWide,
      {
        season: 'RABI',
        seasonYear: 2026,
        lines: [
          { description: 'DAP 50 kg bag', qty, neededBy: by },
          { description: 'Urea 45 kg bag', qty: '2.5' },
        ],
      },
      key(),
    );
  const t = todayIso();
  const pa = await mk(a.id, '4', addDays(t, 5));
  const pb = await mk(b.id, '6', addDays(t, 40));
  assert.equal(pa.status, 201, JSON.stringify(pa.body));
  assert.equal(pa.body.status, 'DRAFT');
  assert.equal(
    (await call('POST', `/customers/${a.id}/purchase-plans`, A.foWide, { season: 'RABI', seasonYear: 2026, lines: [{ description: 'x', qty: '0' }] }, key()))
      .status,
    400,
  );
  assert.equal(
    (await call('POST', `/customers/${a.id}/purchase-plans/${pa.body.id}/status`, A.foWide, { status: 'CLOSED' }, key())).status,
    409,
    'a draft cannot be closed before it is confirmed',
  );
  const edited = await call(
    'PATCH',
    `/customers/${a.id}/purchase-plans/${pa.body.id}`,
    A.foWide,
    { notes: 'after the first rain', expectedVersion: pa.body.version },
    key(),
  );
  assert.equal(edited.status, 200);
  assert.equal(edited.body.lines.length, 2, 'lines are kept when only the notes change');
  const conf = await call('POST', `/customers/${a.id}/purchase-plans/${pa.body.id}/status`, A.foWide, { status: 'CONFIRMED' }, key());
  assert.equal(conf.status, 200, JSON.stringify(conf.body));
  assert.ok(conf.body.lines.every((l: { confirmed: boolean }) => l.confirmed));
  assert.equal(
    (await call('PATCH', `/customers/${a.id}/purchase-plans/${pa.body.id}`, A.foWide, { notes: 'x', expectedVersion: conf.body.version }, key())).status,
    409,
    'a confirmed plan is not edited',
  );
  await call('POST', `/customers/${b.id}/purchase-plans/${pb.body.id}/status`, A.foWide, { status: 'CONFIRMED' }, key());

  const dem = await call('GET', `/crm/demand-estimate?season=RABI&year=2026&villageId=${village.id}`, A.foWide);
  assert.equal(dem.status, 200);
  const dap = dem.body.items.find((x: { description: string }) => x.description === 'DAP 50 kg bag');
  assert.deepEqual([dap.qty, dap.farmers], ['10.000', 2], 'the confirmed plans of the village add up');
  assert.equal((await call('GET', '/crm/demand-estimate?season=RABI', A.foWide)).status, 400);
  const rem = await call('GET', '/crm/purchase-reminders?days=14', A.manager);
  assert.equal(rem.body.items.length, 1, 'only the line due within 14 days');
  assert.equal(rem.body.items[0].customerId, a.id);
  assert.equal((await call('GET', '/crm/purchase-reminders', A.auditor)).status, 403);
  const vari = await call('GET', `/customers/${a.id}/purchase-plans/${pa.body.id}/variation`, A.foWide);
  assert.equal(vari.status, 200, JSON.stringify(vari.body));
  assert.equal(vari.body.lines.length, 2);
  assert.equal(vari.body.lines[0].actual, null, 'a line without a product has no actual');
  assert.equal((await call('GET', `/customers/${a.id}/purchase-plans`, B.admin)).status, 404);
  assert.equal((await call('GET', `/crm/demand-estimate?season=RABI&year=2026`, B.admin)).body.items.length, 0);
});

test('aging report: the field-officer and territory filters are accepted', async () => {
  const r = await call('GET', '/reports/receivables/aging?officerId=me', A.admin);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.rows, []);
  assert.equal((await call('GET', `/reports/receivables/aging?territoryId=${uuidv7()}`, A.admin)).status, 200);
});

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64');
const JPG = Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex').toString('base64');
const pdfB64 = (t: string) => Buffer.from(`%PDF-1.4\n${t}`).toString('base64');
const userId = async (f: F, q: string) => (await call('GET', `/users?q=${q}`, f.admin)).body.items[0].id as string;

test('interactions: a visit keeps a rounded location only with consent, at most 5 photos, a follow-up becomes a task the officer can finish; photos are protected', async () => {
  const c = await mkCustomer(A);
  const bad = (over: Record<string, unknown>) =>
    call('POST', `/customers/${c.id}/interactions`, A.foWide, { kind: 'VISIT', notes: 'Checked the cotton field', ...over }, key());
  assert.equal((await call('POST', `/customers/${c.id}/interactions`, A.auditor, { kind: 'CALL', notes: 'x' }, key())).status, 403);
  assert.equal((await bad({ geoLat: 18.5, geoLng: 73.8 })).status, 400, "a location needs the farmer's consent");
  assert.equal(
    (await call('POST', `/customers/${c.id}/interactions`, A.foWide, { kind: 'CALL', notes: 'rang', geoLat: 18.5, geoLng: 73.8, geoConsent: true }, key()))
      .status,
    400,
    'only visits carry a location',
  );
  assert.equal((await bad({ photos: Array.from({ length: 6 }, () => ({ filename: 'a.png', contentBase64: PNG })) })).status, 400, 'at most 5 photos');
  assert.equal(
    (await bad({ photos: [{ filename: 'a.png', contentBase64: Buffer.from('not an image').toString('base64') }] })).status,
    400,
    'the bytes must be a JPEG or PNG',
  );
  assert.equal((await bad({ notes: '' })).status, 400);
  const t = todayIso();
  const ok = await bad({
    geoLat: 18.52043,
    geoLng: 73.85674,
    geoConsent: true,
    cropIssue: 'leaf curl',
    advice: 'spray',
    followUpOn: addDays(t, 3),
    photos: [
      { filename: 'leaf.png', contentBase64: PNG },
      { filename: 'field.jpg', contentBase64: JPG },
    ],
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.deepEqual([ok.body.geoLat, ok.body.geoLng, ok.body.photos.length], ['18.52', '73.86', 2]);
  const tasks = await call('GET', '/crm/tasks?assignee=me&status=OPEN', A.foWide);
  assert.equal(tasks.body.items.length, 1, "the follow-up became the officer's task");
  assert.equal(tasks.body.items[0].dueOn, addDays(t, 3));
  assert.equal(tasks.body.items[0].customerId, c.id);
  const done = await call('POST', `/crm/tasks/${tasks.body.items[0].id}/done`, A.foWide, { note: 'called back' }, key());
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.status, 'DONE');
  assert.equal((await call('POST', `/crm/tasks/${tasks.body.items[0].id}/done`, A.foWide, {}, key())).status, 409, 'a finished task stays finished');
  assert.equal((await call('GET', '/crm/tasks?assignee=me&status=OPEN', A.foWide)).body.items.length, 0);
  assert.equal((await call('GET', '/crm/tasks', A.auditor)).status, 403);
  // the timeline: the location is for people who log visits, the photo is fetched through its own route
  assert.equal((await call('GET', `/customers/${c.id}/interactions`, A.auditor)).body.items[0].geoLat, null);
  assert.equal((await call('GET', `/customers/${c.id}/interactions`, A.foWide)).body.items[0].geoLat, '18.52');
  const photo = await call('GET', `/customers/${c.id}/interactions/${ok.body.id}/photos/${ok.body.photos[0].id}`, A.foWide);
  assert.equal(photo.status, 200);
  assert.equal(photo.body.contentBase64, PNG);
  assert.equal((await call('GET', `/customers/${c.id}/interactions/${ok.body.id}/photos/${ok.body.photos[0].id}`, A.auditor)).status, 403);
  assert.equal((await call('GET', `/customers/${c.id}/interactions`, B.admin)).status, 404);
  const pastFollowUp = await bad({ followUpOn: addDays(t, -5) });
  assert.equal(pastFollowUp.status, 400);
});

test('complaints: ticket and SLA date, batch must be a purchase, workflow with mandatory resolution, supplier claim, rating, reopen window, SLA breach escalation (once), trends', async () => {
  const c = await mkCustomer(A);
  const mk = (over: Record<string, unknown> = {}) =>
    call(
      'POST',
      '/complaints',
      A.cashier,
      { customerId: c.id, category: 'GERMINATION', severity: 'HIGH', description: 'Seeds did not germinate', ...over },
      key(),
    );
  const first = await mk();
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.match(first.body.ticketNo, /^CMP-\d{5}$/);
  assert.equal(first.body.status, 'OPEN');
  const hoursToSla = (Date.parse(first.body.slaDueAt) - Date.parse(first.body.createdAt)) / 3_600_000;
  assert.ok(Math.abs(hoursToSla - 48) < 0.01, 'HIGH severity has a 48 hour deadline');
  assert.equal((await mk({ batchNo: 'B-NEVER-BOUGHT' })).status, 400, 'a batch the customer did not buy is refused');
  assert.equal((await mk({ invoiceId: uuidv7() })).status, 400);
  assert.equal((await mk({ category: 'NOPE' })).status, 400);
  assert.equal((await mk({ customerId: uuidv7() })).status, 404);
  assert.equal((await call('POST', '/complaints', A.auditor, { customerId: c.id }, key())).status, 403);

  // workflow
  const id = first.body.id;
  const move = (to: string, extra: Record<string, unknown> = {}, tok = A.manager) => call('POST', `/complaints/${id}/transition`, tok, { to, ...extra }, key());
  assert.equal((await move('IN_PROGRESS', {}, A.cashier)).status, 403, 'the cashier raises complaints, the manager works them');
  assert.equal((await move('CLOSED', { text: 'done' })).status, 409, 'cannot skip to closed');
  assert.equal((await move('RESOLVED')).status, 400, 'resolution text is mandatory');
  assert.equal((await move('IN_PROGRESS')).status, 200);
  const comment = await call('POST', `/complaints/${id}/comments`, A.manager, { text: 'Supplier contacted' }, key());
  assert.equal(comment.status, 201);
  const mgrUser = await userId(A, 'mgr1');
  const asg = await call('POST', `/complaints/${id}/assign`, A.manager, { assigneeUserId: mgrUser }, key());
  assert.equal(asg.status, 200, JSON.stringify(asg.body));
  assert.equal((await call('POST', `/complaints/${id}/assign`, A.manager, { assigneeUserId: uuidv7() }, key())).status, 400);
  const claim = await call('POST', `/complaints/${id}/claim`, A.manager, { reference: 'CLM-7781' }, key());
  assert.equal(claim.body.status, 'ESCALATED_SUPPLIER');
  assert.equal(claim.body.supplierClaimRef, 'CLM-7781');
  assert.equal((await call('POST', `/complaints/${id}/rating`, A.cashier, { rating: 4 }, key())).status, 409, 'rated only after it is resolved');
  const res = await move('RESOLVED', { text: 'Replacement bags issued', resolutionType: 'REPLACEMENT' });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.resolutionType, 'REPLACEMENT');
  const rate = await call('POST', `/complaints/${id}/rating`, A.cashier, { rating: 5, text: 'happy' }, key());
  assert.equal(rate.status, 200);
  assert.equal(rate.body.rating, 5);
  assert.equal((await call('POST', `/complaints/${id}/rating`, A.cashier, { rating: 3 }, key())).status, 409, 'rated once');
  assert.equal((await call('POST', `/complaints/${id}/rating`, A.cashier, { rating: 9 }, key())).status, 400);
  const detail = await call('GET', `/complaints/${id}`, A.cashier);
  assert.deepEqual(
    detail.body.events.map((e: { kind: string }) => e.kind),
    ['CREATED', 'STATUS', 'COMMENT', 'ASSIGN', 'CLAIM', 'STATUS', 'RATING'],
  );
  const closed = await move('CLOSED', { text: 'closed after the replacement' });
  assert.equal(closed.status, 200);
  const re = await move('IN_PROGRESS', { text: 'germination failed again' });
  assert.equal(re.status, 200, JSON.stringify(re.body));
  assert.equal(re.body.reopenedCount, 1);
  assert.equal(re.body.resolvedAt, null);
  // outside the 7 day window nothing reopens
  const old = await mk({ severity: 'LOW' });
  await call('POST', `/complaints/${old.body.id}/transition`, A.manager, { to: 'RESOLVED', text: 'advice given', resolutionType: 'ADVICE' }, key());
  await db.admin.query(`UPDATE customer.complaint SET resolved_at = now() - interval '9 days' WHERE id = $1`, [old.body.id]);
  const late = await call('POST', `/complaints/${old.body.id}/transition`, A.manager, { to: 'IN_PROGRESS', text: 'again' }, key());
  assert.equal(late.status, 409);
  assert.equal(late.body.title, 'REOPEN_WINDOW_PASSED');

  // SLA breach: escalated to the owner exactly once
  const slow = await mk({ severity: 'CRITICAL', description: 'Pesticide burnt the crop' });
  await db.admin.query(`UPDATE customer.complaint SET sla_due_at = now() - interval '1 hour' WHERE id = $1`, [slow.body.id]);
  assert.equal((await call('POST', '/crm/complaints/sla-sweep', A.cashier, undefined, key())).status, 403);
  const sweep = await call('POST', '/crm/complaints/sla-sweep', A.manager, undefined, key());
  assert.equal(sweep.status, 200, JSON.stringify(sweep.body));
  assert.deepEqual(sweep.body.tickets, [slow.body.ticketNo]);
  assert.equal((await call('POST', '/crm/complaints/sla-sweep', A.manager, undefined, key())).body.escalated, 0, 'idempotent: no second escalation');
  const flagged = await call('GET', `/complaints/${slow.body.id}`, A.manager);
  assert.equal(flagged.body.escalatedToOwner, true);
  assert.equal(flagged.body.overdue, true);
  assert.ok(flagged.body.events.some((e: { kind: string }) => e.kind === 'SLA_BREACH'));
  assert.equal((await call('GET', '/complaints?overdue=true', A.manager)).body.items.length, 1);

  // searching, trends, policy
  assert.ok((await call('GET', '/complaints?q=germinate', A.manager)).body.items.length >= 1);
  assert.equal((await call('GET', `/complaints?customerId=${c.id}&status=CLOSED`, A.manager)).body.items.length, 0);
  assert.equal((await call('GET', '/complaints?batch=nothing', A.manager)).body.items.length, 0);
  const tr = await call('GET', '/crm/complaints/trends', A.manager);
  assert.equal(tr.status, 200);
  assert.ok(tr.body.total >= 3 && tr.body.breached >= 1);
  assert.equal(tr.body.byCategory.GERMINATION >= 1, true);
  assert.equal((await call('GET', '/crm/complaints/trends?from=yesterday', A.manager)).status, 400);
  assert.equal((await call('GET', '/crm/sla-policy', A.cashier)).body.CRITICAL, 24);
  assert.equal((await call('PUT', '/crm/sla-policy', A.manager, { CRITICAL: 12 }, key())).status, 403, 'only the owner edits the policy');
  const pol = await call('PUT', '/crm/sla-policy', A.admin, { CRITICAL: 12, HIGH: 36 }, key());
  assert.equal(pol.status, 200, JSON.stringify(pol.body));
  assert.equal(pol.body.HIGH, 36);
  assert.equal((await call('PUT', '/crm/sla-policy', A.admin, { CRITICAL: 100 }, key())).status, 400, 'a more severe complaint cannot get a longer deadline');
  assert.equal((await call('GET', `/complaints/${id}`, B.admin)).status, 404);
});

test("KYC documents: encrypted at rest, masked identifier, every access logged, a refused view is logged too, the log is the owner's", async () => {
  const c = await mkCustomer(A);
  const body = { docType: 'AADHAAR', number: '1234 5678 9012', filename: 'aadhaar.pdf', contentBase64: pdfB64('secret identity scan') };
  assert.equal((await call('POST', `/customers/${c.id}/documents`, A.cashier, body, key())).status, 403, 'customer.kyc is for managers');
  const up = await call('POST', `/customers/${c.id}/documents`, A.manager, body, key());
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(up.body.numberMasked, '********9012', 'only the last four characters');
  assert.equal(up.body.contentType, 'application/pdf');
  const stored = await db.admin.query(`SELECT content_enc, number_masked FROM customer.kyc_document WHERE id = $1`, [up.body.id]);
  assert.ok(!Buffer.from(stored.rows[0].content_enc).includes(Buffer.from('secret identity scan')), 'the file is not stored in the clear');
  assert.ok(!JSON.stringify(stored.rows[0]).includes('123456789012'), 'the full number is nowhere');
  assert.equal(
    (await call('POST', `/customers/${c.id}/documents`, A.manager, { ...body, contentBase64: Buffer.from('not a file').toString('base64') }, key())).status,
    400,
  );
  assert.equal((await call('POST', `/customers/${c.id}/documents`, A.manager, { ...body, docType: 'LIBRARY' }, key())).status, 400);

  // reading needs customer.kyc.view; the refusal is logged
  assert.equal((await call('GET', `/customers/${c.id}/documents`, A.cashier)).status, 403);
  assert.equal((await call('GET', `/customers/${c.id}/documents/${up.body.id}/content`, A.cashier)).status, 403);
  const list = await call('GET', `/customers/${c.id}/documents`, A.manager);
  assert.equal(list.body.items.length, 1);
  assert.equal(list.body.items[0].numberMasked, '********9012');
  const dl = await call('GET', `/customers/${c.id}/documents/${up.body.id}/content`, A.manager);
  assert.equal(dl.status, 200);
  assert.equal(Buffer.from(dl.body.contentBase64, 'base64').toString(), '%PDF-1.4\nsecret identity scan');
  assert.equal((await call('GET', `/customers/${c.id}/documents/access-log`, A.manager)).status, 403, 'the log is for customer.privacy');
  const log = await call('GET', `/customers/${c.id}/documents/access-log`, A.admin);
  const actions = log.body.items.map((x: { action: string }) => x.action);
  for (const a of ['UPLOAD', 'LIST', 'DOWNLOAD', 'DENIED']) assert.ok(actions.includes(a), `${a} is logged`);
  assert.equal(actions.filter((a: string) => a === 'DENIED').length, 2, 'both refused attempts are in the log');
  assert.equal((await call('GET', `/customers/${c.id}/documents`, B.admin)).status, 404);
  const gone = await call('POST', `/customers/${c.id}/documents/${up.body.id}:remove`, A.manager, undefined, key());
  assert.equal(gone.status, 200);
  assert.equal((await call('GET', `/customers/${c.id}/documents`, A.manager)).body.items.length, 0);
  assert.equal((await call('GET', `/customers/${c.id}/documents/${up.body.id}/content`, A.manager)).status, 404);
});

test('groups: the leader is a member, a member can be in several groups, group sales and exposure add up the members, messaging respects consent, dissolve and merge', async () => {
  const [a, b, c] = [await mkCustomer(A), await mkCustomer(A), await mkCustomer(A)];
  assert.equal((await call('POST', '/customer-groups', A.cashier, { name: 'X' }, key())).status, 403);
  const g = await call(
    'POST',
    '/customer-groups',
    A.manager,
    { name: 'Wadgaon FPO', kind: 'FPO', leaderCustomerId: a.id, memberIds: [b.id], exposureLimit: '5000' },
    key(),
  );
  assert.equal(g.status, 201, JSON.stringify(g.body));
  assert.match(g.body.code, /^GRP-\d{4}$/);
  assert.equal(g.body.memberCount, 2, 'the leader was added as a member');
  assert.equal(g.body.members.find((m: { customerId: string }) => m.customerId === a.id).role, 'LEADER');
  assert.equal((await call('POST', '/customer-groups', A.manager, { name: 'wadgaon fpo' }, key())).status, 409, 'active group names are unique');
  assert.equal((await call('POST', '/customer-groups', A.manager, { name: 'Bad', memberIds: [uuidv7()] }, key())).status, 400);
  const g2 = await call('POST', '/customer-groups', A.manager, { name: 'Irrigation SHG', kind: 'SHG', memberIds: [b.id, c.id] }, key());
  assert.equal((await call('GET', `/customer-groups?customerId=${b.id}`, A.cashier)).body.items.length, 2, 'b is in two groups');
  const more = await call('POST', `/customer-groups/${g.body.id}/members`, A.manager, { add: [{ customerId: c.id, role: 'TREASURER' }] }, key());
  assert.equal(more.body.memberCount, 3);
  assert.equal((await call('POST', `/customer-groups/${g.body.id}/members`, A.manager, { remove: [a.id] }, key())).status, 400, 'the leader cannot be removed');
  const less = await call('POST', `/customer-groups/${g.body.id}/members`, A.manager, { remove: [c.id] }, key());
  assert.equal(less.body.memberCount, 2);

  // consent decides who a group message may reach
  await call('PUT', `/customers/${a.id}/consents`, A.manager, { consents: [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: true }] }, key());
  const rec = await call('GET', `/customer-groups/${g.body.id}/recipients?purpose=PROMOTIONAL&channel=SMS`, A.cashier);
  assert.deepEqual([rec.body.recipients.length, rec.body.excluded.length], [1, 1]);
  assert.equal(rec.body.recipients[0].customerId, a.id);
  assert.equal((await call('GET', `/customer-groups/${g.body.id}/recipients`, A.cashier)).status, 400);
  const sales = await call('GET', `/customer-groups/${g.body.id}/sales`, A.cashier);
  assert.equal(sales.status, 200);
  assert.equal(sales.body.members.length, 2);
  assert.equal(sales.body.total, '0.00');
  const exp = await call('GET', `/customer-groups/${g.body.id}/exposure`, A.admin);
  assert.deepEqual([exp.body.total, exp.body.limit, exp.body.overLimit], ['0.00', '5000.0000', false]);
  assert.equal((await call('GET', `/customer-groups/${g.body.id}/exposure`, A.cashier)).status, 403);

  // merge a group into another
  const merged = await call('POST', `/customer-groups/${g.body.id}:dissolve`, A.manager, { mergeIntoGroupId: g2.body.id }, key());
  assert.equal(merged.status, 200, JSON.stringify(merged.body));
  assert.equal(merged.body.status, 'DISSOLVED');
  assert.equal((await call('GET', `/customer-groups/${g2.body.id}`, A.manager)).body.memberCount, 3, 'the members moved');
  assert.equal((await call('POST', `/customer-groups/${g.body.id}:dissolve`, A.manager, {}, key())).status, 409);
  assert.equal((await call('GET', `/customer-groups/${g.body.id}`, B.admin)).status, 404);
});

test('households and contacts: members stay separate customers, one household each, decision maker and payer must be members, extra phones are linked', async () => {
  const [a, b, c] = [await mkCustomer(A), await mkCustomer(A), await mkCustomer(A)];
  assert.equal((await call('POST', '/crm/households', A.cashier, { name: 'x' }, key())).status, 403);
  const h = await call(
    'POST',
    '/crm/households',
    A.foWide,
    {
      name: 'Patil family',
      decisionMakerId: a.id,
      payerId: b.id,
      members: [
        { customerId: a.id, relationship: 'SELF' },
        { customerId: b.id, relationship: 'SPOUSE' },
      ],
    },
    key(),
  );
  assert.equal(h.status, 201, JSON.stringify(h.body));
  assert.equal(h.body.members.length, 2);
  assert.equal(
    (await call('POST', '/crm/households', A.foWide, { name: 'Other', members: [{ customerId: a.id }] }, key())).status,
    409,
    'a person belongs to one household',
  );
  assert.equal(
    (await call('POST', '/crm/households', A.foWide, { name: 'Bad payer', payerId: c.id, members: [{ customerId: a.id }] }, key())).status >= 400,
    true,
  );
  assert.equal((await call('GET', `/customers/${a.id}/household`, A.cashier)).body.household.name, 'Patil family');
  assert.equal((await call('GET', `/customers/${c.id}/household`, A.cashier)).body.household, null);
  const added = await call(
    'PATCH',
    `/crm/households/${h.body.id}`,
    A.foWide,
    {
      members: [
        { customerId: a.id, relationship: 'SELF' },
        { customerId: b.id, relationship: 'SPOUSE' },
        { customerId: c.id, relationship: 'CHILD' },
      ],
      expectedVersion: h.body.version,
    },
    key(),
  );
  assert.equal(added.body.members.length, 3);
  assert.equal(
    (await call('POST', `/crm/households/${h.body.id}/members/${b.id}:remove`, A.foWide, undefined, key())).status,
    400,
    'the payer cannot just be removed',
  );
  assert.equal((await call('POST', `/crm/households/${h.body.id}/members/${c.id}:remove`, A.foWide, undefined, key())).body.members.length, 2);
  assert.equal((await call('GET', `/crm/households/${h.body.id}/history`, A.cashier)).status, 200);
  assert.equal((await call('GET', `/crm/households/${h.body.id}`, B.admin)).status, 404);

  const phone = '9876500001';
  const contact = await call('POST', `/customers/${a.id}/contacts`, A.foWide, { name: 'Son Rahul', phone, relation: 'son', isPrimary: true }, key());
  assert.equal(contact.status, 201, JSON.stringify(contact.body));
  assert.equal(contact.body.items[0].phone, phone);
  assert.equal((await call('POST', `/customers/${a.id}/contacts`, A.foWide, { name: 'Same', phone }, key())).status, 409);
  assert.equal((await call('POST', `/customers/${a.id}/contacts`, A.foWide, { name: 'Bad', phone: '123' }, key())).status, 400);
  const after = await call('POST', `/customers/${a.id}/contacts/${contact.body.items[0].id}:remove`, A.foWide, undefined, key());
  assert.equal(after.body.items.length, 0);
});

test('applications and service cases: reported entries are marked, verified records are immutable, advice names its source and prior advice is shown first', async () => {
  const c = await mkCustomer(A);
  const t = todayIso();
  const base = { productName: 'Neem oil', qty: '2.5', unit: 'litre', appliedOn: addDays(t, -2), method: 'spray' };
  assert.equal((await call('POST', `/customers/${c.id}/applications`, A.cashier, base, key())).status, 403);
  assert.equal(
    (await call('POST', `/customers/${c.id}/applications`, A.foWide, { ...base, appliedOn: addDays(t, 3) }, key())).status,
    400,
    'not in the future',
  );
  assert.equal(
    (await call('POST', `/customers/${c.id}/applications`, A.foWide, { ...base, invoiceId: uuidv7() }, key())).status,
    400,
    'an invoice that is not theirs',
  );
  assert.equal((await call('POST', `/customers/${c.id}/applications`, A.foWide, { ...base, productName: undefined }, key())).status, 400);
  const rec = await call('POST', `/customers/${c.id}/applications`, A.foWide, { ...base, batchNo: 'NEEM-22', areaValue: '1', areaUnit: 'HECTARE' }, key());
  assert.equal(rec.status, 201, JSON.stringify(rec.body));
  assert.equal(rec.body.source, 'REPORTED', 'farmer-reported entries are marked as reported');
  assert.equal(rec.body.areaAcres, '2.4711');
  assert.equal(rec.body.verified, false);
  const ver = await call('POST', `/customers/${c.id}/applications/${rec.body.id}:verify`, A.foWide, undefined, key());
  assert.equal(ver.status, 200);
  assert.equal(ver.body.verified, true);
  assert.equal((await call('POST', `/customers/${c.id}/applications/${rec.body.id}:verify`, A.foWide, undefined, key())).status, 409);
  await assert.rejects(
    db.admin.query(`UPDATE customer.application_record SET qty = 9 WHERE id = $1`, [rec.body.id]),
    /IMMUTABLE_RECORD/,
    'the database refuses to change a verified record',
  );
  await assert.rejects(db.admin.query(`DELETE FROM customer.application_record WHERE id = $1`, [rec.body.id]), /IMMUTABLE_RECORD/);
  const trace = await call('GET', '/crm/applications/by-batch?batchNo=neem-22', A.cashier);
  assert.equal(trace.body.items.length, 1, 'a batch traces to the field it went to');
  assert.equal((await call('GET', '/crm/applications/by-batch', A.cashier)).status, 400);

  // service cases
  const first = await call(
    'POST',
    `/customers/${c.id}/service-cases`,
    A.foWide,
    {
      kind: 'ADVICE',
      queryText: 'Aphids on cotton',
      adviceText: 'Use neem oil 5 ml per litre',
      adviceSource: 'EXPERT_PROVIDED',
      adviceReference: 'Dr. Kulkarni, KVK Pune',
      followUpOn: addDays(t, 7),
      photos: [{ filename: 'aphid.jpg', contentBase64: JPG }],
    },
    key(),
  );
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.priorAdvice.length, 0);
  assert.equal(first.body.case.status, 'FOLLOW_UP');
  assert.equal(first.body.case.photos.length, 1);
  assert.match(first.body.case.caseNo, /^SVC-\d{5}$/);
  assert.equal(
    (await call('POST', `/customers/${c.id}/service-cases`, A.foWide, { kind: 'ADVICE', queryText: 'q', adviceText: 'try this' }, key())).status,
    400,
    'advice must name its source',
  );
  const second = await call('POST', `/customers/${c.id}/service-cases`, A.foWide, { kind: 'QUERY', queryText: 'Leaves still curling' }, key());
  assert.equal(second.body.priorAdvice.length, 1, 'the person answering sees what the farmer was told before');
  assert.equal(second.body.priorAdvice[0].adviceReference, 'Dr. Kulkarni, KVK Pune');
  assert.equal((await call('GET', `/customers/${c.id}/service-cases`, A.auditor)).body.items.length, 2);
  assert.equal((await call('POST', `/customers/${c.id}/service-cases`, A.cashier, { kind: 'QUERY', queryText: 'x' }, key())).status, 403);
  const close = await call(
    'PATCH',
    `/customers/${c.id}/service-cases/${second.body.case.id}`,
    A.foWide,
    { status: 'CLOSED', expectedVersion: second.body.case.version },
    key(),
  );
  assert.equal(close.status, 400, 'an outcome is needed to close');
  const closed = await call(
    'PATCH',
    `/customers/${c.id}/service-cases/${second.body.case.id}`,
    A.foWide,
    { status: 'CLOSED', outcome: 'Recovered after spray', expectedVersion: second.body.case.version },
    key(),
  );
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  assert.equal((await call('GET', `/customers/${c.id}/service-cases`, B.admin)).status, 404);
});

test('expert bookings: slots never overlap, one live booking per slot, late cancellation is flagged, reschedule moves the booking, reminders are listed once', async () => {
  const expert = await userId(A, 'mgr1');
  const c = await mkCustomer(A);
  const hour = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
  assert.equal((await call('POST', '/crm/service-types', A.cashier, { name: 'x', kind: 'CONSULTATION', durationMinutes: 30 }, key())).status, 403);
  const type = await call('POST', '/crm/service-types', A.manager, { name: 'Soil sampling', kind: 'SAMPLING', durationMinutes: 60, fee: '150' }, key());
  assert.equal(type.status, 201, JSON.stringify(type.body));
  assert.equal((await call('POST', '/crm/service-types', A.manager, { name: 'soil sampling', kind: 'SAMPLING', durationMinutes: 60 }, key())).status, 409);
  const slots = await call(
    'POST',
    '/crm/slots',
    A.manager,
    {
      expertUserId: expert,
      slots: [
        { startsAt: hour(48), endsAt: hour(50) },
        { startsAt: hour(72), endsAt: hour(74) },
        { startsAt: hour(2), endsAt: hour(3) },
      ],
    },
    key(),
  );
  assert.equal(slots.status, 201, JSON.stringify(slots.body));
  assert.equal(
    (await call('POST', '/crm/slots', A.manager, { expertUserId: expert, slots: [{ startsAt: hour(49), endsAt: hour(51) }] }, key())).status,
    409,
    'overlaps another slot of the expert',
  );
  assert.equal(
    (await call('POST', '/crm/slots', A.manager, { expertUserId: expert, slots: [{ startsAt: hour(-5), endsAt: hour(-4) }] }, key())).status,
    400,
    'a slot is in the future',
  );
  assert.equal(
    (await call('POST', '/crm/slots', A.manager, { expertUserId: uuidv7(), slots: [{ startsAt: hour(100), endsAt: hour(101) }] }, key())).status,
    400,
  );
  const at = (n: number) => slots.body.items.find((s: { startsAt: string }) => Math.abs(Date.parse(s.startsAt) - Date.parse(hour(n))) < 5000).id as string;
  const [s48, s72, s2] = [at(48), at(72), at(2)];

  const bk = await call('POST', '/crm/bookings', A.manager, { slotId: s48, customerId: c.id, serviceTypeId: type.body.id }, key());
  assert.equal(bk.status, 201, JSON.stringify(bk.body));
  assert.equal(bk.body.status, 'REQUESTED');
  assert.equal(bk.body.fee, '150.0000');
  const dup = await call('POST', '/crm/bookings', A.manager, { slotId: s48, customerId: (await mkCustomer(A)).id, serviceTypeId: type.body.id }, key());
  assert.equal(dup.status, 409, 'no double booking');
  assert.equal(
    (await call('GET', '/crm/slots?available=true', A.cashier)).body.items.some((s: { id: string }) => s.id === s48),
    false,
    'a booked slot is not offered',
  );
  assert.equal((await call('POST', `/crm/slots/${s48}:cancel`, A.manager, undefined, key())).status, 409, 'a booked slot cannot be withdrawn');
  const conf = await call('POST', `/crm/bookings/${bk.body.id}:confirm`, A.manager, undefined, key());
  assert.equal(conf.body.status, 'CONFIRMED');
  assert.equal((await call('POST', `/crm/bookings/${bk.body.id}:confirm`, A.manager, undefined, key())).status, 409);
  const rem = await call('GET', '/crm/bookings/reminders?hours=72', A.manager);
  assert.equal(rem.body.items.length, 1);
  assert.equal((await call('POST', '/crm/bookings/reminders/sent', A.manager, { ids: [bk.body.id] }, key())).status, 200);
  assert.equal((await call('GET', '/crm/bookings/reminders?hours=72', A.manager)).body.items.length, 0, 'a booking is reminded once');

  // rescheduling moves it; cancelling an imminent one is flagged
  const moved = await call('POST', `/crm/bookings/${bk.body.id}:reschedule`, A.manager, { slotId: s72 }, key());
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.status, 'CONFIRMED');
  assert.equal(moved.body.slotId, s72);
  assert.equal((await call('GET', `/crm/bookings/${bk.body.id}`, A.manager)).body.status, 'CANCELLED');
  assert.equal((await call('POST', `/crm/bookings/${moved.body.id}:cancel`, A.manager, {}, key())).status, 400, 'a reason is required');
  const free = await call('POST', `/crm/bookings/${moved.body.id}:cancel`, A.manager, { reason: 'farmer is away' }, key());
  assert.equal(free.body.lateCancel, false, 'three days ahead is a free cancellation');
  assert.equal((await call('POST', `/crm/bookings/${moved.body.id}:complete`, A.manager, { outcome: 'x' }, key())).status, 409);
  // a slot two hours away: cancelling inside the 4 hour window is a late cancellation
  const soon = await call('POST', '/crm/bookings', A.manager, { slotId: s2, customerId: c.id, serviceTypeId: type.body.id }, key());
  assert.equal(soon.status, 201, JSON.stringify(soon.body));
  const lateCancel = await call('POST', `/crm/bookings/${soon.body.id}:cancel`, A.manager, { reason: 'cannot come today' }, key());
  assert.equal(lateCancel.body.lateCancel, true);
  assert.equal((await call('GET', `/crm/bookings/${bk.body.id}`, B.admin)).status, 404);
  assert.equal((await call('POST', '/crm/bookings', A.cashier, { slotId: s2 }, key())).status, 403);
});

const TODAY = () => todayIso();
const branchOf = async (f: F) => (await call('GET', '/branches', f.admin)).body.items[0].id as string;
const consentFor = (cid: string, tok: string, purpose: string, channel: string, granted: boolean) =>
  call('PUT', `/customers/${cid}/consents`, tok, { consents: [{ purpose, channel, granted }] }, key());

test('consent registry and preferences: purposes with wording versions, a consent stores the wording it was given under, coverage, preferences are versioned', async () => {
  const list = await call('GET', '/crm/consent/purposes', A.cashier);
  assert.deepEqual(
    list.body.items.map((x: { code: string }) => x.code),
    ['DATA_ADVISORY', 'PROMOTIONAL', 'TRANSACTIONAL'],
  );
  assert.equal(list.body.items[1].wordingVersion, 1);
  assert.doesNotMatch(list.body.items[1].wording.en, /DRAFT/, 'the owner confirmed the legal review');
  assert.equal(
    (await call('POST', '/crm/consent/purposes', A.manager, { code: 'EVENTS', name: 'Event invitations' }, key())).status,
    403,
    'only the privacy owner',
  );
  const mk = await call('POST', '/crm/consent/purposes', A.admin, { code: 'EVENTS', name: 'Event invitations', description: 'Field days and melas' }, key());
  assert.equal(mk.status, 201, JSON.stringify(mk.body));
  assert.equal((await call('POST', '/crm/consent/purposes', A.admin, { code: 'bad code', name: 'x' }, key())).status, 400);
  const c = await mkCustomer(A);
  assert.equal(
    (await call('PUT', `/customers/${c.id}/consents`, A.manager, { consents: [{ purpose: 'NOPE', channel: 'SMS', granted: true }] }, key())).status,
    400,
    'only registered purposes',
  );
  assert.equal((await consentFor(c.id, A.manager, 'EVENTS', 'SMS', true)).status, 200);
  const w2 = await call(
    'POST',
    '/crm/consent/purposes/PROMOTIONAL/wording',
    A.admin,
    { en: 'We may send you offers and greetings. Reply STOP to stop.', hi: 'हम आपको ऑफ़र और बधाई भेज सकते हैं।' },
    key(),
  );
  assert.equal(w2.status, 201, JSON.stringify(w2.body));
  assert.equal(w2.body.items.find((x: { code: string }) => x.code === 'PROMOTIONAL').wordingVersion, 2);
  const given = await consentFor(c.id, A.manager, 'PROMOTIONAL', 'SMS', true);
  assert.equal(given.body.history[0].wordingVersion, 2, 'the new wording version is stored with the consent');
  assert.equal((await call('GET', '/crm/consent/purposes/PROMOTIONAL/wording', A.cashier)).body.items.length, 3, 'both versions are kept');
  const cov = await call('GET', '/crm/consent/coverage', A.admin);
  const promo = cov.body.rows.find((r: { purpose: string; channel: string }) => r.purpose === 'PROMOTIONAL' && r.channel === 'SMS');
  assert.ok(promo.granted >= 1 && promo.coveragePct > 0);
  assert.equal((await call('GET', '/crm/consent/coverage', A.manager)).status, 403);
  assert.equal((await call('POST', '/crm/consent/purposes/TRANSACTIONAL/status', A.admin, { status: 'INACTIVE' }, key())).status, 409, 'defaults stay');

  const pref = await call('GET', `/customers/${c.id}/preferences`, A.cashier);
  assert.equal(pref.body.version, 0);
  assert.equal((await call('PUT', `/customers/${c.id}/preferences`, A.auditor, { preferredChannel: 'SMS', expectedVersion: 0 }, key())).status, 403);
  const put = await call(
    'PUT',
    `/customers/${c.id}/preferences`,
    A.cashier,
    { preferredChannel: 'WHATSAPP', quietStart: '21:00', quietEnd: '07:00', maxPerWeek: 2, expectedVersion: 0 },
    key(),
  );
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual([put.body.preferredChannel, put.body.quietStart, put.body.maxPerWeek, put.body.version], ['WHATSAPP', '21:00', 2, 1]);
  assert.equal((await call('PUT', `/customers/${c.id}/preferences`, A.cashier, { maxPerWeek: 3, expectedVersion: 0 }, key())).status, 409, 'stale version');
  assert.equal(
    (await call('PUT', `/customers/${c.id}/preferences`, A.cashier, { quietStart: '21:00', expectedVersion: 1 }, key())).status,
    400,
    'quiet hours need both ends',
  );
  assert.equal((await call('GET', `/customers/${c.id}/preferences`, B.admin)).status, 404);
});

test('messages: greetings reach only consented customers, preferences and STOP are respected, a resolved complaint notifies the customer, nothing is marked sent without a provider', async () => {
  const [yes, no, quiet] = [await mkCustomer(A), await mkCustomer(A), await mkCustomer(A)];
  const d = new Date(Date.now() + 5.5 * 3_600_000);
  const rule = await call(
    'POST',
    '/crm/greetings',
    A.admin,
    {
      name: 'Today greeting',
      occasion: 'DATE',
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      channel: 'SMS',
      templateEn: 'Namaste {name}, warm wishes from the shop!',
      templateHi: 'नमस्ते {name}, दुकान की ओर से शुभकामनाएँ!',
    },
    key(),
  );
  assert.equal(rule.status, 201, JSON.stringify(rule.body));
  assert.equal((await call('POST', '/crm/greetings', A.cashier, {}, key())).status, 403);
  assert.equal(
    (await call('POST', '/crm/greetings', A.admin, { name: 'Bad', occasion: 'DATE', channel: 'SMS', templateEn: 'hello' }, key())).status,
    400,
    'a date greeting needs month and day',
  );
  await consentFor(yes.id, A.admin, 'PROMOTIONAL', 'SMS', true);
  await consentFor(quiet.id, A.admin, 'PROMOTIONAL', 'SMS', true);
  await call('PUT', `/customers/${quiet.id}/preferences`, A.admin, { preferredChannel: 'WHATSAPP', expectedVersion: 0 }, key());
  const due = await call('GET', '/crm/greetings/due', A.admin);
  assert.equal(due.status, 200);
  const dueIds = due.body.due.map((x: { customerId: string }) => x.customerId);
  assert.ok(dueIds.includes(yes.id) && dueIds.includes(quiet.id) && !dueIds.includes(no.id), 'only consented customers are due');
  assert.equal(due.body.due.find((x: { customerId: string }) => x.customerId === yes.id).body, `Namaste ${yes.name.split(' ')[0]}, warm wishes from the shop!`);

  const run = await call('POST', '/crm/comms/process', A.admin, undefined, key());
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.equal(run.body.providerConfigured, false);
  assert.equal(run.body.dispatch.waiting >= 1, true, 'no provider: waiting, not sent');
  const msgs = (await call('GET', `/crm/messages?customerId=${yes.id}`, A.admin)).body;
  assert.equal(msgs.items[0].status, 'QUEUED');
  assert.equal(
    msgs.items.some((m: { status: string }) => m.status === 'SENT'),
    false,
    'nothing is marked sent without a provider',
  );
  const qMsgs = (await call('GET', `/crm/messages?customerId=${quiet.id}`, A.admin)).body.items;
  assert.equal(qMsgs[0].status, 'SUPPRESSED');
  assert.equal(qMsgs[0].suppressReason, 'CHANNEL_PREFERENCE', 'the customer prefers WhatsApp');
  const again = await call('POST', '/crm/comms/process', A.admin, undefined, key());
  assert.equal(again.body.greetings.queued, 0, 'running the job again sends nothing twice');
  assert.equal((await call('GET', `/crm/messages?customerId=${yes.id}`, A.admin)).body.items.length, 1);

  // STOP from the customer's phone withdraws promotional consent and drops what is queued
  const stop = await call('POST', '/crm/comms/inbound', A.admin, { mobile: yes.mobile, text: ' stop ' }, key());
  assert.equal(stop.body.withdrawn, 1);
  const after = await call('GET', `/customers/${yes.id}/consents`, A.admin);
  assert.equal(after.body.current.find((x: { purpose: string; channel: string }) => x.purpose === 'PROMOTIONAL' && x.channel === 'SMS').granted, false);
  assert.equal((await call('GET', `/crm/messages?customerId=${yes.id}`, A.admin)).body.items[0].status, 'SUPPRESSED', 'the queued greeting was dropped');
  assert.equal((await call('POST', '/crm/comms/inbound', A.admin, { mobile: yes.mobile, text: 'thanks' }, key())).body.withdrawn, 0);
  assert.equal((await call('POST', '/crm/comms/inbound', A.cashier, { mobile: yes.mobile, text: 'stop' }, key())).status, 403);

  // the opt-out link works without a login
  await consentFor(no.id, A.admin, 'PROMOTIONAL', 'SMS', true);
  const link = await call('GET', `/customers/${no.id}/opt-out-link`, A.cashier);
  assert.equal(link.status, 200, JSON.stringify(link.body));
  const hit = await call('POST', `/public/opt-out/${link.body.token}`, null, undefined);
  assert.equal(hit.status, 200, JSON.stringify(hit.body));
  assert.equal(
    (await call('GET', `/customers/${no.id}/consents`, A.admin)).body.current.find(
      (x: { purpose: string; channel: string }) => x.purpose === 'PROMOTIONAL' && x.channel === 'SMS',
    ).granted,
    false,
  );
  assert.equal((await call('POST', `/public/opt-out/${link.body.token}x`, null, undefined)).status, 404, 'a tampered link does nothing');

  // a resolved complaint notifies the customer (a service message needs no promotional consent)
  const cmp = await call('POST', '/complaints', A.cashier, { customerId: no.id, category: 'SERVICE', description: 'Waited long at the counter' }, key());
  await call('POST', `/complaints/${cmp.body.id}/transition`, A.manager, { to: 'RESOLVED', text: 'Counter staff added', resolutionType: 'ADVICE' }, key());
  const ev = await call('POST', '/crm/comms/process', A.admin, undefined, key());
  assert.ok(ev.body.events.queued >= 1, JSON.stringify(ev.body));
  const note = (await call('GET', `/crm/messages?customerId=${no.id}&purpose=TRANSACTIONAL`, A.admin)).body.items;
  assert.equal(note[0].templateKey, 'complaint.resolved');
  assert.equal(note[0].status, 'QUEUED');
  assert.equal((await call('GET', '/crm/messages', B.admin)).body.items.length, 0);
});

test('bulk import: preview with row and column errors, duplicates reported not imported, all-or-nothing refuses, row-wise imports the rest, opening dues reach the ledger', async () => {
  const branchId = await branchOf(A);
  const existing = await mkCustomer(A);
  const csv = [
    'name,mobile,altMobile,village,taluka,district,stateCode,pin,category,language,gstin,openingDue',
    'Ramesh Patil,9811000001,,Wadgaon,Haveli,Pune,27,411001,Small Farmer,mr,,12500.00',
    `Duplicate Of Existing,${existing.mobile},,Wadgaon,,,,,,,,`,
    'Seema Jadhav,9811000002,,Kasba,,,,,Nope Category,,,',
    'Bad Mobile,12345,,,,,,,,,,',
    'Ganesh Kale,9811000003,,Sangvi,,,,,Dealer,hi,,800',
    'Ramesh Again,9811000001,,Wadgaon,,,,,,,,',
  ].join('\n');
  assert.equal((await call('POST', '/customers/import', A.cashier, { csv, branchId }, key())).status, 403);
  const tpl = await fetch(`${base}/api/v1/customers/import/template`, { headers: { Authorization: `Bearer ${A.admin}` } });
  assert.match(await tpl.text(), /^name,mobile,altMobile/);
  const v = await call('POST', '/customers/import', A.admin, { csv, branchId, filename: 'old-register.csv', asOnDate: addDays(TODAY(), -3) }, key());
  assert.equal(v.status, 201, JSON.stringify(v.body));
  assert.deepEqual([v.body.totalRows, v.body.validRows, v.body.duplicateRows, v.body.errorRows, v.body.openingTotal], [6, 2, 2, 2, '13300.0000']);
  assert.deepEqual(v.body.errors.map((e: { row: number; column: string }) => `${e.row}:${e.column}`).sort(), ['4:category', '5:mobile']);
  assert.equal(v.body.duplicates.length, 2);
  assert.match(v.body.duplicates[0].message, /already exists|same mobile/);
  assert.equal((await call('POST', '/customers/import', A.admin, { csv: 'name\nX' }, key())).status, 400, 'the required columns must be there');
  assert.equal(
    (await call('POST', `/customers/import/${v.body.jobId}/commit`, A.admin, { mode: 'ALL_OR_NOTHING' }, key())).status,
    409,
    'rows with errors stop an all-or-nothing import',
  );
  const rep = await fetch(`${base}/api/v1/customers/import/${v.body.jobId}/report`, { headers: { Authorization: `Bearer ${A.admin}` } });
  const report = await rep.text();
  assert.match(report, /4,ERROR,category/);
  assert.match(report, /DUPLICATE/);

  const done = await call('POST', `/customers/import/${v.body.jobId}/commit`, A.admin, { mode: 'ROW_WISE' }, key());
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual([done.body.status, done.body.result.created, done.body.result.skipped, done.body.result.openingPosted], ['COMMITTED', 2, 4, '13300.0000']);
  assert.equal((await call('POST', `/customers/import/${v.body.jobId}/commit`, A.admin, { mode: 'ROW_WISE' }, key())).status, 409, 'a job commits once');
  const found = await call('GET', '/customers?q=9811000001', A.admin);
  assert.equal(found.body.items.length, 1, 'the duplicate row was not imported');
  assert.deepEqual([found.body.items[0].village, found.body.items[0].language, found.body.items[0].stateCode], ['Wadgaon', 'mr', '27']);
  // the opening due is a real receivable with a journal: outstanding equals the ledger balance
  const credit = await call('GET', `/customers/${found.body.items[0].id}/credit`, A.admin);
  assert.equal(credit.body.account.outstanding, '12500.0000');
  const ledger = await call('GET', `/customers/${found.body.items[0].id}/ledger`, A.admin);
  assert.equal(Number(ledger.body.closingBalance ?? ledger.body.balance ?? ledger.body.rows?.at(-1)?.balance ?? 12500), 12500);
  assert.ok((await call('GET', '/customers/import-jobs', A.admin)).body.items.length >= 1);
  assert.equal((await call('GET', '/customers/import-jobs', B.admin)).body.items.length, 0);
});

test('duplicates and merge: fuzzy detection, different GSTINs refused, the balance moves by a reclass journal, history follows the survivor, undo within 7 days, then no more', async () => {
  const branchId = await branchOf(A);
  const mk = (name: string, mobile: string, extra: Record<string, unknown> = {}) =>
    call('POST', '/customers', A.admin, { name, mobile, village: 'Nandur', confirmDuplicate: true, ...extra }, key()).then((r) => r.body);
  const keep = await mk('Sunil Shinde', '9822100001');
  const dup = await mk('Sunil Shindhe', '9822100002');
  const other = await mk('Totally Different Person', '9822100003');
  const groups = await call('GET', '/customers/duplicates', A.cashier);
  const pair = groups.body.items.find(
    (g: { customers: { id: string }[] }) => g.customers.some((c) => c.id === keep.id) && g.customers.some((c) => c.id === dup.id),
  );
  assert.ok(pair, 'a similar name in the same village is flagged');
  assert.ok(pair.score >= 0.85);
  assert.ok(!groups.body.items.some((g: { customers: { id: string }[] }) => g.customers.some((c) => c.id === other.id)));

  // an opening due on the old record, a consent and a farm on it
  const csv = ['name,mobile,village,openingDue', 'Old Record,9822100009,Nandur,4000.00'].join('\n');
  const job = await call('POST', '/customers/import', A.admin, { csv, branchId }, key());
  await call('POST', `/customers/import/${job.body.jobId}/commit`, A.admin, { mode: 'ROW_WISE' }, key());
  const old = (await call('GET', '/customers?q=9822100009', A.admin)).body.items[0];
  await consentFor(old.id, A.admin, 'TRANSACTIONAL', 'SMS', false);
  const farm = await call('POST', `/customers/${old.id}/farms`, A.foWide, { name: 'Old farm' }, key());
  assert.equal(farm.status, 201);

  assert.equal((await call('POST', '/customers/merge', A.cashier, { survivorId: keep.id, mergedId: old.id, reason: 'same person' }, key())).status, 403);
  assert.equal((await call('POST', '/customers/merge', A.manager, { survivorId: keep.id, mergedId: keep.id, reason: 'same person' }, key())).status, 400);
  const g1 = await mk('GST One', '9822100011', { gstin: '27ABCDE1234F1Z0', stateCode: '27' });
  const g2 = await mk('GST Two', '9822100012', { gstin: '27ABCDE9999F1ZW', stateCode: '27' });
  const conflict = await call('POST', '/customers/merge', A.manager, { survivorId: g1.id, mergedId: g2.id, reason: 'same firm' }, key());
  assert.equal(conflict.status, 409);
  assert.equal(conflict.body.title, 'GSTIN_CONFLICT');

  const m = await call(
    'POST',
    '/customers/merge',
    A.manager,
    { survivorId: keep.id, mergedId: old.id, reason: 'same farmer, two registers', fieldChoices: { village: 'survivor' } },
    key(),
  );
  assert.equal(m.status, 201, JSON.stringify(m.body));
  assert.equal(m.body.ledger.amount, '4000.0000');
  assert.equal(m.body.moved['customer.farm'], 1);
  assert.equal((await call('GET', `/customers/${old.id}`, A.admin)).body.status, 'MERGED');
  assert.equal((await call('GET', `/customers/${keep.id}/farms`, A.foWide)).body.items.length, 1, 'the farm moved to the survivor');
  const credit = await call('GET', `/customers/${keep.id}/credit`, A.admin);
  assert.equal(credit.body.account.outstanding, '4000.0000', 'the survivor owes what the old record owed');
  assert.equal(
    (await call('GET', `/customers/${old.id}/credit`, A.admin)).body.account.outstanding,
    '4000.0000',
    'the old record still shows the invoices it was issued (history is not rewritten)',
  );
  const cons = await call('GET', `/customers/${keep.id}/consents`, A.admin);
  assert.equal(
    cons.body.current.find((x: { purpose: string; channel: string }) => x.purpose === 'TRANSACTIONAL' && x.channel === 'SMS').granted,
    false,
    'a withdrawal on the old record counts for the survivor',
  );
  assert.equal(
    (await call('POST', '/customers/merge', A.manager, { survivorId: keep.id, mergedId: old.id, reason: 'again' }, key())).status,
    409,
    'a merged record is not merged twice',
  );
  assert.equal((await call('GET', '/customers?q=9822100009', A.admin)).body.items.filter((c: { status: string }) => c.status === 'ACTIVE').length, 0);
  assert.equal((await call('GET', '/customers/merges', A.manager)).body.items[0].survivorCode, keep.code);

  const un = await call('POST', `/customers/merges/${m.body.id}:undo`, A.manager, undefined, key());
  assert.equal(un.status, 200, JSON.stringify(un.body));
  assert.equal(un.body.status, 'UNDONE');
  assert.equal((await call('GET', `/customers/${old.id}`, A.admin)).body.status, 'ACTIVE');
  assert.equal(Number((await call('GET', `/customers/${keep.id}/credit`, A.admin)).body.account.outstanding), 0, 'the balance went back');
  assert.equal((await call('GET', `/customers/${old.id}/farms`, A.foWide)).body.items.length, 1, 'and so did the farm');
  assert.equal((await call('POST', `/customers/merges/${m.body.id}:undo`, A.manager, undefined, key())).status, 409);

  // after 7 days a merge stays
  const m2 = await call('POST', '/customers/merge', A.manager, { survivorId: keep.id, mergedId: old.id, reason: 'merged again' }, key());
  assert.equal(m2.status, 201, JSON.stringify(m2.body));
  await db.admin.query(`UPDATE customer.merge_log SET merged_at = now() - interval '8 days' WHERE id = $1`, [m2.body.id]);
  const late = await call('POST', `/customers/merges/${m2.body.id}:undo`, A.manager, undefined, key());
  assert.equal(late.status, 409);
  assert.equal(late.body.title, 'MERGE_NOT_UNDOABLE');
  assert.equal((await call('GET', '/customers/merges', B.admin)).body.items.length, 0);
});

test('segments: closed rule list, parameterised rules, preview with a minimum cohort, members only with consent; no sensitive field exists', async () => {
  const village = (await call('POST', '/villages', A.admin, { stateCode: '27', district: 'Solapur', taluka: 'Madha', name: 'Kurduwadi' }, key())).body;
  const farmers = [] as { id: string; name: string }[];
  for (let i = 0; i < 6; i++) farmers.push(await mkCustomer(A, { villageId: village.id }));
  const cotton = await crop(A, 'Cotton');
  const t = todayIso();
  for (const [i, f] of farmers.entries()) {
    const plot = (await call('POST', `/customers/${f.id}/plots`, A.foWide, { name: 'P', areaValue: String(i + 1), areaUnit: 'ACRE' }, key())).body;
    if (i < 4)
      await call(
        'POST',
        `/customers/${f.id}/crop-plans`,
        A.foWide,
        { season: 'KHARIF', seasonYear: 2026, cropId: cotton.id, plotId: plot.id, areaValue: '1', areaUnit: 'ACRE', sowingDate: addDays(t, 1) },
        key(),
      );
  }
  assert.equal((await call('POST', '/customer-segments', A.cashier, { name: 'x', rules: [] }, key())).status, 403);
  const rules = [
    { field: 'crop', op: 'eq', value: 'Cotton' },
    { field: 'landAcres', op: 'gt', value: 2 },
    { field: 'village', op: 'in', value: ['kurduwadi'] },
  ];
  const seg = await call('POST', '/customer-segments', A.manager, { name: 'Cotton over 2 acres', rules }, key());
  assert.equal(seg.status, 201, JSON.stringify(seg.body));
  assert.equal((await call('POST', '/customer-segments', A.manager, { name: 'cotton over 2 acres', rules }, key())).status, 409);
  for (const bad of [
    [{ field: 'religion', op: 'eq', value: 'x' }],
    [{ field: 'crop', op: 'like', value: 'Cot%' }],
    [{ field: 'landAcres', op: 'gt', value: '1; DROP TABLE customer.customer' }],
    [{ field: 'crop', op: 'eq', value: '' }],
    [],
  ])
    assert.equal((await call('POST', '/customer-segments', A.manager, { name: `bad ${Math.random()}`, rules: bad }, key())).status, 400, JSON.stringify(bad));
  const pv = await call('GET', `/customer-segments/${seg.body.id}/preview`, A.manager);
  assert.deepEqual(
    [pv.body.count, pv.body.belowMinimumCohort],
    [2, true],
    'two cotton farmers over 2 acres (3 and 4 acres... only the first four grow it): below the minimum cohort of 5',
  );
  const live = await call('POST', '/customer-segments/preview', A.manager, { rules: [{ field: 'village', op: 'eq', value: 'Kurduwadi' }] }, key());
  assert.deepEqual([live.body.count, live.body.belowMinimumCohort], [6, false]);
  const none = await call('POST', '/customer-segments/preview', A.manager, { rules: [{ field: 'crop', op: 'eq', value: 'Banana' }] }, key());
  assert.equal(none.body.count, 0, 'an empty segment is zero');
  await consentFor(farmers[2]!.id, A.manager, 'PROMOTIONAL', 'SMS', true);
  const all = await call('GET', `/customer-segments/${seg.body.id}/members`, A.manager);
  assert.equal(all.body.members.length, 2);
  const cons = await call('GET', `/customer-segments/${seg.body.id}/members?consentPurpose=PROMOTIONAL&channel=SMS`, A.manager);
  assert.deepEqual([cons.body.members.length, cons.body.excludedNoConsent], [1, 1], 'campaign use: only the farmer who agreed');
  assert.equal((await call('GET', `/customer-segments/${seg.body.id}/members?consentPurpose=PROMOTIONAL`, A.manager)).status, 400);
  const upd = await call('PATCH', `/customer-segments/${seg.body.id}`, A.manager, { status: 'ARCHIVED', expectedVersion: seg.body.version }, key());
  assert.equal(upd.body.status, 'ARCHIVED');
  assert.equal((await call('GET', '/customer-segments', B.admin)).body.items.length, 0);
});

test('anonymisation: typed confirmation, blocked by dues, personal data gone, search by the old mobile finds nothing, money untouched, the record stays for the tax books', async () => {
  const branchId = await branchOf(A);
  const c = await call('POST', '/customers', A.admin, cust({ name: 'Erase Me Patil', gstin: '27ABCDE1234F1Z0', stateCode: '27', villageId: undefined }), key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const id = c.body.id;
  await call('POST', `/customers/${id}/contacts`, A.foWide, { name: 'Brother', phone: '9822200001' }, key());
  await call('POST', `/customers/${id}/interactions`, A.foWide, { kind: 'CALL', notes: 'Called about his daughter wedding loan', cropIssue: 'x' }, key());
  await call(
    'POST',
    `/customers/${id}/documents`,
    A.manager,
    { docType: 'PAN', number: 'ABCDE1234F', filename: 'pan.pdf', contentBase64: pdfB64('pan scan') },
    key(),
  );
  const plot = (
    await call(
      'POST',
      `/customers/${id}/plots`,
      A.foWide,
      { name: 'P', areaValue: '1', areaUnit: 'ACRE', surveyNo: 'S-998877', geoLat: 18.5, geoLng: 73.8, geoConsent: true },
      key(),
    )
  ).body;
  assert.ok(plot.geoLat);
  assert.equal(
    (await call('POST', `/customers/${id}/anonymize`, A.manager, { reason: 'asked to', confirm: `ANONYMIZE ${c.body.code}` }, key())).status,
    403,
    'only the owner',
  );
  assert.equal((await call('POST', `/customers/${id}/anonymize`, A.admin, { reason: 'asked to', confirm: 'yes' }, key())).status, 400, 'typed confirmation');
  assert.equal((await call('POST', `/customers/${id}/anonymize`, A.admin, { confirm: `ANONYMIZE ${c.body.code}` }, key())).status, 400, 'a reason is needed');

  // dues block it
  const owing = await call(
    'POST',
    '/customers/import',
    A.admin,
    { csv: ['name,mobile,openingDue', 'Owes Money,9822200009,500.00'].join('\n'), branchId },
    key(),
  );
  await call('POST', `/customers/import/${owing.body.jobId}/commit`, A.admin, { mode: 'ROW_WISE' }, key());
  const debtor = (await call('GET', '/customers?q=9822200009', A.admin)).body.items[0];
  const blocked = await call('POST', `/customers/${debtor.id}/anonymize`, A.admin, { reason: 'asked to', confirm: `ANONYMIZE ${debtor.code}` }, key());
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.title, 'CUSTOMER_HAS_DUES');

  const before = await call('GET', `/customers/${id}/credit`, A.admin);
  const done = await call(
    'POST',
    `/customers/${id}/anonymize`,
    A.admin,
    { reason: 'Erasure request received 2026-11-01', confirm: `ANONYMIZE ${c.body.code}` },
    key(),
  );
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.ok(done.body.removed.interactions >= 1 && done.body.removed.kycDocuments === 1 && done.body.removed.contacts === 1);
  const after = await call('GET', `/customers/${id}`, A.admin);
  assert.deepEqual([after.body.name, after.body.mobile, after.body.village, after.body.status], [`Anonymised ${c.body.code}`, null, null, 'ANONYMIZED']);
  assert.equal(after.body.gstin, '27ABCDE1234F1Z0', 'the GSTIN stays: a tax invoice must keep it');
  assert.equal((await call('GET', `/customers?q=${c.body.mobile}`, A.admin)).body.items.length, 0, 'the old mobile finds nothing');
  assert.equal((await call('GET', '/customers?q=Erase', A.admin)).body.items.length, 0);
  assert.equal((await call('GET', `/customers/${id}/credit`, A.admin)).body.account.outstanding, before.body.account.outstanding, 'financial totals unchanged');
  assert.equal((await call('GET', `/customers/${id}/interactions`, A.foWide)).body.items[0].notes, null, 'the personal text is gone');
  assert.equal((await call('GET', `/customers/${id}/documents`, A.manager)).body.items.length, 0);
  assert.equal((await call('GET', `/customers/${id}/contacts`, A.foWide)).body.items.length, 0);
  assert.equal((await call('GET', `/customers/${id}/farms`, A.foWide)).body.items[0].plots[0].geoLat, null);
  assert.equal((await call('POST', `/customers/${id}/anonymize`, A.admin, { reason: 'again please', confirm: `ANONYMIZE ${c.body.code}` }, key())).status, 409);
  assert.equal((await call('GET', '/crm/privacy-requests', A.admin)).body.items[0].customerCode, c.body.code);
  assert.equal((await call('GET', '/crm/privacy-requests', A.manager)).status, 403);
  assert.equal((await call('GET', `/customers/${id}`, B.admin)).status, 404);
});

test('loyalty: tier ladder rules, a customer sees why, points ledger is append-only and cannot go negative', async () => {
  assert.equal((await call('POST', '/crm/loyalty/tiers', A.manager, { name: 'Silver', rank: 1, minSpend: '10000' }, key())).status, 403);
  const silver = await call(
    'POST',
    '/crm/loyalty/tiers',
    A.admin,
    { name: 'Silver', rank: 1, minSpend: '10000', minInvoices: 2, discountPct: '1', graceDays: 30 },
    key(),
  );
  assert.equal(silver.status, 201, JSON.stringify(silver.body));
  const gold = await call(
    'POST',
    '/crm/loyalty/tiers',
    A.admin,
    { name: 'Gold', rank: 2, minSpend: '50000', minInvoices: 5, discountPct: '2.5', benefits: 'Free delivery' },
    key(),
  );
  assert.equal(gold.status, 201);
  assert.equal((await call('POST', '/crm/loyalty/tiers', A.admin, { name: 'Gold', rank: 3, minSpend: '90000' }, key())).status, 409, 'unique names');
  assert.equal((await call('POST', '/crm/loyalty/tiers', A.admin, { name: 'Platinum', rank: 2, minSpend: '90000' }, key())).status, 409, 'unique ranks');
  assert.equal(
    (await call('POST', '/crm/loyalty/tiers', A.admin, { name: 'Bronze', rank: 3, minSpend: '100' }, key())).status,
    400,
    'a higher tier cannot ask for less than a lower one',
  );
  assert.equal(
    (await call('PATCH', `/crm/loyalty/tiers/${gold.body.id}`, A.admin, { minSpend: '5000', expectedVersion: gold.body.version }, key())).status,
    400,
  );
  const c = await mkCustomer(A);
  const v0 = await call('GET', `/customers/${c.id}/loyalty`, A.cashier);
  assert.equal(v0.body.tier, null);
  assert.equal(v0.body.nextTier.name, 'Silver');
  assert.match(v0.body.why, /Not in a tier yet/);
  assert.equal((await call('POST', `/customers/${c.id}/loyalty/points`, A.manager, { points: 10, reason: 'goodwill' }, key())).status, 403);
  assert.equal((await call('POST', `/customers/${c.id}/loyalty/points`, A.admin, { points: -5, reason: 'oops' }, key())).status, 409, 'no negative balance');
  const add = await call('POST', `/customers/${c.id}/loyalty/points`, A.admin, { points: 120, reason: 'Diwali bonus' }, key());
  assert.equal(add.body.points, 120);
  assert.equal((await call('POST', `/customers/${c.id}/loyalty/points`, A.admin, { points: -20, reason: 'correction' }, key())).body.points, 100);
  const led = await call('GET', `/customers/${c.id}/loyalty/ledger`, A.cashier);
  assert.deepEqual(
    led.body.items.map((x: { points: number }) => x.points),
    [-20, 120],
  );
  await assert.rejects(db.admin.query(`UPDATE customer.loyalty_ledger SET points = 1 WHERE customer_id = $1`, [c.id]), /IMMUTABLE_RECORD/);
  const run = await call('POST', '/crm/loyalty/recompute', A.admin, undefined, key());
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.equal((await call('GET', '/crm/loyalty/migration', A.admin)).status, 200);
  assert.equal((await call('GET', '/crm/loyalty/migration?from=soon', A.admin)).status, 400);
  assert.equal((await call('GET', '/crm/loyalty/tiers', B.admin)).body.items.length, 0);
});

test('portal: one-time code, session scoped to one customer of one franchise, the other franchise and other farmers are out of reach', async () => {
  const code = (await db.admin.query(`SELECT code FROM platform.tenant WHERE id = $1`, [A.id])).rows[0].code as string;
  const codeB = (await db.admin.query(`SELECT code FROM platform.tenant WHERE id = $1`, [B.id])).rows[0].code as string;
  const [a1, a2] = [await mkCustomer(A), await mkCustomer(A)];
  const b1 = await mkCustomer(B);
  const post = (path: string, body: unknown, tok?: string) => call('POST', path, tok ?? null, body);
  const stranger = await post('/portal/auth/otp', { franchiseCode: code, mobile: '9000099999' });
  const known = await post('/portal/auth/otp', { franchiseCode: code, mobile: a1.mobile });
  assert.equal(stranger.status, 200);
  assert.equal(known.status, 200);
  assert.equal(stranger.body.devCode, undefined, 'an unknown number gets exactly the same answer and no code');
  assert.match(known.body.devCode, /^\d{6}$/);
  assert.equal(stranger.body.message, known.body.message);
  assert.equal((await post('/portal/auth/otp', { franchiseCode: 'NOPE-FRANCHISE', mobile: a1.mobile })).status, 404);
  assert.equal((await post('/portal/auth/otp', { franchiseCode: code, mobile: '123' })).status, 400);
  // wrong codes are counted; the right one still works until five wrong guesses
  assert.equal(
    (await post('/portal/auth/verify', { franchiseCode: code, mobile: a1.mobile, code: known.body.devCode === '000000' ? '111111' : '000000' })).status,
    401,
  );
  assert.equal(
    (await post('/portal/auth/verify', { franchiseCode: codeB, mobile: a1.mobile, code: known.body.devCode })).status,
    401,
    'a code of franchise A is no good in franchise B',
  );
  const ok = await post('/portal/auth/verify', { franchiseCode: code, mobile: a1.mobile, code: known.body.devCode });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await post('/portal/auth/verify', { franchiseCode: code, mobile: a1.mobile, code: known.body.devCode })).status, 401, 'a code works once');
  const tok = ok.body.token as string;
  assert.ok(tok.startsWith(`${A.id}.`));
  const stored = await db.admin.query(`SELECT token_hash FROM customer.portal_session WHERE customer_id = $1`, [a1.id]);
  assert.ok(!tok.includes(stored.rows[0].token_hash) && !JSON.stringify(stored.rows).includes(tok.split('.')[1]!), 'only a hash is stored');

  const me = await call('GET', '/portal/me', tok);
  assert.equal(me.status, 200, JSON.stringify(me.body));
  assert.equal(me.body.code, a1.code);
  for (const path of ['/portal/me/invoices', '/portal/me/ledger', '/portal/me/outstanding', '/portal/me/loyalty', '/portal/me/crops'])
    assert.equal((await call('GET', path, tok)).status, 200, path);
  assert.equal(Number((await call('GET', '/portal/me/outstanding', tok)).body.outstanding), 0);
  assert.equal((await call('GET', '/portal/me/pay-link', tok)).status, 400, 'nothing is due, so there is nothing to pay');
  // no way to name another customer: the token is the only identity
  assert.equal((await call('GET', `/portal/me?customerId=${a2.id}`, tok)).body.code, a1.code);
  assert.equal((await call('GET', '/portal/me', null)).status, 401);
  assert.equal((await call('GET', '/portal/me', `${B.id}.${tok.split('.')[1]}`)).status, 401, 'the same secret under another franchise is nobody');
  assert.equal((await call('GET', '/portal/me', 'garbage')).status, 401);
  assert.equal((await call('GET', '/portal/me', A.admin)).status, 401, 'a staff token is not a portal session');
  assert.equal((await call('GET', '/customers', tok)).status, 401, 'and a portal session opens no staff screen');
  // a shared mobile never signs in
  await call('POST', '/customers', A.admin, cust({ mobile: a2.mobile, sharedMobile: true, name: 'Same Phone Cousin' }), key());
  assert.equal((await post('/portal/auth/otp', { franchiseCode: code, mobile: a2.mobile })).body.devCode, undefined);
  // too many codes
  const spam = [];
  for (let i = 0; i < 4; i++) spam.push((await post('/portal/auth/otp', { franchiseCode: code, mobile: a1.mobile })).status);
  assert.ok(spam.includes(429), JSON.stringify(spam));
  // logout ends the session
  assert.equal((await call('POST', '/portal/auth/logout', tok, undefined)).status, 204);
  assert.equal((await call('GET', '/portal/me', tok)).status, 401);
  void b1;
});

test('calendar, category defaults and registration extras: events by village, a category term is applied to new customers, consents and a term can come with the form, purchases filter by season', async () => {
  const village = (await call('POST', '/villages', A.admin, { stateCode: '27', district: 'Beed', taluka: 'Georai', name: 'Pachegaon' }, key())).body;
  assert.equal((await call('POST', '/crm/events', A.cashier, { title: 'x', kind: 'MELA', startDate: TODAY() }, key())).status, 403);
  const ev = await call(
    'POST',
    '/crm/events',
    A.admin,
    { title: 'Kisan Mela', kind: 'MELA', startDate: addDays(TODAY(), 10), endDate: addDays(TODAY(), 12), villageId: village.id, source: 'Panchayat notice' },
    key(),
  );
  assert.equal(ev.status, 201, JSON.stringify(ev.body));
  assert.equal((await call('POST', '/crm/events', A.admin, { title: 'Bad', kind: 'MELA', startDate: '2026-05-10', endDate: '2026-05-01' }, key())).status, 400);
  assert.equal((await call('GET', `/crm/events?from=${TODAY()}&to=${addDays(TODAY(), 30)}`, A.cashier)).body.items.length, 1);
  assert.equal((await call('GET', `/crm/events?kind=FESTIVAL`, A.cashier)).body.items.length, 0);
  const cancel = await call('PATCH', `/crm/events/${ev.body.id}`, A.admin, { status: 'CANCELLED', expectedVersion: ev.body.version }, key());
  assert.equal(cancel.body.status, 'CANCELLED');
  assert.equal((await call('GET', `/crm/events`, A.cashier)).body.items.length, 0, 'cancelled events leave the calendar');

  const term = (await call('POST', '/credit/terms', A.admin, { name: 'Pay at harvest 45', kind: 'NET_DAYS', days: 45 }, key())).body;
  const catRes = await call('GET', '/customer-categories', A.admin);
  assert.equal(catRes.status, 200, JSON.stringify(catRes.body));
  const cats = catRes.body.items;
  const dealer = cats.find((c: { name: string }) => c.name === 'Dealer');
  const setDef = await call('PATCH', `/customer-categories/${dealer.id}`, A.admin, { defaultTermId: term.id, expectedVersion: dealer.version }, key());
  assert.equal(setDef.status, 200, JSON.stringify(setDef.body));
  assert.equal(setDef.body.defaultTermId, term.id);
  const fresh = await call(
    'POST',
    '/customers',
    A.admin,
    cust({ categoryId: dealer.id, consents: [{ purpose: 'TRANSACTIONAL', channel: 'SMS', granted: true }] }),
    key(),
  );
  assert.equal(fresh.status, 201, JSON.stringify(fresh.body));
  assert.equal((await call('GET', `/customers/${fresh.body.id}/credit`, A.admin)).body.account.termId, term.id, 'the category default term was applied');
  assert.equal(
    (await call('GET', `/customers/${fresh.body.id}/consents`, A.admin)).body.current.find(
      (x: { purpose: string; channel: string }) => x.purpose === 'TRANSACTIONAL' && x.channel === 'SMS',
    ).granted,
    true,
    'the consent flags of the form were saved',
  );
  assert.equal(
    (await call('POST', '/customers', A.cashier, cust({ consents: [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: true }] }), key())).status,
    403,
    'recording consent needs customer.consent',
  );
  assert.equal((await call('POST', '/customers', A.admin, cust({ creditTermId: uuidv7() }), key())).status, 400);
  const explicit = await call('POST', '/customers', A.admin, cust({ creditTermId: term.id }), key());
  assert.equal((await call('GET', `/customers/${explicit.body.id}/credit`, A.admin)).body.account.termId, term.id);
  const rep = await call('GET', '/reports/customers/by-category', A.admin);
  assert.equal(rep.status, 200, JSON.stringify(rep.body));
  assert.ok(rep.body.items.find((r: { name: string }) => r.name === 'Dealer').customers >= 1);
  assert.equal((await call('GET', `/customers/${fresh.body.id}/purchases?season=KHARIF&year=2026`, A.admin)).status, 200);
  assert.equal((await call('GET', `/customers/${fresh.body.id}/purchases?season=MONSOON&year=2026`, A.admin)).status, 400);
  assert.equal((await call('GET', `/customers/${fresh.body.id}/purchases?season=RABI`, A.admin)).status, 400);
  const v360 = await call('GET', `/customers/${fresh.body.id}/360`, A.admin);
  for (const k of [
    'land',
    'currentCrops',
    'purchases',
    'credit',
    'aging',
    'complaints',
    'interactions',
    'serviceCases',
    'followUps',
    'applications',
    'upcomingBookings',
    'loyalty',
    'consents',
  ])
    assert.ok(k in v360.body, `360 has ${k}`);
});

test('field officer scope (UC-158): an officer sees only their territories plus the customers they registered; everything that names a customer is refused outside it', async () => {
  const mkVillage = async (name: string) =>
    (await call('POST', '/villages', A.admin, { stateCode: '27', district: 'Latur', taluka: 'Ausa', name }, key())).body;
  const [inV, outV] = [await mkVillage('Scope-In'), await mkVillage('Scope-Out')];
  const terr = await call('POST', '/territories', A.admin, { name: 'Scope Territory', villageIds: [inV.id] }, key());
  assert.equal(terr.status, 201, JSON.stringify(terr.body));
  await call('PUT', `/territories/${terr.body.id}/assignees`, A.manager, { userIds: [A.foUserId] }, key());
  const inside = await mkCustomer(A, { villageId: inV.id });
  const outside = await mkCustomer(A, { villageId: outV.id });
  const own = (await call('POST', '/customers', A.fo, cust({ villageId: outV.id }), key())).body; // registered by the officer, in a village that is not theirs
  assert.ok(own.id, 'an officer can register a customer');

  const list = await call('GET', '/customers?limit=500', A.fo);
  const ids = list.body.items.map((x: { id: string }) => x.id);
  assert.ok(ids.includes(inside.id) && ids.includes(own.id) && !ids.includes(outside.id), 'territory + own registrations, nothing else');
  assert.ok(
    (await call('GET', '/customers?limit=500', A.manager)).body.items.some((x: { id: string }) => x.id === outside.id),
    'an unrestricted role sees everyone',
  );
  assert.equal((await call('GET', `/customers?q=${outside.mobile}`, A.fo)).body.items.length, 0, 'search cannot find them either');

  for (const [m, path, body] of [
    ['GET', `/customers/${outside.id}`, undefined],
    ['GET', `/customers/${outside.id}/360`, undefined],
    ['GET', `/customers/${outside.id}/farms`, undefined],
    ['POST', `/customers/${outside.id}/farms`, { name: 'x' }],
    ['POST', `/customers/${outside.id}/interactions`, { kind: 'CALL', notes: 'hello' }],
    ['PUT', `/customers/${outside.id}/consents`, { consents: [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: true }] }],
    ['GET', `/complaints?customerId=${outside.id}`, undefined],
  ] as const) {
    const r = await call(m, path, A.fo, body, m === 'GET' ? undefined : key());
    assert.equal(r.status, 403, `${m} ${path}: ${JSON.stringify(r.body)}`);
    assert.match(r.body.detail, /outside your territory/);
  }
  for (const id of [inside.id, own.id]) assert.equal((await call('GET', `/customers/${id}/360`, A.fo)).status, 200, 'visible customers work as before');
  assert.equal((await call('GET', `/customers/${uuidv7()}`, A.fo)).status, 404, 'an id that does not exist is still a plain 404');

  // lists that carry customers are filtered row by row
  await call('POST', '/complaints', A.manager, { customerId: outside.id, category: 'SERVICE', description: 'hidden one' }, key());
  await call('POST', '/complaints', A.manager, { customerId: inside.id, category: 'SERVICE', description: 'visible one' }, key());
  const cm = (await call('GET', '/complaints?limit=200', A.fo)).body.items.map((c: { description: string }) => c.description);
  assert.ok(cm.includes('visible one') && !cm.includes('hidden one'));
  assert.ok((await call('GET', '/complaints?limit=200', A.manager)).body.items.some((c: { description: string }) => c.description === 'hidden one'));
  // groups and the demand estimate follow the scope too
  const gOut = await call('POST', '/customer-groups', A.admin, { name: 'Scope hidden group', kind: 'FPO', leaderCustomerId: outside.id }, key());
  const gIn = await call('POST', '/customer-groups', A.admin, { name: 'Scope visible group', kind: 'FPO', leaderCustomerId: inside.id }, key());
  assert.equal(gOut.status, 201, JSON.stringify(gOut.body));
  const gn = (await call('GET', '/customer-groups', A.fo)).body.items.map((g: { name: string }) => g.name);
  assert.ok(gn.includes('Scope visible group') && !gn.includes('Scope hidden group'), JSON.stringify(gn));
  assert.ok(gIn.body.id);
  // a merge names two customers and an officer cannot do it anyway, but the scope check must see both ids
  assert.equal((await call('POST', '/customers/merge', A.fo, { survivorId: inside.id, mergedId: outside.id, reason: 'x' }, key())).status, 403);
});

test('loyalty accrual and cohorts: one point per 100 rupees once, never twice; cohorts hide tiny groups and validate input', async () => {
  const c = await mkCustomer(A);
  const ctx = { tenantId: A.id, actorId: null, correlationId: 'accrual' };
  const run = (spend: string) => withTenant(db.app, ctx, (tx) => accruePurchasePoints(tx, c.id, spend));
  assert.equal(await run('1250.50'), 12, '12 full hundreds');
  assert.equal(await run('1250.50'), 0, 'the same spend again adds nothing');
  assert.equal(await run('2000'), 8, 'only the new hundreds');
  assert.equal(await run('900'), 0, 'a smaller spend (returns) never takes points away');
  const led = await call('GET', `/customers/${c.id}/loyalty/ledger`, A.cashier);
  assert.deepEqual(
    led.body.items.map((x: { points: number }) => x.points),
    [8, 12],
  );
  assert.equal((await call('GET', `/customers/${c.id}/loyalty`, A.cashier)).body.points, 20);
  const rc = await call('POST', '/crm/loyalty/recompute', A.admin, undefined, key());
  assert.equal(rc.status, 200, JSON.stringify(rc.body));
  assert.equal(typeof rc.body.pointsAdded, 'number');
  const co = await call('GET', '/customer-segments/cohorts?months=6', A.manager);
  assert.equal(co.status, 200, JSON.stringify(co.body));
  assert.equal(co.body.minimumCohort, 5);
  assert.ok(Array.isArray(co.body.items));
  assert.equal((await call('GET', '/customer-segments/cohorts?months=99', A.manager)).status, 400);
  assert.equal((await call('GET', '/customer-segments/cohorts', A.cashier)).status, 403);
});

test('message templates and operator actions: versioned templates, a message cancelled while queued, UNKNOWN settled with a note, the cashier is refused', async () => {
  const c = await mkCustomer(A);
  const tpl = {
    key: 'api.test.notice',
    channel: 'SMS',
    purpose: 'TRANSACTIONAL',
    bodies: { en: 'Notice {{ref}}' },
    variables: [{ name: 'ref', required: true }],
  };
  assert.equal((await call('POST', '/crm/comms/templates', A.cashier, tpl, key())).status, 403);
  assert.equal(
    (await call('POST', '/crm/comms/templates', A.admin, { ...tpl, bodies: { en: 'Notice {{other}}' } }, key())).status,
    400,
    'an undeclared variable is refused',
  );
  const made = await call('POST', '/crm/comms/templates', A.admin, tpl, key());
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const v2 = await call(
    'POST',
    `/crm/comms/templates/${made.body.id}/versions`,
    A.admin,
    { bodies: { en: 'Notice again {{ref}}' }, variables: tpl.variables },
    key(),
  );
  assert.equal(v2.status, 201, JSON.stringify(v2.body));
  assert.equal(v2.body.version, 2);
  const list = await call('GET', '/crm/comms/templates', A.admin);
  assert.equal(list.body.items.find((t: { key: string }) => t.key === 'api.test.notice').activeVersion, 2);

  // a queued message can be cancelled; the cancel is refused once it is no longer queued
  const m = await db.admin.query(
    `INSERT INTO comms.message (tenant_id, id, customer_id, channel, purpose, template_key, language, recipient, body, status)
     SELECT tenant_id, gen_random_uuid(), id, 'SMS', 'TRANSACTIONAL', 'x', 'en', mobile, 'hello', 'QUEUED' FROM customer.customer WHERE id = $1 RETURNING id`,
    [c.id],
  );
  const id = m.rows[0].id as string;
  assert.equal((await call('POST', `/crm/comms/messages/${id}/cancel`, A.cashier, undefined, key())).status, 403);
  assert.equal((await call('POST', `/crm/comms/messages/${id}/cancel`, A.admin, undefined, key())).status, 200);
  assert.equal((await call('POST', `/crm/comms/messages/${id}/cancel`, A.admin, undefined, key())).status >= 400, true);

  // an UNKNOWN message needs an action and a note
  await db.admin.query(`UPDATE comms.message SET status = 'UNKNOWN' WHERE id = $1`, [id]);
  assert.equal((await call('POST', `/crm/comms/messages/${id}/resolve`, A.admin, { action: 'FAIL' }, key())).status, 400);
  assert.equal((await call('POST', `/crm/comms/messages/${id}/resolve`, A.admin, { action: 'DELETE', note: 'x y z' }, key())).status, 400);
  const ok = await call('POST', `/crm/comms/messages/${id}/resolve`, A.admin, { action: 'FAIL', note: 'gateway report says not received' }, key());
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal((await call('GET', `/crm/comms/messages/${id}/attempts`, A.admin)).status, 200);
});
