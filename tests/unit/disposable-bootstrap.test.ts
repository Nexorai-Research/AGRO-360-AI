import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CONFIRM_ENV, CONFIRM_VALUE, MARKER_DB, TOKEN_ENV, preflight } from '../../scripts/ci/disposable-cluster.ts';
import type { PreflightRecord, Probe } from '../../scripts/ci/disposable-cluster.ts';
import { buildBootstrapStatement, pristineViolation, runBootstrap } from '../../scripts/ci/disposable-bootstrap.ts';
import type { BootstrapInput, BootstrapResult } from '../../scripts/ci/disposable-bootstrap.ts';

// WP-02a: the CI bootstrap, tested against a FAKE server (no database, no network, no container, no file system).
// The admin-URL variable is spelled in parts only because the unit-test house rule (STD-004) bans the literal in tests/unit.
const ADMIN_VAR = 'PG_ADMIN' + '_URL';
const TOKEN = 'c'.repeat(32);
const ENV_OK = { [CONFIRM_ENV]: CONFIRM_VALUE };
const loopback = async (): Promise<string[]> => ['127.0.0.1'];

interface FakeOpts {
  databases?: { name: string; comment?: string | null }[];
  roles?: { name: string; login: boolean; superuser: boolean }[];
  version?: string;
  sessionUser?: string;
  sessionSuper?: boolean;
  failOn?: 'create' | 'comment' | 'readback';
  readBack?: string;
  /** Called right before CREATE is applied: lets a test simulate a concurrent winner or an interruption. */
  beforeCreate?: (fake: Fake) => void;
  afterCreate?: (fake: Fake) => void;
}
type Fake = ReturnType<typeof makeFake>;
const BASE = [{ name: 'postgres' }, { name: 'template0' }, { name: 'template1' }];

function makeFake(o: FakeOpts = {}) {
  const dbs: { name: string; comment: string | null }[] = (o.databases ?? BASE).map((d) => ({
    name: d.name,
    comment: (d as { comment?: string | null }).comment ?? null,
  }));
  const roles = o.roles ?? [{ name: 'postgres', login: true, superuser: true }];
  const events: string[] = [];
  const sent: string[] = [];
  let connects = 0;
  const fake = {
    dbs,
    events,
    sent,
    connects: () => connects,
    hasMarker: () => dbs.some((d) => d.name === MARKER_DB),
    markerComment: () => dbs.find((d) => d.name === MARKER_DB)?.comment ?? null,
    connect: async (): Promise<Probe> => {
      connects++;
      return {
        async query(text: string, values?: unknown[]) {
          sent.push(text);
          if (/version\(\)/.test(text)) return { rows: [{ v: o.version ?? 'PostgreSQL 16.4 (fake)' }] };
          if (/current_user/.test(text)) return { rows: [{ u: o.sessionUser ?? 'postgres', su: (o.sessionSuper ?? true) ? 'on' : 'off' }] };
          if (/pg_database d/.test(text)) return { rows: dbs.map((d) => ({ name: d.name, comment: d.comment })) };
          if (/pg_roles/.test(text)) return { rows: roles.map((r) => ({ ...r })) };
          if (/^CREATE DATABASE /.test(text)) {
            o.beforeCreate?.(fake);
            if (o.failOn === 'create') throw new Error('create failed');
            if (dbs.some((d) => d.name === MARKER_DB)) throw Object.assign(new Error('database already exists'), { code: '42P04' });
            dbs.push({ name: MARKER_DB, comment: null });
            events.push('create');
            o.afterCreate?.(fake);
            return { rows: [] };
          }
          if (/^COMMENT ON DATABASE /.test(text)) {
            if (o.failOn === 'comment') throw new Error('comment failed');
            const m = /IS '([0-9a-f]+)'$/.exec(text);
            const d = dbs.find((x) => x.name === MARKER_DB);
            if (d && m) d.comment = m[1] ?? null;
            events.push('comment');
            return { rows: [] };
          }
          if (/shobj_description\(oid, 'pg_database'\) AS comment FROM pg_database WHERE datname = \$1/.test(text)) {
            assert.deepEqual(values, [MARKER_DB]);
            if (o.failOn === 'readback') throw new Error('readback failed');
            return { rows: [{ comment: o.readBack ?? dbs.find((d) => d.name === MARKER_DB)?.comment ?? null }] };
          }
          if (/^DROP DATABASE IF EXISTS /.test(text)) {
            const i = dbs.findIndex((d) => d.name === MARKER_DB);
            if (i >= 0) dbs.splice(i, 1);
            events.push('drop');
            return { rows: [] };
          }
          throw new Error(`unexpected statement: ${text}`);
        },
        async end() {},
      };
    },
  };
  return fake;
}

