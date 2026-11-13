import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withPlatform, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import {
  abandonImport,
  applyPaymentEvent,
  assignLabel,
  authenticateDevice,
  callConnector,
  cancelTask,
  captureWeight,
  commitImport,
  completeTask,
  confirmManual,
  connectorCatalogue,
  createConnection,
  createPayment,
  createTask,
  decideFeedItem,
  decideRefund,
  deriveSecret,
  expireStale,
  getPayment,
  importPlan,
  importSettlements,
  ingestInbound,
  listBatches,
  listConnectorRuns,
  listDevices,
  listFeedItems,
  listInbound,
  listLabels,
  listPayments,
  listReadings,
  listRefunds,
  listSettlements,
  listTasks,
  paymentInbound,
  reconciliation,
  recordCalibration,
  recordCertification,
  refreshPayment,
  registerDevice,
  replayRun,
  requestRefund,
  resolveSettlement,
  rotateInboundSecret,
  setConnectionStatus,
  setDeviceStatus,
  sandboxProvider,
  sign,
  stageFeed,
  syncLabels,
  tickTask,
  validateImport,
} from '#integration';
import type { CataloguePort, FeedApplier, ImportEntity, KnownProduct, LabelPusher, PaymentDeps, PricePort, SkuUnitPort } from '#integration';
import { buildAdapters } from '../../apps/api/src/connector-adapters.ts';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M16 slice 3 on real PostgreSQL: connections and governed calls, inbound messages, payments with reconciliation, catalogue feeds, assisted tasks, the import wizard and devices.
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
const SECRET = 'integration-secret-0123456789abcdef0123456789';
const NOOP_CATALOGUE: CataloguePort = { products: async () => [], current: async () => ({ mrp: null, hsn: null }) };
const noSleep = async () => undefined;
const mkCall = () => {
  const b = buildAdapters(db.app, NOOP_CATALOGUE);
  return { call: { adapters: b.registry, sleep: noSleep, jitter: () => 0 }, sandbox: b.sandbox };
};
const deps = (): PaymentDeps => ({ upi: async () => ({ vpa: 'patilagro@okbank', payeeName: 'Patil Agro Centre' }) });

async function conn(w: World, key = 'sandbox-pay', extra: Record<string, unknown> = {}) {
  return run(w.ctx, (tx) => createConnection(tx, { connectorKey: key, name: `${key}-${uuidv7().slice(-6)}`, ...extra }, SECRET));
}

// ---- connections and governed calls ------------------------------------------------------------------------------------------------------------------------------------
test('connections: the catalogue lists certification, production needs it, secrets never go in config, and a connection only offers the operations of its connector', async () => {
  const w = await seedWorld(db, { code: 'cn1' });
  const cat = await run(w.ctx, (tx) => connectorCatalogue(tx));
  assert.equal(cat.length, 7);
  assert.equal(cat.find((c) => c.key === 'sandbox-pay')!.certified, false, 'not certified yet');
  assert.ok(
    cat.filter((c) => c.local).every((c) => c.certified),
    'a connector that stays on this machine needs none',
  );
  await refused(
    run(w.ctx, (tx) =>
      createConnection(tx, { connectorKey: 'sandbox-pay', name: 'Prod gateway', environment: 'PRODUCTION', credentialRef: 'vault/pay/prod' }, SECRET),
    ),
    'CONNECTOR_NOT_CERTIFIED',
  );
  // the platform certifies the sandbox adapter with the standard suite
  const rep = await withPlatform(db.platform, { actorId: uuidv7(), correlationId: 'cert' }, (tx) =>
    recordCertification(tx, 'sandbox-pay', () => sandboxProvider(), 'createIntent', { amount: '10.00' }),
  );
  assert.equal(rep.passed, true);
  assert.equal((await run(w.ctx, (tx) => connectorCatalogue(tx))).find((c) => c.key === 'sandbox-pay')!.certified, true);
  await refused(
    run(w.ctx, (tx) => createConnection(tx, { connectorKey: 'sandbox-pay', name: 'Prod gateway', environment: 'PRODUCTION' }, SECRET)),
    'VALIDATION_FAILED',
  ); // production needs the credential reference
  const prod = await run(w.ctx, (tx) =>
    createConnection(tx, { connectorKey: 'sandbox-pay', name: 'Prod gateway', environment: 'PRODUCTION', credentialRef: 'vault/pay/prod' }, SECRET),
  );
  assert.equal(prod.environment, 'PRODUCTION');
  assert.match(prod.inboundSecret!, /^whsec_/, 'a connector with webhooks gets an inbound secret, once');
  assert.equal(prod.inboundSecret, deriveSecret(SECRET, `inbound:${prod.id}`, 1));
  const stored = JSON.stringify((await db.admin.query(`SELECT * FROM integration.connection WHERE id = $1`, [prod.id])).rows[0]);
  assert.ok(!stored.includes(prod.inboundSecret!), 'the secret is not stored');
  await refused(conn(w, 'nope-pay'), 'VALIDATION_FAILED');
  await refused(conn(w, 'sandbox-pay', { config: { apiSecret: 'x' } }), 'VALIDATION_FAILED');
  await refused(conn(w, 'sandbox-pay', { config: { merchantName: 'sk_live_abc' }, credentialRef: 'NOT A REF' }), 'VALIDATION_FAILED');
  await refused(conn(w, 'sandbox-pay', { credentialRef: 'sk_live_51Habc' }), 'VALIDATION_FAILED');
  await refused(conn(w, 'sandbox-pay', { enabledOps: ['createIntent', 'launchRocket'] }), 'VALIDATION_FAILED');
  const rot = await run(w.ctx, (tx) => rotateInboundSecret(tx, prod.id, SECRET));
  assert.deepEqual([rot.version, rot.inboundSecret === prod.inboundSecret], [2, false]);
  assert.equal(
    (await run(seedCtx(await seedWorld(db, { code: 'cn1b' })), (tx) => connectorCatalogue(tx))).find((c) => c.key === 'sandbox-pay')!.certified,
    true,
    'certification is platform-wide',
  );
});
const seedCtx = (w: World): RequestContext => w.ctx;

