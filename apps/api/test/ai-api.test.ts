import type { webcrypto } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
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

// HTTP contract of the M15 AI API (slice 1): permissions per role, the reorder flow end to end (recommend, dry run, approve, execute, replay, reuse of a spent approval),
// validation, the kill switch, the audit log and isolation between franchises.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SECRET = 'api-test-secret-'.padEnd(40, 'x');

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
/** A stand-in for the model provider: answers every request with one fixed tool call, so the test needs no network and no key. */
let fake: Server;
let fakeCalls = 0;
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
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `AIA${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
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
    { warehouseId, asOnDate: '2026-06-01', lines: [{ skuId, batchNo: 'OB-1', expiryDate: '2028-01-31', qty: '5', unitCost: '100' }] },
    key(),
  );
  assert.equal(open.status, 201, JSON.stringify(open.body));
  // 26 weeks of sales, 3 units a day, so the baseline has real history
  const batchId = (await db.admin.query(`SELECT id::text FROM inventory.batch WHERE tenant_id = $1 AND sku_id = $2`, [id, skuId])).rows[0].id as string;
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -3, 100, 'sale', (now() AT TIME ZONE 'Asia/Kolkata')::date - i FROM generate_series(0, 181) i`,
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
  };
}

before(async () => {
  db = await createTestDb();
  fake = createServer((rq, rs) => {
    rq.resume();
    rq.on('end', () => {
      fakeCalls++;
      rs.setHeader('content-type', 'application/json');
      rs.end(
        JSON.stringify({
          content: [
            { type: 'text', text: 'Stock looks low.' },
            { type: 'tool_use', id: 't1', name: 'get', input: { path: '/ai/stock/expiry-risk' } },
          ],
          stop_reason: 'tool_use',
        }),
      );
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  const fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  app = await createApp({
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    tokenRoleFallback: false,
    aiSecret: SECRET,
    assistant: { provider: 'api', apiKey: 'test-key', model: 'test-model', baseUrl: fakeUrl, cliPath: '' },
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
  fake.close();
  await db.drop();
});

const q = (f: F) => `product=${f.skuId}&branch=${f.branchId}`;

test('permissions: no token 401; a cashier has no AI access; an accountant may use the assistant but not see recommendations; the keeper reads but cannot decide', async () => {
  assert.equal((await call('GET', '/ai/recommendations', null)).status, 401);
  assert.equal((await call('POST', '/ai/forecast/stockout', A.cashierTok, { product: A.skuId, branch: A.branchId })).status, 403);
  assert.equal((await call('GET', '/ai/recommendations', A.acctTok)).status, 403);
  assert.equal((await call('GET', '/ai/recommendations', A.keeperTok)).status, 200);
  assert.equal((await call('POST', `/ai/recommendations/${uuidv7()}/approve`, A.keeperTok, { payloadHash: 'a'.repeat(64) })).status, 403);
  assert.equal((await call('GET', '/ai/audit', A.keeperTok)).status, 403);
  assert.equal((await call('GET', '/ai/settings', A.bmTok)).status, 403);
  assert.equal((await call('GET', '/ai/settings', A.adminTok)).status, 200);
  // credit and pricing data need their own permission on top of the AI one
  assert.equal((await call('GET', '/ai/customers/credit-risk', A.keeperTok)).status, 403);
  assert.equal((await call('GET', '/ai/customers/credit-risk', A.acctTok)).status, 200);
  assert.equal((await call('GET', `/ai/pricing/suggestion?${q(A)}`, A.keeperTok)).status, 403);
});

test('read-only intelligence over HTTP: forecast, explanation, accuracy, drift, data quality, scenario, expiry, price, seasonal and price anomaly all answer and write nothing to other modules', async () => {
  const f = await call('POST', '/ai/forecast/stockout', A.keeperTok, { product: A.skuId, branch: A.branchId });
  assert.equal(f.status, 200, JSON.stringify(f.body));
  assert.equal(f.body.state, 'RECOMMEND');
  assert.ok(f.body.forecast.stockoutDate);
  assert.equal((await call('POST', '/ai/forecast/stockout', A.keeperTok, { product: 'nope', branch: A.branchId })).status, 400);
  for (const p of ['explain', 'accuracy', 'drift', 'compare']) {
    const r = await call('GET', `/ai/forecast/${p}?${q(A)}`, A.keeperTok);
    assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.body)}`);
  }
  assert.equal((await call('GET', `/ai/forecast/accuracy?${q(A)}`, A.keeperTok)).body.accuracy.state, 'OK');
  const dq = await call('GET', `/ai/data-quality?${q(A)}`, A.keeperTok);
  assert.equal(dq.status, 200);
  assert.equal(dq.body.quality.usableForForecast, true);
  const sc = await call('POST', '/ai/scenarios/run', A.keeperTok, {
    product: A.skuId,
    branch: A.branchId,
    changes: { demandChangePct: 50, leadTimeDeltaDays: 5 },
  });
  assert.equal(sc.status, 200, JSON.stringify(sc.body));
  assert.equal(sc.body.writes, 'NONE');
  assert.equal((await call('POST', '/ai/scenarios/run', A.keeperTok, { product: A.skuId, branch: A.branchId, changes: { pricePct: 5 } })).status, 400);
  assert.equal((await call('GET', `/ai/stock/expiry-risk?branch=${A.branchId}`, A.keeperTok)).status, 200);
  const price = await call('GET', `/ai/pricing/suggestion?${q(A)}`, A.adminTok);
  assert.equal(price.status, 200, JSON.stringify(price.body));
  assert.equal((await call('GET', `/ai/planning/seasonal?${q(A)}`, A.keeperTok)).status, 200);
  assert.equal((await call('GET', `/ai/anomalies/supplier-prices?product=${A.skuId}`, A.keeperTok)).status, 200);
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM procurement.requisition WHERE tenant_id = $1`, [A.id])).rows[0].n, 0);
  assert.ok((await call('GET', '/ai/audit', A.adminTok)).body.items.length >= 5);
});

test('reorder flow over HTTP: recommend, dry run, approve the exact payload, execute once, replay is safe, a spent approval is refused, another franchise sees nothing', async () => {
  const c = await call('POST', '/ai/recommendations/reorder', A.keeperTok, { product: A.skuId, branch: A.branchId }, key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const rec = c.body;
  assert.equal(rec.status, 'PRESENTED');
  assert.equal((await call('POST', '/ai/recommendations/reorder', A.keeperTok, { product: A.skuId, branch: A.branchId }, key())).status, 409); // already open
  const dry = await call('POST', `/ai/recommendations/${rec.id}/dry-run`, A.keeperTok);
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.writes, 'NONE');
  assert.equal(dry.body.allPass, true, JSON.stringify(dry.body.checks));
  // approval needs the exact payload hash the person reviewed
  assert.equal((await call('POST', `/ai/recommendations/${rec.id}/approve`, A.bmTok, {})).status, 400);
  assert.equal((await call('POST', `/ai/recommendations/${rec.id}/approve`, A.bmTok, { payloadHash: 'b'.repeat(64) })).status, 409);
  const ap = await call('POST', `/ai/recommendations/${rec.id}/approve`, A.bmTok, { payloadHash: rec.payloadHash });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  // execute needs the token and an Idempotency-Key; the keeper may not; the token works only for the person who approved
  assert.equal((await call('POST', `/ai/recommendations/${rec.id}/execute`, A.bmTok, { approvalToken: ap.body.token })).status, 422); // no Idempotency-Key
  assert.equal((await call('POST', `/ai/recommendations/${rec.id}/execute`, A.keeperTok, { approvalToken: ap.body.token }, key())).status, 403);
  assert.equal((await call('POST', `/ai/recommendations/${rec.id}/execute`, A.adminTok, { approvalToken: ap.body.token }, key())).status, 409);
  const k = key();
  const ex = await call('POST', `/ai/recommendations/${rec.id}/execute`, A.bmTok, { approvalToken: ap.body.token }, k);
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  assert.equal(ex.body.status, 'OUTCOME_PENDING');
  assert.equal((await db.admin.query(`SELECT status FROM procurement.requisition WHERE id = $1`, [ex.body.domainRef])).rows[0].status, 'DRAFT');
  const replay = await call('POST', `/ai/recommendations/${rec.id}/execute`, A.bmTok, { approvalToken: ap.body.token }, k);
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('idempotent-replay'), 'true');
  assert.equal((await call('POST', `/ai/recommendations/${rec.id}/execute`, A.bmTok, { approvalToken: ap.body.token }, key())).status, 409); // spent
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM procurement.requisition WHERE tenant_id = $1`, [A.id])).rows[0].n, 1);
  assert.equal((await call('POST', `/ai/recommendations/${rec.id}/feedback`, A.keeperTok, { verdict: 'HELPFUL' }, key())).status, 200);
  const out = await call('POST', `/ai/recommendations/${rec.id}/outcome`, A.bmTok, { receivedQty: 0 }, key());
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(out.body.result, 'INCONCLUSIVE');
  // another franchise: not found, and an empty list
  assert.equal((await call('GET', `/ai/recommendations/${rec.id}`, B.adminTok)).status, 404);
  assert.equal((await call('GET', '/ai/recommendations', B.adminTok)).body.items.length, 0);
  assert.equal((await call('POST', `/ai/recommendations/${rec.id}/approve`, B.adminTok, { payloadHash: rec.payloadHash })).status, 404);
});

test('kill switch over HTTP: switching AI off stops every AI call with 503, the audit stays readable, and switching it on restores service; the other franchise is unaffected', async () => {
  const s = await call('GET', '/ai/settings', A.adminTok);
  const off = await call('PUT', '/ai/settings', A.adminTok, { enabled: false }, { ...key(), 'If-Match': String(s.body.version) });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  const r = await call('POST', '/ai/forecast/stockout', A.keeperTok, { product: A.skuId, branch: A.branchId });
  assert.equal(r.status, 503);
  assert.equal(r.body.title, 'AI_DISABLED');
  assert.equal((await call('GET', '/ai/audit', A.adminTok)).status, 200);
  assert.equal((await call('POST', '/ai/forecast/stockout', B.keeperTok, { product: B.skuId, branch: B.branchId })).status, 200);
  assert.equal((await call('PUT', '/ai/settings', A.adminTok, { enabled: true }, { ...key(), 'If-Match': String(off.body.version) })).status, 200);
  assert.equal((await call('POST', '/ai/forecast/stockout', A.keeperTok, { product: A.skuId, branch: A.branchId })).status, 200);
});

test('assistant chat is under the AI controls: it is audited without the conversation text, counts against the quota, and stops with the kill switch', async () => {
  const chat = (tok: string) =>
    call('POST', '/assistant/chat', tok, { messages: [{ role: 'user', content: 'what should I reorder? my secret note ZXQ-123' }] });
  const before = fakeCalls;
  const ok = await chat(A.keeperTok);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.stopReason, 'tool_use');
  assert.equal(fakeCalls, before + 1);
  const log = (await call('GET', '/ai/audit?tool=ai.assistant_chat', A.adminTok)).body.items as Record<string, unknown>[];
  assert.equal(log.length, 1);
  assert.equal(log[0]!.outcome, 'OK');
  assert.match(String(log[0]!.summary), /asked for get/);
  assert.equal(JSON.stringify(log).includes('ZXQ-123'), false, 'the text of the conversation is never stored');
  // quota: with nothing left the model is not even called
  const s = await call('GET', '/ai/settings', A.adminTok);
  const q0 = await call('PUT', '/ai/settings', A.adminTok, { monthlyQuota: 0 }, { ...key(), 'If-Match': String(s.body.version) });
  assert.equal(q0.status, 200, JSON.stringify(q0.body));
  const calls = fakeCalls;
  const limited = await chat(A.keeperTok);
  assert.equal(limited.status, 429);
  assert.equal(limited.body.title, 'AI_QUOTA_EXCEEDED');
  // kill switch
  const off = await call('PUT', '/ai/settings', A.adminTok, { monthlyQuota: 1000, enabled: false }, { ...key(), 'If-Match': String(q0.body.version) });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  const dead = await chat(A.keeperTok);
  assert.equal(dead.status, 503);
  assert.equal(dead.body.title, 'AI_DISABLED');
  assert.equal(fakeCalls, calls, 'the model is not called while AI is off or over quota');
  // the other franchise is not affected
  assert.equal((await chat(B.keeperTok)).status, 200);
  assert.equal((await call('PUT', '/ai/settings', A.adminTok, { enabled: true }, { ...key(), 'If-Match': String(off.body.version) })).status, 200);
  assert.equal((await chat(A.keeperTok)).status, 200);
});

test('natural-language report plan: a question becomes a governed report path (never SQL), a role that may not open the report gets nothing, writes and unknown topics are not guessed, and it is audited by size not text', async () => {
  const plan = (tok: string, question: unknown) => call('POST', '/ai/reports/plan', tok, { question });
  const ok = await plan(A.adminTok, 'sales by village last month');
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.state, 'MATCHED');
  assert.match(ok.body.path, /^\/reports\/sales\/analysis\?from=\d{4}-\d{2}-01&to=\d{4}-\d{2}-\d{2}&groupBy=village$/);
  // the path really is a report this person can open
  assert.equal((await call('GET', ok.body.path, A.adminTok)).status, 200);
  // the keeper has no sales report permission: the plan is withheld
  const denied = await plan(A.keeperTok, 'sales by village last month');
  assert.equal(denied.body.state, 'UNSUPPORTED');
  assert.equal(denied.body.path, null);
  assert.equal((await plan(A.keeperTok, 'which products are expiring')).body.path, '/reports/inventory/expiry');
  assert.equal((await plan(A.adminTok, 'delete all invoices')).body.state, 'UNSUPPORTED');
  assert.equal((await plan(A.adminTok, 'sales and purchases')).body.state, 'NEEDS_CLARIFICATION');
  assert.equal((await plan(A.adminTok, 12)).status, 400);
  assert.equal((await plan(A.cashierTok, 'sales')).status, 403);
  const log = (await call('GET', '/ai/audit?tool=ai.report_plan', A.adminTok)).body.items as Record<string, unknown>[];
  assert.ok(log.length >= 5);
  assert.equal(JSON.stringify(log).includes('village'), false, 'the question text is not stored');
});

test('daily digest and weekly insights: the product about to run out is the first exception with its evidence link; a part the caller may not see is named as not scanned, never silently dropped', async () => {
  const d = await call('GET', `/ai/digest?branch=${A.branchId}`, A.adminTok);
  assert.equal(d.status, 200, JSON.stringify(d.body));
  const stockout = d.body.items.find((x: { kind: string }) => x.kind === 'STOCKOUT');
  assert.ok(stockout, JSON.stringify(d.body.items));
  assert.equal(stockout.severity, 'HIGH'); // 5 units at 3 a day, supplier takes 7 days
  assert.match(stockout.link, /^\/ai\/forecast\/explain\?/);
  assert.equal(d.body.counts.HIGH >= 1, true);
  assert.deepEqual(d.body.notScanned, []);
  // the link really answers
  assert.equal((await call('GET', stockout.link, A.adminTok)).status, 200);
  // the keeper sees stock and expiry but not money: collections, churn and cash are named
  const k = await call('GET', '/ai/digest', A.keeperTok);
  assert.equal(k.status, 200, JSON.stringify(k.body));
  assert.ok(k.body.items.some((x: { kind: string }) => x.kind === 'STOCKOUT'));
  assert.match(k.body.notScanned.join(' | '), /collections and churn/);
  assert.match(k.body.notScanned.join(' | '), /cash flow/);
  assert.equal((await call('GET', '/ai/digest', A.cashierTok)).status, 403);
  assert.equal((await call('GET', `/ai/digest?branch=nope`, A.adminTok)).status, 400);
  const w = await call('GET', `/ai/insights/weekly?branch=${A.branchId}`, A.adminTok);
  assert.equal(w.status, 200, JSON.stringify(w.body));
  assert.ok(w.body.headline.length > 0);
  assert.ok(w.body.actions.length >= 1);
  assert.equal(w.body.counts.HIGH >= 1, true);
  const wk = await call('GET', '/ai/insights/weekly', A.keeperTok);
  assert.equal(wk.status, 200);
  assert.match(wk.body.notScanned.join(' | '), /sales \(needs reports.sales\)/);
  assert.equal(wk.body.sales.thisWeek, null, 'unreadable sales are null, not zero');
});

test('cash flow, seasonal anomaly, cross-branch and report drafting over HTTP', async () => {
  const cf = await call('GET', '/ai/cashflow', A.adminTok);
  assert.equal(cf.status, 200, JSON.stringify(cf.body));
  assert.ok(['OK', 'INSUFFICIENT_DATA'].includes(cf.body.state));
  assert.equal((await call('GET', '/ai/cashflow', A.keeperTok)).status, 403);
  const sa = await call('GET', `/ai/anomalies/seasonal?${q(A)}`, A.keeperTok);
  assert.equal(sa.status, 200);
  assert.equal(sa.body.state, 'INSUFFICIENT_DATA'); // only 26 weeks of history
  assert.equal((await call('GET', '/ai/anomalies/seasonal', A.keeperTok)).status, 400);
  const cb = await call('GET', `/ai/branches/compare?product=${A.skuId}`, A.keeperTok);
  assert.equal(cb.status, 200);
  assert.equal(cb.body.state, 'INSUFFICIENT_DATA'); // one branch
  assert.equal((await call('GET', `/ai/branches/compare?product=${A.skuId}`, A.cashierTok)).status, 403);
  const dr = await call('POST', '/ai/reports/draft', A.adminTok, { question: 'sales by product last 30 days' });
  assert.equal(dr.status, 200, JSON.stringify(dr.body));
  assert.equal(dr.body.state, 'DRAFTED');
  assert.match(dr.body.draft.paragraphs[0], /^Sales, \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}: net sales/);
  assert.equal(dr.body.draft.figures.total, 0, 'no invoices: the report total is 0 and the draft says so');
  assert.equal((await call('POST', '/ai/reports/draft', A.adminTok, { question: 'which products are expiring' })).body.state, 'PLAN_ONLY');
  assert.equal((await call('POST', '/ai/reports/draft', A.keeperTok, { question: 'sales by product' })).body.state, 'UNSUPPORTED'); // the keeper has no sales report
  assert.equal((await call('POST', '/ai/reports/draft', A.adminTok, { question: 'delete all sales' })).body.state, 'UNSUPPORTED');
  assert.equal((await call('POST', '/ai/reports/draft', A.adminTok, {})).status, 400);
});

test('risk register over HTTP: a scan fills it without duplicates, the owner works a case with notes and closes it with a reason, a returning problem is a new case, and other franchises see nothing', async () => {
  const s1 = await call('POST', '/ai/risks/scan', A.adminTok, { branch: A.branchId }, key());
  assert.equal(s1.status, 200, JSON.stringify(s1.body));
  assert.ok(s1.body.created >= 1);
  const s2 = await call('POST', '/ai/risks/scan', A.adminTok, { branch: A.branchId }, key());
  assert.equal(s2.body.created, 0);
  assert.equal(s2.body.refreshed, s1.body.created + s1.body.refreshed);
  assert.equal((await call('POST', '/ai/risks/scan', A.keeperTok, {}, key())).status, 403); // scanning writes: needs the deciding permission
  const list = await call('GET', '/ai/risks?status=OPEN', A.keeperTok); // anyone with view may read
  assert.equal(list.status, 200);
  assert.ok(list.body.summary.total >= 1);
  const item = list.body.items.find((x: { kind: string }) => x.kind === 'STOCKOUT');
  assert.ok(item);
  assert.equal((await call('GET', `/ai/risks/${item.id}`, B.adminTok)).status, 404);
  assert.equal((await call('GET', '/ai/risks', B.adminTok)).body.items.length, 0);
  // work the case
  assert.equal((await call('POST', `/ai/risks/${item.id}/notes`, A.keeperTok, { note: 'x' }, key())).status, 403);
  assert.equal((await call('POST', `/ai/risks/${item.id}/notes`, A.bmTok, { note: 'Asked the supplier for Friday' }, key())).status, 201);
  assert.equal((await call('POST', `/ai/risks/${item.id}/status`, A.bmTok, { status: 'ACKNOWLEDGED' }, key())).body.status, 'ACKNOWLEDGED');
  assert.equal((await call('POST', `/ai/risks/${item.id}/status`, A.bmTok, { status: 'RESOLVED' }, key())).status, 400); // no reason
  const done = await call('POST', `/ai/risks/${item.id}/status`, A.bmTok, { status: 'RESOLVED', note: 'PO raised' }, key());
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.status, 'RESOLVED');
  const detail = await call('GET', `/ai/risks/${item.id}`, A.keeperTok);
  assert.equal(detail.body.notes.length, 1);
  assert.equal((await call('POST', `/ai/risks/${item.id}/notes`, A.bmTok, { note: 'late' }, key())).status, 409);
  const s3 = await call('POST', '/ai/risks/scan', A.adminTok, { branch: A.branchId }, key());
  assert.ok(s3.body.created >= 1, 'the problem is still there: a new case opens');
});

test('approval policy over HTTP: only the owner manages it; "different person" and "owner for large quantities" are enforced on the approve call; approval itself cannot be switched off', async () => {
  assert.equal((await call('GET', '/ai/policies', A.bmTok)).status, 403);
  const p0 = await call('GET', '/ai/policies', A.adminTok);
  assert.equal(p0.status, 200);
  assert.equal(p0.body.items[0].isDefault, true);
  assert.equal(
    (await call('PUT', '/ai/policies/procurement.requisition.draft', A.adminTok, { approvalRequired: false }, { ...key(), 'If-Match': '1' })).status,
    400,
  );
  assert.equal((await call('PUT', '/ai/policies/procurement.requisition.draft', A.adminTok, { ttlMinutes: 60 }, { ...key(), 'If-Match': '1' })).status, 400);
  assert.equal((await call('PUT', '/ai/policies/nope', A.adminTok, { ttlMinutes: 5 }, { ...key(), 'If-Match': '1' })).status, 404);
  const set = await call(
    'PUT',
    '/ai/policies/procurement.requisition.draft',
    A.adminTok,
    { requireDistinctActor: true, ownerAboveQty: 10 },
    { ...key(), 'If-Match': '1' },
  );
  assert.equal(set.status, 200, JSON.stringify(set.body));
  assert.equal(set.body.version, 2);
  // the branch manager asks for a recommendation and may not approve it
  const rec = await call('POST', '/ai/recommendations/reorder', A.bmTok, { product: A.skuId, branch: A.branchId }, key());
  assert.equal(rec.status, 201, JSON.stringify(rec.body));
  const self = await call('POST', `/ai/recommendations/${rec.body.id}/approve`, A.bmTok, { payloadHash: rec.body.payloadHash });
  assert.equal(self.status, 409);
  assert.equal(self.body.title, 'APPROVAL_SAME_PERSON');
  // a different person who is not the owner may not approve a quantity above 10; the owner may
  const quantity = Number(rec.body.payload.quantity);
  assert.ok(quantity > 10);
  const acctSub = await call('POST', `/ai/recommendations/${rec.body.id}/approve`, A.adminTok, { payloadHash: rec.body.payloadHash });
  assert.equal(acctSub.status, 200, JSON.stringify(acctSub.body));
  // lower the bar for the next one and show the non-owner is refused: the manager cannot approve what the keeper asked for
  await call('POST', `/ai/recommendations/${rec.body.id}/reject`, A.adminTok, { reason: 'test cleanup' }, key());
  const rec2 = await call('POST', '/ai/recommendations/reorder', A.keeperTok, { product: A.skuId, branch: A.branchId }, key());
  assert.equal(rec2.status, 201, JSON.stringify(rec2.body));
  const nonOwner = await call('POST', `/ai/recommendations/${rec2.body.id}/approve`, A.bmTok, { payloadHash: rec2.body.payloadHash });
  assert.equal(nonOwner.status, 403);
  assert.equal(nonOwner.body.title, 'AI_APPROVER_NOT_ALLOWED');
  // put the policy back so other tests are unaffected
  assert.equal(
    (
      await call(
        'PUT',
        '/ai/policies/procurement.requisition.draft',
        A.adminTok,
        { requireDistinctActor: false, ownerAboveQty: null },
        { ...key(), 'If-Match': '2' },
      )
    ).status,
    200,
  );
  await call('POST', `/ai/recommendations/${rec2.body.id}/reject`, A.adminTok, { reason: 'test cleanup' }, key());
});

test('outcome is measured by the system when the reviewer enters nothing: the received quantity comes from the stock ledger and the answer says where it came from', async () => {
  // a fresh recommendation, executed, and goods received afterwards
  const c = await call('POST', '/ai/recommendations/reorder', A.keeperTok, { product: A.skuId, branch: A.branchId }, key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const ap = await call('POST', `/ai/recommendations/${c.body.id}/approve`, A.bmTok, { payloadHash: c.body.payloadHash });
  assert.equal((await call('POST', `/ai/recommendations/${c.body.id}/execute`, A.bmTok, { approvalToken: ap.body.token }, key())).status, 200);
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, batch_id, 'GRN_RECEIPT', 40, 100, 'test', (now() AT TIME ZONE 'Asia/Kolkata')::date FROM inventory.stock_balance WHERE tenant_id = $1 AND sku_id = $3 LIMIT 1`,
    [A.id, A.warehouseId, A.skuId],
  );
  await db.admin.query(`UPDATE inventory.stock_balance SET on_hand = on_hand + 40 WHERE tenant_id = $1 AND sku_id = $3 AND warehouse_id = $2`, [
    A.id,
    A.warehouseId,
    A.skuId,
  ]);
  const out = await call('POST', `/ai/recommendations/${c.body.id}/outcome`, A.bmTok, {}, key());
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(out.body.source, 'STOCK_LEDGER');
  assert.equal(out.body.receivedQty, 40);
  assert.notEqual(out.body.result, 'INCONCLUSIVE');
  assert.match(out.body.note, /not proof the advice alone caused it|stock-out happened/);
  assert.equal((await call('GET', `/ai/recommendations/${c.body.id}`, A.keeperTok)).body.status, 'MEASURED');
});

