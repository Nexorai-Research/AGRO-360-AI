import type { webcrypto } from 'node:crypto';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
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

// UC-264 multilingual product search and UC-267 marketing message drafts over the real app: the search finds products by Hindi/Marathi/Hinglish words with the reason shown, aliases are the
// franchise admin's, another franchise sees nothing of ours; the marketing text is a template filled from data, optionally reworded by a (fake) model that is refused when it breaks a rule, and it
// becomes a message DRAFT only through the approved-campaign proposal.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SECRET = 'api-search-mkt-secret-'.padEnd(40, 'x');

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let fake: Server;
let base: string;
let priv: CryptoKey;
let mode: 'faithful' | 'claim' | 'down' = 'faithful';
let modelCalls = 0;
let lastPrompt = '';
interface F {
  id: string;
  adminTok: string;
  admin2Tok: string;
  bmTok: string;
  cashierTok: string;
  branchId: string;
  branchName: string;
  maizeId: string;
  ureaId: string;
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
const count = async (sql: string, v: unknown[]): Promise<number> => Number((await db.admin.query(sql, v)).rows[0].n);

async function franchise(withProducts: boolean): Promise<F> {
  const plan = await publishedPlan(db, `AIS${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner).register(catalogueProvisioner).register(financeProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const br = (await db.admin.query(`SELECT id::text, name FROM org.branch WHERE tenant_id = $1 ORDER BY seq LIMIT 1`, [id])).rows[0];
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
  const f: F = {
    id,
    adminTok: await token({ tid: id, roles: ['franchise_admin'] }, await mk('owner1', '9000000001', 'franchise_admin')),
    admin2Tok: await token({ tid: id, roles: ['franchise_admin'] }, await mk('owner2', '9000000006', 'franchise_admin')),
    bmTok: await token({ tid: id, roles: ['branch_manager'] }, await mk('bm1', '9000000005', 'branch_manager')),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, await mk('cash1', '9000000002', 'cashier')),
    branchId: br.id as string,
    branchName: br.name as string,
    maizeId: '',
    ureaId: '',
  };
  if (!withProducts) return f;
  const cats = (await call('GET', '/product-categories', f.adminTok)).body.items as { id: string; name: string }[];
  const uoms = (await call('GET', '/uoms', f.adminTok)).body.items as { id: string; code: string }[];
  const mkp = async (name: string, localName: string | null, price: string): Promise<string> => {
    const p = await call(
      'POST',
      '/products',
      f.adminTok,
      {
        name,
        ...(localName ? { localName } : {}),
        categoryId: cats.find((c) => c.name === 'Straight')!.id,
        baseUomId: uoms.find((u) => u.code === 'KG')!.id,
        mrp: String(Number(price) + 50),
        sellingPrice: price,
      },
      key(),
    );
    assert.equal(p.status, 201, JSON.stringify(p.body));
    return p.body.id as string;
  };
  f.maizeId = await mkp('Maize Hybrid Seed', 'मक्का बीज', '200');
  f.ureaId = await mkp('Urea 45kg', null, '270');
  await mkp('Mancozeb 75 WP', null, '600');
  return f;
}

before(async () => {
  db = await createTestDb();
  fake = createServer((rq, rs) => {
    let raw = '';
    rq.on('data', (c: Buffer) => (raw += c.toString('utf8')));
    rq.on('end', () => {
      modelCalls++;
      const req = JSON.parse(raw) as { messages?: { content: string }[] };
      lastPrompt = req.messages?.[0]?.content ?? '';
      rs.setHeader('content-type', 'application/json');
      if (mode === 'down') {
        rs.statusCode = 500;
        rs.end('{}');
        return;
      }
      const text =
        mode === 'faithful'
          ? lastPrompt.replace('Visit us', 'Do visit us').replace('now in stock', 'now available in stock')
          : `${lastPrompt} Guaranteed best results.`;
      rs.end(JSON.stringify({ content: [{ type: 'text', text }], stop_reason: 'end_turn' }));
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
    rateLimit: { windowMs: 60_000, max: 100_000 },
    auth: { issuer: ISS, audience: AUD, keyResolver: pair.publicKey },
    assistant: { provider: 'api', apiKey: 'test-key', model: 'test-model', baseUrl: fakeUrl, cliPath: '' },
  });
  await app.listen(0);
  base = (await app.getUrl()).replace('[::1]', 'localhost');
  A = await franchise(true);
  B = await franchise(false);
});
after(async () => {
  await app.close();
  await new Promise<void>((r) => fake.close(() => r()));
  await db.drop();
});

const search = (f: F, q: string, tok = f.adminTok) => call('GET', `/ai/search/products?q=${encodeURIComponent(q)}`, tok);

test('search: Hindi, Marathi, Hinglish and misspelt words find the product, and each hit says why it matched', async () => {
  const names = (r: Resp): string[] => r.body.items.map((x: any) => x.name);
  const en = await search(A, 'maize');
  assert.equal(en.status, 200, JSON.stringify(en.body));
  assert.equal(names(en)[0], 'Maize Hybrid Seed');
  assert.equal(en.body.items[0].because[0].how, 'EXACT');
  assert.equal(en.body.items[0].because[0].field, 'name');
  const hinglish = await search(A, 'makka beej');
  assert.equal(names(hinglish)[0], 'Maize Hybrid Seed', JSON.stringify(hinglish.body));
  assert.ok(hinglish.body.items[0].because.some((b: any) => b.query === 'makka' && b.how === 'SOUND' && b.field === 'localName'));
  const corn = await search(A, 'corn');
  assert.equal(names(corn)[0], 'Maize Hybrid Seed');
  assert.ok(corn.body.items[0].because.some((b: any) => b.how === 'ALIAS' && b.via.typed === 'corn' && b.via.means === 'maize'));
  const dev = await search(A, 'मक्का');
  assert.equal(names(dev)[0], 'Maize Hybrid Seed');
  assert.equal(dev.body.items[0].because[0].field, 'localName', 'the Devanagari local name matches directly');
  assert.equal(names(await search(A, 'makai'))[0], 'Maize Hybrid Seed');
  assert.equal(names(await search(A, 'yuriya'))[0], 'Urea 45kg', 'the sound of the Hindi word');
  assert.equal(names(await search(A, 'खाद')).length, 0, 'a word no product carries and no alias reaches');
  const typo = await search(A, 'mancozev');
  assert.equal(names(typo)[0], 'Mancozeb 75 WP');
  assert.equal(typo.body.items[0].because[0].how, 'TYPO');
  assert.equal(typo.body.method.includes('search-1'), true);
  assert.equal((await search(A, 'zzzzzz')).body.items.length, 0);
  assert.equal((await call('GET', `/ai/search/products?q=maize&limit=1`, A.adminTok)).body.items.length, 1);
  // a cashier and a branch manager may search too (product.view)
  assert.equal((await search(A, 'maize', A.cashierTok)).status, 200);
  assert.equal((await search(A, 'maize', A.bmTok)).status, 200);
});

test('search: no token 401, bad input 400 with the field, another franchise finds none of our products', async () => {
  assert.equal((await call('GET', '/ai/search/products?q=maize', null)).status, 401);
  const noq = await call('GET', '/ai/search/products', A.adminTok);
  assert.equal(noq.status, 400);
  assert.ok(noq.body.errors?.some((e: any) => e.field === 'q'));
  assert.equal((await call('GET', `/ai/search/products?q=${'x'.repeat(81)}`, A.adminTok)).status, 400);
  assert.equal((await call('GET', '/ai/search/products?q=maize&limit=500', A.adminTok)).status, 400);
  assert.equal((await call('GET', '/ai/search/products?q=maize&limit=abc', A.adminTok)).status, 400);
  const other = await search(B, 'maize');
  assert.equal(other.status, 200);
  assert.deepEqual(other.body.items, [], 'franchise B has no products and sees none of ours');
});

test('aliases: the defaults are seeded and read-only; the franchise admin adds and switches off its own; others cannot; another franchise does not see them', async () => {
  const list = await call('GET', '/ai/search/aliases', A.adminTok);
  assert.equal(list.status, 200);
  assert.ok(list.body.items.filter((a: any) => a.source === 'DEFAULT').length > 100, 'seeded common agri terms');
  assert.ok(list.body.items.some((a: any) => a.source === 'DEFAULT' && a.term === 'kapas' && a.canonical === 'cotton'));
  const add = (tok: string, b: unknown) => call('POST', '/ai/search/aliases', tok, b, key());
  assert.equal((await add(A.bmTok, { term: 'pilimakka', canonical: 'maize' })).status, 403);
  assert.equal((await add(A.cashierTok, { term: 'pilimakka', canonical: 'maize' })).status, 403);
  const empty = await add(A.adminTok, { term: '', canonical: 'maize', kind: 'COLOUR' });
  assert.equal(empty.status, 400);
  assert.deepEqual(empty.body.errors.map((e: any) => e.field).sort(), ['kind', 'term']);
  assert.equal((await add(A.adminTok, { term: 'makka', canonical: 'makkaa' })).status, 400, 'the same sound is not an alias');
  assert.equal((await add(A.adminTok, { term: 'x', canonical: 'y', colour: 'red' })).status, 400, 'unknown field');
  assert.equal((await search(A, 'pilimakka')).body.items.length, 0, 'not known yet');
  const ok = await add(A.adminTok, { term: 'pilimakka', canonical: 'maize', kind: 'CROP' });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.source, 'FRANCHISE');
  assert.equal((await add(A.adminTok, { term: 'PILIMAKKA', canonical: 'Maize' })).status, 409, 'the same pair twice');
  assert.equal(await count(`SELECT count(*)::int AS n FROM shared.audit_event WHERE tenant_id = $1 AND action = 'ai.search_alias.add'`, [A.id]), 1);
  const hit = await search(A, 'pilimakka');
  assert.equal(hit.body.items[0].name, 'Maize Hybrid Seed');
  assert.equal(hit.body.items[0].because[0].how, 'ALIAS');
  // another franchise: no alias of ours (and a search with the default alias still works there)
  assert.equal((await call('GET', '/ai/search/aliases', B.adminTok)).body.items.filter((a: any) => a.source === 'FRANCHISE').length, 0);
  assert.equal((await call('POST', `/ai/search/aliases/${ok.body.id}/active`, B.adminTok, { active: false, expectedVersion: 1 }, key())).status, 404);
  // switch off: bad input, a stale version, a non-admin, then it works and the search no longer uses it
  const off = (tok: string, b: unknown) => call('POST', `/ai/search/aliases/${ok.body.id}/active`, tok, b, key());
  assert.equal((await off(A.bmTok, { active: false, expectedVersion: 1 })).status, 403);
  assert.equal((await off(A.adminTok, { active: 'no', expectedVersion: 1 })).status, 400);
  assert.equal((await off(A.adminTok, { active: false })).status, 400);
  assert.equal((await off(A.adminTok, { active: false, expectedVersion: 7 })).status, 409);
  const done = await off(A.adminTok, { active: false, expectedVersion: 1 });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.version, 2);
  assert.equal((await search(A, 'pilimakka')).body.items.length, 0);
  assert.equal((await call('POST', `/ai/search/aliases/not-an-id/active`, A.adminTok, { active: true, expectedVersion: 1 }, key())).status, 404);
});

test('search stops when the AI is switched off for the franchise (kill switch)', async () => {
  await db.admin.query(`INSERT INTO ai.setting (tenant_id, enabled) VALUES ($1, false) ON CONFLICT (tenant_id) DO UPDATE SET enabled = false`, [B.id]);
  const r = await search(B, 'maize');
  assert.equal(r.status, 503);
  await db.admin.query(`UPDATE ai.setting SET enabled = true WHERE tenant_id = $1`, [B.id]);
});

const pre = (tok: string, b: Record<string, unknown>) => call('POST', '/ai/marketing/preview', tok, { branch: A.branchId, ...b });

test('marketing preview: templates in three languages, the price only from the price list, the opt-out line always, permission and input errors', async () => {
  assert.equal((await call('GET', '/ai/marketing/templates', A.cashierTok)).status, 403);
  const t = await call('GET', '/ai/marketing/templates', A.adminTok);
  assert.equal(t.status, 200);
  assert.deepEqual(
    t.body.channels.map((c: any) => [c.channel, c.limit]),
    [
      ['SMS', 160],
      ['WHATSAPP', 600],
    ],
  );
  assert.match(t.body.sending, /no SMS or WhatsApp provider/);
  assert.equal((await pre(A.cashierTok, {})).status, 403);
  assert.equal((await call('POST', '/ai/marketing/preview', null, {})).status, 401);
  const en = await pre(A.adminTok, { template: 'SEASON_STOCK', product: A.maizeId });
  assert.equal(en.status, 200, JSON.stringify(en.body));
  assert.equal(en.body.shop, A.branchName);
  assert.ok(en.body.text.startsWith(A.branchName + ': Maize Hybrid Seed'));
  assert.ok(en.body.text.endsWith('Reply STOP to stop messages.'));
  assert.deepEqual(en.body.problems, []);
  assert.ok(en.body.length <= 160);
  assert.ok(en.body.notes.some((n: string) => /No SMS or WhatsApp provider/.test(n)));
  const hi = await pre(A.adminTok, { template: 'SEASON_STOCK', product: A.maizeId, language: 'hi', channel: 'WHATSAPP' });
  assert.match(hi.body.text, /उपलब्ध है/);
  assert.match(hi.body.text, /STOP/);
  const mr = await pre(A.adminTok, { template: 'WIN_BACK', language: 'mr' });
  assert.match(mr.body.text, /कडून नमस्कार/);
  const price = await pre(A.adminTok, { template: 'PRICE_LISTED', product: A.maizeId, channel: 'WHATSAPP' });
  assert.equal(price.status, 200, JSON.stringify(price.body));
  assert.match(price.body.text, /Rs 200 /);
  assert.equal(price.body.price, '200');
  assert.deepEqual(price.body.problems, []);
  const mk = async (b: Record<string, unknown>, status: number, field?: string) => {
    const r = await pre(A.adminTok, b);
    assert.equal(r.status, status, JSON.stringify(b) + JSON.stringify(r.body));
    if (field)
      assert.ok(
        r.body.errors?.some((e: any) => e.field === field),
        JSON.stringify(r.body),
      );
  };
  await mk({ template: 'PRICE_LISTED' }, 400, 'product');
  await mk({ template: 'SEASON_STOCK' }, 400, 'product');
  await mk({ template: 'NOPE' }, 400, 'template');
  await mk({ language: 'fr' }, 400, 'language');
  await mk({ channel: 'EMAIL' }, 400, 'channel');
  await mk({ shop: '<script>' }, 400, 'shop');
  await mk({ polish: 'yes' }, 400, 'polish');
  await mk({ colour: 'red' }, 400, 'colour');
  await mk({ branch: 'nope' }, 400, 'branch');
  await mk({ product: uuidv7(), template: 'SEASON_STOCK' }, 404);
  await mk({ product: B.maizeId || 'x', template: 'SEASON_STOCK' }, 400);
  // another franchise's branch is not ours
  assert.equal((await call('POST', '/ai/marketing/preview', A.adminTok, { branch: B.branchId })).status, 404);
  await mk({ product: A.maizeId, template: 'SEASON_STOCK', shop: 'S'.repeat(60) }, 200);
});

test('marketing polish: the model wording is used only when it keeps the facts and adds no claim; a failing or missing model leaves the template text', async () => {
  const before = modelCalls;
  const plain = await pre(A.adminTok, { template: 'SEASON_STOCK', product: A.maizeId, channel: 'WHATSAPP' });
  assert.equal(plain.body.polish.state, 'NOT_ASKED');
  assert.equal(modelCalls, before, 'no model call unless asked');
  mode = 'faithful';
  const ok = await pre(A.adminTok, { template: 'SEASON_STOCK', product: A.maizeId, channel: 'WHATSAPP', polish: true });
  assert.equal(ok.body.polish.state, 'POLISHED', JSON.stringify(ok.body));
  assert.match(ok.body.text, /now available in stock/);
  assert.ok(ok.body.text.includes('STOP') && ok.body.text.includes('Maize Hybrid Seed'));
  assert.ok(!lastPrompt.includes('9000000001'), 'only the template text goes to the model');
  mode = 'claim';
  const refused = await pre(A.adminTok, { template: 'SEASON_STOCK', product: A.maizeId, channel: 'WHATSAPP', polish: true });
  assert.equal(refused.body.polish.state, 'REFUSED');
  assert.equal(refused.body.text, plain.body.text, 'the template wording stands');
  assert.ok(refused.body.polish.problems.some((p: any) => p.code === 'CLAIM'));
  mode = 'down';
  const down = await pre(A.adminTok, { template: 'SEASON_STOCK', product: A.maizeId, polish: true });
  assert.equal(down.body.polish.state, 'MODEL_FAILED');
  assert.equal(down.body.text, (await pre(A.adminTok, { template: 'SEASON_STOCK', product: A.maizeId })).body.text);
  mode = 'faithful';
  assert.ok(
    (await count(`SELECT count(*)::int AS n FROM ai.tool_invocation WHERE tenant_id = $1 AND tool = 'ai.marketing'`, [A.id])) >= 4,
    'every call is audited',
  );
});

test('marketing draft: a template text becomes a message DRAFT through an approved campaign; the rules apply to a typed text too; another person queues it', async () => {
  const cust = async (name: string, mobile: string) => (await call('POST', '/customers', A.adminTok, { name, mobile }, key())).body.id as string;
  await db.admin.query(
    `INSERT INTO customer.consent_purpose (tenant_id, code, name) VALUES ($1, 'PROMOTIONAL', 'Promotional messages') ON CONFLICT DO NOTHING`,
    [A.id],
  );
  const c1 = await cust('Ramesh Patil', '9876543210');
  const c2 = await cust('Suresh Jadhav', '9876543211');
  const adminUser = (await db.admin.query(`SELECT id::text FROM identity.user_account WHERE tenant_id = $1 AND username = 'owner1'`, [A.id])).rows[0]
    .id as string;
  const mkCamp = async (status: string, channel = 'SMS') => {
    const camp = uuidv7();
    if (status === 'APPROVED')
      await db.admin.query(
        `INSERT INTO ai.campaign_draft (tenant_id, id, name, channel, status, criteria, audience, audience_size, excluded, approved_ids, created_by, decided_by, decided_at, note)
         VALUES ($1, $2, 'Win back', $4, 'APPROVED', '{}'::jsonb, '[]'::jsonb, 2, '{}'::jsonb, $3::jsonb, $5, $6, now(), 'ok')`,
        [A.id, camp, JSON.stringify([c1, c2]), channel, adminUser, uuidv7()],
      );
    else
      await db.admin.query(
        `INSERT INTO ai.campaign_draft (tenant_id, id, name, channel, status, criteria, audience, audience_size, excluded, created_by) VALUES ($1, $2, 'Still draft', $3, 'DRAFT', '{}'::jsonb, '[]'::jsonb, 0, '{}'::jsonb, $4)`,
        [A.id, camp, channel, adminUser],
      );
    return camp;
  };
  const camp = await mkCamp('APPROVED');
  const propose = (b: Record<string, unknown>, tok = A.adminTok) =>
    call('POST', '/ai/recommendations/campaign-message', tok, { campaignDraft: camp, branch: A.branchId, ...b }, key());
  assert.equal((await propose({}, A.cashierTok)).status, 403);
  // the rules for a typed text
  for (const [body, field] of [
    ['Visit us for seeds.', 'body'],
    ['Guaranteed best yield, reply STOP to stop.', 'body'],
    ['Flat 20% off today. Reply STOP to stop.', 'body'],
    ['x'.repeat(170) + ' STOP', 'body'],
  ] as const) {
    const r = await propose({ body });
    assert.equal(r.status, 400, body);
    assert.ok(r.body.errors.some((e: any) => e.field === field));
  }
  assert.equal((await propose({ template: 'PRICE_LISTED' })).status, 400, 'a price needs a product');
  assert.equal((await propose({ language: 'fr' })).status, 400);
  // the default is the "win back" template in the chosen language; with a product the facts come from the catalogue
  const d = await propose({ language: 'mr' });
  assert.equal(d.status, 201, JSON.stringify(d.body));
  assert.match(d.body.payload.body, /कडून नमस्कार/);
  const camp2 = await mkCamp('APPROVED', 'WHATSAPP');
  const ok = await call(
    'POST',
    '/ai/recommendations/campaign-message',
    A.adminTok,
    { campaignDraft: camp2, branch: A.branchId, template: 'PRICE_LISTED', product: A.maizeId },
    key(),
  );
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.match(ok.body.payload.body, /Rs 200 /);
  assert.match(ok.body.payload.body, /Reply STOP/);
  assert.equal(ok.body.payload.purpose, 'PROMOTIONAL');
  // approve and execute leaves a DRAFT; the author cannot queue it, a different person can, and nothing is sent without consent
  const ap = await call('POST', `/ai/actions/${ok.body.id}/approve`, A.adminTok, { payloadHash: ok.body.payloadHash });
  assert.equal(ap.status, 200, JSON.stringify(ap.body));
  const ex = await call('POST', `/ai/actions/${ok.body.id}/execute`, A.adminTok, { approvalToken: ap.body.token }, key());
  assert.equal(ex.status, 200, JSON.stringify(ex.body));
  const draft = await call('GET', `/crm/comms/drafts/${ex.body.domainRef}`, A.adminTok);
  assert.equal(draft.body.status, 'DRAFT');
  assert.equal(draft.body.body, ok.body.payload.body);
  assert.equal((await call('POST', `/crm/comms/drafts/${ex.body.domainRef}/queue`, A.adminTok, undefined, key())).status, 403, 'the author cannot queue it');
  const q = await call('POST', `/crm/comms/drafts/${ex.body.domainRef}/queue`, A.admin2Tok, undefined, key());
  assert.equal(q.status, 200, JSON.stringify(q.body));
  assert.deepEqual([q.body.result.queued, q.body.result.suppressed], [0, 2], 'no consent on record: nothing queued');
  // an unapproved campaign and another franchise
  assert.equal(
    (await call('POST', '/ai/recommendations/campaign-message', A.adminTok, { campaignDraft: await mkCamp('DRAFT'), branch: A.branchId }, key())).status,
    409,
  );
  assert.equal((await call('POST', '/ai/recommendations/campaign-message', B.adminTok, { campaignDraft: camp, branch: B.branchId }, key())).status, 404);
});
