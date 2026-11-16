import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import { SseParser, StreamAssembler } from '../../apps/api/src/assistant-core.ts';
import type { SseEvent } from '../../apps/api/src/assistant-core.ts';

// UC-249: reading a server-sent-events stream (the same rules on the server and in the browser) and putting the model's message stream back together. Pure.
// @ts-expect-error plain browser module without types
const webMod = (await import('../../apps/web/src/stream.js')) as { SseParser: new () => { feed(c: string): SseEvent[]; flush(): SseEvent[] } };
const parsers: [string, () => { feed(c: string): SseEvent[]; flush(): SseEvent[] }][] = [
  ['server', () => new SseParser()],
  ['browser', () => new webMod.SseParser()],
];
const refused = (fn: () => unknown, code: string) => assert.throws(fn, (e: unknown) => e instanceof DomainError && e.code === code, code);

for (const [name, make] of parsers) {
  test(`${name} parser: events split at ANY byte boundary come out the same as the whole text, including a CRLF cut in two`, () => {
    const text = ': a comment\r\nevent: text\r\ndata: {"a":1}\r\n\r\nevent: done\ndata: line one\ndata: line two\n\ndata: no name\n\n';
    const whole = make().feed(text);
    assert.deepEqual(whole, [
      { event: 'text', data: '{"a":1}' },
      { event: 'done', data: 'line one\nline two' },
      { event: 'message', data: 'no name' },
    ]);
    for (let cut = 0; cut <= text.length; cut++) {
      const p = make();
      assert.deepEqual([...p.feed(text.slice(0, cut)), ...p.feed(text.slice(cut))], whole, `cut at ${cut}`);
    }
    // one character at a time
    const p = make();
    const bits: SseEvent[] = [];
    for (const ch of text) bits.push(...p.feed(ch));
    assert.deepEqual(bits, whole);
  });

  test(`${name} parser: an event without data is dropped, an unfinished event waits, and a lone CR is a line break`, () => {
    const p = make();
    assert.deepEqual(p.feed('event: ping\n\n'), []);
    assert.deepEqual(p.feed('event: text\ndata: x'), []); // not finished yet
    assert.deepEqual(p.feed('\n\n'), [{ event: 'text', data: 'x' }]);
    const lone = make();
    assert.deepEqual(lone.feed('data: a\r\r'), []); // the last CR may be half of a CRLF: wait
    assert.deepEqual(lone.flush(), [{ event: 'message', data: 'a' }]); // the stream ended: it was a line break
    assert.deepEqual(make().flush(), []);
  });
}

const ev = (event: string, data: unknown): SseEvent => ({ event, data: JSON.stringify(data) });
const start = (index: number, block: Record<string, unknown>) => ev('content_block_start', { type: 'content_block_start', index, content_block: block });
const text = (index: number, t: string) => ev('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: t } });
const json = (index: number, j: string) =>
  ev('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: j } });
const stop = (reason: string) => [ev('message_delta', { type: 'message_delta', delta: { stop_reason: reason } }), ev('message_stop', { type: 'message_stop' })];

test('the assembler hands out each piece of text as it comes and returns text and tool calls in block order, an empty tool input as an empty object', () => {
  const seen: string[] = [];
  const a = new StreamAssembler((t) => seen.push(t));
  for (const e of [
    ev('message_start', { type: 'message_start' }),
    start(0, { type: 'text', text: '' }),
    text(0, 'Hel'),
    text(0, 'lo'),
    start(1, { type: 'tool_use', id: 'toolu_a', name: 'get' }),
    json(1, '{"path":'),
    json(1, '"/x"}'),
    start(2, { type: 'tool_use', id: 'toolu_b', name: 'navigate' }),
    ...stop('tool_use'),
  ])
    a.push(e);
  assert.deepEqual(seen, ['Hel', 'lo']);
  assert.deepEqual(a.result(), {
    content: [
      { type: 'text', text: 'Hello' },
      { type: 'tool_use', id: 'toolu_a', name: 'get', input: { path: '/x' } },
      { type: 'tool_use', id: 'toolu_b', name: 'navigate', input: {} },
    ],
    stopReason: 'tool_use',
    usage: { inputTokens: 0, outputTokens: 0 },
  });
});

test('the assembler drops an empty or blank text block and ignores pings, thinking blocks and deltas of blocks it never saw', () => {
  const a = new StreamAssembler();
  for (const e of [
    ev('ping', { type: 'ping' }),
    start(0, { type: 'thinking', thinking: '' }),
    ev('content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'secret reasoning' } }),
    start(1, { type: 'text', text: '' }),
    text(1, '   '),
    text(9, 'orphan'),
    start(2, { type: 'text', text: '' }),
    text(2, 'Done.'),
    ...stop('end_turn'),
  ])
    a.push(e);
  assert.deepEqual(a.result(), { content: [{ type: 'text', text: 'Done.' }], stopReason: 'end_turn', usage: { inputTokens: 0, outputTokens: 0 } });
});

test('half an answer is never returned as an answer: an error event, a stream that ends early, unreadable data and unreadable tool JSON are all refused', () => {
  const early = new StreamAssembler();
  early.push(start(0, { type: 'text', text: '' }));
  early.push(text(0, 'Half'));
  refused(() => early.result(), 'ASSISTANT_UNAVAILABLE');
  refused(() => new StreamAssembler().push(ev('error', { type: 'error', error: { type: 'overloaded_error', message: 'sk-secret' } })), 'ASSISTANT_UNAVAILABLE');
  refused(() => new StreamAssembler().push({ event: 'content_block_delta', data: '{not json' }), 'ASSISTANT_UNAVAILABLE');
  const bad = new StreamAssembler();
  for (const e of [start(0, { type: 'tool_use', id: 't', name: 'get' }), json(0, '{"path": "/x'), ...stop('tool_use')]) bad.push(e);
  refused(() => bad.result(), 'ASSISTANT_UNAVAILABLE');
  // the error sentence never carries the provider's text
  try {
    new StreamAssembler().push(ev('error', { type: 'error', error: { message: 'sk-secret' } }));
  } catch (e) {
    assert.equal(String((e as Error).message).includes('sk-secret'), false);
  }
});