test('accuracy overview with history, stored comparisons and promotion records, drift scan, evidence, assignment, overdue and trend, decision explorer: over HTTP', async () => {
  const ov = await call('GET', `/ai/forecast/overview?branch=${A.branchId}`, A.keeperTok);
  assert.equal(ov.status, 200, JSON.stringify(ov.body));
  assert.equal(ov.body.summary.products >= 1, true);
  assert.equal(ov.body.history.length, 1);
  assert.equal((await call('GET', `/ai/forecast/overview/history?branch=${A.branchId}`, A.keeperTok)).body.items.length, 1);
  assert.equal((await call('GET', '/ai/forecast/overview', A.keeperTok)).status, 400);
  assert.equal((await call('GET', `/ai/forecast/overview?branch=${A.branchId}`, A.cashierTok)).status, 403);
  // drift scan writes to the register: needs the deciding permission
  assert.equal((await call('POST', '/ai/forecast/drift-scan', A.keeperTok, { branch: A.branchId }, key())).status, 403);
  const ds = await call('POST', '/ai/forecast/drift-scan', A.bmTok, { branch: A.branchId }, key());
  assert.equal(ds.status, 200, JSON.stringify(ds.body));
  assert.equal(ds.body.drifting, 0, 'a steady 3 a day does not drift');
  // comparison saved and shown
  const cs = await call('POST', '/ai/forecast/compare/save', A.bmTok, { product: A.skuId, branch: A.branchId }, key());
  assert.equal(cs.status, 200, JSON.stringify(cs.body));
  assert.equal(cs.body.decision, 'KEEP'); // steady sales: no challenger is clearly better
  assert.equal((await call('GET', `/ai/forecast/compare/history?product=${A.skuId}`, A.keeperTok)).body.items.length, 1);
  // a KEEP comparison cannot be promoted
  assert.equal((await call('POST', '/ai/promotions', A.bmTok, { comparisonId: cs.body.id }, key())).status, 409);
  assert.equal((await call('GET', '/ai/promotions', A.bmTok)).status, 403);
  assert.equal((await call('GET', '/ai/promotions', A.adminTok)).status, 200);
  // case work on a risk the scan found
  await call('POST', '/ai/risks/scan', A.adminTok, { branch: A.branchId }, key());
  const risks = (await call('GET', '/ai/risks?status=OPEN', A.keeperTok)).body.items as { id: string }[];
  assert.ok(risks.length >= 1);
  const id = risks[0]!.id;
  assert.equal((await call('POST', `/ai/risks/${id}/evidence`, A.keeperTok, { kind: 'INVOICE', ref: 'INV-1' }, key())).status, 403);
  assert.equal((await call('POST', `/ai/risks/${id}/evidence`, A.bmTok, { kind: 'INVOICE', ref: 'INV-1' }, key())).status, 201);
  assert.equal((await call('POST', `/ai/risks/${id}/evidence`, A.bmTok, { kind: 'MAGIC', ref: 'x' }, key())).status, 400);
  assert.equal((await call('GET', `/ai/risks/${id}/evidence`, A.keeperTok)).body.items.length, 1);
  assert.equal((await call('GET', `/ai/risks/${id}/evidence`, B.adminTok)).status, 404);
  const asg = await call('POST', `/ai/risks/${id}/assign`, A.bmTok, { dueDate: '2026-01-02' }, key());
  assert.equal(asg.status, 200, JSON.stringify(asg.body));
  assert.equal(asg.body.dueDate, '2026-01-02');
  assert.equal((await call('POST', `/ai/risks/${id}/assign`, A.bmTok, {}, key())).status, 400);
  const late = await call('GET', '/ai/risks-overdue', A.keeperTok);
  assert.ok(late.body.items.some((x: { id: string }) => x.id === id));
  const tr = await call('GET', '/ai/risks-trend?days=7', A.keeperTok);
  assert.equal(tr.body.items.length, 7);
  assert.ok(tr.body.items.at(-1).raised >= 1);
  // decision explorer
  const al = await call('GET', '/ai/audit?outcome=OK&model=baseline-forecast-1', A.adminTok);
  assert.equal(al.status, 200);
  assert.ok(al.body.items.length >= 5);
  assert.ok(al.body.items.every((x: { model_version: string }) => x.model_version === 'baseline-forecast-1'));
  assert.equal((await call('GET', '/ai/audit?outcome=MAYBE', A.adminTok)).status, 400);
  const sm = await call('GET', '/ai/audit/summary', A.adminTok);
  assert.equal(sm.status, 200);
  assert.ok(sm.body.items.length >= 3);
  const chat = (await call('GET', '/ai/audit?tool=ai.assistant_chat', A.adminTok)).body.items as { model_version: string; prompt_version: string }[];
  assert.ok(chat.length >= 1);
  assert.equal(chat[0]!.model_version, 'test-model');
  assert.match(chat[0]!.prompt_version, /^[0-9a-f]{16}$/);
});

