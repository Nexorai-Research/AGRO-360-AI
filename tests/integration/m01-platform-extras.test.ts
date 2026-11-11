import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import {
  acknowledgeAnnouncement,
  createAnnouncement,
  decideSupportAccess,
  endSupportAccess,
  exportFranchiseData,
  listAnnouncements,
  listDataExports,
  myAnnouncements,
  myBranding,
  publishAnnouncement,
  requestSupportAccess,
  revokeSupportAccess,
  setBranding,
  terminateFranchise,
  useSupportAccess,
  withdrawAnnouncement,
} from '#platform';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';
import { idem, operator } from '../helpers/platform.ts';

// M01 announcements (UC-017), branding (UC-424), support access (UC-014), full data export (UC-019) and terminate with export (UC-009) on real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const op = operator('extras');
const op2 = operator('extras2');
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const as = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor: string = uuidv7()) =>
  withTenant(db.app, { ...w.ctx, actorId: actor } as RequestContext, fn);

test('an announcement is drafted, published to everyone or to chosen franchises, seen and acknowledged per user, and withdrawn', async () => {
  const a = await seedWorld(db, { code: 'an1' });
  const b = await seedWorld(db, { code: 'an2' });
  await refused(createAnnouncement(db.platform, op, idem(), { title: 'x', body: 'y' }), 'VALIDATION_FAILED');
  await refused(createAnnouncement(db.platform, op, idem(), { title: 'Maintenance', body: 'Tonight 11pm', severity: 'LOUD' }), 'VALIDATION_FAILED');
  await refused(createAnnouncement(db.platform, op, idem(), { title: 'Maintenance', body: 'Tonight 11pm', targetTenants: [uuidv7()] }), 'VALIDATION_FAILED');
  const all = (await createAnnouncement(db.platform, op, idem(), { title: 'Maintenance window', body: 'Sunday 11pm to 1am', severity: 'WARNING' })).result;
  const onlyA = (await createAnnouncement(db.platform, op, idem(), { title: 'New feature for you', body: 'Quotations are live', targetTenants: [a.tenantId] }))
    .result;
  assert.equal(all.status, 'DRAFT');
  assert.deepEqual(await as(a, (tx) => myAnnouncements(tx)), [], 'a draft is not visible');
  await publishAnnouncement(db.platform, op, idem(), all.id);
  await publishAnnouncement(db.platform, op, idem(), onlyA.id);
  await refused(publishAnnouncement(db.platform, op, idem(), all.id), 'INVALID_TRANSITION');
  assert.equal((await as(a, (tx) => myAnnouncements(tx))).length, 2);
  assert.deepEqual(
    (await as(b, (tx) => myAnnouncements(tx))).map((x) => x.title),
    ['Maintenance window'],
    'a targeted one is hidden from others',
  );
  const user = uuidv7();
  await as(a, (tx) => acknowledgeAnnouncement(tx, all.id), user);
  await as(a, (tx) => acknowledgeAnnouncement(tx, all.id), user); // repeat is harmless
  const mine = await as(a, (tx) => myAnnouncements(tx), user);
  assert.equal(mine.find((x) => x.id === all.id)!.acknowledged, true);
  assert.equal(mine.find((x) => x.id === onlyA.id)!.acknowledged, false);
  await refused(
    as(b, (tx) => acknowledgeAnnouncement(tx, onlyA.id)),
    'NOT_FOUND',
  );
  assert.equal((await listAnnouncements(db.platform, op)).find((x) => x.id === all.id)!.ackCount, 1);
  await withdrawAnnouncement(db.platform, op, idem(), all.id);
  assert.deepEqual(
    (await as(a, (tx) => myAnnouncements(tx))).map((x) => x.id),
    [onlyA.id],
    'withdrawn is gone',
  );
  const ended = (
    await createAnnouncement(db.platform, op, idem(), {
      title: 'Old news',
      body: 'Past item',
      startsAt: '2020-01-01T00:00:00Z',
      endsAt: '2020-02-01T00:00:00Z',
    })
  ).result;
  await publishAnnouncement(db.platform, op, idem(), ended.id);
  assert.equal(
    (await as(a, (tx) => myAnnouncements(tx))).some((x) => x.id === ended.id),
    false,
    'outside its window it is hidden',
  );
});

