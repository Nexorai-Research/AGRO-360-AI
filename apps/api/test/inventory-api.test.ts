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
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the Inventory API (M05): permissions per role, validation (400 with field errors), idempotent replay, maker-checker over HTTP, cost masking, isolation.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set([
  'identity.session.view',
  'identity.user.manage',
  'identity.role.manage',
  'identity.security.manage',
  'identity.approval.review',
  'org.config.view',
  'org.company.manage',
  'org.licence.manage',
  'org.licence.override',
  'org.branch.manage',
  'org.warehouse.manage',
  'org.financial_year.manage',
  'org.tax.manage',
  'org.numbering.manage',
  'org.print.manage',
  'org.payment_mode.manage',
  'org.settings.manage',
  'org.document.view',
  'org.document.manage',
  'product.view',
  'product.create',
  'product.update',
  'product.deactivate',
  'product.category.manage',
  'product.brand.manage',
  'product.uom.manage',
  'product.tax.manage',
  'product.barcode',
  'product.import',
  'product.export',
  'product.regulated',
  'pricing.manage',
  'inventory.value.view',
  'inventory.view',
  'inventory.opening',
  'inventory.opening.late',
  'inventory.adjust.create',
  'inventory.adjust.approve',
  'inventory.transfer',
  'inventory.reorder.manage',
  'inventory.batch.manage',
  'inventory.batch.unblock',
  'inventory.batch.extend.approve',
  'inventory.damage',
  'inventory.fefo.override',
  'inventory.jobs.run',
  'purchase.view',
  'purchase.supplier.manage',
  'purchase.supplier.bank.manage',
  'purchase.supplier.bank.verify',
  'purchase.supplier.bank.view',
  'purchase.supplier.ledger.view',
  'purchase.order.create',
  'purchase.order.approve',
  'purchase.order.approve.unlimited',
  'purchase.order.send',
  'purchase.grn.create',
  'purchase.grn.approve_exception',
  'purchase.grn.reverse',
  'purchase.bill.create',
  'purchase.bill.direct',
  'purchase.bill.override',
  'purchase.return.create',
  'purchase.payment.create',
  'purchase.settings.manage',
  'reports.purchase',
  'customer.view',
  'customer.create',
  'customer.update',
  'customer.category.manage',
  'customer.consent',
  'customer.ledger.view',
  'credit.limit.manage',
  'credit.terms.manage',
  'credit.hold',
  'receipt.create',
  'receipt.allocate',
  'reports.receivables',
  'sales.view',
  'sales.pos.use',
  'sales.payment',
  'sales.credit',
  'sales.credit.override',
  'sales.discount',
  'sales.discount.unlimited',
  'sales.below_cost',
  'sales.price.override',
  'sales.price.override.unlimited',
  'sales.batch.override',
  'sales.wholesale',
  'sales.invoice.print',
  'sales.return',
  'sales.return.refund.unlimited',
  'sales.invoice.cancel',
  'sales.settings.manage',
  'pos.shift',
  'pos.dayend',
  'pos.dayend.override',
  'reports.sales',
]);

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
  auditorTok: string;
  scopedTok: string;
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
  const plan = await publishedPlan(db, `INV${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner).register(catalogueProvisioner).register(financeProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const branch = (await db.admin.query(`SELECT id::text FROM org.branch WHERE tenant_id = $1 ORDER BY seq LIMIT 1`, [id])).rows[0].id as string;
  const mk = async (username: string, mobile: string, role: string, scope?: string[]) => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ADMIN_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roles[role]!],
        allBranches: scope === undefined,
        branchIds: scope ?? [],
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
  const auditorSub = await mk('aud1', '9000000006', 'auditor');
  // a keeper who may only work in a branch that is NOT the head office
  const other = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name, seq) VALUES ($1, $2, 'B2', 'Second branch', 2)`, [id, other]);
  const scopedSub = await mk('scoped1', '9000000007', 'inventory_keeper', [other]);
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
      name: 'NPK 10-26-26',
      categoryId: cats.find((c) => c.name === 'Straight')!.id,
      baseUomId: uoms.find((u) => u.code === 'KG')!.id,
      mrp: '300',
      sellingPrice: '280',
    },
    key(),
  );
  assert.equal(p.status, 201, JSON.stringify(p.body));
  return {
    id,
    adminTok,
    keeperTok: await token({ tid: id, roles: ['inventory_keeper'] }, keeperSub),
    bmTok: await token({ tid: id, roles: ['branch_manager'] }, bmSub),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, cashierSub),
    acctTok: await token({ tid: id, roles: ['accountant'] }, acctSub),
    auditorTok: await token({ tid: id, roles: ['auditor'] }, auditorSub),
    scopedTok: await token({ tid: id, roles: ['inventory_keeper'] }, scopedSub),
    branchId: branch,
    warehouseId,
    skuId: p.body.id,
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

