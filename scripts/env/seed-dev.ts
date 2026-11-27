// Idempotent DEV seed: migrates the dev database and loads two demo tenants (A and B) with deterministic ids.
// Safe to re-run. Never run against a non-dev database.
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Pool, assertDeveloperDatabase, migrate } from '#db';
import { PG, TENANTS } from './dev-constants.ts';

const here = dirname(fileURLToPath(import.meta.url));
// WP-T3b deployment safety (D5): this script applies EVERY pending migration as the admin login, sets the application roles' passwords to the development values committed in this repository
// and loads demo tenants. It is for a developer's own disposable database. A server deployment sets AGRO_DEPLOY_ENV (infra/aws/compose.yml), and there it refuses to run unless the person
// at the keyboard states the consequences in AGRO_ALLOW_DEV_SEED. deploy.sh does not call it.
if (process.env.AGRO_DEPLOY_ENV && process.env.AGRO_ALLOW_DEV_SEED !== 'I_ACCEPT_DEMO_DATA_DEV_PASSWORDS_AND_UNAPPROVED_MIGRATIONS') {
  console.error(
    `refusing to seed: AGRO_DEPLOY_ENV="${process.env.AGRO_DEPLOY_ENV}" marks a server deployment. This script would apply unapproved migrations, set committed development passwords and load demo data.`,
  );
  process.exit(2);
}
const pool = new Pool({ connectionString: PG.adminUrl, max: 2 });
try {
  await assertDeveloperDatabase(pool, process.env.AGRO_DEV_DB_TOKEN); // only YOUR marked developer database; governed and unmarked databases are refused
  const guard = await pool.query<{ current_database: string }>('select current_database()');
  if (guard.rows[0]?.current_database !== 'agro360') throw new Error('refusing to seed: not the dev database "agro360"');

  await pool.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '${PG.appUser}') THEN
        CREATE ROLE ${PG.appUser} LOGIN PASSWORD '${PG.appPassword}' NOSUPERUSER NOBYPASSRLS;
      ELSE ALTER ROLE ${PG.appUser} LOGIN PASSWORD '${PG.appPassword}' NOSUPERUSER NOBYPASSRLS; END IF; END $$`);
  const m = await migrate(pool, join(here, '..', '..', 'database', 'migrations'));
  console.log(`migrations applied: ${m.applied.length}, already: ${m.alreadyApplied.length}`);
  // Outbox relay role (created NOLOGIN by migration 0006): dev gets a login; other environments set their own credential.
  await pool.query(`ALTER ROLE ${PG.relayUser} LOGIN PASSWORD '${PG.relayPassword}'`);
  // Platform-scope role (created NOLOGIN by migration 0008): dev gets a login; other environments set their own credential.
  await pool.query(`ALTER ROLE ${PG.platformUser} LOGIN PASSWORD '${PG.platformPassword}'`);

  for (const t of TENANTS) {
    const q = (sql: string, v: unknown[] = []) => pool.query(sql, v);
    await q(`INSERT INTO platform.tenant (id, code, name, status) VALUES ($1, $2, $3, 'ACTIVE') ON CONFLICT DO NOTHING`, [t.tenant, t.code, t.name]);
    await q(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'MAIN', 'Main branch') ON CONFLICT DO NOTHING`, [t.tenant, t.branch]);
    await q(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, 'WH1', 'Main godown') ON CONFLICT DO NOTHING`, [
      t.tenant,
      t.warehouse,
      t.branch,
    ]);
    await q(
      `INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, 'TAX_INVOICE', '2026-27', 'INV/2627/') ON CONFLICT DO NOTHING`,
      [t.tenant, t.series, t.branch],
    );
    await q(`INSERT INTO catalogue.uom (tenant_id, id, code, name) VALUES ($1, $2, 'KG', 'Kilogram') ON CONFLICT DO NOTHING`, [t.tenant, t.uom]);
    await q(
      `INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id, batch_tracked, expiry_tracked) VALUES ($1, $2, 'FERT-1', 'NPK 10-26-26 50kg', $3, true, true) ON CONFLICT DO NOTHING`,
      [t.tenant, t.sku, t.uom],
    );
    await q(
      `INSERT INTO inventory.batch (tenant_id, id, sku_id, batch_no, expiry_date) VALUES ($1, $2, $3, 'B-OLD', '2027-03-31'), ($1, $4, $3, 'B-NEW', '2028-03-31') ON CONFLICT DO NOTHING`,
      [t.tenant, t.batchOld, t.sku, t.batchNew],
    );
    for (const [batch, qty, cost] of [
      [t.batchOld, '50', '100'],
      [t.batchNew, '50', '110'],
    ] as const) {
      const ins = await q(
        `INSERT INTO inventory.stock_balance (tenant_id, warehouse_id, sku_id, batch_id, on_hand, avg_cost) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
        [t.tenant, t.warehouse, t.sku, batch, qty, cost],
      );
      if (ins.rowCount) {
        await q(
          `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type)
                 VALUES ($1, gen_random_uuid(), $2, $3, $4, 'OPENING', $5, $6, 'seed')`,
          [t.tenant, t.warehouse, t.sku, batch, qty, cost],
        );
      }
    }
    await q(
      `INSERT INTO finance.fiscal_period (tenant_id, id, start_date, end_date, status) VALUES ($1, $2, '2026-04-01', '2027-03-31', 'OPEN') ON CONFLICT DO NOTHING`,
      [t.tenant, t.period],
    );
    for (const [c, n, ty] of [
      ['1010', 'Cash in hand', 'ASSET'],
      ['1020', 'Bank', 'ASSET'],
      ['1200', 'Inventory', 'ASSET'],
      ['3020', 'Opening balance equity', 'EQUITY'],
      ['4010', 'Sales', 'INCOME'],
      ['5010', 'Cost of goods sold', 'EXPENSE'],
      ['5020', 'Inventory write-off / damage', 'EXPENSE'],
      ['5030', 'Inventory adjustment', 'EXPENSE'],
    ] as const) {
      await q(`INSERT INTO finance.account (tenant_id, id, code, name, type) VALUES ($1, gen_random_uuid(), $2, $3, $4) ON CONFLICT DO NOTHING`, [
        t.tenant,
        c,
        n,
        ty,
      ]);
    }
    // Payment modes the sales slice posts through (M03 UC-044): cash and UPI/card mapped to the demo ledger accounts. Idempotent and dev-only.
    await q(
      `INSERT INTO org.payment_mode (tenant_id, code, enabled, ledger_account_id) SELECT $1, v.code, true, a.id FROM (VALUES ('CASH','1010'),('UPI','1020'),('CARD','1020')) v(code, acct) JOIN finance.account a ON a.tenant_id = $1 AND a.code = v.acct
         ON CONFLICT (tenant_id, code) DO UPDATE SET enabled = true, ledger_account_id = EXCLUDED.ledger_account_id WHERE org.payment_mode.ledger_account_id IS NULL`,
      [t.tenant],
    );
  }
  const n = await pool.query<{ n: string }>('select count(*)::text as n from platform.tenant');
  console.log(`dev seed complete: ${n.rows[0]?.n} tenants (${TENANTS.map((x) => x.code).join(', ')})`);
} finally {
  await pool.end();
}
