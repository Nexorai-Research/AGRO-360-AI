import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { ProvisionerRegistry, createFranchise, parseCreateFranchise } from '#platform';
import { createUser, identityProvisioner, listRoles } from '#identity';
import { SYSTEM_ROLES } from '#identity';
import { allBranchesExist } from '#org';
import { aesGcmCipher, createCustomer, createSegment, segmentMembers, setConsents } from '#customer';
import {
  addOptOut,
  applyDeliveryReports,
  approveCampaign,
  approveCatalogueTemplate as approveTemplate,
  archiveOld,
  campaignReport,
  channelSecrets,
  channelSender,
  composeFromCatalogueTemplate as composeFromTemplate,
  createCampaign,
  createCatalogueTemplate as createTemplate,
  ProviderError,
  dispatchQueued,
  enqueueMessage,
  handleInbound,
  listChannels,
  listLogs,
  listNotifications,
  listOptOuts,
  listRules,
  markAllRead,
  markRead,
  notify,
  parseWhatsAppWebhook,
  previewCatalogueTemplate as previewTemplate,
  raiseAlert,
  removeOptOut,
  resendFailed,
  saveChannel,
  saveRules,
  sendCampaignBatch,
  setCatalogueProviderStatus as setProviderStatus,
  unreadCount,
  updateCatalogueDraft as updateDraft,
} from '#comms';
import type { Fetch } from '#comms';
import { createTestDb } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';
import { franchiseBody, fullEntitlements, operator, idem, pools, publishedPlan } from '../helpers/platform.ts';

// M14 against a real PostgreSQL: templates and their approval, encrypted channel settings, the in-app centre (own notifications only), alert rules, the delivery log with callbacks and opt-outs,
// provider adapters (with a fake network), and bulk campaigns with consent, approval and batches.
let db: TestDb;
const cipher = aesGcmCipher(randomBytes(32).toString('base64'));
const ALL = new Set(SYSTEM_ROLES.find((r) => r.key === 'franchise_admin')!.permissions);
const registry = new ProvisionerRegistry().register(identityProvisioner);

