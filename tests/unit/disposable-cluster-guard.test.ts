import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import {
  CONFIRM_ENV,
  CONFIRM_VALUE,
  MARKER_DB,
  TOKEN_ENV,
  UnsafeClusterError,
  buildAdminStatement,
  openAdminOps,
  preflight,
} from '../../scripts/ci/disposable-cluster.ts';
import type { AdminOperation, OpenOptions, PreflightRecord, Probe } from '../../scripts/ci/disposable-cluster.ts';
import { isThrowawayDbName } from '../../scripts/ci/db-names.ts';

// WP-01 (Prompt 05B Report 3): the guard must refuse an unsafe target BEFORE any setup statement. Everything here runs against a FAKE server: no database, no network, no container.
// Statement names that the static scan (N16) forbids elsewhere are assembled from parts so that this file does not trip it.
const root = join(import.meta.dirname, '..', '..');
const LOCAL = ['local', 'host'].join(''); // assembled so the unit-test standard (no real service address) is not tripped by fake-server URLs
const TOKEN = 'a'.repeat(32);
const URL_OK = 'postgres://postgres:postgres@127.0.0.1:55433/postgres';
const ENV_OK = { [CONFIRM_ENV]: CONFIRM_VALUE, [TOKEN_ENV]: TOKEN };
const resolveLoopback = async (): Promise<string[]> => ['127.0.0.1'];

interface FakeOpts {
  databases?: { name: string; comment?: string | null }[];
  roles?: { name: string; login: boolean; superuser: boolean }[];
  failOn?: 'connect' | 'version' | 'databases' | 'roles';
  version?: string;
  sessionUser?: string;
  sessionSuper?: boolean;
  hang?: 'databases';
}
function fakeServer(o: FakeOpts = {}) {
  const sent: string[] = [];
  let connects = 0;
  const databases = o.databases ?? [{ name: 'postgres' }, { name: 'template0' }, { name: 'template1' }, { name: MARKER_DB, comment: TOKEN }];
  const roles = o.roles ?? [{ name: 'postgres', login: true, superuser: true }];
  const connect = async (): Promise<Probe> => {
    connects++;
    if (o.failOn === 'connect') throw new Error('connection refused');
    return {
      async query(text: string) {
        sent.push(text);
        if (/version\(\)/.test(text)) {
          if (o.failOn === 'version') throw new Error('probe failed');
          return { rows: [{ v: o.version ?? 'PostgreSQL 16.4 (fake)' }] };
        }
        if (/SELECT oid::text/.test(text)) return { rows: [{ oid: '1001' }] }; // identity of a database this fake pretends to have just created
        if (/current_user/.test(text)) return { rows: [{ u: o.sessionUser ?? 'postgres', su: (o.sessionSuper ?? true) ? 'on' : 'off' }] };
        if (/pg_database d/.test(text)) {
          if (o.hang === 'databases') return new Promise(() => undefined);
          if (o.failOn === 'databases') throw new Error('probe failed');
          return { rows: databases.map((d) => ({ name: d.name, comment: d.comment ?? null })) };
        }
        if (/pg_roles/.test(text)) {
          if (o.failOn === 'roles') throw new Error('probe failed');
          return { rows: roles.map((r) => ({ name: r.name, login: r.login, superuser: r.superuser })) };
        }
        return { rows: [] };
      },
      async end() {},
    };
  };
  return { connect, sent, connects: () => connects };
}
const run = (url: string, env: Record<string, string | undefined>, srv = fakeServer(), extra: Partial<Parameters<typeof preflight>[0]> = {}) =>
  preflight({ url, env, connect: srv.connect, resolve: resolveLoopback, timeoutMs: 200, ...extra }).then((record) => ({ record, srv }));

/** A refusal must (i) name the failed control, (ii) send no write/setup statement, (iii) only ever issue read-only probes. */
function assertRefused(r: { record: PreflightRecord; srv: ReturnType<typeof fakeServer> }, control: string): void {
  assert.equal(r.record.verdict, 'REFUSED');
  assert.match(r.record.reason ?? '', new RegExp(`^${control}:`));
  for (const s of r.srv.sent) assert.match(s.trim(), /^SELECT /i, `only read-only probes may be sent, got: ${s}`);
}

test('N1: an unapproved host is refused before any connection is opened', async () => {
  for (const host of ['db.internal.example', '10.0.0.5', 'host.docker.internal', 'mydb.cluster-x.rds.amazonaws.com']) {
    const r = await run(`postgres://postgres:postgres@${host}:5432/postgres`, ENV_OK);
    assert.equal(r.record.verdict, 'REFUSED', host);
    assert.match(r.record.reason ?? '', /^P[28]:/, host);
    assert.equal(r.srv.connects(), 0, `no connection for ${host}`);
    assert.deepEqual(r.srv.sent, []);
  }
});

test('N2: a name that resolves to a non-loopback address is refused before connecting', async () => {
  const r = await run(`postgres://postgres:postgres@${LOCAL}:55433/postgres`, ENV_OK, fakeServer(), { resolve: async () => ['10.1.2.3'] });
  assertRefused(r, 'P3');
  assert.equal(r.srv.connects(), 0);
  const none = await run(`postgres://postgres:postgres@${LOCAL}:55433/postgres`, ENV_OK, fakeServer(), { resolve: async () => [] });
  assertRefused(none, 'P3');
});

