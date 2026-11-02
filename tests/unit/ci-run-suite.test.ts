import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildArgs, splitScript } from '../../scripts/ci/run-suite.ts';

// node:test ignores options that come after the first file pattern, so the CI runner must put shard/reporter options BEFORE the patterns (regression test).
const SCRIPT = 'node --import ./scripts/dev/register.mjs --test --test-concurrency=1 "tests/integration/**/*.test.ts" "apps/*/test/**/*.test.ts"';

test('the script is split into options and quoted patterns', () => {
  const { options, patterns } = splitScript(SCRIPT);
  assert.deepEqual(options, ['--import', './scripts/dev/register.mjs', '--test', '--test-concurrency=1']);
  assert.deepEqual(patterns, ['tests/integration/**/*.test.ts', 'apps/*/test/**/*.test.ts']);
});

test('shard and reporter options are placed in front of the file patterns', () => {
  const args = buildArgs(SCRIPT, { shard: '2/3', junit: 'out.xml' });
  const firstPattern = args.indexOf('tests/integration/**/*.test.ts');
  assert.ok(args.indexOf('--test-shard=2/3') < firstPattern);
  assert.ok(args.indexOf('--test-reporter-destination=out.xml') < firstPattern);
  assert.deepEqual(args.slice(firstPattern), ['tests/integration/**/*.test.ts', 'apps/*/test/**/*.test.ts']);
  assert.deepEqual(buildArgs(SCRIPT, {}), splitScript(SCRIPT).options.concat(splitScript(SCRIPT).patterns));
});

test('invalid input is refused', () => {
  assert.throws(() => buildArgs(SCRIPT, { shard: '3' }), /--shard must look like 1\/3/);
  assert.throws(() => buildArgs(SCRIPT, { shard: '0/3' }), /--shard must look like/);
  assert.throws(() => splitScript('npm run x'), /must start with node/);
  assert.throws(() => splitScript('node --test'), /no quoted file patterns/);
});

test('the real test:unit and test:integration scripts can be split', () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  for (const s of ['test:unit', 'test:integration']) assert.ok(splitScript(pkg.scripts[s]!).patterns.length >= 1, s);
});