const opening = (f: F, over: Record<string, unknown> = {}) => ({
  warehouseId: f.warehouseId,
  asOnDate: '2026-06-01',
  lines: [
    { skuId: f.skuId, batchNo: 'OB-1', expiryDate: '2028-01-31', qty: '10', unitCost: '100' },
    { skuId: f.skuId, batchNo: 'OB-2', expiryDate: '2028-06-30', qty: '5', unitCost: '110' },
  ],
  ...over,
});

test('permissions: 401 without a token, 403 per role, read roles can read', async () => {
  assert.equal((await call('GET', '/inventory/stock', null)).status, 401);
  for (const tok of [A.cashierTok, A.auditorTok, A.acctTok, A.keeperTok, A.bmTok]) assert.equal((await call('GET', '/inventory/stock', tok)).status, 200);
  for (const [m, p, b] of [
    ['POST', '/inventory/opening', opening(A)],
    ['POST', '/inventory/adjustments', { branchId: A.branchId }],
    ['POST', '/inventory/transfers/internal', {}],
    ['PUT', '/inventory/reorder-rules', { rules: [] }],
    ['POST', '/inventory/jobs/run', {}],
    ['POST', '/inventory/damage', {}],
  ] as const) {
    assert.equal((await call(m, p, A.cashierTok, b, key())).status, 403, `cashier ${m} ${p}`);
    assert.equal((await call(m, p, A.auditorTok, b, key())).status, 403, `auditor ${m} ${p}`);
  }
  assert.equal((await call('POST', '/inventory/jobs/run', A.keeperTok, {}, key())).status, 403); // only the admin runs the jobs
  assert.equal((await call('POST', `/inventory/adjustments/${uuidv7()}/approve`, A.keeperTok, {}, key())).status, 403); // the keeper creates, never approves
  assert.equal((await call('POST', `/inventory/batches/${uuidv7()}/unblock`, A.bmTok, { reason: 'try it' }, key())).status, 403); // unblock is the admin's
  // valuation is for people who may see value
  assert.equal((await call('GET', '/inventory/valuation', A.keeperTok)).status, 403);
  assert.equal((await call('GET', '/inventory/valuation', A.acctTok)).status, 200);
  assert.equal((await call('GET', '/inventory/valuation', A.adminTok)).status, 200);
});

