import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain JS module
import { titleFrom, mergePages, rebuildHistory, nextCursor, newMsgId } from '../../apps/web/src/assistant-history.js';

test('titleFrom keeps short text and cuts long text to 60 characters', () => {
  assert.equal(titleFrom('  today   sales '), 'today sales');
  assert.equal(titleFrom(''), 'New conversation');
  const t = titleFrom('x'.repeat(200));
  assert.ok(t.length <= 60);
  assert.ok(t.endsWith('...'));
});

test('mergePages orders by seq and drops repeats', () => {
  const a = [{ seq: 1 }, { seq: 2 }];
  const b = [{ seq: 2 }, { seq: 3 }];
  assert.deepEqual(
    mergePages(b, a).map((m: { seq: number }) => m.seq),
    [1, 2, 3],
  );
});

test('rebuildHistory gives plain user/assistant text starting with a user turn', () => {
  const h = rebuildHistory([
    { seq: 1, role: 'assistant', content: 'stray' },
    { seq: 2, role: 'user', content: 'hello' },
    { seq: 3, role: 'user', content: 'again' },
    { seq: 4, role: 'assistant', content: 'hi' },
    { seq: 5, role: 'tool', content: 'x' },
    { seq: 6, role: 'assistant', content: '  ' },
  ]);
  assert.deepEqual(h, [
    { role: 'user', content: 'hello\nagain' },
    { role: 'assistant', content: 'hi' },
  ]);
});

test('rebuildHistory caps the length and still starts with a user turn', () => {
  const msgs = Array.from({ length: 100 }, (_, i) => ({ seq: i + 1, role: i % 2 ? 'assistant' : 'user', content: `m${i}` }));
  const h = rebuildHistory(msgs, 30);
  assert.ok(h.length <= 30);
  assert.equal(h[0].role, 'user');
});

test('nextCursor and newMsgId', () => {
  assert.equal(nextCursor({ nextAfterSeq: 7 }), 7);
  assert.equal(nextCursor({ nextAfterSeq: null }), null);
  assert.ok(newMsgId().length >= 8);
  assert.ok(newMsgId({}).length >= 8);
});