test('N3/N4: missing or wrong confirmation is refused before connecting', async () => {
  const missing = await run(URL_OK, { [TOKEN_ENV]: TOKEN });
  assertRefused(missing, 'P1');
  assert.equal(missing.srv.connects(), 0);
  for (const wrong of ['true', '1', 'disposable', `${CONFIRM_VALUE} `]) {
    const r = await run(URL_OK, { ...ENV_OK, [CONFIRM_ENV]: wrong });
    assertRefused(r, 'P1');
    assert.equal(r.srv.connects(), 0, wrong);
  }
});

test('N5: a cluster without the marker database is refused', async () => {
  const r = await run(URL_OK, ENV_OK, fakeServer({ databases: [{ name: 'postgres' }, { name: 'template0' }, { name: 'template1' }] }));
  assertRefused(r, 'P5');
  assert.equal(r.record.marker, 'missing');
});

test('N6: a missing or different cluster token is refused', async () => {
  assertRefused(await run(URL_OK, { [CONFIRM_ENV]: CONFIRM_VALUE }), 'P6');
  assertRefused(await run(URL_OK, { ...ENV_OK, [TOKEN_ENV]: 'b'.repeat(32) }), 'P6');
  assertRefused(
    await run(URL_OK, { ...ENV_OK, [TOKEN_ENV]: 'not-hex' }, fakeServer({ databases: [{ name: 'postgres' }, { name: MARKER_DB, comment: 'not-hex' }] })),
    'P6',
  );
});

test('N7/N8/N9: a cluster holding the development, a staging or a production-like database is refused', async () => {
  for (const name of ['agro360', 'agro_staging', 'agro_prod', 'production_db', 'customers']) {
    const dbs = [{ name: 'postgres' }, { name: 'template0' }, { name: 'template1' }, { name: MARKER_DB, comment: TOKEN }, { name }];
    const r = await run(URL_OK, ENV_OK, fakeServer({ databases: dbs }));
    assertRefused(r, 'P7');
    assert.ok(r.record.reason?.includes(name), name);
  }
  // leftovers of earlier test runs are fine
  const ok = await run(
    URL_OK,
    ENV_OK,
    fakeServer({
      databases: [
        { name: 'postgres' },
        { name: MARKER_DB, comment: TOKEN },
        { name: 'agro_test_abc123' },
        { name: 'agro_upg_x1' },
        { name: 'agro_ci_template' },
      ],
    }),
  );
  assert.equal(ok.record.verdict, 'SAFE');
});

test('N8b (P8): a development/staging/production/cloud looking host, database or user is refused before connecting', async () => {
  for (const u of [
    'postgres://postgres:postgres@127.0.0.1:55433/agro_prod',
    'postgres://prod_admin:x@127.0.0.1:55433/postgres',
    'postgres://postgres:x@localhost.staging.example/postgres',
  ]) {
    const r = await run(u, ENV_OK);
    assert.equal(r.record.verdict, 'REFUSED', u);
    assert.match(r.record.reason ?? '', /^P[28]:/, u);
    assert.equal(r.srv.connects(), 0, u);
  }
});

test('N10: an unexpected login role or a second superuser (shared instance) is refused', async () => {
  const extra = [
    { name: 'postgres', login: true, superuser: true },
    { name: 'alice', login: true, superuser: false },
  ];
  assertRefused(await run(URL_OK, ENV_OK, fakeServer({ roles: extra })), 'P9');
  const twoSupers = [
    { name: 'postgres', login: true, superuser: true },
    { name: 'agro_app', login: false, superuser: true },
  ];
  assertRefused(await run(URL_OK, ENV_OK, fakeServer({ roles: twoSupers })), 'P9');
  const noSuper = [{ name: 'postgres', login: true, superuser: false }];
  assertRefused(await run(URL_OK, ENV_OK, fakeServer({ roles: noSuper })), 'P9');
});

test('N11: a failed or hanging probe, or a failed connection, is REFUSED (fail closed)', async () => {
  for (const failOn of ['connect', 'version', 'databases', 'roles'] as const) {
    const r = await run(URL_OK, ENV_OK, fakeServer({ failOn }));
    assertRefused(r, 'P10');
  }
  const hang = await run(URL_OK, ENV_OK, fakeServer({ hang: 'databases' }), { timeoutMs: 30 });
  assertRefused(hang, 'P10');
  assert.match(hang.record.reason ?? '', /timed out/);
});

test('N12: only the three approved roles can be managed, and only two of them are given a login by the tooling', () => {
  for (const role of ['postgres', 'alice', 'agro_app', 'agro_relay; DROP', '']) {
    if (role === 'agro_app') continue; // agro_app has its own fixed operation
    assert.throws(() => buildAdminStatement({ kind: 'enableLogin', role }), /not an approved role/, role);
  }
  assert.match(buildAdminStatement({ kind: 'enableLogin', role: 'agro_relay' }), /^ALTER ROLE agro_relay LOGIN PASSWORD 'agro_relay_dev'$/);
  assert.match(buildAdminStatement({ kind: 'enableLogin', role: 'agro_platform' }), /^ALTER ROLE agro_platform LOGIN PASSWORD 'agro_platform_dev'$/);
  const app = buildAdminStatement({ kind: 'ensureAppRole' });
  assert.match(app, /agro_app/);
  assert.doesNotMatch(app, /(?<!NO)SUPERUSER/);
  assert.match(app, /NOSUPERUSER NOBYPASSRLS/);
});

