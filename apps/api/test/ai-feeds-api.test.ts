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

// HTTP contract of package C2 of the M15 AI API (copy of the harness of ai-api.test.ts). Earlier note: (slice 1): permissions per role, the reorder flow end to end (recommend, dry run, approve, execute, replay, reuse of a spent approval),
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
  const plan = await publishedPlan(db, `AIC${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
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

const TODAY = `(now() AT TIME ZONE 'Asia/Kolkata')::date`;
const a = (t: string, v: unknown[] = []) => db.admin.query(t, v);
const FOREIGN_TABLES = [
  'credit.receivable',
  'credit.receivable_entry',
  'credit.receipt',
  'credit.collection_task',
  'credit.payment_promise',
  'credit.account',
  'procurement.purchase_bill',
  'procurement.purchase_bill_line',
  'procurement.purchase_order',
  'procurement.requisition',
  'finance.journal',
  'finance.journal_line',
  'finance.bank_reconciliation',
  'hr.payroll_run',
];
async function foreign(f: F): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of FOREIGN_TABLES) out[t] = (await a(`SELECT count(*)::int AS n FROM ${t} WHERE tenant_id = $1`, [f.id])).rows[0].n;
  return out;
}
let seq = 0;
async function customer(f: F, name: string): Promise<string> {
  const id = uuidv7();
  seq++;
  await a(`INSERT INTO customer.customer (tenant_id, id, code, name, name_norm) VALUES ($1, $2, $3, $4, $5)`, [
    f.id,
    id,
    `CUS-${String(90000 + seq)}`,
    name,
    name.toLowerCase(),
  ]);
  return id;
}
async function receivable(f: F, cid: string, due: string, amount: number): Promise<void> {
  await a(
    `INSERT INTO credit.receivable (tenant_id, id, customer_id, branch_id, doc_type, doc_id, doc_date, due_date, amount) VALUES ($1, $2, $3, $4, 'INVOICE', $5, ${TODAY} - 400, ${due}, $6)`,
    [f.id, uuidv7(), cid, f.branchId, uuidv7(), amount],
  );
}
async function supplier(f: F, name: string): Promise<string> {
  const id = uuidv7();
  seq++;
  await a(`INSERT INTO procurement.supplier (tenant_id, id, code, name, name_norm, state_code) VALUES ($1, $2, $3, $4, $5, '27')`, [
    f.id,
    id,
    `SUP-${String(90000 + seq)}`,
    name,
    name.toLowerCase(),
  ]);
  return id;
}
async function billLine(f: F, supplierId: string, rate: number, daysAgo: number): Promise<void> {
  seq++;
  const bill = uuidv7();
  await a(
    `INSERT INTO procurement.purchase_bill (tenant_id, id, supplier_id, branch_id, supplier_invoice_no, invoice_norm, invoice_date, due_date, fy_label, status, intra_state, total, created_by, posted_by, posted_at)
     VALUES ($1, $2, $3, $4, $5, $5, ${TODAY} - $6::int, ${TODAY} + 30, '2026-27', 'POSTED', true, $7, $8, $9, now() - ($6::int * interval '1 day'))`,
    [f.id, bill, supplierId, f.branchId, `HINV${seq}`, daysAgo, rate * 10, uuidv7(), uuidv7()],
  );
  await a(
    `INSERT INTO procurement.purchase_bill_line (tenant_id, id, bill_id, line_no, sku_id, qty, rate, discount_pct, net_unit_cost, taxable, tax_code, tax_pct, tax_amount, line_total)
     VALUES ($1, $2, $3, 1, $4, 10, $5, 0, $5, $6, 'GST18', 18, 0, $6)`,
    [f.id, uuidv7(), bill, f.skuId, rate, rate * 10],
  );
}

test('credit risk of one customer, its history and the M09 decision hook: permissions, scope, other franchises, and no write into M09', async () => {
  const slow = await customer(A, 'Ramesh Patil');
  await a(`INSERT INTO credit.account (tenant_id, customer_id, credit_limit) VALUES ($1, $2, 1000)`, [A.id, slow]);
  await receivable(A, slow, `${TODAY} - 80`, 5000);
  const before = await foreign(A);
  assert.equal((await call('GET', `/ai/customers/${slow}/credit-risk`, null)).status, 401);
  assert.equal((await call('GET', `/ai/customers/${slow}/credit-risk`, A.cashierTok)).status, 403, 'no AI access');
  assert.equal((await call('GET', `/ai/customers/${slow}/credit-risk`, A.keeperTok)).status, 403, 'no receivables access');
  const r = await call('GET', `/ai/customers/${slow}/credit-risk`, A.acctTok);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state, 'OK');
  assert.equal(r.body.band, 'HIGH');
  assert.equal(r.body.label, 'Ramesh Patil');
  assert.ok(r.body.factors.length >= 2);
  assert.deepEqual(
    [r.body.decisionHook.mode, r.body.decisionHook.changesLimit, r.body.decisionHook.blocksSale],
    ['READ_ONLY_BESIDE_THE_DECISION', false, false],
  );
  assert.equal(r.body.previous, null);
  assert.equal((await call('GET', `/ai/customers/${uuidv7()}/credit-risk`, A.acctTok)).status, 404);
  assert.equal((await call('GET', `/ai/customers/nope/credit-risk`, A.acctTok)).status, 404);
  assert.equal((await call('GET', `/ai/customers/${slow}/credit-risk`, B.acctTok)).status, 404, 'another franchise cannot see this customer');
  // history: written by the scheduled pass (forced run by the owner)
  const h0 = await call('GET', `/ai/customers/${slow}/credit-risk/history`, A.acctTok);
  assert.equal(h0.status, 200);
  assert.deepEqual([h0.body.points.length, h0.body.trend], [0, 'NOT_ENOUGH_HISTORY']);
  const run1 = await call('POST', '/ai/jobs/run', A.adminTok, {}, key());
  assert.ok([200, 201].includes(run1.status), JSON.stringify(run1.body));
  const h1 = await call('GET', `/ai/customers/${slow}/credit-risk/history?days=30`, A.acctTok);
  assert.equal(h1.body.points.length, 1);
  assert.equal(h1.body.points[0].band, 'HIGH');
  assert.equal((await call('GET', `/ai/customers/${slow}/credit-risk/history?days=0`, A.acctTok)).status, 400);
  assert.equal((await call('GET', `/ai/customers/${slow}/credit-risk`, A.acctTok)).body.previous.band, 'HIGH');
  assert.equal((await call('GET', `/ai/customers/${slow}/credit-risk/history`, B.acctTok)).status, 404);
  assert.deepEqual(await foreign(A), before, 'M09 was not changed');
  // the invocation log holds counts, not the customer name
  const log = await call('GET', '/ai/audit?tool=ai.credit_risk', A.adminTok);
  assert.equal(log.status, 200);
  assert.ok(!JSON.stringify(log.body).includes('Ramesh'));
});

test('collection plan: ranked list with the M09 task and promise, best weekday (or "not enough payments") and the preferred channel; nothing is created or sent', async () => {
  const c = await customer(A, 'Sunita Rao');
  await receivable(A, c, `${TODAY} - 120`, 90_000);
  const task = uuidv7();
  await a(
    `INSERT INTO credit.collection_task (tenant_id, id, customer_id, branch_id, task_date, overdue_amount, status) VALUES ($1, $2, $3, $4, ${TODAY}, 90000, 'OPEN')`,
    [A.id, task, c, A.branchId],
  );
  await a(
    `INSERT INTO credit.payment_promise (tenant_id, id, customer_id, promised_amount, promise_date, made_on, status) VALUES ($1, $2, $3, 20000, ${TODAY} + 4, ${TODAY}, 'PENDING')`,
    [A.id, uuidv7(), c],
  );
  for (const off of [7, 14, 21, 28]) {
    seq++;
    await a(
      `INSERT INTO credit.receipt (tenant_id, id, number, customer_id, branch_id, receipt_date, mode_code, amount, created_by) VALUES ($1, $2, $3, $4, $5, ${TODAY} - $6::int, 'CASH', 100, $7)`,
      [A.id, uuidv7(), `RCH${seq}`, c, A.branchId, off, uuidv7()],
    );
  }
  const before = await foreign(A);
  assert.equal((await call('GET', '/ai/customers/collection-plan', A.keeperTok)).status, 403);
  assert.equal((await call('GET', '/ai/customers/collection-plan', A.cashierTok)).status, 403);
  const r = await call('GET', '/ai/customers/collection-plan', A.acctTok);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const top = r.body.items.find((x: { customerId: string }) => x.customerId === c);
  assert.ok(top, 'the customer with 90,000 overdue is listed');
  assert.equal(top.label, 'Sunita Rao');
  assert.equal(top.rank, 1);
  assert.equal(top.followUp.state, 'BOTH');
  assert.equal(top.followUp.task.id, task);
  assert.equal(top.followUp.promise.amount, 20000);
  assert.equal(top.bestDay.state, 'OK');
  assert.equal(top.bestDay.share, 1);
  assert.equal(top.channel.state, 'NO_PREFERENCE');
  const thin = r.body.items.find((x: { bestDay: { state: string } }) => x.bestDay.state === 'INSUFFICIENT_DATA');
  if (thin) assert.match(thin.bestDay.reason, /not enough payments/);
  assert.equal((await call('GET', '/ai/customers/collection-plan', B.acctTok)).body.items.length, 0, 'another franchise sees none of it');
  assert.deepEqual(await foreign(A), before, 'no task, promise or message was created');
});

test('supplier price check before posting, the supplier view and the scheduled scan: a far rate is an ANOMALY, a normal one is OK, thin history says so, nothing is blocked or written', async () => {
  const s1 = await supplier(A, 'Kisan Traders');
  const s2 = await supplier(A, 'Agro Mart');
  const body = (rate: number, sup = s1) => ({ product: A.skuId, supplier: sup, rate });
  const thin = await call('POST', '/ai/anomalies/price-check', A.keeperTok, body(500));
  assert.equal(thin.status, 200);
  assert.equal(thin.body.verdict, 'INSUFFICIENT_DATA');
  for (let i = 0; i < 8; i++) await billLine(A, i % 2 ? s1 : s2, 100 + (i % 3), 60 + i);
  const before = await foreign(A);
  const bad = await call('POST', '/ai/anomalies/price-check', A.keeperTok, body(190));
  assert.equal(bad.status, 200, JSON.stringify(bad.body));
  assert.deepEqual([bad.body.verdict, bad.body.severity, bad.body.median, bad.body.blocksBill, bad.body.writes], ['ANOMALY', 'HIGH', 101, false, 'NONE']);
  assert.equal((await call('POST', '/ai/anomalies/price-check', A.keeperTok, body(102))).body.verdict, 'OK');
  assert.equal((await call('POST', '/ai/anomalies/price-check', A.keeperTok, { product: 'x', supplier: s1, rate: 5 })).status, 400);
  assert.equal((await call('POST', '/ai/anomalies/price-check', A.keeperTok, body(-1))).status, 400);
  assert.equal((await call('POST', '/ai/anomalies/price-check', A.cashierTok, body(100))).status, 403);
  assert.equal(
    (await call('POST', '/ai/anomalies/price-check', B.keeperTok, body(190))).body.verdict,
    'INSUFFICIENT_DATA',
    'the other franchise has no history',
  );
  // a recent dear line, then the scan raises a case; the supplier view names the supplier
  await billLine(A, s1, 200, 1);
  const added = await foreign(A);
  const supp = await call('GET', '/ai/anomalies/suppliers', A.keeperTok);
  assert.equal(supp.status, 200, JSON.stringify(supp.body));
  assert.equal(supp.body.state, 'OK');
  assert.equal(supp.body.items[0].supplierName, 'Kisan Traders');
  assert.equal(supp.body.items[0].flagged, 1);
  assert.equal((await call('GET', '/ai/anomalies/suppliers', A.cashierTok)).status, 403);
  assert.equal((await call('GET', '/ai/anomalies/suppliers', B.keeperTok)).body.state, 'INSUFFICIENT_DATA');
  const pass = await call('POST', '/ai/jobs/run', A.adminTok, {}, key());
  assert.ok([200, 201].includes(pass.status), JSON.stringify(pass.body));
  const risks = await call('GET', '/ai/risks?kind=PRICE_ANOMALY', A.keeperTok);
  assert.equal(risks.status, 200, JSON.stringify(risks.body));
  assert.equal(risks.body.items.length, 1);
  assert.match(risks.body.items[0].title, /Kisan Traders/);
  assert.equal((await call('GET', '/ai/risks?kind=PRICE_ANOMALY', B.keeperTok)).body.items.length, 0);
  assert.deepEqual(await foreign(A), added, 'the scan wrote nothing into M06');
  assert.equal(added['procurement.purchase_bill'], before['procurement.purchase_bill']! + 1, "only the test's own bill was added");
});

async function giveCash(f: F, amount: number): Promise<void> {
  const cash = (await a(`SELECT id FROM finance.account WHERE tenant_id = $1 AND code = '1010'`, [f.id])).rows[0].id as string;
  const eq = (await a(`SELECT id FROM finance.account WHERE tenant_id = $1 AND code = '3020'`, [f.id])).rows[0].id as string;
  await a(`UPDATE finance.account SET cash_bank = 'CASH' WHERE tenant_id = $1 AND id = $2`, [f.id, cash]);
  let p = (
    await a(`SELECT id::text FROM finance.fiscal_period WHERE tenant_id = $1 AND status = 'OPEN' AND start_date <= ${TODAY} AND end_date >= ${TODAY} LIMIT 1`, [
      f.id,
    ])
  ).rows[0];
  if (!p) {
    p = { id: uuidv7() };
    await a(`INSERT INTO finance.fiscal_period (tenant_id, id, start_date, end_date, status) VALUES ($1, $2, ${TODAY} - 200, ${TODAY} + 200, 'OPEN')`, [
      f.id,
      p.id,
    ]);
  }
  await a(
    `WITH j AS (INSERT INTO finance.journal (tenant_id, id, journal_date, period_id, source_type, source_id, purpose) VALUES ($1, $2, ${TODAY}, $3, 'TEST', $4, 'cash') RETURNING id)
     INSERT INTO finance.journal_line (tenant_id, id, journal_id, account_id, debit, credit) SELECT $1, gen_random_uuid(), j.id, v.acc, v.d, v.c FROM j, (VALUES ($5::uuid, $7::numeric, 0), ($6::uuid, 0, $7::numeric)) AS v(acc, d, c)`,
    [f.id, uuidv7(), p.id, uuidv7(), cash, eq, amount],
  );
}

test('cash outlook: payroll shows only with hr.salary.view, GST only with compliance.gst.view, a missing figure is said, the bank cross-check flags a difference, nothing is written into M10, M11 or M12', async () => {
  await giveCash(A, 100_000);
  // The latest run is LAST month's, so the expected payment is this month's, due on its last day: always within the 30-day horizon checked below. The earlier fixture used
  // "20 days ago", which is this month from the 21st onwards; the next payment then fell at the end of NEXT month (more than 30 days away) and the test failed on those days.
  await a(
    `INSERT INTO hr.payroll_run (tenant_id, id, run_no, period, status, employee_count, gross_total, net_total, prepared_by, approved_by, journal_id) VALUES ($1, $2, 'PR-H1', to_char(${TODAY} - interval '1 month', 'YYYY-MM'), 'PAID', 5, 130000, 123456, $3, $4, $5)`,
    [A.id, uuidv7(), uuidv7(), uuidv7(), uuidv7()],
  );
  const before = await foreign(A);
  assert.equal((await call('GET', '/ai/cashflow/outlook', A.keeperTok)).status, 403);
  assert.equal((await call('GET', '/ai/cashflow/outlook', A.cashierTok)).status, 403);
  const owner = await call('GET', '/ai/cashflow/outlook', A.adminTok);
  assert.equal(owner.status, 200, JSON.stringify(owner.body));
  assert.equal(owner.body.state, 'OK');
  assert.equal(owner.body.payroll.included, true);
  const pay = owner.body.outflows.find((o: { label: string }) => o.label === 'PAYROLL');
  assert.equal(pay.amount, 123456);
  assert.equal(owner.body.season.state, 'INSUFFICIENT_DATA', 'no collection history yet');
  assert.ok(owner.body.assumptions.some((s: string) => /No seasonal adjustment/.test(s)));
  assert.equal(owner.body.bank.state, 'INSUFFICIENT_DATA', 'no bank account set up');
  // the accountant has finance and GST access but no salary access: the payroll amount is neither in the projection nor anywhere in the answer
  const acct = await call('GET', '/ai/cashflow/outlook', A.acctTok);
  assert.equal(acct.status, 200, JSON.stringify(acct.body));
  assert.equal(acct.body.payroll.included, false);
  assert.ok(!acct.body.outflows.some((o: { label: string }) => o.label === 'PAYROLL'));
  assert.ok(!JSON.stringify(acct.body).includes('123456'));
  assert.ok(acct.body.assumptions.some((s: string) => /hr\.salary\.view/.test(s)));
  assert.ok(owner.body.horizons[2].outflow >= acct.body.horizons[2].outflow + 123456 - 1, "the owner's 30-day outflow includes the payroll");
  // the branch manager has neither salary nor GST access
  const bm = await call('GET', '/ai/cashflow/outlook', A.bmTok);
  assert.equal(bm.status, 200);
  assert.deepEqual([bm.body.payroll.included, bm.body.tax.included], [false, false]);
  // a franchise with no cash account: INSUFFICIENT_DATA, never zero
  const none = await call('GET', '/ai/cashflow/outlook', B.adminTok);
  assert.equal(none.body.state, 'INSUFFICIENT_DATA');
  // bank: a reconciliation whose statement differs from the books is flagged
  const acc = (await a(`SELECT id FROM finance.account WHERE tenant_id = $1 AND code = '1020'`, [A.id])).rows[0].id as string;
  await a(`UPDATE finance.account SET cash_bank = 'BANK' WHERE tenant_id = $1 AND id = $2`, [A.id, acc]);
  const bank = uuidv7();
  await a(
    `INSERT INTO finance.bank_account (tenant_id, id, account_id, bank_name, ifsc, holder_name, account_no_enc, account_no_last4, account_no_hash) VALUES ($1, $2, $3, 'State Bank', 'SBIN0001234', 'Agro Shop', '\\x00', '4321', 'hh1')`,
    [A.id, bank, acc],
  );
  await a(
    `INSERT INTO finance.bank_reconciliation (tenant_id, id, bank_account_id, as_on, statement_balance, book_balance, unmatched_bank, unmatched_book) VALUES ($1, $2, $3, ${TODAY} - 1, 9400, 10000, 0, 1)`,
    [A.id, uuidv7(), bank],
  );
  const afterRec = await foreign(A);
  const withBank = await call('GET', '/ai/cashflow/outlook', A.adminTok);
  assert.equal(withBank.body.bank.state, 'OK');
  assert.equal(withBank.body.bank.items[0].flag, 'DIFFERENCE');
  assert.equal(withBank.body.bank.items[0].difference, -600);
  assert.deepEqual(await foreign(A), afterRec, 'reading wrote nothing into M10, M11 or M12');
  assert.deepEqual(
    { ...afterRec, 'finance.bank_reconciliation': 0 },
    { ...before, 'finance.bank_reconciliation': 0 },
    'and the three outlook calls before it wrote nothing either',
  );
});

const rated = new Set<string>();
/** A closed purchase order gives the product a purchase rate of 50 (the newest rate is what a budget scenario costs with). */
async function ensureRate(f: F): Promise<void> {
  if (rated.has(f.id)) return;
  rated.add(f.id);
  const sup = await supplier(f, 'Rate Supplier');
  const po = uuidv7();
  await a(
    `INSERT INTO procurement.purchase_order (tenant_id, id, root_id, branch_id, supplier_id, warehouse_id, order_date, status, intra_state, created_by) VALUES ($1, $2, $2, $3, $4, $5, ${TODAY} - 30, 'CLOSED', true, $6)`,
    [f.id, po, f.branchId, sup, f.warehouseId, uuidv7()],
  );
  await a(
    `INSERT INTO procurement.purchase_order_line (tenant_id, id, po_id, line_no, sku_id, qty, rate, discount_pct, net_unit_cost, taxable, line_total, received_qty) VALUES ($1, $2, $3, 1, $4, 10, 50, 0, 50, 500, 500, 10)`,
    [f.id, uuidv7(), po, f.skuId],
  );
}

test('budget scenario across products and cash: ranks the open reorder recommendations, funds to the budget or the cash headroom, shows what is not funded and its risk; refuses unknown variables; writes nothing', async () => {
  // an open reorder recommendation (the scheduled pass may already have made one), and a purchase rate for the product
  await ensureRate(A);
  let rec = await call('POST', '/ai/recommendations/reorder', A.keeperTok, { product: A.skuId, branch: A.branchId }, key());
  if (rec.status === 409) {
    const open = (await call('GET', '/ai/recommendations?status=PRESENTED', A.keeperTok)).body.items as { id: string; subjectRef: string }[];
    rec = { ...rec, status: 201, body: open.find((x) => x.subjectRef === A.skuId) };
  }
  assert.equal(rec.status, 201, JSON.stringify(rec.body));
  const wanted = Number(rec.body.payload.quantity);
  assert.ok(wanted > 0);
  const before = await foreign(A);
  assert.equal((await call('POST', '/ai/scenarios/budget', A.cashierTok, { budget: 1000 })).status, 403);
  assert.equal((await call('POST', '/ai/scenarios/budget', A.keeperTok, { budget: 1000, staffCost: 5 })).status, 400, 'unsupported variable is refused');
  assert.equal((await call('POST', '/ai/scenarios/budget', A.keeperTok, {})).status, 400, 'no limit at all');
  assert.equal((await call('POST', '/ai/scenarios/budget', A.keeperTok, { budget: 1000, useCash: true })).status, 403, 'cash needs reports.financial');
  // a budget that covers half
  const budget = Math.floor((wanted * 50) / 2);
  const r = await call('POST', '/ai/scenarios/budget', A.keeperTok, { budget });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.writes, 'NONE');
  assert.equal(r.body.lines.length, 1);
  assert.equal(r.body.lines[0].status, 'PARTIAL');
  assert.equal(r.body.lines[0].unitCost, 50);
  assert.equal(r.body.lines[0].fundedQty, Math.floor(budget / 50));
  assert.equal(r.body.notFunded.length, 1);
  assert.ok(['LOW', 'MEDIUM', 'HIGH'].includes(r.body.notFunded[0].risk));
  assert.ok(r.body.funded <= budget);
  assert.equal(r.body.limit.bindingLimit, 'BUDGET');
  // same question, same fingerprint; price +20% costs more per unit and funds fewer units
  assert.equal((await call('POST', '/ai/scenarios/budget', A.keeperTok, { budget })).body.fingerprint, r.body.fingerprint);
  const dear = await call('POST', '/ai/scenarios/budget', A.keeperTok, { budget, priceChangePct: 20 });
  assert.equal(dear.body.lines[0].unitCost, 60);
  assert.ok(dear.body.lines[0].fundedQty < r.body.lines[0].fundedQty);
  const mix = await call('POST', '/ai/scenarios/budget', A.keeperTok, { budget, demandMix: { [A.skuId]: 100 } });
  assert.equal(mix.status, 200, JSON.stringify(mix.body));
  assert.ok(mix.body.lines[0].wantedQty > wanted, 'doubling demand raises the quantity wanted');
  // cash: the owner may limit by cash headroom
  const cash = await call('POST', '/ai/scenarios/budget', A.adminTok, { useCash: true });
  assert.equal(cash.status, 200, JSON.stringify(cash.body));
  assert.equal(cash.body.limit.bindingLimit, 'CASH');
  assert.ok(cash.body.limit.cashHeadroom > 0);
  assert.equal((await call('POST', '/ai/scenarios/budget', B.adminTok, { useCash: true })).status, 422, 'no cash account in the books: said, not guessed');
  assert.deepEqual(await foreign(A), before, 'the scenario wrote nothing into M06, M09, M10 or M12');
  assert.equal(
    (await db.admin.query(`SELECT count(*)::int AS n FROM procurement.requisition WHERE tenant_id = $1`, [A.id])).rows[0].n,
    0,
    'no requisition draft was made by a scenario',
  );
});

test("product scenario with price and cost, and saved scenarios per person: save, list, get, delete; the stored answer is the server's own; another person and franchise see nothing", async () => {
  await ensureRate(A);
  const run = await call('POST', '/ai/scenarios/product', A.keeperTok, {
    product: A.skuId,
    branch: A.branchId,
    changes: { purchaseQty: 100, purchasePriceChangePct: 10 },
  });
  assert.equal(run.status, 200, JSON.stringify(run.body));
  assert.deepEqual(run.body.cost, { unitCost: 50, scenarioUnitCost: 55, baseline: 5000, scenario: 5500, difference: 500 });
  assert.equal(run.body.writes, 'NONE');
  // the old run route still refuses the price variable because it has no unit cost; unknown variables are refused everywhere
  assert.equal(
    (await call('POST', '/ai/scenarios/run', A.keeperTok, { product: A.skuId, branch: A.branchId, changes: { purchasePriceChangePct: 10 } })).status,
    400,
  );
  assert.equal((await call('POST', '/ai/scenarios/product', A.keeperTok, { product: A.skuId, branch: A.branchId, changes: { staffCostPct: 10 } })).status, 400);
  assert.equal(
    (await call('POST', '/ai/scenarios/product', A.cashierTok, { product: A.skuId, branch: A.branchId, changes: { demandChangePct: 10 } })).status,
    403,
  );
  const inputs = { product: A.skuId, branch: A.branchId, changes: { purchaseQty: 100, purchasePriceChangePct: 10 } };
  const k1 = key();
  const save = await call('POST', '/ai/scenarios/saved', A.keeperTok, { name: 'Price up 10%', kind: 'PRODUCT', inputs }, k1);
  assert.equal(save.status, 201, JSON.stringify(save.body));
  assert.equal(save.body.fingerprint, run.body.fingerprint, "the stored answer is the server's own run");
  assert.deepEqual(save.body.result.cost, run.body.cost);
  const replay = await call('POST', '/ai/scenarios/saved', A.keeperTok, { name: 'Price up 10%', kind: 'PRODUCT', inputs }, k1);
  assert.equal(replay.headers.get('idempotent-replay'), 'true');
  const saveBudget = await call('POST', '/ai/scenarios/saved', A.keeperTok, { name: 'Small budget', kind: 'BUDGET', inputs: { budget: 500 } }, key());
  assert.equal(saveBudget.status, 201, JSON.stringify(saveBudget.body));
  assert.equal(
    (await call('POST', '/ai/scenarios/saved', A.keeperTok, { name: 'x', kind: 'BUDGET', inputs: { budget: 5 } }, key())).status,
    400,
    'name too short',
  );
  assert.equal((await call('POST', '/ai/scenarios/saved', A.keeperTok, { name: 'Bad kind', kind: 'OTHER', inputs: {} }, key())).status, 400);
  assert.equal(
    (await call('POST', '/ai/scenarios/saved', A.keeperTok, { name: 'Bad var', kind: 'BUDGET', inputs: { budget: 5, rent: 1 } }, key())).status,
    400,
  );
  const list = await call('GET', '/ai/scenarios/saved', A.keeperTok);
  assert.equal(list.body.items.length, 2);
  assert.equal((await call('GET', '/ai/scenarios/saved', A.bmTok)).body.items.length, 0, 'another person lists none of them');
  assert.equal((await call('GET', '/ai/scenarios/saved', B.keeperTok)).body.items.length, 0);
  const one = await call('GET', `/ai/scenarios/saved/${save.body.id}`, A.keeperTok);
  assert.equal(one.status, 200);
  assert.deepEqual(one.body.inputs.changes, { purchaseQty: 100, purchasePriceChangePct: 10 });
  assert.equal((await call('GET', `/ai/scenarios/saved/${save.body.id}`, A.bmTok)).status, 404);
  assert.equal((await call('GET', `/ai/scenarios/saved/${save.body.id}`, B.keeperTok)).status, 404);
  assert.equal((await call('DELETE', `/ai/scenarios/saved/${save.body.id}`, A.bmTok, undefined, key())).status, 404, 'only the owner may delete');
  assert.equal((await call('DELETE', `/ai/scenarios/saved/${save.body.id}`, A.keeperTok, undefined, key())).status, 200);
  assert.equal((await call('GET', `/ai/scenarios/saved/${save.body.id}`, A.keeperTok)).status, 404);
  assert.equal((await call('GET', '/ai/scenarios/saved', A.keeperTok)).body.items.length, 1);
});