test('the register shows a collection case (with the customer name) only to people who may see receivables, over HTTP', async () => {
  await db.admin.query(
    `INSERT INTO ai.risk_signal (tenant_id, id, kind, severity, subject_ref, title, dedupe_key, needs_permission) VALUES ($1, gen_random_uuid(), 'COLLECTION', 'HIGH', 'c1', 'Ramesh Patil: 9000 overdue', 'COLLECTION:http-test', 'reports.receivables')`,
    [A.id],
  );
  const keeper = await call('GET', '/ai/risks', A.keeperTok);
  assert.equal(keeper.status, 200);
  assert.equal(JSON.stringify(keeper.body).includes('Ramesh Patil'), false, 'the keeper holds no receivables permission');
  assert.ok(!keeper.body.items.some((x: { kind: string }) => x.kind === 'COLLECTION'));
  const acct = await call('GET', '/ai/risks', A.acctTok);
  assert.equal(acct.status, 403); // the accountant has no ai.recommendation.view
  const owner = await call('GET', '/ai/risks', A.adminTok);
  const coll = owner.body.items.find((x: { kind: string }) => x.kind === 'COLLECTION');
  assert.ok(coll);
  assert.equal((await call('GET', `/ai/risks/${coll.id}`, A.keeperTok)).status, 404);
  assert.equal((await call('GET', `/ai/risks/${coll.id}/evidence`, A.keeperTok)).status, 404);
  assert.equal((await call('GET', `/ai/risks/${coll.id}`, A.adminTok)).status, 200);
});

