import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FragmentStreamer, sanitizeFragment, validateAnswer } from '../../modules/ai/src/domain/assistant-response.ts';

const run = (deltas: string[]): string[] => {
  const out: string[] = [];
  const f = new FragmentStreamer((p) => out.push(p));
  for (const d of deltas) f.push(d);
  f.flush();
  return out;
};

test('sanitizeFragment removes secrets, scripts, images, external links and tags', () => {
  assert.equal(sanitizeFragment('key sk-ant-abcdef123456 here'), 'key [removed] here');
  assert.equal(sanitizeFragment('x Bearer abcdefghij1234 y'), 'x [removed] y');
  assert.equal(sanitizeFragment('a <script>alert(1)</script> b'), 'a  b');
  assert.equal(sanitizeFragment('a ![t](http://evil/x.png) b'), 'a  b');
  assert.equal(sanitizeFragment('see [here](https://evil.example) ok'), 'see here ok');
  assert.equal(sanitizeFragment('x <b>bold</b>'), 'x bold');
  assert.equal(sanitizeFragment('x <script src=a'), 'x ');
  assert.equal(sanitizeFragment('keep  spacing '), 'keep  spacing ');
});

test('sanitizeFragment agrees with validateAnswer on markup and secrets', () => {
  const t = 'Look <iframe>x</iframe> at ![i](http://a/b) sk-ant-zzzzzzzzzz [l](javascript:x) done';
  const v = validateAnswer({ text: t, toolResults: [], toolCallsConfirmed: ['x'], pendingApprovalTools: [] }).text;
  assert.equal(sanitizeFragment(t).replace(/\s+/g, ' ').trim(), v.replace(/\s+/g, ' ').trim());
});

test('text is released a sentence at a time', () => {
  assert.deepEqual(run(['Stock of Urea ', 'looks low. ', 'Reorder soon.']), ['Stock of Urea looks low. ', 'Reorder soon.']);
  assert.deepEqual(run(['Price is 3.', '5 rupees. Next']), ['Price is 3.5 rupees. ', 'Next']);
});

test('a long run without a sentence end is cut at a word boundary', () => {
  const words = Array.from({ length: 80 }, () => 'word').join(' ');
  const out = run([words.slice(0, 100), words.slice(100)]);
  assert.ok(out.length >= 2);
  for (const p of out.slice(0, -1)) assert.ok(p.length < 260 && p.endsWith(' '));
  assert.equal(out.join('').trim(), words);
});

test('a secret split across two model deltas never reaches the browser', () => {
  for (const [a, b] of [
    ['The key is sk-ant-abc', 'def123456789 ok. Fine.'],
    ['Header Bearer', ' abcdefghijklmnop1234. Fine.'],
    ['Token eyJhbGciOi', 'JIUzI1.eyJzdWIiOiIx.abcdEFG ok. Fine.'],
  ] as const) {
    const joined = run([a, b]).join('');
    assert.doesNotMatch(joined, /sk-ant-|abcdefghijklmnop|eyJ|def123456789/, joined);
    assert.match(joined, /\[removed\]/);
  }
  // a long text that puts "Bearer" right at a word-boundary cut
  const pad = 'x '.repeat(79);
  const joined = run([pad + 'Bearer', ' abcdefghijklmnop1234 end']).join('');
  assert.doesNotMatch(joined, /abcdefghijklmnop/);
});

test('markup split across deltas is neutralised whole', () => {
  const joined = run(['Hello <scr', 'ipt>alert(1)</scr', 'ipt> there. ![x](http://e/p', '.png) ok.']).join('');
  assert.doesNotMatch(joined, /script|alert|http|!\[/i, joined);
  assert.match(joined, /Hello/);
});

test('a broken stream is not flushed and empty pieces are not emitted', () => {
  const out: string[] = [];
  const f = new FragmentStreamer((p) => out.push(p));
  f.push('Half an ans');
  assert.deepEqual(out, []);
  assert.deepEqual(run(['<script>x</script>']), []);
});

test('a secret key and its value are never emitted in two separate preview pieces', () => {
  const out: string[] = [];
  const f = new FragmentStreamer((t: string) => out.push(t));
  const filler = 'Here is some context about the account setup that goes on for a while. '.repeat(2);
  f.push(filler + 'The password: ');
  f.push('hunter2-SuperSecret-value-1234567890 was set. Done.');
  f.flush();
  assert.ok(out.length > 0);
  assert.ok(
    out.every((piece: string) => !/(password|token|secret|api[_-]?key)\s*[=:]\s*$/i.test(piece)),
    'no piece may end right after a secret key (the value would travel alone): ' + JSON.stringify(out),
  );
});
