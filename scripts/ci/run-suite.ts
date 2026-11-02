// Runs one of the npm test scripts (test:unit | test:integration) with extra node:test options such as --test-shard and a JUnit reporter.
// Why a script: node:test treats every argument AFTER the first file pattern as an argument for the test files, so `npm run test:integration -- --test-shard=1/3`
// is silently ignored. The patterns stay defined once, in package.json; this script injects the options in front of them.
// Usage: node scripts/ci/run-suite.ts <unit|integration> [--shard N/M] [--junit file.xml]
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** Splits `node --import x --test --test-concurrency=1 "a/**.ts" "b/**.ts"` into the options before the first quoted pattern and the patterns. */
export function splitScript(script: string): { options: string[]; patterns: string[] } {
  const tokens = [...script.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => ({ text: m[1] ?? m[2]!, quoted: m[1] !== undefined }));
  if (tokens[0]?.text !== 'node') throw new Error(`unexpected test script (must start with node): ${script}`);
  const firstPattern = tokens.findIndex((t) => t.quoted);
  if (firstPattern < 0) throw new Error(`test script has no quoted file patterns: ${script}`);
  return { options: tokens.slice(1, firstPattern).map((t) => t.text), patterns: tokens.slice(firstPattern).map((t) => t.text) };
}

export function buildArgs(script: string, opts: { shard?: string; junit?: string }): string[] {
  const { options, patterns } = splitScript(script);
  const extra: string[] = [];
  if (opts.shard) {
    if (!/^[1-9]\d*\/[1-9]\d*$/.test(opts.shard)) throw new Error(`--shard must look like 1/3, got "${opts.shard}"`);
    extra.push(`--test-shard=${opts.shard}`);
  }
  if (opts.junit)
    extra.push('--test-reporter=spec', '--test-reporter-destination=stdout', '--test-reporter=junit', `--test-reporter-destination=${opts.junit}`);
  return [...options, ...extra, ...patterns];
}

if (process.argv[1] && import.meta.filename === process.argv[1]) {
  const suite = process.argv[2];
  if (suite !== 'unit' && suite !== 'integration') {
    console.error('usage: node scripts/ci/run-suite.ts <unit|integration> [--shard N/M] [--junit file.xml]');
    process.exit(2);
  }
  const flag = (n: string): string | undefined => {
    const i = process.argv.indexOf(n);
    return i >= 0 ? process.argv[i + 1] : undefined;
  };
  const root = join(import.meta.dirname, '..', '..');
  const script = (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { scripts: Record<string, string> }).scripts[`test:${suite}`]!;
  const r = spawnSync(process.execPath, buildArgs(script, { shard: flag('--shard'), junit: flag('--junit') }), { cwd: root, stdio: 'inherit' });
  process.exit(r.status ?? 1);
}
