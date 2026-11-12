import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { SYSTEM_ROLES } from '#identity';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { financeProvisioner } from '#finance';
import { createApp } from '../src/app.ts';
import { fakeShelfVision } from '../src/shelf-vision.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// UC-265 voice parse, UC-G13 training assistant and UC-G16 shelf check over the real app with a fake photo reader.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SECRET = 'api-staff-secret-'.padEnd(40, 'x');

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
  warehouseId: string;
  urea: string;
  dap: string;
}
let A: F;
let B: F;
const vision = fakeShelfVision({ 'urea 45kg': { count: 70, confidence: 0.9 }, 'dap 50kg': { count: 20, confidence: 0.4 } });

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
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `AIS${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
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
  const adminTok = await token({ tid: id, roles: ['franchise_admin'] }, await mk('owner1', '9000000001', 'franchise_admin'));
  const keeperTok = await token({ tid: id, roles: ['inventory_keeper'] }, await mk('keep1', '9000000003', 'inventory_keeper'));
  const warehouseId = (await db.admin.query(`SELECT id::text FROM org.warehouse WHERE tenant_id = $1 AND branch_id = $2 ORDER BY code LIMIT 1`, [id, branch]))
    .rows[0].id as string;
  const cats = (await call('GET', '/product-categories', adminTok)).body.items as { id: string; name: string }[];
  const uoms = (await call('GET', '/uoms', adminTok)).body.items as { id: string; code: string }[];
  const mkProduct = async (name: string): Promise<string> => {
    const p = await call(
      'POST',
      '/products',
      adminTok,
      { name, categoryId: cats.find((c) => c.name === 'Straight')!.id, baseUomId: uoms.find((u) => u.code === 'KG')!.id, mrp: '300', sellingPrice: '280' },
      key(),
    );
    assert.equal(p.status, 201, JSON.stringify(p.body));
    return p.body.id as string;
  };
  const urea = await mkProduct('Urea 45kg');
  const dap = await mkProduct('DAP 50kg');
  const open = await call(
    'POST',
    '/inventory/opening',
    keeperTok,
    {
      warehouseId,
      asOnDate: '2026-06-01',
      lines: [
        { skuId: urea, batchNo: 'OB-1', expiryDate: '2028-01-31', qty: '100', unitCost: '100' },
        { skuId: dap, batchNo: 'OB-2', expiryDate: '2028-01-31', qty: '20', unitCost: '100' },
      ],
    },
    key(),
  );
  assert.equal(open.status, 201, JSON.stringify(open.body));
  return {
    id,
    adminTok,
    keeperTok,
    bmTok: await token({ tid: id, roles: ['branch_manager'] }, await mk('bm1', '9000000005', 'branch_manager')),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, await mk('cash1', '9000000002', 'cashier')),
    warehouseId,
    urea,
    dap,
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
    shelfVision: vision,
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

const parse = (tok: string | null, body: unknown) => call('POST', '/ai/voice/parse', tok, body);

test('voice parse: a cart draft from the words; only a draft; permission and input checks; the log never holds the transcript', async () => {
  assert.equal((await parse(null, { transcript: 'do bag urea' })).status, 401);
  assert.equal((await parse(A.cashierTok, { transcript: 'do bag urea' })).status, 403);
  const r = await parse(A.bmTok, { transcript: 'do bag urea, ek DAP, Ramesh Patil ko', lang: 'hi' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(
    r.body.lines.map((l: any) => [l.productQuery, l.qty, l.unit]),
    [
      ['urea', 2, 'BAG'],
      ['dap', 1, null],
    ],
  );
  assert.equal(r.body.customer.query, 'ramesh patil');
  assert.equal(r.body.draftOnly, true);
  const s = await parse(A.bmTok, { transcript: 'urea dikhao', intent: 'search' });
  assert.equal(s.body.query, 'urea');
  for (const bodyBad of [
    {},
    { transcript: '' },
    { transcript: 'x'.repeat(601) },
    { transcript: 'urea', lang: 'fr' },
    { transcript: 'urea', intent: 'pay' },
    { transcript: 'urea', audio: 'AAAA' },
  ]) {
    assert.equal((await parse(A.bmTok, bodyBad)).status, 400, JSON.stringify(bodyBad).slice(0, 60));
  }
  const bad = await parse(A.bmTok, { transcript: '' });
  assert.ok(bad.body.errors?.some((e: any) => e.field === 'transcript'));
  const logged = await db.admin.query(`SELECT summary FROM ai.tool_invocation WHERE tenant_id = $1 AND tool = 'ai.voice'`, [A.id]);
  assert.ok(logged.rowCount! >= 2);
  assert.ok(logged.rows.every((x) => !/ramesh|patil/i.test(x.summary)));
  // nothing was billed
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM sales.invoice WHERE tenant_id = $1`, [A.id])).rows[0].n, 0);
});

