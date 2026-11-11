import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError, uuidv7, withTenant } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { FULL_SALES_ACCESS, NO_LIMITS, createSalesReturn, finalizeInvoice, getSalesReturn, renderCreditNotePdf } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// M07 credit note PDF (UC-127) on real PostgreSQL.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const run = <T>(ctx: RequestContext, fn: (tx: Tx) => Promise<T>) => withTenant(db.app, ctx, fn);
const refused = (p: Promise<unknown>, code: string) => assert.rejects(p, (e: unknown) => e instanceof DomainError && e.code === code, code);

async function world(code: string): Promise<World> {
  const w = await seedWorld(db, { code, stockOld: '20', stockNew: '20' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO catalogue.sku_price (tenant_id, id, sku_id, effective_from, mrp, selling_price) VALUES ($1, $2, $3, '2026-01-01', '1200', '1000')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  return w;
}

test('the credit note of a return renders as a PDF with its number, the invoice it is against and the exact total; another franchise cannot read it', async () => {
  const w = await world('cn1');
  const inv = await finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: 'cn-1',
      branchId: w.branchId,
      invoiceDate: '2026-06-15',
      tenderMode: 'CASH',
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '3' }],
    },
    FULL_SALES_ACCESS,
  );
  const line = (await db.admin.query(`SELECT id FROM sales.invoice_line WHERE invoice_id = $1`, [inv.result.invoiceId])).rows[0].id;
  const ret = await run(w.ctx, (tx) =>
    createSalesReturn(
      tx,
      { invoiceId: inv.result.invoiceId, returnDate: '2026-06-15', reason: 'wrong pack', refundMode: 'CASH', lines: [{ invoiceLineId: line, qty: '1' }] },
      undefined,
      FULL_SALES_ACCESS,
      NO_LIMITS,
    ),
  );
  const view = await run(w.ctx, (tx) => getSalesReturn(tx, ret.id));
  const pdf = await run(w.ctx, (tx) => renderCreditNotePdf(tx, ret.id));
  const text = pdf.toString('latin1');
  assert.equal(text.slice(0, 5), '%PDF-');
  assert.ok(text.includes('CREDIT NOTE'));
  assert.ok(text.includes(view.number), 'the credit note number is printed');
  assert.ok(text.includes(view.invoiceNumber), 'the invoice it is against is printed');
  assert.ok(text.includes(Number(view.total).toFixed(2)), 'the exact total is printed');
  assert.ok(text.endsWith('%%EOF\n'));
  const o = await world('cn2');
  await refused(
    run(o.ctx, (tx) => renderCreditNotePdf(tx, ret.id)),
    'NOT_FOUND',
  );
  await refused(
    run(w.ctx, (tx) => renderCreditNotePdf(tx, 'not-an-id')),
    'NOT_FOUND',
  );
});
