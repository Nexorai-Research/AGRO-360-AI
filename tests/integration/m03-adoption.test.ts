import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import { finalizeInvoice } from '#sales';
import type { FinalizeInvoiceCommand } from '#sales';
import { receiveStock } from '#inventory';
import { postJournal } from '#finance';
import { configureSeries, updateTaxSetting, getTaxSetting } from '#org';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// The modules that depend on M03 (sales M07, stock M05, finance M10) obey its configuration: branch/warehouse state, financial years and period locks,
// payment-mode ledgers, composition scheme and numbering. Each refusal must happen BEFORE anything is consumed (stock, numbers, journals).
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});

const cmd = (w: World, key: string, over: Partial<FinalizeInvoiceCommand> = {}): FinalizeInvoiceCommand => ({
  idempotencyKey: key,
  branchId: w.branchId,
  invoiceDate: '2026-06-15',
  tenderMode: 'CASH',
  lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '1', unitPrice: '250' }],
  ...over,
});
const q = <R extends object = Record<string, unknown>>(w: World, sql: string, v: unknown[] = []) =>
  withTenant(db.app, w.ctx, (tx) => tx.query<R & Record<string, unknown>>(sql, v)).then((r) => r.rows);
const onHand = async (w: World) => Number((await q<{ n: string }>(w, `SELECT coalesce(sum(on_hand),0)::text AS n FROM inventory.stock_balance`))[0]!.n);
const seriesNext = async (w: World, docType = 'TAX_INVOICE') =>
  Number((await q<{ n: string }>(w, `SELECT next_no::text AS n FROM org.document_series WHERE doc_type = $1 AND branch_id = $2`, [docType, w.branchId]))[0]!.n);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);
const nothingConsumed = async (w: World, stock: number, next: number) => {
  assert.equal(await onHand(w), stock, 'stock untouched');
  assert.equal(await seriesNext(w), next, 'no invoice number consumed');
  assert.equal((await q(w, `SELECT 1 FROM sales.invoice`)).length, 0, 'no invoice written');
  assert.equal((await q(w, `SELECT 1 FROM finance.journal`)).length, 0, 'no journal posted');
};

test('sales respects branch and warehouse state: inactive branch, non-sellable / inactive / foreign warehouses are refused with nothing consumed', async () => {
  const w = await seedWorld(db, { code: 'ad1' });
  const stock = await onHand(w);
  const next = await seriesNext(w);

  const otherBranch = uuidv7();
  const foreignWh = uuidv7();
  await db.admin.query(`INSERT INTO org.branch (tenant_id, id, code, name) VALUES ($1, $2, 'OTH', 'Other store')`, [w.tenantId, otherBranch]);
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name) VALUES ($1, $2, $3, 'OTH-WH', 'Other godown')`, [
    w.tenantId,
    foreignWh,
    otherBranch,
  ]);
  await refused(
    finalizeInvoice(db.app, w.ctx, cmd(w, 'a-1', { lines: [{ skuId: w.skuId, warehouseId: foreignWh, qty: '1', unitPrice: '250' }] })),
    'WAREHOUSE_BRANCH_MISMATCH',
  );

  const quarantine = uuidv7();
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'QRN', 'Quarantine', 'QUARANTINE')`, [
    w.tenantId,
    quarantine,
    w.branchId,
  ]);
  await refused(
    finalizeInvoice(db.app, w.ctx, cmd(w, 'a-2', { lines: [{ skuId: w.skuId, warehouseId: quarantine, qty: '1', unitPrice: '250' }] })),
    'WAREHOUSE_NOT_SELLABLE',
  );

  await db.admin.query(`UPDATE org.warehouse SET status = 'INACTIVE' WHERE id = $1`, [w.warehouseId]);
  await refused(finalizeInvoice(db.app, w.ctx, cmd(w, 'a-3')), 'WAREHOUSE_INACTIVE');
  await db.admin.query(`UPDATE org.warehouse SET status = 'ACTIVE' WHERE id = $1`, [w.warehouseId]);

  await db.admin.query(`UPDATE org.branch SET status = 'INACTIVE' WHERE id = $1`, [w.branchId]);
  await refused(finalizeInvoice(db.app, w.ctx, cmd(w, 'a-4')), 'BRANCH_INACTIVE');
  await db.admin.query(`UPDATE org.branch SET status = 'ACTIVE' WHERE id = $1`, [w.branchId]);

  await nothingConsumed(w, stock, next);
  assert.equal(
    (await finalizeInvoice(db.app, w.ctx, cmd(w, 'a-5'))).result.number,
    'INV/2627/000001',
    'the same branch sells normally once everything is active',
  );
});