const SOP =
  'If a pesticide container leaks, keep customers away from the area. Cover the spill with sand or sawdust and sweep it into a labelled container. Never wash the spill into a drain.';
test('training: only the owner adds texts; answers quote them with source and version; no text and no match are said plainly; another franchise sees nothing', async () => {
  const none = await call('GET', '/ai/training/ask?q=how%20to%20handle%20a%20spill', A.bmTok);
  assert.equal(none.status, 200);
  assert.equal(none.body.found, false);
  assert.match(none.body.message, /no training material yet/i);
  assert.equal((await call('POST', '/ai/training/items', A.bmTok, { title: 'Spills', source: 'SOP 4', body: SOP }, key())).status, 403);
  assert.equal((await call('POST', '/ai/training/items', A.adminTok, { title: 'Spills', source: 'SOP 4', body: 'short' }, key())).status, 400);
  assert.equal((await call('POST', '/ai/training/items', A.adminTok, { title: 'Spills', source: 'SOP 4', body: SOP, extra: 1 }, key())).status, 400);
  const c = await call(
    'POST',
    '/ai/training/items',
    A.adminTok,
    { title: 'Pesticide spill handling', source: 'Franchise SOP 4.2', body: SOP, category: 'SAFETY' },
    key(),
  );
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal(c.body.version, 1);
  const id = c.body.id as string;
  const a = await call('GET', '/ai/training/ask?q=what%20to%20do%20when%20a%20pesticide%20spills', A.bmTok);
  assert.equal(a.body.found, true);
  assert.deepEqual([a.body.passages[0].source, a.body.passages[0].version], ['Franchise SOP 4.2', 1]);
  assert.match(a.body.passages[0].text, /sand or sawdust/);
  assert.equal(a.body.summary, null, 'the model wording is off by default');
  const miss = await call('GET', '/ai/training/ask?q=quantum%20entanglement', A.bmTok);
  assert.equal(miss.body.found, false);
  assert.equal((await call('GET', '/ai/training/ask?q=x', A.bmTok)).status, 400);
  assert.equal((await call('GET', '/ai/training/ask?q=spill', A.cashierTok)).status, 403);
  // a change raises the version; a stale version is refused
  const u = await call(
    'PUT',
    `/ai/training/items/${id}`,
    A.adminTok,
    { body: `${SOP} Report every spill to the branch manager on the same day.`, expectedVersion: 1 },
    key(),
  );
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal(u.body.version, 2);
  assert.equal((await call('PUT', `/ai/training/items/${id}`, A.adminTok, { title: 'Spill handling', expectedVersion: 1 }, key())).status, 409);
  assert.equal((await call('PUT', `/ai/training/items/${id}`, A.adminTok, { title: 'Spill handling' }, key())).status, 400);
  assert.equal((await call('GET', '/ai/training/ask?q=pesticide%20spill', A.bmTok)).body.passages[0].version, 2);
  // another franchise has no material and cannot reach ours
  assert.equal((await call('GET', '/ai/training/ask?q=pesticide%20spill', B.bmTok)).body.found, false);
  assert.equal((await call('GET', `/ai/training/items/${id}/quiz`, B.bmTok)).status, 404);
  assert.equal((await call('PUT', `/ai/training/items/${id}`, B.adminTok, { title: 'Hijack', expectedVersion: 2 }, key())).status, 404);

  // quiz: no answers are sent; grading is server side; completions are logged per person
  const quiz = await call('GET', `/ai/training/items/${id}/quiz`, A.bmTok);
  assert.equal(quiz.status, 200);
  assert.ok(quiz.body.questions.length >= 1);
  assert.ok(quiz.body.questions.every((q: any) => q.answer === undefined && q.options.length >= 3));
  const wrong = await call('POST', `/ai/training/items/${id}/quiz`, A.bmTok, { answers: [] }, key());
  assert.equal(wrong.status, 200);
  assert.equal(wrong.body.score, 0);
  assert.equal(wrong.body.passed, false);
  assert.equal((await call('POST', `/ai/training/items/${id}/quiz`, A.bmTok, { answers: 'all' }, key())).status, 400);
  const mine = await call('GET', '/ai/training/completions', A.bmTok);
  assert.equal(mine.body.items.length, 1);
  assert.equal(mine.body.items[0].itemVersion, 2);
  assert.equal((await call('GET', '/ai/training/completions', A.cashierTok)).status, 403);
  assert.equal((await call('GET', '/ai/training/completions', A.adminTok)).body.items.length, 1, 'the owner sees everyone');
  assert.equal((await call('GET', '/ai/training/completions', B.adminTok)).body.items.length, 0);
});

