import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { withTenant } from '#kernel';
import type { Tx } from '#kernel';
import { createCustomer, setConsents } from '#customer';
import {
  ProviderError,
  cancelMessage,
  createMockSender,
  createTemplate,
  dispatchReliable,
  enqueueMessage,
  listAttempts,
  listMessages,
  listTemplates,
  publishTemplateVersion,
  recoverStaleClaims,
  resolveUnknown,
} from '#comms';
import type { MessageSender } from '#comms';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 11 core on real PostgreSQL: the message lifecycle (claim, send, record), one attempt row per try, failure classes, unknown outcomes, stale-claim recovery, duplicate
// workers, expiry and cancellation, versioned templates, and tenant isolation. Nothing leaves the machine: the provider is the mock.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, w.ctx, fn);
const inTx = (w: World) => (<T>(fn: (tx: Tx) => Promise<T>) => run(w, fn)) as <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
async function world(code: string): Promise<World> {
  const w = await seedWorld(db, { code });
  await db.admin.query(`SELECT customer.seed_consent($1)`, [w.tenantId]);
  return w;
}
const customer = (w: World, mobile: string) => run(w, (tx) => createCustomer(tx, { name: `C ${mobile}`, mobile, village: 'Wadgaon' }));
const queue = (w: World, customerId: string, key: string, extra: object = {}) =>
  run(w, (tx) =>
    enqueueMessage(tx, { customerId, purpose: 'TRANSACTIONAL', channel: 'SMS', templateKey: 't', bodies: { en: 'hello' }, dedupeKey: key, ...extra }),
  );
const row = async (id: string) =>
  (
    await db.admin.query(
      `SELECT status, attempts, failure_class, error, claimed_at, not_before > now() + interval '5 minutes' AS delayed, template_version_id FROM comms.message WHERE id = $1`,
      [id],
    )
  ).rows[0];

test('each failure class ends differently: sent, permanent = FAILED at once, transient = retry later, unknown = UNKNOWN; every try leaves an attempt row', async () => {
  const w = await world('p11a');
  const ok = await customer(w, '9100000011');
  const perm = await customer(w, '9100008881');
  const trans = await customer(w, '9100008882');
  const unk = await customer(w, '9100008883');
  const ids = new Map<string, string>();
  for (const [name, c] of [
    ['ok', ok],
    ['perm', perm],
    ['trans', trans],
    ['unk', unk],
  ] as const)
    ids.set(name, (await queue(w, c.id, `p11a-${name}`)).id);
  const mock = createMockSender();
  const r = await dispatchReliable(inTx(w), mock);
  assert.deepEqual(r, { sent: 1, failed: 2, unknown: 1, suppressed: 0, expired: 0 });

  assert.equal((await row(ids.get('ok')!)).status, 'SENT');
  const p = await row(ids.get('perm')!);
  assert.deepEqual([p.status, p.failure_class, p.attempts], ['FAILED', 'PERMANENT', 1], 'a permanent refusal is never retried');
  const t = await row(ids.get('trans')!);
  assert.deepEqual([t.status, t.failure_class, t.attempts, t.delayed], ['QUEUED', 'TRANSIENT', 1, true], 'a temporary failure waits before the next try');
  const u = await row(ids.get('unk')!);
  assert.deepEqual([u.status, u.failure_class], ['UNKNOWN', 'UNKNOWN'], 'an unknown outcome is not retried by itself');

  const att = await run(w, (tx) => listAttempts(tx, ids.get('perm')!));
  assert.deepEqual([att.length, att[0]!.attemptNo, att[0]!.provider, att[0]!.outcome], [1, 1, 'mock', 'REJECTED']);
  assert.equal((await run(w, (tx) => listAttempts(tx, ids.get('ok')!)))[0]!.outcome, 'ACCEPTED');
  assert.equal((await run(w, (tx) => listAttempts(tx, ids.get('unk')!)))[0]!.outcome, 'UNKNOWN');

  assert.equal(mock.sent.length, 1, 'only the good one went out');
  assert.deepEqual(
    await dispatchReliable(inTx(w), mock),
    { sent: 0, failed: 0, unknown: 0, suppressed: 0, expired: 0 },
    'nothing is due again: no resend, no early retry',
  );
  await assert.rejects(db.admin.query(`UPDATE comms.delivery_attempt SET outcome = 'ACCEPTED'`), /./, 'attempt rows are append-only');
  await assert.rejects(db.admin.query(`DELETE FROM comms.delivery_attempt`), /./);
});