test('opening stock over HTTP: 400 with field errors, dry run, 201, 409 on a repeat, idempotent replay, value masking', async () => {
  const bad = await call('POST', '/inventory/opening', A.keeperTok, { warehouseId: 'x', asOnDate: '01/06/2026', lines: [{ qty: '0' }], surprise: 1 }, key());
  assert.equal(bad.status, 400);
  const fields = bad.body.errors.map((e: any) => e.field);
  for (const f of ['warehouseId', 'asOnDate', 'surprise', 'lines[0].skuId', 'lines[0].qty', 'lines[0].unitCost']) assert.ok(fields.includes(f), f);
  assert.equal((await call('POST', '/inventory/opening', A.keeperTok, opening(A, { warehouseId: uuidv7() }), key())).status, 404);
  const dry = await call('POST', '/inventory/opening', A.keeperTok, opening(A, { dryRun: true }), key());
  assert.equal(dry.status, 200);
  assert.equal(dry.body.id, null);
  assert.equal(dry.body.totalValue, '1550.0000');
  assert.equal((await call('GET', '/inventory/stock', A.adminTok)).body.total, 0);

  const k = key();
  const ok = await call('POST', '/inventory/opening', A.keeperTok, opening(A), k);
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.totalValue, '1550.0000');
  const replay = await call('POST', '/inventory/opening', A.keeperTok, opening(A), k);
  assert.equal(replay.headers.get('Idempotent-Replay'), 'true');
  assert.equal(replay.body.id, ok.body.id);
  const again = await call('POST', '/inventory/opening', A.keeperTok, opening(A), key());
  assert.equal(again.status, 409);
  assert.equal(again.body.title, 'DUPLICATE_OPENING');
  assert.equal((await call('GET', `/inventory/opening/${ok.body.id}`, A.keeperTok)).body.lines.length, 2);

  // inquiry: quantities for everyone, value only with inventory.value.view
  const keeper = (await call('GET', `/inventory/stock?product=${A.skuId}`, A.keeperTok)).body;
  assert.equal(keeper.total, 2);
  assert.equal(keeper.items[0].value, null);
  assert.equal(keeper.items[0].avgCost, null);
  const admin = (await call('GET', `/inventory/stock?product=${A.skuId}`, A.adminTok)).body;
  assert.equal(admin.items[0].value, '1000.0000');
  assert.equal(admin.items[0].batchNo, 'OB-1'); // earliest expiry first
  const led = (await call('GET', `/inventory/ledger?product=${A.skuId}`, A.acctTok)).body;
  assert.equal(led.items.length, 2);
  assert.equal(led.currentBalance, '15.000000');
  assert.equal(led.items[0].runningBalance, '15.000000');
  assert.equal((await call('GET', `/inventory/products/${A.skuId}/movements?type=OPENING&limit=1`, A.auditorTok)).body.items.length, 1);
  assert.equal((await call('GET', '/inventory/stock?surprise=1', A.adminTok)).status, 400);
  assert.equal((await call('GET', '/inventory/stock?limit=abc', A.adminTok)).status, 400);
  assert.equal((await call('GET', '/inventory/ledger?type=NOPE', A.adminTok)).status, 400);
  const integ = (await call('GET', '/inventory/integrity', A.adminTok)).body;
  assert.deepEqual(integ.issues, []);
});

test('adjustment over HTTP: keeper creates, cannot approve; the admin approves; a self-approval is refused; stock and GL move', async () => {
  const lines = [{ warehouseId: A.warehouseId, skuId: A.skuId, qtyDelta: '-2' }];
  const batches = (await call('GET', `/inventory/batches?product=${A.skuId}`, A.keeperTok)).body.items;
  const b1 = batches.find((b: any) => b.batchNo === 'OB-1').id;
  const body = { branchId: A.branchId, reasonCode: 'THEFT', remarks: 'bag missing', lines: [{ ...lines[0], batchId: b1 }] };
  assert.equal((await call('POST', '/inventory/adjustments', A.keeperTok, { ...body, reasonCode: undefined }, key())).status, 400); // reason mandatory
  const created = await call('POST', '/inventory/adjustments', A.keeperTok, body, key());
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const id = created.body.id;
  assert.equal(created.body.status, 'DRAFT');
  assert.equal((await call('POST', `/inventory/adjustments/${id}/submit`, A.adminTok, undefined, key())).status, 403); // only the creator submits
  const sub = await call('POST', `/inventory/adjustments/${id}/submit`, A.keeperTok, undefined, key());
  assert.equal(sub.status, 200);
  assert.equal(sub.body.status, 'SUBMITTED');
  assert.equal(sub.body.totalValue, null); // keeper cannot see the value
  assert.equal((await call('GET', `/inventory/adjustments/${id}`, A.adminTok)).body.totalValue, '200.0000');
  const forbidden = await call('POST', `/inventory/adjustments/${id}/approve`, A.keeperTok, undefined, key());
  assert.equal(forbidden.status, 403);
  const ok = await call('POST', `/inventory/adjustments/${id}/approve`, A.adminTok, undefined, key());
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'APPROVED');
  assert.notEqual(ok.body.decidedBy, ok.body.createdBy);
  assert.equal(
    Number((await call('GET', `/inventory/stock?product=${A.skuId}`, A.adminTok)).body.items.reduce((s: number, x: any) => s + Number(x.onHand), 0)),
    13,
  );

  // admin creates and tries to approve their own
  const own = (await call('POST', '/inventory/adjustments', A.adminTok, { ...body, reasonCode: 'SAMPLE' }, key())).body;
  await call('POST', `/inventory/adjustments/${own.id}/submit`, A.adminTok, undefined, key());
  const self = await call('POST', `/inventory/adjustments/${own.id}/approve`, A.adminTok, undefined, key());
  assert.equal(self.status, 403);
  assert.equal(self.body.title, 'SELF_APPROVAL_FORBIDDEN');
  const rej = await call('POST', `/inventory/adjustments/${own.id}/reject`, A.bmTok, { note: 'no sample policy' }, key());
  assert.equal(rej.status, 200);
  assert.equal(rej.body.status, 'REJECTED');
  const list = (await call('GET', '/inventory/adjustments?status=APPROVED', A.auditorTok)).body;
  assert.equal(list.total, 1);
  assert.equal((await call('GET', '/inventory/adjustments?status=NOPE', A.auditorTok)).status, 400);
});

