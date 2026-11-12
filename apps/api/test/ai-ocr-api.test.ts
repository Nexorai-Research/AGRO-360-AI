import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { SYSTEM_ROLES } from '#identity';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import { catalogueProvisioner } from '#catalogue';
import { financeProvisioner } from '#finance';
import { NO_ACCESS, NO_LIMITS, approveOrder, createGrn, createOrder, createSupplier, receiveGrn, submitOrder } from '#procurement';
import { gstinCheckChar } from '#ai';
import type { VisionProvider } from '#ai';
import { createApp } from '../src/app.ts';
import { anthropicVisionProvider, jsonFromText } from '../src/vision-provider.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// UC-266 / UC-G10 / UC-G09 over the real app with a scripted fake vision service: the AI reads, validates and suggests; a person edits and confirms; the only thing created in another module is a
// DRAFT purchase bill (never posted), a document filed in the M03 library, or a prefilled product form (nothing in the catalogue).
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SECRET = 'api-ocr-secret-'.padEnd(40, 'x');
const GST = '27AAACC1234F1Z' + gstinCheckChar('27AAACC1234F1Z');

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let app2: Awaited<ReturnType<typeof createApp>>;
let base: string;
let base2: string;
let priv: CryptoKey;
interface F {
  id: string;
  adminTok: string;
  cashierTok: string;
  branchId: string;
  supplierId: string;
  grnLineId: string;
}
let A: F;
let B: F;

