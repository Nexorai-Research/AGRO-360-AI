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
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of package A: price, expiry-discount and transfer proposals over the real app, approval by one or two people and by the designated approver, execution as DRAFTS in M04 / M05,
// the reorder basket and its settings. Nothing is published, dispatched or ordered, another franchise sees nothing and the kill switch stops it.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SECRET = 'api-actions-secret-'.padEnd(40, 'x');

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  adminTok: string;
  admin2Tok: string;
  keeperTok: string;
  bmTok: string;
  cashierTok: string;
  adminUser: string;
  bmUser: string;
  branchId: string;
  branchB: string;
  warehouseId: string;
  priceSku: string;
  expSku: string;
  xferSku: string;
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
const iso = (offsetDays: number): string => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10);

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `AIX${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner).register(catalogueProvisioner).register(financeProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const branch = (await db.admin.query(`SELECT id::text FROM org.branch WHERE tenant_id = $1 ORDER BY seq LIMIT 1`, [id])).rows[0].id as string;
  const mk = async (username: string, mobile: string, role: string) => {
    const sub = uuidv7();
    let userId = '';
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ADMIN_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roles[role]!],
        allBranches: true,
      });
      userId = u.id;
      await linkIdentity(tx, u.id, sub);
    });
    return { sub, userId };
  };
  const admin = await mk('owner1', '9000000001', 'franchise_admin');
  const admin2 = await mk('owner2', '9000000006', 'franchise_admin');
  const keeper = await mk('keep1', '9000000003', 'inventory_keeper');
  const bm = await mk('bm1', '9000000005', 'branch_manager');
  const cashier = await mk('cash1', '9000000002', 'cashier');
  const adminTok = await token({ tid: id, roles: ['franchise_admin'] }, admin.sub);
  const keeperTok = await token({ tid: id, roles: ['inventory_keeper'] }, keeper.sub);
  const warehouseId = (await db.admin.query(`SELECT id::text FROM org.warehouse WHERE tenant_id = $1 AND branch_id = $2 ORDER BY code LIMIT 1`, [id, branch]))
    .rows[0].id as string;
  // a second branch with a godown,
  const branchB = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'B2', 'Second branch')`, [id, branchB]);
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, 'WHB', 'Branch B godown')`, [
    id,
    uuidv7(),
    branchB,
  ]);
  const whB = (await db.admin.query(`SELECT id::text FROM org.warehouse WHERE tenant_id = $1 AND branch_id = $2`, [id, branchB])).rows[0].id as string;
  const cats = (await call('GET', '/product-categories', adminTok)).body.items as { id: string; name: string }[];
  const uoms = (await call('GET', '/uoms', adminTok)).body.items as { id: string; code: string }[];
  const product = async (name: string, mrp: string, sellingPrice: string, qty: string, cost: string, expiryDate: string): Promise<string> => {
    const p = await call(
      'POST',
      '/products',
      adminTok,
      { name, categoryId: cats.find((c) => c.name === 'Straight')!.id, baseUomId: uoms.find((u) => u.code === 'KG')!.id, mrp, sellingPrice },
      key(),
    );
    assert.equal(p.status, 201, JSON.stringify(p.body));
    const skuId = p.body.id as string;
    const open = await call(
      'POST',
      '/inventory/opening',
      keeperTok,
      { warehouseId, asOnDate: '2026-06-01', lines: [{ skuId, batchNo: `OB-${name.slice(0, 3)}`, expiryDate, qty, unitCost: cost }] },
      key(),
    );
    assert.equal(open.status, 201, JSON.stringify(open.body));
    return skuId;
  };
  const batchOf = async (skuId: string) =>
    (await db.admin.query(`SELECT id::text FROM inventory.batch WHERE tenant_id = $1 AND sku_id = $2`, [id, skuId])).rows[0].id as string;
  const sales = (skuId: string, batch: string, wh: string, perDay: number, days: number) =>
    db.admin.query(
      `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
       SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', $5, 100, 'sale', (now() AT TIME ZONE 'Asia/Kolkata')::date - i FROM generate_series(0, $6::int - 1) i`,
      [id, wh, skuId, batch, -perDay, days],
    );
  // one product for the price flow (bought at 100, sold at 250, MRP 300), one that expires in 45 days and sells 5 a day, one held in surplus at branch A and sold at branch B
  const priceSku = await product('Price Product', '300', '250', '5', '100', '2028-01-31');
  const expSku = await product('Expiry Product', '250', '200', '300', '100', iso(45));
  const xferSku = await product('Transfer Product', '120', '100', '400', '50', '2028-01-31');
  await sales(expSku, await batchOf(expSku), warehouseId, 5, 90);
  await sales(xferSku, await batchOf(xferSku), whB, 2, 90);
  return {
    id,
    adminTok,
    admin2Tok: await token({ tid: id, roles: ['franchise_admin'] }, admin2.sub),
    keeperTok,
    bmTok: await token({ tid: id, roles: ['branch_manager'] }, bm.sub),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, cashier.sub),
    adminUser: admin.userId,
    bmUser: bm.userId,
    branchId: branch,
    branchB,
    warehouseId,
    priceSku,
    expSku,
    xferSku,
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
    assistant: { provider: 'api', apiKey: 'test-key', model: 'test-model', baseUrl: 'http://127.0.0.1:9', cliPath: '' },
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

