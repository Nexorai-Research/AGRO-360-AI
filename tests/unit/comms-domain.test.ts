import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RULES, groupDigest, passesThreshold, planCampaign, validateRule } from '../../modules/comms/src/domain/alerts.ts';
import { signBody, validateChannel, verifySignature, webhookChallenge } from '../../modules/comms/src/domain/channels.ts';
import {
  MAX_ATTEMPTS,
  advance,
  isHardBounce,
  isTransientError,
  maskRecipient,
  retryDelayMinutes,
  statusFromProvider,
} from '../../modules/comms/src/domain/delivery-status.ts';
import { EVENT_SCHEMAS, pickTemplate, renderTemplate, sendBlock, validateTemplate, variablesIn } from '../../modules/comms/src/domain/templates.ts';
import type { StoredTemplate } from '../../modules/comms/src/domain/templates.ts';

const tpl = (o: Partial<StoredTemplate>): StoredTemplate => ({
  id: 'x',
  eventKey: 'PAYMENT_DUE',
  channel: 'SMS',
  language: 'en',
  version: 1,
  status: 'APPROVED',
  providerStatus: 'NOT_REQUIRED',
  body: 'b',
  subject: null,
  ...o,
});

test('templates: a valid template passes; unknown variable, long body, missing e-mail subject and unclosed braces are reported', () => {
  const ok = { eventKey: 'PAYMENT_DUE', channel: 'SMS', language: 'hi', body: 'नमस्ते {{customer_name}}, {{amount}} due {{due_date}}' };
  assert.deepEqual(validateTemplate(ok), []);
  assert.ok(
    validateTemplate({ ...ok, body: 'hi {{customer_name}} {{secret_thing}}' }).some(
      (e) => e.message.includes('unknown variable') && e.message.includes('secret_thing'),
    ),
  );
  assert.ok(validateTemplate({ ...ok, body: 'x'.repeat(481) }).some((e) => e.message.includes('too long')));
  assert.ok(validateTemplate({ ...ok, channel: 'EMAIL' }).some((e) => e.field === 'subject'));
  assert.ok(validateTemplate({ ...ok, subject: 'not for sms' }).some((e) => e.field === 'subject'));
  assert.ok(validateTemplate({ ...ok, body: 'hello {{customer_name' }).some((e) => e.message.includes('unclosed')));
  assert.ok(validateTemplate({ ...ok, eventKey: 'NOPE' }).some((e) => e.field === 'eventKey'));
  assert.ok(validateTemplate({ ...ok, language: 'fr' }).some((e) => e.field === 'language'));
  assert.ok(Object.keys(EVENT_SCHEMAS).length >= 12);
  assert.deepEqual(variablesIn('a {{ x }} b {{y_1}} {{x}}'), ['x', 'y_1']);
});
test('templates: render fills values, refuses a hole, and escapes HTML', () => {
  assert.equal(renderTemplate('Hi {{customer_name}}, pay {{amount}}', { customer_name: 'Ravi', amount: 250 }), 'Hi Ravi, pay 250');
  assert.throws(() => renderTemplate('Hi {{customer_name}} {{amount}}', { customer_name: 'Ravi' }), /missing value for: amount/);
  assert.throws(() => renderTemplate('Hi {{customer_name}}', { customer_name: '' }), RangeError);
  assert.equal(renderTemplate('<p>{{customer_name}}</p>', { customer_name: '<script>x</script>' }, 'html'), '<p>&lt;script&gt;x&lt;/script&gt;</p>');
  assert.equal(renderTemplate('{{customer_name}}', { customer_name: '<b>' }, 'text'), '<b>');
});
test('templates: newest approved version wins; a missing language falls back to English; drafts are never used', () => {
  const all = [
    tpl({ id: 'a', version: 1 }),
    tpl({ id: 'b', version: 2 }),
    tpl({ id: 'c', version: 3, status: 'DRAFT' }),
    tpl({ id: 'd', language: 'hi', status: 'DRAFT' }),
  ];
  assert.equal(pickTemplate(all, 'PAYMENT_DUE', 'SMS', 'en')?.id, 'b');
  assert.equal(pickTemplate(all, 'PAYMENT_DUE', 'SMS', 'hi')?.id, 'b', 'Hindi only has a draft, so English is used');
  assert.equal(pickTemplate(all, 'PAYMENT_DUE', 'EMAIL', 'en'), null);
  assert.equal(pickTemplate([], 'PAYMENT_DUE', 'SMS', 'mr'), null);
});
test('templates: WhatsApp needs the provider approval too', () => {
  assert.equal(sendBlock({ status: 'APPROVED', channel: 'SMS', providerStatus: 'NOT_REQUIRED' }), null);
  assert.match(sendBlock({ status: 'DRAFT', channel: 'SMS', providerStatus: 'NOT_REQUIRED' })!, /not approved/);
  assert.match(sendBlock({ status: 'APPROVED', channel: 'WHATSAPP', providerStatus: 'PENDING' })!, /provider \(pending\)/);
  assert.equal(sendBlock({ status: 'APPROVED', channel: 'WHATSAPP', providerStatus: 'APPROVED' }), null);
});