test('governed call: success, a repeat returns the stored outcome without calling the provider, retries on 5xx, and a timeout is recorded as unknown', async () => {
  const w = await seedWorld(db, { code: 'cn2' });
  const { call, sandbox } = mkCall();
  const c = await conn(w);
  const key = 'call-key-0001';
  const first = await callConnector(db.app, w.ctx, call, c.id, 'createIntent', { amount: '10.00' }, key);
  assert.deepEqual([first.status, first.replayed], ['SUCCEEDED', false]);
  assert.match((first.result as { payUrl: string }).payUrl, /^https:\/\/sandbox-pay/);
  const again = await callConnector(db.app, w.ctx, call, c.id, 'createIntent', { amount: '10.00' }, key);
  assert.deepEqual([again.status, again.replayed, again.runId], ['SUCCEEDED', true, first.runId]);
  assert.equal(sandbox.harness.processed(), 1, 'the provider processed it once');
  // one transient failure is retried inside the call
  sandbox.harness.set('FAIL_5XX_ONCE');
  const flaky = await callConnector(db.app, w.ctx, call, c.id, 'createIntent', { amount: '11.00' }, 'call-key-0002');
  assert.equal(flaky.status, 'SUCCEEDED');
  assert.equal((await run(w.ctx, (tx) => listConnectorRuns(tx, { connectionId: c.id }))).find((r) => r.id === flaky.runId)!.attempts, 2);
  // a timeout is unknown, is not retried, and the stored outcome says so
  sandbox.harness.set('TIMEOUT');
  const slow = await callConnector(db.app, w.ctx, call, c.id, 'createIntent', { amount: '12.00' }, 'call-key-0003');
  assert.deepEqual([slow.status, slow.error!.code], ['UNKNOWN', 'TIMEOUT']);
  sandbox.harness.set('NONE');
  assert.equal(
    (await callConnector(db.app, w.ctx, call, c.id, 'createIntent', { amount: '12.00' }, 'call-key-0003')).status,
    'UNKNOWN',
    'asking again does not call the provider again',
  );
  // replaying the unknown run sends the same reference, which a provider that did process it recognises
  const replay = await replayRun(db.app, w.ctx, call, slow.runId, { amount: '12.00' });
  assert.equal(replay.status, 'SUCCEEDED');
  await refused(replayRun(db.app, w.ctx, call, slow.runId, {}), 'INVALID_TRANSITION');
  await refused(callConnector(db.app, w.ctx, call, c.id, 'createIntent', {}, 'short'), 'VALIDATION_FAILED');
  await refused(callConnector(db.app, w.ctx, call, uuidv7(), 'createIntent', {}, 'call-key-0009'), 'NOT_FOUND');
  assert.equal((await run(w.ctx, (tx) => listConnectorRuns(tx, { status: 'UNKNOWN' }))).length, 0);
});

test('governed call: five failures open the circuit, a paused connection and an operation that is switched off refuse before any call, the rate limit holds', async () => {
  const w = await seedWorld(db, { code: 'cn3' });
  const { call, sandbox } = mkCall();
  const c = await conn(w, 'sandbox-pay', { enabledOps: ['createIntent'] });
  await refused(callConnector(db.app, w.ctx, call, c.id, 'refund', {}, 'call-key-0001'), 'OPERATION_NOT_ENABLED');
  sandbox.harness.set('ALWAYS_5XX');
  for (let i = 0; i < 5; i++) assert.equal((await callConnector(db.app, w.ctx, call, c.id, 'createIntent', {}, `fail-key-000${i}`)).status, 'DEAD');
  const open = await run(w.ctx, (tx) => tx.query(`SELECT failure_streak, circuit_open_until FROM integration.connection WHERE id = $1`, [c.id]));
  assert.equal(open.rows[0]!.failure_streak, 5);
  assert.ok(open.rows[0]!.circuit_open_until > new Date());
  sandbox.harness.set('NONE');
  await refused(callConnector(db.app, w.ctx, call, c.id, 'createIntent', {}, 'after-open-0001'), 'CIRCUIT_OPEN');
  assert.equal(sandbox.harness.processed(), 0, 'nothing reached the provider while open');
  await run(w.ctx, (tx) => setConnectionStatus(tx, c.id, 'PAUSED'));
  await refused(callConnector(db.app, w.ctx, call, c.id, 'createIntent', {}, 'while-paused-01'), 'CONNECTION_NOT_ACTIVE');
  const back = await run(w.ctx, (tx) => setConnectionStatus(tx, c.id, 'ACTIVE'));
  assert.deepEqual([back.failureStreak, back.circuitOpenUntil], [0, null], 'resuming closes the circuit');
  assert.equal((await callConnector(db.app, w.ctx, call, c.id, 'createIntent', {}, 'recovered-0001')).status, 'SUCCEEDED');
  // a refusal (4xx) is the caller's mistake and does not count against the provider
  sandbox.harness.set('REJECT');
  await callConnector(db.app, w.ctx, call, c.id, 'createIntent', {}, 'refused-000001');
  assert.equal((await run(w.ctx, (tx) => tx.query(`SELECT failure_streak FROM integration.connection WHERE id = $1`, [c.id]))).rows[0]!.failure_streak, 0);
  // rate limit of the manifest (120 a minute)
  sandbox.harness.set('NONE');
  await db.admin.query(
    `INSERT INTO integration.connector_run (tenant_id, id, connection_id, operation, idempotency_key, status) SELECT $1, gen_random_uuid(), $2, 'createIntent', 'bulk-key-' || g, 'SUCCEEDED' FROM generate_series(1, 120) g`,
    [w.tenantId, c.id],
  );
  await refused(callConnector(db.app, w.ctx, call, c.id, 'createIntent', {}, 'over-the-limit1'), 'RATE_LIMITED');
});

test('governed call: a local connector works inside the system and another franchise cannot use the connection', async () => {
  const a = await seedWorld(db, { code: 'cn4a' });
  const b = await seedWorld(db, { code: 'cn4b' });
  const { call } = mkCall();
  const gov = await conn(a, 'gov-assisted');
  const r = await callConnector(
    db.app,
    a.ctx,
    call,
    gov.id,
    'createTask',
    { title: 'Submit fertiliser stock return', checklist: ['Log in to the portal', 'Upload the statement'] },
    'task-key-0001',
  );
  assert.equal(r.status, 'SUCCEEDED', JSON.stringify(r));
  const tasks = await run(a.ctx, (tx) => listTasks(tx));
  assert.deepEqual([tasks.length, tasks[0]!.portal, tasks[0]!.checklist.length], [1, 'Government portal', 2]);
  const gst = await conn(a, 'gst-offline-json');
  assert.equal((await callConnector(db.app, a.ctx, call, gst.id, 'buildGstr1', { period: '2026-10' }, 'gst-key-00001')).status, 'SUCCEEDED');
  assert.ok((await run(a.ctx, (tx) => listTasks(tx))).some((t) => t.title === 'File GSTR-1 for 2026-10'));
  await refused(callConnector(db.app, b.ctx, call, gov.id, 'createTask', {}, 'task-key-0002'), 'NOT_FOUND');
  assert.equal((await run(b.ctx, (tx) => listTasks(tx))).length, 0);
});