test('an operator settles an UNKNOWN message with a note; only UNKNOWN can be settled', async () => {
  const w = await world('p11b');
  const c = await customer(w, '9100008883');
  const { id } = await queue(w, c.id, 'p11b');
  await dispatchReliable(inTx(w), createMockSender());
  assert.equal((await row(id)).status, 'UNKNOWN');
  await assert.rejects(
    run(w, (tx) => resolveUnknown(tx, id, 'FAIL', ' ')),
    /explain the decision/,
  );
  await run(w, (tx) => resolveUnknown(tx, id, 'FAIL', 'checked the gateway report: not received'));
  assert.equal((await row(id)).status, 'FAILED');
  await assert.rejects(
    run(w, (tx) => resolveUnknown(tx, id, 'RETRY', 'again')),
    /only a message in the UNKNOWN state/,
  );
  const audit = await db.admin.query(`SELECT detail FROM shared.audit_event WHERE tenant_id = $1 AND action = 'comms.message.resolve_unknown'`, [w.tenantId]);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].detail.action, 'FAIL');
});

test('the provider gets the message id as its idempotency key on every try, and a phone number never lands in the stored error', async () => {
  const w = await world('p11c');
  const c = await customer(w, '9100000012');
  const { id } = await queue(w, c.id, 'p11c');
  const keys: string[] = [];
  const sender: MessageSender = {
    name: 'probe',
    async send(m) {
      keys.push(m.idempotencyKey);
      throw new Error(`gateway said no for 919100000012 (${m.recipient})`);
    },
  };
  await dispatchReliable(inTx(w), sender);
  await db.admin.query(`UPDATE comms.message SET not_before = now() - interval '1 minute' WHERE id = $1`, [id]);
  await dispatchReliable(inTx(w), sender);
  assert.deepEqual(keys, [id, id]);
  const m = await row(id);
  assert.deepEqual([m.status, m.attempts], ['QUEUED', 2]);
  assert.ok(!/\d{8,}/.test(m.error), 'no phone number in the error text');
  await db.admin.query(`UPDATE comms.message SET not_before = now() - interval '1 minute' WHERE id = $1`, [id]);
  await dispatchReliable(inTx(w), sender);
  const last = await row(id);
  assert.deepEqual([last.status, last.failure_class, last.attempts], ['FAILED', 'EXHAUSTED', 3], 'retries stop after the last attempt');
  assert.deepEqual(
    (await run(w, (tx) => listAttempts(tx, id))).map((a) => a.provider),
    ['probe', 'probe', 'probe'],
  );
});

test('two workers at once never send the same message twice', async () => {
  const w = await world('p11d');
  for (let i = 0; i < 6; i++) await queue(w, (await customer(w, `91000001${10 + i}`)).id, `p11d-${i}`);
  const mock = createMockSender();
  const [a, b] = await Promise.all([dispatchReliable(inTx(w), mock, { limit: 3 }), dispatchReliable(inTx(w), mock, { limit: 3 })]);
  await dispatchReliable(inTx(w), mock);
  assert.equal(a.sent + b.sent + 0 <= 6, true);
  assert.equal(mock.sent.length, 6);
  assert.equal(new Set(mock.sent.map((s) => s.id)).size, 6, 'each message went out exactly once');
});

test('a provider that does not answer in time leaves the outcome UNKNOWN; a worker that died is recovered to UNKNOWN, never sent again', async () => {
  const w = await world('p11e');
  const c1 = await customer(w, '9100000013');
  const c2 = await customer(w, '9100000014');
  const slow = (await queue(w, c1.id, 'p11e-1')).id;
  const hang: MessageSender = { name: 'hang', send: () => new Promise(() => {}) };
  const r = await dispatchReliable(inTx(w), hang, { timeoutMs: 40 });
  assert.equal(r.unknown, 1);
  assert.equal((await row(slow)).status, 'UNKNOWN');
  assert.match((await run(w, (tx) => listAttempts(tx, slow)))[0]!.error ?? '', /outcome is unknown/);

  const dead = (await queue(w, c2.id, 'p11e-2')).id;
  await db.admin.query(`UPDATE comms.message SET status = 'PROCESSING', claimed_at = now() - interval '1 hour' WHERE id = $1`, [dead]);
  assert.equal(await run(w, (tx) => recoverStaleClaims(tx)), 1);
  const d = await row(dead);
  assert.deepEqual([d.status, d.claimed_at, d.attempts], ['UNKNOWN', null, 1]);
  assert.equal(await run(w, (tx) => recoverStaleClaims(tx)), 0, 'recovery is repeatable');
  await db.admin.query(`UPDATE comms.message SET status = 'PROCESSING', claimed_at = now() WHERE id = $1`, [dead]);
  assert.equal(await run(w, (tx) => recoverStaleClaims(tx)), 0, 'a fresh claim is a worker still sending, not a dead one');
});