const count = async (sql: string, v: unknown[]): Promise<number> => Number((await db.admin.query(sql, v)).rows[0].n);

test('permissions: pricing needs pricing and cost access, settings and approvers are the owner only, no token is 401', async () => {
  const q = `product=${A.priceSku}&branch=${A.branchId}`;
  assert.equal((await call('GET', `/ai/pricing/categories?${q}`, null)).status, 401);
  assert.equal((await call('GET', `/ai/pricing/categories?${q}`, A.cashierTok)).status, 403);
  assert.equal((await call('GET', `/ai/pricing/categories?${q}`, A.keeperTok)).status, 403); // no pricing.manage
  assert.equal((await call('POST', '/ai/recommendations/price-revision', A.bmTok, { product: A.priceSku, branch: A.branchId }, key())).status, 403);
  assert.equal((await call('GET', `/ai/pricing/history?product=${A.priceSku}`, A.bmTok)).status, 403);
  assert.equal((await call('GET', '/ai/action-settings', A.bmTok)).status, 403);
  assert.equal((await call('PUT', '/ai/approvers', A.bmTok, { branch: A.branchId, tier: 'T2', users: [] }, key())).status, 403);
  assert.equal((await call('GET', '/ai/action-settings', A.adminTok)).status, 200);
  assert.equal((await call('POST', `/ai/actions/${uuidv7()}/approve`, A.keeperTok, { payloadHash: 'a'.repeat(64) })).status, 403);
  assert.equal((await call('GET', `/ai/stock/expiry-plan?branch=${A.branchId}`, A.cashierTok)).status, 403);
  assert.equal((await call('GET', `/ai/reorder/basket?branch=${A.branchId}`, A.cashierTok)).status, 403);
  assert.equal((await call('GET', `/ai/pricing/categories?product=nope&branch=${A.branchId}`, A.adminTok)).status, 400);
});