// ---- inbound messages -------------------------------------------------------------------------------------------------------------------------------------------------------
async function payConn(w: World) {
  return conn(w, 'sandbox-pay');
}
const signed = (secret: string, body: string, ts: number) => ({ timestamp: String(ts), signature: sign(secret, ts, body), rawBody: body });

test('inbound: a signed event is stored once, processed, and a repeat of the provider event id is acknowledged and ignored', async () => {
  const w = await seedWorld(db, { code: 'in1' });
  const c = await payConn(w);
  const p = await createPayment(db.app, w.ctx, deps(), mkCall().call, { amount: '500', connectionId: c.id });
  assert.equal(p.status, 'PENDING');
  const secret = c.inboundSecret!;
  const now = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ id: 'evt-1', type: 'payment.captured', data: { reference: p.reference, amount: '500.00', fee: '10.00' } });
  const handler = paymentInbound(deps());
  const r1 = await ingestInbound(db.app, w.tenantId, c.id, signed(secret, body, now), SECRET, handler, now);
  assert.deepEqual([r1.duplicate, r1.status], [false, 'PROCESSED']);
  const paid = await run(w.ctx, (tx) => getPayment(tx, p.id));
  assert.deepEqual([paid.status, paid.capturedAmount, paid.fee], ['CAPTURED', '500.00', '10.00']);
  const r2 = await ingestInbound(db.app, w.tenantId, c.id, signed(secret, body, now), SECRET, handler, now);
  assert.equal(r2.duplicate, true);
  assert.equal((await run(w.ctx, (tx) => listInbound(tx, {}))).length, 1);
});

test('inbound: a wrong signature, a changed body, an old timestamp, an unknown connection or franchise are all refused the same way', async () => {
  const w = await seedWorld(db, { code: 'in2' });
  const other = await seedWorld(db, { code: 'in2b' });
  const c = await payConn(w);
  const now = Math.floor(Date.now() / 1000);
  const body = JSON.stringify({ id: 'evt-2', type: 'payment.captured', data: { reference: 'whatever' } });
  const handler = paymentInbound(deps());
  const good = signed(c.inboundSecret!, body, now);
  await refused(ingestInbound(db.app, w.tenantId, c.id, { ...good, rawBody: `${body} ` }, SECRET, handler, now), 'INBOUND_REJECTED');
  await refused(ingestInbound(db.app, w.tenantId, c.id, signed('whsec_wrong', body, now), SECRET, handler, now), 'INBOUND_REJECTED');
  await refused(ingestInbound(db.app, w.tenantId, c.id, signed(c.inboundSecret!, body, now - 301), SECRET, handler, now), 'INBOUND_REJECTED');
  await refused(
    ingestInbound(db.app, w.tenantId, c.id, { timestamp: undefined, signature: undefined, rawBody: body }, SECRET, handler, now),
    'INBOUND_REJECTED',
  );
  await refused(ingestInbound(db.app, w.tenantId, uuidv7(), good, SECRET, handler, now), 'INBOUND_REJECTED');
  await refused(ingestInbound(db.app, other.tenantId, c.id, good, SECRET, handler, now), 'INBOUND_REJECTED');
  await refused(ingestInbound(db.app, 'not-a-uuid', c.id, good, SECRET, handler, now), 'INBOUND_REJECTED');
  await refused(ingestInbound(db.app, w.tenantId, c.id, good, null, handler, now), 'INTEGRATION_NOT_CONFIGURED');
  assert.equal((await run(w.ctx, (tx) => listInbound(tx, {}))).length, 0, 'nothing was stored for any of them');
  // a rotated secret ends the old one at once
  const rot = await run(w.ctx, (tx) => rotateInboundSecret(tx, c.id, SECRET));
  await refused(ingestInbound(db.app, w.tenantId, c.id, good, SECRET, handler, now), 'INBOUND_REJECTED');
  assert.equal(
    (await ingestInbound(db.app, w.tenantId, c.id, signed(rot.inboundSecret, body, now), SECRET, handler, now)).status,
    'QUARANTINED',
    'unknown reference: kept for a person, not dropped',
  );
  const q = await run(w.ctx, (tx) => listInbound(tx, { status: 'QUARANTINED' }));
  assert.equal(q.length, 1);
  assert.match(q[0]!.error!, /no payment request/);
  await run(w.ctx, (tx) => setConnectionStatus(tx, c.id, 'PAUSED'));
  await refused(
    ingestInbound(db.app, w.tenantId, c.id, signed(rot.inboundSecret, JSON.stringify({ id: 'evt-3', type: 'x', data: {} }), now), SECRET, handler, now),
    'CONNECTION_NOT_ACTIVE',
  );
});

// ---- payments ----------------------------------------------------------------------------------------------------------------------------------------------------------------------
test('payments: a static UPI QR is confirmed by a person against the bank message, once, and the accounts are told once', async () => {
  const w = await seedWorld(db, { code: 'pay1' });
  const captured: string[] = [];
  const d: PaymentDeps = { ...deps(), onCaptured: async (_tx, i) => void captured.push(i.id) };
  const p = await createPayment(db.app, w.ctx, d, null, { amount: '1250', customerId: uuidv7() });
  assert.deepEqual([p.status, p.method, p.connectionId], ['PENDING', 'UPI_QR_MANUAL', null]);
  const link = new URL(p.payUrl!);
  assert.deepEqual([link.searchParams.get('pa'), link.searchParams.get('am'), link.searchParams.get('tr')], ['patilagro@okbank', '1250.00', p.reference]);
  await refused(
    run(w.ctx, (tx) => confirmManual(tx, d, p.id, { amount: '1250', bankReference: 'x' })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => confirmManual(tx, d, p.id, { amount: '1000', bankReference: 'UTR123456789' })),
    'AMOUNT_MISMATCH',
  );
  const done = await run(w.ctx, (tx) => confirmManual(tx, d, p.id, { amount: '1250', bankReference: 'UTR123456789' }));
  assert.deepEqual([done.status, done.capturedAmount, done.providerRef], ['CAPTURED', '1250.00', 'UTR-UTR123456789']);
  await run(w.ctx, (tx) => confirmManual(tx, d, p.id, { amount: '1250', bankReference: 'UTR123456789' }));
  assert.deepEqual(captured, [p.id], 'the accounts hook ran once');
  await refused(createPayment(db.app, w.ctx, { upi: async () => null }, null, { amount: '10' }), 'UPI_NOT_CONFIGURED');
  for (const bad of [
    { amount: '0' },
    { amount: '300000' },
    { amount: '10', method: 'BITCOIN' },
    { amount: '10', purpose: 'GIFT' },
    { amount: '10', connectionId: 'x' },
    { amount: '10', method: 'UPI' },
    { amount: '10', method: 'UPI_QR_MANUAL', connectionId: uuidv7() },
  ])
    await refused(createPayment(db.app, w.ctx, d, null, bad), bad.connectionId === 'x' ? 'NOT_FOUND' : 'VALIDATION_FAILED');
  assert.equal((await run(w.ctx, (tx) => listPayments(tx, { status: 'CAPTURED' }))).length, 1);
  // velocity limit per customer
  const cust = uuidv7();
  for (let i = 0; i < 10; i++) await createPayment(db.app, w.ctx, d, null, { amount: '5', customerId: cust });
  await refused(createPayment(db.app, w.ctx, d, null, { amount: '5', customerId: cust }), 'RATE_LIMITED');
});

