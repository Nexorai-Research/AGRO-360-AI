import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Pool, migrate } from '#db';
import { MIGRATIONS_DIR } from '../helpers/db.ts';
import { getAdminOps } from '../../scripts/ci/disposable-cluster.ts';

// Upgrade path: migration 0008 must apply to a database that already holds franchises created under 0001-0007 (dev seed uses codes such as "demo-a",
// and a franchise may already be SUSPENDED although the reason column did not exist). Fresh-database tests cannot catch this.
test('0008 upgrades a database with pre-existing franchises: backfills ids, keeps legacy rows valid, continues the sequence', async () => {
  const ops = await getAdminOps(); // WP-01: the preflight must pass before this test creates anything; the URL comes from the verified cluster only
  const name = `agro_upg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  await ops.createDatabase(name);
  const pool = new Pool({ connectionString: ops.urlFor(name), max: 2 });
  try {
    const dir = mkdtempSync(join(tmpdir(), 'agro-mig-'));
    for (const f of readdirSync(MIGRATIONS_DIR).filter((f) => f < '0008')) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    await migrate(pool, dir);
    const legacy = [
      ['01930000-0000-7000-8000-000000000001', 'demo-a', 'ACTIVE'],
      ['01930000-0000-7000-8000-000000000002', 'demo-b', 'ACTIVE'],
      ['01930000-0000-7000-8000-000000000003', 'old', 'SUSPENDED'],
    ];
    for (const [id, code, status] of legacy)
      await pool.query(`INSERT INTO platform.tenant (id, code, name, status) VALUES ($1, $2, $3, $4)`, [id, code, `T ${code}`, status]);

    const r = await migrate(pool, MIGRATIONS_DIR);
    assert.equal(r.applied[0], '0008_platform_franchise_core.sql', 'every later migration also applies on top of the upgraded data');
    const rows = await pool.query<{ code: string; franchise_id: string; version: number; status: string }>(
      `SELECT code, franchise_id, version, status FROM platform.tenant ORDER BY franchise_id`,
    );
    assert.equal(rows.rowCount, 3);
    assert.deepEqual(
      rows.rows.map((x) => x.franchise_id),
      ['FR-000001', 'FR-000002', 'FR-000003'],
    );
    assert.ok(rows.rows.every((x) => x.version === 1));
    assert.equal(
      (await pool.query<{ n: string }>(`SELECT platform.next_franchise_id() AS n`)).rows[0]?.n,
      'FR-000004',
      'the sequence continues after the backfill',
    );

    // Legacy rows stay usable: the legacy SUSPENDED franchise can be reactivated; a NEW suspension still needs a reason.
    await pool.query(`UPDATE platform.tenant SET status = 'ACTIVE' WHERE code = 'old'`);
    await assert.rejects(pool.query(`UPDATE platform.tenant SET status = 'SUSPENDED' WHERE code = 'old'`), /tenant_suspend_needs_reason/);
    await pool.query(`UPDATE platform.tenant SET status = 'SUSPENDED', status_reason = 'a documented reason' WHERE code = 'old'`);
  } finally {
    await pool.end();
    // pool.end() only asks clients to close; dropping with FORCE while the server-side sessions linger kills one whose client has no error
    // listener -> uncaughtException (flaky on fast CI). Same wait as tests/helpers/db.ts.
    await ops.waitUntilUnused(name);
    await ops.dropOwnDatabase(name);
  }
});
