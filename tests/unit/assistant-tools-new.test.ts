import { test } from 'node:test';
import assert from 'node:assert/strict';
import { screenReply, prepareConversation } from '../../apps/api/src/assistant-harden.ts';
import { assistantToolPolicy } from '../../modules/ai/src/domain/assistant-guard.ts';
import { TOOLS } from '../../apps/api/src/assistant-core.ts';

// the browser module needs a `location` at import time only (config.js); nothing here touches the network
(globalThis as any).location ??= {
  origin: 'http://localhost',
  href: 'http://localhost/',
  search: '',
  hash: '',
  hostname: 'localhost',
  pathname: '/',
  protocol: 'http:',
};
// @ts-expect-error plain-JS module without declarations
const tools: any = await import('../../apps/web/src/assistant-tools.js');
const ID = '0190aaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

const call = (name: string, input: unknown) => [{ type: 'tool_use', id: 'tu1', name, input }];
const screen = (userText: string, name: string, input: unknown) => {
  // the customer was found by a lookup earlier in the conversation (the only other source of a customer id besides the person's own words)
  const conv = [
    { role: 'user' as const, content: userText },
    { role: 'assistant' as const, content: [{ type: 'tool_use', id: 'look', name: 'get', input: { path: '/customers?q=Ramesh' } }] },
    { role: 'user' as const, content: [{ type: 'tool_result', tool_use_id: 'look', content: JSON.stringify({ items: [{ id: ID, name: 'Ramesh' }] }) }] },
  ];
  return screenReply(call(name, input) as any, conv, prepareConversation(conv, 'en'));
};

test('policy: both tools are T2 commands that need approval and exist in TOOLS', () => {
  for (const n of ['create_reminder', 'draft_customer_message']) {
    assert.deepEqual(assistantToolPolicy(n), { tier: 'T2', kind: 'COMMAND', needsApproval: true });
    assert.ok(TOOLS.some((t) => t.name === n));
  }
});

test('screenReply keeps the tools when the person asked and removes them otherwise', () => {
  const rem = { title: 'Call Ramesh about dues', customerId: ID, dueDate: '2030-01-01' };
  const msg = { customerId: ID, channel: 'SMS', text: 'Hello' };
  const kept = screen('Remind me to call Ramesh about dues on Friday', 'create_reminder', rem);
  assert.equal(kept.blocked.length, 0);
  assert.deepEqual(
    kept.toolPolicy.map((p) => [p.name, p.tier, p.needsApproval]),
    [['create_reminder', 'T2', true]],
  );
  const kept2 = screen('Draft a message to Ramesh about his dues', 'draft_customer_message', msg);
  assert.equal(kept2.blocked.length, 0);
  assert.equal(kept2.toolPolicy[0]?.needsApproval, true);
  const kept3 = screen('रमेश को याद दिला देना', 'create_reminder', rem);
  assert.equal(kept3.blocked.length, 0);

  for (const text of ['How much stock of urea is left?', 'show me Ramesh dues', 'hello']) {
    for (const [n, i] of [
      ['create_reminder', rem],
      ['draft_customer_message', msg],
    ] as const) {
      const r = screen(text, n, i);
      assert.equal(r.toolPolicy.length, 0, `${n} kept for "${text}"`);
      assert.equal(r.blocked[0]?.why, 'no clear action request from the person');
    }
  }
});

test('checkReminder validates title, customer, date window and note', () => {
  const now = new Date(2026, 10, 16);
  const ok = { title: 'Call Ramesh', customerId: ID, dueDate: '2026-11-20' };
  assert.deepEqual(tools.checkReminder(ok, now).value, { title: 'Call Ramesh', customerId: ID, dueDate: '2026-11-20', note: '' });
  assert.ok(tools.checkReminder({ ...ok, dueDate: '2026-11-16' }, now).value, 'today is allowed');
  const bad = (o: object, re: RegExp) => assert.match(tools.checkReminder({ ...ok, ...o }, now).error ?? '', re);
  bad({ title: '' }, /title/);
  bad({ title: 'x'.repeat(121) }, /120/);
  bad({ customerId: 'ramesh' }, /customer/);
  bad({ dueDate: '2026-11-15' }, /past/);
  bad({ dueDate: '2027-12-01' }, /one year/);
  bad({ dueDate: '2026-02-30' }, /YYYY-MM-DD/);
  bad({ dueDate: 'friday' }, /YYYY-MM-DD/);
  bad({ note: 'n'.repeat(301) }, /300/);
  assert.ok(tools.checkReminder({ ...ok, dueDate: '2027-11-16', note: 'n'.repeat(300) }, now).value, 'exactly one year ahead and a 300 note are allowed');
});

test('checkDraft validates customer, channel and text, and defaults the purpose', () => {
  const ok = { customerId: ID, channel: 'WHATSAPP', text: 'Namaste' };
  assert.deepEqual(tools.checkDraft(ok).value, { customerId: ID, channel: 'WHATSAPP', body: 'Namaste', purpose: 'PROMOTIONAL' });
  assert.equal(tools.checkDraft({ ...ok, purpose: 'TRANSACTIONAL' }).value.purpose, 'TRANSACTIONAL');
  const bad = (o: object, re: RegExp) => assert.match(tools.checkDraft({ ...ok, ...o }).error ?? '', re);
  bad({ customerId: 'x' }, /customer/);
  bad({ channel: 'EMAIL' }, /WHATSAPP or SMS/);
  bad({ text: '  ' }, /empty/);
  bad({ text: 'a'.repeat(501) }, /500/);
  bad({ purpose: 'SPAM' }, /purpose/);
  assert.ok(tools.checkDraft({ ...ok, text: 'a'.repeat(500) }).value);
});

test('handlers refuse before any network call: missing permission, then bad input', async () => {
  const confirm = async () => assert.fail('must not ask for confirmation');
  const none = tools.makeTools({ perms: [] }, confirm);
  assert.match(await none.create_reminder({ title: 'x', customerId: ID, dueDate: '2030-01-01' }), /^Refused/);
  assert.match(await none.draft_customer_message({ customerId: ID, channel: 'SMS', text: 'hi' }), /^Refused/);
  const some = tools.makeTools({ perms: ['customer.interaction', 'crm.greeting.manage'] }, confirm);
  assert.match(await some.create_reminder({ title: '', customerId: ID, dueDate: '2030-01-01' }), /^Not done/);
  assert.match(await some.create_reminder({ title: 'x', customerId: ID, dueDate: '2001-01-01' }), /past/);
  assert.match(await some.draft_customer_message({ customerId: ID, channel: 'EMAIL', text: 'hi' }), /^Not done/);
});

test('handlers accept an injected api and never touch the real one when it is given', async () => {
  const seen: string[] = [];
  const api = async (m: string, p: string) => {
    seen.push(`${m} ${p}`);
    if (m === 'GET') return { id: ID, name: 'Ramesh' };
    return { id: 'p1' };
  };
  const t = tools.makeTools({ perms: ['customer.interaction'] }, async () => false, { api });
  assert.match(await t.create_reminder({ title: 'x', customerId: ID, dueDate: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10) }), /said no/);
  assert.deepEqual(seen, [`GET /customers/${ID}`, 'POST /assistant/proposals', 'POST /assistant/proposals/p1/decision']);
});
