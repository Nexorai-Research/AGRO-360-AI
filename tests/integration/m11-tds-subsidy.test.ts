import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { accountBalance } from '#finance';
import { buildRegister, createTdsSection, recordTdsForBill, tdsDueForBills, tdsReport, updateSettings as updateComplianceSettings } from '#compliance';
import {
  NO_ACCESS,
  NO_LIMITS,
  approveOrder,
  createBill,
  createGrn,
  createOrder,
  createPayment,
  createSupplier,
  postBill,
  receiveGrn,
  submitOrder,
} from '#procurement';
import { NO_SALES_ACCESS, finalizeInvoice } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M11 UC-206: the TDS counted on a purchase bill is withheld by the M06 payment, posted to the TDS payable ledger, and the TDS report shows computed vs withheld vs pending.
// M11 UC-209: the fertiliser register splits its sales by the M04 subsidised flag.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2], actor?: string) =>
  withTenant(db.app, actor ? ({ ...w.ctx, actorId: actor } as RequestContext) : w.ctx, fn);
const num = (s: unknown): number => Number(s);

test('UC-206 the TDS report ties the deduction counted on the bill to what the payments withheld and posted to the ledger, and shows what is still to be withheld', async () => {
  const w = await seedWorld(db, { code: 'td1', stockOld: '0', stockNew: '0' });
  const officer = uuidv7();
  const approver = uuidv7();
  const accountant = uuidv7();
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST5', 'GST 5%', 'GST', 5, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(`INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code) VALUES ($1, $2, $3, '2020-01-01', 'GST5')`, [
    w.tenantId,
    uuidv7(),
    w.skuId,
  ]);
  const sup = await run(w, (tx) => createSupplier(tx, { name: 'Coromandel Agro Pvt Ltd', gstin: '27AAACC1234F1Z8', stateCode: '27', creditDays: 30 }), officer);
  await run(w, (tx) => updateComplianceSettings(tx, { tdsEnabled: true }, 1));
  await run(w, (tx) =>
    createTdsSection(tx, {
      code: '194Q',
      kind: 'TDS',
      partyType: 'SUPPLIER',
      name: 'Purchase of goods',
      ratePct: '10',
      ratePctNoPan: '20',
      annualThreshold: '0',
      effectiveFrom: '2020-01-01',
    }),
  );
  const po = await run(
    w,
    (tx) =>
      createOrder(tx, {
        branchId: w.branchId,
        supplierId: sup.id,
        warehouseId: w.warehouseId,
        orderDate: '2026-06-01',
        lines: [{ skuId: w.skuId, qty: '10', rate: '1000' }],
      }),
    officer,
  );
  await run(w, (tx) => submitOrder(tx, NO_LIMITS, po.id, undefined), officer);
  const ap = await run(w, (tx) => approveOrder(tx, NO_LIMITS, NO_ACCESS, po.id, {}, undefined), approver);
  const g = await run(
    w,
    (tx) =>
      createGrn(tx, {
        poId: ap.id,
        receiptDate: '2026-06-10',
        lines: [{ poLineId: ap.lines[0]!.id, receivedQty: '10', batchNo: 'TB1', mfgDate: '2026-06-01', expiryDate: '2028-06-01' }],
      }),
    officer,
  );
  const grn = await run(w, (tx) => receiveGrn(tx, g.id), officer);
  const draft = await run(
    w,
    (tx) =>
      createBill(tx, {
        supplierId: sup.id,
        branchId: w.branchId,
        supplierInvoiceNo: 'T-1',
        invoiceDate: '2026-06-01',
        lines: [{ grnLineId: grn.lines[0]!.id, qty: '10', rate: '1000' }],
      }),
    officer,
  );
  const b = await run(w, (tx) => postBill(tx, draft.id), accountant);
  await run(w, (tx) =>
    recordTdsForBill(tx, {
      id: b.id,
      number: b.number ?? 'B',
      supplierInvoiceNo: 'T-1',
      date: '2026-06-01',
      branchId: w.branchId,
      supplierId: sup.id,
      supplierName: 'Coromandel Agro Pvt Ltd',
      supplierGstin: '27AAACC1234F1Z8',
      supplierPan: null,
      tdsApplicable: true,
      intraState: true,
      taxable: '10000',
      cgst: '250',
      sgst: '250',
      igst: '0',
      total: '10500',
      lines: [],
    }),
  );
  const range = { from: '2026-06-01', to: '2026-06-30' };
  const before0 = await run(w, (tx) => tdsReport(tx, range));
  assert.deepEqual([before0.books.computed, before0.books.withheld, before0.books.pending], ['1000.00', '0.00', '1000.00'], 'counted, nothing withheld yet');
  const pay = (amount: string) =>
    run(
      w,
      (tx) =>
        createPayment(
          tx,
          { supplierId: sup.id, branchId: w.branchId, paymentDate: '2026-07-05', modeCode: 'CASH', amount, allocations: [{ billId: b.id, amount }] },
          undefined,
          tdsDueForBills,
        ),
      accountant,
    );
  await pay('5250');
  const half = await run(w, (tx) => tdsReport(tx, range));
  assert.deepEqual([half.books.withheld, half.books.pending], ['500.00', '500.00'], 'half paid, half the TDS withheld');
  assert.equal(num(await run(w, (tx) => accountBalance(tx, '2270'))), -500, 'the report equals the TDS payable ledger');
  await pay('5250');
  const full = await run(w, (tx) => tdsReport(tx, range));
  assert.deepEqual([full.books.computed, full.books.withheld, full.books.pending], ['1000.00', '1000.00', '0.00']);
  assert.equal(num(await run(w, (tx) => accountBalance(tx, '2270'))), -1000);
  assert.equal(full.total, '1000.00', 'the register total agrees with the books');
  // another franchise sees none of it
  const o = await seedWorld(db, { code: 'td2' });
  assert.equal((await run(o, (tx) => tdsReport(tx, range))).books.computed, '0.00');
});