test('N13: prohibited or unknown administrative operations fail before any SQL exists', () => {
  const bad: unknown[] = [
    { kind: 'alter' + 'System' },
    { kind: 'raw', sql: 'ALTER ' + 'SYSTEM SET x = 1' },
    { kind: 'createDatabase', name: 'agro360' },
    { kind: 'createDatabase', name: 'agro_test_x', template: 'agro360' },
    { kind: 'dropDatabase', name: 'postgres' },
    { kind: 'dropDatabase', name: 'agro360' },
    { kind: 'dropDatabase', name: 'agro_test_x"; DROP DATABASE postgres; --' },
    { kind: 'createRole', name: 'x', superuser: true },
  ];
  for (const op of bad) assert.throws(() => buildAdminStatement(op as AdminOperation), /refusing/, JSON.stringify(op));
  // every statement the closed interface can build is free of the prohibited statement kinds
  const ok = [
    buildAdminStatement({ kind: 'createDatabase', name: 'agro_test_x1' }),
    buildAdminStatement({ kind: 'createDatabase', name: 'agro_test_x2', template: 'agro_ci_template' }),
    buildAdminStatement({ kind: 'dropDatabase', name: 'agro_upg_x3' }),
    buildAdminStatement({ kind: 'ensureAppRole' }),
  ].join('\n');
  assert.doesNotMatch(ok, /ALTER\s+SYSTEM|ALTER\s+DATABASE|(?<!NO)SUPERUSER/i);
  assert.equal((ok.match(/ALTER\s+ROLE\s+(\w+)/gi) ?? []).join(',').toLowerCase(), 'alter role agro_app', 'the only role statement is the fixed agro_app one');
});

test('N14: only a database created by this process can be dropped', async () => {
  const srv = fakeServer();
  const ops = await openAdminOps({ url: URL_OK, env: ENV_OK, connect: srv.connect, resolve: resolveLoopback, log: () => undefined } satisfies OpenOptions);
  const before = srv.sent.length;
  await assert.rejects(ops.dropOwnDatabase('agro_test_never_created'), /not created by this process/);
  await assert.rejects(ops.dropOwnDatabase('agro360'), /not created by this process/);
  assert.equal(srv.sent.length, before, 'nothing was sent for the refused drops');
  await ops.createDatabase('agro_test_mine1');
  assert.deepEqual(ops.created(), ['agro_test_mine1']);
  await ops.dropOwnDatabase('agro_test_mine1');
  assert.match(srv.sent.at(-1) ?? '', /^DROP DATABASE IF EXISTS "agro_test_mine1" WITH \(FORCE\)$/);
  assert.deepEqual(ops.created(), []);
  await assert.rejects(ops.recreateTemplate('agro_test_not_a_template'), /agro_ci_/);
});

// ---- N14 ownership: several simulated processes share ONE stateful fake cluster (no database, no network) ----------------------------------------------------------------
interface ClusterOpts {
  /** databases that already exist and that nobody in this test created (unknown origin) */
  seed?: string[];
  hideOid?: boolean;
  failCreate?: string;
  failDrop?: string;
  /** runs right after the nth DROP of the cluster was applied (e.g. another process re-creates the freed name) */
  onDrop?: (name: string, nth: number, c: { create(n: string): void }) => void;
}
function statefulCluster(o: ClusterOpts = {}) {
  let nextOid = 16384;
  let drops = 0;
  const dbs = new Map<string, { oid: number; comment: string | null }>();
  for (const n of ['postgres', 'template0', 'template1']) dbs.set(n, { oid: nextOid++, comment: null });
  dbs.set(MARKER_DB, { oid: nextOid++, comment: TOKEN });
  for (const n of o.seed ?? []) dbs.set(n, { oid: nextOid++, comment: null });
  const log: { who: string; sql: string }[] = [];
  const connectAs = (who: string) => async (): Promise<Probe> => ({
    async query(text: string, values?: unknown[]) {
      log.push({ who, sql: text });
      if (/version\(\)/.test(text)) return { rows: [{ v: 'PostgreSQL 16.4 (fake)' }] };
      if (/current_user/.test(text)) return { rows: [{ u: 'postgres', su: 'on' }] };
      if (/pg_database d/.test(text)) return { rows: [...dbs].map(([name, d]) => ({ name, comment: d.comment })) };
      if (/pg_roles/.test(text)) return { rows: [{ name: 'postgres', login: true, superuser: true }] };
      const name = String(values?.[0] ?? '');
      if (/SELECT 1 AS x FROM pg_database/.test(text)) return { rows: dbs.has(name) ? [{ x: 1 }] : [] };
      if (/SELECT oid::text/.test(text)) return { rows: dbs.has(name) && !o.hideOid ? [{ oid: String(dbs.get(name)?.oid) }] : [] };
      const c = /^CREATE DATABASE "([^"]+)"/.exec(text);
      if (c) {
        const n = c[1] ?? '';
        if (o.failCreate === n) throw new Error('create failed');
        if (dbs.has(n)) throw Object.assign(new Error('database already exists'), { code: '42P04' });
        await Promise.resolve(); // yield, so that concurrent callers really interleave
        if (dbs.has(n)) throw Object.assign(new Error('database already exists'), { code: '42P04' });
        dbs.set(n, { oid: nextOid++, comment: null });
        return { rows: [] };
      }
      const d = /^DROP DATABASE IF EXISTS "([^"]+)" WITH \(FORCE\)$/.exec(text);
      if (d) {
        const n = d[1] ?? '';
        if (o.failDrop === n) throw new Error('drop failed');
        dbs.delete(n);
        o.onDrop?.(n, ++drops, { create: (x) => dbs.set(x, { oid: nextOid++, comment: null }) });
        return { rows: [] };
      }
      throw new Error(`unexpected statement: ${text}`);
    },
    async end() {},
  });
  const process = (who: string) =>
    openAdminOps({ url: URL_OK, env: ENV_OK, connect: connectAs(who), resolve: resolveLoopback, log: () => undefined } satisfies OpenOptions);
  return {
    process,
    dbs,
    oid: (n: string) => dbs.get(n)?.oid,
    drops: (who: string) => log.filter((l) => l.who === who && /^DROP DATABASE/.test(l.sql)).map((l) => l.sql),
    /** somebody outside the tooling drops the database and creates another one with the same name */
    replace(n: string) {
      dbs.delete(n);
      dbs.set(n, { oid: nextOid++, comment: null });
    },
    remove: (n: string) => dbs.delete(n),
  };
}
const TPL = 'agro_ci_tpl_n14';