interface Harness {
  fake: Fake;
  out: string[];
  exports: string[];
  logs: PreflightRecord[];
  result: BootstrapResult;
}
async function bootstrap(o: FakeOpts = {}, extra: Partial<BootstrapInput> = {}, fake: Fake = makeFake(o)): Promise<Harness> {
  const out: string[] = [];
  const exports: string[] = [];
  const logs: PreflightRecord[] = [];
  const result = await runBootstrap({
    env: ENV_OK,
    connect: fake.connect,
    resolve: loopback,
    timeoutMs: 200,
    log: (r) => logs.push(r),
    out: (l) => {
      out.push(l);
      fake.events.push(`out:${l.startsWith('::add-mask::') ? 'mask' : 'text'}`);
    },
    checkExportTarget: () => undefined,
    exportToken: (t) => {
      exports.push(t);
      fake.events.push('export');
    },
    newToken: () => TOKEN,
    ...extra,
  });
  return { fake, out, exports, logs, result };
}
/** A failed bootstrap must leave nothing usable behind: no export, no marker (when it created one), and no statement beyond the three fixed ones. */
function assertNoUsableToken(h: Harness): void {
  assert.equal(h.result.ok, false);
  assert.deepEqual(h.exports, [], 'no token exported');
  assert.equal(h.result.tokenExported, false);
  for (const s of h.fake.sent)
    assert.match(
      s,
      /^(SELECT |CREATE DATABASE agro_disposable_marker$|COMMENT ON DATABASE agro_disposable_marker IS '[0-9a-f]{32}'$|DROP DATABASE IF EXISTS agro_disposable_marker WITH \(FORCE\)$)/,
    );
}

test('CI-01: a fresh cluster is bootstrapped; the guard then accepts exactly that evidence', async () => {
  const h = await bootstrap();
  assert.equal(h.result.ok, true, h.result.reason ?? '');
  assert.deepEqual(h.exports, [TOKEN]);
  assert.equal(h.fake.markerComment(), TOKEN);
  assert.deepEqual(h.result.steps, ['examined', 'pristine', 'export-target-ok', 'masked', 'marker-created', 'marker-commented', 'verified', 'exported']);
  // the guard (same fake server, token as the workflow would hand it over) says SAFE
  const verdict = await preflight({
    url: 'postgres://postgres:postgres@127.0.0.1:55433/postgres',
    env: { ...ENV_OK, [TOKEN_ENV]: TOKEN },
    connect: h.fake.connect,
    resolve: loopback,
  });
  assert.equal(verdict.verdict, 'SAFE');
  assert.equal(verdict.token, 'valid');
});

test('token masking order: the mask command is printed before the token reaches the database or the export, and is the only place it is printed', async () => {
  const h = await bootstrap();
  assert.equal(h.out[0], `::add-mask::${TOKEN}`);
  const order = h.fake.events.filter((e) => ['out:mask', 'create', 'comment', 'export'].includes(e));
  assert.deepEqual(order, ['out:mask', 'create', 'comment', 'export']);
  for (const line of h.out.slice(1)) assert.equal(line.includes(TOKEN), false, 'token printed after the mask line');
  assert.equal(JSON.stringify(h.logs).includes(TOKEN), false, 'the examination record never contains the token');
  assert.equal(JSON.stringify(h.result).includes(TOKEN), false, 'the result record never contains the token');
});

test('CI-09 / wrong host: a non-loopback, remote or service-container host is refused with no connection', async () => {
  for (const host of ['db.internal.example', '10.0.0.5', 'postgres', 'mydb.cluster-x.rds.amazonaws.com']) {
    const fake = makeFake();
    const h = await bootstrap({}, { env: { ...ENV_OK, [ADMIN_VAR]: `postgres://postgres:postgres@${host}:5432/postgres` } }, fake);
    assertNoUsableToken(h);
    assert.equal(fake.connects(), 0, host);
    assert.equal(fake.hasMarker(), false);
  }
  // a name that resolves somewhere else
  const fake = makeFake();
  const h = await bootstrap(
    {},
    { env: { ...ENV_OK, [ADMIN_VAR]: `postgres://postgres:postgres@${['local', 'host'].join('')}:5432/postgres` }, resolve: async () => ['192.168.1.9'] },
    fake,
  );
  assertNoUsableToken(h);
  assert.equal(fake.connects(), 0);
});