test('UC-209 the fertiliser register splits sales by the subsidised flag; a non-fertiliser register has no split', async () => {
  const w = await seedWorld(db, { code: 'fs1', stockOld: '20', stockNew: '20' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01')`,
    [w.tenantId, uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '31051000')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  await db.admin.query(`UPDATE catalogue.sku SET regulated_type = 'FERTILIZER' WHERE tenant_id = $1 AND id = $2`, [w.tenantId, w.skuId]);
  const lic = uuidv7();
  await db.admin.query(
    `INSERT INTO org.licence (tenant_id, id, branch_id, licence_type, number, issuing_authority, valid_from, valid_to) VALUES ($1, $2, $3, 'FERTILIZER', 'LIC-1', 'District Office', '2025-01-01', '2030-12-31')`,
    [w.tenantId, lic, w.branchId],
  );
  await db.admin.query(`INSERT INTO org.licence_category (tenant_id, licence_id, category_code) VALUES ($1, $2, 'FERTILIZER')`, [w.tenantId, lic]);
  let k = 0;
  const sell = (qty: string, farmerRef?: string) =>
    finalizeInvoice(
      db.app,
      w.ctx,
      {
        idempotencyKey: `fs-${++k}`,
        branchId: w.branchId,
        invoiceDate: '2026-06-15',
        tenders: [{ mode: 'CASH', amount: '20000' }],
        ...(farmerRef ? { farmerRef } : {}),
        lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty, unitPrice: '1000' }],
      },
      NO_SALES_ACCESS,
    );
  await sell('2'); // not subsidised
  await db.admin.query(`UPDATE catalogue.sku SET is_subsidized = true, requires_farmer_id = true, mrp_controlled = true WHERE tenant_id = $1 AND id = $2`, [
    w.tenantId,
    w.skuId,
  ]);
  await sell('3', 'AADHAAR-1111');
  await sell('1', 'AADHAAR-2222');
  await sell('4', 'AADHAAR-1111');
  const reg = await run(w, (tx) => buildRegister(tx, 'FERTILIZER', '2026-06'));
  assert.ok(reg.subsidySplit);
  // the split follows the product's CURRENT subsidised flag (the flag is not stamped on the invoice line), so the earlier unflagged sale now counts as subsidised too
  assert.deepEqual(
    [
      reg.subsidySplit.subsidizedQty,
      reg.subsidySplit.otherQty,
      reg.subsidySplit.subsidizedSales,
      reg.subsidySplit.otherSales,
      reg.subsidySplit.subsidizedBuyers,
    ],
    ['10.000', '0.000', 4, 0, 3],
  );
  await db.admin.query(`UPDATE catalogue.sku SET is_subsidized = false, subsidy_note = NULL WHERE tenant_id = $1 AND id = $2`, [w.tenantId, w.skuId]);
  const off = await run(w, (tx) => buildRegister(tx, 'FERTILIZER', '2026-06'));
  assert.deepEqual([off.subsidySplit!.subsidizedQty, off.subsidySplit!.otherQty, off.subsidySplit!.subsidizedBuyers], ['0.000', '10.000', 0]);
  assert.equal((await run(w, (tx) => buildRegister(tx, 'PESTICIDE', '2026-06'))).subsidySplit, undefined);
});