test('N14 (1): a process can recreate its own template, and only its own', async () => {
  const c = statefulCluster();
  const a = await c.process('A');
  await a.recreateTemplate(TPL);
  const first = c.oid(TPL);
  assert.deepEqual(a.created(), [TPL]);
  await a.recreateTemplate(TPL);
  assert.deepEqual(c.drops('A'), [`DROP DATABASE IF EXISTS "${TPL}" WITH (FORCE)`], 'its own database was dropped, once');
  assert.notEqual(c.oid(TPL), first, 'a new incarnation exists');
  assert.deepEqual(a.created(), [TPL]);
  await a.dropOwnDatabase(TPL);
  assert.equal(c.dbs.has(TPL), false);
});

test('N14 (2): process A cannot delete or replace what process B created', async () => {
  const c = statefulCluster();
  const a = await c.process('A');
  const b = await c.process('B');
  await b.recreateTemplate(TPL);
  await b.createDatabase('agro_test_b1');
  const before = [c.oid(TPL), c.oid('agro_test_b1')];
  await assert.rejects(a.recreateTemplate(TPL), /not created by this process/);
  await assert.rejects(a.dropOwnDatabase(TPL), /not created by this process/);
  await assert.rejects(a.dropOwnDatabase('agro_test_b1'), /not created by this process/);
  assert.deepEqual([c.oid(TPL), c.oid('agro_test_b1')], before, "B's databases are untouched");
  assert.deepEqual(c.drops('A'), [], 'A sent no DROP at all');
  assert.deepEqual(a.created(), []);
});

test('N14 (3,4): a database of unknown origin, or without ownership evidence, is never replaced', async () => {
  const c = statefulCluster({ seed: ['agro_ci_preexisting'] });
  const a = await c.process('A');
  const before = c.oid('agro_ci_preexisting');
  await assert.rejects(a.recreateTemplate('agro_ci_preexisting'), /not created by this process.*unknown or foreign origin/);
  await assert.rejects(a.dropOwnDatabase('agro_ci_preexisting'), /not created by this process/);
  assert.equal(c.oid('agro_ci_preexisting'), before);
  assert.deepEqual(c.drops('A'), []);
  // names outside the template policy never reach the cluster
  for (const bad of ['agro_test_x1', 'agro360', 'postgres']) await assert.rejects(a.recreateTemplate(bad), /refusing/, bad);
  // ownership whose evidence cannot be read back is not recorded (no false ownership), and what was created is then not droppable by this process
  const h = statefulCluster({ hideOid: true });
  const p = await h.process('P');
  await assert.rejects(p.createDatabase('agro_test_noid'), /could not be established/);
  assert.deepEqual(p.created(), []);
  assert.equal(h.dbs.has('agro_test_noid'), true, 'the database exists but is not claimed');
  await assert.rejects(p.dropOwnDatabase('agro_test_noid'), /not created by this process/);
  assert.deepEqual(h.drops('P'), []);
});

test('N14 (5,9): conflicting or stale ownership evidence cannot authorise a drop', async () => {
  const c = statefulCluster();
  const a = await c.process('A');
  await a.recreateTemplate(TPL);
  c.replace(TPL); // someone else dropped it and created a different database under the same name
  const theirs = c.oid(TPL);
  await assert.rejects(a.dropOwnDatabase(TPL), /identity changed/);
  assert.equal(c.oid(TPL), theirs, 'the replacement is untouched');
  assert.deepEqual(a.created(), [], 'the stale record is discarded');
  await assert.rejects(a.recreateTemplate(TPL), /not created by this process/);
  assert.deepEqual(c.drops('A'), []);
  // the same through recreateTemplate while the record is still present
  const d = statefulCluster();
  const x = await d.process('X');
  await x.recreateTemplate(TPL);
  d.replace(TPL);
  await assert.rejects(x.recreateTemplate(TPL), /identity changed/);
  assert.deepEqual(d.drops('X'), []);
  // the database vanished: nothing to drop, record cleared; a later owner is a different process
  const e = statefulCluster();
  const m = await e.process('M');
  await m.createDatabase('agro_test_gone');
  e.remove('agro_test_gone');
  await m.dropOwnDatabase('agro_test_gone');
  assert.deepEqual(e.drops('M'), []);
  const n = await e.process('N');
  await n.createDatabase('agro_test_gone');
  await assert.rejects(m.dropOwnDatabase('agro_test_gone'), /not created by this process/);
  assert.equal(e.dbs.has('agro_test_gone'), true);
});

