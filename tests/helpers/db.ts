import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Pool, migrate } from '#db';
import { ZERO_UUID, uuidv7 } from '#kernel';
import type { RequestContext } from '#kernel';
import { assertThrowawayDbName } from '../../scripts/ci/db-names.ts';

const here = dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = join(here, '..', '..', 'database', 'migrations');
const ADMIN_URL = process.env.PG_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:5433/postgres';

export interface TestDb {
  admin: Pool;
  app: Pool;
  /** Outbox relay connection: login role agro_relay (BYPASSRLS, privileges only on shared.outbox_message). */
  relay: Pool;
  /** Platform-scope connection: login role agro_platform (NOBYPASSRLS, privileges only on platform.* + INSERT on the outbox). */
  platform: Pool;
  name: string;
  drop(): Promise<void>;
}

const ensureAppRole = (maint: Pool): Promise<unknown> =>
  maint.query(`DO $$ BEGIN
      IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'agro_app') THEN
        CREATE ROLE agro_app LOGIN PASSWORD 'agro_app_dev' NOSUPERUSER NOBYPASSRLS;
      ELSE ALTER ROLE agro_app LOGIN PASSWORD 'agro_app_dev' NOSUPERUSER NOBYPASSRLS; END IF; END $$`);

/**
 * Creates (or recreates) a throw-away database with every migration applied. Used for the CI TEMPLATE database (scripts/ci/template-db.ts: with PG_TEMPLATE_DB
 * set, createTestDb clones it - a file copy, milliseconds - instead of replaying all migrations for every test file) and for the migrations smoke test.
 * It DROPS a database of that name first, so the name must be a throw-away one (agro_ci_* / agro_test_*): never agro360 or postgres.
 */
export async function createMigratedDb(templateName: string): Promise<void> {
  assertThrowawayDbName(templateName, 'template database');
  const maint = new Pool({ connectionString: ADMIN_URL, max: 1 });
  try {
    await ensureAppRole(maint);
    await maint.query(`DROP DATABASE IF EXISTS ${templateName} WITH (FORCE)`);
    await maint.query(`CREATE DATABASE ${templateName}`);
    const u = new URL(ADMIN_URL);
    u.pathname = `/${templateName}`;
    const admin = new Pool({ connectionString: u.toString(), max: 2 });
    try {
      await migrate(admin, MIGRATIONS_DIR);
    } finally {
      await admin.end();
    }
  } finally {
    await maint.end();
  }
}

