import type { webcrypto } from 'node:crypto';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPair, SignJWT } from 'jose';
import { SYSTEM_ROLES } from '#identity';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { identityProvisioner, createUser, linkIdentity, listRoles } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import type { AgroVisionPort, AgroVisionResult } from '#ai';
import { createApp } from '../src/app.ts';
import { createTestDb } from '../../../tests/helpers/db.ts';
import type { TestDb } from '../../../tests/helpers/db.ts';
import { franchiseBody, fullEntitlements, idem, operator, pools, publishedPlan } from '../../../tests/helpers/platform.ts';
import { sampleEarlyBlight, sampleIrrigation, sampleNutrient, sampleSowing, sampleWithDose } from '../../../tests/fixtures/agro-samples.ts';

// UC-254/255/256 over the real app with a controllable fake photo service: only approved knowledge is ever shown, the reviewer is never the author, a doubtful photo becomes an expert case, products are
// listed only when registered, allowed and in stock, and no dose appears unless the entry states one.
type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const ADMIN_PERMS = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const SECRET = 'api-agro-secret-'.padEnd(40, 'x');

let db: TestDb;
let app: Awaited<ReturnType<typeof createApp>>;
let base: string;
let priv: CryptoKey;
interface F {
  id: string;
  adminTok: string;
  admin2Tok: string;
  bmTok: string;
  cashierTok: string;
  branchId: string;
  branchB: string;
}
let A: F;
let B: F;

const fake: { result: AgroVisionResult | 'down'; calls: number; lastImage: Uint8Array | null; lastInput: Record<string, unknown> | null } = {
  result: { poorImage: false, notCrop: false, candidates: [] },
  calls: 0,
  lastImage: null,
  lastInput: null,
};
const vision: AgroVisionPort = {
  source: 'fake-vision',
  async identify(i) {
    fake.calls++;
    fake.lastImage = i.image;
    fake.lastInput = { crop: i.crop, stage: i.stage, symptoms: i.symptoms, mediaType: i.mediaType };
    if (fake.result === 'down') throw new DomainError('AGRO_VISION_UNAVAILABLE', 'the photo service could not be reached');
    return fake.result;
  },
};
const sees = (name: string, confidence: number): AgroVisionResult => ({ poorImage: false, notCrop: false, candidates: [{ name, confidence }] });

const token = (claims: Record<string, unknown>, sub: string) =>
  new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
