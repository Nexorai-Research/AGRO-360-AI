import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import { salesAnalysis, staffProductivity } from '#reporting';
import type { ReportAccess } from '#reporting';
import { FULL_SALES_ACCESS, createSalesReturn, finalizeInvoice, getInvoice } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';

// The Staff report showed 560 as net sales while the Sales report showed 280 for the same dates: it added up the bills and left the returns out.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const D = '2026-06-15';
const R = { from: '2026-06-01', to: '2026-06-30' };
const access: ReportAccess = { scope: [], perms: ['reports.sales', 'reports.financial'], roles: ['franchise_admin'], userId: uuidv7() };

test('net sales by staff takes returns off, so it agrees with the sales report', async () => {
  const w = await seedWorld(db, { code: 'm13staffnet' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  const sell = (key: string) =>
    finalizeInvoice(
      db.app,
      w.ctx,
      {
        idempotencyKey: key,
        branchId: w.branchId,
        invoiceDate: D,
        tenders: [{ mode: 'CASH', amount: '20000' }],
        lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '1000' }],
      },
      FULL_SALES_ACCESS,
    );
  const first = await sell('m13-staffnet-1');
  await sell('m13-staffnet-2');
  const bill = await withTenant(db.app, w.ctx, (tx) => getInvoice(tx, first.result.invoiceId, []));
  await withTenant(db.app, w.ctx, (tx) =>
    createSalesReturn(
      tx,
      { invoiceId: bill.id, returnDate: D, reason: 'wrong item', refundMode: 'CASH', lines: [{ invoiceLineId: bill.lines[0]!.id, qty: '1' }] },
      [],
      FULL_SALES_ACCESS,
      { limit: async () => null },
    ),
  );

  const staff = await withTenant(db.app, w.ctx, (tx) => staffProductivity(tx, access, R));
  const sales = await withTenant(db.app, w.ctx, (tx) => salesAnalysis(tx, access, R));
  assert.equal(staff.rows.length, 1);
  assert.equal(staff.rows[0]!.bills, 2);
  assert.equal(staff.rows[0]!.returns, 1);
  assert.equal(staff.rows[0]!.netSales, sales.totals.netSales);
  assert.equal(staff.rows[0]!.avgBill, sales.totals.avgBill);
  assert.equal(staff.rows[0]!.discountPct, sales.totals.discountPct);
});
