import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withPlatform, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  applierSet,
  checkGrant,
  closeFinding,
  getConflict,
  getSyncSettings,
  issueOfflineGrant,
  latestRelease,
  listConflicts,
  listFailedOps,
  opStatuses,
  permissionsHash,
  publishRelease,
  putSyncSettings,
  pushOps,
  resolveConflict,
  signingKeys,
  syncHealth,
  withdrawRelease,
} from '#integration';
import type { ApplierSet, OpApplier, PushActor } from '#integration';
import { buildAppliers } from '../../apps/api/src/sync-appliers.ts';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M16 slice 2 on real PostgreSQL: the server side of offline sync. A sale sent by a device goes through the same sales command as an online sale; a refusal becomes a conflict for a person.
void closeFinding;
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const as = (w: World): RequestContext => ({ ...w.ctx, actorId: uuidv7() });
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const DEVICE = 'device-pos-0001';
const ALL = ['sales.pos.use', 'sales.payment', 'sales.discount', 'customer.create', 'integration.sync.use'];
const salesDeps = { limit: async () => null, onInvoiceFinalized: async () => undefined };
const actor = (perms: string[] = ALL): PushActor => ({ userId: uuidv7(), permissions: perms });
const appliers = (perms: string[] = ALL): ApplierSet => buildAppliers([], (c) => perms.includes(c), salesDeps as never);
let n = 0;
const opId = () => `${DEVICE}-${String(++n).padStart(10, '0')}`;
const saleOp = (w: World, qty: string, extra: Record<string, unknown> = {}) => ({
  clientOpId: opId(),
  seq: n,
  kind: 'SALE_INVOICE',
  createdAt: '2026-06-15T09:00:00Z',
  payload: {
    branchId: w.branchId,
    invoiceDate: '2026-06-15',
    tenderMode: 'CASH',
    lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty, unitPrice: '250' }],
    ...extra,
  },
});
const push = (w: World, ops: unknown[], set: ApplierSet = appliers(), a: PushActor = actor(), extra: Record<string, unknown> = {}) =>
  run(w.ctx, (tx) => pushOps(tx, { deviceId: DEVICE, appVersion: '1.0.0', ops, ...extra }, set, a));
const invoices = async (w: World) => Number((await db.admin.query(`SELECT count(*) AS n FROM sales.invoice WHERE tenant_id = $1`, [w.tenantId])).rows[0].n);

test('an offline sale is applied through the sales command, once; a resend returns the stored answer and books nothing again', async () => {
  const w = await seedWorld(db, { code: 'sy1', stockOld: '5', stockNew: '5' });
  const op = saleOp(w, '2');
  const r = await push(w, [op]);
  assert.equal(r.results[0]!.status, 'APPLIED', JSON.stringify(r.results));
  assert.equal(r.results[0]!.replayed, false);
  assert.match((r.results[0]!.result as { number: string }).number, /^INV\//);
  assert.equal(await invoices(w), 1);
  const again = await push(w, [op]);
  assert.deepEqual([again.results[0]!.status, again.results[0]!.replayed], ['APPLIED', true]);
  assert.deepEqual(again.results[0]!.result, r.results[0]!.result);
  assert.equal(await invoices(w), 1, 'still one invoice');
  // the same id with other contents is refused and changes nothing
  const reuse = await push(w, [{ ...op, payload: { ...op.payload, lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '3', unitPrice: '250' }] } }]);
  assert.deepEqual([reuse.results[0]!.status, reuse.results[0]!.error!.code], ['REJECTED', 'OP_ID_REUSED']);
  assert.equal(await invoices(w), 1);
  // the sales idempotency key is the device operation id, so even without the sync tables the sale cannot be booked twice
  assert.equal(
    (await db.admin.query(`SELECT count(*) AS n FROM shared.idempotency_record WHERE tenant_id = $1 AND key = $2`, [w.tenantId, `offline-${op.clientOpId}`]))
      .rows[0].n,
    '1',
  );
  // ask without applying
  const st = await run(w.ctx, (tx) => opStatuses(tx, DEVICE, [op.clientOpId, 'device-pos-0001-unknown000']));
  assert.deepEqual(
    st.map((x) => [x.clientOpId, x.status]),
    [[op.clientOpId, 'APPLIED']],
  );
});