interface Resp {
  status: number;
  body: any;
}
async function call(method: string, path: string, tok: string | null, body?: unknown, headers: Record<string, string> = {}): Promise<Resp> {
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: { ...(tok ? { Authorization: `Bearer ${tok}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const key = () => ({ 'Idempotency-Key': `key-${uuidv7()}` });

async function franchise(): Promise<F> {
  const plan = await publishedPlan(db, `AGR${uuidv7().slice(-8).toUpperCase()}`, fullEntitlements({ 'limit.users': 30, 'limit.branches': 5 }));
  const reg = new ProvisionerRegistry().register(identityProvisioner).register(orgProvisioner);
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), reg);
  const id = r.created.tenantId;
  const ctx = { tenantId: id, actorId: uuidv7(), correlationId: 'seed' };
  const roles = Object.fromEntries((await withTenant(db.app, ctx, (tx) => listRoles(tx))).filter((x) => x.systemKey).map((x) => [x.systemKey!, x.id]));
  const branchId = (await db.admin.query(`SELECT id::text FROM org.branch WHERE tenant_id = $1 ORDER BY seq LIMIT 1`, [id])).rows[0].id as string;
  const branchB = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'B2', 'Second branch')`, [id, branchB]);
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
  return {
    id,
    adminTok: await token({ tid: id, roles: ['franchise_admin'] }, await mk('owner1', '9000000001', 'franchise_admin')),
    admin2Tok: await token({ tid: id, roles: ['franchise_admin'] }, await mk('owner2', '9000000003', 'franchise_admin')),
    bmTok: await token({ tid: id, roles: ['branch_manager'] }, await mk('bm1', '9000000005', 'branch_manager')),
    cashierTok: await token({ tid: id, roles: ['cashier'] }, await mk('cash1', '9000000002', 'cashier')),
    branchId,
    branchB,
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
    agroVision: vision,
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

/** author (admin 1) creates and submits, reviewer (admin 2) approves. */
async function approved(f: F, body: Record<string, unknown>): Promise<string> {
  const c = await call('POST', '/ai/agro/knowledge', f.adminTok, body, key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  assert.equal((await call('POST', `/ai/agro/knowledge/${c.body.id}/submit`, f.adminTok, {}, key())).status, 200);
  const a = await call('POST', `/ai/agro/knowledge/${c.body.id}/approve`, f.admin2Tok, {}, key());
  assert.equal(a.status, 200, JSON.stringify(a.body));
  return c.body.id as string;
}
const diagnose = (f: F, tok: string, body: Record<string, unknown>) => call('POST', '/ai/agro/diagnose', tok, body, key());
const JPEG_WITH_GPS = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46, 0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0x47, 0x50, 0x53, 0xff, 0xda, 0x00, 0x02, 0x11, 0xff, 0xd9,
]);
const photo = (bytes: Buffer = JPEG_WITH_GPS, mediaType = 'image/jpeg') => ({ mediaType, data: bytes.toString('base64') });

test('permissions and validation: 401, a cashier has no access, reviewing is the manager permission only, bad input is 400 with the field', async () => {
  assert.equal((await call('GET', '/ai/agro/status', null)).status, 401);
  for (const [m, p, b] of [
    ['GET', '/ai/agro/status', undefined],
    ['GET', '/ai/agro/knowledge', undefined],
    ['GET', '/ai/agro/advisory?crop=Tomato', undefined],
    ['GET', '/ai/agro/cases', undefined],
    ['POST', '/ai/agro/diagnose', { crop: 'Tomato', symptoms: 'yellow leaves' }],
  ] as const)
    assert.equal((await call(m, p, A.cashierTok, b, m === 'GET' ? {} : key())).status, 403, `${m} ${p}`);
  assert.equal((await call('GET', '/ai/agro/status', A.bmTok)).status, 200);
  for (const [m, p, b] of [
    ['POST', '/ai/agro/knowledge', sampleEarlyBlight],
    ['PUT', `/ai/agro/knowledge/${uuidv7()}`, { expectedVersion: 1 }],
    ['POST', `/ai/agro/knowledge/${uuidv7()}/submit`, {}],
    ['POST', `/ai/agro/knowledge/${uuidv7()}/approve`, {}],
    ['POST', `/ai/agro/knowledge/${uuidv7()}/reject`, { note: 'no' }],
    ['POST', `/ai/agro/knowledge/${uuidv7()}/retire`, { note: 'no' }],
    ['GET', `/ai/agro/knowledge/${uuidv7()}/shown`, undefined],
    ['POST', `/ai/agro/cases/${uuidv7()}/answer`, { answer: 'something' }],
  ] as const)
    assert.equal((await call(m, p, A.bmTok, b, m === 'GET' ? {} : key())).status, 403, `${m} ${p}: a branch manager is not an expert reviewer`);

  const d = (b: Record<string, unknown>) => diagnose(A, A.bmTok, b);
  const noCrop = await d({ symptoms: 'yellow leaves' });
  assert.equal(noCrop.status, 400);
  assert.ok(noCrop.body.errors?.some((e: any) => e.field === 'crop'));
  assert.equal((await d({ crop: 'Tomato' })).status, 400, 'a photo or symptoms are needed');
  assert.equal((await d({ crop: 'Tomato', symptoms: 'yellow leaves', colour: 'x' })).status, 400);
  assert.equal((await d({ crop: 'Tomato', image: { data: '!!!notbase64' } })).status, 400);
  assert.equal(
    (await d({ crop: 'Tomato', image: photo(Buffer.from('plain text pretending to be a photo'), 'image/jpeg') })).status,
    400,
    'bytes are checked, not the name',
  );
  assert.equal(
    (await d({ crop: 'Tomato', image: photo(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(4 * 1024 * 1024)])) })).status,
    400,
    'over 3 MB',
  );
  assert.equal((await d({ crop: 'Tomato', symptoms: 'yellow leaves', branch: 'nope' })).status, 400);
  assert.equal((await d({ crop: 'Tomato', symptoms: 'yellow leaves', branch: B.branchId })).status, 404, "another franchise's branch");
  assert.equal((await call('GET', '/ai/agro/advisory', A.bmTok)).status, 400);
  assert.equal((await call('GET', '/ai/agro/advisory?crop=Tomato&season=WINTER', A.bmTok)).status, 400);
  assert.equal((await call('GET', `/ai/agro/knowledge/${uuidv7()}/products`, A.bmTok)).status, 400, 'a branch is needed');
  assert.equal((await call('GET', `/ai/agro/knowledge/${uuidv7()}/products?branch=${A.branchId}`, A.bmTok)).status, 404);
  assert.equal(fake.calls, 0);
});

test('production starts empty: every feature says there is no approved knowledge and the photo service is not even asked; the unsure case is kept for an expert', async () => {
  const s = await call('GET', '/ai/agro/status', A.bmTok);
  assert.equal(s.body.approved, 0);
  assert.match(s.body.message, /No approved knowledge/);
  assert.equal(s.body.disclaimer, 'Advisory only - confirm with a qualified agronomist/your KVK before use');
  const t = await diagnose(A, A.bmTok, { crop: 'Tomato', symptoms: 'concentric rings on older leaves and brown spots' });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal(t.body.outcome, 'NO_KNOWLEDGE');
  assert.deepEqual(t.body.candidates, []);
  assert.equal(t.body.escalated, true);
  assert.equal(t.body.case.escalation, 'REQUESTED');
  assert.match(t.body.message, /ask an expert/);
  assert.match(t.body.disclaimer, /Advisory only/);
  const p = await diagnose(A, A.bmTok, { crop: 'Tomato', image: photo() });
  assert.equal(p.body.outcome, 'NO_KNOWLEDGE');
  assert.equal(fake.calls, 0, 'with nothing approved the photo service is not asked');
  const adv = await call('GET', '/ai/agro/advisory?crop=Tomato', A.bmTok);
  assert.equal(adv.status, 200);
  assert.equal(adv.body.empty, true);
  assert.match(adv.body.message, /No approved knowledge/);
  assert.match(adv.body.disclaimer, /Advisory only/);
});

test('review workflow: author cannot approve, a different reviewer can; reject needs a note and the author may fix and resubmit; approved entries cannot be edited; the database enforces both', async () => {
  const c = await call('POST', '/ai/agro/knowledge', A.adminTok, sampleEarlyBlight, key());
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const id = c.body.id as string;
  assert.deepEqual([c.body.status, c.body.version, c.body.reviewer], ['DRAFT', 1, null]);
  // bad entries are 400 with the field
  const bad = await call('POST', '/ai/agro/knowledge', A.adminTok, { ...sampleEarlyBlight, symptoms: [] }, key());
  assert.equal(bad.status, 400);
  assert.ok(bad.body.errors.some((e: any) => e.field === 'symptoms'));
  assert.equal((await call('POST', '/ai/agro/knowledge', A.adminTok, { ...sampleEarlyBlight, source: 'BLOG' }, key())).status, 400);
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/approve`, A.admin2Tok, {}, key())).status, 409, 'a draft is not reviewed before it is submitted');
  // a draft is invisible to staff who are not reviewers
  assert.equal((await call('GET', `/ai/agro/knowledge/${id}`, A.bmTok)).status, 404);
  assert.equal((await call('GET', '/ai/agro/knowledge', A.bmTok)).body.items.length, 0);
  assert.equal((await call('GET', '/ai/agro/knowledge', A.admin2Tok)).body.items.length, 1);
  // only the author edits; the version guards the edit
  assert.equal((await call('PUT', `/ai/agro/knowledge/${id}`, A.admin2Tok, { ...sampleEarlyBlight, expectedVersion: 1 }, key())).status, 403);
  assert.equal((await call('PUT', `/ai/agro/knowledge/${id}`, A.adminTok, { ...sampleEarlyBlight, expectedVersion: 9 }, key())).status, 409);
  assert.equal((await call('PUT', `/ai/agro/knowledge/${id}`, A.adminTok, sampleEarlyBlight, key())).status, 400, 'the version you saw is required');
  const e = await call('PUT', `/ai/agro/knowledge/${id}`, A.adminTok, { ...sampleEarlyBlight, nameEn: 'Early blight (A. solani)', expectedVersion: 1 }, key());
  assert.equal(e.status, 200, JSON.stringify(e.body));
  assert.equal(e.body.version, 2);
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/submit`, A.admin2Tok, {}, key())).status, 403, 'only the author submits');
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/submit`, A.adminTok, {}, key())).status, 200);
  // the author cannot review their own entry
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/approve`, A.adminTok, {}, key())).status, 403);
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/reject`, A.adminTok, { note: 'mine' }, key())).status, 403);
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/reject`, A.admin2Tok, {}, key())).status, 400, 'a rejection needs a note');
  const rj = await call('POST', `/ai/agro/knowledge/${id}/reject`, A.admin2Tok, { note: 'source page missing' }, key());
  assert.equal(rj.status, 200);
  assert.deepEqual([rj.body.status, rj.body.reviewNote], ['REJECTED', 'source page missing']);
  // the author fixes it: back to DRAFT at version 3, then submitted again and approved by the other person
  const fix = await call('PUT', `/ai/agro/knowledge/${id}`, A.adminTok, { ...sampleEarlyBlight, sourceRef: 'SAMPLE - page 12', expectedVersion: 2 }, key());
  assert.deepEqual([fix.body.status, fix.body.version, fix.body.reviewNote], ['DRAFT', 3, null]);
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/submit`, A.adminTok, {}, key())).status, 200);
  const ok = await call('POST', `/ai/agro/knowledge/${id}/approve`, A.admin2Tok, { note: 'checked against the source' }, key());
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.status, 'APPROVED');
  assert.ok(ok.body.reviewer && ok.body.reviewer !== ok.body.author && ok.body.reviewedAt);
  // an approved entry is not edited, approved again or rejected
  assert.equal((await call('PUT', `/ai/agro/knowledge/${id}`, A.adminTok, { ...sampleEarlyBlight, expectedVersion: 3 }, key())).status, 409);
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/approve`, A.admin2Tok, {}, key())).status, 409);
  // the database refuses what the application refuses
  await assert.rejects(db.admin.query(`UPDATE ai.agro_knowledge SET reviewer = author WHERE id = $1`, [id]), /agro_reviewer_not_author|IMMUTABLE/);
  await assert.rejects(db.admin.query(`UPDATE ai.agro_knowledge SET chemical = 'changed' WHERE id = $1`, [id]), /IMMUTABLE_RECORD/);
  const draft = await call('POST', '/ai/agro/knowledge', A.adminTok, sampleWithDose, key());
  await assert.rejects(
    db.admin.query(`UPDATE ai.agro_knowledge SET status = 'APPROVED', reviewer = author, reviewed_at = now() WHERE id = $1`, [draft.body.id]),
    /agro_reviewer_not_author/,
  );
  await assert.rejects(db.admin.query(`UPDATE ai.agro_knowledge SET status = 'APPROVED' WHERE id = $1`, [draft.body.id]), /agro_approved_has_reviewer/);
  // staff see it now
  assert.equal((await call('GET', `/ai/agro/knowledge/${id}`, A.bmTok)).status, 200);
  assert.equal((await call('GET', '/ai/agro/knowledge', A.bmTok)).body.items.length, 1);
  // the other franchise sees nothing of it
  assert.equal((await call('GET', `/ai/agro/knowledge/${id}`, B.adminTok)).status, 404);
  assert.equal((await call('GET', '/ai/agro/knowledge', B.adminTok)).body.items.length, 0);
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/retire`, B.adminTok, { note: 'x y z' }, key())).status, 404);
  // retire needs a note, hides it again
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/retire`, A.adminTok, {}, key())).status, 400);
  const rt = await call('POST', `/ai/agro/knowledge/${id}/retire`, A.adminTok, { note: 'superseded by a newer edition' }, key());
  assert.equal(rt.body.status, 'RETIRED');
  assert.equal((await call('GET', `/ai/agro/knowledge/${id}`, A.bmTok)).status, 404);
  const t = await diagnose(A, A.bmTok, { crop: 'Tomato', symptoms: 'concentric rings on older leaves and brown spots with yellow halo' });
  assert.equal(t.body.outcome, 'NO_KNOWLEDGE', 'a retired entry is never shown');
  // clear the field for the next tests
  await db.admin.query(`DELETE FROM ai.agro_shown WHERE tenant_id = $1`, [A.id]).catch(() => null);
});