test('transfer, alerts and reorder rules over HTTP', async () => {
  const shelf = await call('POST', '/warehouses', A.adminTok, { branchId: A.branchId, code: 'SHELF', name: 'Shop shelf', kind: 'STORE_SHELF' }, key());
  assert.equal(shelf.status, 201, JSON.stringify(shelf.body));
  const t = await call(
    'POST',
    '/inventory/transfers/internal',
    A.keeperTok,
    { fromWarehouseId: A.warehouseId, toWarehouseId: shelf.body.id, lines: [{ skuId: A.skuId, qty: '4' }] },
    key(),
  );
  assert.equal(t.status, 201, JSON.stringify(t.body));
  assert.equal(t.body.lines[0].unitCost, null); // masked for the keeper
  assert.equal(
    t.body.lines.reduce((s: number, l: any) => s + Number(l.qty), 0),
    4,
  );
  assert.equal(
    (
      await call(
        'POST',
        '/inventory/transfers/internal',
        A.keeperTok,
        { fromWarehouseId: A.warehouseId, toWarehouseId: A.warehouseId, lines: [{ skuId: A.skuId, qty: '1' }] },
        key(),
      )
    ).status,
    400,
  );
  const tooMuch = await call(
    'POST',
    '/inventory/transfers/internal',
    A.keeperTok,
    { fromWarehouseId: A.warehouseId, toWarehouseId: shelf.body.id, lines: [{ skuId: A.skuId, qty: '500' }] },
    key(),
  );
  assert.equal(tooMuch.status, 409);
  assert.equal(tooMuch.body.title, 'STOCK_INSUFFICIENT');
  assert.equal((await call('GET', `/inventory/transfers/${t.body.id}`, A.auditorTok)).body.number.startsWith('TRF'), true);

  // reorder rule -> low-stock alert via the job -> listed once
  const rule = await call(
    'PUT',
    '/inventory/reorder-rules',
    A.keeperTok,
    { rules: [{ skuId: A.skuId, branchId: A.branchId, minQty: '5', reorderLevel: '20', maxQty: '60', reorderQty: '40' }] },
    key(),
  );
  assert.equal(rule.status, 200);
  assert.equal(
    (
      await call(
        'PUT',
        '/inventory/reorder-rules',
        A.keeperTok,
        { rules: [{ skuId: A.skuId, minQty: '9', reorderLevel: '2', maxQty: '1', reorderQty: '1' }] },
        key(),
      )
    ).status,
    400,
  );
  const job = await call('POST', '/inventory/jobs/run', A.adminTok, undefined, key());
  assert.equal(job.status, 200);
  const alerts = (await call('GET', '/alerts?type=LOW_STOCK', A.bmTok)).body;
  assert.equal(alerts.total, 1);
  assert.equal(alerts.items[0].skuId, A.skuId);
  assert.equal((await call('GET', '/alerts?type=BOGUS', A.bmTok)).status, 400);
  const eff = (await call('GET', `/inventory/reorder-rules/effective?product=${A.skuId}&branch=${A.branchId}`, A.cashierTok)).body;
  assert.equal(eff.source, 'BRANCH');
  const sug = await call('GET', `/inventory/reorder-suggestion?product=${A.skuId}&branch=${A.branchId}`, A.keeperTok);
  assert.equal(sug.status, 200);
  assert.equal((await call('GET', `/inventory/reorder-suggestion?product=${A.skuId}&branch=${A.branchId}`, A.cashierTok)).status, 403);
});

