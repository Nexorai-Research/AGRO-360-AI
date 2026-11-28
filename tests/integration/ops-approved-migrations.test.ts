import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, migrate } from '#db';
import { getAdminOps } from '../../scripts/ci/disposable-cluster.ts';
import { MIGRATIONS_DIR } from '../helpers/db.ts';
import {
  applyApproved,
  candidateManifest,
  loadApplied,
  nonAtomicConstructs,
  preflight,
  readMigrationDir,
  validateManifest,
} from '../../scripts/ops/migration-control.ts';
import type { Manifest, MigrationFile } from '../../scripts/ops/migration-control.ts';

// WP-T3b deployment safety: controlled, approved migrations (scripts/ops/migration-control.ts). Every database here is a throw-away one on the disposable cluster.
const ops = await getAdminOps();
const COMMIT = 'a'.repeat(40);
const dirs: string[] = [];
const made: string[] = [];
after(async () => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
  for (const n of made) if (ops.created().includes(n)) await ops.dropOwnDatabase(n);
});

async function fresh() {
  const name = `agro_test_ops${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await ops.ensureAppRole();
  await ops.createDatabase(name);
  made.push(name);
  const pool = new Pool({ connectionString: ops.urlFor(name), max: 2 });
  const client = await pool.connect();
  return {
    name,
    client,
    pool,
    async done() {
      client.release();
      await pool.end();
    },
  };
}
function dirWith(files: Record<string, string>): MigrationFile[] {
  const d = mkdtempSync(join(tmpdir(), 'agro-mig-'));
  dirs.push(d);
  for (const [n, sql] of Object.entries(files)) writeFileSync(join(d, n), sql);
  return readMigrationDir(d);
}
const approve = (files: MigrationFile[], db: string, over: Partial<Manifest> = {}, auth: Partial<NonNullable<Manifest['authorization']>> = {}): Manifest => ({
  schema: 1,
  environment: 'disposable-test',
  expectedDatabase: db,
  expectedRole: 'postgres',
  commit: COMMIT,
  authorization: {
    approvedBy: 'test-approver',
    role: 'test',
    reference: 'ops-test',
    date: '2026-11-27',
    allowSuperuser: true,
    superuserReason: 'disposable cluster only',
    ...auth,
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
const tableExists = async (c: { query: (s: string) => Promise<{ rows: Array<Record<string, unknown>> }> }, t: string) =>
  (await c.query(`SELECT to_regclass('${t}')::text AS t`)).rows[0]!.t !== null;

test('a candidate manifest is not an approval: it carries no authorization and nothing can be applied with it', async () => {
  const files = dirWith({ '9001_a.sql': 'CREATE TABLE public.ops_a (id int);' });
  const cand = candidateManifest(files, new Map(), 'disposable-test', 'x', COMMIT, 'postgres');
  assert.equal(cand.authorization, null);
  assert.equal(cand.migrations.length, 1);
  const v = validateManifest(cand);
  assert.equal(v.manifest, null);
  assert.ok(v.problems.some((p) => p.code === 'NOT_AUTHORIZED'));
  const bad = [
    { ...approve(files, 'x'), commit: 'main' },
    { ...approve(files, 'x'), schema: 2 },
    { ...approve(files, 'x'), migrations: [] },
    approve(files, 'x', {}, { approvedBy: '' }),
    approve(files, 'x', {}, { allowSuperuser: true, superuserReason: 'short' }),
  ];
  for (const m of bad) assert.equal(validateManifest(m).manifest, null, JSON.stringify(m).slice(0, 80));
});

test('a file that merely exists is never applied: every pending file must be approved, with its checksum', async () => {
  const f = await fresh();
  try {
    const files = dirWith({ '9001_a.sql': 'CREATE TABLE public.ops_a (id int);', '9002_b.sql': 'CREATE TABLE public.ops_b (id int);' });
    const onlyFirst = approve(files.slice(0, 1), f.name);
    assert.match(await fails(applyApproved(f.client, files, onlyFirst, 'disposable-test')), /UNAPPROVED_PENDING: 9002_b\.sql/);
    assert.equal(await tableExists(f.client, 'public.ops_a'), false, 'nothing was applied, not even the approved file');
    // a changed file no longer matches its approval
    const tampered = dirWith({ '9001_a.sql': 'CREATE TABLE public.ops_a (id int, evil text);', '9002_b.sql': 'CREATE TABLE public.ops_b (id int);' });
    assert.match(await fails(applyApproved(f.client, tampered, approve(files, f.name), 'disposable-test')), /MANIFEST_CHECKSUM_MISMATCH: 9001_a\.sql/);
    // a manifest naming a file that is not there
    const ghost = approve(files, f.name, { migrations: [...approve(files, f.name).migrations, { file: '9003_ghost.sql', sha256: 'b'.repeat(64) }] });
    assert.match(await fails(applyApproved(f.client, files, ghost, 'disposable-test')), /MANIFEST_FILE_MISSING: 9003_ghost\.sql/);
    // order must be the order of application
    const rev = approve(files, f.name);
    rev.migrations.reverse();
    assert.match(await fails(applyApproved(f.client, files, rev, 'disposable-test')), /MANIFEST_ORDER/);
  } finally {
    await f.done();
  }
});

test('the target is identified before anything is applied: environment, database name and a superuser login must all match what the manifest approves', async () => {
  const f = await fresh();
  try {
    const files = dirWith({ '9001_a.sql': 'CREATE TABLE public.ops_a (id int);' });
    assert.match(await fails(applyApproved(f.client, files, approve(files, f.name), 'production')), /ENVIRONMENT_MISMATCH/);
    assert.match(await fails(applyApproved(f.client, files, approve(files, 'agro360'), 'disposable-test')), /DATABASE_MISMATCH: connected to "agro_test_ops/);
    const noSu = approve(files, f.name, {}, { allowSuperuser: false });
    assert.match(await fails(applyApproved(f.client, files, noSu, 'disposable-test')), /SUPERUSER_REFUSED/);
    assert.equal(await tableExists(f.client, 'public.ops_a'), false);
  } finally {
    await f.done();
  }
});

test('all or nothing: when the second approved file fails, the first is rolled back too (the plain runner would keep it)', async () => {
  const f = await fresh();
  try {
    const files = dirWith({
      '9001_a.sql': 'CREATE TABLE public.ops_a (id int);',
      '9002_b.sql': 'CREATE TABLE public.ops_b (id int); SELECT * FROM public.does_not_exist;',
    });
    const msg = await fails(applyApproved(f.client, files, approve(files, f.name), 'disposable-test'));
    assert.match(msg, /MIGRATION_FAILED: 9002_b\.sql/);
    assert.match(msg, /the whole batch is rolled back/);
    assert.equal(await tableExists(f.client, 'public.ops_a'), false, 'the first file was rolled back');
    assert.equal(await tableExists(f.client, 'public.ops_b'), false);
    assert.equal((await loadApplied(f.client)).size, 0, 'no history row was written');
    // contrast, to document the behaviour of the plain runner that deploy.sh used to call: it commits file by file and leaves a partial state
    const g = await fresh();
    try {
      const d = mkdtempSync(join(tmpdir(), 'agro-plain-'));
      dirs.push(d);
      writeFileSync(join(d, '9001_a.sql'), 'CREATE TABLE public.ops_a (id int);');
      writeFileSync(join(d, '9002_b.sql'), 'SELECT * FROM public.does_not_exist;');
      await assert.rejects(migrate(g.pool, d), /MIGRATION_FAILED: 9002_b\.sql/);
      assert.equal(await tableExists(g.client, 'public.ops_a'), true, 'plain runner: the first file stays applied (partial state)');
      assert.equal((await loadApplied(g.client)).size, 1);
    } finally {
      await g.done();
    }
  } finally {
    await f.done();
  }
});

test('a successful batch is applied in one transaction, recorded with its checksums, evidence is returned, and a repeat applies nothing', async () => {
  const f = await fresh();
  try {
    const files = dirWith({ '9001_a.sql': 'CREATE TABLE public.ops_a (id int);', '9002_b.sql': 'CREATE TABLE public.ops_b (id int);' });
    const m = approve(files, f.name);
    const ev = await applyApproved(f.client, files, m, 'disposable-test');
    assert.deepEqual(
      ev.applied.map((a) => a.file),
      ['9001_a.sql', '9002_b.sql'],
    );
    assert.equal(ev.database, f.name);
    assert.equal(ev.approvedBy, 'test-approver');
    assert.equal(ev.commit, COMMIT);
    assert.equal(JSON.stringify(ev).includes('postgres://'), false, 'no connection string in the evidence');
    const stored = await loadApplied(f.client);
    for (const x of files) assert.equal(stored.get(x.file), x.sha256, 'the stored checksum is the one the plain runner would store');
    const again = await applyApproved(f.client, files, m, 'disposable-test');
    assert.deepEqual(again.applied, []);
    assert.deepEqual(again.skipped, ['9001_a.sql', '9002_b.sql']);
    // an applied file that changes afterwards is refused before anything is touched
    const changed = dirWith({
      '9001_a.sql': 'CREATE TABLE public.ops_a (id int, changed int);',
      '9002_b.sql': 'CREATE TABLE public.ops_b (id int);',
      '9003_c.sql': 'CREATE TABLE public.ops_c (id int);',
    });
    assert.match(
      await fails(applyApproved(f.client, changed, approve(changed, f.name), 'disposable-test')),
      /CHECKSUM_MISMATCH: 9001_a\.sql was changed after it was applied/,
    );
    assert.equal(await tableExists(f.client, 'public.ops_c'), false);
  } finally {
    await f.done();
  }
});

test('duplicate version numbers and constructs that cannot be atomic are found by the preflight, before anything runs', async () => {
  const dup = dirWith({ '9010_a.sql': 'SELECT 1;', '9010_b.sql': 'SELECT 2;' });
  assert.ok(preflight(dup, new Map(), null).problems.some((p) => p.code === 'DUPLICATE_VERSION_PREFIX'));
  const conc = dirWith({
    '9020_x.sql': 'CREATE INDEX CONCURRENTLY i ON public.t (a);',
    '9021_y.sql': 'BEGIN;\nSELECT 1;\nCOMMIT;',
    '9022_z.sql': '-- CONCURRENTLY in a comment is fine\nSELECT 1;',
  });
  const r = preflight(conc, new Map(), null);
  assert.deepEqual(
    r.problems.filter((p) => p.code === 'NOT_ATOMIC').map((p) => p.message.split(' ')[0]),
    ['9020_x.sql', '9021_y.sql'],
  );
  assert.equal(nonAtomicConstructs('VACUUM public.t;').length, 1, 'VACUUM cannot run in a transaction');
  // a recorded version that has no file here (another branch applied it) is a warning, not a stop
  const w = preflight(dirWith({ '9030_q.sql': 'SELECT 1;' }), new Map([['0078_m15_assistant_conversations.sql', 'c'.repeat(64)]]), null);
  assert.ok(w.warnings.some((x) => x.code === 'APPLIED_WITHOUT_FILE'));
});

test('clean install of the real repository through the approved path equals the plain runner; and a database at the state before WP-T3b upgrades through 0100 then 0101 in approved batches', async () => {
  const all = readMigrationDir(MIGRATIONS_DIR);
  assert.equal(
    preflight(all, new Map(), null).problems.length,
    0,
    `every repository migration can run in a batch: ${JSON.stringify(preflight(all, new Map(), null).problems)}`,
  );
  const a = await fresh();
  const b = await fresh();
  try {
    // clean install, one approved batch
    const ev = await applyApproved(a.client, all, approve(all, a.name), 'disposable-test');
    assert.equal(ev.applied.length, all.length);
    // the same repository through the plain runner gives the same history
    await migrate(b.pool, MIGRATIONS_DIR);
    const [ha, hb] = [await loadApplied(a.client), await loadApplied(b.client)];
    assert.deepEqual([...ha].sort(), [...hb].sort(), 'same versions, same checksums');
  } finally {
    await a.done();
    await b.done();
  }
  // upgrade path: the state before WP-T3b, then the forward steps (0100, then 0101) as separate approved batches
  const c = await fresh();
  try {
    const before = all.filter((f) => f.file < '0099');
    const f0100 = all.filter((f) => f.file.startsWith('0100_'));
    const f0101 = all.filter((f) => f.file.startsWith('0101_'));
    assert.ok(before.length > 90 && f0100.length === 1 && f0101.length === 1);
    await applyApproved(c.client, before, approve(before, c.name), 'disposable-test');
    assert.equal(await tableExists(c.client, 'ai.assistant_write_proposal'), false);
    // with the whole directory visible, only the approved subset is allowed: the rest is pending and unapproved
    assert.match(await fails(applyApproved(c.client, all, approve(f0100, c.name), 'disposable-test')), /UNAPPROVED_PENDING: 0101_/);
    await applyApproved(
      c.client,
      all.filter((f) => f.file <= '0100_zzz'),
      approve(f0100, c.name),
      'disposable-test',
    );
    assert.equal(await tableExists(c.client, 'ai.assistant_write_proposal'), true);
    assert.equal(await tableExists(c.client, 'ai.assistant_write_proposal_executed_without_event'), false, '0101 is not there yet');
    const ev = await applyApproved(c.client, all, approve(f0101, c.name), 'disposable-test');
    assert.deepEqual(
      ev.applied.map((x) => x.file),
      [f0101[0]!.file],
    );
    assert.equal(await tableExists(c.client, 'ai.assistant_write_proposal_executed_without_event'), true);
  } finally {
    await c.done();
  }
});