test('scheduled work over HTTP: the owner runs the pass, the inbox shows it to the people who may see it, items are snoozed and come back, all branches in one digest', async () => {
  // a product that is about to run out, whatever earlier tests did to the stock
  await db.admin.query(`UPDATE inventory.stock_balance SET on_hand = 5, reserved = 0 WHERE tenant_id = $1 AND sku_id = $2 AND warehouse_id = $3`, [
    A.id,
    A.skuId,
    A.warehouseId,
  ]);
  await db.admin.query(`DELETE FROM ai.notification WHERE tenant_id = $1`, [A.id]);
  // not for everyone
  assert.equal((await call('POST', '/ai/jobs/run', A.bmTok, undefined, key())).status, 403);
  assert.equal((await call('GET', '/ai/jobs', A.keeperTok)).status, 403);
  const ran = await call('POST', '/ai/jobs/run', A.adminTok, undefined, key());
  assert.equal(ran.status, 200, JSON.stringify(ran.body));
  assert.equal(ran.body.skipped, null);
  assert.ok(ran.body.ran.some((r: { job: string; outcome: string }) => r.job === 'DAILY_SCAN' && r.outcome === 'OK'));
  assert.ok((await call('GET', '/ai/jobs', A.adminTok)).body.items.length >= 4);
  // the inbox: the keeper sees the urgent stock notice, never a money one
  const inb = await call('GET', '/ai/inbox', A.keeperTok);
  assert.equal(inb.status, 200, JSON.stringify(inb.body));
  assert.ok(inb.body.unread >= 1);
  const urgent = inb.body.items.find((n: { title: string }) => /may run out/.test(n.title));
  assert.ok(urgent, JSON.stringify(inb.body.items.map((n: { title: string }) => n.title)));
  assert.ok(!inb.body.items.some((n: { kind: string }) => n.kind === 'CASH_FLOW'));
  assert.equal((await call('POST', `/ai/inbox/${urgent.id}/read`, A.keeperTok, undefined, key())).status, 200);
  assert.equal(
    (await call('GET', '/ai/inbox?unread=true', A.keeperTok)).body.items.some((n: { id: string }) => n.id === urgent.id),
    false,
  );
  assert.equal((await call('GET', '/ai/inbox', A.bmTok)).body.items.find((n: { id: string }) => n.id === urgent.id).read, false, 'read state is per person');
  assert.equal((await call('POST', `/ai/inbox/${uuidv7()}/read`, A.keeperTok, undefined, key())).status, 404);
  assert.equal((await call('POST', '/ai/inbox/read-all', A.keeperTok, undefined, key())).status, 200);
  assert.equal((await call('GET', '/ai/inbox', B.keeperTok)).body.items.length, 0, 'another franchise has its own inbox');
  assert.equal((await call('GET', '/ai/inbox', A.cashierTok)).status, 403);
  // all branches in one digest, then snooze one item
  const d1 = await call('GET', '/ai/digest?branch=all', A.adminTok);
  assert.equal(d1.status, 200, JSON.stringify(d1.body));
  assert.ok(d1.body.branches >= 1);
  const item = d1.body.items.find((x: { kind: string }) => x.kind === 'STOCKOUT');
  assert.ok(item, JSON.stringify({ summary: d1.body.summary, items: d1.body.items.map((x: { title: string }) => x.title) }));
  assert.equal((await call('POST', '/ai/digest/snooze', A.keeperTok, { dedupeKey: item.dedupeKey, days: 3, reason: 'ordered by phone' }, key())).status, 403);
  assert.equal((await call('POST', '/ai/digest/snooze', A.bmTok, { dedupeKey: item.dedupeKey, days: 99, reason: 'ordered by phone' }, key())).status, 400);
  const sn = await call('POST', '/ai/digest/snooze', A.bmTok, { dedupeKey: item.dedupeKey, days: 3, reason: 'ordered by phone' }, key());
  assert.equal(sn.status, 200, JSON.stringify(sn.body));
  const d2 = await call('GET', '/ai/digest?branch=all', A.adminTok);
  assert.equal(
    d2.body.items.some((x: { dedupeKey: string }) => x.dedupeKey === item.dedupeKey),
    false,
  );
  assert.ok(d2.body.snoozed >= 1);
  assert.match(d2.body.summary, /snoozed/);
  assert.equal((await call('GET', '/ai/digest/snoozes', A.keeperTok)).body.items.length, 1);
  assert.equal((await call('POST', '/ai/digest/unsnooze', A.bmTok, { dedupeKey: item.dedupeKey }, key())).status, 200);
  assert.ok(
    (await call('GET', '/ai/digest?branch=all', A.adminTok)).body.items.some((x: { dedupeKey: string }) => x.dedupeKey === item.dedupeKey),
    'back after the snooze is lifted',
  );
});
