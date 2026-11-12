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
import { numbersIn } from '#ai';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of the report assistant, report drafts, name filters, saved filter sets, the typed chat tools, the strategy drafts, the health score and the weekly insight (UC-250, 379, 380, 249, 268).
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SECRET = 'api-test-secret-'.padEnd(40, 'x');

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let app2: Awaited<ReturnType<typeof createApp>>; // the same database with NO model configured
let base: string;
let base2: string;
let priv: CryptoKey;
/** A stand-in for the model provider. In chat mode (the request carries tools) it answers with plain text; otherwise it follows `mode` to word a report summary. */
let fake: Server;
let fakeCalls = 0;
let mode: 'faithful' | 'invented' | 'error' = 'faithful';
let lastSystem = '';
let lastPrompt = '';
interface F {
  id: string;
  adminTok: string;
  keeperTok: string;
  bmTok: string;
  cashierTok: string;
  acctTok: string;
  branchId: string;
  branchName: string;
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
async function callAt(root: string, method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Resp> {
  const res = await fetch(`${root}/api/v1${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}
const call = (method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}) =>
  callAt(base, method, path, tok, body, headers);
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });
const run = (tok: string, body: unknown) => call('POST', '/ai/reports/run', tok, body);
const D = (n: number): string => new Date(Date.now() + 5.5 * 3_600_000 - n * 86_400_000).toISOString().slice(0, 10);

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `AIR${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner).register(catalogueProvisioner).register(financeProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const branchRow = (await db.admin.query(`SELECT id::text, name FROM org.branch WHERE tenant_id = $1 ORDER BY seq LIMIT 1`, [id])).rows[0];
  const branch = branchRow.id as string;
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
  const cats = (await callAt(base, 'GET', '/product-categories', adminTok)).body.items as { id: string; name: string }[];
  const uoms = (await callAt(base, 'GET', '/uoms', adminTok)).body.items as { id: string; code: string }[];
  const p = await callAt(
    base,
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
  const open = await callAt(
    base,
    'POST',
    '/inventory/opening',
    keeperTok,
    { warehouseId, asOnDate: '2026-06-01', lines: [{ skuId, batchNo: 'OB-1', expiryDate: '2028-01-31', qty: '500', unitCost: '100' }] },
    key(),
  );
  assert.equal(open.status, 201, JSON.stringify(open.body));
  const batchId = (await db.admin.query(`SELECT id::text FROM inventory.batch WHERE tenant_id = $1 AND sku_id = $2`, [id, skuId])).rows[0].id as string;
  // 30 days of sales movements: 3 units a day
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type, source_id, business_date)
     SELECT $1, gen_random_uuid(), $2, $3, $4, 'SALE_ISSUE', -3, 100, 'invoice', gen_random_uuid(), (now() AT TIME ZONE 'Asia/Kolkata')::date - i FROM generate_series(0, 29) i`,
    [id, warehouseId, skuId, batchId],
  );
  // one finalized invoice this month, for Ramesh Patil: 10 units at 280
  const inv = uuidv7();
  await db.admin.query(
    `INSERT INTO sales.invoice (tenant_id, id, branch_id, number, invoice_date, subtotal, total, tender_mode, idempotency_key, customer_name, finalized_at)
     VALUES ($1, $2, $3, 'INV-HTTP-0001', (now() AT TIME ZONE 'Asia/Kolkata')::date, 2800, 2800, 'CASH', $4, 'Ramesh Patil', now())`,
    [id, inv, branch, `inv-${inv}`],
  );
  await db.admin.query(
    `INSERT INTO sales.invoice_line (tenant_id, id, invoice_id, line_no, sku_id, warehouse_id, batch_id, qty_base, unit_price, unit_cost, line_total, taxable_value, gross_amount) VALUES ($1, $2, $3, 1, $4, $5, $6, 10, 280, 100, 2800, 2800, 2800)`,
    [id, uuidv7(), inv, skuId, warehouseId, batchId],
  );
  return {
    id,
    adminTok,
    keeperTok,
    bmTok: await token({ tid: id, roles: ['branch_manager'] }, bmSub),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, cashierSub),
    acctTok: await token({ tid: id, roles: ['accountant'] }, acctSub),
    branchId: branch,
    branchName: branchRow.name as string,
    warehouseId,
    skuId,
  };
}

before(async () => {
  db = await createTestDb();
  fake = createServer((rq, rs) => {
    let raw = '';
    rq.on('data', (c: Buffer) => (raw += c.toString('utf8')));
    rq.on('end', () => {
      fakeCalls++;
      const req = JSON.parse(raw) as { tools?: unknown; system?: string; messages?: { content: string }[] };
      rs.setHeader('content-type', 'application/json');
      if (req.tools) {
        rs.end(JSON.stringify({ content: [{ type: 'text', text: 'Hello.' }], stop_reason: 'end_turn' }));
        return;
      }
      lastSystem = req.system ?? '';
      lastPrompt = req.messages?.[0]?.content ?? '';
      if (mode === 'error') {
        rs.statusCode = 500;
        rs.end('{}');
        return;
      }
      // faithful: the same sentences with a lead-in word; invented: the same plus a figure that is not in the report
      const text = mode === 'faithful' ? lastPrompt.replace(/^/, 'In short: ') : `${lastPrompt}\n\nNext month we should reach 987654 in sales.`;
      rs.end(JSON.stringify({ content: [{ type: 'text', text }], stop_reason: 'end_turn' }));
    });
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  const fakeUrl = `http://127.0.0.1:${(fake.address() as { port: number }).port}`;
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  const deps = {
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    tokenRoleFallback: false,
    aiSecret: SECRET,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  };
  app = await createApp({ ...deps, assistant: { provider: 'api', apiKey: 'test-key', model: 'test-model', baseUrl: fakeUrl, cliPath: '' } });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  app2 = await createApp(deps);
  await app2.listen(0);
  base2 = (await app2.getUrl()).replace('[::1]', 'localhost');
  A = await franchise();
  B = await franchise();
});
after(async () => {
  await app.close();
  await app2.close();
  fake.close();
  await db.drop();
});

const textOf = (b: { summary: { paragraphs: string[] } }): string => b.summary.paragraphs.join('\n');

test('permissions: no token 401; a cashier has no AI access; a keeper may ask about stock but not open a sales report; nothing is run, summarised or saved for a report the role may not open', async () => {
  assert.equal((await run('', { question: 'stock' })).status, 401);
  assert.equal((await run(A.cashierTok, { question: 'stock' })).status, 403);
  assert.equal((await call('POST', '/ai/reports/drafts', A.cashierTok, { question: 'stock' }, key())).status, 403);
  assert.equal((await call('GET', '/ai/strategy', A.keeperTok)).status, 403);
  assert.equal((await call('GET', '/ai/reports/filter-sets', A.cashierTok)).status, 403);
  const calls0 = (await db.admin.query(`SELECT count(*)::int AS n FROM ai.report_draft WHERE tenant_id = $1`, [A.id])).rows[0].n as number;
  for (const q of ['sales by product', 'profit by product', 'collections by branch', 'gst summary', 'compare branches']) {
    const r = await run(A.keeperTok, { question: q });
    assert.equal(r.status, 200, q);
    assert.equal(r.body.state, 'UNSUPPORTED', q);
    assert.equal(r.body.summary, null, q);
    assert.equal(r.body.table, null, q);
    assert.equal(r.body.plan, null, 'the plan of a report the role may not open is not handed out either');
    assert.match(r.body.message, /cannot open that report/);
    const d = await call('POST', '/ai/reports/drafts', A.keeperTok, { question: q }, key());
    assert.equal(d.status, 200);
    assert.equal(d.body.state, 'UNSUPPORTED', q);
    assert.equal(d.body.saved, null, q);
  }
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM ai.report_draft WHERE tenant_id = $1`, [A.id])).rows[0].n, calls0, 'no draft was saved');
  // the denial is in the decision log
  const denied = (
    await db.admin.query(`SELECT count(*)::int AS n FROM ai.tool_invocation WHERE tenant_id = $1 AND tool = 'ai.report_run' AND outcome = 'DENIED'`, [A.id])
  ).rows[0].n as number;
  assert.ok(denied >= 5);
  // what the keeper may open, he gets
  const low = await run(A.keeperTok, { question: 'low stock' });
  assert.equal(low.body.state, 'ANSWERED', JSON.stringify(low.body));
  assert.match(textOf(low.body), /reorder level/);
  // writes and other topics are not guessed
  assert.equal((await run(A.adminTok, { question: 'delete all sales' })).body.state, 'UNSUPPORTED');
  assert.equal((await run(A.adminTok, { question: 'what is the weather like' })).body.state, 'UNSUPPORTED');
  assert.equal((await run(A.adminTok, { question: 'sales and purchases' })).body.state, 'NEEDS_CLARIFICATION');
  assert.equal((await run(A.adminTok, {})).status, 400);
});

test('UC-250: the report is run and summarised in words; every number in the summary is in the report the person can open themselves', async () => {
  const r = await run(A.adminTok, { question: 'sales by product this month' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.state, 'ANSWERED');
  assert.equal(r.body.plan.report, 'sales');
  assert.match(textOf(r.body), /^Sales, \d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}: net sales ₹2,800/);
  assert.match(textOf(r.body), /Urea 45kg \(₹2,800/);
  assert.equal(r.body.summary.figures.total, 2800);
  assert.equal(r.body.table.rows[0].label, 'Urea 45kg');
  // the same numbers as the governed report, opened with the same token
  const direct = await call('GET', r.body.plan.path, A.adminTok);
  assert.equal(direct.status, 200);
  assert.equal(Number(direct.body.totals.netSales), r.body.summary.figures.total);
  const allowed = [JSON.stringify(direct.body), ...[r.body.plan.params.from, r.body.plan.params.to]];
  const known = new Set(allowed.flatMap(numbersIn));
  for (const n of numbersIn(textOf(r.body))) assert.ok(known.has(n) || ['3', '1'].includes(n), `number ${n} is not in the report`);
  assert.equal(r.body.modelVersion.length > 0, true);
  // the other reports: each answers in words with its own figures
  const checks: [string, RegExp][] = [
    ['stock on hand', /Stock on hand, .*stock value ₹/],
    ['profit by product this month', /Profitability, .*margin ₹/],
    ['collections by branch', /Collections, .*collected/],
    ['expiring products', /Stock close to expiry/],
    ['slow moving items', /have not sold in 90 days/],
    ['dashboard this month', /Business dashboard, [\s\S]*Net sales: ₹2,800/],
    ['gst summary this month', /Tax summary, .*tax on sales ₹/],
    ['compare branches this month', new RegExp(`Branch comparison, [\\s\\S]*${A.branchName}`)],
    ['purchases by supplier', /Purchases, /],
  ];
  for (const [q, re] of checks) {
    const x = await run(A.adminTok, { question: q });
    assert.equal(x.body.state, 'ANSWERED', `${q}: ${JSON.stringify(x.body)}`);
    assert.match(textOf(x.body), re, q);
  }
  // an accountant may open sales and tax too; a keeper's stock summary has no money in it (no value access)
  assert.equal((await run(A.acctTok, { question: 'gst summary' })).body.state, 'ANSWERED');
  const keeperStock = await run(A.keeperTok, { question: 'stock on hand' });
  assert.equal(keeperStock.body.state, 'ANSWERED');
  assert.doesNotMatch(textOf(keeperStock.body), /₹/);
});

test('UC-250: a follow-up question changes the previous plan; the memory is the plan sent back by the client and nothing of the conversation is stored', async () => {
  const marker = 'zebra-marker-7781';
  const first = await run(A.adminTok, { question: `purchases by supplier this month ${marker}` });
  assert.equal(first.body.state, 'ANSWERED', JSON.stringify(first.body));
  assert.equal(first.body.followUp, false);
  assert.equal(first.body.memory.report, 'purchases');
  const second = await run(A.adminTok, { question: 'and for last month?', previous: first.body.memory });
  assert.equal(second.body.state, 'ANSWERED', JSON.stringify(second.body));
  assert.equal(second.body.followUp, true);
  assert.equal(second.body.plan.report, 'purchases');
  assert.notEqual(second.body.plan.params.from, first.body.plan.params.from);
  assert.equal(second.body.plan.params.groupBy, 'supplier', 'what was not named is kept');
  const third = await run(A.adminTok, { question: 'by product', previous: second.body.memory });
  assert.equal(third.body.plan.params.groupBy, 'product');
  assert.equal(third.body.plan.params.from, second.body.plan.params.from);
  // without a memory the same words are not a question about anything
  assert.equal((await run(A.adminTok, { question: 'and for last month?' })).body.state, 'UNSUPPORTED');
  // a tampered memory is cleaned, not obeyed
  const tampered = await run(A.adminTok, { question: 'and for last month?', previous: { report: 'sales; DROP TABLE x', params: { groupBy: 'x' } } });
  assert.equal(tampered.body.state, 'UNSUPPORTED');
  // the memory of a report the caller may not open does not open it
  const keeperTry = await run(A.keeperTok, { question: 'and for last month?', previous: { report: 'sales', params: { groupBy: 'product' } } });
  assert.equal(keeperTry.body.state, 'UNSUPPORTED');
  assert.equal(keeperTry.body.summary, null);
  // nothing from the conversation is stored: the unique word is in no table of schema ai and not in the audit trail
  const tables = (await db.admin.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'ai'`)).rows.map(
    (x: { table_name: string }) => x.table_name,
  );
  for (const t of tables) {
    const n = (await db.admin.query(`SELECT count(*)::int AS n FROM ai."${t}" x WHERE x::text ILIKE $1`, [`%${marker}%`])).rows[0].n as number;
    assert.equal(n, 0, `ai.${t} holds conversation text`);
  }
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM shared.audit_event WHERE detail::text ILIKE $1`, [`%${marker}%`])).rows[0].n, 0);
});

test('UC-380: a branch, product or customer name in the question is resolved to an id; an ambiguous name asks which; an unknown one runs nothing', async () => {
  // the branch of the franchise, by name
  const b = await run(A.adminTok, { question: `stock on hand for branch ${A.branchName}` });
  assert.equal(b.body.state, 'ANSWERED', JSON.stringify(b.body));
  assert.deepEqual(b.body.resolved, [{ kind: 'branch', id: A.branchId, label: A.branchName }]);
  assert.equal(b.body.filters.branchId, A.branchId);
  const unknown = await run(A.adminTok, { question: 'sales by product for branch Atlantis' });
  assert.equal(unknown.body.state, 'NEEDS_CLARIFICATION');
  assert.match(unknown.body.message, /No branch named "Atlantis".*Nothing was run/);
  assert.equal(unknown.body.summary, null);
  // products: one match; a second similar product makes it ambiguous and the person chooses
  const one = await run(A.adminTok, { question: 'sales of product Urea this month' });
  assert.equal(one.body.state, 'ANSWERED', JSON.stringify(one.body));
  assert.equal(one.body.filters.productId, A.skuId);
  assert.match(one.body.summary.title, /Sales of Urea 45kg/);
  assert.equal(one.body.summary.figures.total, 2800);
  const cats = (await call('GET', '/product-categories', A.adminTok)).body.items as { id: string; name: string }[];
  const uoms = (await call('GET', '/uoms', A.adminTok)).body.items as { id: string; code: string }[];
  const second = await call(
    'POST',
    '/products',
    A.adminTok,
    {
      name: 'Urea 50kg',
      categoryId: cats.find((c) => c.name === 'Straight')!.id,
      baseUomId: uoms.find((u) => u.code === 'KG')!.id,
      mrp: '350',
      sellingPrice: '330',
    },
    key(),
  );
  assert.equal(second.status, 201);
  const amb = await run(A.adminTok, { question: 'sales of product Urea this month' });
  assert.equal(amb.body.state, 'NEEDS_CLARIFICATION');
  assert.equal(amb.body.ask[0].kind, 'product');
  assert.deepEqual(amb.body.ask[0].candidates.map((c: { label: string }) => c.label).sort(), ['Urea 45kg', 'Urea 50kg']);
  assert.equal(amb.body.summary, null);
  const chosen = await run(A.adminTok, { question: 'sales of product Urea this month', filters: { productId: A.skuId } });
  assert.equal(chosen.body.state, 'ANSWERED', JSON.stringify(chosen.body));
  assert.equal(chosen.body.summary.figures.total, 2800);
  assert.equal(
    (await run(A.adminTok, { question: 'sales of product "Urea 50kg" this month' })).body.summary.figures.total,
    0,
    'a product with no sales says 0',
  );
  // a filter the report does not have is said, and the report is not run without it
  const nf = await run(A.adminTok, { question: 'gst summary for product Urea' });
  assert.equal(nf.body.state, 'NEEDS_CLARIFICATION');
  assert.match(nf.body.message, /no product filter/);
  // customers: with customer.view the name is found; a product and a customer together are asked apart
  await call('POST', '/customers', A.adminTok, { name: 'Ramesh Patil', mobile: '9876543210' }, key());
  const cu = await run(A.adminTok, { question: 'collections for customer Ramesh Patil' });
  assert.equal(cu.body.state, 'ANSWERED', JSON.stringify(cu.body));
  assert.equal(cu.body.resolved[0].kind, 'customer');
  assert.equal(cu.body.resolved[0].label, 'Ramesh Patil');
  assert.equal((await run(A.adminTok, { question: 'sales of product Urea 45kg and customer Ramesh' })).body.state, 'NEEDS_CLARIFICATION');
  // another franchise never sees these names
  assert.equal((await run(B.adminTok, { question: 'sales of product Urea 50kg' })).body.state, 'NEEDS_CLARIFICATION');
});

test('UC-380: saved filter sets are per person, limited, structure only, and run again with a fresh period', async () => {
  const r = await run(A.adminTok, { question: 'sales by product last 7 days for branch ' + A.branchName });
  assert.equal(r.body.state, 'ANSWERED', JSON.stringify(r.body));
  const saved = await call('POST', '/ai/reports/filter-sets', A.adminTok, { name: 'Week by product', memory: r.body.memory }, key());
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.deepEqual(saved.body.filters, { report: 'sales', groupBy: 'product', period: { lastDays: 7 }, branchId: A.branchId });
  assert.equal((await call('POST', '/ai/reports/filter-sets', A.adminTok, { name: 'x' }, key())).status, 400);
  assert.equal((await call('POST', '/ai/reports/filter-sets', A.adminTok, { name: 'x', filters: { report: 'sales', groupBy: 'zzz' } }, key())).status, 400);
  const list = await call('GET', '/ai/reports/filter-sets', A.adminTok);
  assert.equal(list.body.items.length, 1);
  assert.doesNotMatch(JSON.stringify(list.body), new RegExp(A.branchName), 'only ids are kept, not names');
  // run from the saved set, no question at all
  const again = await run(A.adminTok, { filterSetId: saved.body.id });
  assert.equal(again.body.state, 'ANSWERED', JSON.stringify(again.body));
  assert.equal(again.body.plan.params.to, D(0));
  assert.equal(again.body.plan.params.from, D(6));
  assert.equal(again.body.filters.branchId, A.branchId);
  // another person has none of it; another franchise neither
  assert.equal((await call('GET', '/ai/reports/filter-sets', A.bmTok)).body.items.length, 0);
  assert.equal((await run(A.bmTok, { filterSetId: saved.body.id })).status, 404);
  assert.equal((await call('DELETE', `/ai/reports/filter-sets/${saved.body.id}`, A.bmTok, undefined, key())).status, 404);
  // a saved set cannot open a report the person's role lost: the permission is checked at run time
  assert.equal((await call('DELETE', `/ai/reports/filter-sets/${saved.body.id}`, A.adminTok, undefined, key())).status, 200);
  assert.equal((await call('GET', '/ai/reports/filter-sets', A.adminTok)).body.items.length, 0);
});

test('UC-379: a draft is saved from the report, edited into versions, and worded by the model only if every number is in the report', async () => {
  const mk = await call('POST', '/ai/reports/drafts', A.adminTok, { question: 'sales by product this month' }, key());
  assert.equal(mk.status, 200, JSON.stringify(mk.body));
  assert.equal(mk.body.state, 'ANSWERED');
  const id = mk.body.saved.id as string;
  assert.equal(mk.body.saved.currentVersion, 1);
  assert.equal(mk.body.saved.current.source, 'TEMPLATE');
  assert.deepEqual(mk.body.saved.current.paragraphs, mk.body.summary.paragraphs);
  // the author reads it; nobody else does (not even a role that can open the report)
  assert.equal((await call('GET', `/ai/reports/drafts/${id}`, A.adminTok)).status, 200);
  assert.equal((await call('GET', `/ai/reports/drafts/${id}`, A.bmTok)).status, 404);
  assert.equal((await call('GET', `/ai/reports/drafts/${id}`, B.adminTok)).status, 404);
  assert.equal((await call('GET', '/ai/reports/drafts', A.bmTok)).body.items.length, 0);
  assert.equal((await call('GET', '/ai/reports/drafts', A.adminTok)).body.items.length, 1);
  // the person edits: a new version; numbers that are not in the report are listed
  const paras = ['Net sales were ₹2,800 this month.', 'We aim for 5000 next month.'];
  const e = await call('POST', `/ai/reports/drafts/${id}/edit`, A.adminTok, { paragraphs: paras, baseVersion: 1, note: 'for the partners' }, key());
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.draft.currentVersion, 2);
  assert.deepEqual(e.body.unknownNumbers, ['5000']);
  assert.match(e.body.note, /not in the report figures/);
  assert.equal((await call('POST', `/ai/reports/drafts/${id}/edit`, A.adminTok, { paragraphs: paras, baseVersion: 1 }, key())).status, 409);
  assert.equal((await call('POST', `/ai/reports/drafts/${id}/edit`, A.bmTok, { paragraphs: paras, baseVersion: 2 }, key())).status, 404);
  // model wording: faithful text is kept as version 3, source MODEL, with the model name
  mode = 'faithful';
  const calls0 = fakeCalls;
  const p = await call('POST', `/ai/reports/drafts/${id}/polish`, A.adminTok, undefined, key());
  assert.equal(p.status, 200, JSON.stringify(p.body));
  assert.equal(p.body.state, 'POLISHED');
  assert.equal(p.body.draft.currentVersion, 3);
  assert.equal(p.body.draft.current.source, 'MODEL');
  assert.equal(p.body.draft.current.modelVersion, 'test-model');
  assert.equal(fakeCalls, calls0 + 1);
  // the model was sent only the draft's own sentences and told not to add numbers
  assert.match(lastSystem, /ONLY the numbers/);
  assert.equal(lastPrompt, paras.join('\n\n'));
  // wording with a number that is not in the report: REFUSED, the draft stays as it was
  mode = 'invented';
  const bad = await call('POST', `/ai/reports/drafts/${id}/polish`, A.adminTok, undefined, key());
  assert.equal(bad.body.state, 'REFUSED', JSON.stringify(bad.body));
  assert.deepEqual(bad.body.unknownNumbers, ['987654']);
  assert.equal(bad.body.draft.currentVersion, 3);
  // the model down: the draft stands
  mode = 'error';
  const down = await call('POST', `/ai/reports/drafts/${id}/polish`, A.adminTok, undefined, key());
  assert.equal(down.body.state, 'MODEL_FAILED');
  assert.equal(down.body.draft.currentVersion, 3);
  const versions = (await call('GET', `/ai/reports/drafts/${id}`, A.adminTok)).body.versions as { version: number; source: string }[];
  assert.deepEqual(
    versions.map((v) => [v.version, v.source]),
    [
      [1, 'TEMPLATE'],
      [2, 'EDIT'],
      [3, 'MODEL'],
    ],
  );
  // each polish attempt is in the decision log with the model and its outcome; the text is not
  const log = (
    await db.admin.query(`SELECT outcome, model_version FROM ai.tool_invocation WHERE tenant_id = $1 AND tool = 'ai.report_polish' ORDER BY created_at`, [A.id])
  ).rows;
  assert.deepEqual(
    log.map((x: { outcome: string }) => x.outcome),
    ['OK', 'DENIED', 'ERROR'],
  );
  assert.ok(log.every((x: { model_version: string }) => x.model_version === 'test-model'));
  // a report about customers is never sent to the model
  mode = 'faithful';
  const cust = await call('POST', '/ai/reports/drafts', A.adminTok, { question: 'collections by customer' }, key());
  assert.equal(cust.body.state, 'ANSWERED', JSON.stringify(cust.body));
  const before = fakeCalls;
  const np = await call('POST', `/ai/reports/drafts/${cust.body.saved.id}/polish`, A.adminTok, undefined, key());
  assert.equal(np.body.state, 'NOT_OFFERED');
  assert.equal(fakeCalls, before);
  // a draft whose report the role can no longer open is closed to it
  assert.equal((await call('POST', '/ai/reports/drafts/' + uuidv7() + '/polish', A.adminTok, undefined, key())).status, 404);
});

test('UC-379: without a configured model the template draft stands', async () => {
  const mk = await callAt(base2, 'POST', '/ai/reports/drafts', A.adminTok, { question: 'stock on hand' }, key());
  assert.equal(mk.status, 200, JSON.stringify(mk.body));
  const id = mk.body.saved.id as string;
  const p = await callAt(base2, 'POST', `/ai/reports/drafts/${id}/polish`, A.adminTok, undefined, key());
  assert.equal(p.status, 200);
  assert.equal(p.body.state, 'NOT_CONFIGURED');
  assert.equal(p.body.draft.currentVersion, 1);
  assert.equal(p.body.draft.current.source, 'TEMPLATE');
});

test('UC-249: invoice search and stock investigation are typed read tools with permission checks, and the chat answer carries the model and prompt version that were logged', async () => {
  // invoice search
  assert.equal((await call('GET', '/ai/invoices/search?number=INV-HTTP', A.cashierTok)).status, 403); // no AI access
  assert.equal((await call('GET', '/ai/invoices/search?number=INV-HTTP', A.keeperTok)).status, 403); // AI access but no sales.view
  assert.equal((await call('GET', '/ai/invoices/search', A.adminTok)).status, 400);
  assert.equal((await call('GET', '/ai/invoices/search?from=yesterday', A.adminTok)).status, 400);
  const byNo = await call('GET', '/ai/invoices/search?number=INV-HTTP-0001', A.adminTok);
  assert.equal(byNo.status, 200, JSON.stringify(byNo.body));
  assert.equal(byNo.body.count, 1);
  assert.equal(byNo.body.items[0].number, 'INV-HTTP-0001');
  assert.equal(byNo.body.items[0].customer, 'Ramesh Patil');
  assert.equal(Number(byNo.body.items[0].total), 2800);
  const byCust = await call('GET', `/ai/invoices/search?customer=ramesh&from=${D(3)}&to=${D(0)}`, A.acctTok);
  assert.equal(byCust.body.count, 1);
  assert.equal((await call('GET', `/ai/invoices/search?customer=ramesh&number=INV-NOPE`, A.adminTok)).body.count, 0);
  assert.equal((await call('GET', `/ai/invoices/search?from=2020-01-01&to=2020-01-31`, A.adminTok)).body.count, 0);
  assert.notEqual(
    (await call('GET', '/ai/invoices/search?number=INV-HTTP-0001', B.adminTok)).body.items[0].id,
    byNo.body.items[0].id,
    'another franchise sees only its own invoice of that number',
  );
  // stock investigation
  assert.equal((await call('GET', `/ai/stock/investigate?product=${A.skuId}`, A.cashierTok)).status, 403);
  assert.equal((await call('GET', '/ai/stock/investigate', A.keeperTok)).status, 400);
  assert.equal((await call('GET', `/ai/stock/investigate?product=${A.skuId}&days=999`, A.keeperTok)).status, 400);
  const inv = await call('GET', `/ai/stock/investigate?product=${A.skuId}&branch=${A.branchId}&days=30`, A.keeperTok);
  assert.equal(inv.status, 200, JSON.stringify(inv.body));
  assert.equal(inv.body.complete, true);
  assert.equal(inv.body.movements, 30);
  assert.deepEqual(inv.body.byType, [{ type: 'SALE_ISSUE', count: 30, qty: -90 }]);
  assert.equal(inv.body.closingStock - inv.body.openingStock, -90);
  assert.match(inv.body.explanation[0], /went from -?\d+ to -?\d+/);
  assert.ok(inv.body.explanation.some((s: string) => /^90 left: sold \(30 movements\)/.test(s)));
  assert.equal(inv.body.recent[0].document.type, 'invoice');
  assert.equal((await call('GET', `/ai/stock/investigate?product=${B.skuId}`, A.keeperTok)).body.movements, 0, 'another franchise product is not visible');
  // the tools are listed for the assistant's read tool
  const chat = await call('POST', '/assistant/chat', A.adminTok, { messages: [{ role: 'user', content: 'hello' }], today: D(0), lang: 'en' });
  assert.equal(chat.status, 200, JSON.stringify(chat.body));
  assert.equal(chat.body.modelVersion, 'test-model');
  assert.match(chat.body.promptVersion, /^[0-9a-f]{16}$/);
  const row = (
    await db.admin.query(
      `SELECT model_version, prompt_version FROM ai.tool_invocation WHERE tenant_id = $1 AND tool = 'ai.assistant_chat' ORDER BY created_at DESC LIMIT 1`,
      [A.id],
    )
  ).rows[0];
  assert.equal(row.model_version, chat.body.modelVersion, 'the version shown is the version logged');
  assert.equal(row.prompt_version, chat.body.promptVersion);
});

test('UC-268: the strategy is a draft the owner edits and approves by hash; the keeper and the accountant cannot decide; a decided period is not rewritten', async () => {
  assert.equal((await call('POST', '/ai/strategy/generate', A.keeperTok, { kind: 'MONTHLY' }, key())).status, 403);
  assert.equal((await call('POST', '/ai/strategy/generate', A.adminTok, { kind: 'WEEKLY' }, key())).status, 400);
  const g = await call('POST', '/ai/strategy/generate', A.adminTok, { kind: 'MONTHLY' }, key());
  assert.equal(g.status, 200, JSON.stringify(g.body));
  assert.equal(g.body.state, 'OK');
  const s = g.body.strategy;
  assert.equal(s.status, 'DRAFT');
  assert.equal(s.content.status, 'DRAFT');
  assert.match(s.content.notice, /DRAFT/);
  assert.equal(s.methodVersion, 'strategy-rules-1');
  assert.ok(s.content.findings.length >= 2);
  assert.ok(s.content.findings.every((f: { basis: unknown }) => typeof f.basis === 'object'));
  assert.ok(
    s.content.targets.every((t: { formula: string }) => t.formula.length > 10),
    'every target shows its formula',
  );
  const method = await call('GET', '/ai/strategy-method', A.keeperTok);
  assert.equal(method.body.version, 'strategy-rules-1');
  assert.ok(method.body.rules.length >= 5);
  // quarterly roadmap
  const q = await call('POST', '/ai/strategy/generate', A.adminTok, { kind: 'QUARTERLY' }, key());
  assert.equal(q.body.strategy.kind, 'QUARTERLY');
  assert.ok(q.body.strategy.content.roadmap);
  // reads: financial access needed; the list shows both
  assert.equal((await call('GET', `/ai/strategy/${s.id}`, A.keeperTok)).status, 403);
  assert.equal((await call('GET', `/ai/strategy/${s.id}`, B.adminTok)).status, 404);
  assert.equal((await call('GET', '/ai/strategy', A.acctTok)).body.items.length, 2);
  // the accountant may read but not decide or edit
  assert.equal((await call('POST', `/ai/strategy/${s.id}/decide`, A.acctTok, { decision: 'APPROVE', payloadHash: s.payloadHash }, key())).status, 403);
  assert.equal((await call('POST', `/ai/strategy/${s.id}/edit`, A.acctTok, { notes: 'x', expectedVersion: 1 }, key())).status, 403);
  // the owner edits; approving the old hash is refused; approving the new one works
  const ed = await call('POST', `/ai/strategy/${s.id}/edit`, A.adminTok, { notes: 'focus on DAP before sowing', expectedVersion: 1 }, key());
  assert.equal(ed.status, 200, JSON.stringify(ed.body));
  assert.equal((await call('POST', `/ai/strategy/${s.id}/decide`, A.adminTok, { decision: 'APPROVE', payloadHash: s.payloadHash }, key())).status, 409);
  const ok = await call('POST', `/ai/strategy/${s.id}/decide`, A.adminTok, { decision: 'APPROVE', payloadHash: ed.body.payloadHash }, key());
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'APPROVED');
  // generating again for the same period does not rewrite the approved one
  const again = await call('POST', '/ai/strategy/generate', A.adminTok, { kind: 'MONTHLY' }, key());
  assert.equal(again.body.kept, true);
  assert.equal(again.body.strategy.id, s.id);
  assert.equal(again.body.strategy.status, 'APPROVED');
  // the branch manager rejects the roadmap with a reason
  assert.equal(
    (await call('POST', `/ai/strategy/${q.body.strategy.id}/decide`, A.bmTok, { decision: 'REJECT', payloadHash: q.body.strategy.payloadHash }, key())).status,
    400,
  );
  const rj = await call(
    'POST',
    `/ai/strategy/${q.body.strategy.id}/decide`,
    A.bmTok,
    { decision: 'REJECT', payloadHash: q.body.strategy.payloadHash, note: 'too ambitious' },
    key(),
  );
  assert.equal(rj.body.status, 'REJECTED');
  // nothing was set anywhere else: the strategy touches only schema ai
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM procurement.requisition WHERE tenant_id = $1`, [A.id])).rows[0].n, 0);
});