let blightId: string;
let whiteflyId: string;
test('crop doctor, text path: a described problem matches an approved entry; what was shown is logged', async () => {
  blightId = await approved(A, sampleEarlyBlight);
  whiteflyId = await approved(A, sampleWithDose);
  const t = await diagnose(A, A.bmTok, {
    crop: 'tomato',
    stage: 'Vegetative',
    symptoms: 'concentric rings on older leaves and brown spots with a yellow halo',
    branch: A.branchId,
  });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  assert.equal(t.body.outcome, 'MATCHED');
  assert.equal(t.body.escalated, false);
  assert.equal(t.body.candidates.length, 1);
  const c = t.body.candidates[0];
  assert.equal(c.names.en, 'Early blight');
  assert.deepEqual(c.source, { name: 'KVK', ref: 'SAMPLE - not for field use' });
  assert.match(c.source.ref, /SAMPLE/, 'sample content is marked as such');
  assert.ok(c.confidence >= 0.6 && c.confidence <= 0.85);
  assert.equal(c.control.dose, null, 'no dose unless the entry states one');
  assert.match(t.body.disclaimer, /^Advisory only - confirm with a qualified agronomist\/your KVK before use$/);
  assert.equal(t.body.case.via, 'TEXT');
  assert.equal(t.body.case.photo, null);
  const shown = await db.admin.query(`SELECT surface, knowledge_id::text, shown_to::text FROM ai.agro_shown WHERE case_id = $1`, [t.body.case.id]);
  assert.deepEqual(
    shown.rows.map((r) => [r.surface, r.knowledge_id]),
    [['DIAGNOSIS', blightId]],
  );
  assert.equal((await call('GET', `/ai/agro/knowledge/${blightId}/shown`, A.adminTok)).body.items.length, 1);
  // a description that fits nothing: not sure, kept as an expert case, nothing shown
  const n = await diagnose(A, A.bmTok, { crop: 'Tomato', symptoms: 'plants look tired' });
  assert.equal(n.body.outcome, 'NOT_SURE');
  assert.deepEqual(n.body.candidates, []);
  assert.equal(n.body.case.escalation, 'REQUESTED');
  // another crop has no knowledge
  assert.equal((await diagnose(A, A.bmTok, { crop: 'Wheat', symptoms: 'concentric rings on older leaves and brown spots' })).body.outcome, 'NO_KNOWLEDGE');
  assert.equal(fake.calls, 0);
});