test('stock sold meanwhile: the sale becomes a conflict, never a negative stock; a person retries after fixing it, or discards with a reason', async () => {
  const w = await seedWorld(db, { code: 'sy2', stockOld: '1', stockNew: '1' });
  const op = saleOp(w, '5');
  const r = await push(w, [op]);
  assert.equal(r.results[0]!.status, 'CONFLICT');
  assert.equal(r.results[0]!.error!.code, 'STOCK_INSUFFICIENT');
  const cid = r.results[0]!.conflictId!;
  assert.equal(await invoices(w), 0);
  assert.equal(
    (await db.admin.query(`SELECT sum(on_hand)::text AS s FROM inventory.stock_balance WHERE tenant_id = $1`, [w.tenantId])).rows[0].s,
    '2.000000',
    'stock untouched',
  );
  // the device asks again: same answer, still one open conflict
  const again = await push(w, [op]);
  assert.deepEqual([again.results[0]!.status, again.results[0]!.conflictId], ['CONFLICT', cid]);
  assert.equal((await run(w.ctx, (tx) => listConflicts(tx, { status: 'OPEN' }))).length, 1);
  const detail = await run(w.ctx, (tx) => getConflict(tx, cid));
  assert.deepEqual([detail.kind, detail.code, detail.policy, detail.deviceId], ['SALE_INVOICE', 'STOCK_INSUFFICIENT', 'MANUAL_REVIEW', DEVICE]);
  // retrying with the stock still short leaves the conflict open and says why
  const still = await run(as(w), (tx) => resolveConflict(tx, cid, 'retry', {}, appliers(), actor()));
  assert.equal(still.applied, false);
  assert.equal(still.conflict.status, 'OPEN');
  // a person counts the shelf and books the stock in (a normal receipt), then retries
  const wb = (await db.admin.query(`SELECT batch_id FROM inventory.stock_balance WHERE tenant_id = $1 LIMIT 1`, [w.tenantId])).rows[0].batch_id as string;
  await db.admin.query(`UPDATE inventory.stock_balance SET on_hand = on_hand + 10 WHERE tenant_id = $1 AND batch_id = $2`, [w.tenantId, wb]);
  await db.admin.query(
    `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type) VALUES ($1, $2, $3, $4, $5, 'ADJUST_PLUS', 10, 100, 'test')`,
    [w.tenantId, uuidv7(), w.warehouseId, w.skuId, wb],
  );
  const done = await run(as(w), (tx) => resolveConflict(tx, cid, 'retry', { note: 'shelf recounted' }, appliers(), actor()));
  assert.equal(done.applied, true);
  assert.deepEqual([done.conflict.status, done.conflict.resolution], ['RESOLVED', 'RETRIED']);
  assert.equal(await invoices(w), 1);
  assert.equal((await push(w, [op])).results[0]!.status, 'APPLIED', 'the device now sees it applied');
  await refused(
    run(as(w), (tx) => resolveConflict(tx, cid, 'retry', {}, appliers(), actor())),
    'INVALID_TRANSITION',
  );
  // discard: a reason is required and the sale is not booked
  const op2 = saleOp(w, '500');
  const c2 = (await push(w, [op2])).results[0]!.conflictId!;
  await refused(
    run(as(w), (tx) => resolveConflict(tx, c2, 'discard', { note: 'no' }, appliers(), actor())),
    'VALIDATION_FAILED',
  );
  const d = await run(as(w), (tx) => resolveConflict(tx, c2, 'discard', { note: 'customer left without the goods' }, appliers(), actor()));
  assert.deepEqual([d.applied, d.conflict.resolution], [false, 'DISCARDED']);
  assert.equal(await invoices(w), 1);
  assert.equal((await db.admin.query(`SELECT status FROM integration.sync_op WHERE client_op_id = $1`, [op2.clientOpId])).rows[0].status, 'DISCARDED');
  // retry needs the permission of the operation
  const c3 = (await push(w, [saleOp(w, '900')])).results[0]!.conflictId!;
  await refused(
    run(as(w), (tx) => resolveConflict(tx, c3, 'retry', {}, appliers([]), actor([]))),
    'FORBIDDEN',
  );
});

