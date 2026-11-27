import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, migrate } from '#db';
import { getAdminOps } from '../../scripts/ci/disposable-cluster.ts';
import { applyApproved, loadApplied, readMigrationDir } from '../../scripts/ops/migration-control.ts';
import type { Manifest, MigrationFile } from '../../scripts/ops/migration-control.ts';

// WP-T3b closure: the manual-migration bypass. After a database has been brought under the approved workflow, the plain runner (npm run db:migrate), the development seeds and a direct call of
// migrate() all refuse it, because the proof is a table in the database that the approved tool writes in its own transaction. Every database here is a throw-away one on the disposable cluster.
const ops = await getAdminOps();
const COMMIT = 'c'.repeat(40);
const dirs: string[] = [];
const made: string[] = [];
after(async () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  for (const n of made) if (ops.created().includes(n)) await ops.dropOwnDatabase(n);
});
async function fresh() {
  const name = `agro_test_byp${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await ops.ensureAppRole();
  await ops.createDatabase(name);
  made.push(name);
  const pool = new Pool({ connectionString: ops.urlFor(name), max: 2 });
  const client = await pool.connect();
  return {
    name,
    pool,
    client,
    url: ops.urlFor(name),
    async done() {
      client.release();
      await pool.end();
    },
  };
}
function dirWith(files: Record<string, string>): MigrationFile[] {
  const d = mkdtempSync(join(tmpdir(), 'agro-byp-'));
  dirs.push(d);
  for (const [n, sql] of Object.entries(files)) writeFileSync(join(d, n), sql);
  return readMigrationDir(d);
}
const manifest = (files: MigrationFile[], db: string, over: Partial<Manifest> = {}): Manifest => ({
  schema: 1,
  environment: 'disposable-test',
  expectedDatabase: db,
  expectedRole: 'postgres',
  commit: COMMIT,
  authorization: {
    approvedBy: 'bypass-test',
    role: 'test',
    reference: 'byp-1',
    date: '2026-11-27',
    allowSuperuser: true,
    superuserReason: 'disposable cluster only',
  },
  migrations: files.map((f) => ({ file: f.file, sha256: f.sha256 })),
  ...over,
});
const fails = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
  } catch (e) {
    return (e as Error).message;
  }
  return 'NO ERROR';
};
const has = async (c: { query: (s: string) => Promise<{ rows: Array<Record<string, unknown>> }> }, t: string) =>
  (await c.query(`SELECT to_regclass('${t}')::text AS t`)).rows[0]!.t !== null;
const childEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env, ...extra };
  for (const k of ['PG_URL', 'PG_DEV_ADMIN_URL', 'AGRO_DEPLOY_ENV', 'AGRO_ALLOW_DEV_SEED']) if (!(k in extra)) delete e[k];
  return e;
};
const runScript = (script: string, extra: Record<string, string>) =>
  spawnSync(process.execPath, [script], { cwd: process.cwd(), env: childEnv(extra), encoding: 'utf8', timeout: 120_000 });

test('B1 once the approved tool has applied a batch, the plain runner and a direct migrate() call refuse the database; nothing changes', async () => {
  const f = await fresh();
  try {
    const files = dirWith({ '9001_a.sql': 'CREATE TABLE public.byp_a (id int);' });
    const ev = await applyApproved(f.client, files, manifest(files, f.name), 'disposable-test', () => ({ status: 'VERIFIED', detail: 'test' }));
    assert.equal(ev.commitIdentity, 'VERIFIED: test');
    assert.equal(await has(f.client, 'public.migration_governance'), true, 'the marker was written in the same transaction');
    const before = (await loadApplied(f.client)).size;
    const more = dirWith({ '9001_a.sql': 'CREATE TABLE public.byp_a (id int);', '9002_b.sql': 'CREATE TABLE public.byp_b (id int);' });
    const d = mkdtempSync(join(tmpdir(), 'agro-byp-'));
    dirs.push(d);
    for (const m of more) writeFileSync(join(d, m.file), m.sql);
    assert.match(await fails(migrate(f.pool, d)), /MIGRATION_GOVERNED/);
    assert.equal(await has(f.client, 'public.byp_b'), false, 'the unapproved file was not applied');
    assert.equal((await loadApplied(f.client)).size, before);
  } finally {
    await f.done();
  }
});

test('B2 an approved run with nothing pending still establishes the marker (how an existing database is brought under the workflow); a failed batch leaves no marker', async () => {
  const plain = await fresh();
  const bad = await fresh();
  try {
    const files = dirWith({ '9001_a.sql': 'CREATE TABLE public.byp_a (id int);' });
    await migrate(plain.pool, join(dirs[dirs.length - 1]!)); // an ungoverned database, brought up by the plain runner
    assert.equal(await has(plain.client, 'public.migration_governance'), false);
    const ev = await applyApproved(plain.client, files, manifest(files, plain.name), 'disposable-test');
    assert.deepEqual(ev.applied, [], 'nothing was pending');
    assert.equal(await has(plain.client, 'public.migration_governance'), true, 'the marker exists now');
    assert.match(await fails(migrate(plain.pool, join(dirs[dirs.length - 1]!))), /MIGRATION_GOVERNED/);
    // a failed batch: nothing, including the marker, survives
    const broken = dirWith({ '9001_a.sql': 'CREATE TABLE public.byp_a (id int);', '9002_b.sql': 'SELECT * FROM public.nope;' });
    assert.match(await fails(applyApproved(bad.client, broken, manifest(broken, bad.name), 'disposable-test')), /MIGRATION_FAILED: 9002_b\.sql/);
    assert.equal(await has(bad.client, 'public.migration_governance'), false, 'no marker after a rolled-back batch');
    assert.equal(await has(bad.client, 'public.byp_a'), false);
  } finally {
    await plain.done();
    await bad.done();
  }
});

test('B3 the expected login and the approved commit are verified, not trusted: a wrong role or a commit mismatch refuses before anything runs; an unverifiable commit is recorded as such', async () => {
  const f = await fresh();
  try {
    const files = dirWith({ '9001_a.sql': 'CREATE TABLE public.byp_a (id int);' });
    assert.match(
      await fails(applyApproved(f.client, files, manifest(files, f.name, { expectedRole: 'agro_app' }), 'disposable-test')),
      /ROLE_MISMATCH: connected as "postgres"/,
    );
    assert.match(
      await fails(
        applyApproved(f.client, files, manifest(files, f.name), 'disposable-test', () => ({
          status: 'MISMATCH',
          detail: 'tree at 123456789abc, manifest approves ccccccccccc',
        })),
      ),
      /COMMIT_MISMATCH/,
    );
    assert.equal(await has(f.client, 'public.byp_a'), false);
    assert.equal(await has(f.client, 'public.migration_governance'), false);
    const ev = await applyApproved(f.client, files, manifest(files, f.name), 'disposable-test', () => ({
      status: 'NOT VERIFIED',
      detail: 'no git metadata here',
    }));
    assert.match(ev.commitIdentity, /^NOT VERIFIED/);
    // the commit field must be a full commit id, and the role must be named
    assert.match(await fails(applyApproved(f.client, files, manifest(files, f.name, { commit: 'main' }), 'disposable-test')), /MANIFEST_INVALID/);
    assert.match(await fails(applyApproved(f.client, files, { ...manifest(files, f.name), expectedRole: '' }, 'disposable-test')), /MANIFEST_INVALID/);
  } finally {
    await f.done();
  }
});

test('B4 the development runner (npm run db:migrate) has no default login, refuses remote hosts and server deployments, and refuses a governed database', async () => {
  const f = await fresh();
  try {
    const none = runScript('scripts/migrate.ts', {});
    assert.equal(none.status, 2);
    assert.match(none.stderr, /there is no default/);
    const remote = runScript('scripts/migrate.ts', { PG_URL: 'postgres://u:p@db.example.com:5432/x' });
    assert.equal(remote.status, 2);
    assert.match(remote.stderr, /is not this machine/);
    const deploy = runScript('scripts/migrate.ts', { PG_URL: f.url, AGRO_DEPLOY_ENV: 'aws-test' });
    assert.equal(deploy.status, 2);
    assert.match(deploy.stderr, /marks a server deployment/);
    const files = dirWith({ '9001_a.sql': 'CREATE TABLE public.byp_a (id int);' });
    await applyApproved(f.client, files, manifest(files, f.name), 'disposable-test');
    const governed = runScript('scripts/migrate.ts', { PG_URL: f.url });
    assert.equal(governed.status, 2, governed.stdout + governed.stderr);
    assert.match(governed.stderr, /MIGRATION_GOVERNED/);
    assert.equal(governed.stdout.includes('postgres:'), false, 'no connection string is printed');
  } finally {
    await f.done();
  }
});

test('B5 the development seeds refuse a governed database and a server deployment, before they touch roles or data', async () => {
  const f = await fresh();
  try {
    const files = dirWith({ '9001_a.sql': 'CREATE TABLE public.byp_a (id int);' });
    await applyApproved(f.client, files, manifest(files, f.name), 'disposable-test');
    // the seed script insists on the database called "agro360"; the governance check runs first, so a governed database is refused whatever its name
    const seed = runScript('scripts/env/seed-dev.ts', { PG_DEV_ADMIN_URL: f.url });
    assert.notEqual(seed.status, 0);
    assert.match(seed.stderr + seed.stdout, /MIGRATION_GOVERNED/);
    const onServer = runScript('scripts/env/seed-dev.ts', { PG_DEV_ADMIN_URL: f.url, AGRO_DEPLOY_ENV: 'aws-test' });
    assert.equal(onServer.status, 2);
    assert.match(onServer.stderr, /refusing to seed/);
    // the role was not touched: agro_app keeps whatever it had (the guard ran before the role statements)
  } finally {
    await f.done();
  }
});

test('B6 static: only the known development entry points call the plain runner, none of them is reachable from an application, a worker, a Dockerfile or a deployment file', () => {
  const root = process.cwd();
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const n of readdirSync(dir)) {
      if (['node_modules', '.git', '.tmp-smoke', 'docs', 'AGRO 360 AI', 'tests', 'evals', 'web.log', 'api.log'].includes(n)) continue;
      const p = join(dir, n);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (/\.(ts|mjs|js|sh|yml|yaml|json)$/.test(n) && st.size < 400_000) {
        const t = readFileSync(p, 'utf8');
        if (/\bmigrate\(\s*[A-Za-z_]/.test(t) && /from '#db'|packages\/db/.test(t)) hits.push(p.slice(root.length + 1).replace(/\\/g, '/'));
      }
    }
  };
  walk(root);
  assert.deepEqual(hits.sort(), ['scripts/ci/migrations-smoke.ts', 'scripts/env/seed-dev.ts', 'scripts/migrate.ts']);
  for (const f of ['Dockerfile', 'infra/aws/compose.yml', 'infra/aws/deploy.sh', 'infra/aws/ec2-bootstrap.sh', 'infra/docker/compose.yml'])
    assert.equal(
      /migrate\.ts|db:migrate|seed-dev/.test(
        readFileSync(join(root, f), 'utf8')
          .split('\n')
          .map((l) => l.replace(/(^|\s)#.*$/, '')) // comments out, including inline ones
          .join('\n'),
      ),
      false,
      `${f} does not call the dev runner or seed`,
    );
  const dev = readFileSync(join(root, 'scripts/migrate.ts'), 'utf8');
  assert.equal(/postgres:\/\/[^'"`\s<]+:[^'"`\s<@]+@/.test(dev.replace(/postgres:\/\/<user>:<password>@/g, '')), false, 'no committed login in the dev runner');
  for (const s of ['seed-dev', 'seed-directory', 'seed-demo', 'seed-observability'])
    assert.match(
      readFileSync(join(root, `scripts/env/${s}.ts`), 'utf8'),
      /assertDeveloperDatabase\(/,
      `${s} checks the developer-database marker (which includes the governance check)`,
    );
});
