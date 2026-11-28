import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Pool, migrate } from '#db';
import { getAdminOps } from '../../scripts/ci/disposable-cluster.ts';
import { MIGRATIONS_DIR } from '../helpers/db.ts';
import { applyApproved, gitCommitCheck, readMigrationDir, validateManifest } from '../../scripts/ops/migration-control.ts';
import type { Manifest } from '../../scripts/ops/migration-control.ts';

// WP-T3b technical final fixes, phase 1: the FIRST-APPLY guard. Before a database has ever been through the approved workflow it has no governance marker; the development runner and the
// seeds must still refuse it unless it carries the developer-database marker of its owner. Every database here is a throw-away one on the disposable cluster (verified by its preflight).
const ops = await getAdminOps();
const made: string[] = [];
const dirs: string[] = [];
after(async () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  for (const n of made) if (ops.created().includes(n)) await ops.dropOwnDatabase(n);
});
async function fresh() {
  const name = `agro_test_fa${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await ops.ensureAppRole();
  await ops.createDatabase(name);
  made.push(name);
  const url = ops.urlFor(name);
  const pool = new Pool({ connectionString: url, max: 2 });
  return { name, url, pool };
}
const ENV_KEYS = ['PG_URL', 'PG_DEV_ADMIN_URL', 'AGRO_DEV_DB_TOKEN', 'AGRO_DEPLOY_ENV', 'AGRO_ALLOW_DEV_SEED'];
const env = (extra: Record<string, string>): NodeJS.ProcessEnv => {
  const e: NodeJS.ProcessEnv = { ...process.env };
  for (const k of ENV_KEYS) delete e[k];
  return { ...e, ...extra };
};
const node = (script: string, args: string[], extra: Record<string, string>) =>
  spawnSync(process.execPath, [script, ...args], { cwd: process.cwd(), env: env(extra), encoding: 'utf8', timeout: 180_000 });
const npm = (name: string, extra: Record<string, string>) =>
  spawnSync('npm', ['run', '--silent', name], { cwd: process.cwd(), env: env(extra), encoding: 'utf8', timeout: 180_000, shell: true });
const hasHistory = async (p: Pool) => (await p.query(`SELECT to_regclass('public.schema_migrations')::text AS t`)).rows[0]!.t !== null;
const mark = (url: string, db: string) => {
  const r = node('scripts/dev/mark-developer-database.ts', ['--database', db, '--i-own-this-database'], { PG_URL: url });
  const token = /AGRO_DEV_DB_TOKEN=([0-9a-f]{32})/.exec(r.stdout)?.[1];
  return { r, token };
};

test('FA1 no URL, no default login: refused before any connection (direct script and npm script)', () => {
  for (const r of [node('scripts/migrate.ts', [], {}), npm('db:migrate', {})]) {
    assert.equal(r.status, 2, r.stdout + r.stderr);
    assert.match(r.stdout + r.stderr, /there is no default/);
  }
});

test('FA2 localhost is not proof: an UNMARKED, ungoverned database reached as 127.0.0.1 is refused, by the direct script and by npm run db:migrate; nothing is applied', async () => {
  const f = await fresh();
  try {
    for (const r of [node('scripts/migrate.ts', [], { PG_URL: f.url }), npm('db:migrate', { PG_URL: f.url })]) {
      assert.equal(r.status, 2, r.stdout + r.stderr);
      assert.match(r.stderr, /DEVELOPER_DATABASE_UNVERIFIED/);
    }
    assert.equal(await hasHistory(f.pool), false, 'no migration history was created');
  } finally {
    await f.pool.end();
  }
});

test('FA3 a database that looks like a persistent one (full schema and history, no developer marker) is refused; so is one with a foreign comment and one with a wrong token', async () => {
  const f = await fresh();
  try {
    await migrate(f.pool, MIGRATIONS_DIR); // the state of a server database that was migrated before the approved workflow existed
    const before = (await f.pool.query(`SELECT count(*)::int AS n FROM public.schema_migrations`)).rows[0]!.n;
    const r = node('scripts/migrate.ts', [], { PG_URL: f.url, AGRO_DEV_DB_TOKEN: 'a'.repeat(32) });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /DEVELOPER_DATABASE_UNVERIFIED: this database does not carry/);
    await f.pool.query(`COMMENT ON DATABASE ${f.name} IS 'production replica, do not touch'`);
    const foreign = node('scripts/migrate.ts', [], { PG_URL: f.url, AGRO_DEV_DB_TOKEN: 'a'.repeat(32) });
    assert.equal(foreign.status, 2);
    const m = mark(f.url, f.name);
    assert.equal(m.r.status, 2, 'the marking tool does not overwrite another comment');
    assert.match(m.r.stderr, /not overwritten/);
    assert.equal((await f.pool.query(`SELECT count(*)::int AS n FROM public.schema_migrations`)).rows[0]!.n, before);
  } finally {
    await f.pool.end();
  }
});

test('FA4 the marked developer database of its owner is accepted (token must match); a remote host and a server deployment are refused even with a valid token', async () => {
  const f = await fresh();
  try {
    const m = mark(f.url, f.name);
    assert.equal(m.r.status, 0, m.r.stderr);
    assert.ok(m.token);
    const again = mark(f.url, f.name);
    assert.equal(again.token, m.token, 'marking twice reports the same token');
    assert.equal(node('scripts/migrate.ts', [], { PG_URL: f.url, AGRO_DEV_DB_TOKEN: 'b'.repeat(32) }).status, 2, 'a token that does not match');
    assert.equal(node('scripts/migrate.ts', [], { PG_URL: f.url, AGRO_DEV_DB_TOKEN: 'short' }).status, 2, 'a malformed token');
    const ok = node('scripts/migrate.ts', [], { PG_URL: f.url, AGRO_DEV_DB_TOKEN: m.token! });
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /applied: 0001_/);
    const viaNpm = npm('db:migrate', { PG_URL: f.url, AGRO_DEV_DB_TOKEN: m.token! });
    assert.equal(viaNpm.status, 0, viaNpm.stdout + viaNpm.stderr);
    assert.match(viaNpm.stdout, /applied: \(none\)/);
    const remote = node('scripts/migrate.ts', [], { PG_URL: f.url.replace('127.0.0.1', 'db.example.invalid'), AGRO_DEV_DB_TOKEN: m.token! });
    assert.equal(remote.status, 2);
    assert.match(remote.stderr, /is not this machine/);
    const server = node('scripts/migrate.ts', [], { PG_URL: f.url, AGRO_DEV_DB_TOKEN: m.token!, AGRO_DEPLOY_ENV: 'aws-test' });
    assert.equal(server.status, 2);
    assert.match(server.stderr, /marks a server deployment/);
  } finally {
    await f.pool.end();
  }
});

test('FA5 a governed database is refused even when it is ALSO marked and the token matches (the governance marker wins)', async () => {
  const f = await fresh();
  try {
    const m = mark(f.url, f.name);
    const d = mkdtempSync(join(tmpdir(), 'agro-fa-'));
    dirs.push(d);
    writeFileSync(join(d, '9001_a.sql'), 'CREATE TABLE public.fa_a (id int);');
    const files = readMigrationDir(d);
    const c = await f.pool.connect();
    try {
      const manifest: Manifest = {
        schema: 1,
        environment: 'disposable-test',
        expectedDatabase: f.name,
        expectedRole: 'postgres',
        commit: 'f'.repeat(40),
        authorization: {
          approvedBy: 'fa-test',
          role: 'test',
          reference: 'fa-5',
          date: '2026-11-27',
          allowSuperuser: true,
          superuserReason: 'disposable cluster only',
        },
        migrations: files.map((x) => ({ file: x.file, sha256: x.sha256 })),
      };
      await applyApproved(c, files, manifest, 'disposable-test');
    } finally {
      c.release();
    }
    const r = node('scripts/migrate.ts', [], { PG_URL: f.url, AGRO_DEV_DB_TOKEN: m.token! });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /MIGRATION_GOVERNED/);
    // and the marking tool refuses a governed database too
    const again = node('scripts/dev/mark-developer-database.ts', ['--database', f.name, '--i-own-this-database'], { PG_URL: f.url });
    assert.equal(again.status, 2);
    assert.match(again.stderr, /MIGRATION_GOVERNED/);
  } finally {
    await f.pool.end();
  }
});

test('FA6 the seeds refuse an unmarked database BEFORE they touch a role: the application role password is unchanged', async () => {
  const f = await fresh();
  try {
    const pw = async () => (await f.pool.query(`SELECT rolpassword FROM pg_authid WHERE rolname = 'agro_app'`)).rows[0]!.rolpassword as string;
    const before = await pw();
    const r = node('scripts/env/seed-dev.ts', [], { PG_DEV_ADMIN_URL: f.url });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout + r.stderr, /DEVELOPER_DATABASE_UNVERIFIED/);
    assert.equal(await pw(), before, 'the role was not altered');
    assert.equal(await hasHistory(f.pool), false);
    for (const s of ['seed-observability', 'seed-directory']) {
      const x = node(`scripts/env/${s}.ts`, [], { PG_DEV_ADMIN_URL: f.url });
      assert.notEqual(x.status, 0, s);
    }
  } finally {
    await f.pool.end();
  }
});

test('FA7 the marking tool refuses without PG_URL, on a remote host, on a server deployment, without the explicit flags, and when --database names another database', async () => {
  const f = await fresh();
  try {
    const t = 'scripts/dev/mark-developer-database.ts';
    assert.equal(node(t, ['--database', f.name, '--i-own-this-database'], {}).status, 2);
    assert.equal(node(t, ['--database', f.name, '--i-own-this-database'], { PG_URL: f.url.replace('127.0.0.1', 'db.example.invalid') }).status, 2);
    assert.equal(node(t, ['--database', f.name, '--i-own-this-database'], { PG_URL: f.url, AGRO_DEPLOY_ENV: 'aws-test' }).status, 2);
    assert.equal(node(t, ['--database', f.name], { PG_URL: f.url }).status, 2, 'without --i-own-this-database');
    const wrong = node(t, ['--database', 'agro360', '--i-own-this-database'], { PG_URL: f.url });
    assert.equal(wrong.status, 2);
    assert.match(wrong.stderr, /but --database says "agro360"/);
    const c = (await f.pool.query(`SELECT pg_catalog.shobj_description(oid, 'pg_database') AS c FROM pg_database WHERE datname = current_database()`)).rows[0]!
      .c;
    assert.equal(c, null, 'nothing was written by the refused runs');
  } finally {
    await f.pool.end();
  }
});

test('FA8 approved tool: forged or incomplete approval metadata is refused; the commit identity check catches uncommitted, unexpected and changed files (a real git repository)', () => {
  const base = (over: Partial<Manifest> = {}, auth: Record<string, unknown> = {}): unknown => ({
    schema: 1,
    environment: 'x',
    expectedDatabase: 'd',
    expectedRole: 'r',
    commit: 'a'.repeat(40),
    authorization: { approvedBy: 'A', role: 'Database Owner', reference: 'REF-1', date: '2026-11-27', ...auth },
    migrations: [{ file: '0001_a.sql', sha256: 'b'.repeat(64) }],
    ...over,
  });
  for (const bad of [
    base({}, { approvedBy: '   ' }),
    base({}, { reference: '' }),
    base({}, { allowSuperuser: true }),
    base({ expectedRole: '' }),
    base({ commit: 'HEAD' }),
  ])
    assert.equal(validateManifest(bad).manifest, null, JSON.stringify(bad).slice(0, 120));
  // a real repository
  const repo = mkdtempSync(join(tmpdir(), 'agro-fa-git-'));
  dirs.push(repo);
  const g = (...a: string[]) => execFileSync('git', ['-c', 'user.email=t@example.invalid', '-c', 'user.name=t', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  g('init', '-q');
  mkdirSync(join(repo, 'database', 'migrations'), { recursive: true });
  const sql = 'CREATE TABLE public.t (id int);\n';
  writeFileSync(join(repo, 'database', 'migrations', '0001_a.sql'), sql);
  g('add', 'database/migrations/0001_a.sql');
  g('commit', '-q', '-m', 'm');
  const head = g('rev-parse', 'HEAD');
  const m = (commit = head, sha = createHash('sha256').update(sql).digest('hex')) =>
    base({ commit, migrations: [{ file: '0001_a.sql', sha256: sha }] }) as Manifest;
  assert.equal(gitCommitCheck(repo, m())().status, 'VERIFIED');
  assert.equal(gitCommitCheck(repo, m('c'.repeat(40)))().status, 'MISMATCH', 'another commit');
  assert.equal(gitCommitCheck(repo, m(head, 'd'.repeat(64)))().status, 'MISMATCH', 'the approved checksum is not the committed content');
  writeFileSync(join(repo, 'database', 'migrations', '0002_unexpected.sql'), 'SELECT 1;\n');
  assert.match(gitCommitCheck(repo, m())().detail, /uncommitted changes/, 'an unexpected, untracked migration file');
  rmSync(join(repo, 'database', 'migrations', '0002_unexpected.sql'));
  writeFileSync(join(repo, 'database', 'migrations', '0001_a.sql'), sql + '-- edited after approval\n');
  assert.equal(gitCommitCheck(repo, m())().status, 'MISMATCH', 'a modified, uncommitted migration');
  const noGit = mkdtempSync(join(tmpdir(), 'agro-fa-nogit-'));
  dirs.push(noGit);
  assert.equal(gitCommitCheck(noGit, m())().status, 'NOT VERIFIED', 'no git metadata: recorded, not trusted');
});
