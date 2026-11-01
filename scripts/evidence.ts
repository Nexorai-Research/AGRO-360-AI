import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Pool } from '#db';

// Produces a machine-readable record of a full test run: commit, tool versions, database version, results.
// It is INPUT for the Phase 2.6 evidence records (D2601–D2603); it is not itself an acceptance decision.
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'docs', 'evidence');
mkdirSync(outDir, { recursive: true });
const junit = join(outDir, 'junit.xml');

const sh = (cmd: string, args: string[]): string => {
  const r = spawnSync(cmd, args, { cwd: root, encoding: 'utf8', shell: process.platform === 'win32' });
  return (r.stdout ?? '').trim();
};
const head = spawnSync('git', ['rev-parse', '--verify', 'HEAD'], { cwd: root, encoding: 'utf8' });
const sha = head.status === 0 ? head.stdout.trim() : 'uncommitted';
const dirty = sh('git', ['status', '--porcelain']).length > 0;

const run = spawnSync(
  process.execPath,
  [
    '--import',
    './scripts/dev/register.mjs',
    '--test',
    '--test-concurrency=1',
    '--test-reporter=junit',
    `--test-reporter-destination=${junit}`,
    'tests/**/*.test.ts',
    'apps/*/test/**/*.test.ts',
  ],
  { cwd: root, encoding: 'utf8' },
);
const xml = readFileSync(junit, 'utf8');
const cases = [...xml.matchAll(/<testcase name="([^"]+)"[^>]*?(?:\/>|>([\s\S]*?)<\/testcase>)/g)].map((m) => ({
  name: m[1]!
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>'),
  status: m[2]?.includes('<failure') ? 'FAILED' : 'PASSED',
}));

let pgVersion = 'unavailable';
try {
  const pool = new Pool({ connectionString: process.env.PG_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5433/postgres', max: 1 });
  pgVersion = (await pool.query<{ version: string }>('select version()')).rows[0]?.version ?? pgVersion;
  await pool.end();
} catch {
  /* database not reachable */
}

const record = {
  kind: 'R0 walking-skeleton test run',
  note: 'Evidence input only. Not a Phase 2.6 acceptance decision (D2603 requires named approvers).',
  generatedAt: new Date().toISOString(),
  commit: sha,
  workingTreeDirty: dirty,
  versions: { node: process.version, typescript: sh('npx', ['tsc', '--version']), postgres: pgVersion },
  command: 'node --import ./scripts/dev/register.mjs --test --test-concurrency=1 tests/**/*.test.ts apps/*/test/**/*.test.ts',
  exitCode: run.status,
  totals: { tests: cases.length, passed: cases.filter((c) => c.status === 'PASSED').length, failed: cases.filter((c) => c.status === 'FAILED').length },
  cases,
};
const file = join(outDir, `r0-evidence-${record.generatedAt.slice(0, 10)}-${sha.slice(0, 8)}.json`);
writeFileSync(file, JSON.stringify(record, null, 2));
console.log(
  `evidence written: ${file}\ntests=${record.totals.tests} passed=${record.totals.passed} failed=${record.totals.failed} exit=${run.status} commit=${sha.slice(0, 8)}${dirty ? ' (dirty)' : ''}`,
);
process.exit(run.status ?? 1);
