import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import { UsageMeter, assertRequestSize, costOf, estimateTokens } from '../../modules/ai/src/domain/assistant-usage.ts';

const rec = (latencyMs: number, ok = true, extra: { inputTokens?: number; outputTokens?: number; category?: string } = {}) => ({
  inputTokens: 10,
  outputTokens: 5,
  latencyMs,
  ok,
  ...extra,
});

test('cost is null without a configured price, computed with one', () => {
  assert.equal(costOf('m', { inputTokens: 1000, outputTokens: 1000 }, undefined).costMicros, null);
  assert.equal(costOf('m', { inputTokens: 2_000_000, outputTokens: 1_000_000 }, { inPerMTok: 3, outPerMTok: 15 }).costMicros, 21_000_000);
});

test('p50/p95 on known samples, totals and error categories', () => {
  const m = new UsageMeter(() => 0);
  for (let i = 1; i <= 100; i++) m.record('t1', rec(i));
  m.record('t1', rec(1, false, { category: 'TIMEOUT' }));
  m.record('t1', rec(1, false, { category: 'TIMEOUT' }));
  m.record('t1', rec(1, false, { category: 'AUTH' }));
  const s = m.snapshot('t1');
  assert.equal(s.requests, 103);
  assert.equal(s.inputTokens, 1030);
  assert.equal(s.errors, 3);
  assert.deepEqual(s.errorsByCategory, { TIMEOUT: 2, AUTH: 1 });
  const m2 = new UsageMeter(() => 0);
  for (let i = 1; i <= 100; i++) m2.record('t', rec(i));
  assert.equal(m2.snapshot('t').p50Ms, 50);
  assert.equal(m2.snapshot('t').p95Ms, 95);
});

test('latency samples are a bounded ring of 500', () => {
  const m = new UsageMeter(() => 0);
  for (let i = 0; i < 500; i++) m.record('t', rec(1000));
  for (let i = 0; i < 500; i++) m.record('t', rec(1)); // overwrites every old sample
  assert.equal(m.snapshot('t').p95Ms, 1);
});

test('tenants are isolated', () => {
  const m = new UsageMeter(() => 0);
  m.record('a', rec(10, true, { inputTokens: 1000 }));
  assert.equal(m.snapshot('b').requests, 0);
  assert.equal(m.snapshot('b').inputTokens, 0);
  assert.equal(m.checkLimits('b', { maxTokensPerHour: 500, maxRequestsPerMinute: 1 }).ok, true);
  assert.equal(m.checkLimits('a', { maxTokensPerHour: 500, maxRequestsPerMinute: 10 }).ok, false);
  m.noteDeniedTool('a');
  assert.equal(m.abuseSignals('b', { deniedTools: 1, injections: 1 }).flag, false);
});

test('limits slide with time', () => {
  let t = 0;
  const m = new UsageMeter(() => t);
  const lim = { maxTokensPerHour: 1000, maxRequestsPerMinute: 2 };
  m.record('a', rec(1));
  m.record('a', rec(1));
  assert.deepEqual(m.checkLimits('a', lim), { ok: false, reason: 'REQUEST_RATE_LIMIT' });
  t = 61_000;
  assert.equal(m.checkLimits('a', lim).ok, true);
  m.record('a', rec(1, true, { inputTokens: 1000 }));
  assert.deepEqual(m.checkLimits('a', lim), { ok: false, reason: 'HOURLY_TOKEN_LIMIT' });
  t = 61_000 + 3_600_000;
  assert.equal(m.snapshot('a').requests, 0);
  assert.equal(m.checkLimits('a', lim).ok, true);
});

test('abuse signals fire on bursts and expire', () => {
  let t = 0;
  const m = new UsageMeter(() => t);
  for (let i = 0; i < 4; i++) m.noteDeniedTool('a');
  assert.equal(m.abuseSignals('a').flag, false);
  m.noteDeniedTool('a');
  for (let i = 0; i < 3; i++) m.noteInjectionHit('a');
  assert.deepEqual(m.abuseSignals('a'), { flag: true, reasons: ['DENIED_TOOL_BURST', 'INJECTION_HITS'] });
  t = 301_000;
  assert.equal(m.abuseSignals('a').flag, false);
});

test('oversized requests are refused with AI_CONTEXT_TOO_LARGE', () => {
  assert.equal(estimateTokens('abcde'), 2);
  assertRequestSize({ system: 'sys', messages: [{ content: 'hello' }] }, { maxInputTokens: 10 });
  assert.throws(
    () => assertRequestSize({ system: 'sys', messages: [{ content: 'x'.repeat(400) }] }, { maxInputTokens: 50 }),
    (e: unknown) => e instanceof DomainError && e.code === 'AI_CONTEXT_TOO_LARGE',
  );
  // block-array content counts too
  assert.throws(
    () => assertRequestSize({ system: '', messages: [{ content: [{ type: 'text', text: 'y'.repeat(400) }] }] }, { maxInputTokens: 50 }),
    DomainError,
  );
});
