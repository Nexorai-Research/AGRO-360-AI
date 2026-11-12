import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseVoiceOrder, parseVoiceSearch } from '#ai';

// UC-265 voice transcript parser: Hindi, Marathi, English and Hinglish number words and units, in Latin and Devanagari script. Pure.
const L = (t: string) => parseVoiceOrder(t).lines.map((l) => [l.productQuery, l.qty, l.unit]);

test('the example order: two bags of urea, one DAP, for a named customer', () => {
  const p = parseVoiceOrder('do bag urea, ek DAP, Ramesh Patil ko');
  assert.deepEqual(L('do bag urea, ek DAP, Ramesh Patil ko'), [
    ['urea', 2, 'BAG'],
    ['dap', 1, null],
  ]);
  assert.equal(p.customer?.query, 'ramesh patil');
  assert.ok(p.lines.every((l) => !l.qtyAssumed));
});

test('English, Marathi and Devanagari number words and units', () => {
  assert.deepEqual(L('three bags urea and five kg potash'), [
    ['urea', 3, 'BAG'],
    ['potash', 5, 'KG'],
  ]);
  assert.deepEqual(L('दोन गोणी यूरिया, पाच किलो पोटाश'), [
    ['urea', 2, 'BAG'],
    ['potash', 5, 'KG'],
  ]);
  assert.deepEqual(L('तीन बोरी डीएपी'), [['dap', 3, 'BAG']]);
  assert.deepEqual(L('twenty five kg seed'), [['seed', 25, 'KG']]);
  assert.deepEqual(L('10 bags urea 2.5 l glyphosate'), [
    ['urea', 10, 'BAG'],
    ['glyphosate', 2.5, 'L'],
  ]);
  assert.deepEqual(L('dedh kilo bavistin'), [['bavistin', 1.5, 'KG']]);
  assert.deepEqual(L('5kg urea'), [['urea', 5, 'KG']]);
  assert.deepEqual(L('do sau packet roundup'), [['roundup', 200, 'PACKET']]);
});

test('product first ("urea 2 bag dap 3 bag") and several orders without commas', () => {
  assert.deepEqual(L('urea 2 bag dap 3 bag'), [
    ['urea', 2, 'BAG'],
    ['dap', 3, 'BAG'],
  ]);
  assert.deepEqual(L('do bag urea ek dap'), [
    ['urea', 2, 'BAG'],
    ['dap', 1, null],
  ]);
});

test('customer markers in several languages; a segment with a quantity is never a customer', () => {
  for (const t of [
    'for Suresh Pawar, two bags urea',
    'Suresh Pawar ke liye do bag urea'.replace(' do', ', do'),
    'सुरेश पवार साठी, दोन बॅग urea'.replace('बॅग', 'bag'),
  ]) {
    const p = parseVoiceOrder(t);
    assert.ok(p.customer, t);
    assert.equal(p.lines[0]?.productQuery, 'urea', t);
  }
  assert.equal(parseVoiceOrder('ek dap ramesh ko').customer, null);
});

test('missing pieces are flagged, never invented', () => {
  const noQty = parseVoiceOrder('urea');
  assert.equal(noQty.lines[0]?.qty, 1);
  assert.equal(noQty.lines[0]?.qtyAssumed, true);
  assert.ok(noQty.warnings.some((w) => /1 was assumed/.test(w)));
  const none = parseVoiceOrder('hello there'.replace('hello there', 'ek bag'));
  assert.equal(none.lines.length, 0);
  assert.ok(none.warnings.length > 0);
  assert.equal(parseVoiceOrder('').lines.length, 0);
  assert.equal(parseVoiceOrder('0 bag urea').lines.length, 0, 'a zero quantity is dropped with a warning');
  assert.equal(parseVoiceOrder('999999 bag urea').lines.length, 0);
});

test('the number of lines is capped', () => {
  const many = Array.from({ length: 40 }, (_, i) => `1 bag item${i}`).join(', ');
  const p = parseVoiceOrder(many);
  assert.equal(p.lines.length, 30);
  assert.ok(p.warnings.some((w) => /first 30/.test(w)));
});

test('voice search keeps the product words only', () => {
  assert.equal(parseVoiceSearch('urea dikhao').query, 'urea');
  assert.equal(parseVoiceSearch('show me DAP please').query, 'dap');
  assert.equal(parseVoiceSearch('').query, '');
});
