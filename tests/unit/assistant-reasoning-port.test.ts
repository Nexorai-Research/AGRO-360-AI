import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import type { ReasoningPort } from '#ai';
import { createApiReasoning } from '../../apps/api/src/assistant-reasoning.ts';
import { PIECES, SECRET_PROVIDER_TEXT, ask, createScriptedReasoning, startFakeProvider } from '../helpers/reasoning-standin.ts';
import type { SCENARIOS } from '../helpers/reasoning-standin.ts';

// WP-T2a: one conformance suite for the reasoning port, run against the scripted stand-in (no network) and against the real API adapter talking to a fake provider on loopback. Whatever adapter is
// added later (the provider is not chosen yet) must pass the same cases. The cases are the behaviours the assistant already depends on.
let fake: Awaited<ReturnType<typeof startFakeProvider>>;
before(async () => {
  fake = await startFakeProvider();
});
after(async () => {
  await fake.close();
});

const subjects: { name: string; make: (s: (typeof SCENARIOS)[number]) => ReasoningPort }[] = [
  { name: 'scripted stand-in', make: () => createScriptedReasoning() },
  {
    name: 'API adapter',
    // 'unreachable' points the adapter at a port nobody listens on (loopback port 1)
    make: (s) =>
      createApiReasoning({
        provider: 'api',
        apiKey: 'test-key',
        model: 'test-model',
        baseUrl: s === 'unreachable' ? 'http://127.0.0.1:1' : fake.url,
        cliPath: '',
      }),
  },
];
const text = (c: { type: string; text?: unknown }[]): string =>
  c
    .filter((b) => b.type === 'text')
    .map((b) => String(b.text))
    .join('');
const refusal = async (p: Promise<unknown>, message?: RegExp): Promise<DomainError> => {
  try {
    await p;
  } catch (e) {
    assert.ok(e instanceof DomainError, `expected a DomainError, got ${String(e)}`);
    assert.equal(e.code, 'ASSISTANT_UNAVAILABLE');
    assert.equal(e.message.includes('sk-ant-123'), false, 'provider text never leaves the adapter');
    assert.equal(e.message.includes(SECRET_PROVIDER_TEXT), false);
    if (message) assert.match(e.message, message);
    return e;
  }
  throw new assert.AssertionError({ message: 'expected a refusal' });
};

for (const s of subjects) {
  test(`${s.name}: a whole answer has only text and tool calls, never an empty text block`, async () => {
    const plain = await s.make('text').complete(ask('text'));
    assert.deepEqual(plain.content, [{ type: 'text', text: PIECES.join('') }]);
    assert.equal(plain.stopReason, 'end_turn');
    const empty = await s.make('emptyBlock').complete(ask('emptyBlock'));
    assert.equal(
      empty.content.every((b) => b.type !== 'text' || String(b.text).trim() !== ''),
      true,
    );
    const tool = await s.make('toolUse').complete(ask('toolUse'));
    assert.equal(tool.stopReason, 'tool_use');
    assert.deepEqual(tool.content[1], { type: 'tool_use', id: 'toolu_1', name: 'get', input: { path: '/ai/stock/expiry-risk' } });
  });

  test(`${s.name}: a streamed answer opens once, before the first piece, and the pieces are only a preview of the final answer`, async () => {
    const port = s.make('text');
    const order: string[] = [];
    const got: string[] = [];
    const r = await port.stream(ask('text'), undefined, {
      onOpen: () => order.push('open'),
      onText: (p) => {
        order.push('text');
        got.push(p);
      },
    });
    assert.deepEqual(order.slice(0, 2), ['open', 'text']);
    assert.equal(order.filter((x) => x === 'open').length, 1);
    assert.equal(got.join(''), text(r.content as never));
    const tool = await s.make('toolUse').stream(ask('toolUse'), undefined, { onText: () => undefined });
    assert.equal(tool.stopReason, 'tool_use');
    assert.deepEqual(tool.content[tool.content.length - 1], { type: 'tool_use', id: 'toolu_1', name: 'get', input: { path: '/ai/stock/expiry-risk' } });
  });

  test(`${s.name}: a refusal before the first byte is a fixed sentence and never opens the stream`, async () => {
    for (const sc of ['refused', 'unreachable'] as const) {
      let opened = false;
      await refusal(
        s.make(sc).stream(ask(sc), undefined, {
          onOpen: () => (opened = true),
          onText: () => undefined,
        }),
        /the AI service (answered 500|could not be reached)/,
      );
      assert.equal(opened, false, sc);
      await refusal(s.make(sc).complete(ask(sc)), /the AI service (answered 500|could not be reached)/);
    }
  });

  test(`${s.name}: half an answer is never returned as an answer (a stream that ends early or reports an error is refused after it opened)`, async () => {
    for (const sc of ['cutoff', 'midfail'] as const) {
      let opened = false;
      await refusal(
        s.make(sc).stream(ask(sc), undefined, {
          onOpen: () => (opened = true),
          onText: () => undefined,
        }),
      );
      assert.equal(opened, true, sc);
    }
  });

  test(`${s.name}: a cancelled request is refused`, async () => {
    const c = new AbortController();
    c.abort();
    await assert.rejects(s.make('text').complete(ask('text'), c.signal));
  });
}

test('API adapter: what is sent to the capability (existing request shape, key in a header only, stream flag only when streaming)', async () => {
  fake.requests.length = 0;
  const port = createApiReasoning({ provider: 'api', apiKey: 'test-key', model: 'test-model', baseUrl: fake.url, cliPath: '' });
  await port.complete(ask('text'));
  await port.stream(ask('text'), undefined, { onText: () => undefined });
  assert.deepEqual(
    fake.requests.map((r) => ({ stream: r.stream, model: r.model, key: r.key })),
    [
      { stream: false, model: 'test-model', key: 'test-key' },
      { stream: true, model: 'test-model', key: 'test-key' },
    ],
  );
  assert.equal(fake.requests[0]!.keys.includes('stream'), false, 'a whole-answer request carries no stream flag');
  assert.deepEqual(fake.requests[0]!.keys.sort(), ['max_tokens', 'messages', 'model', 'system', 'tools']);
});