test('branding is set by the platform and read only by its own franchise', async () => {
  const a = await seedWorld(db, { code: 'br1' });
  const b = await seedWorld(db, { code: 'br2' });
  assert.equal(await as(a, (tx) => myBranding(tx)), null);
  await refused(setBranding(db.platform, op, idem(), a.tenantId, { primaryColor: 'green' }), 'VALIDATION_FAILED');
  await refused(setBranding(db.platform, op, idem(), a.tenantId, { logoUrl: 'http://x.example/logo.png' }), 'VALIDATION_FAILED');
  await refused(setBranding(db.platform, op, idem(), uuidv7(), { displayName: 'Nobody' }), 'NOT_FOUND');
  const first = (
    await setBranding(db.platform, op, idem(), a.tenantId, {
      displayName: 'Kisan Seva Kendra',
      primaryColor: '#1A7F37',
      logoUrl: 'https://cdn.example/logo.png',
      supportPhone: '+91 98765 43210',
    })
  ).result;
  assert.equal(first.version, 1);
  const second = (await setBranding(db.platform, op, idem(), a.tenantId, { displayName: 'Kisan Seva Kendra', primaryColor: '#145A2A' })).result;
  assert.equal(second.version, 2);
  const seen = await as(a, (tx) => myBranding(tx));
  assert.equal(seen!.primaryColor, '#145A2A');
  assert.equal(seen!.logoUrl, null, 'a full replace: what is not sent is cleared');
  assert.equal(await as(b, (tx) => myBranding(tx)), null, 'another franchise sees nothing');
  await assert.rejects(
    as(a, (tx) => tx.query(`UPDATE platform.franchise_branding SET display_name = 'Mine'`)),
    /permission denied/i,
  );
});

test('support access: asked by an operator, approved by the franchise for a bounded time, used under audit, revoked or expired', async () => {
  const w = await seedWorld(db, { code: 'sp1' });
  await refused(useSupportAccess(db.platform, op, w.tenantId, 'look at invoices'), 'SUPPORT_ACCESS_REQUIRED');
  await refused(requestSupportAccess(db.platform, op, idem(), w.tenantId, { reason: 'x' }), 'VALIDATION_FAILED');
  const req = (await requestSupportAccess(db.platform, op, idem(), w.tenantId, { reason: 'invoice numbering looks wrong' })).result;
  assert.equal(req.status, 'REQUESTED');
  assert.equal(req.active, false);
  await refused(requestSupportAccess(db.platform, op, idem(), w.tenantId, { reason: 'second try while open' }), 'DUPLICATE');
  await refused(useSupportAccess(db.platform, op, w.tenantId, 'look'), 'SUPPORT_ACCESS_REQUIRED'); // not approved yet
  await refused(
    as(w, (tx) => decideSupportAccess(tx, req.id, { approve: true, hours: 48 })),
    'VALIDATION_FAILED',
  );
  const ok = await as(w, (tx) => decideSupportAccess(tx, req.id, { approve: true, hours: 2 }));
  assert.equal(ok.status, 'APPROVED');
  assert.equal(ok.active, true);
  await refused(
    as(w, (tx) => decideSupportAccess(tx, req.id, { approve: false })),
    'INVALID_TRANSITION',
  );
  assert.ok((await useSupportAccess(db.platform, op, w.tenantId, 'check numbering')).expiresAt);
  await refused(useSupportAccess(db.platform, op2, w.tenantId, 'someone else'), 'SUPPORT_ACCESS_REQUIRED'); // access is personal to the requester
  const used = await db.admin.query(`SELECT outcome FROM platform.audit_event WHERE tenant_id = $1 AND action = 'platform.support.use' ORDER BY at`, [
    w.tenantId,
  ]);
  assert.deepEqual(
    used.rows.map((r) => r.outcome),
    ['DENIED', 'DENIED', 'SUCCESS', 'DENIED'],
  );
  await as(w, (tx) => revokeSupportAccess(tx, req.id));
  await refused(useSupportAccess(db.platform, op, w.tenantId, 'after revoke'), 'SUPPORT_ACCESS_REQUIRED');
  // expiry by time: an approved window that has passed no longer works
  const r2 = (await requestSupportAccess(db.platform, op, idem(), w.tenantId, { reason: 'second visit needed' })).result;
  await as(w, (tx) => decideSupportAccess(tx, r2.id, { approve: true, hours: 1 }));
  await db.admin.query(`ALTER TABLE platform.support_access DISABLE TRIGGER ALL`);
  await db.admin.query(`UPDATE platform.support_access SET decided_at = now() - interval '3 hours', expires_at = now() - interval '2 hours' WHERE id = $1`, [
    r2.id,
  ]);
  await refused(useSupportAccess(db.platform, op, w.tenantId, 'too late'), 'SUPPORT_ACCESS_REQUIRED');
  // a denied request, and the operator ending an open one
  const r3 = (await requestSupportAccess(db.platform, op, idem(), w.tenantId, { reason: 'third try please' })).result;
  assert.equal((await as(w, (tx) => decideSupportAccess(tx, r3.id, { approve: false, note: 'not now' }))).status, 'DENIED');
  const r4 = (await requestSupportAccess(db.platform, op, idem(), w.tenantId, { reason: 'fourth, then withdrawn' })).result;
  assert.equal((await endSupportAccess(db.platform, op, w.tenantId, r4.id)).status, 'REVOKED');
  const other = await seedWorld(db, { code: 'sp2' });
  await refused(
    as(other, (tx) => decideSupportAccess(tx, r4.id, { approve: true })),
    'NOT_FOUND',
  );
});