test('one operation failing does not undo the others in the same push', async () => {
  const w = await seedWorld(db, { code: 'sy3', stockOld: '3', stockNew: '0' });
  const a = saleOp(w, '2');
  const b = saleOp(w, '9'); // more than is left
  const c = saleOp(w, '1');
  const r = await push(w, [c, a, b]); // sent out of order: applied in seq order
  assert.deepEqual(
    r.results.map((x) => x.status),
    [a.clientOpId, b.clientOpId, c.clientOpId].map((id) => ({ [a.clientOpId]: 'APPLIED', [b.clientOpId]: 'CONFLICT', [c.clientOpId]: 'APPLIED' })[id]),
  );
  assert.deepEqual(
    r.results.map((x) => x.clientOpId),
    [a.clientOpId, b.clientOpId, c.clientOpId],
  );
  assert.equal(await invoices(w), 2);
  assert.equal((await db.admin.query(`SELECT sum(on_hand)::text AS s FROM inventory.stock_balance WHERE tenant_id = $1`, [w.tenantId])).rows[0].s, '0.000000');
});

test('bad operations are rejected for good: unknown kind, missing permission, invalid contents, malformed shape', async () => {
  const w = await seedWorld(db, { code: 'sy4', stockOld: '5', stockNew: '5' });
  const unknown = { ...saleOp(w, '1'), kind: 'DELETE_EVERYTHING' };
  const noPerm = saleOp(w, '1');
  const invalid = { ...saleOp(w, '1'), payload: { invoiceDate: '2026-06-15', lines: [] } };
  const shape = { clientOpId: 'x', seq: 1, kind: 'SALE_INVOICE', payload: {}, createdAt: '2026-06-15T09:00:00Z' };
  const r = await push(w, [unknown, invalid, shape]);
  assert.deepEqual(r.results.map((x) => `${x.status}:${x.error!.code}`).sort(), [
    'REJECTED:UNKNOWN_KIND',
    'REJECTED:VALIDATION_FAILED',
    'REJECTED:VALIDATION_FAILED',
  ]);
  const f = await push(w, [noPerm], appliers(ALL.filter((p) => p !== 'sales.payment')), actor(ALL.filter((p) => p !== 'sales.payment')));
  assert.deepEqual([f.results[0]!.status, f.results[0]!.error!.code], ['REJECTED', 'FORBIDDEN']);
  assert.equal(await invoices(w), 0);
  const failed = await run(w.ctx, (tx) => listFailedOps(tx, {}));
  assert.deepEqual(failed.map((x) => x.code).sort(), ['FORBIDDEN', 'UNKNOWN_KIND', 'VALIDATION_FAILED']);
  // a rejected operation stays rejected when sent again
  assert.equal((await push(w, [unknown])).results[0]!.status, 'REJECTED');
  await refused(push(w, []), 'VALIDATION_FAILED');
  await refused(
    run(w.ctx, (tx) => pushOps(tx, { deviceId: 'x', ops: [saleOp(w, '1')] }, appliers(), actor())),
    'VALIDATION_FAILED',
  );
  await refused(
    push(
      w,
      Array.from({ length: 101 }, () => saleOp(w, '1')),
    ),
    'VALIDATION_FAILED',
  );
});