const fld = (value: string | null, confidence = 0.95) => ({ value, confidence: value === null ? 0 : confidence });
const invoice = (over: Record<string, unknown> = {}) => ({
  supplierName: fld('Coromandel Agro Pvt Ltd'),
  supplierGstin: fld(GST),
  invoiceNo: fld('INV-1001'),
  invoiceDate: fld('10/06/2026'),
  subtotal: fld('2000.00'),
  taxTotal: fld('100.00'),
  total: fld('2100.00'),
  lines: [
    {
      description: fld('Test Receipt Product 1 kg'),
      hsn: fld('3808'),
      qty: fld('10'),
      unit: fld('KG'),
      rate: fld('200'),
      taxPct: fld('5'),
      amount: fld('2000'),
    },
  ],
  ...over,
});
const labelRaw = () => ({
  productName: fld('Confidor 100 ml'),
  brand: fld('Confidor'),
  manufacturer: fld('Bayer CropScience'),
  batchNo: fld('B123'),
  mfgDate: fld('06/2026'),
  expiryDate: fld('05/2028'),
  composition: fld('Imidacloprid 17.8% SL'),
  packSize: fld('100 ml'),
  mrp: fld('Rs. 450'),
  registrationNo: fld('CIR-12345/2010', 0.6),
  licenceNo: fld(null),
});
/** What the fake service answers for the scenario named inside the file. */
const script: Record<string, () => unknown> = {
  'inv-ok': () => invoice(),
  'inv-same-no': () => invoice(),
  'inv-bad-total': () => invoice({ total: fld('2500.00') }),
  'inv-unknown-supplier': () => invoice({ supplierGstin: fld('29AAAAA0000A1Z' + gstinCheckChar('29AAAAA0000A1Z')) }),
  'label-ok': labelRaw,
  'class-licence': () => ({ category: 'LICENCE', confidence: 0.92, reason: 'Pesticide licence heading' }),
};
const fake: { calls: number; down: boolean } = { calls: 0, down: false };
const vision: VisionProvider = {
  source: 'fake-vision',
  async extract({ bytes }) {
    fake.calls++;
    if (fake.down) throw new DomainError('VISION_UNAVAILABLE', 'the vision service could not be reached');
    const text = Buffer.from(bytes).toString('latin1');
    const key = Object.keys(script).find((k) => text.includes(`[${k}]`));
    return { raw: key ? script[key]!() : { category: 'OTHER', confidence: 0.4 } };
  },
};
/** A tiny PDF whose body names the scenario, so each scenario is a different file. */
const pdf = (scenario: string, salt = ''): string => Buffer.from(`%PDF-1.4\n% [${scenario}] ${salt}\n%%EOF`).toString('base64');

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
interface Resp {
  status: number;
  headers: Headers;
  body: any;
}
async function call(method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}, root = base): Promise<Resp> {
  const res = await fetch(`${root}/api/v1${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });
const count = async (sql: string, v: unknown[]): Promise<number> => Number((await db.admin.query(sql, v)).rows[0].n);

async function franchise(withReceipt: boolean): Promise<F> {
  const plan = await publishedPlan(db, `AIO${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner).register(catalogueProvisioner).register(financeProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const branchId = (await db.admin.query(`SELECT id::text FROM org.branch WHERE tenant_id = $1 ORDER BY seq LIMIT 1`, [id])).rows[0].id as string;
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
  const f: F = {
    id,
    adminTok,
    cashierTok: await token({ tid: id, roles: ['cashier'] }, await mk('cash1', '9000000002', 'cashier')),
    branchId,
    supplierId: '',
    grnLineId: '',
  };
  if (!withReceipt) return f;
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [id]);
  const warehouseId = (await db.admin.query(`SELECT id::text FROM org.warehouse WHERE tenant_id = $1 AND branch_id = $2 ORDER BY code LIMIT 1`, [id, branchId]))
    .rows[0].id as string;
  const cats = (await call('GET', '/product-categories', adminTok)).body.items as { id: string; name: string }[];
  const uoms = (await call('GET', '/uoms', adminTok)).body.items as { id: string; code: string }[];
  const p = await call(
    'POST',
    '/products',
    adminTok,
    {
      name: 'Test Receipt Product 1 kg',
      categoryId: cats.find((c) => c.name === 'Straight')!.id,
      baseUomId: uoms.find((u) => u.code === 'KG')!.id,
      mrp: '250',
      sellingPrice: '210',
    },
    key(),
  );
  assert.equal(p.status, 201, JSON.stringify(p.body));
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST5', 'GST 5%', 'GST', 5, '2020-01-01')`,
    [id, uuidv7()],
  );
  await db.admin.query(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2020-01-01', 'GST5')`, [
    id,
    uuidv7(),
    p.body.id,
  ]);
  const as = (actorId: string) => ({ ...ctx, actorId });
  const officer = uuidv7();
  const sup = await withTenant(db.app, as(officer), (tx) =>
    createSupplier(tx, { name: 'Coromandel Agro Pvt Ltd', gstin: GST, stateCode: '27', creditDays: 30 }),
  );
  f.supplierId = sup.id;
  const po = await withTenant(db.app, as(officer), (tx) =>
    createOrder(tx, { branchId, supplierId: sup.id, warehouseId, orderDate: '2026-06-01', lines: [{ skuId: p.body.id, qty: '10', rate: '200' }] }),
  );
  await withTenant(db.app, as(officer), (tx) => submitOrder(tx, NO_LIMITS, po.id, undefined));
  const ap = await withTenant(db.app, as(uuidv7()), (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po.id, {}, undefined));
  const g = await withTenant(db.app, as(officer), (tx) =>
    createGrn(tx, {
      poId: ap.id,
      receiptDate: '2026-06-10',
      lines: [{ poLineId: ap.lines[0]!.id, receivedQty: '10', batchNo: 'OCR-1', mfgDate: '2026-06-01', expiryDate: '2028-06-01' }],
    }),
  );
  const rg = await withTenant(db.app, as(officer), (tx) => receiveGrn(tx, g.id));
  f.grnLineId = rg.lines[0]!.id;
  return f;
}