test('N14 (6): concurrent processes cannot both claim the same database', async () => {
  const c = statefulCluster();
  const procs = await Promise.all(['A', 'B', 'C'].map((w) => c.process(w)));
  const results = await Promise.allSettled(procs.map((p) => p.recreateTemplate(TPL)));
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'exactly one winner');
  assert.equal(procs.filter((p) => p.created().includes(TPL)).length, 1, 'exactly one record');
  assert.equal(c.dbs.has(TPL), true);
  for (const [i, w] of ['A', 'B', 'C'].entries()) if (!procs[i]!.created().includes(TPL)) assert.deepEqual(c.drops(w), [], `loser ${w} dropped nothing`);
  // the same race for a test database
  const d = statefulCluster();
  const ps = await Promise.all(['A', 'B'].map((w) => d.process(w)));
  const r2 = await Promise.allSettled(ps.map((p) => p.createDatabase('agro_test_race')));
  assert.equal(r2.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(ps.filter((p) => p.created().includes('agro_test_race')).length, 1);
});

test('N14 (7): a failed or lost creation does not establish ownership', async () => {
  const c = statefulCluster({ failCreate: 'agro_test_boom' });
  const a = await c.process('A');
  await assert.rejects(a.createDatabase('agro_test_boom'), /create failed/);
  assert.deepEqual(a.created(), []);
  await assert.rejects(a.dropOwnDatabase('agro_test_boom'), /not created by this process/);
  // lost race: B created it first
  const b = await c.process('B');
  await b.createDatabase('agro_test_first');
  await assert.rejects(a.createDatabase('agro_test_first'), /already exists/);
  assert.deepEqual(a.created(), []);
  await assert.rejects(a.dropOwnDatabase('agro_test_first'), /not created by this process/);
  assert.equal(c.dbs.has('agro_test_first'), true);
  assert.deepEqual(c.drops('A'), []);
});

test('N14 (8): a crashed process leaves databases that nobody else may delete', async () => {
  const c = statefulCluster();
  const a = await c.process('A');
  await a.recreateTemplate(TPL);
  await a.createDatabase('agro_test_orphan');
  const before = [c.oid(TPL), c.oid('agro_test_orphan')];
  // A "crashes": its record is gone with it. A fresh process cannot claim its databases, whichever name or order it tries.
  const next = await c.process('NEXT');
  await assert.rejects(next.recreateTemplate(TPL), /not created by this process/);
  await assert.rejects(next.dropOwnDatabase(TPL), /not created by this process/);
  await assert.rejects(next.dropOwnDatabase('agro_test_orphan'), /not created by this process/);
  assert.deepEqual([c.oid(TPL), c.oid('agro_test_orphan')], before);
  assert.deepEqual(c.drops('NEXT'), []);
});

test('N14 (10): concurrent drops of one name never delete a database another process created in the meantime', async () => {
  // process B legitimately re-creates the freed name right after the first DROP was applied
  let bOid = 0;
  const c = statefulCluster({
    onDrop: (n, nth, cl) => {
      if (nth === 1) {
        cl.create(n);
        bOid = c.oid(n) ?? 0;
      }
    },
  });
  const a = await c.process('A');
  await a.createDatabase('agro_test_dbl');
  const results = await Promise.allSettled([a.dropOwnDatabase('agro_test_dbl'), a.dropOwnDatabase('agro_test_dbl')]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1, 'exactly one of the two calls drops');
  const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
  assert.match(String(rejected?.reason), /not created by this process/);
  assert.equal(c.drops('A').length, 1, 'only one DROP was ever sent');
  assert.equal(c.oid('agro_test_dbl'), bOid, "B's database survived");
  assert.deepEqual(a.created(), []);
});

test('N14 (10b): a failed drop leaves the record intact so the owner can retry, and others still cannot touch the database', async () => {
  const c = statefulCluster({ failDrop: 'agro_test_f1' });
  const a = await c.process('A');
  await a.createDatabase('agro_test_f1');
  await assert.rejects(a.dropOwnDatabase('agro_test_f1'), /drop failed/);
  assert.deepEqual(a.created(), ['agro_test_f1'], 'still ours: the database exists');
  assert.equal(c.dbs.has('agro_test_f1'), true);
  const b = await c.process('B');
  await assert.rejects(b.dropOwnDatabase('agro_test_f1'), /not created by this process/);
  assert.deepEqual(c.drops('B'), []);
});

