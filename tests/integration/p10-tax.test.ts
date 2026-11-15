import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { uuidv7, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { computeTaxLine } from '#compliance';
import { accountBalance } from '#finance';
import { FULL_SALES_ACCESS, createSalesReturn, finalizeInvoice, getInvoice, gstOutwardData } from '#sales';
import type { SalesDeps } from '#sales';
import { createTestDb, seedWorld } from '../helpers/db.ts';
import type { TestDb, World } from '../helpers/db.ts';

// Prompt 10 WP-10-09. GST maths in exact paise against an independent integer calculation; the tax of an invoice is a snapshot that a later rate change does not touch; a credit note keeps the
// link to its invoice and the rate of that invoice; and the GST data of a period reconciles with the output-tax account. No rate is invented: the fixtures use 18 % and 5 % only as test data.
let db: TestDb;
before(async () => {
  db = await createTestDb();
});
after(async () => {
  await db.drop();
});
const D = '2026-06-15';
const deps: SalesDeps = { limit: async () => null };
const run = <T>(w: World, fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db.app, w.ctx as RequestContext, fn);
const paise = (s: string): bigint => {
  const [i, f = ''] = s.split('.');
  return BigInt(i!) * 100n + BigInt((f + '00').slice(0, 2));
};
const roundDiv = (a: bigint, b: bigint): bigint => (a * 2n + b) / (2n * b); // half up for non-negative values

test('line tax equals an independent integer calculation; taxable + tax = total, CGST + SGST = tax, halves differ by at most a paisa, inter-state is all IGST', () => {
  let n = 0;
  for (const rate of ['0', '5', '12', '18', '28']) {
    for (const gross of ['0.01', '0.99', '1.00', '19.99', '100.00', '999.99', '12345.67', '999999999.99']) {
      for (const disc of ['0.00', '0.01']) {
        if (paise(disc) > paise(gross)) continue;
        for (const inclusive of [false, true]) {
          for (const intra of [true, false]) {
            const r = computeTaxLine({ gross, discount: disc, ratePct: rate, kind: 'GST' }, { intraState: intra, pricesIncludeTax: inclusive });
            const net = paise(gross) - paise(disc);
            const rt = BigInt(rate);
            const expTax = inclusive ? net - roundDiv(net * 100n, 100n + rt) : roundDiv(net * rt, 100n);
            assert.equal(paise(r.tax), expTax, `${gross}-${disc} @${rate} incl=${inclusive}`);
            assert.equal(paise(r.taxable) + paise(r.tax), paise(r.total));
            assert.equal(paise(r.cgst) + paise(r.sgst) + paise(r.igst), paise(r.tax));
            if (intra) {
              assert.equal(paise(r.igst), 0n);
              assert.ok(
                paise(r.cgst) >= paise(r.sgst) && paise(r.cgst) - paise(r.sgst) <= 1n,
                'halves differ by at most one paisa, the odd paisa sits in CGST (pinned by gst-engine.test)',
              );
            } else assert.equal(paise(r.cgst) + paise(r.sgst), 0n);
            n++;
          }
        }
      }
    }
  }
  assert.ok(n > 300);
});

test('non-GST kinds carry no tax; a discount above the line and a negative amount are refused', () => {
  for (const kind of ['EXEMPT', 'NIL', 'NON_GST'] as const) {
    const r = computeTaxLine({ gross: '1000', discount: '0', ratePct: '18', kind }, { intraState: true, pricesIncludeTax: false });
    assert.deepEqual([r.tax, r.total], ['0.00', '1000.00'], kind);
  }
  assert.throws(() => computeTaxLine({ gross: '10', discount: '11', ratePct: '18', kind: 'GST' }, { intraState: true, pricesIncludeTax: false }), RangeError);
  assert.throws(() => computeTaxLine({ gross: '-1', discount: '0', ratePct: '18', kind: 'GST' }, { intraState: true, pricesIncludeTax: false }), RangeError);
});

test('a later rate change does not touch an old invoice; its credit note keeps the link and the invoice rate; GST data reconciles with the output-tax account', async () => {
  const w = await seedWorld(db, { code: 'p10t', stockOld: '40', stockNew: '40' });
  await db.admin.query(`UPDATE org.branch SET state_code = '27' WHERE tenant_id = $1`, [w.tenantId]);
  await db.admin.query(
    `INSERT INTO org.tax_rate (tenant_id, id, code, name, kind, rate_pct, effective_from) VALUES ($1, $2, 'GST18', 'GST 18%', 'GST', 18, '2020-01-01'), ($1, $3, 'GST5', 'GST 5%', 'GST', 5, '2020-01-01')`,
    [w.tenantId, uuidv7(), uuidv7()],
  );
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2020-01-01', 'GST18', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  const sold = await finalizeInvoice(
    db.app,
    w.ctx,
    {
      idempotencyKey: `p10t-${uuidv7()}`,
      branchId: w.branchId,
      invoiceDate: D,
      tenders: [{ mode: 'CASH', amount: '2360' }],
      lines: [{ skuId: w.skuId, warehouseId: w.warehouseId, qty: '2', unitPrice: '1000' }],
    },
    FULL_SALES_ACCESS,
  );
  const invId = sold.result.invoiceId;
  const inv0 = await run(w, (tx) => getInvoice(tx, invId));
  // the rate of the product falls to 5 % from 1 July
  await db.admin.query(
    `INSERT INTO catalogue.sku_tax (tenant_id, id, sku_id, effective_from, tax_code, hsn_code) VALUES ($1, $2, $3, '2026-07-01', 'GST5', '3105')`,
    [w.tenantId, uuidv7(), w.skuId],
  );
  const snapshot = async () =>
    JSON.stringify(
      (
        await db.admin.query(`SELECT rate_pct::text, taxable::text, cgst::text, sgst::text FROM sales.invoice_tax WHERE tenant_id = $1 AND invoice_id = $2`, [
          w.tenantId,
          invId,
        ])
      ).rows,
    );
  const before = await snapshot();
  const ret = await run(w, (tx) =>
    createSalesReturn(
      tx,
      { invoiceId: invId, returnDate: '2026-07-10', reason: 'one bag returned', refundMode: 'CASH', lines: [{ invoiceLineId: inv0.lines[0]!.id, qty: '1' }] },
      undefined,
      FULL_SALES_ACCESS,
      deps,
    ),
  );
  assert.equal(await snapshot(), before, 'the invoice tax snapshot is unchanged');
  const link = (
    await db.admin.query(
      `SELECT invoice_id::text, taxable::text, cgst::text, sgst::text, total::text FROM sales.sales_return WHERE tenant_id = $1 AND id = $2`,
      [w.tenantId, ret.id],
    )
  ).rows[0]!;
  assert.equal(link.invoice_id, invId, 'the credit note points at its invoice');
  assert.deepEqual(
    [link.taxable, link.cgst, link.sgst, link.total],
    ['1000.0000', '90.0000', '90.0000', '1180.0000'],
    'one of two units at the ORIGINAL 18 %, not the new 5 %',
  );
  // GST data: outward supplies in June, credit notes in July; the net of both equals the output-tax account
  const june = await run(w, (tx) => gstOutwardData(tx, { from: '2026-06-01', to: '2026-06-30' }));
  const july = await run(w, (tx) => gstOutwardData(tx, { from: '2026-07-01', to: '2026-07-31' }));
  assert.equal(june.invoices.length, 1);
  assert.equal(june.invoices[0]!.taxes[0]!.rate, '18.0000');
  const outward = Number(june.invoices[0]!.cgst) + Number(june.invoices[0]!.sgst) + Number(june.invoices[0]!.igst);
  const notes = july.notes;
  assert.equal(notes.length, 1);
  const credit = notes.reduce((s, c) => s + Number(c.cgst) + Number(c.sgst) + Number(c.igst), 0);
  const liability = -Number(await run(w, (tx) => accountBalance(tx, '2200')));
  assert.equal(outward - credit, liability, 'GST data (invoices less credit notes) equals the output-tax liability');
});