before(async () => {
  db = await createTestDb();
  const pair = await generateKeyPair('RS256');
  priv = pair.privateKey;
  const common = {
    pool: db.app,
    platformPool: db.platform,
    tenantGateTtlMs: 0,
    accessTtlMs: 0,
    tokenRoleFallback: false,
    aiSecret: SECRET,
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
  };
  app = await createApp({ ...common, vision });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  app2 = await createApp(common); // no vision service configured
  await app2.listen(0);
  base2 = (await app2.getUrl()).replace('[::1]', 'localhost');
  A = await franchise(true);
  B = await franchise(false);
});
after(async () => {
  await app.close();
  await app2.close();
  await db.drop();
});

const up = (f: F, path: string, scenario: string, over: Record<string, unknown> = {}, root = base, salt = '') =>
  call('POST', path, f.adminTok, { filename: `${scenario}.pdf`, contentBase64: pdf(scenario, salt), branchId: f.branchId, ...over }, key(), root);

test('permissions and validation: 401, a cashier has no AI access, bad input is 400 with the field, another franchise sees nothing', async () => {
  assert.equal((await call('POST', '/ai/ocr/purchase-bill', null, {})).status, 401);
  assert.equal((await up(A, '/ai/ocr/purchase-bill', 'inv-ok', {}, base)).status, 201);
  const c = await call('POST', '/ai/ocr/purchase-bill', A.cashierTok, { filename: 'a.pdf', contentBase64: pdf('inv-ok'), branchId: A.branchId }, key());
  assert.equal(c.status, 403);
  assert.equal((await call('GET', '/ai/ocr/documents', A.cashierTok)).status, 403);
  const noBranch = await call('POST', '/ai/ocr/purchase-bill', A.adminTok, { filename: 'a.pdf', contentBase64: pdf('inv-ok', 'x') }, key());
  assert.equal(noBranch.status, 400);
  assert.equal(noBranch.body.errors[0].field, 'branchId');
  const notPdf = await up(A, '/ai/ocr/purchase-bill', 'inv-ok', { contentBase64: Buffer.from('just text').toString('base64') });
  assert.equal(notPdf.status, 400);
  assert.equal(notPdf.body.errors[0].field, 'contentBase64');
  assert.equal((await up(A, '/ai/ocr/purchase-bill', 'inv-ok', { filename: '../x.pdf' })).status, 400);
  assert.equal((await up(A, '/ai/ocr/purchase-bill', 'inv-ok', { contentBase64: '!!!' })).status, 400);
  // another franchise: an unknown branch is 404, and it cannot see or touch the first one's documents
  const own = (await call('GET', '/ai/ocr/documents', A.adminTok)).body.items[0];
  assert.equal((await call('GET', `/ai/ocr/documents/${own.id}`, B.adminTok)).status, 404);
  assert.equal((await call('POST', `/ai/ocr/documents/${own.id}/confirm`, B.adminTok, { expectedVersion: 1 }, key())).status, 404);
  assert.deepEqual((await call('GET', '/ai/ocr/documents', B.adminTok)).body.items, []);
  assert.equal((await up(B, '/ai/ocr/purchase-bill', 'inv-ok', { branchId: A.branchId })).status, 404);
});

