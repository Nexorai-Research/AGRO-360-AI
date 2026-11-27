import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { Pool, migrate } from '#db';
import { getAdminOps } from '../../scripts/ci/disposable-cluster.ts';
import { MIGRATIONS_DIR } from '../helpers/db.ts';

// WP-T3b: the read-only evidence collector the Database Owner runs (scripts/ops/collect-db-evidence.ts). Tested on a throw-away database of the disposable cluster.
const ops = await getAdminOps();
const made: string[] = [];
after(async () => {
  for (const n of made) if (ops.created().includes(n)) await ops.dropOwnDatabase(n);
});
const collect = (url: string | undefined, env = 'disposable-test') => {
  const e: NodeJS.ProcessEnv = { ...process.env };
  delete e.EVIDENCE_DATABASE_URL;
  if (url) e.EVIDENCE_DATABASE_URL = url;
  const r = spawnSync(process.execPath, ['scripts/ops/collect-db-evidence.ts', '--environment', env], {
    cwd: process.cwd(),
    env: e,
    encoding: 'utf8',
    timeout: 120_000,
  });
  return { status: r.status, stderr: r.stderr, json: r.stdout ? (JSON.parse(r.stdout) as Record<string, any>) : null, raw: r.stdout };
};

test('the collector has no default connection, never writes (static), and prints no connection string', () => {
  const none = collect(undefined);
  assert.equal(none.status, 64);
  assert.match(none.stderr, /there is no default connection/);
  const src = readFileSync(join(process.cwd(), 'scripts/ops/collect-db-evidence.ts'), 'utf8')
    .split('\n')
    .filter((l) => !/^\s*\/\//.test(l))
    .join('\n');
  // every SQL text is a SELECT / SHOW / SET LOCAL / SAVEPOINT / BEGIN READ ONLY / ROLLBACK; no data-changing or object-changing statement appears
  assert.equal(
    /\b(INSERT\s+INTO|UPDATE\s+\w|DELETE\s+FROM|TRUNCATE|DROP\s|ALTER\s|CREATE\s|GRANT\s|REVOKE\s|COPY\s)/i.test(src.replace(/--[^\n]*/g, '')),
    false,
  );
});

test('on a database with the WP-T3b objects it reports history with the checksums of the files, a clean Q5, and finds a planted lookalike event; it works in a read-only transaction', async () => {
  const name = `agro_test_evd${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await ops.ensureAppRole();
  await ops.createDatabase(name);
  made.push(name);
  const url = ops.urlFor(name);
  const admin = new Pool({ connectionString: url, max: 2 });
  try {
    await migrate(admin, MIGRATIONS_DIR);
    const r = collect(url);
    assert.equal(r.status, 0, r.stderr + r.raw);
    const j = r.json!;
    assert.equal(j.readOnlyVerified, true);
    assert.equal(j.identity.rows[0].database, name);
    assert.equal(r.raw.includes('postgres://'), false, 'no connection string in the output');
    const rows = j.q1_rows.rows as Array<{ version: string; checksum: string }>;
    for (const f of ['0100_m15_assistant_proposal.sql', '0101_m15_assistant_write_proposal_lifecycle_hardening.sql']) {
      const want = createHash('sha256')
        .update(readFileSync(join(MIGRATIONS_DIR, f), 'utf8'))
        .digest('hex');
      assert.equal(rows.find((x) => x.version === f)?.checksum, want, f);
    }
    assert.deepEqual(j.q5_suspicious_events.rows, [], 'a clean log verifies as zero rows');
    assert.deepEqual(j.executed_without_execute_ok.rows, []);
    assert.equal(j.q4.status, 'NOT VERIFIED');
    assert.equal(j.q1_governance_marker.status, 'NOT VERIFIED', 'no marker table here: reported as not verified with the reason, never as clean');
    // plant a lookalike row as the table owner of the disposable database (the guard is switched off for that one statement)
    const t = await admin.query(`INSERT INTO platform.tenant (id, code, name, status) VALUES (gen_random_uuid(), 'evd', 'Evidence', 'ACTIVE') RETURNING id`);
    const tenant = t.rows[0].id as string;
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query(`ALTER TABLE ai.assistant_write_proposal_event DISABLE TRIGGER assistant_write_proposal_event_guard`);
      await c.query(`ALTER TABLE ai.assistant_write_proposal DISABLE TRIGGER assistant_write_proposal_insert_guard`);
      await c.query(
        `INSERT INTO ai.assistant_write_proposal (tenant_id, id, actor_id, origin, action, payload, payload_hash, display, tool_version, policy_version, expires_at)
         VALUES ($1, '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-0000000000aa', 'model', 'customer.create', '{"a":"b"}', repeat('a', 64), '{"rows":[["a","b"]]}', 1, 'p', now() + interval '5 minutes')`,
        [tenant],
      );
      await c.query(
        `INSERT INTO ai.assistant_write_proposal_event (tenant_id, proposal_id, event, from_state, to_state) VALUES ($1, '00000000-0000-4000-8000-000000000001', 'Expire', 'PENDING', 'EXPIRED')`,
        [tenant],
      );
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    const again = collect(url);
    assert.equal(again.status, 0);
    assert.equal(again.json!.q5_suspicious_events.rows.length, 1);
    assert.equal(again.json!.q5_suspicious_events.rows[0].event, 'Expire');
    // the collector itself changed nothing
    assert.equal((await admin.query(`SELECT count(*)::int AS n FROM ai.assistant_write_proposal_event`)).rows[0].n, 1);
  } finally {
    await admin.end();
  }
});
