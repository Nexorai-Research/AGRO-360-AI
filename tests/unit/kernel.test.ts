import { test } from 'node:test';
import assert from 'node:assert/strict';
import { add, dec, mul, toFixed, sub, requestHash, uuidv7, UUID_RE, cmp } from '#kernel';

test('decimal: exact arithmetic, no floating point error', () => {
  assert.equal(toFixed(add(dec('0.1'), dec('0.2')), 4), '0.3000');
  assert.equal(toFixed(mul(dec('12.5'), dec('3')), 4), '37.5000');
  assert.equal(toFixed(sub(dec('1.000000'), dec('0.333333')), 6), '0.666667');
});

test('decimal: rounds half away from zero at the requested precision', () => {
  assert.equal(toFixed(dec('1.00005'), 4), '1.0001');
  assert.equal(toFixed(dec('-1.00005'), 4), '-1.0001');
  assert.equal(toFixed(dec('2.5'), 0), '3');
  assert.equal(toFixed(mul(dec('2.5'), dec('0.333')), 4), '0.8325');
});

test('decimal: rejects malformed input and excess precision', () => {
  assert.throws(() => dec('abc'));
  assert.throws(() => dec('1.1234567891'));
  assert.equal(cmp(dec('2'), dec('2.000000')), 0);
});

test('requestHash: key order does not matter, content does', () => {
  assert.equal(requestHash({ a: 1, b: [1, 2] }), requestHash({ b: [1, 2], a: 1 }));
  assert.notEqual(requestHash({ a: 1 }), requestHash({ a: 2 }));
});

test('uuidv7: ids made one after another sort in creation order, even inside one millisecond', () => {
  const ids = Array.from({ length: 20_000 }, () => uuidv7());
  for (let i = 1; i < ids.length; i++) assert.ok(ids[i - 1]! < ids[i]!, `id ${i} sorts after id ${i - 1}`);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids.slice(0, 50)) assert.match(id, UUID_RE);
});

test('uuidv7: valid, version 7, time-ordered', () => {
  const a = uuidv7(1_700_000_000_000);
  const b = uuidv7(1_700_000_000_001);
  assert.match(a, UUID_RE);
  assert.equal(a[14], '7');
  assert.ok(a < b, 'later timestamp sorts after earlier timestamp');
});