test('an expired message is never sent late, a queued one can be cancelled, one that has started cannot', async () => {
  const w = await world('p11f');
  const c = await customer(w, '9100000015');
  const old = (await queue(w, c.id, 'p11f-1', { expiresAt: new Date(Date.now() - 1000) })).id;
  const cancelled = (await queue(w, c.id, 'p11f-2')).id;
  const later = (await queue(w, c.id, 'p11f-3', { notBefore: new Date(Date.now() + 3_600_000) })).id;
  await run(w, (tx) => cancelMessage(tx, cancelled));
  await assert.rejects(
    run(w, (tx) => cancelMessage(tx, cancelled)),
    /only a queued message/,
  );
  const mock = createMockSender();
  const r = await dispatchReliable(inTx(w), mock);
  assert.deepEqual([r.sent, r.expired], [0, 1]);
  assert.equal((await row(old)).status, 'EXPIRED');
  assert.equal((await row(cancelled)).status, 'CANCELLED');
  assert.equal((await row(later)).status, 'QUEUED', 'a scheduled message waits for its time');
  assert.equal(mock.sent.length, 0);
  await db.admin.query(`UPDATE comms.message SET status = 'PROCESSING', claimed_at = now() WHERE id = $1`, [later]);
  await assert.rejects(
    run(w, (tx) => cancelMessage(tx, later)),
    /only a queued message/,
  );
});

test('consent withdrawn after queueing still stops the send at claim time', async () => {
  const w = await world('p11g');
  const c = await customer(w, '9100000016');
  await run(w, (tx) => setConsents(tx, c.id, { consents: [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: true }] }));
  const q = await run(w, (tx) =>
    enqueueMessage(tx, { customerId: c.id, purpose: 'PROMOTIONAL', channel: 'SMS', templateKey: 'promo', bodies: { en: 'offer' }, dedupeKey: 'p11g' }),
  );
  assert.equal(q.status, 'QUEUED');
  await run(w, (tx) => setConsents(tx, c.id, { consents: [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: false, source: 'OPT_OUT_KEYWORD' }] }));
  const mock = createMockSender();
  const r = await dispatchReliable(inTx(w), mock);
  assert.equal(mock.sent.length, 0);
  assert.equal(r.sent, 0);
  assert.equal((await row(q.id)).status, 'SUPPRESSED');
});

