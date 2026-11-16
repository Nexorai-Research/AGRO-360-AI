import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain module without types
import { mapDeepLink, MAX_ASK_CHARS } from '../src/deep-link.mjs';

const B = 'https://app.example';
const map = mapDeepLink as (l: string, b: string) => string | null;

test('custom scheme ask maps to ?ask=', () => {
  assert.equal(map('agro360://ask?q=Low%20stock', B), 'https://app.example/?ask=Low+stock');
});
test('listen and ask+listen', () => {
  assert.equal(map('agro360://listen', B), 'https://app.example/?listen=1');
  assert.equal(map('agro360://ask?q=hi&listen=1', B), 'https://app.example/?ask=hi&listen=1');
});
test('same-origin https passes through, other hosts and schemes refused', () => {
  assert.equal(map('https://app.example/x?ask=a&evil=1', B), 'https://app.example/?ask=a');
  assert.equal(map('https://evil.example/?ask=a', B), null);
  assert.equal(map('javascript:alert(1)', B), null);
  assert.equal(map('agro360://other?q=a', B), null);
  assert.equal(map('not a url', B), null);
});
test('text is cleaned and capped; empty ask refused', () => {
  const long = map(`agro360://ask?q=${'a'.repeat(900)}`, B)!;
  assert.equal(new URL(long).searchParams.get('ask')!.length, MAX_ASK_CHARS);
  assert.equal(new URL(map('agro360://ask?q=a%0Ab%E2%80%AEc', B)!).searchParams.get('ask'), 'a b c');
  assert.equal(map('agro360://ask?q=%20%20', B), null);
});