test('crop doctor, photo path: location data is removed before the photo leaves, a good match is shown, doubt becomes an expert case, a bad photo asks for another', async () => {
  fake.result = sees('Early blight', 0.82);
  const ok = await diagnose(A, A.bmTok, { crop: 'Tomato', stage: 'Vegetative', symptoms: 'spots', image: photo() });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.outcome, 'MATCHED');
  assert.equal(ok.body.source, 'fake-vision');
  assert.equal(ok.body.candidates[0].level, 'high');
  assert.equal(ok.body.candidates[0].confidence, 0.82);
  assert.equal(ok.body.case.via, 'PHOTO');
  assert.match(ok.body.case.photo.sha256, /^[0-9a-f]{64}$/);
  assert.equal(fake.lastImage!.includes(0xe1) && Buffer.from(fake.lastImage!).includes(Buffer.from([0xff, 0xe1])), false, 'the EXIF segment is not sent');
  assert.deepEqual(fake.lastInput, { crop: 'Tomato', stage: 'Vegetative', symptoms: 'spots', mediaType: 'image/jpeg' });
  const stored = await db.admin.query(`SELECT photo_bytes, photo_type FROM ai.agro_case WHERE id = $1`, [ok.body.case.id]);
  assert.equal(stored.rows[0].photo_type, 'image/jpeg');

  fake.result = sees('Early blight', 0.45);
  const low = await diagnose(A, A.bmTok, { crop: 'Tomato', image: photo() });
  assert.equal(low.body.outcome, 'NOT_SURE');
  assert.deepEqual(low.body.candidates, []);
  assert.equal(low.body.escalated, true);
  assert.equal(low.body.case.escalation, 'REQUESTED');
  assert.match(low.body.message, /ask an expert/);

  fake.result = sees('Something unlisted', 0.95);
  assert.equal(
    (await diagnose(A, A.bmTok, { crop: 'Tomato', image: photo() })).body.outcome,
    'NOT_SURE',
    'a confident name that is not in the approved knowledge is not shown',
  );

  fake.result = { poorImage: true, notCrop: false, candidates: [] };
  const poor = await diagnose(A, A.bmTok, { crop: 'Tomato', image: photo() });
  assert.equal(poor.body.outcome, 'POOR_IMAGE');
  assert.match(poor.body.message, /clearer photo/);
  fake.result = { poorImage: false, notCrop: true, candidates: [] };
  assert.equal((await diagnose(A, A.bmTok, { crop: 'Tomato', image: photo() })).body.outcome, 'NOT_CROP');

  fake.result = 'down';
  const before = Number((await db.admin.query(`SELECT count(*)::int AS n FROM ai.agro_case WHERE tenant_id = $1`, [A.id])).rows[0].n);
  assert.equal((await diagnose(A, A.bmTok, { crop: 'Tomato', image: photo() })).status, 502);
  assert.equal(
    Number((await db.admin.query(`SELECT count(*)::int AS n FROM ai.agro_case WHERE tenant_id = $1`, [A.id])).rows[0].n),
    before,
    'a failed call leaves no case',
  );
  fake.result = sees('Early blight', 0.9);
});

