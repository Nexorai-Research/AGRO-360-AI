import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import { salesAnalysis, staffProductivity } from '#reporting';
import type { ReportAccess } from '#reporting';
import { FULL_SALES_ACCESS, finalizeInvoice } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb } from '../helpers/db.ts';

// A bill records who finalized it as the sign-in subject of the token (identity.user_account.keycloak_sub), not the directory id.
// The staff and cashier figures must still name that person (they showed "Unknown" for every bill).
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

test('staff productivity and sales by cashier name the signed-in person who billed', async () => {
  const w = await seedWorld(db, { code: 'm13names' });
  await db.admin.query(
    `INSERT INTO identity.user_account (tenant_id, id, keycloak_sub, username, full_name, mobile, status) VALUES ($1, $2, $3, 'asha.c', 'Asha Cashier', '9000000001', 'ACTIVE')`,
    [
      w.tenantId,
      uuidv7(), // the directory id differs from the sign-in subject, as it does with a real identity provider
      w.ctx.actorId,
    ],
  );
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
      idempotencyKey: 'm13-names-1',
      branchId: w.branchId,
      invoiceDate: D,
      tenders: [{ mode: 'CASH', amount: '20000' }],
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '1000' }],
    },
    FULL_SALES_ACCESS,
  );

  const staff = await withTenant(db.app, w.ctx, (tx) => staffProductivity(tx, access, R));
  assert.deepEqual(
    staff.rows.map((x) => [x.name, x.bills]),
    [['Asha Cashier', 1]],
  );
  const byCashier = await withTenant(db.app, w.ctx, (tx) => salesAnalysis(tx, access, { ...R, groupBy: 'cashier' }));
  assert.deepEqual(
    byCashier.rows.map((x) => x.label),
    ['Asha Cashier'],
  );
});