test('invoice to DRAFT bill: read with confidence, validated, original kept 8 years in the library, reviewed, confirmed into a draft that is not posted (UC-266)', async () => {
  const before = fake.calls;
  const r = await up(A, '/ai/ocr/purchase-bill', 'inv-ok', {}, base, 'flow');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const d = r.body.document;
  assert.equal(r.body.duplicate, false);
  assert.equal(fake.calls, before + 1);
  assert.equal(d.status, 'REVIEW');
  assert.equal(d.provider, 'fake-vision');
  assert.equal(d.extracted.fields.invoiceNo.value, 'INV-1001');
  assert.equal(d.extracted.fields.invoiceNo.confidence, 0.95);
  assert.equal(d.validation.ok, true, JSON.stringify(d.validation));
  // the original is in the M03 library under INVOICE, with the 8-year retention in the note, and not held twice
  assert.ok(d.orgDocumentId);
  const od = (await db.admin.query(`SELECT category, notes FROM org.document WHERE tenant_id = $1 AND id = $2`, [A.id, d.orgDocumentId])).rows[0];
  assert.equal(od.category, 'INVOICE');
  assert.match(od.notes, /Keep until \d{4}-\d{2}-\d{2} \(8 years\)/);
  const row = (await db.admin.query(`SELECT content, to_char(retain_until,'YYYY') AS y FROM ai.ocr_document WHERE tenant_id = $1 AND id = $2`, [A.id, d.id]))
    .rows[0];
  assert.equal(row.content, null);
  assert.equal(Number(row.y), new Date().getFullYear() + 8);
  // the same file again is the same record and no second read is paid for
  const again = await up(A, '/ai/ocr/purchase-bill', 'inv-ok', {}, base, 'flow');
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.document.id, d.id);
  assert.equal(fake.calls, before + 1);
  // the purchase side: the supplier matched by GSTIN, the receipt line and the suggested match
  const g = await call('GET', `/ai/ocr/documents/${d.id}`, A.adminTok);
  assert.equal(g.body.purchase.supplier.id, A.supplierId);
  assert.equal(g.body.purchase.candidates[0].grnLineId, A.grnLineId);
  assert.equal(g.body.purchase.matches[0].suggestion.grnLineId, A.grnLineId);
  // a wrong quantity edited by the person is caught by the arithmetic and cannot be confirmed
  const bad = await call('PUT', `/ai/ocr/documents/${d.id}/review`, A.adminTok, { expectedVersion: 1, lines: [{ qty: '12' }] }, key());
  assert.equal(bad.status, 200);
  assert.equal(bad.body.validation.ok, false);
  assert.equal(bad.body.extracted.lines[0].qty.confidence, 1, "an edited value is a person's value");
  const refused = await call(
    'POST',
    `/ai/ocr/documents/${d.id}/confirm`,
    A.adminTok,
    { expectedVersion: 2, supplierId: A.supplierId, lines: [{ line: 0, grnLineId: A.grnLineId }] },
    key(),
  );
  assert.equal(refused.status, 400);
  assert.ok(refused.body.errors.some((e: any) => e.field === 'lines[0].amount'));
  assert.equal(await count(`SELECT count(*) AS n FROM procurement.purchase_bill WHERE tenant_id = $1`, [A.id]), 0);
  // stale version, unknown field
  assert.equal((await call('PUT', `/ai/ocr/documents/${d.id}/review`, A.adminTok, { expectedVersion: 1, fields: { invoiceNo: 'X' } }, key())).status, 409);
  assert.equal((await call('PUT', `/ai/ocr/documents/${d.id}/review`, A.adminTok, { expectedVersion: 2, fields: { colour: 'red' } }, key())).status, 400);
  // corrected back, confirmed: a DRAFT bill, no number, nothing booked
  const fixed = await call('PUT', `/ai/ocr/documents/${d.id}/review`, A.adminTok, { expectedVersion: 2, lines: [{ qty: '10' }] }, key());
  assert.equal(fixed.body.validation.ok, true);
  assert.equal(
    (await call('POST', `/ai/ocr/documents/${d.id}/confirm`, A.adminTok, { expectedVersion: 3, supplierId: A.supplierId, lines: [] }, key())).status,
    400,
    'every invoice line needs its receipt line',
  );
  const ok = await call(
    'POST',
    `/ai/ocr/documents/${d.id}/confirm`,
    A.adminTok,
    { expectedVersion: 3, supplierId: A.supplierId, lines: [{ line: 0, grnLineId: A.grnLineId }] },
    key(),
  );
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.bill.status, 'DRAFT');
  assert.equal(ok.body.document.status, 'CONFIRMED');
  const bill = (
    await db.admin.query(
      `SELECT status, posted_at, supplier_invoice_no, total::text AS total FROM procurement.purchase_bill WHERE tenant_id = $1 AND id = $2`,
      [A.id, ok.body.bill.id],
    )
  ).rows[0];
  assert.equal(bill.status, 'DRAFT');
  assert.equal(bill.posted_at, null);
  assert.equal(bill.supplier_invoice_no, 'INV-1001');
  assert.equal(Number(bill.total), 2100);
  assert.equal(await count(`SELECT count(*) AS n FROM procurement.purchase_bill WHERE tenant_id = $1 AND status = 'POSTED'`, [A.id]), 0);
  // decided means decided
  assert.equal(
    (
      await call(
        'POST',
        `/ai/ocr/documents/${d.id}/confirm`,
        A.adminTok,
        { expectedVersion: 4, supplierId: A.supplierId, lines: [{ line: 0, grnLineId: A.grnLineId }] },
        key(),
      )
    ).status,
    409,
  );
  assert.equal((await call('POST', `/ai/ocr/documents/${d.id}/reject`, A.adminTok, { expectedVersion: 4 }, key())).status, 409);
  assert.ok((await count(`SELECT count(*) AS n FROM shared.audit_event WHERE tenant_id = $1 AND action LIKE 'ai.ocr.%'`, [A.id])) >= 4);
  assert.ok((await count(`SELECT count(*) AS n FROM ai.tool_invocation WHERE tenant_id = $1 AND tool = 'ai.ocr'`, [A.id])) >= 1);
});