test('N15: a valid disposable-cluster configuration is accepted, and the preflight record is complete', async () => {
  const lines: PreflightRecord[] = [];
  const srv = fakeServer();
  const ops = await openAdminOps({ url: URL_OK, env: ENV_OK, connect: srv.connect, resolve: resolveLoopback, log: (r) => lines.push(r) });
  assert.equal(lines.length, 1, 'one structured preflight record');
  const r = ops.record;
  assert.equal(r.verdict, 'SAFE');
  assert.equal(r.host, '127.0.0.1');
  assert.equal(r.port, '55433');
  assert.equal(r.marker, 'present');
  assert.equal(r.token, 'valid');
  assert.match(r.version ?? '', /PostgreSQL 16/);
  assert.deepEqual(r.databases, ['agro_disposable_marker', 'postgres', 'template0', 'template1']);
  assert.deepEqual(r.roles, [{ name: 'postgres', login: true, superuser: true }]);
  assert.ok(srv.sent.length >= 3 && srv.sent.every((s) => /^SELECT /i.test(s.trim())), 'the preflight sent read-only probes only');
  assert.deepEqual(ops.hostPort(), { host: '127.0.0.1', port: 55433 });
  assert.equal(ops.urlFor('agro_test_z').endsWith('/agro_test_z'), true);
  // the guard is not a thin wrapper: a refusal raises UnsafeClusterError carrying the record
  await assert.rejects(
    openAdminOps({ url: URL_OK, env: {}, connect: srv.connect, resolve: resolveLoopback, log: () => undefined }),
    (e: unknown) => e instanceof UnsafeClusterError && e.record.verdict === 'REFUSED',
  );
});

test('CI-01/12/16: the policy is identical everywhere - CI variables and mode names have no effect', async () => {
  // build the names from parts: the anti-regression scan below forbids them in the guard sources, and this test file is not scanned but must stay readable
  const ciVars = { CI: 'true', ['GITHUB_' + 'ACTIONS']: 'true', ['CI_' + 'TRANSITIONAL']: '1', NODE_ENV: 'ci', RUNNER_OS: 'Linux' };
  const emptyCluster = { databases: [{ name: 'postgres' }, { name: 'template0' }, { name: 'template1' }] };
  // no confirmation, marker or token: refused, exactly as locally
  const noEvidence = await run(`postgres://postgres:postgres@${LOCAL}:5432/postgres`, ciVars, fakeServer(emptyCluster));
  assertRefused(noEvidence, 'P1');
  assert.equal(noEvidence.srv.connects(), 0);
  // confirmation but no marker: refused
  const noMarker = await run(`postgres://postgres:postgres@${LOCAL}:5432/postgres`, { ...ciVars, [CONFIRM_ENV]: CONFIRM_VALUE }, fakeServer(emptyCluster));
  assertRefused(noMarker, 'P5');
  // marker but no token: refused
  const noToken = await run(`postgres://postgres:postgres@${LOCAL}:5432/postgres`, { ...ciVars, [CONFIRM_ENV]: CONFIRM_VALUE }, fakeServer());
  assertRefused(noToken, 'P6');
  // the CI service container host name is NOT an approved host any more
  const svc = await run('postgres://postgres:postgres@postgres:5432/postgres', { ...ciVars, ...ENV_OK });
  assert.equal(svc.record.verdict, 'REFUSED');
  assert.equal(svc.srv.connects(), 0);
  // a private address is not accepted either
  const priv = await run(`postgres://postgres:postgres@${LOCAL}:5432/postgres`, { ...ciVars, ...ENV_OK }, fakeServer(), { resolve: async () => ['10.0.0.8'] });
  assertRefused(priv, 'P3');
  // parity: the same complete evidence is SAFE with and without the CI variables, and the records agree
  const local = await run(URL_OK, ENV_OK);
  const ci = await run(URL_OK, { ...ENV_OK, ...ciVars });
  assert.equal(local.record.verdict, 'SAFE');
  assert.deepEqual(ci.record, local.record);
  // every other control still refuses under the CI variables
  assertRefused(
    await run(URL_OK, { ...ENV_OK, ...ciVars }, fakeServer({ databases: [{ name: 'postgres' }, { name: MARKER_DB, comment: TOKEN }, { name: 'agro360' }] })),
    'P7',
  );
  assertRefused(
    await run(
      URL_OK,
      { ...ENV_OK, ...ciVars },
      fakeServer({
        roles: [
          { name: 'postgres', login: true, superuser: true },
          { name: 'bob', login: true, superuser: false },
        ],
      }),
    ),
    'P9',
  );
});

test('PV: a PostgreSQL major version other than 16 is refused before any inventory is read', async () => {
  for (const v of ['PostgreSQL 15.8 on x86_64', 'PostgreSQL 17.0 on x86_64', 'PostgreSQL 160.1', 'EnterpriseDB 16.1', '']) {
    const srv = fakeServer({ version: v });
    const r = await run(URL_OK, ENV_OK, srv);
    assertRefused(r, 'PV');
    assert.equal(srv.sent.length, 1, 'only the version probe was sent');
  }
  for (const v of ['PostgreSQL 16.0 on x86_64', 'PostgreSQL 16.15 (Debian 16.15-1.pgdg12+1)'])
    assert.equal((await run(URL_OK, ENV_OK, fakeServer({ version: v }))).record.verdict, 'SAFE', v);
});