test('stock authority (M05): sellability is enforced where stock is issued; receiving into an inactive warehouse is refused, into quarantine is allowed', async () => {
  const w = await seedWorld(db, { code: 'ad2' });
  const quarantine = uuidv7();
  await db.admin.query(`INSERT INTO org.warehouse (tenant_id, id, branch_id, code, name, kind) VALUES ($1, $2, $3, 'QRN', 'Quarantine', 'QUARANTINE')`, [
    w.tenantId,
    quarantine,
    w.branchId,
  ]);
  await withTenant(db.app, w.ctx, (tx) => receiveStock(tx, { warehouseId: quarantine, skuId: w.skuId, qty: '4', unitCost: '90', movementType: 'ADJUST_PLUS' }));
  assert.equal(Number((await q<{ n: string }>(w, `SELECT on_hand::text AS n FROM inventory.stock_balance WHERE warehouse_id = $1`, [quarantine]))[0]!.n), 4);
  await refused(
    finalizeInvoice(db.app, w.ctx, cmd(w, 'b-1', { lines: [{ skuId: w.skuId, warehouseId: quarantine, qty: '1', unitPrice: '250' }] })),
    'WAREHOUSE_NOT_SELLABLE',
  );
  await db.admin.query(`UPDATE org.warehouse SET status = 'INACTIVE' WHERE id = $1`, [quarantine]);
  await refused(
    withTenant(db.app, w.ctx, (tx) => receiveStock(tx, { warehouseId: quarantine, skuId: w.skuId, qty: '1', unitCost: '90', movementType: 'ADJUST_PLUS' })),
    'WAREHOUSE_INACTIVE',
  );
});

test('financial years and period locks (UC-040, CR-027): M03 is the authority - no year / locked month refuse the sale before numbers or stock are used', async () => {
  const w = await seedWorld(db, { code: 'ad3' });
  const stock = await onHand(w);
  const next = await seriesNext(w);
  await refused(finalizeInvoice(db.app, w.ctx, cmd(w, 'c-1', { invoiceDate: '2019-01-15' })), 'NO_FINANCIAL_YEAR');
  await db.admin.query(
    `UPDATE org.accounting_period SET status = 'LOCKED', locked_at = now(), lock_reason = 'month closed after GST return' WHERE tenant_id = $1 AND label = '2026-06'`,
    [w.tenantId],
  );
  await refused(finalizeInvoice(db.app, w.ctx, cmd(w, 'c-2')), 'PERIOD_LOCKED');
  await nothingConsumed(w, stock, next);
  // a different month is still open, and the journal's anchor period is the M03 period itself
  const ok = await finalizeInvoice(db.app, w.ctx, cmd(w, 'c-3', { invoiceDate: '2026-07-10' }));
  assert.equal(ok.result.number, 'INV/2627/000001');
  const link = await q<{ same: boolean }>(
    w,
    `SELECT EXISTS (SELECT 1 FROM org.accounting_period p WHERE p.id = j.period_id) AS same FROM finance.journal j WHERE j.purpose = 'SALE'`,
  );
  assert.equal(link[0]!.same, true, 'journals reference the M03 period (finance.fiscal_period only mirrors it)');
  // finance enforces the same authority for any other poster
  await refused(
    withTenant(db.app, w.ctx, (tx) =>
      postJournal(tx, {
        journalDate: '2026-06-20',
        sourceType: 'test',
        sourceId: uuidv7(),
        purpose: 'ADJ',
        lines: [
          { accountCode: '1010', debit: '10' },
          { accountCode: '4010', credit: '10' },
        ],
      }),
    ),
    'PERIOD_LOCKED',
  );
});

