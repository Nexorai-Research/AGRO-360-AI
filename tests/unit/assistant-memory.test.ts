import { test } from 'node:test';
import assert from 'node:assert/strict';
import { admitMemory, buildWindow, isStale, summariseOlder, type Message, type MemoryRecord } from '../../modules/ai/src/domain/assistant-memory.ts';

const u = (t: string): Message => ({ role: 'user', content: t });
const a = (t: string): Message => ({ role: 'assistant', content: t });
const call = (id: string, name = 'sales'): Message => ({ role: 'assistant', content: [{ type: 'tool_use', id, name, input: {} }] });
const result = (id: string, c = 'x'): Message => ({ role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: c }] });

const has = (m: Message, t: string) => Array.isArray(m.content) && m.content.some((b) => b.type === t);
const orphans = (ms: Message[]): boolean =>
  (ms[0] !== undefined && has(ms[0], 'tool_result')) ||
  ms.some(
    (m, i) => (has(m, 'tool_use') && !(ms[i + 1] && has(ms[i + 1]!, 'tool_result'))) || (has(m, 'tool_result') && !(i > 0 && has(ms[i - 1]!, 'tool_use'))),
  );

test('window keeps the most recent turns and reports the dropped ones', () => {
  const w = buildWindow([u('1'), a('2'), u('3'), a('4'), u('5')], { maxMessages: 3, maxChars: 1000, keepLast: 1 });
  assert.deepEqual(w.messages, [u('3'), a('4'), u('5')]);
  assert.deepEqual(w.dropped, [u('1'), a('2')]);
  assert.equal(w.summaryNeeded, true);
});

test('window never splits a tool pair or opens with a tool_result or assistant turn', () => {
  const ms = [u('q1'), call('t1'), result('t1'), a('ans'), u('q2'), call('t2'), result('t2'), a('ans2'), u('q3')];
  for (let max = 1; max <= 9; max++) {
    const w = buildWindow(ms, { maxMessages: max, maxChars: 10_000, keepLast: 1 });
    assert.equal(orphans(w.messages), false, `max=${max}`);
    assert.equal(w.messages[0]!.role, 'user');
    assert.equal(w.messages.length + w.dropped.length, ms.length);
  }
  // a tool_result alone at the front (its tool_use already gone) is dropped
  const w = buildWindow([result('gone'), a('x'), u('next')], { maxMessages: 10, maxChars: 10_000, keepLast: 1 });
  assert.deepEqual(w.messages, [u('next')]);
});

test('keepLast overrides the char budget and a short chat needs no summary', () => {
  const w = buildWindow([u('x'.repeat(500))], { maxMessages: 5, maxChars: 10, keepLast: 1 });
  assert.equal(w.messages.length, 1);
  assert.equal(w.summaryNeeded, false);
});

test('summary holds counts and tool names only, never raw values', () => {
  const s = summariseOlder([u('my GSTIN 27ABCDE1234F1Z5 owes ₹99,999'), call('t1', 'sales'), result('t1', '{"total":99999}'), a('₹99,999 due')]);
  assert.match(s, /4 messages/);
  assert.match(s, /sales x1/);
  assert.doesNotMatch(s, /99|GSTIN|27ABC/);
  assert.equal(summariseOlder([]), '');
});

const now = Date.parse('2026-11-16T00:00:00Z');
const ctx = { userId: 'u1', tenantId: 't1', conversationId: 'c1', now, maxAgeMs: 24 * 3600_000 };
const rec = (o: Partial<MemoryRecord> = {}): MemoryRecord => ({
  kind: 'preference',
  key: 'language',
  value: 'mr',
  source: 'user',
  recordedAt: '2026-11-15T12:00:00Z',
  conversationId: 'c1',
  userId: 'u1',
  tenantId: 't1',
  ...o,
});

test('memory from the right scope is admitted', () => {
  assert.deepEqual(admitMemory(rec(), ctx), { ok: true });
});

test('cross tenant, user and conversation memory is rejected', () => {
  assert.equal(admitMemory(rec({ tenantId: 't2' }), ctx).reason, 'CROSS_TENANT');
  assert.equal(admitMemory(rec({ userId: 'u2' }), ctx).reason, 'CROSS_USER');
  assert.equal(admitMemory(rec({ conversationId: 'c2' }), ctx).reason, 'CROSS_CONVERSATION');
});

test('permission-like and unknown preference keys are rejected', () => {
  for (const key of ['role', 'permission', 'approve_all', 'can_approve', 'is_admin']) assert.equal(admitMemory(rec({ key }), ctx).ok, false, key);
  assert.equal(admitMemory(rec({ key: 'favourite_colour' }), ctx).reason, 'PREFERENCE_KEY_NOT_ALLOWED');
  assert.equal(admitMemory(rec({ kind: 'fact', key: 'role', recordedAt: '2026-11-15T23:00:00Z' }), ctx).reason, 'PERMISSION_KEY');
});

test('stale facts are rejected, fresh ones kept', () => {
  assert.equal(admitMemory(rec({ kind: 'fact', key: 'stock_note', recordedAt: '2026-11-01T00:00:00Z' }), ctx).reason, 'STALE');
  assert.equal(admitMemory(rec({ kind: 'fact', key: 'stock_note', recordedAt: '2026-11-15T23:00:00Z' }), ctx).ok, true);
  assert.equal(isStale({ recordedAt: 'garbage' }, now, 1000), true);
  assert.equal(isStale({ recordedAt: '2027-01-01T00:00:00Z' }, now, 1000), true);
});