test('PR: the connecting session must be the superuser postgres - anything else is refused before the inventories are read', async () => {
  for (const o of [
    { sessionUser: 'alice' },
    { sessionUser: 'agro_app' },
    { sessionUser: 'postgres', sessionSuper: false },
    { sessionUser: 'root2', sessionSuper: true },
    { sessionUser: '' },
  ]) {
    const srv = fakeServer(o);
    const r = await run(URL_OK, ENV_OK, srv);
    assertRefused(r, 'PR');
    assert.equal(srv.sent.length, 2, `only the version and session probes were sent: ${JSON.stringify(o)}`);
  }
  assert.equal((await run(URL_OK, ENV_OK, fakeServer({ sessionUser: 'postgres', sessionSuper: true }))).record.verdict, 'SAFE');
});

test('the central naming policy covers all four test prefixes and nothing real', () => {
  for (const ok of ['agro_ci_template', 'agro_ci_smoke_mvz1', 'agro_test_mvznbn41zx8u', 'agro_upg_mvz1abc']) assert.equal(isThrowawayDbName(ok), true, ok);
  for (const bad of ['agro360', 'postgres', 'agro_upg_', 'agro_upg_X', 'agro_dev_x', 'agro_disposable_marker'])
    assert.equal(isThrowawayDbName(bad), false, bad);
});

// ---- static checks (N16, N17) -----------------------------------------------------------------------------------------------------------------------------------------
function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules') continue;
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith('.ts') || p.endsWith('.mjs')) out.push(p);
  }
  return out;
}
const rel = (p: string): string => relative(root, p).split(sep).join('/');

test('N16: no privileged administrative statement exists outside the central guard and the cluster setup script', () => {
  const forbidden = [
    ['ALTER', 'SYSTEM'],
    ['ALTER', 'DATABASE'],
    ['ALTER', 'ROLE'],
    ['CREATE', 'ROLE'],
    ['DROP', 'DATABASE'],
    ['CREATE', 'DATABASE'],
  ].map((w) => new RegExp(`\\b${w[0]}\\s+${w[1]}\\b`, 'i'));
  const allowed = new Set([
    'scripts/ci/disposable-cluster.ts',
    'scripts/ci/disposable-db.ts',
    'scripts/ci/disposable-bootstrap.ts',
    'tests/unit/disposable-cluster-guard.test.ts',
    'tests/unit/disposable-bootstrap.test.ts',
  ]);
  const hits: string[] = [];
  for (const f of [...walk(join(root, 'tests')), ...walk(join(root, 'scripts', 'ci'))]) {
    if (allowed.has(rel(f))) continue;
    const text = readFileSync(f, 'utf8');
    for (const re of forbidden) if (re.test(text)) hits.push(`${rel(f)}: ${re.source}`);
  }
  assert.deepEqual(hits, [], 'privileged statements must live in scripts/ci/disposable-cluster.ts only');
});

test('N17: every test-side database entry point uses the central guard, builds no admin URL of its own, and no other file reads the admin URL', () => {
  const adminVar = 'PG_ADMIN' + '_URL';
  const entries = [
    ['tests', 'helpers', 'db' + '.ts'],
    ['scripts', 'ci', 'migrations-smoke.ts'],
    ['tests', 'integration', 'platform-upgrade.test.ts'],
    ['tests', 'integration', 'ci-tooling.test.ts'],
  ];
  for (const parts of entries) {
    const f = join(root, ...parts);
    const text = readFileSync(f, 'utf8');
    // AND, not OR: the file itself must obtain the guard
    assert.match(text, /getAdminOps|openAdminOps/, `${rel(f)} must call the guard itself`);
    assert.equal(text.includes(`process.env.${adminVar}`), false, `${rel(f)} must not read the admin URL itself`);
    // every pool it opens must be derived from the verified cluster (urlFor / hostPort), whatever the variable is called
    for (const m of text.matchAll(/new Pool\(\{([^}]*)\}/g)) {
      const args = m[1] ?? '';
      assert.ok(
        /urlFor\(/.test(args) || (/\bhost\b/.test(args) && /\bport\b/.test(args)),
        `${rel(f)} opens a pool that is not derived from the guard: new Pool({${args.trim().slice(0, 60)}})`,
      );
    }
  }
  // E-2 delegates to E-1
  assert.ok(readFileSync(join(root, 'scripts', 'ci', 'template-db.ts'), 'utf8').includes('createMigratedDb'));
  // the helper itself must call the guard before the first privileged operation
  const helper = readFileSync(join(root, ...entries[0]!), 'utf8');
  assert.ok(helper.indexOf('getAdminOps()') !== -1 && helper.indexOf('getAdminOps()') < helper.indexOf('ensureAppRole()'));
  // repository-wide: only the guard, the cluster setup script and ONE recorded exception may mention the admin-URL variable in code
  const allowedAdminUrl = new Set([
    'scripts/ci/disposable-cluster.ts',
    'scripts/ci/disposable-db.ts',
    'scripts/ci/standards.ts', // only names the variable inside the house-rule pattern that forbids it in unit tests (STD-004)
    'tests/integration/m16-reliability.test.ts', // known exception (finding F-07): builds a URL to a database made through the guard; remove from this list when aligned
  ]);
  const roots = [join(root, 'tests'), join(root, 'scripts', 'ci'), ...['api', 'worker', 'web'].map((a) => join(root, 'apps', a, 'test'))];
  const offenders: string[] = [];
  for (const dir of roots) {
    let files: string[];
    try {
      files = walk(dir);
    } catch {
      continue; // directory absent
    }
    for (const f of files) {
      if (allowedAdminUrl.has(rel(f))) continue;
      const code = readFileSync(f, 'utf8')
        .split('\n')
        .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
      if (code.some((l) => l.includes(adminVar))) offenders.push(rel(f));
    }
  }
  assert.deepEqual(
    offenders.filter((f) => !f.startsWith('tests/unit/')),
    [],
    'the admin URL is read only by the guard',
  );
});

/**
 * Environment access in the database-safety sources must be an explicit, finite allow-list: named properties from ENV_ALLOWED, or a bracket access whose key is one of the
 * approved constants. Destructuring, spreading, enumerating, string-literal or computed keys are violations, so an ambient CI/runner signal cannot be read indirectly either.
 * This is a text-level safeguard (not a proof): changes to scripts/ci/** still need human review.
 */
const ENV_ALLOWED = new Set(['PG_ADMIN' + '_URL', 'PG_TEMPLATE_DB']);
const ENV_ALLOWED_KEYS = new Set(['CONFIRM_ENV', 'TOKEN_ENV', 'EXPORT_ENV']);
function envAccessViolations(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/(?:process\.env|\benv)\s*(?:\?\.\s*([A-Za-z_][A-Za-z0-9_]*)|\.\s*([A-Za-z_][A-Za-z0-9_]*)|\[\s*([^\]]*?)\s*\])/g)) {
    const prop = m[1] ?? m[2];
    if (prop !== undefined && !ENV_ALLOWED.has(prop)) out.push(`reads env.${prop}`);
    if (m[3] !== undefined && !ENV_ALLOWED_KEYS.has(m[3])) out.push(`reads env[${m[3]}]`);
  }
  if (/\}\s*=\s*(process\.)?env\b/.test(code)) out.push('destructures env');
  if (/\.\.\.\s*(process\.)?env\b/.test(code)) out.push('spreads env');
  if (/Object\.(keys|entries|values|assign|fromEntries)\(\s*(process\.)?env\b/.test(code)) out.push('enumerates env');
  return out;
}