test('expert cases: the person can ask for an expert, only a reviewer answers, the answer is the expert text with their id, and the asker sees only their own cases', async () => {
  const m = await diagnose(A, A.bmTok, { crop: 'Tomato', symptoms: 'concentric rings on older leaves and brown spots with yellow halo' });
  const id = m.body.case.id as string;
  assert.equal(m.body.case.escalation, 'NONE');
  assert.equal((await call('POST', `/ai/agro/cases/${id}/answer`, A.adminTok, { answer: 'no request yet' }, key())).status, 409, 'nothing asked yet');
  const esc = await call('POST', `/ai/agro/cases/${id}/escalate`, A.bmTok, { note: 'farmer is not convinced' }, key());
  assert.equal(esc.status, 200, JSON.stringify(esc.body));
  assert.equal(esc.body.escalation, 'REQUESTED');
  assert.equal((await call('POST', `/ai/agro/cases/${id}/escalate`, A.bmTok, {}, key())).status, 409);
  // the manager sees the queue; the asker sees their own; the other franchise nothing
  const q = await call('GET', '/ai/agro/cases?escalation=REQUESTED', A.adminTok);
  assert.ok(q.body.items.some((c: any) => c.id === id));
  assert.equal((await call('GET', '/ai/agro/cases?escalation=BOGUS', A.adminTok)).status, 400);
  assert.ok((await call('GET', '/ai/agro/cases', A.bmTok)).body.items.some((c: any) => c.id === id));
  assert.equal((await call('GET', `/ai/agro/cases/${id}`, B.adminTok)).status, 404);
  assert.equal((await call('GET', '/ai/agro/cases', B.adminTok)).body.items.length, 0);
  assert.equal((await call('POST', `/ai/agro/cases/${id}/escalate`, B.bmTok, {}, key())).status, 404);
  assert.equal((await call('POST', `/ai/agro/cases/${id}/answer`, B.adminTok, { answer: 'cross franchise' }, key())).status, 404);
  assert.equal((await call('POST', `/ai/agro/cases/${id}/answer`, A.adminTok, { answer: 'x' }, key())).status, 400);
  const an = await call('POST', `/ai/agro/cases/${id}/answer`, A.adminTok, { answer: 'Looks like early blight; confirm with the KVK officer.' }, key());
  assert.equal(an.status, 200, JSON.stringify(an.body));
  assert.deepEqual([an.body.escalation, an.body.expertAnswer], ['ANSWERED', 'Looks like early blight; confirm with the KVK officer.']);
  assert.ok(an.body.answeredBy && an.body.answeredAt);
  assert.equal((await call('POST', `/ai/agro/cases/${id}/answer`, A.adminTok, { answer: 'again please' }, key())).status, 409);
  const mine = await call('GET', `/ai/agro/cases/${id}`, A.bmTok);
  assert.equal(mine.body.case.expertAnswer, 'Looks like early blight; confirm with the KVK officer.');
  // an owner's case is not visible to another non-reviewer: the cashier has no access at all, and the manager's case is the manager's
  const own = await diagnose(A, A.adminTok, { crop: 'Tomato', symptoms: 'plants look tired' });
  assert.equal((await call('GET', `/ai/agro/cases/${own.body.case.id}`, A.bmTok)).status, 404, 'a case of someone else');
});