test('price change: advice per category, a T3 proposal, two different owners approve, the token goes to the second, the result is a price-list DRAFT and nothing is published', async () => {
  // the franchise wants a 65 percent margin: cost 100 means the lowest price is 285.72, above the 250 now charged
  const s = await call('GET', '/ai/settings', A.adminTok);
  const put = await call('PUT', '/ai/settings', A.adminTok, { minMarginPct: 65 }, { ...key(), 'If-Match': String(s.body.version) });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  const q = `product=${A.priceSku}&branch=${A.branchId}`;
  const cat = await call('GET', `/ai/pricing/categories?${q}`, A.adminTok);
  assert.equal(cat.status, 200, JSON.stringify(cat.body));
  assert.equal(cat.body.items[0].categoryId, null);
  assert.equal(cat.body.items[0].suggestion.reason, 'BELOW_FLOOR');
  assert.equal(cat.body.items[0].suggestion.suggestedPrice, 285.72);
  assert.match(cat.body.assumptions.join(' '), /not the category/);
  const c = await call('POST', '/ai/recommendations/price-revision', A.adminTok, { product: A.priceSku, branch: A.branchId }, key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const rec = c.body;
  assert.deepEqual(
    [rec.kind, rec.tier, rec.status, rec.payload.newPrice, rec.payload.currentPrice],
    ['pricing.revision', 'T3', 'PRESENTED', '285.72', '250.00'],
  );
  assert.equal(rec.payload.changePct, 14.29);
  assert.equal((await call('POST', '/ai/recommendations/price-revision', A.adminTok, { product: A.priceSku, branch: A.branchId }, key())).status, 409); // already open
  const one = await call('GET', `/ai/actions/${rec.id}`, A.adminTok);
  assert.equal(one.status, 200);
  assert.deepEqual(
    [one.body.approval.tier, one.body.approval.needsSecondApprover, one.body.approval.youMayApprove, one.body.approval.sizeUnit],
    ['T3', true, true, 'percent'],
  );
  const dry = await call('POST', `/ai/actions/${rec.id}/dry-run`, A.adminTok);
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.writes, 'NONE');
  assert.equal(dry.body.allPass, true, JSON.stringify(dry.body.checks));
  assert.equal(await count(`SELECT count(*)::int AS n FROM catalogue.price_list WHERE tenant_id = $1`, [A.id]), 0, 'a dry run writes nothing');
  // a T3 action: a branch manager may not approve it
  const bm = await call('POST', `/ai/actions/${rec.id}/approve`, A.bmTok, { payloadHash: rec.payloadHash });
  assert.equal(bm.status, 403, JSON.stringify(bm.body));
  assert.equal((await call('POST', `/ai/actions/${rec.id}/approve`, A.adminTok, { payloadHash: 'b'.repeat(64) })).status, 409); // not the payload that was reviewed
  assert.equal((await call('POST', `/ai/actions/${rec.id}/approve`, A.adminTok, {})).status, 400);
  const first = await call('POST', `/ai/actions/${rec.id}/approve`, A.adminTok, { payloadHash: rec.payloadHash });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual([first.body.awaitingSecondApprover, first.body.token], [true, '']);
  assert.equal((await call('POST', `/ai/actions/${rec.id}/approve`, A.adminTok, { payloadHash: rec.payloadHash })).status, 409); // the same person twice
  const second = await call('POST', `/ai/actions/${rec.id}/approve`, A.admin2Tok, { payloadHash: rec.payloadHash });
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.ok(second.body.token.length > 20);
  // the token belongs to the second owner; the first cannot spend it; an unrelated route cannot run this kind
  assert.equal((await call('POST', `/ai/actions/${rec.id}/execute`, A.adminTok, { approvalToken: second.body.token }, key())).status, 409);
  assert.equal((await call('POST', `/ai/recommendations/${rec.id}/execute`, A.admin2Tok, { approvalToken: second.body.token }, key())).status, 409);
  assert.equal((await call('POST', `/ai/actions/${rec.id}/execute`, A.admin2Tok, { approvalToken: second.body.token })).status, 422); // no Idempotency-Key
  assert.equal(await count(`SELECT count(*)::int AS n FROM ai.approval WHERE tenant_id = $1`, [A.id]), 0);
  const k = key();
  const ex = await call('POST', `/ai/actions/${rec.id}/execute`, A.admin2Tok, { approvalToken: second.body.token }, k);
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  assert.equal(ex.body.status, 'OUTCOME_PENDING');
  const list = (
    await db.admin.query(`SELECT status, effective_from, published_at, code FROM catalogue.price_list WHERE tenant_id = $1 AND id = $2`, [
      A.id,
      ex.body.domainRef,
    ])
  ).rows[0];
  assert.deepEqual([list.status, list.effective_from, list.published_at], ['DRAFT', null, null]);
  const lines = (
    await db.admin.query(`SELECT sku_id::text, price::text FROM catalogue.price_list_item WHERE tenant_id = $1 AND list_id = $2`, [A.id, ex.body.domainRef])
  ).rows;
  assert.deepEqual(lines, [{ sku_id: A.priceSku, price: '285.7200' }]);
  const replay = await call('POST', `/ai/actions/${rec.id}/execute`, A.admin2Tok, { approvalToken: second.body.token }, k);
  assert.equal(replay.status, 200);
  assert.equal(replay.headers.get('Idempotent-Replay'), 'true');
  assert.equal(replay.body.domainRef, ex.body.domainRef);
  assert.equal((await call('POST', `/ai/actions/${rec.id}/execute`, A.admin2Tok, { approvalToken: second.body.token }, key())).status, 409); // a spent approval
  assert.equal(await count(`SELECT count(*)::int AS n FROM catalogue.price_list WHERE tenant_id = $1`, [A.id]), 1);
  assert.equal(
    await count(`SELECT count(*)::int AS n FROM catalogue.price_list WHERE tenant_id = $1 AND status <> 'DRAFT'`, [A.id]),
    0,
    'the AI published nothing',
  );
  // a person takes the draft on in the catalogue: it is an ordinary list there
  const view = await call('GET', `/price-lists/${ex.body.domainRef}`, A.adminTok);
  assert.equal(view.status, 200);
  assert.equal(view.body.status, 'DRAFT');
  // history of suggestions
  const h = await call('GET', `/ai/pricing/history?product=${A.priceSku}`, A.adminTok);
  assert.equal(h.status, 200);
  assert.deepEqual(
    [h.body.items.length, h.body.items[0].status, h.body.items[0].newPrice, h.body.items[0].draft],
    [1, 'OUTCOME_PENDING', '285.72', ex.body.domainRef],
  );
  // another franchise sees nothing of it
  assert.equal((await call('GET', `/ai/actions/${rec.id}`, B.adminTok)).status, 404);
  assert.equal((await call('POST', `/ai/actions/${rec.id}/approve`, B.adminTok, { payloadHash: rec.payloadHash })).status, 404);
  assert.equal((await call('GET', `/ai/pricing/history?product=${A.priceSku}`, B.adminTok)).body.items.length, 0);
  // the audit log names the action
  const audit = await call('GET', `/ai/audit?tool=catalogue.price_revision.draft`, A.adminTok);
  assert.equal(audit.status, 200);
  assert.equal(audit.body.items.length, 1);
});

