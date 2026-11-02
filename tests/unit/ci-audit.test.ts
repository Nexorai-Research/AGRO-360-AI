import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AuditUnavailable, advisoryId, evaluate, isCalendarDate, parseAuditOutput, validateIgnoreList } from '../../scripts/ci/audit.ts';

// The audit gate: high/critical advisories fail unless ignored with a written reason; the bar is never lowered; "could not run" is never confused with a finding.
const report = (via: (object | string)[], severity = 'high') => ({ vulnerabilities: { pkg: { name: 'pkg', severity, via } } });
const HIGH = { source: 1, name: 'pkg', title: 'Prototype pollution', url: 'https://github.com/advisories/GHSA-aaaa-bbbb-cccc', severity: 'high' };
const NOW = new Date('2026-11-04T00:00:00Z');
const REASON = 'a long enough written reason here';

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

test('an ignore entry can be limited to one package', () => {
  const two = {
    vulnerabilities: { a: { name: 'a', severity: 'high', via: [{ ...HIGH, name: 'a' }] }, b: { name: 'b', severity: 'high', via: [{ ...HIGH, name: 'b' }] } },
  };
  const r = evaluate(two, [{ id: 'GHSA-aaaa-bbbb-cccc', package: 'a', reason: REASON }]);
  assert.deepEqual(
    r.ignored.map((f) => f.package),
    ['a'],
  );
  assert.deepEqual(
    r.blocking.map((f) => f.package),
    ['b'],
  );
  assert.deepEqual(evaluate(two, [{ id: 'GHSA-aaaa-bbbb-cccc', package: 'c', reason: REASON }]).unusedIgnores, ['GHSA-aaaa-bbbb-cccc']);
});

test('a failed or unreadable audit is "could not run", never a silent pass and never a finding', () => {
  assert.throws(() => evaluate({ error: { code: 'ENOTFOUND', summary: 'registry unreachable' } }, []), /npm audit failed: ENOTFOUND/);
  assert.throws(() => parseAuditOutput(''), AuditUnavailable);
  assert.throws(() => parseAuditOutput('npm ERR! network request failed'), /did not return a JSON report \(npm ERR! network request failed\)/);
  assert.throws(() => parseAuditOutput('{"error":{"code":"EAI_AGAIN","summary":"getaddrinfo"}}'), /npm audit failed: EAI_AGAIN getaddrinfo/);
  assert.deepEqual(parseAuditOutput('{"vulnerabilities":{}}'), { vulnerabilities: {} });
});

test('ignore list: a written reason is mandatory, expiry dates are honoured', () => {
  assert.deepEqual(validateIgnoreList([], NOW).errors, []);
  assert.match(validateIgnoreList([{ id: 'GHSA-x' }], NOW).errors.join(), /reason/);
  assert.match(validateIgnoreList([{ id: 'GHSA-x', reason: 'short' }], NOW).errors.join(), /at least 20 characters/);
  assert.match(validateIgnoreList([{ reason: REASON }], NOW).errors.join(), /"id" is required/);
  assert.match(validateIgnoreList([null], NOW).errors.join(), /"id" is required/);
  assert.match(validateIgnoreList([{ id: 'GHSA-x', reason: REASON, until: '2026-01-01' }], NOW).errors.join(), /expired on 2026-01-01/);
  assert.match(validateIgnoreList([{ id: 'GHSA-x', reason: REASON, until: 'soon' }], NOW).errors.join(), /real date written YYYY-MM-DD/);
  assert.match(
    validateIgnoreList([{ id: 'GHSA-x', reason: REASON, until: '2026-02-31' }], NOW).errors.join(),
    /real date/,
    'impossible calendar days are refused',
  );
  assert.match(validateIgnoreList([{ id: 'GHSA-x', reason: REASON, package: '' }], NOW).errors.join(), /"package"/);
  assert.equal(validateIgnoreList([{ id: 'GHSA-x', reason: REASON, until: '2026-12-31', package: 'p' }], NOW).entries.length, 1);
  assert.match(validateIgnoreList({}, NOW).errors.join(), /JSON array/);
});

test('calendar dates', () => {
  for (const ok of ['2026-02-28', '2028-02-29', '2026-12-31']) assert.equal(isCalendarDate(ok), true, ok);
  for (const bad of ['2026-02-29', '2026-13-01', '2026-00-10', '26-01-01', '2026-1-1', 'soon', '']) assert.equal(isCalendarDate(bad), false, bad);
});

test('advisory ids come from the GHSA url, falling back to the npm advisory number', () => {
  assert.equal(advisoryId(HIGH), 'GHSA-aaaa-bbbb-cccc');
  assert.equal(advisoryId({ source: 1234 }), '1234');
});