test('a farmer created offline twice: the second is a conflict for a person (same mobile), not a silent duplicate', async () => {
  const w = await seedWorld(db, { code: 'sy5' });
  const mk = (name: string) => ({
    clientOpId: opId(),
    seq: n,
    kind: 'CUSTOMER_CREATE',
    createdAt: '2026-06-15T09:00:00Z',
    payload: { name, mobile: '9000000711', village: 'Wadgaon' },
  });
  const r = await push(w, [mk('Ramesh Patil'), mk('Ramesh P')]);
  assert.deepEqual(
    r.results.map((x) => x.status),
    ['APPLIED', 'CONFLICT'],
  );
  assert.equal(r.results[1]!.error!.code, 'DUPLICATE_MOBILE');
  assert.equal(Number((await db.admin.query(`SELECT count(*) AS n FROM customer.customer WHERE tenant_id = $1`, [w.tenantId])).rows[0].n), 1);
});

test('a kind marked SERVER_WINS is dropped with its reason instead of waiting for a person', async () => {
  const w = await seedWorld(db, { code: 'sy6' });
  const profile: OpApplier = {
    kind: 'PROFILE_NOTE',
    permission: 'integration.sync.use',
    onConflict: 'SERVER_WINS',
    async apply() {
      throw new DomainError('STALE_VERSION', 'the record changed on the server');
    },
  };
  const r = await push(w, [{ clientOpId: opId(), seq: n, kind: 'PROFILE_NOTE', createdAt: '2026-06-15T09:00:00Z', payload: { x: 1 } }], applierSet([profile]));
  assert.deepEqual([r.results[0]!.status, r.results[0]!.error!.code], ['DISCARDED', 'STALE_VERSION']);
  assert.equal((await run(w.ctx, (tx) => listConflicts(tx, {}))).length, 0, 'no work for a person');
});

test('an app older than the franchise minimum is refused before anything is stored; the setting is versioned', async () => {
  const w = await seedWorld(db, { code: 'sy7', stockOld: '5', stockNew: '5' });
  const s0 = await run(w.ctx, (tx) => getSyncSettings(tx));
  assert.deepEqual([s0.minAppVersion, s0.offlineGraceHours, s0.maxBatch, s0.version, s0.isDefault], ['0.0.0', 72, 100, 1, true]);
  await refused(
    run(w.ctx, (tx) => putSyncSettings(tx, { minAppVersion: '1.x' }, 1)),
    'VALIDATION_FAILED',
  );
  const s1 = await run(w.ctx, (tx) => putSyncSettings(tx, { minAppVersion: '2.0.0', offlineGraceHours: 24 }, 1));
  assert.deepEqual([s1.minAppVersion, s1.offlineGraceHours, s1.version], ['2.0.0', 24, 2]);
  await refused(
    run(w.ctx, (tx) => putSyncSettings(tx, { maxBatch: 10 }, 1)),
    'STALE_VERSION',
  );
  await refused(push(w, [saleOp(w, '1')], appliers(), actor(), { appVersion: '1.9.9' }), 'UPGRADE_REQUIRED');
  await refused(push(w, [saleOp(w, '1')], appliers(), actor(), { appVersion: undefined }), 'UPGRADE_REQUIRED');
  assert.equal(
    Number((await db.admin.query(`SELECT count(*) AS n FROM integration.sync_op WHERE tenant_id = $1`, [w.tenantId])).rows[0].n),
    0,
    'nothing was stored',
  );
  assert.equal((await push(w, [saleOp(w, '1')], appliers(), actor(), { appVersion: '2.0.0' })).results[0]!.status, 'APPLIED');
});