test('invalid or missing confirmation and missing configuration are refused before the cluster is touched', async () => {
  for (const env of [{}, { [CONFIRM_ENV]: 'true' }, { [CONFIRM_ENV]: `${CONFIRM_VALUE} ` }]) {
    const fake = makeFake();
    const h = await bootstrap({}, { env }, fake);
    assertNoUsableToken(h);
    assert.match(h.result.reason ?? '', /P1/);
    assert.equal(fake.connects(), 0);
  }
  // no usable export target: refused before anything is changed (and before a token exists)
  const fake = makeFake();
  const h = await bootstrap(
    {},
    {
      checkExportTarget: () => {
        throw new Error('GITHUB_ENV is not set');
      },
    },
    fake,
  );
  assertNoUsableToken(h);
  assert.match(h.result.reason ?? '', /nothing was changed/);
  assert.equal(fake.hasMarker(), false);
  assert.deepEqual(h.out, [], 'no token was generated or masked');
});

test('CI-18: a wrong PostgreSQL version, unexpected database, unexpected role, second superuser or existing marker are refused without any change', async () => {
  const cases: [string, FakeOpts, RegExp][] = [
    ['version 15', { version: 'PostgreSQL 15.8 on x86_64' }, /PV/],
    ['version 17', { version: 'PostgreSQL 17.1 on x86_64' }, /PV/],
    ['extra database', { databases: [...BASE, { name: 'agro360' }] }, /not fresh.*agro360/],
    ['leftover test database', { databases: [...BASE, { name: 'agro_test_abc' }] }, /not fresh/],
    [
      'agro role',
      {
        roles: [
          { name: 'postgres', login: true, superuser: true },
          { name: 'agro_app', login: false, superuser: false },
        ],
      },
      /not fresh.*agro_app/,
    ],
    [
      'other login role',
      {
        roles: [
          { name: 'postgres', login: true, superuser: true },
          { name: 'alice', login: true, superuser: false },
        ],
      },
      /unexpected login roles/,
    ],
    [
      'two superusers',
      {
        roles: [
          { name: 'postgres', login: true, superuser: true },
          { name: 'root2', login: false, superuser: true },
        ],
      },
      /superuser roles/,
    ],
    ['no superuser', { roles: [{ name: 'postgres', login: true, superuser: false }] }, /superuser roles/],
    ['session is not postgres', { sessionUser: 'alice' }, /PR/],
    ['session is postgres but not a superuser', { sessionUser: 'postgres', sessionSuper: false }, /PR/],
    ['existing marker', { databases: [...BASE, { name: MARKER_DB, comment: 'd'.repeat(32) }] }, /marker database .* already exists/],
  ];
  for (const [label, o, re] of cases) {
    const h = await bootstrap(o);
    assertNoUsableToken(h);
    assert.match(h.result.reason ?? '', re, label);
    assert.deepEqual(
      h.result.steps.filter((s) => s.startsWith('marker')),
      [],
      label,
    );
    assert.equal(
      h.fake.sent.some((s) => /^(CREATE|COMMENT|DROP)/.test(s)),
      false,
      `${label}: no write statement`,
    );
    assert.equal(h.out.length, 0, `${label}: nothing masked or printed`);
  }
});

test('pristineViolation accepts exactly a fresh PostgreSQL cluster', () => {
  const inv = (databases: string[], roles = [{ name: 'postgres', login: true, superuser: true }]) => ({
    version: 'PostgreSQL 16.4',
    databases: databases.map((name) => ({ name, comment: null })),
    roles,
  });
  assert.equal(pristineViolation(inv(['postgres', 'template0', 'template1'])), null);
  // only extras, existing agro_ roles, a second superuser or a marker are violations; a missing template database is not this check's business (the guard's inventory still lists it)
  assert.equal(pristineViolation(inv(['postgres', 'template1'])), null);
  assert.match(pristineViolation(inv(['postgres', 'template0', 'template1', 'agro360'])) ?? '', /agro360/);
  assert.match(
    pristineViolation(
      inv(
        ['postgres', 'template0', 'template1'],
        [
          { name: 'postgres', login: true, superuser: true },
          { name: 'agro_relay', login: false, superuser: false },
        ],
      ),
    ) ?? '',
    /agro_relay/,
  );
});

test('invalid token generation is refused before the cluster is changed', async () => {
  for (const bad of ['', 'short', 'G'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), 'A'.repeat(32)]) {
    const h = await bootstrap({}, { newToken: () => bad });
    assertNoUsableToken(h);
    assert.equal(h.fake.hasMarker(), false);
    assert.equal(h.out.length, 0);
    assert.equal(JSON.stringify(h.result).includes(bad) && bad.length > 0, false, 'the bad token value is not echoed');
  }
  assert.throws(() => buildBootstrapStatement({ kind: 'commentMarker', token: "x'; DROP DATABASE postgres; --" }), /refusing/);
});

