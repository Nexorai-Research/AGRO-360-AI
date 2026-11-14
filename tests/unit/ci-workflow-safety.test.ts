import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIRM_ENV, CONFIRM_VALUE, TOKEN_ENV } from '../../scripts/ci/disposable-cluster.ts';

// WP-02a: the workflow side of the database safety design, checked statically (nothing is executed and no service is contacted).
// Property: in the two jobs that touch PostgreSQL, the bootstrap runs first, cannot be skipped or ignored, and nothing database-related runs without it.
const root = join(import.meta.dirname, '..', '..');
const read = (f: string): string => readFileSync(join(root, '.github', 'workflows', f), 'utf8');

function jobBlock(text: string, job: string): string {
  const lines = text.split('\n');
  const start = lines.findIndex((l) => l === `  ${job}:`);
  assert.notEqual(start, -1, `job ${job} not found`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[i] ?? '')) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}
/** Steps of a job as text blocks (each starts at a "      - " line). */
const steps = (block: string): string[] => block.split(/\n(?= {6}- )/).slice(1);

const TARGETS: [string, string][] = [
  ['ci.yml', 'migrations'],
  ['post-merge-tests.yml', 'integration'],
];
const DB_STEP = /migrations-smoke\.ts|template-db\.ts|npm run test:integration/;

for (const [file, job] of TARGETS) {
  test(`CI-15 / ${file} job ${job}: the bootstrap runs first, fails closed, and gates every database step`, () => {
    const block = jobBlock(read(file), job);
    // the confirmation is a literal that nothing outside the file can influence
    assert.match(block, new RegExp(`^ {6}${CONFIRM_ENV}: ${CONFIRM_VALUE}$`, 'm'));
    for (const l of block.split('\n').filter((x) => x.includes(CONFIRM_ENV)))
      assert.equal(l.includes('${{'), false, 'the confirmation must not be an expression');
    const all = steps(block);
    const boot = all.findIndex((s) => s.includes('scripts/ci/disposable-bootstrap.ts'));
    assert.notEqual(boot, -1, 'bootstrap step present');
    const firstDb = all.findIndex((s) => DB_STEP.test(s));
    assert.notEqual(firstDb, -1);
    assert.ok(boot < firstDb, 'the bootstrap step comes before the first database step');
    // it cannot be skipped or ignored, and neither can the steps that depend on it
    for (const s of [all[boot] ?? '', ...all.filter((x) => DB_STEP.test(x))]) {
      assert.doesNotMatch(s, /^\s+if:/m, `a gated step must not be conditional:\n${s}`);
      assert.doesNotMatch(s, /continue-on-error/, 'a gated step must not ignore failure');
    }
    // a failed bootstrap stops the job: no earlier step is allowed to swallow it, and the default fail-fast step semantics apply
    assert.doesNotMatch(block, /continue-on-error:\s*true/);
    // the token is never declared in the workflow, only exported at run time by the bootstrap
    assert.equal(block.includes(`${TOKEN_ENV}:`), false, 'the token must not be declared statically');
    assert.doesNotMatch(block, /GITHUB_ENV/, 'the workflow must not write the environment file itself');
    assert.doesNotMatch(block, /echo[^\n]*(CLUSTER_TOKEN|GITHUB_ENV)|printenv|\benv\s*\||set -x|cat\s+\$GITHUB/i, 'nothing may print the environment');
    // untrusted values never feed the safety variables
    for (const l of block.split('\n').filter((x) => /AGRO_TEST|ADMIN/.test(x)))
      assert.doesNotMatch(l, /github\.event|inputs\.|github\.head_ref|pull_request/, l);
  });
}

test('the integration job keeps its three shards and its reporting', () => {
  const block = jobBlock(read('post-merge-tests.yml'), 'integration');
  assert.match(block, /shard: \[1, 2, 3\]/);
  assert.match(block, /--test-shard=\$\{\{ matrix\.shard \}\}\/3/);
  assert.match(block, /npm run test:integration/);
  assert.match(block, /junit-summary\.ts junit-integration-\$\{\{ matrix\.shard \}\}\.xml/);
  assert.match(block, /upload-artifact/);
  // only the JUnit file is uploaded: no environment file, no log directory that could hold the token
  const uploadPaths = [...block.matchAll(/^\s+path: (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(uploadPaths, ['junit-integration-${{ matrix.shard }}.xml']);
});

test('workflows that must not touch the database tooling do not mention it', () => {
  const adminVar = 'PG_ADMIN' + '_URL';
  for (const f of ['deploy.yml', 'security-scheduled.yml']) {
    const text = read(f);
    for (const needle of ['AGRO_TEST_', adminVar, 'disposable-bootstrap', 'disposable-cluster'])
      assert.equal(text.includes(needle), false, `${f} mentions ${needle}`);
  }
});

test('a pull request cannot change what the safety variables mean: the migrations job does not use pull_request_target', () => {
  const text = read('ci.yml');
  assert.doesNotMatch(text, /pull_request_target/);
});