test('sync health: a device that is behind, silent, outdated or holding conflicts is flagged; totals count the day', async () => {
  const w = await seedWorld(db, { code: 'sy8', stockOld: '1', stockNew: '0' });
  await push(w, [saleOp(w, '1')], appliers(), actor(), { pending: { count: 0 }, platform: 'POS_TERMINAL' });
  await run(w.ctx, (tx) => tx.query(`SELECT 1`));
  let h = await run(w.ctx, (tx) => syncHealth(tx));
  assert.deepEqual([h.devices.length, h.devices[0]!.state, h.totals.applied24h, h.totals.attention], [1, 'OK', 1, 0]);
  await push(w, [saleOp(w, '9')], appliers(), actor(), { pending: { count: 3, oldestAt: new Date(Date.now() - 8 * 3_600_000).toISOString() } });
  h = await run(w.ctx, (tx) => syncHealth(tx));
  assert.equal(h.devices[0]!.state, 'CONFLICTS');
  assert.deepEqual([h.totals.openConflicts, h.devices[0]!.openConflicts, h.devices[0]!.pendingReported], [1, 1, 3]);
  await db.admin.query(`UPDATE integration.sync_conflict SET status = 'RESOLVED', resolution = 'DISCARDED' WHERE tenant_id = $1`, [w.tenantId]);
  h = await run(w.ctx, (tx) => syncHealth(tx));
  assert.equal(h.devices[0]!.state, 'BEHIND', 'three operations waiting for 8 hours');
  await db.admin.query(`UPDATE integration.sync_device SET last_seen_at = now() - interval '30 hours' WHERE tenant_id = $1`, [w.tenantId]);
  assert.equal((await run(w.ctx, (tx) => syncHealth(tx))).devices[0]!.state, 'SILENT');
  await run(w.ctx, (tx) => putSyncSettings(tx, { minAppVersion: '3.0.0' }, 1));
  assert.equal((await run(w.ctx, (tx) => syncHealth(tx))).devices[0]!.state, 'OUTDATED');
  const other = await seedWorld(db, { code: 'sy8b' });
  assert.equal((await run(other.ctx, (tx) => syncHealth(tx))).devices.length, 0);
  assert.equal((await run(other.ctx, (tx) => listConflicts(tx, {}))).length, 0);
});

test('the same operation id in two franchises is two operations; one franchise cannot see or resolve the other conflicts', async () => {
  const a = await seedWorld(db, { code: 'sy9a', stockOld: '1', stockNew: '0' });
  const b = await seedWorld(db, { code: 'sy9b', stockOld: '1', stockNew: '0' });
  const id = `${DEVICE}-shared-id-00001`;
  const mk = (w: World, qty: string) => ({ ...saleOp(w, qty), clientOpId: id });
  const ra = await push(a, [mk(a, '9')]);
  const rb = await push(b, [mk(b, '1')]);
  assert.equal(ra.results[0]!.status, 'CONFLICT');
  assert.equal(rb.results[0]!.status, 'APPLIED');
  await refused(
    run(b.ctx, (tx) => getConflict(tx, ra.results[0]!.conflictId!)),
    'NOT_FOUND',
  );
  await refused(
    run(as(b), (tx) => resolveConflict(tx, ra.results[0]!.conflictId!, 'discard', { note: 'not mine to drop' }, appliers(), actor())),
    'NOT_FOUND',
  );
});

test('offline grant: signed for this person and device, expires after the grace period, and carries a hash of the rights it was given under', async () => {
  const w = await seedWorld(db, { code: 'gr1' });
  const keys = signingKeys('s'.repeat(40));
  await run(w.ctx, (tx) => putSyncSettings(tx, { offlineGraceHours: 12 }, 1));
  const a = actor(['sales.pos.use', 'integration.sync.use']);
  const now = new Date('2026-11-13T10:00:00Z');
  const g = await run(w.ctx, (tx) => issueOfflineGrant(tx, keys, DEVICE, a, now));
  assert.equal(g.graceHours, 12);
  assert.equal(g.expiresAt, '2026-11-13T22:00:00.000Z');
  const ok = checkGrant(g.publicKey, g.grant, g.signature, DEVICE, now);
  assert.equal(ok.ok, true);
  if (ok.ok) assert.deepEqual([ok.claims.tenantId, ok.claims.userId, ok.claims.permissionsHash], [w.tenantId, a.userId, permissionsHash(a.permissions)]);
  assert.deepEqual(checkGrant(g.publicKey, g.grant, g.signature, DEVICE, new Date('2026-11-13T22:00:01Z')), { ok: false, reason: 'EXPIRED' });
  assert.deepEqual(checkGrant(g.publicKey, g.grant, g.signature, 'device-other-0001', now), { ok: false, reason: 'WRONG_DEVICE' });
  await refused(
    run(w.ctx, (tx) => issueOfflineGrant(tx, keys, DEVICE, { userId: null, permissions: [] })),
    'FORBIDDEN',
  );
  await refused(
    run(w.ctx, (tx) => issueOfflineGrant(tx, keys, 'x', a)),
    'VALIDATION_FAILED',
  );
  assert.equal(
    (await db.admin.query(`SELECT count(*) AS n FROM shared.audit_event WHERE tenant_id = $1 AND action = 'integration.sync.grant'`, [w.tenantId])).rows[0].n,
    '1',
  );
});