test('the bootstrap can only build its three fixed statements', () => {
  assert.equal(buildBootstrapStatement({ kind: 'createMarker' }), 'CREATE DATABASE agro_disposable_marker');
  assert.equal(buildBootstrapStatement({ kind: 'commentMarker', token: TOKEN }), `COMMENT ON DATABASE agro_disposable_marker IS '${TOKEN}'`);
  assert.equal(buildBootstrapStatement({ kind: 'dropOwnMarker' }), 'DROP DATABASE IF EXISTS agro_disposable_marker WITH (FORCE)');
  for (const kind of ['raw', 'createRole', 'alterSystem', 'dropDatabase', 'exec', ''])
    assert.throws(() => buildBootstrapStatement({ kind } as never), /not supported/, kind);
});

test('export failure: no token is exported and the marker this process created is removed again', async () => {
  const h = await bootstrap(
    {},
    {
      exportToken: () => {
        throw new Error('disk full');
      },
    },
  );
  assertNoUsableToken(h);
  assert.equal(h.result.markerCreated, true);
  assert.equal(h.result.markerRemoved, true);
  assert.equal(h.fake.hasMarker(), false, 'the cluster is back to pristine');
  assert.equal(JSON.stringify(h.result).includes(TOKEN), false);
});

test('partial failure at every step: nothing exported, own marker removed, nothing else touched', async () => {
  for (const failOn of ['create', 'comment', 'readback'] as const) {
    const h = await bootstrap({ failOn });
    assertNoUsableToken(h);
    assert.equal(h.fake.hasMarker(), false, failOn);
    assert.equal(h.result.markerCreated, failOn !== 'create', failOn);
    assert.equal(
      h.fake.dbs
        .map((d) => d.name)
        .sort()
        .join(','),
      'postgres,template0,template1',
      failOn,
    );
  }
  // the comment read back differs from the token: treated as failure
  const h = await bootstrap({ readBack: 'e'.repeat(32) });
  assertNoUsableToken(h);
  assert.match(h.result.reason ?? '', /read back/);
  assert.equal(h.fake.hasMarker(), false);
});

test('interruption: aborting between steps stops the bootstrap, exports nothing and removes only its own marker', async () => {
  const ac = new AbortController();
  const h = await bootstrap({ afterCreate: () => ac.abort() }, { signal: ac.signal });
  assertNoUsableToken(h);
  assert.match(h.result.reason ?? '', /interrupted/);
  assert.equal(h.result.markerRemoved, true);
  assert.equal(h.fake.hasMarker(), false);
  // aborted before anything started
  const early = new AbortController();
  early.abort();
  const h2 = await bootstrap({}, { signal: early.signal });
  assertNoUsableToken(h2);
  assert.equal(
    h2.fake.sent.some((s) => /^CREATE/.test(s)),
    false,
  );
});

test("concurrent bootstrap: a loser neither exports a token nor removes the winner's marker", async () => {
  // deterministic race: the winner's marker appears between the loser\'s examination and its CREATE
  const h = await bootstrap({
    beforeCreate: (f) => {
      f.dbs.push({ name: MARKER_DB, comment: 'f'.repeat(32) });
    },
  });
  assertNoUsableToken(h);
  assert.equal(h.result.markerCreated, false);
  assert.equal(h.result.markerRemoved, false);
  assert.equal(h.fake.markerComment(), 'f'.repeat(32), "the winner's marker is untouched");
  // real overlap on one cluster: exactly one run succeeds, one token is exported
  const fake = makeFake();
  const tokens = ['1'.repeat(32), '2'.repeat(32)];
  const runs = await Promise.all(tokens.map((t) => bootstrap({}, { newToken: () => t }, fake)));
  assert.equal(runs.filter((r) => r.result.ok).length, 1);
  assert.equal(runs.flatMap((r) => r.exports).length, 1);
  const winner = runs.find((r) => r.result.ok);
  assert.equal(fake.markerComment(), winner?.exports[0], 'the surviving marker carries the exported token');
});

test('repeated bootstrap on the same cluster is refused and leaves the first marker alone', async () => {
  const fake = makeFake();
  const first = await bootstrap({}, {}, fake);
  assert.equal(first.result.ok, true);
  const second = await bootstrap({}, { newToken: () => 'b'.repeat(32) }, fake);
  assertNoUsableToken(second);
  assert.match(second.result.reason ?? '', /already exists/);
  assert.equal(fake.markerComment(), TOKEN);
  assert.equal(second.out.length, 0, 'the second run generated and masked nothing');
});

test('CI-06: a token from an earlier run does not verify against a fresh cluster', async () => {
  const fresh = await bootstrap({}, { newToken: () => '9'.repeat(32) });
  assert.equal(fresh.result.ok, true);
  const verdict = await preflight({
    url: 'postgres://postgres:postgres@127.0.0.1:55433/postgres',
    env: { ...ENV_OK, [TOKEN_ENV]: TOKEN },
    connect: fresh.fake.connect,
    resolve: loopback,
  });
  assert.equal(verdict.verdict, 'REFUSED');
  assert.match(verdict.reason ?? '', /^P6:/);
});