test('a second invoice with the same number is flagged as a duplicate, a total that does not add up and an unknown supplier are flagged, a failing service stores nothing', async () => {
  const dup = await up(A, '/ai/ocr/purchase-bill', 'inv-same-no', {}, base, 'dup');
  assert.equal(dup.status, 201);
  assert.ok(dup.body.document.validation.issues.some((i: any) => i.code === 'DUPLICATE'));
  assert.equal(dup.body.document.validation.ok, false);
  const tot = await up(A, '/ai/ocr/purchase-bill', 'inv-bad-total', {}, base, 't');
  assert.ok(tot.body.document.validation.issues.some((i: any) => i.code === 'TOTAL_MISMATCH'));
  const unk = await up(A, '/ai/ocr/purchase-bill', 'inv-unknown-supplier', {}, base, 'u');
  assert.ok(unk.body.document.validation.issues.some((i: any) => i.code === 'SUPPLIER_UNKNOWN'));
  const g = await call('GET', `/ai/ocr/documents/${unk.body.document.id}`, A.adminTok);
  assert.equal(g.body.purchase.supplier, null);
  assert.deepEqual(g.body.purchase.candidates, []);
  const stored = await count(`SELECT count(*) AS n FROM ai.ocr_document WHERE tenant_id = $1`, [A.id]);
  fake.down = true;
  const down = await up(A, '/ai/ocr/purchase-bill', 'inv-ok', {}, base, 'down');
  fake.down = false;
  assert.equal(down.status, 502);
  assert.equal(await count(`SELECT count(*) AS n FROM ai.ocr_document WHERE tenant_id = $1`, [A.id]), stored);
  const list = await call('GET', '/ai/ocr/documents?kind=PURCHASE_BILL&status=REVIEW', A.adminTok);
  assert.equal(list.status, 200);
  assert.equal(list.body.items.length, 4);
  assert.equal((await call('GET', '/ai/ocr/documents?kind=NOPE', A.adminTok)).status, 400);
});

