import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import { salesAnalysis } from '#reporting';
import type { ReportAccess } from '#reporting';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';

// The Sales graphs compare this period with the one before it: net sales, margin, discount and bills, with margin hidden from a reader who may not see cost.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const access = (perms: string[]): ReportAccess => ({ scope: [], perms, roles: ['franchise_admin'], userId: uuidv7() });

test('the earlier period carries net sales, discount, bills and margin; margin needs the financial permission', async () => {
  const w = await seedWorld(db, { code: 'm13prev' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  await finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: 'm13-prev-1',
      branchId: w.branchId,
      invoiceDate: '2026-05-15', // inside the period before June
      tenders: [{ mode: 'CASH', amount: '20000' }],
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '1000', discountPct: '10' }],
    },
    FULL_SALES_ACCESS,
  );
  const range = { from: '2026-06-01', to: '2026-06-30' };
  const full = await withTenant(db.app, w.ctx, (tx) => salesAnalysis(tx, access(['reports.sales', 'reports.financial']), range));
  assert.equal(full.previous.netSales, '900.00');
  assert.equal(full.previous.discount, '100.00');
  assert.equal(full.previous.bills, 1);
  assert.equal(typeof full.previous.margin, 'string');
  const plain = await withTenant(db.app, w.ctx, (tx) => salesAnalysis(tx, access(['reports.sales']), range));
  assert.equal(plain.previous.margin, null);
  assert.equal(plain.previous.discount, '100.00');
});