test('payments: a gateway payment that times out is UNKNOWN until the provider is asked; late money on an expired request is accepted; a wrong amount is held', async () => {
  const w = await seedWorld(db, { code: 'pay2' });
  const { call, sandbox } = mkCall();
  const c = await payConn(w);
  sandbox.harness.set('TIMEOUT');
  const u = await createPayment(db.app, w.ctx, deps(), call, { amount: '300', connectionId: c.id, method: 'UPI' });
  assert.deepEqual([u.status, u.failureReason !== null], ['UNKNOWN', true]);
  sandbox.harness.set('NONE');
  // status check: the sandbox reports pending, so the request goes back to PENDING; then captured
  const pending = await refreshPayment(db.app, w.ctx, deps(), call, u.id, 'n1');
  assert.equal(pending.status, 'PENDING');
  await refused(
    run(w.ctx, (tx) => applyPaymentEvent(tx, deps(), { reference: u.reference, kind: 'CAPTURED', amount: '299.00' })),
    'AMOUNT_MISMATCH',
  );
  assert.equal((await run(w.ctx, (tx) => getPayment(tx, u.id))).status, 'PENDING', 'a wrong amount is not booked as paid');
  await db.admin.query(`UPDATE integration.payment_intent SET expires_at = now() - interval '1 minute' WHERE id = $1`, [u.id]);
  // expire
  assert.equal(await run(w.ctx, (tx) => expireStale(tx)), 1);
  assert.equal((await run(w.ctx, (tx) => getPayment(tx, u.id))).status, 'EXPIRED');
  const late = await run(w.ctx, (tx) => applyPaymentEvent(tx, deps(), { reference: u.reference, kind: 'CAPTURED', amount: '300.00' }));
  assert.equal(late.status, 'CAPTURED', 'money that arrives late is not ignored');
  await refused(
    run(w.ctx, (tx) => applyPaymentEvent(tx, deps(), { reference: u.reference, kind: 'FAILED' })),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w.ctx, (tx) => applyPaymentEvent(tx, deps(), { reference: 'PNOSUCH00000', kind: 'CAPTURED' })),
    'UNKNOWN_REFERENCE',
  );
  // another franchise cannot see it
  const other = await seedWorld(db, { code: 'pay2b' });
  await refused(
    run(other.ctx, (tx) => getPayment(tx, u.id)),
    'NOT_FOUND',
  );
});

test('payments: refunds need a second person, never exceed what was captured, and go through the provider once', async () => {
  const w = await seedWorld(db, { code: 'pay3' });
  const { call, sandbox } = mkCall();
  const c = await payConn(w);
  const p0 = await createPayment(db.app, w.ctx, deps(), call, { amount: '1000', connectionId: c.id, method: 'UPI' });
  await run(w.ctx, (tx) => applyPaymentEvent(tx, deps(), { reference: p0.reference, kind: 'CAPTURED', amount: '1000.00', fee: '20.00' }));
  const asker = as(w);
  const boss = as(w);
  await refused(
    run(asker, (tx) => requestRefund(tx, p0.id, { amount: '1200', reason: 'customer returned goods' })),
    'REFUND_EXCEEDS_PAYMENT',
  );
  await refused(
    run(asker, (tx) => requestRefund(tx, p0.id, { amount: '100', reason: 'x' })),
    'VALIDATION_FAILED',
  );
  const r1 = await run(asker, (tx) => requestRefund(tx, p0.id, { amount: '400', reason: 'customer returned goods' }));
  await refused(
    run(asker, (tx) => requestRefund(tx, p0.id, { amount: '700', reason: 'second return of goods' })),
    'REFUND_EXCEEDS_PAYMENT',
  ); // 400 pending + 700 > 1000
  await refused(decideRefund(db.app, asker, call, r1.id, true), 'SELF_APPROVAL_FORBIDDEN');
  const done = await decideRefund(db.app, boss, call, r1.id, true);
  assert.deepEqual([done.status, done.decidedBy], ['COMPLETED', boss.actorId]);
  assert.match(done.providerRef!, /^a360_/);
  assert.equal((await run(w.ctx, (tx) => getPayment(tx, p0.id))).refundedAmount, '400.00');
  await refused(decideRefund(db.app, boss, call, r1.id, true), 'INVALID_TRANSITION');
  assert.equal(sandbox.harness.processed() >= 2, true);
  const r2 = await run(asker, (tx) => requestRefund(tx, p0.id, { amount: '600', reason: 'rest of the order' }));
  assert.equal((await decideRefund(db.app, boss, call, r2.id, false)).status, 'REJECTED');
  assert.equal((await run(w.ctx, (tx) => getPayment(tx, p0.id))).refundedAmount, '400.00', 'a rejected refund moves no money');
  assert.equal((await run(w.ctx, (tx) => listRefunds(tx, p0.id))).length, 2);
  // refunds of a request nobody paid
  const unpaid = await createPayment(db.app, w.ctx, deps(), call, { amount: '10', connectionId: c.id, method: 'UPI' });
  await refused(
    run(asker, (tx) => requestRefund(tx, unpaid.id, { amount: '10', reason: 'nothing was paid' })),
    'REFUND_EXCEEDS_PAYMENT',
  );
});

