import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amountInWords, computeTaxDocument, computeTaxLine, isValidGstin, placeOfSupply, splitGst } from '#compliance';
import { allocateBillDiscount, slice, withinPct } from '#sales';

// M11 GST engine and M07 money helpers: pure functions, every combination (UC-118 "unit tests for all combinations").
const L = (gross: string, ratePct: string, over: Record<string, unknown> = {}) => ({ gross, discount: '0', ratePct, kind: 'GST' as const, ...over });

test('exclusive prices: tax on top, CGST + SGST intra-state, IGST inter-state', () => {
  const intra = computeTaxLine(L('1000', '18'), { intraState: true, pricesIncludeTax: false });
  assert.deepEqual([intra.taxable, intra.cgst, intra.sgst, intra.igst, intra.total], ['1000.00', '90.00', '90.00', '0.00', '1180.00']);
  const inter = computeTaxLine(L('1000', '18'), { intraState: false, pricesIncludeTax: false });
  assert.deepEqual([inter.cgst, inter.sgst, inter.igst, inter.total], ['0.00', '0.00', '180.00', '1180.00']);
});

test('inclusive prices: the tax is split back out and taxable + tax equals the typed amount', () => {
  for (const [gross, rate] of [
    ['1180', '18'],
    ['105', '5'],
    ['99.99', '12'],
    ['1', '28'],
    ['0.01', '5'],
  ] as const) {
    const r = computeTaxLine(L(gross, rate), { intraState: true, pricesIncludeTax: true });
    assert.equal(r.total, Number(gross).toFixed(2), `${gross} @ ${rate}`);
    assert.equal(Number(r.cgst) + Number(r.sgst) + Number(r.igst), Number(r.tax));
  }
  const r = computeTaxLine(L('1180', '18'), { intraState: true, pricesIncludeTax: true });
  assert.deepEqual([r.taxable, r.tax], ['1000.00', '180.00']);
});

test('the odd paisa of an intra-state split goes to SGST; the halves always add up', () => {
  assert.deepEqual(splitGst('0.05', true), { cgst: '0.03', sgst: '0.02', igst: '0.00' });
  assert.deepEqual(splitGst('0.03', true), { cgst: '0.02', sgst: '0.01', igst: '0.00' });
  for (let p = 0; p <= 200; p++) {
    const tax = (p / 100).toFixed(2);
    const s = splitGst(tax, true);
    assert.equal((Number(s.cgst) + Number(s.sgst)).toFixed(2), tax);
  }
});

test('exempt, nil and non-GST lines carry no tax whatever rate is on the record; discount reduces taxable and tax', () => {
  for (const kind of ['EXEMPT', 'NIL', 'NON_GST'] as const) {
    const r = computeTaxLine(L('500', '18', { kind }), { intraState: true, pricesIncludeTax: false });
    assert.deepEqual([r.tax, r.total], ['0.00', '500.00']);
  }
  const d = computeTaxLine(L('1000', '18', { discount: '100' }), { intraState: true, pricesIncludeTax: false });
  assert.deepEqual([d.taxable, d.tax, d.total, d.taxableBeforeDiscount], ['900.00', '162.00', '1062.00', '1000.00']);
  const di = computeTaxLine(L('1180', '18', { discount: '118' }), { intraState: false, pricesIncludeTax: true });
  assert.deepEqual([di.taxable, di.igst, di.total, di.taxableBeforeDiscount], ['900.00', '162.00', '1062.00', '1000.00']);
  assert.throws(() => computeTaxLine(L('100', '18', { discount: '101' }), { intraState: true, pricesIncludeTax: false }), RangeError);
});

test('a document adds the lines and rounds the total to the rupee only when asked', () => {
  const lines = [L('99.99', '5'), L('250.50', '12')];
  const a = computeTaxDocument(lines, { intraState: true, pricesIncludeTax: false, roundToRupee: false });
  assert.equal(a.roundOff, '0.00');
  assert.equal(a.total, a.subtotal);
  const b = computeTaxDocument(lines, { intraState: true, pricesIncludeTax: false, roundToRupee: true });
  assert.equal(Number(b.total) % 1, 0);
  assert.equal((Number(b.subtotal) + Number(b.roundOff)).toFixed(2), b.total);
  assert.ok(Math.abs(Number(b.roundOff)) < 0.5 + 1e-9);
  assert.equal(b.lines.length, 2);
  // line values add to the document values
  assert.equal(lines.reduce((s, _l, i) => s + Number(b.lines[i]!.total), 0).toFixed(2), b.subtotal);
});

test('place of supply: a GSTIN decides, anyone else is supplied in the branch state', () => {
  assert.equal(placeOfSupply({ buyerGstin: '29ABCDE1234F1Z5', branchState: '27' }), '29');
  assert.equal(placeOfSupply({ buyerGstin: null, branchState: '27' }), '27');
  assert.equal(placeOfSupply({ branchState: '27' }), '27');
});

test('GSTIN structure', () => {
  assert.equal(isValidGstin('27ABCDE1234F1Z5'), true);
  for (const bad of ['', '27ABCDE1234F1Z', '27abcde1234f1z5', '00ABCDE1234F1Z5', '27ABCDE1234F0Z5', '27ABCDE1234F1X5'])
    assert.equal(isValidGstin(bad), false, bad);
});

test('amount in words uses the Indian grouping', () => {
  assert.equal(amountInWords('0'), 'Rupees Zero Only');
  assert.equal(amountInWords('2360'), 'Rupees Two Thousand Three Hundred Sixty Only');
  assert.equal(amountInWords('1234.50'), 'Rupees One Thousand Two Hundred Thirty Four and Fifty Paise Only');
  assert.equal(amountInWords('100000'), 'Rupees One Lakh Only');
  assert.equal(amountInWords('12345678.01'), 'Rupees One Crore Twenty Three Lakh Forty Five Thousand Six Hundred Seventy Eight and One Paise Only');
});

test('bill discount is shared by value and always adds up to the discount; slices of a line add up to the line', () => {
  for (const [d, nets] of [
    ['100', ['500', '300', '200']],
    ['0.01', ['1', '1', '1']],
    ['33.33', ['10', '20', '30']],
    ['5', ['5']],
  ] as const) {
    const s = allocateBillDiscount(d, nets);
    assert.equal(
      s.reduce((a, x) => a + Math.round(Number(x) * 100), 0),
      Math.round(Number(d) * 100),
      `${d} over ${nets}`,
    );
    s.forEach((x, i) => assert.ok(Number(x) <= Number(nets[i]), 'a share never exceeds its line'));
  }
  assert.deepEqual(allocateBillDiscount('0', ['10', '20']), ['0.00', '0.00']);
  const parts = [slice('100.00', '3', '0', '1'), slice('100.00', '3', '1', '2'), slice('100.00', '3', '2', '3')];
  assert.equal(
    parts.reduce((a, x) => a + Math.round(Number(x) * 100), 0),
    10000,
  );
  assert.equal(slice('100.00', '3', '0', '3'), '100.00');
});

test('percent-of-base limit check is exact and fails closed without a limit', () => {
  assert.equal(withinPct('10', '100', '10'), true);
  assert.equal(withinPct('10.01', '100', '10'), false);
  assert.equal(withinPct('1', '100', null), false);
  assert.equal(withinPct('0', '100', null), true);
});