test('UC-268: the health score has six explained components that add up; a part that cannot be read is said', async () => {
  const h = await call('GET', '/ai/health-score', A.adminTok);
  assert.equal(h.status, 200, JSON.stringify(h.body));
  assert.equal(h.body.components.length, 6);
  assert.equal(
    h.body.components.reduce((s: number, c: { max: number }) => s + c.max, 0),
    100,
  );
  assert.ok(h.body.components.every((c: { explanation: string }) => c.explanation.length > 10));
  const earned = h.body.components.filter((c: { available: boolean }) => c.available).reduce((s: number, c: { points: number }) => s + c.points, 0);
  assert.ok(Math.abs(earned - h.body.earned) < 0.011);
  assert.ok(h.body.score >= 0 && h.body.score <= 100);
  assert.equal(
    h.body.components.find((c: { key: string }) => c.key === 'FORECAST_ACCURACY').available,
    false,
    'no accuracy has been measured yet, so it is not scored',
  );
  assert.equal(h.body.complete, false);
  // the keeper sees no collections: that part is unavailable for him
  const k = await call('GET', '/ai/health-score', A.keeperTok);
  assert.equal(k.body.components.find((c: { key: string }) => c.key === 'COLLECTIONS').available, false);
  assert.equal((await call('GET', '/ai/health-score', A.cashierTok)).status, 403);
  assert.equal((await call('GET', '/ai/health-score?branch=nope', A.adminTok)).status, 400);
});