test('no vision service configured: invoice and label answer 503 and invent nothing; classification still works from the file name', async () => {
  const inv = await up(A, '/ai/ocr/purchase-bill', 'inv-ok', {}, base2, 'nv');
  assert.equal(inv.status, 503);
  assert.match(JSON.stringify(inv.body), /VISION_NOT_CONFIGURED/);
  assert.equal((await up(A, '/ai/ocr/label', 'label-ok', {}, base2, 'nv')).status, 503);
  const c = await call(
    'POST',
    '/ai/ocr/classify',
    A.adminTok,
    { filename: 'Pesticide licence 2026.pdf', contentBase64: pdf('none', 'kw'), branchId: A.branchId },
    key(),
    base2,
  );
  assert.equal(c.status, 201);
  assert.equal(c.body.document.provider, 'keyword');
  assert.equal(c.body.document.suggestion.category, 'LICENCE');
  assert.ok(c.body.document.suggestion.confidence <= 0.7);
  const none = await call(
    'POST',
    '/ai/ocr/classify',
    A.adminTok,
    { filename: 'IMG_0001.pdf', contentBase64: pdf('none', 'kw2'), branchId: A.branchId },
    key(),
    base2,
  );
  assert.equal(none.body.document.suggestion.category, 'OTHER');
});

test('classification: the suggestion waits for a person, who confirms or changes the category; only then is it filed in the library (UC-G10)', async () => {
  const r = await up(A, '/ai/ocr/classify', 'class-licence', { filename: 'scan0001.pdf' }, base, 'c1');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const d = r.body.document;
  assert.deepEqual([d.suggestion.category, d.suggestion.source, d.provider], ['LICENCE', 'vision', 'fake-vision']);
  assert.equal(d.orgDocumentId, null, 'nothing is filed before the person confirms');
  assert.equal(await count(`SELECT count(*) AS n FROM org.document WHERE tenant_id = $1 AND title LIKE 'scan0001%'`, [A.id]), 0);
  assert.equal((await call('POST', `/ai/ocr/documents/${d.id}/confirm`, A.adminTok, { expectedVersion: 1, category: 'LOVE_LETTER' }, key())).status, 400);
  assert.equal((await call('PUT', `/ai/ocr/documents/${d.id}/review`, A.adminTok, { expectedVersion: 1, fields: {} }, key())).status, 400);
  const ok = await call(
    'POST',
    `/ai/ocr/documents/${d.id}/confirm`,
    A.adminTok,
    { expectedVersion: 1, category: 'GST_CERTIFICATE', title: 'GST certificate 2026' },
    key(),
  );
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.document.result.category, 'GST_CERTIFICATE');
  assert.equal(ok.body.document.result.suggested, 'LICENCE');
  const od = (await db.admin.query(`SELECT category, title, notes FROM org.document WHERE tenant_id = $1 AND id = $2`, [A.id, ok.body.document.orgDocumentId]))
    .rows[0];
  assert.deepEqual([od.category, od.title], ['CERTIFICATE', 'GST certificate 2026']);
  assert.match(od.notes, /8 years/);
  assert.equal(
    (await db.admin.query(`SELECT content FROM ai.ocr_document WHERE tenant_id = $1 AND id = $2`, [A.id, d.id])).rows[0].content,
    null,
    'the held bytes are dropped once filed',
  );
  // a rejected suggestion files nothing
  const r2 = await up(A, '/ai/ocr/classify', 'class-licence', { filename: 'scan0002.pdf' }, base, 'c2');
  const before = await count(`SELECT count(*) AS n FROM org.document WHERE tenant_id = $1`, [A.id]);
  assert.equal((await call('POST', `/ai/ocr/documents/${r2.body.document.id}/reject`, A.adminTok, { expectedVersion: 1 }, key())).status, 200);
  assert.equal(await count(`SELECT count(*) AS n FROM org.document WHERE tenant_id = $1`, [A.id]), before);
});