test('CI-16 / X: the environment-access scanner rejects every indirect way of reading an ambient signal and accepts the approved reads', () => {
  const ci = ['C', 'I'].join('');
  const evasions = [
    `const { ${ci} } = process.env; if (${ci}) {}`,
    `process.env["${ci}"]`,
    `const k = "${ci}"; process.env[k]`,
    `process.env['GITHUB_' + 'ACTIONS']`,
    `const e = { ...process.env }`,
    `Object.keys(process.env)`,
    `Object.entries(process.env)`,
    `process.env.${ci} === 'true'`,
    `process.env.NODE_ENV`,
    `input.env.RUNNER_OS`,
    `env['${ci}']`,
    `env?.${ci}`,
  ];
  for (const code of evasions) assert.notDeepEqual(envAccessViolations(code), [], `must be rejected: ${code}`);
  const approved = [
    `return env.PG_ADMIN${'_URL'} ?? DEFAULT_TEST_ADMIN_URL;`,
    `if (input.env[CONFIRM_ENV] !== CONFIRM_VALUE) return refuse('P1', 'x');`,
    `const token = input.env[TOKEN_ENV] ?? '';`,
    `const target = process.env[EXPORT_ENV];`,
    `process.env.PG_TEMPLATE_DB ? assert(process.env.PG_TEMPLATE_DB) : undefined`,
    `const env = opts.env ?? process.env;`,
    `env: process.env,`,
  ];
  for (const code of approved) assert.deepEqual(envAccessViolations(code), [], `must be accepted: ${code}`);
});

test('CI-16 / X (static anti-regression): no database-safety source decides anything from CI, the runner or the build environment', () => {
  const banned: [string, RegExp][] = [
    ['the workflow-runner marker', new RegExp(['GITHUB', 'ACTIONS'].join('_'))],
    ['a CI mode name', new RegExp(['CI', 'TRANSITIONAL'].join('_'))],
    ['process.env.CI', /process\.env\.CI\b|env\.CI\b|\bCI\s*===/],
    ['NODE_ENV', /NODE_ENV/],
    ['runner identity', /RUNNER_(OS|NAME|ARCH)|\bGITHUB_(RUN|JOB|WORKFLOW|REPOSITORY|ACTOR|EVENT)/],
    ['a safety "mode" switch', /mode\s*[:=]\s*['"](STRICT|CI|LOOSE|RELAXED|TRANSITIONAL)/i],
  ];
  const sources = [
    'scripts/ci/disposable-cluster.ts',
    'scripts/ci/disposable-bootstrap.ts',
    'scripts/ci/disposable-db.ts',
    'scripts/ci/db-names.ts',
    ['tests', 'helpers', 'db' + '.ts'].join('/'),
  ];
  const hits: string[] = [];
  for (const f of sources) {
    // comments are allowed to discuss the rules; code is not
    const code = readFileSync(join(root, f), 'utf8')
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .join('\n');
    for (const [what, re] of banned) if (re.test(code)) hits.push(`${f}: ${what}`);
    for (const v of envAccessViolations(code)) hits.push(`${f}: ${v}`);
  }
  assert.deepEqual(hits, [], 'safety decisions must not depend on ambient CI signals');
});