async function sku(
  f: F,
  code: string,
  ingredients: string[],
  opts: { reg?: 'valid' | 'expired' | 'none'; stock?: number; branch?: string; expiredBatch?: boolean; blocked?: boolean; status?: string } = {},
): Promise<string> {
  const uom = uuidv7();
  const id = uuidv7();
  await db.admin.query(`INSERT INTO catalogue.uom (tenant_id, id, code, name) VALUES ($1, $2, $3, $3)`, [f.id, uom, `U${++uomSeq}`]);
  await db.admin.query(`INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id, sale_blocked, status) VALUES ($1, $2, $3, $3, $4, $5, $6)`, [
    f.id,
    id,
    code,
    uom,
    opts.blocked ?? false,
    opts.status ?? 'ACTIVE',
  ]);
  for (const name of ingredients) {
    const ex = await db.admin.query(`SELECT id FROM catalogue.ingredient WHERE tenant_id = $1 AND lower(name) = lower($2)`, [f.id, name]);
    const ing = ex.rows[0]?.id ?? uuidv7();
    if (!ex.rows[0]) await db.admin.query(`INSERT INTO catalogue.ingredient (tenant_id, id, name) VALUES ($1, $2, $3)`, [f.id, ing, name]);
    await db.admin.query(`INSERT INTO catalogue.sku_composition (tenant_id, sku_id, ingredient_id, percentage) VALUES ($1, $2, $3, 20)`, [f.id, id, ing]);
  }
  const reg = opts.reg ?? 'valid';
  if (reg !== 'none')
    await db.admin.query(
      `INSERT INTO compliance.product_registration (tenant_id, id, sku_id, reg_number, valid_from, valid_to) VALUES ($1, $2, $3, $4, $5, $6)`,
      [f.id, uuidv7(), id, `CIB-${code}`, reg === 'valid' ? '2020-01-01' : '2015-01-01', reg === 'valid' ? '2099-12-31' : '2016-01-01'],
    );
  const qty = opts.stock ?? 10;
  if (qty > 0) {
    const wh = await warehouse(f, opts.branch ?? f.branchId);
    let batch = '00000000-0000-0000-0000-000000000000';
    if (opts.expiredBatch) {
      batch = uuidv7();
      await db.admin.query(`INSERT INTO inventory.batch (tenant_id, id, sku_id, batch_no, expiry_date) VALUES ($1, $2, $3, 'OLD1', '2020-01-01')`, [
        f.id,
        batch,
        id,
      ]);
    }
    await db.admin.query(`INSERT INTO inventory.stock_balance (tenant_id, warehouse_id, sku_id, batch_id, on_hand) VALUES ($1, $2, $3, $4, $5)`, [
      f.id,
      wh,
      id,
      batch,
      qty,
    ]);
  }
  return id;
}
let uomSeq = 0;
const whs = new Map<string, string>();
async function warehouse(f: F, branch: string): Promise<string> {
  const k = `${f.id}:${branch}`;
  if (!whs.has(k)) {
    const id = uuidv7();
    await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, $4, 'Godown')`, [
      f.id,
      id,
      branch,
      `W${id.slice(-8)}`,
    ]);
    whs.set(k, id);
  }
  return whs.get(k)!;
}

test('product list: only products with the entry ingredient that are active, registered, allowed and in stock at the branch; each exclusion says why; no dose unless the entry has one', async () => {
  await sku(A, 'MZ-OK', ['Mancozeb', 'Zineb'], { stock: 25 });
  await sku(A, 'MZ-NOSTOCK', ['Mancozeb'], { stock: 0 });
  await sku(A, 'MZ-OTHERBRANCH', ['Mancozeb'], { stock: 40, branch: A.branchB });
  await sku(A, 'MZ-EXPIRED', ['Mancozeb'], { stock: 12, expiredBatch: true });
  await sku(A, 'MZ-UNREG', ['Mancozeb']);
  await db.admin.query(`DELETE FROM compliance.product_registration WHERE tenant_id = $1 AND reg_number = 'CIB-MZ-UNREG'`, [A.id]).catch(() => null);
  await sku(A, 'MZ-NOREG', ['Mancozeb'], { reg: 'none' });
  await sku(A, 'MZ-LAPSED', ['Mancozeb'], { reg: 'expired' });
  await sku(A, 'MZ-BLOCKED', ['Mancozeb'], { blocked: true });
  await sku(A, 'MZ-INACTIVE', ['Mancozeb'], { status: 'INACTIVE' });
  const restr = await sku(A, 'MZ-RESTR', ['Mancozeb', 'Paraquat']);
  await db.admin.query(
    `INSERT INTO compliance.restricted_ingredient (tenant_id, id, name, name_norm, scope, restriction, reference, effective_from) VALUES ($1, $2, 'Paraquat', 'paraquat', 'LOCAL', 'BANNED', 'test list', '2020-01-01')`,
    [A.id, uuidv7()],
  );
  await sku(A, 'UREA', ['Urea']);
  assert.ok(restr);

  const r = await call('GET', `/ai/agro/knowledge/${blightId}/products?branch=${A.branchId}`, A.bmTok);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(
    r.body.products.map((p: any) => p.code),
    ['MZ-OK'],
  );
  assert.equal(r.body.products[0].stockQty, 25);
  assert.deepEqual(r.body.products[0].matchedIngredients, ['Mancozeb']);
  const why = Object.fromEntries(r.body.excluded.map((x: any) => [x.code, x.reason]));
  assert.match(why['MZ-NOSTOCK'], /no sellable stock/);
  assert.match(why['MZ-OTHERBRANCH'], /no sellable stock/);
  assert.match(why['MZ-EXPIRED'], /no sellable stock/);
  assert.match(why['MZ-NOREG'], /registration/);
  assert.match(why['MZ-LAPSED'], /registration/);
  assert.match(why['MZ-BLOCKED'], /blocked/);
  assert.match(why['MZ-INACTIVE'], /not active/);
  assert.match(why['MZ-RESTR'], /restricted/);
  assert.equal(why['UREA'], undefined);
  assert.match(r.body.staffOnly, /For staff/);
  assert.match(r.body.disclaimer, /Advisory only/);
  assert.equal(r.body.problem.control.dose, null, 'no dose where the entry states none');
  assert.equal(JSON.stringify(r.body).match(/\b\d+\s*(ml|gm?|kg)\b/i), null, 'no dose-like figure in the answer');
  // branch B of the same franchise sees its own stock
  const b2 = await call('GET', `/ai/agro/knowledge/${blightId}/products?branch=${A.branchB}`, A.bmTok);
  assert.deepEqual(
    b2.body.products.map((p: any) => p.code),
    ['MZ-OTHERBRANCH'],
  );
  // an entry that states a dose shows it with its source; no product is ever given a dose of its own
  const w = await call('GET', `/ai/agro/knowledge/${whiteflyId}/products?branch=${A.branchId}`, A.bmTok);
  assert.equal(w.status, 200);
  assert.equal(w.body.problem.control.dose.text, sampleWithDose.doseText);
  assert.deepEqual([w.body.problem.control.dose.source, w.body.problem.control.dose.sourceRef], ['CIBRC_LABEL', 'SAMPLE - not for field use']);
  assert.equal(w.body.products.length, 0);
  assert.match(w.body.note, /No product/);
  // unapproved entry, practice entry and another franchise
  const draft = await call('POST', '/ai/agro/knowledge', A.adminTok, { ...sampleEarlyBlight, nameEn: 'Late blight' }, key());
  assert.equal(
    (await call('GET', `/ai/agro/knowledge/${draft.body.id}/products?branch=${A.branchId}`, A.adminTok)).status,
    404,
    'never for an unapproved entry',
  );
  assert.equal((await call('GET', `/ai/agro/knowledge/${blightId}/products?branch=${B.branchId}`, A.bmTok)).status, 404, "another franchise's branch");
  assert.equal((await call('GET', `/ai/agro/knowledge/${blightId}/products?branch=${B.branchId}`, B.bmTok)).status, 404, "another franchise's entry");
  const logged = await db.admin.query(`SELECT count(*)::int AS n FROM ai.agro_shown WHERE tenant_id = $1 AND surface = 'PRODUCTS'`, [A.id]);
  assert.ok(logged.rows[0].n >= 2);
});

test('crop advisory: sections from approved entries of the crop, stage and season, with sources and the banner; a weather note only when a fresh forecast is stored', async () => {
  const none = await call('GET', '/ai/agro/advisory?crop=Tomato&season=KHARIF&stage=Vegetative', A.bmTok);
  assert.deepEqual(
    none.body.sections.map((s: any) => s.title),
    ['Common problems'],
  );
  await approved(A, sampleSowing);
  await approved(A, sampleNutrient);
  await approved(A, sampleIrrigation);
  const draftOnly = await call(
    'POST',
    '/ai/agro/knowledge',
    A.adminTok,
    { ...sampleIrrigation, nameEn: 'Irrigation draft', summary: 'SAMPLE: unapproved text' },
    key(),
  );
  assert.equal(draftOnly.status, 201);
  const adv = await call('GET', `/ai/agro/advisory?crop=Tomato&season=KHARIF&stage=Vegetative&branch=${A.branchId}`, A.bmTok);
  assert.equal(adv.status, 200, JSON.stringify(adv.body));
  assert.deepEqual(
    adv.body.sections.map((s: any) => s.title),
    ['Sowing window', 'Nutrient schedule', 'Irrigation', 'Common problems'],
  );
  assert.equal(adv.body.weatherNote, null, 'no forecast stored');
  assert.match(adv.body.disclaimer, /Advisory only/);
  const irrigation = adv.body.sections.find((s: any) => s.title === 'Irrigation').items;
  assert.equal(irrigation.length, 1, 'the unapproved draft is not in the advisory');
  assert.doesNotMatch(JSON.stringify(adv.body), /unapproved text/);
  assert.ok(adv.body.sections.every((s: any) => s.items.every((i: any) => i.source && i.sourceRef && i.version)));
  const rabi = await call('GET', '/ai/agro/advisory?crop=Tomato&season=RABI', A.bmTok);
  assert.ok(!rabi.body.sections.some((s: any) => s.title === 'Sowing window'));
  assert.equal((await call('GET', '/ai/agro/advisory?crop=Tomato', B.bmTok)).body.empty, true, 'the other franchise has no knowledge');
  // a stored fresh forecast adds a note quoting it
  const loc = uuidv7();
  await db.admin.query(`INSERT INTO ai.weather_location (tenant_id, id, branch_id, name, latitude, longitude) VALUES ($1, $2, $3, 'Farm belt', 17.68, 74.02)`, [
    A.id,
    loc,
    A.branchId,
  ]);
  const top = Math.floor(Date.now() / 3_600_000) * 3_600_000;
  const hourly = Array.from({ length: 48 }, (_, i) => ({ time: new Date(top + i * 3_600_000).toISOString(), precipMm: 0, tempC: 30, windKmh: 6 }));
  await db.admin.query(
    `INSERT INTO ai.weather_snapshot (tenant_id, id, location_id, source, hourly, hours) VALUES ($1, $2, $3, 'fake-weather', $4::jsonb, 48)`,
    [A.id, uuidv7(), loc, JSON.stringify(hourly)],
  );
  const w = await call('GET', `/ai/agro/advisory?crop=Tomato&branch=${A.branchId}`, A.bmTok);
  assert.match(w.body.weatherNote, /fake-weather.*rain 0 mm/);
  assert.equal((await call('GET', `/ai/agro/advisory?crop=Tomato&branch=${B.branchId}`, A.bmTok)).status, 404, "another franchise's branch");
});

// ---- bulk import of knowledge from a CSV (the agronomist's spreadsheet) ----------------------------------------------------------------------------------------------------------
const CSV_HEAD = 'kind,crop,nameEn,nameHi,symptoms,source,sourceRef,chemical,ingredients,doseText\r\n';
const csvRow = (name: string, over: Partial<Record<string, string>> = {}): string => {
  const v = {
    kind: 'DISEASE',
    crop: 'Onion',
    nameEn: name,
    nameHi: '',
    symptoms: 'purple blotches; yellow halo',
    source: 'ICAR',
    sourceRef: 'SAMPLE import test',
    chemical: '',
    ingredients: '',
    doseText: '',
    ...over,
  };
  return [v.kind, v.crop, v.nameEn, v.nameHi, `"${v.symptoms}"`, v.source, v.sourceRef, v.chemical, v.ingredients, v.doseText].join(',') + '\r\n';
};
const knowledgeCount = async (f: F): Promise<number> =>
  (await db.admin.query(`SELECT count(*)::int AS n FROM ai.agro_knowledge WHERE tenant_id = $1`, [f.id])).rows[0].n;

test('import: the template is the owner only; a dry run saves nothing and names the wrong lines; a good file becomes DRAFTS by the importer and none is approved', async () => {
  assert.equal((await call('GET', '/ai/agro/knowledge-template', A.bmTok)).status, 403);
  const tpl = await call('GET', '/ai/agro/knowledge-template', A.adminTok);
  assert.equal(tpl.status, 200);
  assert.ok(tpl.body.columns.includes('sourceRef') && tpl.body.csv.startsWith('kind,crop,nameEn'));
  assert.equal((await call('POST', '/ai/agro/knowledge/import', A.bmTok, { csv: CSV_HEAD + csvRow('Purple blotch') }, key())).status, 403);
  const before = await knowledgeCount(A);
  const good = CSV_HEAD + csvRow('Purple blotch', { nameHi: 'बैंगनी धब्बा' }) + csvRow('Downy mildew');
  const dry = await call('POST', '/ai/agro/knowledge/import', A.adminTok, { csv: good, dryRun: true }, key());
  assert.equal(dry.status, 200, JSON.stringify(dry.body));
  assert.deepEqual([dry.body.dryRun, dry.body.valid, dry.body.invalid, dry.body.created], [true, 2, 0, []]);
  assert.equal(await knowledgeCount(A), before, 'a dry run saves nothing');
  // one bad row (no symptoms, an unknown source) refuses the whole file and names the line
  const bad = CSV_HEAD + csvRow('Fine one') + csvRow('Broken', { symptoms: '', source: 'WHATSAPP' });
  const refused = await call('POST', '/ai/agro/knowledge/import', A.adminTok, { csv: bad }, key());
  assert.equal(refused.status, 200);
  assert.deepEqual([refused.body.valid, refused.body.invalid, refused.body.created], [1, 1, []]);
  const wrong = refused.body.rows.find((r: any) => !r.ok);
  assert.equal(wrong.line, 3);
  assert.ok(wrong.errors.some((e: any) => e.field === 'source') && wrong.errors.some((e: any) => e.field === 'symptoms'), JSON.stringify(wrong));
  assert.equal(await knowledgeCount(A), before, 'all or nothing: the fine row was not saved either');
  // the good file
  const done = await call('POST', '/ai/agro/knowledge/import', A.adminTok, { csv: good }, key());
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(done.body.created.length, 2);
  const rows = (
    await db.admin.query(
      `SELECT status, name_en, name_hi, symptoms, reviewer FROM ai.agro_knowledge WHERE tenant_id = $1 AND crop = 'Onion' ORDER BY name_en`,
      [A.id],
    )
  ).rows;
  assert.deepEqual(
    rows.map((r: any) => [r.status, r.name_en, r.reviewer]),
    [
      ['DRAFT', 'Downy mildew', null],
      ['DRAFT', 'Purple blotch', null],
    ],
  );
  assert.deepEqual(rows[1].symptoms, ['purple blotches', 'yellow halo']);
  assert.equal(rows[1].name_hi, 'बैंगनी धब्बा');
  // nothing imported is shown to staff until a different person approves it
  const staff = await call('GET', '/ai/agro/knowledge?crop=Onion', A.bmTok);
  assert.equal(staff.status, 200);
  assert.deepEqual(staff.body.items, []);
  // the same file again: every row already exists; the same name twice in one file; another franchise may import the same names
  const again = await call('POST', '/ai/agro/knowledge/import', A.adminTok, { csv: good }, key());
  assert.deepEqual([again.body.invalid, again.body.created], [2, []]);
  assert.match(again.body.rows[0].errors[0].message, /already exists/);
  const twice = await call('POST', '/ai/agro/knowledge/import', A.adminTok, { csv: CSV_HEAD + csvRow('Alternaria') + csvRow('alternaria') }, key());
  assert.deepEqual([twice.body.invalid, twice.body.created], [1, []]);
  assert.equal((await call('POST', '/ai/agro/knowledge/import', B.adminTok, { csv: good }, key())).body.created.length, 2);
  // an imported draft goes through the same sign-off: the importer cannot approve it, a different reviewer can
  const id = done.body.created[0];
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/submit`, A.adminTok, {}, key())).status, 200);
  assert.equal(
    (await call('POST', `/ai/agro/knowledge/${id}/approve`, A.adminTok, {}, key())).status >= 400,
    true,
    'the importer cannot approve their own import',
  );
  assert.equal((await call('POST', `/ai/agro/knowledge/${id}/approve`, A.admin2Tok, {}, key())).status, 200);
});