test('the full export holds only this franchise, leaves secrets out, is recorded with a checksum, and termination needs a fresh export, the typed code and a reason', async () => {
  const w = await seedWorld(db, { code: 'ex1' });
  const o = await seedWorld(db, { code: 'ex2' });
  const e = await as(w, (tx) => exportFranchiseData(tx, { purpose: 'TERMINATION' }));
  assert.ok(e.totalRows > 0);
  assert.ok(e.data['catalogue.sku'], 'products are included');
  const all = JSON.stringify(e.data);
  assert.ok(!all.includes(o.tenantId), "another franchise's id never appears");
  assert.ok(!all.includes(o.skuId), "another franchise's products never appear");
  for (const rows of Object.values(e.data)) for (const r of rows as Record<string, unknown>[]) assert.ok(!('password_hash' in r) && !('bank_enc' in r));
  assert.match(e.sha256, /^[0-9a-f]{64}$/);
  const log = await as(w, (tx) => listDataExports(tx));
  assert.equal(log.length, 1);
  assert.equal(log[0]!.rowCount, e.totalRows);
  assert.deepEqual(await as(o, (tx) => listDataExports(tx)), []);
  await refused(
    as(w, (tx) => exportFranchiseData(tx, { purpose: 'FUN' })),
    'VALIDATION_FAILED',
  );
  const code = (await db.admin.query(`SELECT code FROM platform.tenant WHERE id = $1`, [w.tenantId])).rows[0].code as string;
  const body = (over: Record<string, unknown> = {}) => ({ reason: 'franchise closed its shop', confirmCode: code, exportId: e.exportId, ...over });
  await refused(terminateFranchise(db.platform, op, idem(), w.tenantId, { reason: 'closing', confirmCode: code }), 'VALIDATION_FAILED'); // no export id
  await refused(terminateFranchise(db.platform, op, idem(), w.tenantId, body({ confirmCode: 'WRONG' })), 'VALIDATION_FAILED');
  await refused(terminateFranchise(db.platform, op, idem(), w.tenantId, body({ exportId: uuidv7() })), 'EXPORT_REQUIRED');
  const plain = await as(w, (tx) => exportFranchiseData(tx, {}));
  await refused(terminateFranchise(db.platform, op, idem(), w.tenantId, body({ exportId: plain.exportId })), 'EXPORT_REQUIRED'); // not a termination export
  const ocode = (await db.admin.query(`SELECT code FROM platform.tenant WHERE id = $1`, [o.tenantId])).rows[0].code as string;
  await refused(terminateFranchise(db.platform, op, idem(), o.tenantId, body({ confirmCode: ocode })), 'EXPORT_REQUIRED'); // another franchise's export is no use
  const done = (await terminateFranchise(db.platform, op, idem(), w.tenantId, body())).result;
  assert.equal(done.status, 'TERMINATED');
  const row = (await db.admin.query(`SELECT status, status_reason FROM platform.tenant WHERE id = $1`, [w.tenantId])).rows[0];
  assert.equal(row.status, 'TERMINATED');
  assert.equal(row.status_reason, 'franchise closed its shop');
  await refused(terminateFranchise(db.platform, op, idem(), w.tenantId, body()), 'INVALID_TRANSITION');
  const kept = await db.admin.query(`SELECT count(*)::int AS n FROM catalogue.sku WHERE tenant_id = $1`, [w.tenantId]);
  assert.ok(kept.rows[0].n > 0, 'data is kept, not deleted');
  await refused(requestSupportAccess(db.platform, op, idem(), w.tenantId, { reason: 'after termination' }), 'INVALID_STATE');
});

test("UC-006 the franchise detail shows this month's metered usage next to the figures that are not measured yet", async () => {
  const { createFranchise, parseCreateFranchise, recordUsage, getFranchise, ProvisionerRegistry } = await import('#platform');
  const { franchiseBody, fullEntitlements, pools, publishedPlan } = await import('../helpers/platform.ts');
  const p = await publishedPlan(db, 'DETAIL', fullEntitlements({ 'limit.invoices_per_month': 50 }));
  const reg = new ProvisionerRegistry();
  const f = (await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(p.versionId)), reg)).created.tenantId;
  const ctx = { tenantId: f, actorId: null, correlationId: 'detail' };
  await withTenant(db.app, ctx, (tx) => recordUsage(tx, { metric: 'limit.invoices_per_month', quantity: 7, eventKey: 'detail-event-001' }));
  const d = await getFranchise(db.platform, operator(), f, reg, { pii: false });
  assert.deepEqual(
    d.usage.metered.map((m) => [m.metric, m.used]),
    [['limit.invoices_per_month', 7]],
  );
  assert.equal(d.usage.available, false, 'branch and user counts still come from the owning modules');
});