test('reconciliation: settlement lines are matched with captured payments; mismatches and missing payouts are listed; a person closes an exception with a reason', async () => {
  const w = await seedWorld(db, { code: 'rec1' });
  const { call } = mkCall();
  const c = await payConn(w);
  const mk = async (amount: string, fee: string) => {
    const p = await createPayment(db.app, w.ctx, deps(), call, { amount, connectionId: c.id, method: 'UPI' });
    await run(w.ctx, (tx) => applyPaymentEvent(tx, deps(), { reference: p.reference, kind: 'CAPTURED', amount: `${amount}.00`, fee }));
    return (await run(w.ctx, (tx) => getPayment(tx, p.id))).providerRef!;
  };
  const [ok, wrongAmt, wrongFee, unpaid] = [await mk('1000', '20.00'), await mk('500', '10.00'), await mk('200', '4.00'), await mk('300', '6.00')];
  const lines = [
    { providerRef: ok, amount: '1000.00', fee: '20.00', taxOnFee: '3.60', payoutDate: '2026-11-10', bankReference: 'UTR1' },
    { providerRef: wrongAmt, amount: '450.00', fee: '10.00', payoutDate: '2026-11-10' },
    { providerRef: wrongFee, amount: '200.00', fee: '6.00', payoutDate: '2026-11-10' },
    { providerRef: 'p_unknown_ref', amount: '99.00', fee: '1.00', payoutDate: '2026-11-10' },
  ];
  const imp = await run(w.ctx, (tx) => importSettlements(tx, c.id, { lines }));
  assert.deepEqual([imp.imported, imp.duplicates, imp.byStatus], [4, 0, { MATCHED: 1, AMOUNT_MISMATCH: 1, FEE_DIFFERENCE: 1, MISSING_IN_SYSTEM: 1 }]);
  assert.deepEqual(
    await run(w.ctx, (tx) => importSettlements(tx, c.id, { lines })),
    { imported: 0, duplicates: 4, byStatus: {} },
    're-importing changes nothing',
  );
  await refused(
    run(w.ctx, (tx) => importSettlements(tx, c.id, { lines: [{ providerRef: 'x1234', amount: '1.5.0', payoutDate: '2026-11-10' }] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => importSettlements(tx, c.id, { lines: [] })),
    'VALIDATION_FAILED',
  );
  const later = new Date(Date.now() + 5 * 86_400_000);
  const rec = await run(w.ctx, (tx) => reconciliation(tx, 3, later));
  assert.deepEqual(rec.exceptions.map((e) => e.matchStatus).sort(), ['AMOUNT_MISMATCH', 'FEE_DIFFERENCE', 'MISSING_IN_SYSTEM']);
  assert.deepEqual(
    rec.missingInProvider.map((m) => m.providerRef),
    [unpaid],
    'captured five days ago and never paid out',
  );
  const ex = rec.exceptions.find((e) => e.matchStatus === 'FEE_DIFFERENCE')!;
  await refused(
    run(w.ctx, (tx) => resolveSettlement(tx, ex.id, { note: 'no' })),
    'VALIDATION_FAILED',
  );
  const closed = await run(w.ctx, (tx) => resolveSettlement(tx, ex.id, { note: 'provider changed the fee tier from 1 Nov; booked in the accounts' }));
  assert.equal(closed.matchStatus, 'MATCHED');
  await refused(
    run(w.ctx, (tx) => resolveSettlement(tx, ex.id, { note: 'closing it again' })),
    'INVALID_TRANSITION',
  );
  assert.equal((await run(w.ctx, (tx) => listSettlements(tx, { matchStatus: 'MATCHED' }))).length, 2);
  const other = await seedWorld(db, { code: 'rec1b' });
  assert.equal((await run(other.ctx, (tx) => listSettlements(tx, {}))).length, 0);
});

// ---- catalogue feeds ------------------------------------------------------------------------------------------------------------------------------------------------------------
const P = (id: string, code: string, name: string, barcodes: string[] = []): KnownProduct => ({ id, code, name, localName: null, barcodes });
const feedPort = (products: KnownProduct[]): CataloguePort => ({ products: async () => products, current: async () => ({ mrp: '300', hsn: '3102' }) });
const applierLog: string[] = [];
const applier: FeedApplier = {
  async apply(_tx, item) {
    applierLog.push(item.id);
    const applied = Object.keys(item.diff).filter((k) => ['name', 'localName', 'price'].includes(k));
    const manual = Object.keys(item.diff).filter((k) => !['name', 'localName', 'price'].includes(k));
    return { applied, manual };
  },
};

test('feeds: lines are matched and compared, nothing changes until a person approves, and a regulated change needs the extra permission', async () => {
  const w = await seedWorld(db, { code: 'fd1' });
  const port = feedPort([
    P('11111111-1111-7111-8111-111111111111', 'UREA-50', 'Urea 46% 50kg', ['8901234567890']),
    P('22222222-2222-7222-8222-222222222222', 'DAP-50', 'DAP 50kg'),
    P('33333333-3333-7333-8333-333333333333', 'DAP-50B', 'DAP 50kg'),
  ]);
  const staged = await run(w.ctx, (tx) =>
    stageFeed(tx, port, {
      source: 'IFFCO feed',
      lines: [
        { barcode: '8901234567890', name: 'Urea Prilled 46% 50kg', hsn: '3105' },
        { code: 'DAP-50', name: 'DAP 50kg Bag' },
        { name: 'dap 50kg' },
        { code: 'NEW-1', name: 'Brand new product' },
        { code: 'UREA-50', name: 'Urea 46% 50kg' },
        { name: 'no ref', hsn: '12' },
      ],
    }),
  );
  assert.deepEqual(staged.byMatch, { BARCODE: 1, CODE: 2, AMBIGUOUS: 1, NEW: 1 });
  assert.equal(staged.regulated, 1);
  assert.equal(staged.errors.length, 1);
  assert.equal((await run(w.ctx, (tx) => listBatches(tx)))[0]!.itemCount, 5);
  const items = await run(w.ctx, (tx) => listFeedItems(tx, staged.batch.id));
  const byRef = (r: string) => items.find((i) => i.externalRef === r)!;
  assert.equal(byRef('NEW-1').matchKind, 'NEW');
  assert.equal(byRef('UREA-50').status, 'REJECTED', 'nothing to change is closed with its reason');
  assert.equal(byRef('UREA-50').note, 'nothing to change');
  const reg = items.find((i) => i.regulated)!;
  assert.deepEqual(Object.keys(reg.diff).sort(), ['hsn', 'name']);
  // regulated: the catalogue owner alone is not enough
  await refused(
    run(as(w), (tx) => decideFeedItem(tx, reg.id, true, {}, ['integration.feed.manage'], applier)),
    'FORBIDDEN',
  );
  const done = await run(as(w), (tx) =>
    decideFeedItem(tx, reg.id, true, { note: 'checked with the manufacturer' }, ['integration.feed.manage', 'product.regulated'], applier),
  );
  assert.deepEqual([done.status, done.applied, done.manual], ['APPROVED', ['name'], ['hsn']]);
  assert.equal(applierLog.length, 1);
  await refused(
    run(as(w), (tx) => decideFeedItem(tx, reg.id, true, {}, ['product.regulated'], applier)),
    'INVALID_TRANSITION',
  );
  const amb = items.find((i) => i.matchKind === 'AMBIGUOUS')!;
  await refused(
    run(as(w), (tx) => decideFeedItem(tx, amb.id, true, {}, ['product.regulated'], applier)),
    'AMBIGUOUS_MATCH',
  );
  await refused(
    run(as(w), (tx) => decideFeedItem(tx, amb.id, false, {}, [], applier)),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(as(w), (tx) => decideFeedItem(tx, amb.id, false, { note: 'two products, enter it by hand' }, [], applier))).status, 'REJECTED');
  const plain = items.find((i) => i.matchKind === 'CODE' && i.status === 'PENDING')!;
  const applied = await run(as(w), (tx) => decideFeedItem(tx, plain.id, true, {}, ['integration.feed.manage'], applier));
  assert.ok(['APPLIED', 'APPROVED'].includes(applied.status));
  const other = await seedWorld(db, { code: 'fd1b' });
  assert.equal((await run(other.ctx, (tx) => listBatches(tx))).length, 0);
  await refused(
    run(w.ctx, (tx) => stageFeed(tx, port, { source: 'x', lines: [] })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => stageFeed(tx, port, { source: 'IFFCO', kind: 'WEIRD', lines: [{ code: 'A' }] })),
    'VALIDATION_FAILED',
  );
});

test('feeds: a price feed proposes a price per product; the applier decides how (a draft), and the line records the result', async () => {
  const w = await seedWorld(db, { code: 'fd2' });
  const port = feedPort([P('11111111-1111-7111-8111-111111111111', 'UREA-50', 'Urea 46% 50kg')]);
  const s = await run(w.ctx, (tx) => stageFeed(tx, port, { source: 'Distributor price list', kind: 'PRICE', lines: [{ code: 'UREA-50', price: '295.00' }] }));
  const item = (await run(w.ctx, (tx) => listFeedItems(tx, s.batch.id)))[0]!;
  assert.deepEqual(item.diff, { price: { from: null, to: '295.00' } });
  const r = await run(as(w), (tx) => decideFeedItem(tx, item.id, true, {}, [], applier));
  assert.deepEqual([r.status, r.applied], ['APPLIED', ['price']]);
  assert.deepEqual(
    (await run(w.ctx, (tx) => listFeedItems(tx, s.batch.id, 'APPLIED'))).map((i) => i.result),
    [{ applied: ['price'], manual: [] }],
  );
});

// ---- assisted tasks ----------------------------------------------------------------------------------------------------------------------------------------------------------------
test('assisted tasks: every checklist item before done, the evidence is required, a finished task is final', async () => {
  const w = await seedWorld(db, { code: 'tk1' });
  const t = await run(w.ctx, (tx) =>
    createTask(tx, {
      portal: 'Fertiliser control portal',
      title: 'Monthly stock return',
      checklist: ['Log in', 'Enter the closing stock', 'Submit'],
      dueOn: '2026-12-05',
      payload: { month: '2026-11' },
    }),
  );
  assert.deepEqual([t.status, t.checklist.length, t.dueOn], ['OPEN', 3, '2026-12-05']);
  await refused(
    run(w.ctx, (tx) => completeTask(tx, t.id, { evidenceRef: 'ACK-1234' })),
    'CHECKLIST_INCOMPLETE',
  );
  await refused(
    run(w.ctx, (tx) => tickTask(tx, t.id, { done: [5] })),
    'VALIDATION_FAILED',
  );
  const half = await run(as(w), (tx) => tickTask(tx, t.id, { done: [0, 1] }));
  assert.deepEqual([half.status, half.checklist.map((c) => c.done)], ['IN_PROGRESS', [true, true, false]]);
  await run(w.ctx, (tx) => tickTask(tx, t.id, { done: [2] }));
  await refused(
    run(w.ctx, (tx) => completeTask(tx, t.id, {})),
    'VALIDATION_FAILED',
  );
  const done = await run(as(w), (tx) => completeTask(tx, t.id, { evidenceRef: 'Portal acknowledgement 2026-11-FS-0042' }));
  assert.deepEqual([done.status, done.evidenceRef], ['DONE', 'Portal acknowledgement 2026-11-FS-0042']);
  await refused(
    run(w.ctx, (tx) => tickTask(tx, t.id, { done: [0] })),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w.ctx, (tx) => cancelTask(tx, t.id)),
    'INVALID_TRANSITION',
  );
  const t2 = await run(w.ctx, (tx) => createTask(tx, { portal: 'GST', title: 'File GSTR-1' }));
  assert.equal((await run(w.ctx, (tx) => cancelTask(tx, t2.id))).status, 'CANCELLED');
  assert.deepEqual(
    (await run(w.ctx, (tx) => listTasks(tx, 'DONE'))).map((x) => x.id),
    [t.id],
  );
  await db.admin.query(`UPDATE integration.assisted_task SET status = 'DONE', evidence_ref = NULL WHERE id = $1`, [t2.id]).then(
    () => assert.fail('a DONE task without its evidence must be refused by the database'),
    (e: Error) => assert.match(e.message, /assisted_task_check/),
  );
});