test('delivery: callbacks only move forward, repeats change nothing, final states stay', () => {
  assert.equal(advance('QUEUED', 'SENT'), 'SENT');
  assert.equal(advance('SENT', 'DELIVERED'), 'DELIVERED');
  assert.equal(advance('DELIVERED', 'READ'), 'READ');
  assert.equal(advance('READ', 'DELIVERED'), 'READ', 'a late DELIVERED after READ is ignored');
  assert.equal(advance('DELIVERED', 'SENT'), 'DELIVERED');
  assert.equal(advance('DELIVERED', 'FAILED'), 'DELIVERED', 'a failure never undoes a delivery');
  assert.equal(advance('SENT', 'FAILED'), 'FAILED');
  assert.equal(advance('FAILED', 'DELIVERED'), 'DELIVERED', 'a late success after a failed attempt wins');
  assert.equal(advance('SENT', 'SENT'), 'SENT');
  assert.equal(advance('SUPPRESSED', 'SENT'), 'SUPPRESSED');
  assert.equal(advance('BLOCKED', 'DELIVERED'), 'BLOCKED');
});
test('delivery: backoff, transient errors, hard bounces, provider words, masking', () => {
  assert.deepEqual([0, 1, 2].map(retryDelayMinutes), [1, 1, 5]);
  assert.equal(retryDelayMinutes(MAX_ATTEMPTS), null);
  assert.ok(isTransientError('gateway timeout 504'));
  assert.ok(isTransientError('429 rate limit'));
  assert.ok(!isTransientError('invalid number'));
  assert.ok(!isTransientError('template not approved'));
  assert.ok(isHardBounce('Hard bounce: mailbox does not exist'));
  assert.ok(!isHardBounce('mailbox full'));
  assert.equal(statusFromProvider('DELIVRD'), 'DELIVERED');
  assert.equal(statusFromProvider('Read'), 'READ');
  assert.equal(statusFromProvider('weird'), null);
  assert.equal(maskRecipient('9123456789'), '******6789');
  assert.equal(maskRecipient('ravi@example.com'), 'r***@example.com');
  assert.equal(maskRecipient(null), null);
});

test('channels: SMS must be complete before it can be switched on; secrets are not accepted inside settings', () => {
  const sms = {
    provider: 'msg91',
    enabled: true,
    senderId: 'AGROSH',
    entityId: '1101234567890123456',
    settings: { templateIds: { PAYMENT_DUE: '1107' } },
    secret: 'abcdefgh1234',
  };
  assert.deepEqual(validateChannel('SMS', sms).errors, []);
  const off = validateChannel('SMS', { provider: 'msg91', enabled: false });
  assert.deepEqual(off.errors, [], 'a channel that is switched off may be incomplete');
  const bad = validateChannel('SMS', { ...sms, senderId: 'AG', entityId: '12', settings: {} }).errors.map((e) => e.field);
  assert.deepEqual(bad.sort(), ['entityId', 'senderId', 'settings.templateIds']);
  assert.ok(
    validateChannel('WHATSAPP', { provider: 'meta', enabled: true, settings: { phoneNumberId: '1' } }).errors.some((e) => e.field === 'settings.verifyToken'),
  );
  assert.deepEqual(validateChannel('EMAIL', { provider: 'smtp', enabled: true, fromAddress: 'a@b.in', settings: { smtpHost: 'smtp.b.in' } }).errors, []);
  assert.ok(validateChannel('EMAIL', { provider: 'smtp', enabled: true, fromAddress: 'nope', settings: {} }).errors.length >= 2);
  assert.ok(validateChannel('SMS', { provider: 'x', secret: 'abc' }).errors.some((e) => e.field === 'provider' || e.field === 'secret'));
});
test('webhooks: signature check is exact, constant-time and rejects junk; the subscription handshake needs the right token', () => {
  const body = '{"entry":[{"changes":[]}]}';
  const sig = signBody('topsecret', body);
  assert.ok(verifySignature('topsecret', body, sig));
  assert.ok(verifySignature('topsecret', body, sig.slice(7)), 'bare hex is accepted too');
  assert.ok(!verifySignature('topsecret', body + ' ', sig));
  assert.ok(!verifySignature('other', body, sig));
  assert.ok(!verifySignature('topsecret', body, undefined));
  assert.ok(!verifySignature('topsecret', body, 'sha256=zz'));
  assert.ok(!verifySignature('', body, sig));
  assert.equal(webhookChallenge({ mode: 'subscribe', token: 'verify-token-1', challenge: '123' }, 'verify-token-1'), '123');
  assert.equal(webhookChallenge({ mode: 'subscribe', token: 'wrong-token-xx', challenge: '123' }, 'verify-token-1'), null);
  assert.equal(webhookChallenge({ mode: 'other', token: 'verify-token-1', challenge: '123' }, 'verify-token-1'), null);
});