test('import: a file that is not the template, empty, too large, or has unknown fields is refused with 400 and the reason', async () => {
  const post = (b: unknown) => call('POST', '/ai/agro/knowledge/import', A.adminTok, b, key());
  for (const [what, b] of [
    ['no csv', {}],
    ['csv not text', { csv: 5 }],
    ['empty', { csv: '  ' }],
    ['header only', { csv: CSV_HEAD }],
    ['unknown column', { csv: 'kind,crop,nameEn,source,sourceRef,colour\r\nDISEASE,Onion,X,ICAR,ref,red\r\n' }],
    ['missing column', { csv: 'kind,crop,nameEn\r\nDISEASE,Onion,X\r\n' }],
    ['unclosed quote', { csv: CSV_HEAD + 'DISEASE,Onion,"X' }],
    ['unknown field', { csv: CSV_HEAD + csvRow('Y'), approve: true }],
    ['bad dryRun', { csv: CSV_HEAD + csvRow('Y'), dryRun: 'yes' }],
    ['too large', { csv: 'kind,crop,nameEn,source,sourceRef\r\n' + 'x'.repeat(1_000_001) }],
  ] as const) {
    const r = await post(b);
    assert.equal(r.status, 400, `${what}: ${JSON.stringify(r.body)}`);
  }
});