// ---- import wizard ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
test('import wizard: validate first, commit once, dependencies are listed, permissions are checked, an abandoned session cannot be committed', async () => {
  const w = await seedWorld(db, { code: 'im1' });
  const log: string[] = [];
  const entities: ImportEntity[] = [
    {
      key: 'products',
      title: 'Products',
      after: [],
      permission: 'product.import',
      validate: async (_tx, body) => ({ jobRef: 'job-p', summary: { rows: Array.isArray(body) ? body.length : 0 }, errors: 0 }),
      commit: async () => (log.push('products'), { created: 2 }),
    },
    {
      key: 'customers',
      title: 'Customers',
      after: ['products'],
      permission: 'customer.import',
      validate: async () => ({ jobRef: 'job-c', summary: {}, errors: 1 }),
      commit: async () => (log.push('customers'), { created: 1 }),
    },
  ];
  const perms = ['product.import', 'customer.import'];
  const plan0 = await run(w.ctx, (tx) => importPlan(tx, entities, perms));
  assert.deepEqual(
    plan0.map((p) => [p.key, p.committed, p.waitingFor]),
    [
      ['products', false, []],
      ['customers', false, ['products']],
    ],
  );
  assert.equal((await run(w.ctx, (tx) => importPlan(tx, entities, ['product.import']))).find((p) => p.key === 'customers')!.allowed, false);
  await refused(
    run(w.ctx, (tx) => validateImport(tx, entities, [], { entity: 'products', data: [] })),
    'FORBIDDEN',
  );
  await refused(
    run(w.ctx, (tx) => validateImport(tx, entities, perms, { entity: 'suppliers', data: [] })),
    'VALIDATION_FAILED',
  );
  const cust = await run(w.ctx, (tx) => validateImport(tx, entities, perms, { entity: 'customers', data: [], filename: 'farmers.csv' }));
  assert.deepEqual([cust.status, cust.summary.errors, cust.filename], ['VALIDATED', 1, 'farmers.csv']);
  await refused(
    run(w.ctx, (tx) => commitImport(tx, entities, perms, cust.id, {})),
    'IMPORT_ORDER',
  );
  const prod = await run(w.ctx, (tx) => validateImport(tx, entities, perms, { entity: 'products', data: [1, 2] }));
  assert.equal(prod.summary.rows, 2);
  await refused(
    run(w.ctx, (tx) => commitImport(tx, entities, ['customer.import'], prod.id, {})),
    'FORBIDDEN',
  );
  const committed = await run(w.ctx, (tx) => commitImport(tx, entities, perms, prod.id, {}));
  assert.deepEqual([committed.status, committed.summary.result], ['COMMITTED', { created: 2 }]);
  await refused(
    run(w.ctx, (tx) => commitImport(tx, entities, perms, prod.id, {})),
    'INVALID_TRANSITION',
  );
  assert.deepEqual(
    (await run(w.ctx, (tx) => commitImport(tx, entities, perms, cust.id, {}))).status,
    'COMMITTED',
    'products are done, so customers can follow',
  );
  assert.deepEqual(log, ['products', 'customers']);
  const gone = await run(w.ctx, (tx) => validateImport(tx, entities, perms, { entity: 'products', data: [] }));
  assert.equal((await run(w.ctx, (tx) => abandonImport(tx, gone.id))).status, 'ABANDONED');
  await refused(
    run(w.ctx, (tx) => commitImport(tx, entities, perms, gone.id, {})),
    'INVALID_TRANSITION',
  );
  await refused(
    run(w.ctx, (tx) => abandonImport(tx, committed.id)),
    'INVALID_TRANSITION',
  );
});

