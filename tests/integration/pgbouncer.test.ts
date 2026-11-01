// Architecture spike #21 (SAD V3.0 §8.1): row-level security must stay correct behind PgBouncer in TRANSACTION pooling mode,
// where unrelated requests share server connections. Proof: many concurrent transactions of two tenants through a pool of 2 server
// connections - each must see only its own tenant, and nothing may leak between transactions.
// Skipped when the dev PgBouncer (port 6433, `npm run env:up`) is not reachable, e.g. in CI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { Pool } from '#db';
import { withTenant } from '#kernel';
import { TENANT_A, TENANT_B } from '../../scripts/env/dev-constants.ts';

const PORT = Number(process.env.PGBOUNCER_PORT ?? 6433);
const reachable = await new Promise<boolean>((resolve) => {
  const s = net.connect(PORT, 'localhost');
  s.once('connect', () => (s.destroy(), resolve(true)));
  s.once('error', () => resolve(false));
  setTimeout(() => (s.destroy(), resolve(false)), 1500);
});

test('RLS holds behind PgBouncer transaction pooling under concurrent mixed-tenant load', { skip: !reachable && 'PgBouncer not running' }, async () => {
  const pool = new Pool({ host: 'localhost', port: PORT, user: 'agro_app', password: 'agro_app_dev', database: 'agro360', max: 20 });
  try {
    const ctx = (t: string, i: number) => ({ tenantId: t, actorId: null, correlationId: `pgb-${i}-12345678` });
    const jobs = Array.from({ length: 120 }, (_, i) => {
      const mine = i % 2 === 0 ? TENANT_A : TENANT_B;
      return withTenant(pool, ctx(mine.tenant, i), async (tx) => {
        await tx.query('SELECT pg_sleep(0.01)'); // hold the server connection so transactions really interleave
        const r = await tx.query<{ tenant_id: string }>('SELECT tenant_id FROM org.branch');
        return { mine: mine.tenant, seen: new Set(r.rows.map((x) => x.tenant_id)) };
      });
    });
    for (const { mine, seen } of await Promise.all(jobs)) {
      assert.ok(seen.size > 0, 'a tenant saw no rows (is the dev seed loaded? npm run env:seed)');
      assert.deepEqual([...seen], [mine], 'cross-tenant leak through the connection pool');
    }
    // After all transactions finished, a bare statement outside any tenant transaction must see nothing.
    const bare = await pool.query('SELECT count(*)::int AS n FROM org.branch');
    assert.equal(bare.rows[0].n, 0, 'tenant context leaked out of its transaction');
  } finally {
    await pool.end();
  }
});
