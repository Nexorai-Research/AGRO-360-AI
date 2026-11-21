import type { webcrypto } from 'node:crypto';
import { SYSTEM_ROLES } from '#identity';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, createBranch, listBranches, orgProvisioner } from '#org';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';

// HTTP contract of platform configuration (M03): field and menu configuration, the document library and the bulk-import history.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  ho: string;
  second: string;
  adminTok: string;
  cashierTok: string;
  managerTok: string; // branch_manager restricted to `second` only
}
let A: F;
let B: F;
let n = 0;

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `CFG${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 20, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const ho = (await withTenant(db.app, ctx, (tx) => listBranches(tx))).find((b) => b.isHeadOffice)!.id;
  const second = (
    await withTenant(db.app, ctx, (tx) => createBranch(tx, { users: { isActiveUser: async () => true } }, { code: `S${++n}ND`, name: 'Second store' }))
  ).id;
  const mk = async (username: string, mobile: string, role: string, branchIds: string[], allBranches: boolean) => {
    const sub = uuidv7();
    await withTenant(db.app, ctx, async (tx) => {
      const u = await createUser(tx, { branches: { allExist: allBranchesExist } }, ADMIN_PERMS, {
        username,
        fullName: username,
        mobile,
        roleIds: [roles[role]!],
        ...(allBranches ? { allBranches: true } : { branchIds }),
      });
      await linkIdentity(tx, u.id, sub);
    });
    return sub;
  };
  const adminSub = await mk('owner1', '9000000001', 'franchise_admin', [], true);
  const cashierSub = await mk('cash1', '9000000002', 'cashier', [], true);
  const mgrSub = await mk('mgr1', '9000000003', 'branch_manager', [second], false);
  return {
    id,
    ho,
    second,
    adminTok: await token({ tid: id, roles: ['franchise_admin'] }, adminSub),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, cashierSub),
    managerTok: await token({ tid: id, roles: ['branch_manager'] }, mgrSub),
  };
}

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
const addDays = (iso: string, d: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);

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

const pdf = (text: string) => ({ filename: `${text}.pdf`, contentBase64: Buffer.from(`%PDF-1.4\n${text}`).toString('base64') });

test('field configuration: everyone signed in can read it, only org.settings.manage can change it, locked fields and unknown fields are refused', async () => {
  const screens = await call('GET', '/config/fields', A.cashierTok);
  assert.equal(screens.status, 200);
  assert.ok(screens.body.items.some((s: { screen: string }) => s.screen === 'users.create'));
  const before = await call('GET', '/config/fields/users.create', A.cashierTok);
  assert.equal(before.status, 200);
  assert.equal(before.body.fields.find((f: { field: string }) => f.field === 'email').visible, true);
  assert.equal((await call('GET', '/config/fields/not.a.screen', A.adminTok)).status, 404);

  const put = (tok: string, fields: unknown[], screen = 'users.create') => call('PUT', `/config/fields/${screen}`, tok, { fields }, key());
  assert.equal((await put(A.cashierTok, [{ field: 'email', visible: false }])).status, 403);
  assert.equal((await put(A.adminTok, [{ field: 'madeUp', visible: false }])).status, 400, 'a field outside the registry cannot be configured');
  assert.equal((await put(A.adminTok, [{ field: 'mobile', visible: false }])).status, 400, 'a locked field cannot be hidden');
  assert.equal((await put(A.adminTok, [{ field: 'fullName', required: false }])).status, 400, 'a locked field cannot be made optional');
  assert.equal((await put(A.adminTok, [{ field: 'email', visible: false, required: true }])).status, 400, 'a hidden field cannot be required');
  assert.equal((await put(A.adminTok, [{ field: 'email', labels: { fr: 'Courriel' } }])).status, 400, 'only en/hi/mr labels');
  assert.equal((await put(A.adminTok, [{ field: 'email' }], 'nope')).status, 400);

  const ok = await put(A.adminTok, [
    { field: 'email', required: true, labels: { en: 'Work email', hi: 'कार्य ईमेल' }, sortOrder: 5 },
    { field: 'branchIds', visible: false },
  ]);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const email = ok.body.fields.find((f: { field: string }) => f.field === 'email');
  assert.equal(email.required, true);
  assert.equal(email.labels.hi, 'कार्य ईमेल');
  assert.equal(ok.body.fields.find((f: { field: string }) => f.field === 'branchIds').visible, false);
  // another franchise is untouched
  assert.equal(
    (await call('GET', '/config/fields/users.create', B.adminTok)).body.fields.find((f: { field: string }) => f.field === 'branchIds').visible,
    true,
  );
  // an override with nothing in it removes the override
  const reset = await put(A.adminTok, [{ field: 'branchIds', visible: null }]);
  assert.equal(reset.body.fields.find((f: { field: string }) => f.field === 'branchIds').visible, true);
});

test('menu configuration: rename and reorder only - there is no way to hide an entry', async () => {
  const cur = await call('GET', '/config/menu', A.cashierTok);
  assert.equal(cur.status, 200);
  assert.equal(cur.body.items[0].key, 'home');
  const put = (tok: string, items: unknown[]) => call('PUT', '/config/menu', tok, { items }, key());
  assert.equal((await put(A.cashierTok, [{ key: 'sales', sortOrder: 1 }])).status, 403);
  assert.equal((await put(A.adminTok, [{ key: 'nope', sortOrder: 1 }])).status, 400);
  assert.equal((await put(A.adminTok, [{ key: 'sales', visible: false }])).status, 400, 'hiding a menu entry is not a feature');
  assert.equal((await put(A.adminTok, [{ key: 'sales', sortOrder: 1000 }])).status, 400);
  const ok = await put(A.adminTok, [{ key: 'sales', labels: { en: 'Billing', mr: 'बिलिंग' }, sortOrder: 1 }]);
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.items[0].key, 'sales');
  assert.equal(ok.body.items[0].labels.en, 'Billing');
  assert.equal((await call('GET', '/config/menu', B.adminTok)).body.items[0].key, 'home', 'other franchises keep the default order');
});

test('document library: upload, duplicate refusal, content checks, versions, deactivate/restore, filters, isolation, permissions', async () => {
  assert.equal((await call('GET', '/documents', A.cashierTok)).status, 403, 'the document library needs org.document.view');
  assert.equal((await call('POST', '/documents', A.managerTok, { title: 'x', ...pdf('x') }, key())).status, 403, 'view alone cannot upload');

  const up = await call(
    'POST',
    '/documents',
    A.adminTok,
    { title: 'Fertiliser licence', category: 'LICENCE', expiresOn: '2099-01-01', ...pdf('licence-one') },
    key(),
  );
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(up.body.status, 'ACTIVE');
  assert.equal(up.body.currentVersion, 1);
  assert.equal(up.body.contentType, 'application/pdf');

  const dup = await call('POST', '/documents', A.adminTok, { title: 'Same file again', ...pdf('licence-one') }, key());
  assert.equal(dup.status, 409, 'the same content is refused');
  assert.equal(dup.body.title, 'DUPLICATE');

  // content must match the extension and the type list
  const exe = await call(
    'POST',
    '/documents',
    A.adminTok,
    { title: 'Bad', filename: 'run.pdf', contentBase64: Buffer.from('MZ-not-a-pdf').toString('base64') },
    key(),
  );
  assert.equal(exe.status, 400);
  assert.equal(
    (await call('POST', '/documents', A.adminTok, { title: 'Bad', filename: 'run.exe', contentBase64: Buffer.from('MZ').toString('base64') }, key())).status,
    400,
  );
  assert.equal((await call('POST', '/documents', A.adminTok, { title: 'Bad', filename: 'a.pdf', contentBase64: '***' }, key())).status, 400);
  assert.equal(
    (
      await call(
        'POST',
        '/documents',
        A.adminTok,
        { title: 'Big', filename: 'big.pdf', contentBase64: Buffer.from('%PDF-' + 'a'.repeat(4 * 1024 * 1024)).toString('base64') },
        key(),
      )
    ).status,
    400,
  );
  assert.equal((await call('POST', '/documents', A.adminTok, { title: 'Late', expiresOn: 'someday', ...pdf('late') }, key())).status, 400);

  const soon = await call(
    'POST',
    '/documents',
    A.adminTok,
    { title: 'Expiring soon', expiresOn: addDays(new Date().toISOString().slice(0, 10), 10), ...pdf('soon') },
    key(),
  );
  assert.equal(soon.body.status, 'EXPIRING_SOON');
  const past = await call('POST', '/documents', A.adminTok, { title: 'Expired one', expiresOn: '2020-01-01', ...pdf('past') }, key());
  assert.equal(past.body.status, 'EXPIRED');

  // download returns the exact bytes and is audited
  const dl = await call('GET', `/documents/${up.body.id}/content`, A.adminTok);
  assert.equal(dl.status, 200);
  assert.equal(Buffer.from(dl.body.contentBase64, 'base64').toString(), '%PDF-1.4\nlicence-one');

  // replace keeps the history
  const rep = await call('POST', `/documents/${up.body.id}/versions`, A.adminTok, pdf('licence-two'), key());
  assert.equal(rep.status, 201, JSON.stringify(rep.body));
  assert.equal(rep.body.currentVersion, 2);
  const versions = await call('GET', `/documents/${up.body.id}/versions`, A.adminTok);
  assert.deepEqual(
    versions.body.items.map((v: { version: number }) => v.version),
    [2, 1],
  );
  const old = await call('GET', `/documents/${up.body.id}/content?version=1`, A.adminTok);
  assert.equal(Buffer.from(old.body.contentBase64, 'base64').toString(), '%PDF-1.4\nlicence-one');
  assert.equal(
    (await call('POST', `/documents/${up.body.id}/versions`, A.adminTok, pdf('licence-one'), key())).status,
    409,
    'an older version cannot be re-uploaded as new',
  );

  // filters and paging
  assert.equal((await call('GET', '/documents?status=EXPIRED', A.adminTok)).body.items.length, 1);
  assert.equal((await call('GET', '/documents?status=EXPIRING_SOON', A.adminTok)).body.items[0].title, 'Expiring soon');
  assert.equal((await call('GET', '/documents?category=LICENCE', A.adminTok)).body.items.length, 1);
  assert.equal((await call('GET', '/documents?q=expired', A.adminTok)).body.items[0].title, 'Expired one');
  assert.equal((await call('GET', '/documents?status=BOGUS', A.adminTok)).status, 400);
  const page1 = await call('GET', '/documents?limit=2', A.adminTok);
  assert.equal(page1.body.items.length, 2);
  assert.ok(page1.body.next_cursor);
  assert.equal((await call('GET', `/documents?limit=2&cursor=${page1.body.next_cursor}`, A.adminTok)).body.items.length, 1);

  // deactivate / restore
  const off = await call('POST', `/documents/${up.body.id}:deactivate`, A.adminTok, undefined, key());
  assert.equal(off.status, 200);
  assert.equal(off.body.status, 'INACTIVE');
  assert.equal((await call('POST', `/documents/${up.body.id}:deactivate`, A.adminTok, undefined, key())).status, 409);
  assert.equal((await call('POST', `/documents/${up.body.id}:restore`, A.adminTok, undefined, key())).body.status, 'ACTIVE');

  const dash = await call('GET', '/documents/dashboard', A.adminTok);
  assert.equal(dash.status, 200);
  assert.equal(dash.body.total, 3);
  assert.equal(dash.body.byStatus.EXPIRED, 1);

  // a manager (view only) can read and download; another franchise sees nothing and cannot even tell it exists
  assert.equal((await call('GET', `/documents/${up.body.id}`, A.managerTok)).status, 200);
  assert.equal((await call('GET', `/documents/${up.body.id}`, B.adminTok)).status, 404);
  assert.equal((await call('GET', `/documents/${up.body.id}/content`, B.adminTok)).status, 404);
  assert.equal((await call('GET', '/documents', B.adminTok)).body.items.length, 0);
  // the same content may exist in another franchise
  assert.equal((await call('POST', '/documents', B.adminTok, { title: 'Their copy', ...pdf('licence-one') }, key())).status, 201);

  const audit = await db.admin.query(`SELECT action FROM shared.audit_event WHERE tenant_id = $1 AND action LIKE 'org.document.%'`, [A.id]);
  const actions = new Set(audit.rows.map((r: { action: string }) => r.action));
  for (const a of ['org.document.upload', 'org.document.replace', 'org.document.download', 'org.document.deactivate', 'org.document.restore'])
    assert.ok(actions.has(a), a);
});

test('documents can be deleted for good: manage permission only, file and versions gone, nothing else touched, audited without the file', async () => {
  const mine = await call('POST', '/documents', A.adminTok, { title: 'To delete', ...pdf('delete-me-one') }, key());
  assert.equal(mine.status, 201, JSON.stringify(mine.body));
  assert.equal((await call('POST', `/documents/${mine.body.id}/versions`, A.adminTok, pdf('delete-me-two'), key())).status, 201);
  const keep = await call('POST', '/documents', A.adminTok, { title: 'Keep me', ...pdf('keep-me') }, key());
  const theirs = await call('POST', '/documents', B.adminTok, { title: 'Other franchise', ...pdf('their-own') }, key());
  assert.equal((await call('DELETE', `/documents/${mine.body.id}`, A.managerTok, undefined, key())).status, 403, 'view alone cannot delete');
  assert.equal((await call('DELETE', `/documents/${mine.body.id}`, B.adminTok, undefined, key())).status, 404, 'another franchise cannot even tell it exists');
  assert.equal((await call('DELETE', `/documents/${mine.body.id}`, A.adminTok, undefined, key())).status, 200);
  assert.equal((await call('GET', `/documents/${mine.body.id}`, A.adminTok)).status, 404);
  assert.equal((await call('GET', `/documents/${mine.body.id}/content`, A.adminTok)).status, 404);
  assert.equal((await call('DELETE', `/documents/${mine.body.id}`, A.adminTok, undefined, key())).status, 404, 'a second delete finds nothing');
  const left = await db.admin.query(`SELECT count(*)::int AS n FROM org.document_version WHERE document_id = $1`, [mine.body.id]);
  assert.equal(left.rows[0].n, 0, 'every version is gone');
  assert.equal((await call('GET', `/documents/${keep.body.id}`, A.adminTok)).status, 200, 'other documents stay');
  assert.equal((await call('GET', `/documents/${theirs.body.id}`, B.adminTok)).status, 200);
  const audit = await db.admin.query(`SELECT detail::text AS d FROM shared.audit_event WHERE tenant_id = $1 AND action = 'org.document.delete'`, [A.id]);
  assert.equal(audit.rowCount, 1);
  assert.ok(audit.rows[0].d.includes('To delete') && !audit.rows[0].d.includes('contentBase64'));
  // the tables still refuse any other delete or update
  await assert.rejects(db.admin.query(`DELETE FROM org.document WHERE id = $1`, [keep.body.id]), /IMMUTABLE_RECORD/);
  await assert.rejects(db.admin.query(`UPDATE org.document_version SET filename = 'x.pdf' WHERE document_id = $1`, [keep.body.id]), /IMMUTABLE_RECORD/);
});

test('import history: lists bulk product imports of this franchise only, admin-only, paged', async () => {
  assert.equal((await call('GET', '/products/import-jobs', A.cashierTok)).status, 403);
  const empty = await call('GET', '/products/import-jobs', A.adminTok);
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.items, []);
  const jobId = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.import_job (tenant_id, id, filename, total_rows, valid_rows, error_rows) VALUES ($1, $2, 'seed.csv', 4, 3, 1)`, [
    A.id,
    jobId,
  ]);
  const one = await call('GET', '/products/import-jobs?limit=1', A.adminTok);
  assert.equal(one.body.items[0].id, jobId);
  assert.equal(one.body.items[0].errorRows, 1);
  assert.equal(one.body.next_cursor, null);
  assert.equal((await call('GET', '/products/import-jobs', B.adminTok)).body.items.length, 0);
  assert.equal((await call('GET', '/products/import-jobs?limit=0', A.adminTok)).status, 400);
  assert.equal((await call('GET', '/products/import-jobs?cursor=junk', A.adminTok)).status, 400);
});