// ---- devices ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------
const units: SkuUnitPort = { baseUnit: async (_tx, id) => ({ k: 'KG', g: 'G', n: 'NOS' })[id.slice(0, 1)] ?? null };

test('scale: a trade scale needs its certificate, an overdue calibration blocks selling, a stable reading is converted to the product unit, a typed weight needs the permission and a reason', async () => {
  const w = await seedWorld(db, { code: 'sc1' });
  await refused(
    run(w.ctx, (tx) => registerDevice(tx, { kind: 'SCALE', name: 'Counter scale', branchId: w.branchId, legalForTrade: true })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) => registerDevice(tx, { kind: 'PRINTER', name: 'x', branchId: w.branchId })),
    'VALIDATION_FAILED',
  );
  await refused(
    run(w.ctx, (tx) =>
      registerDevice(tx, {
        kind: 'RFID_READER',
        name: 'Reader',
        branchId: w.branchId,
        legalForTrade: true,
        calibrationCert: 'C1',
        calibrationDue: '2027-01-01',
      }),
    ),
    'VALIDATION_FAILED',
  );
  const s = await run(w.ctx, (tx) =>
    registerDevice(tx, {
      kind: 'SCALE',
      name: 'Counter scale',
      model: 'Essae DS-252',
      connectionType: 'SERIAL',
      branchId: w.branchId,
      legalForTrade: true,
      calibrationCert: 'LM/2026/0042',
      calibrationDue: '2027-03-31',
    }),
  );
  assert.match(s.deviceKey, /^dk_/);
  assert.equal(s.health, 'OFFLINE', 'no heartbeat yet');
  assert.ok(!JSON.stringify((await db.admin.query(`SELECT * FROM integration.device_adapter WHERE id = $1`, [s.id])).rows[0]).includes(s.deviceKey));
  const sku = 'k1111111-1111-7111-8111-111111111111'.replace('k', '0');
  const read = (body: Record<string, unknown>, canOverride = false) =>
    run(w.ctx, (tx) => captureWeight(tx, { baseUnit: async () => 'KG' }, s.id, body, canOverride));
  const ok = await read({ gross: '12.5', tare: '0.5', unit: 'kg', stable: true, skuId: sku });
  assert.deepEqual([ok.net, ok.qtyBase, ok.unit], ['12.000000', '12.000000', 'kg']);
  const grams = await read({ gross: '2500', tare: '0', unit: 'g', stable: true, skuId: sku });
  assert.equal(grams.qtyBase, '2.500000', '2500 g becomes 2.5 kg, the product unit');
  await refused(read({ gross: '12.5', unit: 'kg', stable: false }), 'UNSTABLE');
  await refused(read({ gross: '0.4', tare: '0.5', unit: 'kg', stable: true }), 'NEGATIVE_NET');
  await refused(read({ gross: '5', unit: 'lb', stable: true }), 'VALIDATION_FAILED');
  await refused(read({ gross: '5', unit: 'l', stable: true, skuId: sku }), 'UNIT_NOT_WEIGHT');
  await refused(read({ gross: '5', unit: 'kg', stable: false, manual: true, reason: 'display broken, weighed twice' }, false), 'FORBIDDEN');
  const hand = await read({ gross: '5', unit: 'kg', stable: false, manual: true, reason: 'display broken, weighed twice' }, true);
  assert.equal(hand.manual, true);
  await refused(read({ gross: '5', unit: 'kg', stable: true, manual: true, reason: 'x' }, true), 'MANUAL_NEEDS_REASON');
  assert.equal(
    (await db.admin.query(`SELECT count(*) AS n FROM shared.audit_event WHERE tenant_id = $1 AND action = 'integration.scale.manual'`, [w.tenantId])).rows[0].n,
    '1',
  );
  assert.equal((await run(w.ctx, (tx) => listReadings(tx, s.id))).length, 3);
  await assert.rejects(db.admin.query(`UPDATE integration.scale_reading SET net = 99`), /IMMUTABLE_RECORD/);
  // calibration lapses
  await db.admin.query(`UPDATE integration.device_adapter SET calibration_due = '2026-01-01' WHERE id = $1`, [s.id]);
  await refused(read({ gross: '12.5', unit: 'kg', stable: true }), 'CALIBRATION_OVERDUE');
  assert.equal((await run(w.ctx, (tx) => listDevices(tx))).find((d) => d.id === s.id)!.health, 'CALIBRATION_DUE');
  await refused(
    run(w.ctx, (tx) => recordCalibration(tx, s.id, { calibrationCert: 'LM/2026/0099', calibrationDue: '2026-01-02' })),
    'VALIDATION_FAILED',
  );
  const cal = await run(w.ctx, (tx) => recordCalibration(tx, s.id, { calibrationCert: 'LM/2026/0099', calibrationDue: '2027-12-31' }));
  assert.deepEqual([cal.calibrationCert, cal.calibrationDue], ['LM/2026/0099', '2027-12-31']);
  assert.equal((await read({ gross: '12.5', unit: 'kg', stable: true })).net, '12.500000');
  // the device key: the right one is accepted and counts as a heartbeat; a wrong one or a disabled device is refused
  await run(w.ctx, (tx) => authenticateDevice(tx, s.id, s.deviceKey));
  assert.equal((await run(w.ctx, (tx) => listDevices(tx))).find((d) => d.id === s.id)!.health, 'OK');
  await refused(
    run(w.ctx, (tx) => authenticateDevice(tx, s.id, 'dk_wrong')),
    'DEVICE_INVALID',
  );
  await refused(
    run(w.ctx, (tx) => authenticateDevice(tx, s.id, undefined)),
    'DEVICE_INVALID',
  );
  await run(w.ctx, (tx) => setDeviceStatus(tx, s.id, 'DISABLED'));
  await refused(
    run(w.ctx, (tx) => authenticateDevice(tx, s.id, s.deviceKey)),
    'DEVICE_REVOKED',
  );
  await refused(read({ gross: '12.5', unit: 'kg', stable: true }), 'DEVICE_REVOKED');
  // another franchise cannot see the scale
  const other = await seedWorld(db, { code: 'sc1b' });
  assert.equal((await run(other.ctx, (tx) => listDevices(tx))).length, 0);
  await refused(
    run(other.ctx, (tx) => captureWeight(tx, units, s.id, { gross: '1', unit: 'kg', stable: true }, false)),
    'NOT_FOUND',
  );
});

