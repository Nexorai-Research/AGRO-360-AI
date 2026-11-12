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
import { NO_ACCESS, NO_LIMITS, approveOrder, createBill, createGrn, createOrder, createSupplier, postBill, receiveGrn, submitOrder } from '#procurement';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// UC-263 / UC-267 / UC-269 over the real app: the AI proposes a purchase return, an accounting entry and a customer message; people approve the exact payload; executing leaves only DRAFTS in the
// module that owns them (M06, M10, M14). Nothing moves, nothing is posted, nothing is queued until a person does it there.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SECRET = 'api-drafts-secret-'.padEnd(40, 'x');

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  adminTok: string;
  admin2Tok: string;
  cashierTok: string;
  branchId: string;
  warehouseId: string;
  skuId: string;
  batchNo: string;
  billId: string;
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
const count = async (sql: string, v: unknown[]): Promise<number> => Number((await db.admin.query(sql, v)).rows[0].n);

async function franchise(withBill: boolean): Promise<F> {
  const plan = await publishedPlan(db, `AID${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner).register(catalogueProvisioner).register(financeProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const branchId = (await db.admin.query(`SELECT id::text FROM org.branch WHERE tenant_id = $1 ORDER BY seq LIMIT 1`, [id])).rows[0].id as string;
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
  const cashier = await mk('cash1', '9000000002', 'cashier');
  const adminTok = await token({ tid: id, roles: ['franchise_admin'] }, admin.sub);
  const warehouseId = (await db.admin.query(`SELECT id::text FROM org.warehouse WHERE tenant_id = $1 AND branch_id = $2 ORDER BY code LIMIT 1`, [id, branchId]))
    .rows[0].id as string;
  const f: F = {
    id,
    adminTok,
    admin2Tok: await token({ tid: id, roles: ['franchise_admin'] }, admin2.sub),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, cashier.sub),
    branchId,
    warehouseId,
    skuId: '',
    batchNo: 'RB-1',
    billId: '',
  };
  if (!withBill) return f;
  // a product bought on a POSTED bill: 300 units that expire in 90 days and sell one a day, so most of the batch is at risk with more than 60 days left (return or transfer)
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [id]);
  const cats = (await call('GET', '/product-categories', adminTok)).body.items as { id: string; name: string }[];
  const uoms = (await call('GET', '/uoms', adminTok)).body.items as { id: string; code: string }[];
  const p = await call(
    'POST',
    '/products',
    adminTok,
    {
      name: 'Return Product',
      categoryId: cats.find((c) => c.name === 'Straight')!.id,
      baseUomId: uoms.find((u) => u.code === 'KG')!.id,
      mrp: '250',
      sellingPrice: '200',
    },
    key(),
  );
  assert.equal(p.status, 201, JSON.stringify(p.body));
  f.skuId = p.body.id as string;
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST5', 'GST 5%', 'GST', 5, '2020-01-01')`,
    [id, uuidv7()],
  );
  await db.admin.query(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2020-01-01', 'GST5')`, [
    id,
    uuidv7(),
    f.skuId,
  ]);
  const as = (actorId: string) => ({ ...ctx, actorId });
  const officer = uuidv7();
  const approver = uuidv7();
  const accountant = uuidv7();
  const sup = await withTenant(db.app, as(officer), (tx) =>
    createSupplier(tx, { name: 'Coromandel Agro Pvt Ltd', gstin: '27AAACC1234F1Z8', stateCode: '27', creditDays: 30 }),
  );
  const po = await withTenant(db.app, as(officer), (tx) =>
    createOrder(tx, { branchId, supplierId: sup.id, warehouseId, orderDate: '2026-06-01', lines: [{ skuId: f.skuId, qty: '300', rate: '100' }] }),
  );
  await withTenant(db.app, as(officer), (tx) => submitOrder(tx, NO_LIMITS, po.id, undefined));
  const ap = await withTenant(db.app, as(approver), (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po.id, {}, undefined));
  const g = await withTenant(db.app, as(officer), (tx) =>
    createGrn(tx, {
      poId: ap.id,
      receiptDate: '2026-06-10',
      lines: [{ poLineId: ap.lines[0]!.id, receivedQty: '300', batchNo: f.batchNo, mfgDate: '2026-06-01', expiryDate: iso(90) }],
    }),
  );
  const rg = await withTenant(db.app, as(officer), (tx) => receiveGrn(tx, g.id));
  const b = await withTenant(db.app, as(officer), (tx) =>
    createBill(tx, {
      supplierId: sup.id,
      branchId,
      supplierInvoiceNo: 'AI-RET-1',
      invoiceDate: '2026-06-12',
      lines: [{ grnLineId: rg.lines[0]!.id, qty: '300', rate: '100' }],
    }),
  );
  const pb = await withTenant(db.app, as(accountant), (tx) => postBill(tx, b.id));
  f.billId = pb.id;
  const batch = (await db.admin.query(`SELECT id::text FROM inventory.batch WHERE tenant_id = $1 AND sku_id = $2`, [id, f.skuId])).rows[0].id as string;
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -1, 100, 'sale', (now() AT TIME ZONE 'Asia/Kolkata')::date - i FROM generate_series(0, 89) i`,
    [id, warehouseId, f.skuId, batch],
  );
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
    aiSecret: SECRET,
    assistant: { provider: 'api', apiKey: 'test-key', model: 'test-model', baseUrl: 'http://127.0.0.1:9', cliPath: '' },
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  A = await franchise(true);
  B = await franchise(false);
});
after(async () => {
  await app.close();
  await db.drop();
});

/** Approve (one or two people as the action needs) and execute; returns the execute answer. */
async function approveAndExecute(f: F, rec: { id: string; payloadHash: string }, second = false) {
  const first = await call('POST', `/ai/actions/${rec.id}/approve`, f.adminTok, { payloadHash: rec.payloadHash });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  let tok = first.body.token as string;
  let executor = f.adminTok;
  if (second) {
    assert.equal(first.body.awaitingSecondApprover, true);
    const s = await call('POST', `/ai/actions/${rec.id}/approve`, f.admin2Tok, { payloadHash: rec.payloadHash });
    assert.equal(s.status, 200, JSON.stringify(s.body));
    tok = s.body.token;
    executor = f.admin2Tok;
  }
  return call('POST', `/ai/actions/${rec.id}/execute`, executor, { approvalToken: tok }, key());
}

test('expiry return: the plan offers a purchase-return DRAFT against the bill, the AI drafts it after approval, nothing moves until a person posts it in procurement (UC-263, UC-269)', async () => {
  const plan = await call('GET', `/ai/stock/expiry-plan?branch=${A.branchId}&withinDays=120`, A.adminTok);
  assert.equal(plan.status, 200, JSON.stringify(plan.body));
  const it = plan.body.items.find((x: any) => x.skuId === A.skuId);
  assert.ok(it, JSON.stringify(plan.body.items));
  assert.equal(it.action, 'RETURN_OR_TRANSFER');
  assert.ok(it.purchaseReturn, 'a return draft is offered: ' + it.returnNote);
  assert.equal(it.purchaseReturn.billId, A.billId);
  assert.match(it.returnNote, /DRAFT/);
  // permissions: a cashier sees no plan and cannot propose; another franchise has nothing at risk
  assert.equal((await call('POST', '/ai/recommendations/expiry-return', A.cashierTok, { batch: it.batchId, branch: A.branchId }, key())).status, 403);
  assert.equal((await call('POST', '/ai/recommendations/expiry-return', B.adminTok, { batch: it.batchId, branch: B.branchId }, key())).status, 404);
  const c = await call('POST', '/ai/recommendations/expiry-return', A.adminTok, { batch: it.batchId, branch: A.branchId }, key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const rec = c.body;
  assert.deepEqual([rec.kind, rec.tier, rec.payload.billId, rec.payload.reason], ['procurement.return', 'T2', A.billId, 'NEAR_EXPIRY_AGREEMENT']);
  assert.equal((await call('POST', '/ai/recommendations/expiry-return', A.adminTok, { batch: it.batchId, branch: A.branchId }, key())).status, 409); // one open proposal
  const dry = await call('POST', `/ai/actions/${rec.id}/dry-run`, A.adminTok);
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.equal(dry.body.allPass, true, JSON.stringify(dry.body.checks));
  assert.equal(dry.body.writes, 'NONE');
  const stock0 = Number(
    (await db.admin.query(`SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE tenant_id = $1 AND sku_id = $2`, [A.id, A.skuId]))
      .rows[0].n,
  );
  const ex = await approveAndExecute(A, rec);
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  assert.match(ex.body.draftIn, /purchase return DRAFT/);
  const draft = (
    await db.admin.query(
      `SELECT status, source, source_ref, bill_id::text, return_id FROM procurement.purchase_return_draft WHERE tenant_id = $1 AND id = $2`,
      [A.id, ex.body.domainRef],
    )
  ).rows[0];
  assert.deepEqual([draft.status, draft.source, draft.source_ref, draft.bill_id, draft.return_id], ['DRAFT', 'AI', rec.id, A.billId, null]);
  assert.equal(await count(`SELECT count(*)::int AS n FROM procurement.purchase_return WHERE tenant_id = $1`, [A.id]), 0, 'no return, no debit note');
  assert.equal(
    Number(
      (await db.admin.query(`SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance WHERE tenant_id = $1 AND sku_id = $2`, [A.id, A.skuId]))
        .rows[0].n,
    ),
    stock0,
    'the AI moved no stock',
  );
  // a person sees the draft in procurement and posts it: only now the stock leaves and the debit note exists
  const view = await call('GET', `/procurement/purchase-return-drafts/${ex.body.domainRef}`, A.adminTok);
  assert.equal(view.status, 200, JSON.stringify(view.body));
  assert.deepEqual([view.body.status, view.body.source, view.body.lines.length], ['DRAFT', 'AI', 1]);
  assert.equal((await call('GET', `/procurement/purchase-return-drafts/${ex.body.domainRef}`, B.adminTok)).status, 404);
  assert.equal((await call('GET', '/procurement/purchase-return-drafts?status=DRAFT', A.adminTok)).body.items.length, 1);
  assert.equal((await call('POST', `/procurement/purchase-return-drafts/${ex.body.domainRef}/post`, A.cashierTok, {}, key())).status, 403);
  const posted = await call('POST', `/procurement/purchase-return-drafts/${ex.body.domainRef}/post`, A.adminTok, {}, key());
  assert.equal(posted.status, 200, JSON.stringify(posted.body));
  assert.equal(posted.body.draft.status, 'POSTED');
  assert.equal(await count(`SELECT count(*)::int AS n FROM procurement.purchase_return WHERE tenant_id = $1`, [A.id]), 1);
  // a second draft for the same quantity is impossible once the return is posted: what is open shrank
  assert.equal((await call('POST', `/procurement/purchase-return-drafts/${ex.body.domainRef}/post`, A.adminTok, {}, key())).status, 409);
});

test('accounting entry: a person gives the accounts and the amount, the AI adds approval and audit, executing leaves a journal voucher DRAFT and posts nothing (UC-269)', async () => {
  const entry = (over: Record<string, unknown> = {}) => ({
    branch: A.branchId,
    debitAccount: '5040',
    creditAccount: '2100',
    amount: '500.00',
    narration: 'Reclassify a price difference',
    reason: 'The supplier confirmed the rate was 5 lower',
    ...over,
  });
  assert.equal((await call('POST', '/ai/recommendations/accounting-entry', A.cashierTok, entry(), key())).status, 403);
  assert.equal((await call('POST', '/ai/recommendations/accounting-entry', A.adminTok, entry({ debitAccount: '9999' }), key())).status, 400); // not in the chart
  assert.equal((await call('POST', '/ai/recommendations/accounting-entry', A.adminTok, entry({ creditAccount: '5040' }), key())).status >= 400, true); // same account
  assert.equal((await call('POST', '/ai/recommendations/accounting-entry', A.adminTok, entry({ amount: '-5' }), key())).status >= 400, true);
  const c = await call('POST', '/ai/recommendations/accounting-entry', A.adminTok, entry(), key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.deepEqual([c.body.kind, c.body.tier], ['finance.voucher', 'T2']);
  assert.match(JSON.stringify(c.body.evidence), /does not decide what to book/);
  const journals0 = await count(`SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1`, [A.id]);
  const ex = await approveAndExecute(A, c.body);
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  const v = (
    await db.admin.query(`SELECT status, kind, total::text, narration FROM finance.voucher WHERE tenant_id = $1 AND id = $2`, [A.id, ex.body.domainRef])
  ).rows[0];
  assert.deepEqual([v.status, v.kind, v.total], ['DRAFT', 'JOURNAL', '500.0000']);
  assert.match(v.narration, /AI recommendation/);
  assert.equal(await count(`SELECT count(*)::int AS n FROM finance.journal WHERE tenant_id = $1`, [A.id]), journals0, 'nothing reached the books');
  assert.equal((await call('GET', `/finance/vouchers/${ex.body.domainRef}`, A.adminTok)).body.status, 'DRAFT');
  // a large entry is T3: two different owners approve it
  const big = await call('POST', '/ai/recommendations/accounting-entry', A.adminTok, entry({ amount: '250000', narration: 'A large accrual' }), key());
  assert.equal(big.status, 201, JSON.stringify(big.body));
  assert.deepEqual([big.body.tier, big.body.payload.amount], ['T3', '250000']);
  const ex2 = await approveAndExecute(A, big.body, true);
  assert.equal(ex2.status, 200, JSON.stringify(ex2.body));
  assert.equal(await count(`SELECT count(*)::int AS n FROM finance.voucher WHERE tenant_id = $1 AND status = 'DRAFT'`, [A.id]), 2);
  // another franchise cannot see or approve it
  assert.equal((await call('GET', `/ai/actions/${big.body.id}`, B.adminTok)).status, 404);
});

test('message: only an approved campaign draft becomes a message proposal; executing leaves a message DRAFT, a different person queues it and consent is checked then (UC-267, UC-269)', async () => {
  const cust = async (name: string, mobile: string) => (await call('POST', '/customers', A.adminTok, { name, mobile }, key())).body.id as string;
  await db.admin.query(
    `INSERT INTO customer.consent_purpose (tenant_id, code, name) VALUES ($1, 'PROMOTIONAL', 'Promotional messages') ON CONFLICT DO NOTHING`,
    [A.id],
  );
  const c1 = await cust('Ramesh Patil', '9876543210');
  const c2 = await cust('Suresh Jadhav', '9876543211');
  const camp = uuidv7();
  const adminUser = (await db.admin.query(`SELECT id::text FROM identity.user_account WHERE tenant_id = $1 AND username = 'owner1'`, [A.id])).rows[0]
    .id as string;
  const other = uuidv7();
  await db.admin.query(
    `INSERT INTO ai.campaign_draft (tenant_id, id, name, channel, status, criteria, audience, audience_size, excluded, approved_ids, created_by, decided_by, decided_at, note)
     VALUES ($1, $2, 'Win back', 'SMS', 'APPROVED', '{}'::jsonb, '[]'::jsonb, 2, '{}'::jsonb, $3::jsonb, $4, $5, now(), 'ok')`,
    [A.id, camp, JSON.stringify([c1, c2]), adminUser, other],
  );
  const open = uuidv7();
  await db.admin.query(
    `INSERT INTO ai.campaign_draft (tenant_id, id, name, channel, status, criteria, audience, audience_size, excluded, created_by) VALUES ($1, $2, 'Still draft', 'SMS', 'DRAFT', '{}'::jsonb, '[]'::jsonb, 0, '{}'::jsonb, $3)`,
    [A.id, open, adminUser],
  );
  assert.equal((await call('POST', '/ai/recommendations/campaign-message', A.cashierTok, { campaignDraft: camp, branch: A.branchId }, key())).status, 403);
  assert.equal((await call('POST', '/ai/recommendations/campaign-message', A.adminTok, { campaignDraft: open, branch: A.branchId }, key())).status, 409); // not approved
  const c = await call(
    'POST',
    '/ai/recommendations/campaign-message',
    A.adminTok,
    { campaignDraft: camp, branch: A.branchId, body: 'Namaste, visit us for your Rabi seeds. Reply STOP to stop.' },
    key(),
  );
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.deepEqual([c.body.kind, c.body.tier, c.body.payload.customerIds.length, c.body.payload.purpose], ['comms.message', 'T2', 2, 'PROMOTIONAL']);
  const ex = await approveAndExecute(A, c.body);
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  assert.match(ex.body.draftIn, /message DRAFT/);
  assert.equal(await count(`SELECT count(*)::int AS n FROM comms.message WHERE tenant_id = $1`, [A.id]), 0, 'making the draft queued nothing');
  const d = await call('GET', `/crm/comms/drafts/${ex.body.domainRef}`, A.adminTok);
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.deepEqual([d.body.status, d.body.source, d.body.audienceSize], ['DRAFT', 'AI', 2]);
  assert.equal((await call('GET', `/crm/comms/drafts/${ex.body.domainRef}`, B.adminTok)).status, 404);
  // the author cannot queue it; a different owner can; there is no consent on record, so every message is suppressed and counted
  assert.equal((await call('POST', `/crm/comms/drafts/${ex.body.domainRef}/queue`, A.adminTok, undefined, key())).status, 403);
  const q = await call('POST', `/crm/comms/drafts/${ex.body.domainRef}/queue`, A.admin2Tok, undefined, key());
  assert.equal(q.status, 200, JSON.stringify(q.body));
  assert.equal(q.body.status, 'QUEUED');
  assert.deepEqual([q.body.result.queued, q.body.result.suppressed], [0, 2]);
  assert.equal(q.body.result.reasons.NO_CONSENT, 2);
  assert.equal(await count(`SELECT count(*)::int AS n FROM comms.message WHERE tenant_id = $1 AND status = 'QUEUED'`, [A.id]), 0, 'no consent, nothing queued');
  assert.equal((await call('POST', `/crm/comms/drafts/${ex.body.domainRef}/discard`, A.admin2Tok, { reason: 'too late' }, key())).status, 409);
});