// a 1x1 PNG
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const shelf = (tok: string | null, over: Record<string, unknown> = {}) =>
  call('POST', '/ai/shelf-check', tok, { warehouseId: A.warehouseId, image: PNG, mediaType: 'image/png', ...over }, key());

test('shelf check: estimate next to system stock as a suggestion; stock unchanged; validation, permissions, other franchise', async () => {
  assert.equal((await shelf(null)).status, 401);
  assert.equal((await shelf(A.cashierTok)).status, 403);
  assert.equal((await shelf(A.adminTok, { image: 'not base64!' })).status, 400);
  assert.equal((await shelf(A.adminTok, { mediaType: 'image/gif' })).status, 400);
  assert.equal((await shelf(A.adminTok, { warehouseId: 'nope' })).status, 400);
  assert.equal((await shelf(A.adminTok, { mediaType: 'image/jpeg' })).status, 400, 'the bytes are not a JPEG');
  assert.equal((await shelf(A.adminTok, { colour: 1 })).status, 400);
  assert.equal(vision.calls, 0, 'nothing invalid reached the photo reader');
  assert.equal((await shelf(B.adminTok)).status, 404, 'a warehouse of another franchise does not exist for us');

  const before = (await db.admin.query(`SELECT sum(on_hand)::text AS n FROM inventory.stock_balance WHERE tenant_id = $1`, [A.id])).rows[0].n;
  const r = await shelf(A.adminTok);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.suggestionOnly, true);
  assert.match(r.body.imageSha256, /^[0-9a-f]{64}$/);
  const by = Object.fromEntries(r.body.rows.map((x: any) => [x.name, x]));
  assert.deepEqual([by['Urea 45kg'].estimated, by['Urea 45kg'].systemQty, by['Urea 45kg'].variance, by['Urea 45kg'].flag], [70, 100, -30, 'SHORT']);
  assert.equal(by['DAP 50kg'].flag, 'LOW_CONFIDENCE');
  assert.deepEqual(r.body.countCandidates, [A.urea]);
  assert.deepEqual(vision.lastCandidates.map((c) => c.name).sort(), ['DAP 50kg', 'Urea 45kg'], 'only product names were sent');
  assert.equal(
    (await db.admin.query(`SELECT sum(on_hand)::text AS n FROM inventory.stock_balance WHERE tenant_id = $1`, [A.id])).rows[0].n,
    before,
    'stock is unchanged',
  );

  assert.equal((await call('GET', `/ai/shelf-check/${r.body.id}`, A.adminTok)).status, 200);
  assert.equal((await call('GET', `/ai/shelf-check/${r.body.id}`, B.adminTok)).status, 404);
  assert.equal((await call('GET', '/ai/shelf-check', B.adminTok)).body.items.length, 0);

  // a count draft: needs the stock permission, covers only the suggested product, freezes nothing, once
  const d = await call('POST', `/ai/shelf-check/${r.body.id}/count-draft`, A.keeperTok, undefined, key());
  assert.equal(d.status, 201, JSON.stringify(d.body));
  assert.equal(d.body.status, 'COUNTING');
  assert.equal(d.body.freeze, false);
  assert.deepEqual(
    d.body.lines.map((l: any) => l.skuId),
    [A.urea],
  );
  assert.ok(
    d.body.lines.every((l: any) => l.countedQty === null),
    'nothing is pre-counted from the photo',
  );
  assert.equal((await call('POST', `/ai/shelf-check/${r.body.id}/count-draft`, A.keeperTok, undefined, key())).status, 409);
  assert.equal((await call('POST', `/ai/shelf-check/${r.body.id}/count-draft`, B.adminTok, undefined, key())).status, 404);
});