test('shelf labels: a pass pushes the price list to each label, a label that confirms another price is a mismatch, an unreachable one is retried then given up, and a synced label is not touched', async () => {
  const w = await seedWorld(db, { code: 'esl1' });
  const gw = await run(w.ctx, (tx) => registerDevice(tx, { kind: 'ESL_GATEWAY', name: 'Shelf gateway', branchId: w.branchId, connectionType: 'NETWORK' }));
  const prices = new Map<string, string | null>([[w.skuId, '250.00']]);
  const port: PricePort = { priceOf: async (_tx, sku) => prices.get(sku) ?? null };
  const pushes: string[] = [];
  let mode: 'OK' | 'WRONG' | 'DOWN' = 'OK';
  const pusher: LabelPusher = {
    async push(_tx, l, price) {
      pushes.push(`${l.labelCode}:${price}`);
      if (mode === 'DOWN') throw new Error('gateway unreachable');
      return { confirmedPrice: mode === 'WRONG' ? '1.00' : price };
    },
  };
  await refused(
    run(w.ctx, (tx) => assignLabel(tx, uuidv7(), { skuId: w.skuId, labelCode: 'L1' })),
    'NOT_FOUND',
  );
  await run(w.ctx, (tx) => assignLabel(tx, gw.id, { skuId: w.skuId, labelCode: 'SHELF-A1' }));
  await run(w.ctx, (tx) => assignLabel(tx, gw.id, { skuId: uuidv7(), labelCode: 'SHELF-A2' })); // a product with no price in force
  const first = await run(w.ctx, (tx) => syncLabels(tx, port, pusher, gw.id));
  assert.deepEqual(first, { checked: 2, pushed: 1, synced: 1, failed: 1, mismatched: 0 });
  const labels = await run(w.ctx, (tx) => listLabels(tx, { deviceId: gw.id }));
  assert.deepEqual(labels.map((l) => [l.labelCode, l.status, l.shownPrice]).sort(), [
    ['SHELF-A1', 'SYNCED', '250.00'],
    ['SHELF-A2', 'FAILED', null],
  ]);
  assert.match(labels.find((l) => l.labelCode === 'SHELF-A2')!.lastError!, /no price in force/);
  pushes.length = 0;
  await run(w.ctx, (tx) => syncLabels(tx, port, pusher, gw.id));
  assert.deepEqual(pushes, [], 'a label that already shows the price is not pushed again');
  // the price changes: the label is pushed once; a wrong confirmation is a mismatch for a person
  prices.set(w.skuId, '260.00');
  mode = 'WRONG';
  const wrong = await run(w.ctx, (tx) => syncLabels(tx, port, pusher, gw.id));
  assert.equal(wrong.mismatched, 1);
  const mm = (await run(w.ctx, (tx) => listLabels(tx, { status: 'MISMATCH' })))[0]!;
  assert.match(mm.lastError!, /shows 1\.00, the price list says 260\.00/);
  mode = 'OK';
  assert.equal((await run(w.ctx, (tx) => syncLabels(tx, port, pusher, gw.id))).synced, 1);
  // a gateway that is down: retried each pass, given up after five, until the label is assigned again
  prices.set(w.skuId, '270.00');
  mode = 'DOWN';
  for (let i = 0; i < 6; i++) await run(w.ctx, (tx) => syncLabels(tx, port, pusher, gw.id));
  const down = (await run(w.ctx, (tx) => listLabels(tx, { status: 'FAILED' }))).find((l) => l.labelCode === 'SHELF-A1')!;
  assert.deepEqual([down.attempts, down.lastError], [5, 'gateway unreachable']);
  mode = 'OK';
  pushes.length = 0;
  await run(w.ctx, (tx) => syncLabels(tx, port, pusher, gw.id));
  assert.deepEqual(pushes, [], 'given up: no more pushes until a person resets it');
  await run(w.ctx, (tx) => assignLabel(tx, gw.id, { skuId: w.skuId, labelCode: 'SHELF-A1' }));
  await db.admin.query(`UPDATE integration.esl_label SET attempts = 0 WHERE label_code = 'SHELF-A1'`);
  assert.equal((await run(w.ctx, (tx) => syncLabels(tx, port, pusher, gw.id))).synced, 1);
});