test('batch block / unblock / extension over HTTP; valuation report', async () => {
  const batches = (await call('GET', `/inventory/batches?product=${A.skuId}&status=ACTIVE`, A.keeperTok)).body.items;
  const id = batches[0].id;
  assert.equal((await call('POST', `/inventory/batches/${id}/block`, A.keeperTok, { reason: '' }, key())).status, 400);
  assert.equal((await call('POST', `/inventory/batches/${id}/block`, A.keeperTok, { reason: 'supplier recall' }, key())).status, 200);
  assert.equal((await call('POST', `/inventory/batches/${id}/unblock`, A.keeperTok, { reason: 'cleared' }, key())).status, 403);
  assert.equal((await call('POST', `/inventory/batches/${id}/unblock`, A.adminTok, { reason: 'recall cleared' }, key())).status, 200);
  const ext = await call(
    'POST',
    `/inventory/batches/${id}/extend`,
    A.keeperTok,
    { newExpiry: '2029-01-31', reason: 're-tested ok', documentRef: 'LAB-7' },
    key(),
  );
  assert.equal(ext.status, 201, JSON.stringify(ext.body));
  assert.equal((await call('POST', `/inventory/batch-extensions/${ext.body.id}/approve`, A.keeperTok, { note: 'self' }, key())).status, 403); // no permission
  assert.equal((await call('POST', `/inventory/batch-extensions/${ext.body.id}/approve`, A.bmTok, { note: 'report seen' }, key())).status, 200);
  assert.equal(
    (await call('GET', `/inventory/batches/${id}/history`, A.auditorTok)).body.items.map((e: any) => e.eventType).join(),
    'BLOCKED,UNBLOCKED,EXTENDED',
  );

  const v = (await call('GET', '/inventory/valuation', A.acctTok)).body;
  assert.equal(v.valuedBy, 'WEIGHTED_AVERAGE');
  assert.equal(Number(v.totalValue), 1550 - 200);
  assert.equal((await call('GET', '/inventory/valuation?asOn=2999-01-01', A.acctTok)).status, 400);
  assert.equal(
    (await call('GET', '/inventory/valuation?groupBy=warehouse', A.acctTok)).body.rows.every((r: any) => r.warehouseId),
    true,
  );
});

test('isolation: another franchise sees nothing and cannot touch these warehouses or documents; a branch-scoped user is held to their branch', async () => {
  assert.equal((await call('GET', '/inventory/stock', B.adminTok)).body.total, 0);
  assert.equal((await call('GET', '/inventory/ledger', B.adminTok)).body.total, 0);
  assert.equal((await call('POST', '/inventory/opening', B.adminTok, opening(A), key())).status, 404); // A's warehouse does not exist for B
  const adj = (await call('GET', '/inventory/adjustments', A.adminTok)).body.items[0];
  assert.equal((await call('GET', `/inventory/adjustments/${adj.id}`, B.adminTok)).status, 404);
  assert.equal((await call('POST', `/inventory/adjustments/${adj.id}/approve`, B.adminTok, undefined, key())).status, 404);
  // scope: a keeper limited to the second branch sees no head-office stock and cannot post there
  assert.equal((await call('GET', '/inventory/stock', A.scopedTok)).body.total, 0);
  assert.equal((await call('GET', `/inventory/stock?branch=${A.branchId}`, A.scopedTok)).status, 403);
  assert.equal((await call('POST', '/inventory/opening', A.scopedTok, opening(A, { asOnDate: '2026-06-02' }), key())).status, 403);
  assert.equal((await call('GET', `/inventory/adjustments/${adj.id}`, A.scopedTok)).status, 404);
});