test('expiry: the plan sizes the discount from the price and the cost, the proposal is T2, and approving and executing drafts a SPECIAL list that is not assigned or published', async () => {
  // no floor margin for this part
  const s = await call('GET', '/ai/settings', A.adminTok);
  assert.equal((await call('PUT', '/ai/settings', A.adminTok, { minMarginPct: null }, { ...key(), 'If-Match': String(s.body.version) })).status, 200);
  const plan = await call('GET', `/ai/stock/expiry-plan?branch=${A.branchId}&withinDays=60`, A.adminTok);
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  const it = plan.body.items.find((x: any) => x.skuId === A.expSku);
  assert.ok(it, JSON.stringify(plan.body.items));
  assert.deepEqual([it.action, it.currentPrice, it.marginPct, it.severity], ['DISCOUNT', '200.00', 50, 'LOW']);
  assert.ok(it.discountPct >= 10 && it.discountPct <= 25);
  assert.equal(it.discountedPrice, (200 * (1 - it.discountPct / 100)).toFixed(2));
  assert.ok(Number(it.discountedPrice) > 100, 'never below the cost of 100');
  assert.equal(it.transfer, null);
  // a keeper sees the batches but not the cost, so the discount stays capped and no proposal can be made
  const keeperPlan = await call('GET', `/ai/stock/expiry-plan?branch=${A.branchId}&withinDays=60`, A.keeperTok);
  assert.equal(keeperPlan.status, 200);
  assert.equal(keeperPlan.body.costKnown, false);
  assert.equal((await call('POST', '/ai/recommendations/expiry-discount', A.keeperTok, { batch: it.batchId, branch: A.branchId }, key())).status, 403);
  const c = await call('POST', '/ai/recommendations/expiry-discount', A.adminTok, { batch: it.batchId, branch: A.branchId }, key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const rec = c.body;
  assert.deepEqual([rec.kind, rec.tier, rec.payload.discountPct], ['expiry.discount', 'T2', it.discountPct]);
  assert.ok(Number(rec.payload.cost) === 100);
  assert.equal((await call('POST', '/ai/recommendations/expiry-discount', A.adminTok, { batch: it.batchId, branch: A.branchId }, key())).status, 409);
  const ap = await call('POST', `/ai/actions/${rec.id}/approve`, A.adminTok, { payloadHash: rec.payloadHash });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  assert.ok(ap.body.token);
  // the owning module's permission is needed too: a branch manager approves nothing here (and has no pricing.manage)
  assert.equal((await call('POST', `/ai/actions/${rec.id}/execute`, A.bmTok, { approvalToken: ap.body.token }, key())).status, 403);
  const ex = await call('POST', `/ai/actions/${rec.id}/execute`, A.adminTok, { approvalToken: ap.body.token }, key());
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  const list = (await db.admin.query(`SELECT status, kind, published_at FROM catalogue.price_list WHERE tenant_id = $1 AND id = $2`, [A.id, ex.body.domainRef]))
    .rows[0];
  assert.deepEqual([list.status, list.kind, list.published_at], ['DRAFT', 'SPECIAL', null]);
  assert.equal(
    await count(`SELECT count(*)::int AS n FROM catalogue.price_list_assignment WHERE tenant_id = $1 AND list_id = $2`, [A.id, ex.body.domainRef]),
    0,
    'assigned to nobody',
  );
  assert.equal((await call('GET', `/ai/actions/${rec.id}`, B.adminTok)).status, 404);
});

test('cross-branch: the plan costs each transfer with the franchise setting and says there is no distance data; a T2 proposal is approved by the designated approver only and drafts a transfer that moves nothing', async () => {
  const plan0 = await call('GET', `/ai/branches/transfer-plan?product=${A.xferSku}`, A.adminTok);
  assert.equal(plan0.status, 200, JSON.stringify(plan0.body));
  assert.equal(plan0.body.transfers.length, 1);
  const t0 = plan0.body.transfers[0];
  assert.deepEqual([t0.fromBranchId, t0.toBranchId, t0.quantity, t0.cost.state, t0.cost.total], [A.branchId, A.branchB, 28, 'NOT_SET', null]);
  assert.equal(plan0.body.distance, 'NOT_AVAILABLE');
  assert.match(plan0.body.note, /Other franchises are not compared/);
  const sv = await call('GET', '/ai/action-settings', A.adminTok);
  assert.equal(sv.status, 200);
  assert.equal(
    (await call('PUT', '/ai/action-settings', A.adminTok, { transferCostPerUnit: -3 }, { ...key(), 'If-Match': String(sv.body.version) })).status,
    400,
  );
  assert.equal(
    (await call('PUT', '/ai/action-settings', A.adminTok, { transferCostPerUnit: 1.5, reorderBudget: 5000 }, { ...key(), 'If-Match': String(sv.body.version) }))
      .status,
    200,
  );
  const plan = await call('GET', `/ai/branches/transfer-plan?product=${A.xferSku}`, A.adminTok);
  assert.deepEqual([plan.body.transfers[0].cost.state, plan.body.transfers[0].cost.total, plan.body.costPerUnit], ['OK', 42, 1.5]);
  assert.match(plan.body.transfers[0].cost.assumption, /no distance data/);
  const stockBefore = await count(`SELECT sum(on_hand)::int AS n FROM inventory.stock_balance WHERE tenant_id = $1 AND sku_id = $2`, [A.id, A.xferSku]);
  assert.equal(
    (await call('POST', '/ai/recommendations/transfer', A.adminTok, { product: A.xferSku, fromBranch: A.branchB, toBranch: A.branchId }, key())).status,
    409,
  ); // not what the comparison suggests
  const c = await call(
    'POST',
    '/ai/recommendations/transfer',
    A.adminTok,
    { product: A.xferSku, fromBranch: A.branchId, toBranch: A.branchB, quantity: 20 },
    key(),
  );
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const rec = c.body;
  assert.deepEqual([rec.kind, rec.tier, rec.payload.quantity, rec.payload.estCost], ['inventory.transfer', 'T2', '20', '30.00']);
  // the owner designates the branch manager for T2 at this branch: the owner no longer approves it
  assert.equal((await call('PUT', '/ai/approvers', A.adminTok, { branch: A.branchId, tier: 'T2', users: [uuidv7()] }, key())).status, 400); // not a user
  assert.equal((await call('PUT', '/ai/approvers', A.adminTok, { branch: A.branchId, tier: 'T3', users: [A.bmUser] }, key())).status, 400); // lacks the owner permission
  const des = await call('PUT', '/ai/approvers', A.adminTok, { branch: A.branchId, tier: 'T2', users: [A.bmUser] }, key());
  assert.equal(des.status, 200, JSON.stringify(des.body));
  assert.deepEqual(des.body.T2, [A.bmUser]);
  assert.equal((await call('GET', '/ai/approvers', A.adminTok)).body.items[0].T2[0], A.bmUser);
  const denied = await call('POST', `/ai/actions/${rec.id}/approve`, A.adminTok, { payloadHash: rec.payloadHash });
  assert.equal(denied.status, 403, JSON.stringify(denied.body));
  const who = await call('GET', `/ai/actions/${rec.id}`, A.adminTok);
  assert.deepEqual([who.body.approval.youMayApprove, who.body.approval.designatedApprovers], [false, [A.bmUser]]);
  const ap = await call('POST', `/ai/actions/${rec.id}/approve`, A.bmTok, { payloadHash: rec.payloadHash });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  // the draft needs inventory.transfer, which a branch manager does not hold: nothing is created
  assert.equal((await call('POST', `/ai/actions/${rec.id}/execute`, A.bmTok, { approvalToken: ap.body.token }, key())).status, 403);
  // the owner designates himself instead and approves; a policy then asks for a second person above 10 units
  assert.equal((await call('PUT', '/ai/approvers', A.adminTok, { branch: A.branchId, tier: 'T2', users: [A.adminUser] }, key())).status, 200);
  const pol = await call('PUT', '/ai/policies/inventory.transfer.draft', A.adminTok, { secondApproverAbove: 10 }, { ...key(), 'If-Match': '1' });
  assert.equal(pol.status, 200, JSON.stringify(pol.body));
  assert.deepEqual([pol.body.secondApproverAbove, pol.body.requireSecondApprover], [10, false]);
  assert.equal(
    (await call('PUT', '/ai/policies/inventory.transfer.draft', A.adminTok, { requireSecondApprover: 'sometimes' }, { ...key(), 'If-Match': '2' })).status,
    400,
  );
  const need = await call('GET', `/ai/actions/${rec.id}`, A.adminTok);
  assert.equal(need.body.approval.needsSecondApprover, true);
  const a1 = await call('POST', `/ai/actions/${rec.id}/approve`, A.adminTok, { payloadHash: rec.payloadHash });
  assert.equal(a1.body.awaitingSecondApprover, true, JSON.stringify(a1.body));
  // the second person must be designated too: admin2 is not, so a designated pair is set
  assert.equal((await call('POST', `/ai/actions/${rec.id}/approve`, A.admin2Tok, { payloadHash: rec.payloadHash })).status, 403);
  const admin2User = (await db.admin.query(`SELECT id::text FROM identity.user_account WHERE tenant_id = $1 AND username = 'owner2'`, [A.id])).rows[0]
    .id as string;
  assert.equal((await call('PUT', '/ai/approvers', A.adminTok, { branch: A.branchId, tier: 'T2', users: [A.adminUser, admin2User] }, key())).status, 200);
  const a2 = await call('POST', `/ai/actions/${rec.id}/approve`, A.admin2Tok, { payloadHash: rec.payloadHash });
  assert.equal(a2.status, 200, JSON.stringify(a2.body));
  assert.ok(a2.body.token);
  const dry = await call('POST', `/ai/actions/${rec.id}/dry-run`, A.admin2Tok);
  assert.equal(dry.body.allPass, true, JSON.stringify(dry.body.checks));
  const ex = await call('POST', `/ai/actions/${rec.id}/execute`, A.admin2Tok, { approvalToken: a2.body.token }, key());
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  const t = (
    await db.admin.query(
      `SELECT status, from_branch_id::text, to_branch_id::text, dispatched_at, remarks FROM inventory.branch_transfer WHERE tenant_id = $1 AND id = $2`,
      [A.id, ex.body.domainRef],
    )
  ).rows[0];
  assert.deepEqual([t.status, t.from_branch_id, t.to_branch_id, t.dispatched_at], ['DRAFT', A.branchId, A.branchB, null]);
  assert.match(t.remarks, /\[AI:/);
  assert.equal(
    await count(`SELECT sum(on_hand)::int AS n FROM inventory.stock_balance WHERE tenant_id = $1 AND sku_id = $2`, [A.id, A.xferSku]),
    stockBefore,
    'no stock moved',
  );
  const viaApi = await call('GET', `/inventory/branch-transfers/${ex.body.domainRef}`, A.adminTok);
  assert.equal(viaApi.status, 200);
  assert.equal(viaApi.body.status, 'DRAFT');
  // the other franchise sees no transfer, no approvers and no settings of this one
  assert.equal((await call('GET', `/inventory/branch-transfers/${ex.body.domainRef}`, B.adminTok)).status, 404);
  assert.deepEqual((await call('GET', '/ai/approvers', B.adminTok)).body.items, []);
  assert.equal((await call('GET', '/ai/action-settings', B.adminTok)).body.transferCostPerUnit, null);
});

test('reorder basket over HTTP: the plan names the supplier, the shelf life and the budget; proposing stores only funded lines; the shortfall is shown', async () => {
  // a product that runs out at branch A: 3 a day for 26 weeks, 5 left
  const p = await call(
    'POST',
    '/products',
    A.adminTok,
    {
      name: 'Fast Seller',
      categoryId: ((await call('GET', '/product-categories', A.adminTok)).body.items as any[]).find((c) => c.name === 'Straight').id,
      baseUomId: ((await call('GET', '/uoms', A.adminTok)).body.items as any[]).find((u) => u.code === 'KG').id,
      mrp: '90',
      sellingPrice: '80',
    },
    key(),
  );
  assert.equal(p.status, 201, JSON.stringify(p.body));
  const sku = p.body.id as string;
  assert.equal(
    (
      await call(
        'POST',
        '/inventory/opening',
        A.adminTok,
        {
          warehouseId: A.warehouseId,
          asOnDate: '2026-06-01',
          reason: 'test seed',
          lines: [{ skuId: sku, batchNo: 'FS-1', expiryDate: '2028-01-31', qty: '5', unitCost: '40' }],
        },
        key(),
      )
    ).status,
    201,
  );
  const batch = (await db.admin.query(`SELECT id::text FROM inventory.batch WHERE tenant_id = $1 AND sku_id = $2`, [A.id, sku])).rows[0].id as string;
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -3, 40, 'sale', (now() AT TIME ZONE 'Asia/Kolkata')::date - i FROM generate_series(0, 181) i`,
    [A.id, A.warehouseId, sku, batch],
  );
  const sup = uuidv7();
  await db.admin.query(
    `INSERT INTO procurement.supplier (tenant_id, id, code, name, name_norm, state_code) VALUES ($1, $2, 'SUP-00077', 'Kisan Agro', 'kisanagro', '27')`,
    [A.id, sup],
  );
  const po = uuidv7();
  await db.admin.query(
    `INSERT INTO procurement.purchase_order (tenant_id, id, root_id, branch_id, supplier_id, warehouse_id, order_date, status, intra_state, created_by) VALUES ($1, $2, $2, $3, $4, $5, (now() AT TIME ZONE 'Asia/Kolkata')::date - 40, 'RECEIVED', true, $6)`,
    [A.id, po, A.branchId, sup, A.warehouseId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO procurement.purchase_order_line (tenant_id, id, po_id, line_no, sku_id, qty, rate, net_unit_cost, taxable, line_total) VALUES ($1, $2, $3, 1, $4, 10, 40, 40, 400, 400)`,
    [A.id, uuidv7(), po, sku],
  );
  const g = uuidv7();
  await db.admin.query(
    `INSERT INTO procurement.grn (tenant_id, id, number, po_id, supplier_id, branch_id, warehouse_id, receipt_date, status, created_by) VALUES ($1, $2, 'GRN-77', $3, $4, $5, $6, (now() AT TIME ZONE 'Asia/Kolkata')::date - 15, 'RECEIVED', $7)`,
    [A.id, g, po, sup, A.branchId, A.warehouseId, uuidv7()],
  );
  // the designations of the transfer test are lifted again: this branch keeps the permission rule
  assert.equal((await call('PUT', '/ai/approvers', A.adminTok, { branch: A.branchId, tier: 'T2', users: [] }, key())).status, 200);
  assert.equal((await call('GET', `/ai/reorder/basket?branch=${A.branchId}`, A.cashierTok)).status, 403);
  const plan = await call('GET', `/ai/reorder/basket?branch=${A.branchId}`, A.bmTok);
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  const line = plan.body.lines.find((l: any) => l.skuId === sku);
  assert.ok(line, JSON.stringify(plan.body.lines));
  assert.equal(line.supplier.chosen.supplierName, 'Kisan Agro');
  assert.equal(line.unitCost, 40);
  assert.equal(line.supplier.chosen.observedLeadDays, 25);
  assert.equal(line.shelf.state, 'UNKNOWN');
  assert.equal(plan.body.basket.budget, 5000);
  // 5000 is a generous budget: the line is funded in full
  assert.equal(line.status, 'FUNDED');
  // a tight one trims it and shows the shortfall
  const sv = await call('GET', '/ai/action-settings', A.adminTok);
  assert.equal((await call('PUT', '/ai/action-settings', A.adminTok, { reorderBudget: 800 }, { ...key(), 'If-Match': String(sv.body.version) })).status, 200);
  const tight = await call('GET', `/ai/reorder/basket?branch=${A.branchId}`, A.bmTok);
  const tl = tight.body.lines.find((l: any) => l.skuId === sku);
  assert.deepEqual([tl.status, tl.fundedQty], ['TRIMMED', 20]);
  assert.ok(tight.body.basket.shortfallValue > 0);
  assert.match(tight.body.basket.note, /left out/);
  const prop = await call('POST', '/ai/reorder/basket', A.bmTok, { branch: A.branchId }, key());
  assert.equal(prop.status, 200, JSON.stringify(prop.body));
  assert.equal(prop.body.created.length, 1);
  const rec = (await call('GET', `/ai/recommendations/${prop.body.created[0]}`, A.bmTok)).body;
  assert.deepEqual([rec.kind, rec.tier, rec.payload.quantity, rec.payload.supplierId], ['inventory.reorder', 'T2', '20', sup]);
  assert.equal(await count(`SELECT count(*)::int AS n FROM procurement.requisition WHERE tenant_id = $1`, [A.id]), 0, 'proposing orders nothing');
  // approving and executing through the same registry creates only a requisition DRAFT that names the chosen supplier
  const ap = await call('POST', `/ai/actions/${rec.id}/approve`, A.bmTok, { payloadHash: rec.payloadHash });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  const ex = await call('POST', `/ai/actions/${rec.id}/execute`, A.bmTok, { approvalToken: ap.body.token }, key());
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  const rq = (
    await db.admin.query(
      `SELECT r.status, l.preferred_supplier_id::text AS sup FROM procurement.requisition r JOIN procurement.requisition_line l ON l.requisition_id = r.id WHERE r.id = $1`,
      [ex.body.domainRef],
    )
  ).rows[0];
  assert.deepEqual([rq.status, rq.sup], ['DRAFT', sup]);
  // another franchise sees none of it
  const foreign = await call('GET', `/ai/reorder/basket?branch=${A.branchId}`, B.bmTok);
  assert.deepEqual([foreign.status, foreign.body.lines.length], [200, 0], 'a branch of another franchise has no products');
  assert.deepEqual(((await call('GET', '/ai/recommendations', B.adminTok)).body.items as any[]).length, 0);
});

test('the kill switch stops proposals, approval and execution of the new actions', async () => {
  const s = await call('GET', '/ai/settings', B.adminTok);
  const off = await call('PUT', '/ai/settings', B.adminTok, { enabled: false }, { ...key(), 'If-Match': String(s.body.version) });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal((await call('GET', `/ai/pricing/categories?product=${B.priceSku}&branch=${B.branchId}`, B.adminTok)).status, 503);
  assert.equal((await call('POST', '/ai/recommendations/price-revision', B.adminTok, { product: B.priceSku, branch: B.branchId }, key())).status, 503);
  assert.equal((await call('GET', `/ai/stock/expiry-plan?branch=${B.branchId}`, B.adminTok)).status, 503);
  assert.equal((await call('GET', `/ai/branches/transfer-plan?product=${B.xferSku}`, B.adminTok)).status, 503);
  assert.equal((await call('GET', `/ai/reorder/basket?branch=${B.branchId}`, B.adminTok)).status, 503);
  assert.equal((await call('POST', `/ai/actions/${uuidv7()}/dry-run`, B.adminTok)).status, 503);
  assert.equal(await count(`SELECT count(*)::int AS n FROM ai.recommendation WHERE tenant_id = $1`, [B.id]), 0);
  // franchise A is not affected
  assert.equal((await call('GET', `/ai/stock/expiry-plan?branch=${A.branchId}`, A.adminTok)).status, 200);
});
