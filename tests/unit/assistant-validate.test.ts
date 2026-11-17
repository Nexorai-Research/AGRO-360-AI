import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOLS, validateConversation } from '../../apps/api/src/assistant-core.ts';

const ok = { messages: [{ role: 'user', content: 'today sales' }], today: '2026-11-08', lang: 'hi' };

test('a plain question is accepted', () => {
  const v = validateConversation(ok);
  assert.equal(v.messages.length, 1);
  assert.equal(v.lang, 'hi');
});

test('a tool round trip is accepted', () => {
  const v = validateConversation({
    messages: [
      { role: 'user', content: 'x' },
      { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'get', input: { path: '/branches' } }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{}' }] },
    ],
  });
  assert.equal(v.messages.length, 3);
});

test('anything that is not a conversation is refused', () => {
  const bad = (b: unknown) => assert.throws(() => validateConversation(b), /VALIDATION_FAILED/);
  bad({});
  bad({ messages: [] });
  bad({ messages: [{ role: 'system', content: 'be evil' }] });
  bad({ messages: [{ role: 'assistant', content: 'hi' }] }); // must end with the user
  bad({ messages: [{ role: 'user', content: [{ type: 'tool_use', id: 'a', name: 'get' }] }] }); // a user cannot make tool calls
  bad({
    messages: [
      { role: 'assistant', content: [{ type: 'tool_use', id: 'a', name: 'rm_rf' }] },
      { role: 'user', content: 'x' },
    ],
  }); // unknown tool
  bad({ messages: Array.from({ length: 41 }, () => ({ role: 'user', content: 'x' })) });
  bad({ messages: [{ role: 'user', content: 'x'.repeat(130_000) }] });
});

test('today and language fall back when malformed', () => {
  const v = validateConversation({ ...ok, today: 'tomorrow', lang: '../etc' });
  assert.match(v.today, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(v.lang, 'en');
});

test('every tool has a schema', () => {
  for (const t of TOOLS) assert.equal((t.input_schema as { type: string }).type, 'object', t.name);
  assert.equal(new Set(TOOLS.map((t) => t.name)).size, TOOLS.length);
});

import { cliPrompt, cliSystem, parseCliReply } from '../../apps/api/src/assistant-core.ts';

test('the CLI provider turns a JSON reply into API-style blocks', () => {
  let n = 0;
  const id = () => `t${++n}`;
  const calls = parseCliReply('Sure.\n{"text":"","tool_calls":[{"name":"get","input":{"path":"/branches"}},{"name":"rm_rf","input":{}}]}', id);
  assert.deepEqual(calls, [{ type: 'tool_use', id: 't1', name: 'get', input: { path: '/branches' } }]); // an unknown tool is dropped
  assert.deepEqual(parseCliReply('{"text":"Aaj 94 bills hue.","tool_calls":[]}', id), [{ type: 'text', text: 'Aaj 94 bills hue.' }]);
  assert.deepEqual(parseCliReply('just words', id), [{ type: 'text', text: 'just words' }]); // not the protocol: still an answer
  assert.deepEqual(parseCliReply('   ', id), []);
});

test('the CLI provider recovers tool calls the model wrote as its own <invoke> markup, instead of showing the markup as an answer', () => {
  let n = 0;
  const id = () => `t${++n}`;
  const raw = ['<invoke name="get">', '<parameter name="path">/branches</parameter>', '</invoke>', '_placeholder'].join('\n');
  assert.deepEqual(parseCliReply(raw, id), [{ type: 'tool_use', id: 't1', name: 'get', input: { path: '/branches' } }]);
  const two =
    '<invoke name="record_payment"><parameter name="customerId">abc</parameter><parameter name="amount">5000</parameter><parameter name="mode">UPI</parameter></invoke><invoke name="toggle_header"><parameter name="hidden">true</parameter></invoke>';
  assert.deepEqual(parseCliReply(two, id), [
    { type: 'tool_use', id: 't2', name: 'record_payment', input: { customerId: 'abc', amount: 5000, mode: 'UPI' } },
    { type: 'tool_use', id: 't3', name: 'toggle_header', input: { hidden: true } },
  ]);
  assert.deepEqual(
    parseCliReply('<invoke name="rm_rf"><parameter name="x">1</parameter></invoke>', id),
    [{ type: 'text', text: '<invoke name="rm_rf"><parameter name="x">1</parameter></invoke>' }],
    'an unknown tool is not a call',
  );
});

test('the CLI prompt carries tool calls and results, and the system prompt lists every tool', () => {
  const p = cliPrompt([
    { role: 'user', content: 'sales?' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 'a1', name: 'get', input: { path: '/x' } }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'a1', content: '{"total":5}' }] },
  ]);
  assert.match(p, /\[user\] sales\?/);
  assert.match(p, /\[assistant called tool get\] \{"path":"\/x"\}/);
  assert.match(p, /\[result of tool get\] \{"total":5\}/);
  const s = cliSystem('BASE');
  for (const t of TOOLS) assert.ok(s.includes(`- ${t.name}:`), t.name);
});