test('label scan: attributes with confidence become a prefilled product form; nothing is created in the catalogue (UC-G09)', async () => {
  const skus = await count(`SELECT count(*) AS n FROM catalogue.sku WHERE tenant_id = $1`, [A.id]);
  const r = await up(A, '/ai/ocr/label', 'label-ok', {}, base, 'l1');
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const d = r.body.document;
  assert.equal(d.validation.ok, true, JSON.stringify(d.validation));
  assert.ok(d.validation.lowConfidence.includes('registrationNo'), 'a 0.6 field is flagged');
  assert.ok(d.validation.lowConfidence.includes('licenceNo'), 'an empty field is flagged, not filled');
  assert.ok(d.orgDocumentId, 'the photo is kept in the library');
  const bad = await call('PUT', `/ai/ocr/documents/${d.id}/review`, A.adminTok, { expectedVersion: 1, fields: { mrp: 'free', packSize: 'big' } }, key());
  assert.deepEqual(
    bad.body.validation.issues
      .filter((i: any) => i.severity === 'ERROR')
      .map((i: any) => i.code)
      .sort(),
    ['NUMBER_INVALID', 'PACK_INVALID'],
  );
  assert.equal((await call('POST', `/ai/ocr/documents/${d.id}/confirm`, A.adminTok, { expectedVersion: 2 }, key())).status, 400);
  const fixed = await call(
    'PUT',
    `/ai/ocr/documents/${d.id}/review`,
    A.adminTok,
    { expectedVersion: 2, fields: { mrp: '450', packSize: '100 ml', registrationNo: 'CIR-12345/2010' } },
    key(),
  );
  assert.equal(fixed.body.validation.ok, true);
  const ok = await call('POST', `/ai/ocr/documents/${d.id}/confirm`, A.adminTok, { expectedVersion: 3 }, key());
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.productDraft.name, 'Confidor 100 ml');
  assert.equal(ok.body.productDraft.mrp, '450.00');
  assert.deepEqual(ok.body.productDraft.pack, { qty: 100, unit: 'ML', count: 1 });
  assert.equal(ok.body.productDraft.activeIngredients[0].percent, 17.8);
  assert.equal(ok.body.document.result.createdInCatalogue, false);
  assert.equal(await count(`SELECT count(*) AS n FROM catalogue.sku WHERE tenant_id = $1`, [A.id]), skus);
});

test('the real adapter: sends the file as an image or document block with the assistant key and reads the JSON out of the answer; a failing service is a clear error', async () => {
  assert.deepEqual(jsonFromText('Here you go:\n```json\n{"a":1}\n```'), { a: 1 });
  assert.throws(
    () => jsonFromText('no json'),
    (e: unknown) => e instanceof DomainError && e.code === 'VISION_UNREADABLE',
  );
  let seen: any = null;
  let hdr: Headers | null = null;
  const ok = (async (_u: unknown, init: any) => {
    seen = JSON.parse(init.body);
    hdr = new Headers(init.headers);
    return new Response(JSON.stringify({ content: [{ type: 'text', text: '{"category":"KYC","confidence":0.8}' }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const p = anthropicVisionProvider({ provider: 'anthropic', apiKey: 'k-1', model: 'm-1', baseUrl: 'http://x.test', timeoutMs: 1000 }, ok);
  assert.deepEqual((await p.extract({ kind: 'CLASSIFY', mediaType: 'application/pdf', bytes: new Uint8Array([1, 2]) })).raw, {
    category: 'KYC',
    confidence: 0.8,
  });
  assert.equal(seen.messages[0].content[0].type, 'document');
  assert.equal(seen.model, 'm-1');
  assert.equal(hdr!.get('x-api-key'), 'k-1');
  await p.extract({ kind: 'LABEL', mediaType: 'image/png', bytes: new Uint8Array([1]) });
  assert.equal(seen.messages[0].content[0].type, 'image');
  const down = anthropicVisionProvider(
    { provider: 'anthropic', apiKey: 'k', model: 'm', baseUrl: 'http://x.test', timeoutMs: 1000 },
    (async () => new Response('x', { status: 529 })) as unknown as typeof fetch,
  );
  await assert.rejects(
    down.extract({ kind: 'LABEL', mediaType: 'image/png', bytes: new Uint8Array([1]) }),
    (e: unknown) => e instanceof DomainError && e.code === 'VISION_UNAVAILABLE',
  );
});