/** Fresh database per test file: migrated by the admin role (or cloned from PG_TEMPLATE_DB), accessed by the non-superuser, non-BYPASSRLS app role. */
export async function createTestDb(): Promise<TestDb> {
  // validated first: a bad PG_TEMPLATE_DB must fail before any connection is opened
  const template = process.env.PG_TEMPLATE_DB ? assertThrowawayDbName(process.env.PG_TEMPLATE_DB, 'PG_TEMPLATE_DB') : undefined;
  const url = new URL(ADMIN_URL);
  const maint = new Pool({ connectionString: ADMIN_URL, max: 1 });
  await ensureAppRole(maint);
  const name = `agro_test_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await maint.query(template ? `CREATE DATABASE ${name} TEMPLATE ${template}` : `CREATE DATABASE ${name}`);
  const adminDbUrl = new URL(ADMIN_URL);
  adminDbUrl.pathname = `/${name}`;
  const admin = new Pool({ connectionString: adminDbUrl.toString(), max: 4 });
  if (!template) await migrate(admin, MIGRATIONS_DIR);
  else {
    // A template made from an older checkout would silently give every test file the OLD schema; compare it with the migrations on disk.
    const have = new Set((await admin.query<{ version: string }>('SELECT version FROM public.schema_migrations')).rows.map((r) => r.version));
    const want = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql'));
    const missing = want.filter((f) => !have.has(f));
    if (missing.length || have.size !== want.length) {
      await admin.end();
      await maint.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await maint.end();
      throw new Error(
        `template database "${template}" is stale (it lacks ${missing.join(', ') || 'nothing but has extra migrations'}); recreate it: node --import ./scripts/dev/register.mjs scripts/ci/template-db.ts ${template}`,
      );
    }
  }
  const app = new Pool({ host: url.hostname, port: Number(url.port || 5432), user: 'agro_app', password: 'agro_app_dev', database: name, max: 14 });
  await maint.query(`ALTER ROLE agro_relay LOGIN PASSWORD 'agro_relay_dev'`);
  const relay = new Pool({ host: url.hostname, port: Number(url.port || 5432), user: 'agro_relay', password: 'agro_relay_dev', database: name, max: 4 });
  await maint.query(`ALTER ROLE agro_platform LOGIN PASSWORD 'agro_platform_dev'`);
  const platform = new Pool({
    host: url.hostname,
    port: Number(url.port || 5432),
    user: 'agro_platform',
    password: 'agro_platform_dev',
    database: name,
    max: 6,
  });
  return {
    admin,
    app,
    relay,
    platform,
    name,
    async drop() {
      await app.end();
      await relay.end();
      await platform.end();
      await admin.end();
      // pool.end() only asks clients to close; the server-side sessions can outlive it for a moment. Dropping with FORCE in that window
      // kills a session whose client no longer has an error listener -> uncaughtException (flaky on fast Linux CI). Wait until they are gone.
      for (let i = 0; i < 200; i++) {
        const r = await maint.query<{ n: number }>('SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = $1', [name]);
        if (r.rows[0]?.n === 0) break;
        await new Promise((res) => setTimeout(res, 25));
      }
      await maint.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await maint.end();
    },
  };
}

export interface World {
  tenantId: string;
  branchId: string;
  warehouseId: string;
  skuId: string;
  uomId: string;
  batchOld: string;
  batchNew: string;
  periodId: string;
  ctx: RequestContext;
}

/** Seed one tenant with branch, warehouse, SKU, two batches (FEFO), chart of accounts, an open period and a document series. */
export async function seedWorld(
  db: TestDb,
  opts: { code?: string; stockOld?: string; stockNew?: string; periodStatus?: 'OPEN' | 'LOCKED' } = {},
): Promise<World> {
  const code = opts.code ?? 't' + Math.random().toString(36).slice(2, 7);
  const w: World = {
    tenantId: uuidv7(),
    branchId: uuidv7(),
    warehouseId: uuidv7(),
    skuId: uuidv7(),
    uomId: uuidv7(),
    batchOld: uuidv7(),
    batchNew: uuidv7(),
    periodId: uuidv7(),
    ctx: { tenantId: '', actorId: uuidv7(), correlationId: 'test-' + code },
  };
  (w.ctx as { tenantId: string }).tenantId = w.tenantId;
  const q = (t: string, v: unknown[] = []) => db.admin.query(t, v);
  await q(`INSERT INTO platform.tenant (id, code, name, status) VALUES ($1, $2, $3, 'ACTIVE')`, [w.tenantId, code, `Tenant ${code}`]);
  await q(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'MAIN', 'Main branch')`, [w.tenantId, w.branchId]);
  await q(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, 'WH1', 'Main godown')`, [
    w.tenantId,
    w.warehouseId,
    w.branchId,
  ]);
  await q(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, 'TAX_INVOICE', '2026-27', 'INV/2627/')`, [
    w.tenantId,
    uuidv7(),
    w.branchId,
  ]);
  for (const [dt, pre] of [
    ['PURCHASE_ORDER', 'PO1/26/'],
    ['GRN', 'GRN1/26/'],
    ['PURCHASE_BILL', 'PB1/26/'],
    ['DEBIT_NOTE', 'DN1/26/'],
    ['PAYMENT', 'PAY1/26/'],
    ['CREDIT_NOTE', 'CN1/26/'],
    ['RECEIPT', 'RCT1/26/'],
  ] as const)
    await q(`INSERT INTO org.document_series (tenant_id, id, branch_id, doc_type, fy, prefix) VALUES ($1, $2, $3, $4, '2026-27', $5)`, [
      w.tenantId,
      uuidv7(),
      w.branchId,
      dt,
      pre,
    ]);
  await q(`INSERT INTO catalogue.uom (tenant_id, id, code, name) VALUES ($1, $2, 'KG', 'Kilogram')`, [w.tenantId, w.uomId]);
  await q(
    `INSERT INTO catalogue.sku (tenant_id, id, code, name, base_uom_id, batch_tracked, expiry_tracked) VALUES ($1, $2, 'FERT-1', 'NPK 10-26-26 50kg', $3, true, true)`,
    [w.tenantId, w.skuId, w.uomId],
  );
  await q(
    `INSERT INTO inventory.batch (tenant_id, id, sku_id, batch_no, expiry_date) VALUES ($1, $2, $3, 'B-OLD', '2027-03-31'), ($1, $4, $3, 'B-NEW', '2028-03-31')`,
    [w.tenantId, w.batchOld, w.skuId, w.batchNew],
  );
  for (const [batch, qty, cost] of [
    [w.batchOld, opts.stockOld ?? '5', '100'],
    [w.batchNew, opts.stockNew ?? '5', '110'],
  ] as const) {
    await q(`INSERT INTO inventory.stock_balance (tenant_id, warehouse_id, sku_id, batch_id, on_hand, avg_cost) VALUES ($1, $2, $3, $4, $5, $6)`, [
      w.tenantId,
      w.warehouseId,
      w.skuId,
      batch,
      qty,
      cost,
    ]);
    if (Number(qty) > 0) {
      await q(
        `INSERT INTO inventory.stock_movement (tenant_id, id, warehouse_id, sku_id, batch_id, movement_type, qty_base, unit_cost, source_type) VALUES ($1, $2, $3, $4, $5, 'OPENING', $6, $7, 'opening')`,
        [w.tenantId, uuidv7(), w.warehouseId, w.skuId, batch, qty, cost],
      );
    }
  }
  await q(`INSERT INTO finance.fiscal_period (tenant_id, id, start_date, end_date, status) VALUES ($1, $2, '2026-04-01', '2027-03-31', $3)`, [
    w.tenantId,
    w.periodId,
    opts.periodStatus ?? 'OPEN',
  ]);
  for (const [c, n, t] of [
    ['1010', 'Cash in hand', 'ASSET'],
    ['1020', 'Bank', 'ASSET'],
    ['1200', 'Inventory', 'ASSET'],
    ['3020', 'Opening balance equity', 'EQUITY'],
    ['4010', 'Sales', 'INCOME'],
    ['5010', 'Cost of goods sold', 'EXPENSE'],
    ['5020', 'Inventory write-off / damage', 'EXPENSE'],
    ['5030', 'Inventory adjustment', 'EXPENSE'],
    // M06 procurement posts to these (migration 0016 / finance.defaults, D2708 codes)
    ['1300', 'Input tax receivable', 'ASSET'],
    ['2010', 'Accounts payable (control)', 'LIABILITY'],
    ['2100', 'GRNI accrual', 'LIABILITY'],
    ['5040', 'Purchase price variance', 'EXPENSE'],
    // M07 sales posts to these (D2708 template)
    ['1100', 'Accounts receivable (control)', 'ASSET'],
    ['2200', 'Output tax payable', 'LIABILITY'],
    ['2300', 'Customer advances', 'LIABILITY'],
    ['4020', 'Sales returns (contra)', 'INCOME'],
    ['4030', 'Discounts allowed (contra)', 'INCOME'],
    ['6900', 'Rounding', 'EXPENSE'],
    // M09 collections post to these (migration 0024)
    ['4040', 'Settlement discount allowed (contra)', 'INCOME'],
    ['4900', 'Other income', 'INCOME'],
    ['4910', 'Interest on overdue dues', 'INCOME'],
    ['4920', 'Bad debts recovered', 'INCOME'],
    ['5050', 'Bad debts written off', 'EXPENSE'],
  ] as const) {
    await q(`INSERT INTO finance.account (tenant_id, id, code, name, type) VALUES ($1, $2, $3, $4, $5)`, [w.tenantId, uuidv7(), c, n, t]);
  }
  // M03 configuration the document modules now require: an open financial year with monthly periods (the authority for period locks, CR-027) and enabled
  // payment modes mapped to the ledger accounts above (UC-044).
  const fy = uuidv7();
  const status = opts.periodStatus ?? 'OPEN';
  await q(`INSERT INTO org.financial_year (tenant_id, id, label, start_date, end_date) VALUES ($1, $2, '2026-27', '2026-04-01', '2027-03-31')`, [
    w.tenantId,
    fy,
  ]);
  await q(
    `INSERT INTO org.accounting_period (tenant_id, id, fy_id, label, start_date, end_date, status, locked_at, lock_reason)
     SELECT $1, gen_random_uuid(), $2, to_char(d, 'YYYY-MM'), d::date, (d + interval '1 month' - interval '1 day')::date, $3::text,
            CASE WHEN $3::text = 'LOCKED' THEN now() END, CASE WHEN $3::text = 'LOCKED' THEN 'seeded locked period for tests' END
       FROM generate_series('2026-04-01'::date, '2027-03-01'::date, interval '1 month') d`,
    [w.tenantId, fy, status],
  );
  await q(
    `INSERT INTO org.payment_mode (tenant_id, code, enabled, ledger_account_id) SELECT $1, v.code, true, a.id FROM (VALUES ('CASH','1010'),('UPI','1020'),('CARD','1020')) v(code, acct) JOIN finance.account a ON a.tenant_id = $1 AND a.code = v.acct`,
    [w.tenantId],
  );
  // every product sold needs a tax category (a tax invoice never guesses a rate): the seeded SKU is GST 0 % from 2000; tests that need a rate add a later mapping
  await q(`INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST0', 'GST 0%', 'GST', 0, '2000-01-01')`, [
    w.tenantId,
    uuidv7(),
  ]);
  await q(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2000-01-01', 'GST0')`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
  ]);
  void ZERO_UUID;
  return w;
}