test('templates are versioned: a message keeps the version it was made from, a missing variable fails before queueing, the purpose must match', async () => {
  const w = await world('p11h');
  const c = await customer(w, '9100000017');
  const t = await run(w, (tx) =>
    createTemplate(tx, {
      key: 'complaint.resolved',
      channel: 'SMS',
      purpose: 'TRANSACTIONAL',
      bodies: { en: 'Complaint {{ticketNo}} is resolved.' },
      variables: [{ name: 'ticketNo', required: true }],
    }),
  );
  await assert.rejects(
    run(w, (tx) => createTemplate(tx, { key: 'complaint.resolved', channel: 'SMS', purpose: 'TRANSACTIONAL', bodies: { en: 'x' }, variables: [] })),
    /already exists/,
  );
  const m1 = await run(w, (tx) =>
    enqueueMessage(tx, {
      customerId: c.id,
      purpose: 'TRANSACTIONAL',
      channel: 'SMS',
      templateKey: 'complaint.resolved',
      templateVars: { ticketNo: 'T-7' },
      dedupeKey: 'p11h-1',
    }),
  );
  assert.equal((await db.admin.query(`SELECT body FROM comms.message WHERE id = $1`, [m1.id])).rows[0].body, 'Complaint T-7 is resolved.');
  const v1 = (await row(m1.id)).template_version_id;
  assert.ok(v1);

  const v2 = await run(w, (tx) =>
    publishTemplateVersion(tx, t.id, { bodies: { en: 'Ticket {{ticketNo}} closed.' }, variables: [{ name: 'ticketNo', required: true }] }),
  );
  assert.equal(v2.version, 2);
  const m2 = await run(w, (tx) =>
    enqueueMessage(tx, {
      customerId: c.id,
      purpose: 'TRANSACTIONAL',
      channel: 'SMS',
      templateKey: 'complaint.resolved',
      templateVars: { ticketNo: 'T-8' },
      dedupeKey: 'p11h-2',
    }),
  );
  assert.equal((await db.admin.query(`SELECT body FROM comms.message WHERE id = $1`, [m2.id])).rows[0].body, 'Ticket T-8 closed.');
  assert.notEqual((await row(m2.id)).template_version_id, v1, 'the new message uses the new version');
  assert.equal(
    (await db.admin.query(`SELECT body FROM comms.message WHERE id = $1`, [m1.id])).rows[0].body,
    'Complaint T-7 is resolved.',
    'the old message is unchanged',
  );
  await assert.rejects(db.admin.query(`UPDATE comms.template_version SET bodies = '{"en":"x"}'::jsonb`), /./, 'a version never changes');

  const before = Number((await db.admin.query(`SELECT count(*) FROM comms.message WHERE tenant_id = $1`, [w.tenantId])).rows[0].count);
  await assert.rejects(
    run(w, (tx) =>
      enqueueMessage(tx, {
        customerId: c.id,
        purpose: 'TRANSACTIONAL',
        channel: 'SMS',
        templateKey: 'complaint.resolved',
        templateVars: {},
        dedupeKey: 'p11h-3',
      }),
    ),
    /ticketNo is required/,
  );
  await assert.rejects(
    run(w, (tx) =>
      enqueueMessage(tx, {
        customerId: c.id,
        purpose: 'PROMOTIONAL',
        channel: 'SMS',
        templateKey: 'complaint.resolved',
        templateVars: { ticketNo: 'x' },
        dedupeKey: 'p11h-4',
      }),
    ),
    /does not match the purpose/,
  );
  await assert.rejects(
    run(w, (tx) =>
      enqueueMessage(tx, { customerId: c.id, purpose: 'TRANSACTIONAL', channel: 'SMS', templateKey: 'nope', templateVars: {}, dedupeKey: 'p11h-5' }),
    ),
    /no active template/,
  );
  assert.equal(
    Number((await db.admin.query(`SELECT count(*) FROM comms.message WHERE tenant_id = $1`, [w.tenantId])).rows[0].count),
    before,
    'nothing was queued by the refused calls',
  );
  const audit = await db.admin.query(`SELECT action FROM shared.audit_event WHERE tenant_id = $1 AND action LIKE 'comms.template.%' ORDER BY action`, [
    w.tenantId,
  ]);
  assert.deepEqual(
    audit.rows.map((r) => r.action),
    ['comms.template.create', 'comms.template.publish'],
    'template changes are audited',
  );
});

test('another franchise cannot see templates, messages or attempts, and may reuse the same template key', async () => {
  const a = await world('p11i');
  const b = await world('p11j');
  const ca = await customer(a, '9100000018');
  await run(a, (tx) => createTemplate(tx, { key: 'shared.key', channel: 'SMS', purpose: 'TRANSACTIONAL', bodies: { en: 'A' }, variables: [] }));
  const { id } = await queue(a, ca.id, 'p11i');
  await dispatchReliable(inTx(a), createMockSender());
  assert.equal((await run(a, (tx) => listAttempts(tx, id))).length, 1);

  assert.deepEqual(await run(b, (tx) => listTemplates(tx)), []);
  assert.deepEqual(await run(b, (tx) => listAttempts(tx, id)), []);
  assert.deepEqual(await run(b, (tx) => listMessages(tx, {})), []);
  await assert.rejects(
    run(b, (tx) => cancelMessage(tx, id)),
    /only a queued message/,
    'cannot act on the other franchise message',
  );
  await run(b, (tx) => createTemplate(tx, { key: 'shared.key', channel: 'SMS', purpose: 'TRANSACTIONAL', bodies: { en: 'B' }, variables: [] }));
  assert.equal((await run(a, (tx) => listTemplates(tx))).length, 1);
});

test('ProviderError carries its class and a provider-suggested wait', () => {
  const e = new ProviderError('TRANSIENT', 'throttled', 120);
  assert.deepEqual([e.kind, e.retryAfterSeconds, e instanceof Error], ['TRANSIENT', 120, true]);
});
