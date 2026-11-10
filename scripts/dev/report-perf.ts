// Performance proof for the M13 dashboard (UC-223: "loads in 3 seconds on 1M invoice lines"). Seeds one throw-away franchise with N invoice lines straight into a throw-away database,
// then times the owner dashboard, the sales analysis and the profitability report. Not part of CI. Usage:
//   PG_ADMIN_URL=postgres://postgres:postgres@localhost:5433/postgres node --import ./scripts/dev/register.mjs scripts/dev/report-perf.ts [lines=1000000]
import { withTenant } from '#kernel';
import { ensureSalesSummary, ownerDashboard, profitability, salesAnalysis } from '#reporting';
import { createTestDb, seedWorld } from '../../tests/helpers/db.ts';

const lines = Number(process.argv[2] ?? 1_000_000);
const perInvoice = 5;
const invoices = Math.ceil(lines / perInvoice);
const db = await createTestDb();
try {
  const w = await seedWorld(db, { code: 'perf', stockOld: '100', stockNew: '100' });
  const t0 = Date.now();
  await db.admin.query(
    `INSERT INTO sales.invoice (tenant_id, id, branch_id, number, status, invoice_date, subtotal, tax_total, total, tender_mode, idempotency_key, finalized_at)
     SELECT $1, gen_random_uuid(), $2, 'P' || g, 'FINALIZED', (current_date - (g % 365))::date, 1000, 0, 1000, 'CASH', 'perf-' || g, now() - interval '30 days'
       FROM generate_series(1, $3::int) g`,
    [w.tenantId, w.branchId, invoices],
  );
  await db.admin.query(
    `INSERT INTO sales.invoice_line (tenant_id, id, invoice_id, line_no, sku_id, warehouse_id, batch_id, qty_base, unit_price, unit_cost, line_total, gross_amount, discount_amount, taxable_value, tax_rate_pct, cgst, sgst, igst, price_overridden)
     SELECT i.tenant_id, gen_random_uuid(), i.id, n, $2, $3, $4, 2, 100, 60, 200, 200, 0, 200, 0, 0, 0, 0, false
       FROM sales.invoice i CROSS JOIN generate_series(1, $5::int) n WHERE i.tenant_id = $1`,
    [w.tenantId, w.skuId, w.warehouseId, w.batchOld, perInvoice],
  );
  await db.admin.query('ANALYZE sales.invoice, sales.invoice_line');
  console.log(`seeded ${invoices * perInvoice} invoice lines in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  const access = {
    scope: [],
    perms: ['reports.sales', 'reports.financial', 'reports.purchase', 'reports.receivables', 'inventory.view', 'customer.view'],
    roles: [],
    userId: undefined,
  };
  const time = async (name: string, fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<unknown>): Promise<void> => {
    const s = Date.now();
    await withTenant(db.app, w.ctx, fn);
    console.log(`${name}: ${((Date.now() - s) / 1000).toFixed(2)} s`);
  };
  await time('first-time build of the sales projection (once per franchise)', (tx) => ensureSalesSummary(tx, new Date().toISOString().slice(0, 10)));
  await time('owner dashboard (this year)', (tx) => ownerDashboard(tx, access, { period: 'year' }));
  await time('owner dashboard (this month)', (tx) => ownerDashboard(tx, access, { period: 'month' }));
  await time('sales analysis by product (1 year)', (tx) =>
    salesAnalysis(tx, access, { groupBy: 'product', from: new Date(Date.now() - 364 * 86400000).toISOString().slice(0, 10) }),
  );
  await time('profitability by batch (1 year)', (tx) =>
    profitability(tx, access, { groupBy: 'batch', from: new Date(Date.now() - 364 * 86400000).toISOString().slice(0, 10) }),
  );
} finally {
  if (process.env.KEEP_DB) console.log(`kept database ${db.name}`);
  else await db.drop();
}