test('alert rules: valid, digest and threshold rules, defaults are all valid', () => {
  const ok = validateRule({ eventKey: 'LOW_STOCK', audience: 'role:branch_manager', channel: 'EMAIL', digest: true });
  assert.ok(ok.rule && ok.errors.length === 0);
  assert.ok(
    validateRule({ eventKey: 'APPROVAL_PENDING', audience: 'role:branch_manager', channel: 'SMS', digest: true }).errors.some((e) => e.field === 'digest'),
  );
  assert.ok(validateRule({ eventKey: 'LOW_STOCK', audience: 'role:x', channel: 'IN_APP', digest: true }).errors.some((e) => e.field === 'digest'));
  assert.ok(validateRule({ eventKey: 'LOW_STOCK', audience: 'role:branch_manager', channel: 'SMS', threshold: 5 }).errors.some((e) => e.field === 'threshold'));
  assert.ok(
    validateRule({ eventKey: 'LARGE_DISCOUNT', audience: 'role:branch_manager', channel: 'SMS', threshold: -1 }).errors.some((e) => e.field === 'threshold'),
  );
  assert.ok(validateRule({ eventKey: 'NOPE', audience: 'everyone', channel: 'PIGEON' }).errors.length === 3);
  for (const d of DEFAULT_RULES) assert.deepEqual(validateRule(d).errors, [], `${d.eventKey} ${d.audience}`);
  assert.equal(passesThreshold({ threshold: null }, undefined), true);
  assert.equal(passesThreshold({ threshold: 100 }, 99), false);
  assert.equal(passesThreshold({ threshold: 100 }, 100), true);
  assert.equal(passesThreshold({ threshold: 100 }, undefined), false);
  assert.deepEqual(
    groupDigest([
      { eventKey: 'LOW_STOCK', title: 'a' },
      { eventKey: 'LOW_STOCK', title: 'b' },
      { eventKey: 'NEAR_EXPIRY', title: 'c' },
    ]),
    [
      { eventKey: 'LOW_STOCK', count: 2, titles: ['a', 'b'] },
      { eventKey: 'NEAR_EXPIRY', count: 1, titles: ['c'] },
    ],
  );
});
test('campaign plan: only consented, addressable, not-opted-out customers; counts, cost and batches', () => {
  const c = (id: string, o: Partial<{ consented: boolean; optedOut: boolean; hasAddress: boolean }> = {}) => ({
    customerId: id,
    consented: true,
    optedOut: false,
    hasAddress: true,
    ...o,
  });
  const p = planCampaign([c('1'), c('2', { consented: false }), c('3', { optedOut: true }), c('4', { hasAddress: false }), c('1'), c('5')], {
    costPerMessage: 0.25,
    approvalThreshold: 1,
    batchSize: 1,
  });
  assert.deepEqual(p.eligible, ['1', '5']);
  assert.deepEqual(p.excluded, { NO_CONSENT: 1, OPTED_OUT: 1, NO_ADDRESS: 1, DUPLICATE: 1 });
  assert.equal(p.estimatedCost, 0.5);
  assert.equal(p.needsApproval, true);
  assert.equal(p.batches, 2);
  assert.deepEqual(planCampaign([], { costPerMessage: 1, approvalThreshold: 10, batchSize: 5 }), {
    eligible: [],
    excluded: {},
    estimatedCost: 0,
    needsApproval: false,
    batches: 0,
  });
});

test('provider endpoints that point inside the network are refused', async () => {
  const { isInternalHost } = await import('../../modules/comms/src/application/providers.ts');
  for (const u of [
    'https://localhost/x',
    'https://127.0.0.1/x',
    'https://169.254.169.254/latest',
    'https://10.0.0.5/x',
    'https://192.168.1.1/x',
    'https://172.20.0.1/x',
    'https://[::1]/x',
    'https://db.internal/x',
  ])
    assert.equal(isInternalHost(u), true, u);
  for (const u of ['https://graph.facebook.com/v20.0', 'https://sms.example.com/send', 'https://172.32.0.1/x']) assert.equal(isInternalHost(u), false, u);
});