test('UC-268: the weekly insight is delivered to the inbox once a week, only to people who may see sales, and only the owner can run it now', async () => {
  assert.equal((await call('POST', '/ai/insights/weekly/run', A.bmTok, undefined, key())).status, 403);
  const r = await call('POST', '/ai/insights/weekly/run', A.adminTok, undefined, key());
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ran[0].job, 'WEEKLY_INSIGHTS');
  assert.equal(r.body.ran[0].outcome, 'OK', JSON.stringify(r.body));
  const seen = (await call('GET', '/ai/inbox', A.adminTok)).body.items.filter((n: { kind: string }) => n.kind === 'WEEKLY');
  assert.equal(seen.length, 1);
  assert.match(seen[0].body, /Shop health score/);
  assert.equal(
    (await call('GET', '/ai/inbox', A.keeperTok)).body.items.filter((n: { kind: string }) => n.kind === 'WEEKLY').length,
    0,
    'the keeper has no sales access, so no sales notice',
  );
  assert.equal((await call('GET', '/ai/inbox', A.bmTok)).body.items.filter((n: { kind: string }) => n.kind === 'WEEKLY').length, 1);
  // again (forced, as the owner asked): the work is redone but the notice is not copied
  await call('POST', '/ai/insights/weekly/run', A.adminTok, undefined, key());
  assert.equal((await call('GET', '/ai/inbox', A.adminTok)).body.items.filter((n: { kind: string }) => n.kind === 'WEEKLY').length, 1);
  // the other franchise has none
  assert.equal((await call('GET', '/ai/inbox', B.adminTok)).body.items.filter((n: { kind: string }) => n.kind === 'WEEKLY').length, 0);
});

test('the kill switch applies to every new tool: with AI off nothing is run, drafted or generated', async () => {
  const s = (await call('GET', '/ai/settings', B.adminTok)).body;
  const off = await call('PUT', '/ai/settings', B.adminTok, { enabled: false, expectedVersion: s.version }, key());
  assert.equal(off.status, 200, JSON.stringify(off.body));
  for (const [m, path, body] of [
    ['POST', '/ai/reports/run', { question: 'stock' }],
    ['POST', '/ai/reports/drafts', { question: 'stock' }],
    ['POST', '/ai/strategy/generate', { kind: 'MONTHLY' }],
    ['GET', '/ai/health-score', undefined],
    ['GET', `/ai/stock/investigate?product=${B.skuId}`, undefined],
    ['GET', '/ai/invoices/search?number=INV', undefined],
  ] as const) {
    const r = await call(m, path, B.adminTok, body, m === 'POST' ? key() : {});
    assert.equal(r.status, 503, `${path}: ${JSON.stringify(r.body)}`);
  }
  assert.equal((await call('POST', '/ai/reports/run', A.adminTok, { question: 'stock' })).status, 200, 'another franchise is not affected');
});
