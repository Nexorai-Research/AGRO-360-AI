import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { billSummary, lineFigures, rupees } from '../../apps/web/src/counter-bill.js';

test('the bill box names the bill type in words and labels every amount with the rupee sign', () => {
  const s = billSummary({
    docType: 'BILL_OF_SUPPLY',
    placeOfSupply: '27',
    totals: { gross: '100.00', discount: '0', taxable: '100.00', cgst: '0', sgst: '0', igst: '0', roundOff: '0', total: '100.00' },
  });
  assert.equal(s.heading, 'Bill of supply · place of supply 27');
  assert.deepEqual(s.rows, [
    ['Subtotal', '₹100.00'],
    ['GST', '₹0.00'],
  ]);
  assert.equal(s.total, '₹100.00');
  assert.ok(!JSON.stringify(s).includes('OF_SUPPLY'));
});

test('a tax invoice shows discount as a deduction, the taxable value and the taxes', () => {
  const s = billSummary({
    docType: 'TAX_INVOICE',
    placeOfSupply: '27',
    totals: { gross: '1000', discount: '50', taxable: '950', cgst: '23.75', sgst: '23.75', igst: '0', roundOff: '0.50', total: '998.00' },
  });
  assert.deepEqual(s.rows, [
    ['Subtotal', '₹1,000.00'],
    ['Discount', '−₹50.00'],
    ['Taxable value', '₹950.00'],
    ['CGST', '₹23.75'],
    ['SGST', '₹23.75'],
    ['Round off', '₹0.50'],
    ['GST', '₹47.50'],
  ]);
});

test('the GST line is always there, with the rates of the lines', () => {
  const lines = (...r: string[]) => r.map((ratePct) => ({ ratePct }));
  const bill = (l: unknown[], tax: string) => billSummary({ docType: 'TAX_INVOICE', lines: l, totals: { gross: '100', tax, total: '100' } }).rows.at(-1);
  assert.deepEqual(bill(lines('0.00'), '0.00'), ['GST 0%', '₹0.00']);
  assert.deepEqual(bill(lines('5.00', '5.00'), '9.52'), ['GST 5%', '₹9.52']);
  assert.deepEqual(bill(lines('18.00', '5.00'), '20.00'), ['GST 5% + 18%', '₹20.00']);
});

test('a line shows its rate and amount', () => {
  assert.deepEqual(lineFigures({ unitPrice: '120', qtyBase: '2', total: '240.00' }), { rate: '₹120.00', amount: '₹240.00', gst: '' });
  assert.deepEqual(lineFigures({ unitPrice: '100', qtyBase: '1', total: '105.00', ratePct: '5.00', tax: '5.00' }).gst, 'GST 5% · ₹5.00');
  assert.deepEqual(lineFigures(undefined), { rate: '—', amount: '—', gst: '' });
  assert.equal(rupees('-5000'), '−₹5,000.00');
  assert.equal(rupees('125000'), '₹1,25,000.00');
});

test('a money figure on a card gets the rupee sign, a count does not', async () => {
  // @ts-expect-error plain browser module without types
  const { withRupee } = await import('../../apps/web/src/counter-bill.js');
  assert.equal(withRupee('3,74,718.00'), '₹3,74,718.00');
  assert.equal(withRupee('-80.00'), '−₹80.00');
  assert.equal(withRupee('12'), '12');
  assert.equal(withRupee('2026-27'), '2026-27');
});