test('signed releases: only the platform publishes, a version must be newer, a withdrawn one is not offered, every franchise reads the same list', async () => {
  const keys = signingKeys('s'.repeat(40));
  const op = { actorId: uuidv7(), correlationId: 'release' };
  const sha = 'a'.repeat(64);
  const body = (version: string, platform = 'ANDROID') => ({ platform, version, sha256: sha, url: 'https://updates.example.com/app.apk', notes: 'Fixes' });
  await withPlatform(db.platform, op, async (tx) => {
    const r = await publishRelease(tx, keys, body('1.4.0'));
    assert.equal(r.status, 'PUBLISHED');
    assert.equal(JSON.parse(r.manifest).sha256, sha);
  });
  await assert.rejects(
    withPlatform(db.platform, op, (tx) => publishRelease(tx, keys, body('1.4.0'))),
    (e: unknown) => e instanceof DomainError && e.code === 'INVALID_TRANSITION',
  );
  await assert.rejects(
    withPlatform(db.platform, op, (tx) => publishRelease(tx, keys, body('1.3.9'))),
    (e: unknown) => e instanceof DomainError && e.code === 'INVALID_TRANSITION',
  );
  for (const bad of [
    { ...body('1.5.0'), url: 'http://insecure.example.com/a' },
    { ...body('1.5.0'), sha256: 'xyz' },
    { ...body('1.5.0'), platform: 'AMIGA' },
    { ...body('1.5'), version: '1.5' },
  ])
    await assert.rejects(
      withPlatform(db.platform, op, (tx) => publishRelease(tx, keys, bad)),
      (e: unknown) => e instanceof DomainError && e.code === 'VALIDATION_FAILED',
    );
  const v10 = await withPlatform(db.platform, op, (tx) => publishRelease(tx, keys, body('1.10.0')));
  const w = await seedWorld(db, { code: 'rel1' });
  const seen = await run(w.ctx, (tx) => latestRelease(tx, 'ANDROID', keys));
  assert.equal(seen.release!.version, '1.10.0', '1.10.0 is newer than 1.4.0');
  assert.equal(seen.publicKey, keys.publicKey);
  assert.equal(keys.publicKey.length > 20, true);
  await withPlatform(db.platform, op, (tx) => withdrawRelease(tx, v10.id));
  assert.equal((await run(w.ctx, (tx) => latestRelease(tx, 'ANDROID', keys))).release!.version, '1.4.0');
  assert.equal((await run(w.ctx, (tx) => latestRelease(tx, 'IOS', keys))).release, null);
  // a franchise connection can read releases but never write them
  await assert.rejects(
    db.app.query(
      `INSERT INTO integration.app_release (id, platform, version, sha256, url, manifest, signature, published_by) VALUES (gen_random_uuid(), 'WEB', '9.9.9', $1, 'https://x.example.com/a', '{}', 'x', gen_random_uuid())`,
      [sha],
    ),
    /permission denied/,
  );
});
