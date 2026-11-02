import { test } from 'node:test';
import assert from 'node:assert/strict';
import { advisoryId, evaluate, validateIgnoreList } from '../../scripts/ci/audit.ts';

// The audit gate: high/critical advisories fail unless ignored with a written reason; the bar is never lowered.
const report = (via: (object | string)[], severity = 'high') => ({ vulnerabilities: { pkg: { name: 'pkg', severity, via } } });
const HIGH = { source: 1, name: 'pkg', title: 'Prototype pollution', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', severity: 'high' };
const NOW = new Date('2026-11-04T00:00:00Z');

test('an empty or clean report passes; moderate and low advisories do not block', () => {
  assert.deepEqual(evaluate({}, []).blocking, []);
  assert.deepEqual(evaluate(report([{ ...HIGH, severity: 'moderate' }], 'moderate'), []).blocking, []);
  assert.deepEqual(evaluate(report([{ ...HIGH, severity: 'low' }], 'low'), []).blocking, []);
});

test('high and critical advisories block; chain links (plain strings) are not double-counted', () => {
  const r = evaluate(report([HIGH, 'other-package']), []);
  assert.equal(r.blocking.length, 1);
  assert.equal(r.blocking[0]!.id, 'GHSA-aaaa-bbbb-cccc');
  assert.equal(evaluate(report([{ ...HIGH, severity: 'critical' }], 'critical'), []).blocking.length, 1);
});

test('an ignore entry removes exactly that advisory, and unused entries are reported', () => {
  const ignore = [
    { id: 'GHSA-aaaa-bbbb-cccc', reason: 'dev-only tool, not reachable in production' },
    { id: 'GHSA-zzzz-zzzz-zzzz', reason: 'stale entry that no longer matches' },
  ];
  const r = evaluate(report([HIGH, { ...HIGH, source: 2, url: 'https://github.com/advisories/GHSA-dddd-eeee-ffff' }]), ignore);
  assert.deepEqual(
    r.ignored.map((f) => f.id),
    ['GHSA-aaaa-bbbb-cccc'],
  );
  assert.deepEqual(
    r.blocking.map((f) => f.id),
    ['GHSA-dddd-eeee-ffff'],
  );
  assert.deepEqual(r.unusedIgnores, ['GHSA-zzzz-zzzz-zzzz']);
});

test('a failed audit (network, registry) is an error, never a silent pass', () => {
  assert.throws(() => evaluate({ error: { code: 'ENOTFOUND', summary: 'registry unreachable' } }, []), /npm audit failed: ENOTFOUND/);
});

test('ignore list: a written reason is mandatory, expiry dates are honoured', () => {
  assert.deepEqual(validateIgnoreList([], NOW).errors, []);
  assert.match(validateIgnoreList([{ id: 'GHSA-x' }], NOW).errors.join(), /reason/);
  assert.match(validateIgnoreList([{ id: 'GHSA-x', reason: 'short' }], NOW).errors.join(), /at least 20 characters/);
  assert.match(validateIgnoreList([{ reason: 'a long enough written reason here' }], NOW).errors.join(), /"id" is required/);
  assert.match(
    validateIgnoreList([{ id: 'GHSA-x', reason: 'a long enough written reason here', until: '2026-01-01' }], NOW).errors.join(),
    /expired on 2026-01-01/,
  );
  assert.match(validateIgnoreList([{ id: 'GHSA-x', reason: 'a long enough written reason here', until: 'soon' }], NOW).errors.join(), /YYYY-MM-DD/);
  assert.equal(validateIgnoreList([{ id: 'GHSA-x', reason: 'a long enough written reason here', until: '2026-12-31' }], NOW).entries.length, 1);
  assert.match(validateIgnoreList({}, NOW).errors.join(), /JSON array/);
});

test('advisory ids come from the GHSA url, falling back to the npm advisory number', () => {
  assert.equal(advisoryId(HIGH), 'GHSA-aaaa-bbbb-cccc');
  assert.equal(advisoryId({ source: 1234 }), '1234');
});
