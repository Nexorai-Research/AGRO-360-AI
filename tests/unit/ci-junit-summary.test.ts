import { test } from 'node:test';
import assert from 'node:assert/strict';
import { merge, render, summarize } from '../../scripts/ci/junit-summary.ts';
import { assertThrowawayDbName, isThrowawayDbName } from '../../scripts/ci/db-names.ts';

// JUnit report reader (decides pass/fail of a run and writes the run summary) and the throw-away database-name guard.
const XML = `<?xml version="1.0"?>
<testsuites>
  <testsuite name="file.test.ts" tests="4">
    <testcase name="works" time="0.01" classname="test" file="a.test.ts"/>
    <testcase name="breaks &amp; &quot;burns&quot;" time="0.02" classname="test">
      <failure type="testCodeFailure" message="boom">stack</failure>
    </testcase>
    <testcase name="errors" time="0.02"><error message="x"/></testcase>
    <testcase name="skipped one" time="0"><skipped/></testcase>
  </testsuite>
</testsuites>`;

test('counts passed, failed (failure and error) and skipped test cases and decodes names', () => {
  const s = summarize(XML);
  assert.equal(s.tests, 4);
  assert.deepEqual(s.failed, ['breaks & "burns"', 'errors']);
  assert.deepEqual(s.skipped, ['skipped one']);
});

test('a self-closing test case is not confused with the next one', () => {
  const s = summarize('<testcase name="a"/><testcase name="b"><skipped/></testcase><testcase name="c"/>');
  assert.deepEqual([s.tests, s.failed.length, s.skipped], [3, 0, ['b']]);
});

test('decision: failures, an empty report and too many skips fail the run; allowed skips pass', () => {
  assert.deepEqual(render('t', summarize(XML), 1).problems, ['2 test(s) failed']);
  assert.deepEqual(render('t', summarize('<testcase name="a"/>'), 0).problems, []);
  assert.deepEqual(render('t', summarize('<testcase name="a"><skipped/></testcase>'), 0).problems, ['1 test(s) skipped, more than the agreed 0']);
  assert.deepEqual(render('t', summarize('<testcase name="a"><skipped/></testcase>'), 1).problems, []);
  assert.deepEqual(render('t', summarize('<testsuites/>'), 0).problems, ['no test ran (the report is empty)']);
  const md = render('Shard 1', merge([summarize(XML), summarize('<testcase name="z"/>')]), 1).markdown;
  assert.match(md, /### Shard 1/);
  assert.match(md, /\| 5 \| 2 \| 2 \| 1 \|/);
  assert.match(md, /- breaks & "burns"/);
});

test('only agro_ci_* and agro_test_* databases are accepted as throw-away names', () => {
  for (const ok of ['agro_ci_template', 'agro_ci_smoke_mvz1', 'agro_test_mvznbn41zx8u']) assert.equal(assertThrowawayDbName(ok), ok);
  for (const bad of [
    'agro360',
    'postgres',
    'template0',
    'agro_ci_',
    'AGRO_CI_X',
    'agro_ci_x y',
    'agro_ci_x;drop',
    'agro-ci-x',
    '',
    `agro_ci_${'a'.repeat(40)}`,
  ])
    assert.equal(isThrowawayDbName(bad), false, bad);
  assert.throws(() => assertThrowawayDbName('agro360', 'template database'), /refusing to use "agro360" as a template database/);
});