test('payment modes (UC-044): a tender posts to the LEDGER MAPPED to its payment mode; a disabled mode refuses the sale before anything is consumed', async () => {
  const w = await seedWorld(db, { code: 'ad4' });
  const stock = await onHand(w);
  const next = await seriesNext(w);
  await db.admin.query(`UPDATE org.payment_mode SET enabled = false WHERE tenant_id = $1 AND code = 'UPI'`, [w.tenantId]);
  await refused(finalizeInvoice(db.app, w.ctx, cmd(w, 'd-1', { tenderMode: 'UPI_MANUAL' })), 'PAYMENT_MODE_DISABLED');
  await nothingConsumed(w, stock, next);

  // re-map CASH to a different asset account: the debit must land there, not on the legacy hard-coded 1010
  const till = uuidv7();
  await db.admin.query(`INSERT INTO finance.account (tenant_id, id, code, name, type) VALUES ($1, $2, '1015', 'Counter till', 'ASSET')`, [w.tenantId, till]);
  await db.admin.query(`UPDATE org.payment_mode SET ledger_account_id = $2 WHERE tenant_id = $1 AND code = 'CASH'`, [w.tenantId, till]);
  const r = await finalizeInvoice(db.app, w.ctx, cmd(w, 'd-2'));
  const debit = await q<{ code: string }>(
    w,
    `SELECT a.code FROM finance.journal_line l JOIN finance.journal j ON j.id = l.journal_id JOIN finance.account a ON a.id = l.account_id
      WHERE j.purpose = 'SALE' AND j.source_id = $1 AND l.debit > 0`,
    [r.result.invoiceId],
  );
  assert.deepEqual(
    debit.map((x) => x.code),
    ['1015'],
  );

  // UPI mapped to the bank ledger posts to 1020
  await db.admin.query(`UPDATE org.payment_mode SET enabled = true WHERE tenant_id = $1 AND code = 'UPI'`, [w.tenantId]);
  const u = await finalizeInvoice(db.app, w.ctx, cmd(w, 'd-3', { tenderMode: 'UPI_MANUAL' }));
  const bank = await q<{ code: string }>(
    w,
    `SELECT a.code FROM finance.journal_line l JOIN finance.journal j ON j.id = l.journal_id JOIN finance.account a ON a.id = l.account_id
      WHERE j.purpose = 'SALE' AND j.source_id = $1 AND l.debit > 0`,
    [u.result.invoiceId],
  );
  assert.deepEqual(
    bank.map((x) => x.code),
    ['1020'],
  );
});

test('composition scheme (UC-041) and numbering (UC-042): a composition dealer issues a bill of supply from its own series; a missing series refuses the sale cleanly', async () => {
  const w = await seedWorld(db, { code: 'ad5' });
  await db.admin.query(`INSERT INTO org.tax_setting (tenant_id, composition_scheme) VALUES ($1, true)`, [w.tenantId]);
  assert.equal((await withTenant(db.app, w.ctx, (tx) => getTaxSetting(tx))).compositionScheme, true);
  const stock = await onHand(w);
  await refused(finalizeInvoice(db.app, w.ctx, cmd(w, 'e-1')), 'SERIES_NOT_CONFIGURED');
  assert.equal(await onHand(w), stock, 'the failed numbering rolled the whole sale back');
  await withTenant(db.app, w.ctx, (tx) =>
    configureSeries(tx, { branchId: w.branchId, docType: 'BILL_OF_SUPPLY', fy: '2026-27', prefix: 'BOS/2627/', padding: 5 }).catch((e: unknown) => e),
  );
  // configureSeries needs the FY in org.financial_year (seeded) - it is, so the series now exists
  const ok = await finalizeInvoice(db.app, w.ctx, cmd(w, 'e-2'));
  assert.equal(ok.result.number, 'BOS/2627/00001');
  assert.equal((await q<{ doc_type: string }>(w, `SELECT doc_type FROM sales.invoice WHERE id = $1`, [ok.result.invoiceId]))[0]!.doc_type, 'BILL_OF_SUPPLY');
  // back to a regular dealer: tax invoices again, their own gapless counter untouched by the bills of supply
  const s = await withTenant(db.app, w.ctx, (tx) => getTaxSetting(tx));
  await withTenant(db.app, w.ctx, (tx) => updateTaxSetting(tx, { compositionScheme: false }, s.version));
  assert.equal((await finalizeInvoice(db.app, w.ctx, cmd(w, 'e-3'))).result.number, 'INV/2627/000001');
});
