import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import {
  CircuitBreaker,
  mayRetry,
  normalizeProviderError,
  parseProviderResponse,
  retryDelayMs,
  selectModel,
} from '../../modules/ai/src/domain/assistant-provider.ts';

const good = {
  content: [
    { type: 'text', text: 'hi' },
    { type: 'tool_use', id: 't1', name: 'get', input: { path: '/x' } },
  ],
  stop_reason: 'tool_use',
  usage: { input_tokens: 10, output_tokens: 5 },
};

test('error mapping covers the categories and never leaks provider text', () => {
  const secret = 'sk-ant-SECRET invalid x-api-key';
  const cases: [number | undefined, unknown, string, boolean][] = [
    [429, new Error(secret), 'RATE_LIMITED', true],
    [401, new Error(secret), 'AUTH', false],
    [400, new Error(secret), 'BAD_REQUEST', false],
    [503, new Error(secret), 'UNAVAILABLE', true],
    [undefined, new Error(secret), 'UNAVAILABLE', true],
    [undefined, Object.assign(new Error(secret), { name: 'AbortError' }), 'TIMEOUT', true],
    [undefined, new SyntaxError(secret), 'INVALID_RESPONSE', false],
  ];
  for (const [status, err, cat, retry] of cases) {
    const r = normalizeProviderError(status, err);
    assert.equal(r.category, cat);
    assert.equal(r.retryable, retry);
    assert.ok(!r.publicMessage.includes('sk-ant') && !r.publicMessage.includes('x-api-key'));
  }
});

test('a valid reply parses to the normalised shape', () => {
  const r = parseProviderResponse(good);
  assert.equal(r.stopReason, 'tool_use');
  assert.deepEqual(r.usage, { inputTokens: 10, outputTokens: 5 });
  assert.deepEqual(parseProviderResponse({ ...good, usage: undefined }).usage, { inputTokens: 0, outputTokens: 0 }); // not reported: counted as 0
  assert.equal(r.content.length, 2);
});

test('malformed replies are rejected with ASSISTANT_UNAVAILABLE', () => {
  const bads: unknown[] = [
    null,
    'text',
    {},
    { ...good, content: [] },
    { ...good, content: [{ type: 'text' }] },
    { ...good, content: [{ type: 'image', source: 1 }] },
    { ...good, content: [{ type: 'tool_use', id: 'a', name: 'get', input: 'str' }] },
    { ...good, content: [{ type: 'tool_use', id: '', name: 'get', input: {} }] },
    { ...good, stop_reason: undefined },
    { ...good, usage: { input_tokens: -1, output_tokens: 1 } },
    { ...good, usage: 'many' },
  ];
  for (const b of bads) {
    assert.throws(
      () => parseProviderResponse(b),
      (e: unknown) => e instanceof DomainError && e.code === 'ASSISTANT_UNAVAILABLE',
    );
  }
});

test('retry: capped, only retryable, never after a consequential call; delay grows with jitter', () => {
  assert.equal(mayRetry({ category: 'TIMEOUT', attempt: 0, hadConsequentialCall: false }), true);
  assert.equal(mayRetry({ category: 'TIMEOUT', attempt: 1, hadConsequentialCall: false }), true);
  assert.equal(mayRetry({ category: 'TIMEOUT', attempt: 2, hadConsequentialCall: false }), false);
  assert.equal(mayRetry({ category: 'TIMEOUT', attempt: 0, hadConsequentialCall: true }), false);
  assert.equal(mayRetry({ category: 'AUTH', attempt: 0, hadConsequentialCall: false }), false);
  assert.equal(mayRetry({ category: 'INVALID_RESPONSE', attempt: 0, hadConsequentialCall: false }), false);
  assert.equal(
    retryDelayMs(0, () => 1),
    500,
  );
  assert.equal(
    retryDelayMs(1, () => 1),
    1000,
  );
  assert.equal(
    retryDelayMs(1, () => 0),
    500,
  );
});

test('circuit breaker: opens after 5 failures in 60s, half-open probe, closes or reopens', () => {
  let t = 0;
  const b = new CircuitBreaker(() => t);
  for (let i = 0; i < 4; i++) b.failure();
  assert.equal(b.state(), 'closed');
  b.failure();
  assert.equal(b.state(), 'open');
  assert.equal(b.allow(), false);
  t = 29_999;
  assert.equal(b.state(), 'open');
  t = 30_000;
  assert.equal(b.state(), 'half-open');
  assert.equal(b.allow(), true); // the probe
  assert.equal(b.allow(), false); // only one
  b.failure();
  assert.equal(b.state(), 'open');
  t = 60_000;
  assert.equal(b.allow(), true);
  b.success();
  assert.equal(b.state(), 'closed');
  assert.equal(b.allow(), true);
});

test('circuit breaker: failures outside the 60s window do not accumulate', () => {
  let t = 0;
  const b = new CircuitBreaker(() => t);
  for (let i = 0; i < 4; i++) {
    b.failure();
    t += 20_000;
  }
  b.failure();
  assert.equal(b.state(), 'closed');
});

test('selectModel only returns approved models', () => {
  const allowed = ['m-a', 'm-b'];
  assert.equal(selectModel({ primary: 'm-a', fallback: 'm-b', allowed }, false), 'm-a');
  assert.equal(selectModel({ primary: 'm-a', fallback: 'm-b', allowed }, true), 'm-b');
  assert.equal(selectModel({ primary: 'm-a', allowed }, true), 'm-a');
  assert.throws(() => selectModel({ primary: 'm-a', fallback: 'rogue', allowed }, false), DomainError);
  assert.throws(() => selectModel({ primary: 'rogue', allowed }, false), DomainError);
});