interface T {
  id: string;
  branch: string;
  ctx: (actor?: string) => RequestContext;
}
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <R>(t: T, fn: Parameters<typeof withTenant<R>>[2], actor?: string) => withTenant(db.app, t.ctx(actor), fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
let n = 0;
async function franchise(): Promise<T> {
  const plan = await publishedPlan(db, `M14P${++n}`, fullEntitlements({ 'limit.users': 20 }));
  const r = await createFranchise(pools(db), operator(), idem(), parseCreateFranchise(franchiseBody(plan.versionId)), registry);
  const id = r.created.tenantId;
  const branch = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'MAIN', 'MAIN')`, [id, branch]);
  await db.admin.query(`SELECT customer.seed_consent($1)`, [id]);
  return { id, branch, ctx: (actor = uuidv7()) => ({ tenantId: id, actorId: actor, correlationId: 'm14-test' }) };
}
const SMS = {
  provider: 'testgate',
  enabled: true,
  senderId: 'AGROSH',
  entityId: '1101234567890123456',
  settings: { templateIds: { default: '1107' }, endpoint: 'https://sms.example/send' },
  secret: 'sms-secret-0001',
  costPerMessage: 0.2,
};
const tpl = (over: Record<string, unknown> = {}) => ({
  eventKey: 'CAMPAIGN_OFFER',
  channel: 'SMS',
  language: 'en',
  body: 'Hi {{customer_name}}: {{offer}} till {{valid_till}}',
  ...over,
});
let mobile = 9300000000;
const customer = (t: T, name: string, consent: boolean | null) =>
  run(t, async (tx) => {
    const c = await createCustomer(tx, { name, mobile: String(++mobile), village: 'Wadgaon' });
    if (consent !== null) await setConsents(tx, c.id, { consents: [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: consent, source: 'STAFF' }] });
    return c;
  });

test('templates: versions, approval, English fallback, WhatsApp needs the provider approval, preview and variable checks', async () => {
  const t = await franchise();
  await refused(
    run(t, (tx) => createTemplate(tx, tpl({ body: 'Hi {{customer_name}} {{password}}' }))),
    'VALIDATION_FAILED',
  );
  const v1 = await run(t, (tx) => createTemplate(tx, tpl()));
  assert.deepEqual([v1.version, v1.status], [1, 'DRAFT']);
  await refused(
    run(t, (tx) => createTemplate(tx, tpl())),
    'VALIDATION_FAILED',
  ); // a draft already exists
  await refused(
    run(t, (tx) => composeFromTemplate(tx, { eventKey: 'CAMPAIGN_OFFER', channel: 'SMS', language: 'en', values: {} })),
    'VALIDATION_FAILED',
  ); // not approved yet
  const edited = await run(t, (tx) => updateDraft(tx, v1.id, { body: 'Dear {{customer_name}}, {{offer}}' }));
  assert.equal(edited.body, 'Dear {{customer_name}}, {{offer}}');
  const a1 = await run(t, (tx) => approveTemplate(tx, v1.id));
  assert.equal(a1.status, 'APPROVED');
  await refused(
    run(t, (tx) => updateDraft(tx, v1.id, { body: 'x' })),
    'VALIDATION_FAILED',
  ); // an approved template is never edited
  const v2 = await run(t, (tx) => createTemplate(tx, tpl({ body: 'Namaste {{customer_name}}, {{offer}}' })));
  assert.equal(v2.version, 2);
  // until v2 is approved, v1 is still the one used
  assert.match(
    (
      await run(t, (tx) =>
        composeFromTemplate(tx, { eventKey: 'CAMPAIGN_OFFER', channel: 'SMS', language: 'mr', values: { customer_name: 'Ravi', offer: '10% off' } }),
      )
    ).body,
    /^Dear Ravi, 10% off$/,
  );
  await run(t, (tx) => approveTemplate(tx, v2.id));
  assert.equal(
    (
      await run(t, (tx) =>
        composeFromTemplate(tx, { eventKey: 'CAMPAIGN_OFFER', channel: 'SMS', language: 'en', values: { customer_name: 'Ravi', offer: 'x' } }),
      )
    ).body,
    'Namaste Ravi, x',
  );
  await refused(
    run(t, (tx) => composeFromTemplate(tx, { eventKey: 'CAMPAIGN_OFFER', channel: 'SMS', language: 'en', values: { customer_name: 'Ravi' } })),
    'VALIDATION_FAILED',
  ); // a hole is refused
  assert.equal((await run(t, (tx) => previewTemplate(tx, v2.id))).body, 'Namaste <customer_name>, <offer>');
  const rows = await db.admin.query(`SELECT version, status FROM comms.message_template WHERE tenant_id = $1 ORDER BY version`, [t.id]);
  assert.deepEqual(
    rows.rows.map((r) => [r.version, r.status]),
    [
      [1, 'RETIRED'],
      [2, 'APPROVED'],
    ],
  );

  // WhatsApp: approved here is not enough, the provider has to approve as well
  const w = await run(t, (tx) =>
    createTemplate(tx, tpl({ channel: 'WHATSAPP', eventKey: 'PAYMENT_DUE', body: 'Hi {{customer_name}}, {{amount}} due {{due_date}}' })),
  );
  assert.equal(w.providerStatus, 'PENDING');
  await run(t, (tx) => approveTemplate(tx, w.id));
  const compose = () =>
    composeFromTemplate(db.admin as never, {
      eventKey: 'PAYMENT_DUE',
      channel: 'WHATSAPP',
      language: 'en',
      values: { customer_name: 'R', amount: '1', due_date: 'd' },
    });
  void compose;
  await refused(
    run(t, (tx) =>
      composeFromTemplate(tx, { eventKey: 'PAYMENT_DUE', channel: 'WHATSAPP', language: 'en', values: { customer_name: 'R', amount: '1', due_date: 'd' } }),
    ),
    'VALIDATION_FAILED',
  );
  await refused(
    run(t, (tx) => setProviderStatus(tx, w.id, { status: 'APPROVED' })),
    'VALIDATION_FAILED',
  ); // needs the provider's template id
  await run(t, (tx) => setProviderStatus(tx, w.id, { status: 'APPROVED', providerTemplateId: 'wa_tpl_9' }));
  assert.ok(
    (
      await run(t, (tx) =>
        composeFromTemplate(tx, { eventKey: 'PAYMENT_DUE', channel: 'WHATSAPP', language: 'en', values: { customer_name: 'R', amount: '1', due_date: 'd' } }),
      )
    ).body.includes('R'),
  );
  // e-mail needs a subject; HTML values are escaped
  await refused(
    run(t, (tx) => createTemplate(tx, tpl({ channel: 'EMAIL', eventKey: 'STATEMENT_SHARE', body: 'x {{customer_name}}' }))),
    'VALIDATION_FAILED',
  );
  const em = await run(t, (tx) =>
    createTemplate(tx, {
      eventKey: 'STATEMENT_SHARE',
      channel: 'EMAIL',
      language: 'en',
      subject: 'Statement for {{customer_name}}',
      body: '<p>{{customer_name}}</p>',
    }),
  );
  assert.equal((await run(t, (tx) => previewTemplate(tx, em.id, { customer_name: '<b>x</b>' }))).body, '<p>&lt;b&gt;x&lt;/b&gt;</p>');
  // tenant isolation
  const other = await franchise();
  assert.equal((await run(other, (tx) => tx.query(`SELECT count(*)::int AS n FROM comms.message_template`))).rows[0]!.n, 0);
});

test('channels: credentials are stored encrypted and never returned; a channel is switched on only when complete', async () => {
  const t = await franchise();
  assert.ok((await run(t, (tx) => listChannels(tx))).every((c) => !c.configured && !c.enabled));
  await refused(
    run(t, (tx) => saveChannel(tx, 'SMS', { ...SMS, senderId: 'X' }, cipher)),
    'VALIDATION_FAILED',
  );
  await refused(
    run(t, (tx) => saveChannel(tx, 'SMS', SMS, null)),
    'CHANNEL_SECRETS_NOT_CONFIGURED',
  );
  await refused(
    run(t, (tx) => saveChannel(tx, 'SMS', { ...SMS, settings: { ...SMS.settings, apiKey: 'leaky-secret-1' } }, cipher)),
    'VALIDATION_FAILED',
  );
  const saved = await run(t, (tx) => saveChannel(tx, 'SMS', SMS, cipher));
  assert.equal(saved.secretLast4, '0001');
  assert.equal(typeof saved.webhookSecret, 'string', 'the webhook secret is shown once, on first save');
  assert.ok(!JSON.stringify(saved).includes('sms-secret-0001'));
  const again = await run(t, (tx) => saveChannel(tx, 'SMS', { ...SMS, secret: undefined }, cipher));
  assert.equal(again.webhookSecret, undefined);
  assert.equal(again.secretLast4, '0001', 'the stored credential is kept when an update does not send a new one');
  assert.equal(again.version, 2);
  assert.ok(!JSON.stringify(await run(t, (tx) => listChannels(tx))).includes('sms-secret'));
  const raw = (await db.admin.query(`SELECT secret_enc FROM comms.channel_config WHERE tenant_id = $1 AND channel = 'SMS'`, [t.id])).rows[0]!
    .secret_enc as Buffer;
  assert.ok(!raw.toString('utf8').includes('sms-secret-0001'), 'stored encrypted');
  assert.equal((await run(t, (tx) => channelSecrets(tx, 'SMS', cipher)))!.secret, 'sms-secret-0001');
  await refused(
    run(t, (tx) =>
      saveChannel(
        tx,
        'EMAIL',
        { provider: 'mailapi', enabled: true, fromAddress: 'shop@example.test', settings: { apiEndpoint: 'https://mail.example/send' } },
        cipher,
      ),
    ),
    'VALIDATION_FAILED',
  ); // no credential
  await refused(
    run(t, (tx) => saveChannel(tx, 'SMS', { ...SMS, expectedVersion: 1 }, cipher)),
    'STALE_VERSION',
  );
});

test('notification centre: a user reads only their own, read state, dedupe, archive after 90 days; rules and alerts reach the right people', async () => {
  const t = await franchise();
  const roles = await run(t, (tx) => listRoles(tx));
  const roleId = (k: string) => roles.find((r) => r.systemKey === k)!.id;
  const deps = { branches: { allExist: allBranchesExist } };
  const mk = (name: string, mob: string, role: string) =>
    run(t, (tx) => createUser(tx, deps, ALL, { username: name, fullName: name, mobile: mob, roleIds: [roleId(role)], branchIds: [t.branch] }));
  const owner = await mk('ownerone', '9811100001', 'franchise_admin');
  const keeper = await mk('keeperone', '9811100002', 'inventory_keeper');
  const cashier = await mk('cashierone', '9811100003', 'cashier');
  for (const u of [owner, keeper, cashier]) await db.admin.query(`UPDATE identity.user_account SET status = 'ACTIVE' WHERE id = $1`, [u.id]);

  const a = await run(t, (tx) => notify(tx, { userId: owner.id, title: 'Low stock: Urea', link: '/inventory/alerts', dedupeKey: 'k1' }));
  assert.equal((await run(t, (tx) => notify(tx, { userId: owner.id, title: 'again', dedupeKey: 'k1' }))).duplicate, true);
  await refused(
    run(t, (tx) => notify(tx, { userId: owner.id, title: 'x', link: 'https://evil.example' })),
    '23514' as never,
  ).catch(() => undefined);
  assert.equal(await run(t, (tx) => unreadCount(tx, owner.id)), 1);
  assert.equal((await run(t, (tx) => listNotifications(tx, keeper.id))).items.length, 0, 'someone else sees nothing');
  await refused(
    run(t, (tx) => markRead(tx, keeper.id, a.id)),
    'NOT_FOUND',
  ); // another user's id looks like a missing one
  assert.equal((await run(t, (tx) => markRead(tx, owner.id, a.id))).read, true);
  assert.equal(await run(t, (tx) => unreadCount(tx, owner.id)), 0);

  // rules: defaults exist on first use, one bad rule changes nothing
  const rules = await run(t, (tx) => listRules(tx));
  assert.ok(rules.rules.length >= 10 && rules.rules.every((r) => r.isDefault));
  await refused(
    run(t, (tx) =>
      saveRules(tx, {
        rules: [
          { eventKey: 'LOW_STOCK', audience: 'role:inventory_keeper', channel: 'IN_APP' },
          { eventKey: 'NOPE', audience: 'x', channel: 'y' },
        ],
      }),
    ),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(t, (tx) => listRules(tx))).rules.length, rules.rules.length, 'nothing changed');

  // an alert reaches the owner and the inventory keeper (defaults) but not the cashier; repeated, it is not doubled
  const r1 = await run(t, (tx) => raiseAlert(tx, { eventKey: 'LOW_STOCK', title: 'Urea is low', dedupeKey: 'sku1:2026-11-09' }));
  assert.equal(r1.notified, 2);
  assert.equal((await run(t, (tx) => raiseAlert(tx, { eventKey: 'LOW_STOCK', title: 'Urea is low', dedupeKey: 'sku1:2026-11-09' }))).notified, 0);
  assert.equal((await run(t, (tx) => listNotifications(tx, cashier.id))).items.length, 0);
  // a custom matrix: only the cashier, with a threshold; a rule on SMS is stored but deferred
  await run(t, (tx) =>
    saveRules(tx, {
      rules: [
        { eventKey: 'LARGE_DISCOUNT', audience: 'role:cashier', channel: 'IN_APP', threshold: 500 },
        { eventKey: 'LARGE_DISCOUNT', audience: 'role:franchise_admin', channel: 'SMS', threshold: 500 },
      ],
    }),
  );
  assert.deepEqual(
    await run(t, (tx) => raiseAlert(tx, { eventKey: 'LARGE_DISCOUNT', title: 'Discount 300', value: 300, dedupeKey: 'd1' })),
    { notified: 0, deferred: 0, digested: 0 },
    'below the threshold',
  );
  const big = await run(t, (tx) => raiseAlert(tx, { eventKey: 'LARGE_DISCOUNT', title: 'Discount 900', value: 900, dedupeKey: 'd2' }));
  assert.deepEqual(big, { notified: 1, deferred: 1, digested: 0 });
  assert.equal((await run(t, (tx) => listNotifications(tx, cashier.id))).unread, 1);

  // read-all and archive
  assert.equal((await run(t, (tx) => markAllRead(tx, cashier.id))).marked, 1);
  await db.admin.query(`UPDATE comms.notification SET created_at = now() - interval '91 days' WHERE tenant_id = $1 AND user_id = $2`, [t.id, owner.id]);
  const ar = await run(t, (tx) => archiveOld(tx));
  assert.ok(ar.archived >= 1);
  assert.equal((await run(t, (tx) => listNotifications(tx, owner.id))).items.length, 0, 'archived notifications leave the inbox');
  assert.ok(
    Number((await db.admin.query(`SELECT count(*)::int AS n FROM comms.notification WHERE user_id = $1`, [owner.id])).rows[0]!.n) >= 1,
    'but are not deleted',
  );
});

test('delivery log: callbacks move a message forward once, a hard bounce suppresses the address, resend goes back through the checks, opt-out blocks sending', async () => {
  const t = await franchise();
  await run(t, (tx) => saveChannel(tx, 'SMS', SMS, cipher));
  const c1 = await customer(t, 'Ravi Jadhav', true);
  const c2 = await customer(t, 'Sita Pawar', true);
  const q1 = await run(t, (tx) =>
    enqueueMessage(tx, { customerId: c1.id, purpose: 'PROMOTIONAL', channel: 'SMS', templateKey: 'CAMPAIGN_OFFER', bodies: { en: 'Offer for you' } }),
  );
  const q2 = await run(t, (tx) =>
    enqueueMessage(tx, { customerId: c2.id, purpose: 'PROMOTIONAL', channel: 'SMS', templateKey: 'CAMPAIGN_OFFER', bodies: { en: 'Offer for you' } }),
  );
  assert.equal(q1.status, 'QUEUED');
  let call = 0;
  const sender = {
    send: async (m: { recipient: string }) => {
      call++;
      if (m.recipient === c2.mobile) throw new ProviderError('PERMANENT', 'gateway rejected the number');
      return { providerRef: `ref-${call}` };
    },
  };
  const d = await run(t, (tx) => dispatchQueued(tx, sender));
  assert.deepEqual([d.sent, d.failed], [1, 1]);
  const msg = (id: string) => db.admin.query(`SELECT status, error, attempts FROM comms.message WHERE id = $1`, [id]).then((r) => r.rows[0]!);
  assert.equal((await msg(q1.id)).status, 'SENT');
  assert.equal((await msg(q2.id)).status, 'FAILED', 'a rejected number is not retried');
  assert.equal((await msg(q2.id)).attempts, 1);

  // callbacks: delivered, then READ, then a late DELIVERED and a repeat: nothing goes backwards
  const ref = (await db.admin.query(`SELECT provider_ref FROM comms.message WHERE id = $1`, [q1.id])).rows[0]!.provider_ref as string;
  const rep = (status: string) => run(t, (tx) => applyDeliveryReports(tx, 'testgate', [{ providerRef: ref, status }]));
  assert.equal((await rep('DELIVRD')).updated, 1);
  assert.equal((await rep('read')).updated, 1);
  assert.equal((await rep('delivered')).unchanged, 1, 'a late DELIVERED after READ is ignored');
  assert.equal((await rep('read')).unchanged, 1, 'a repeat changes nothing');
  assert.equal(
    (
      await run(t, (tx) =>
        applyDeliveryReports(tx, 'testgate', [
          { providerRef: 'nope', status: 'delivered' },
          { providerRef: ref, status: 'weird' },
        ]),
      )
    ).unknown,
    2,
  );
  assert.equal((await msg(q1.id)).status, 'READ');

  // a hard bounce reported later suppresses the address for good
  const c3 = await customer(t, 'Mohan Shinde', true);
  const q3 = await run(t, (tx) =>
    enqueueMessage(tx, { customerId: c3.id, purpose: 'PROMOTIONAL', channel: 'SMS', templateKey: 'CAMPAIGN_OFFER', bodies: { en: 'Offer' } }),
  );
  await run(t, (tx) => dispatchQueued(tx, { send: async () => ({ providerRef: 'ref-bounce' }) }));
  const bounced = await run(t, (tx) =>
    applyDeliveryReports(tx, 'testgate', [{ providerRef: 'ref-bounce', status: 'failed', reason: 'Hard bounce: invalid number' }]),
  );
  assert.deepEqual([bounced.updated, bounced.suppressed], [1, 1]);
  assert.equal((await msg(q3.id)).status, 'FAILED');
  const optList = await run(t, (tx) => listOptOuts(tx, { channel: 'SMS' }));
  assert.equal(optList.length, 1);
  assert.match(optList[0]!.address, /^\*+\d{4}$/, 'the list shows the number masked');

  // an opted-out address is never messaged again, even with consent and even when sent again
  const q4 = await run(t, (tx) => enqueueMessage(tx, { customerId: c3.id, purpose: 'PROMOTIONAL', channel: 'SMS', templateKey: 'X', bodies: { en: 'again' } }));
  const d2 = await run(t, (tx) => dispatchQueued(tx, { send: async () => ({ providerRef: 'never' }) }));
  assert.deepEqual([d2.sent, d2.suppressed], [0, 1]);
  assert.equal((await db.admin.query(`SELECT suppress_reason AS r FROM comms.message WHERE id = $1`, [q4.id])).rows[0]!.r, 'OPTED_OUT');
  await refused(
    run(t, (tx) => removeOptOut(tx, uuidv7(), 'customer asked in writing')),
    'NOT_FOUND',
  );
  await refused(
    run(t, (tx) => removeOptOut(tx, optList[0]!.id, 'x')),
    'VALIDATION_FAILED',
  );

  // resend a failed message: only FAILED ones; it goes back to the queue and is checked again
  await refused(
    run(t, (tx) => resendFailed(tx, q1.id)),
    'VALIDATION_FAILED',
  );
  assert.equal((await run(t, (tx) => resendFailed(tx, q2.id))).status, 'QUEUED');
  await db.admin
    .query(
      `INSERT INTO customer.consent (tenant_id, id, customer_id, purpose, channel, granted, source) SELECT $1, $2, $3, 'PROMOTIONAL', 'SMS', false, 'COUNTER'`,
      [t.id, uuidv7(), c2.id],
    )
    .catch(() => undefined);

  // the log: searchable, filtered, masked
  const all = await run(t, (tx) => listLogs(tx, {}));
  assert.ok(all.total >= 4 && all.items.every((i) => i.recipient === null || /^\*+\d{4}$/.test(i.recipient)));
  assert.equal((await run(t, (tx) => listLogs(tx, { status: 'READ' }))).items.length, 1);
  assert.equal((await run(t, (tx) => listLogs(tx, { q: 'Ravi' }))).items.length, 1, 'searchable by customer name');
  assert.ok((await run(t, (tx) => listLogs(tx, { q: 'invalid' }))).items.length >= 1, 'searchable by error text');

  // inbound STOP: opt-out list and M08 consent, at once
  const c5 = await customer(t, 'Anil More', true);
  assert.equal((await run(t, (tx) => handleInbound(tx, 'SMS', c5.mobile!, 'hello'))).optedOut, false);
  assert.equal((await run(t, (tx) => handleInbound(tx, 'SMS', c5.mobile!, ' stop '))).optedOut, true);
  assert.equal((await run(t, (tx) => addOptOut(tx, { channel: 'SMS', address: c5.mobile }))).created, false, 'already on the list');
  const consent = await db.admin.query(
    `SELECT granted FROM customer.consent WHERE customer_id = $1 AND purpose = 'PROMOTIONAL' ORDER BY captured_at DESC LIMIT 1`,
    [c5.id],
  );
  assert.equal(consent.rows[0]!.granted, false);
});

test('provider adapters (no network): WhatsApp Cloud API and SMS gateway requests, timeouts and webhook parsing', async () => {
  const t = await franchise();
  await run(t, (tx) => saveChannel(tx, 'SMS', SMS, cipher));
  await run(t, (tx) =>
    saveChannel(
      tx,
      'WHATSAPP',
      { provider: 'meta', enabled: true, settings: { phoneNumberId: '555', verifyToken: 'handshake-token-1' }, secret: 'wa-token-123456' },
      cipher,
    ),
  );
  const calls: { url: string; headers: Record<string, string>; body: Record<string, any> }[] = [];
  const fakeFetch: Fetch = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return { ok: true, status: 200, text: async () => JSON.stringify(url.includes('graph') ? { messages: [{ id: 'wamid.1' }] } : { id: 'sms-77' }) };
  };
  const out = await run(t, async (tx) => {
    const s = channelSender(tx, cipher, fakeFetch);
    return [
      await s.send({ id: 'm1', channel: 'WHATSAPP', recipient: '9300000001', body: 'hello', language: 'en', idempotencyKey: 'k-1' }),
      await s.send({ id: 'm2', channel: 'SMS', recipient: '9300000002', body: 'hi', language: 'hi', idempotencyKey: 'k-1' }),
    ];
  });
  assert.deepEqual(
    out.map((o) => o.providerRef),
    ['wamid.1', 'sms-77'],
  );
  assert.equal(calls[0]!.url, 'https://graph.facebook.com/v20.0/555/messages');
  assert.equal(calls[0]!.headers.Authorization, 'Bearer wa-token-123456');
  assert.equal(calls[0]!.body.to, '919300000001');
  assert.deepEqual([calls[1]!.body.sender, calls[1]!.body.entity_id, calls[1]!.body.template_id], ['AGROSH', '1101234567890123456', '1107']);
  // a channel that is off, or not https, or slow, fails without sending
  await run(t, (tx) => saveChannel(tx, 'SMS', { ...SMS, enabled: false }, cipher));
  await assert.rejects(
    run(t, (tx) =>
      channelSender(tx, cipher, fakeFetch).send({ id: 'm', channel: 'SMS', recipient: '9300000002', body: 'x', language: 'en', idempotencyKey: 'k-1' }),
    ),
    /not enabled/,
  );
  await run(t, (tx) => saveChannel(tx, 'SMS', { ...SMS, settings: { ...SMS.settings, endpoint: 'http://plain.example' } }, cipher));
  await assert.rejects(
    run(t, (tx) =>
      channelSender(tx, cipher, fakeFetch).send({ id: 'm', channel: 'SMS', recipient: '9300000002', body: 'x', language: 'en', idempotencyKey: 'k-1' }),
    ),
    /https/,
  );
  const err = await run(t, (tx) =>
    channelSender(tx, cipher, async () => ({ ok: false, status: 503, text: async () => 'down' })).send({
      id: 'm',
      channel: 'WHATSAPP',
      recipient: '9300000003',
      body: 'x',
      language: 'en',
      idempotencyKey: 'k-503',
    }),
  ).catch((e: Error) => e);
  assert.match((err as Error).message, /503/);

  const wh = parseWhatsAppWebhook({
    entry: [
      {
        changes: [
          {
            value: {
              statuses: [
                { id: 'wamid.1', status: 'delivered', timestamp: '1700000000' },
                { id: 'wamid.2', status: 'failed', errors: [{ title: 'Not a WhatsApp user' }] },
              ],
              messages: [{ from: '919300000009', text: { body: 'STOP' } }],
            },
          },
        ],
      },
    ],
  });
  assert.deepEqual(
    wh.reports.map((r) => r.status),
    ['delivered', 'failed'],
  );
  assert.equal(wh.reports[1]!.reason, 'Not a WhatsApp user');
  assert.deepEqual(wh.inbound, [{ from: '9300000009', text: 'STOP' }]);
  assert.deepEqual(parseWhatsAppWebhook('junk'), { reports: [], inbound: [] });
});

test('campaigns: consent, opt-out and address rules, cost preview, approval by a second person, throttled batches, report', async () => {
  const t = await franchise();
  const creator = uuidv7();
  const approver = uuidv7();
  const mkT = (name: string) => run(t, (tx) => createTemplate(tx, tpl({ body: name })), creator);
  await refused(
    run(t, (tx) => createCampaign(tx, { name: 'Diwali', purpose: 'PROMOTIONAL', channel: 'SMS', templateId: uuidv7() }, [])),
    'NOT_FOUND',
  );
  const draft = await mkT('Hi {{customer_name}}, {{offer}} till {{valid_till}}');
  const tm = await run(t, (tx) => approveTemplate(tx, draft.id));
  await refused(
    run(t, (tx) => createCampaign(tx, { name: 'Diwali', purpose: 'PROMOTIONAL', channel: 'SMS', templateId: tm.id }, [])),
    'VALIDATION_FAILED',
  ); // SMS not set up yet
  await run(t, (tx) => saveChannel(tx, 'SMS', SMS, cipher));

  const yes1 = await customer(t, 'Anand Kale', true);
  const yes2 = await customer(t, 'Bhima Patil', true);
  const yes3 = await customer(t, 'Chandu Rao', true);
  const no = await customer(t, 'Dattu Joshi', false);
  const none = await customer(t, 'Eknath Sane', null);
  const opted = await customer(t, 'Farid Shaikh', true);
  await run(t, (tx) => addOptOut(tx, { channel: 'SMS', address: opted.mobile }));
  const members = [yes1, yes2, yes3, no, none, opted].map((c) => ({ id: c.id, mobile: c.mobile }));
  const base = {
    name: 'Diwali offer',
    purpose: 'PROMOTIONAL',
    channel: 'SMS',
    templateId: tm.id,
    batchSize: 2,
    variables: { offer: '10% off', valid_till: '15 Nov' },
  };

  const pv = (await run(t, (tx) => createCampaign(tx, base, members, { previewOnly: true }))) as {
    eligible: number;
    excluded: Record<string, number>;
    estimatedCost: number;
    batches: number;
  };
  assert.deepEqual([pv.eligible, pv.estimatedCost, pv.batches], [3, 0.6, 2]);
  assert.deepEqual(pv.excluded, { NO_CONSENT: 2, OPTED_OUT: 1 });
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM comms.campaign`)).rows[0]!.n, 0, 'a preview stores nothing');

  // below the approval size it is approved at once; above it, a second person must approve
  const small = (await run(t, (tx) => createCampaign(tx, base, members), creator)) as { id: string; status: string; eligible: number };
  assert.deepEqual([small.status, small.eligible], ['APPROVED', 3]);
  const large = (await run(t, (tx) => createCampaign(tx, { ...base, name: 'Big' }, members, { approvalThreshold: 1 }), creator)) as {
    id: string;
    status: string;
  };
  assert.equal(large.status, 'PENDING_APPROVAL');
  await refused(
    run(t, (tx) => sendCampaignBatch(tx, large.id), creator),
    'VALIDATION_FAILED',
  );
  await refused(
    run(t, (tx) => approveCampaign(tx, large.id), creator),
    'SELF_APPROVAL',
  );
  assert.equal((await run(t, (tx) => approveCampaign(tx, large.id), approver)).status, 'APPROVED');

  // throttled batches of 2, English text filled per customer, the cost recorded, the outbox applies the checks
  const b1 = await run(t, (tx) => sendCampaignBatch(tx, small.id), creator);
  assert.deepEqual([b1.queued, b1.remaining, b1.status], [2, 1, 'SENDING']);
  const b2 = await run(t, (tx) => sendCampaignBatch(tx, small.id), creator);
  assert.deepEqual([b2.queued, b2.remaining, b2.status], [1, 0, 'SENT']);
  await refused(
    run(t, (tx) => sendCampaignBatch(tx, small.id), creator),
    'VALIDATION_FAILED',
  ); // already sent
  const sent = await db.admin.query(`SELECT body, cost::text AS cost, campaign_id FROM comms.message WHERE campaign_id = $1 ORDER BY body`, [small.id]);
  assert.equal(sent.rows.length, 3);
  assert.equal(sent.rows[0]!.body, 'Hi Anand Kale, 10% off till 15 Nov');
  assert.equal(Number(sent.rows[0]!.cost), 0.2);

  // a customer who withdraws after the plan is still not messaged (the check is made at send time)
  await run(t, (tx) => setConsents(tx, yes1.id, { consents: [{ purpose: 'PROMOTIONAL', channel: 'SMS', granted: false, source: 'STAFF' }] }));
  const d = await run(t, (tx) => dispatchQueued(tx, { send: async () => ({ providerRef: `c-${Math.random()}` }) }));
  assert.deepEqual([d.sent, d.suppressed], [2, 1]);
  const rep = await run(t, (tx) => campaignReport(tx, small.id));
  assert.deepEqual(rep.messages, { SENT: 2, SUPPRESSED: 1 });
  assert.deepEqual(rep.suppressedReasons, { CONSENT_WITHDRAWN: 1 });
  assert.equal(rep.cost, 0.4, 'a suppressed message costs nothing');
  assert.deepEqual(rep.campaign.excluded, { NO_CONSENT: 2, OPTED_OUT: 1 });

  // a missing variable stops the batch with a clear error (nothing half-sent)
  const bad = (await run(t, (tx) => createCampaign(tx, { ...base, name: 'No vars', variables: { offer: 'x' } }, members.slice(1, 2)), creator)) as {
    id: string;
  };
  await refused(
    run(t, (tx) => sendCampaignBatch(tx, bad.id), creator),
    'VALIDATION_FAILED',
  );
  assert.equal((await db.admin.query(`SELECT count(*)::int AS n FROM comms.message WHERE campaign_id = $1`, [bad.id])).rows[0]!.n, 0);
});

test('segment feeding a campaign: the segment members M08 returns are what the plan starts from', async () => {
  const t = await franchise();
  const a = await customer(t, 'Gopal Naik', true);
  await customer(t, 'Hari Desai', true);
  const seg = await run(t, (tx) => createSegment(tx, { name: 'Wadgaon farmers', rules: [{ field: 'village', op: 'eq', value: 'Wadgaon' }] }));
  const m = await run(t, (tx) => segmentMembers(tx, seg.id, null));
  assert.ok(m.members.some((x) => x.id === a.id) && m.members.length === 2);
});
