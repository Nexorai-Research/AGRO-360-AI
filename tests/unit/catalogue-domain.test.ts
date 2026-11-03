import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  Reader,
  applyAdjustment,
  computeExpiry,
  ean13CheckDigit,
  ean13Modules,
  internalEan13,
  isValidEan13,
  parseBarcode,
  parseCategory,
  parseCsv,
  parseProductCreate,
  parseProductPatch,
  toCsv,
} from '../../modules/catalogue/src/domain/catalogue.ts';

const UUID = '018f0000-0000-7000-8000-000000000001';
const fails = (fn: () => unknown, field?: string): void => {
  try {
    fn();
  } catch (e: any) {
    assert.equal(e.code, 'VALIDATION_FAILED');
    if (field)
      assert.ok(
        e.details.errors.some((x: any) => x.field === field),
        `expected error on ${field}, got ${JSON.stringify(e.details.errors)}`,
      );
    return;
  }
  assert.fail('expected a validation error');
};

test('EAN-13: check digit, validity and the 5901234123457 symbol', () => {
  assert.equal(ean13CheckDigit('590123412345'), 7);
  assert.ok(isValidEan13('5901234123457'));
  assert.ok(!isValidEan13('5901234123458'));
  const m = ean13Modules('5901234123457');
  assert.equal(m.length, 95);
  assert.ok(m.startsWith('101') && m.endsWith('101'));
  assert.equal(m.slice(45, 50), '01010');
  assert.equal(m.slice(3, 10), '0001011'); // L9
  assert.equal(m.slice(10, 17), '0100111'); // G0
  assert.equal(m.slice(50, 57), '1100110'); // R1
});

test('internal EAN-13 starts with 2, is valid and sequence-bound', () => {
  const c = internalEan13(1);
  assert.equal(c.length, 13);
  assert.ok(c.startsWith('2') && isValidEan13(c));
  assert.notEqual(internalEan13(2), c);
  assert.throws(() => internalEan13(0));
});

test('computeExpiry clamps to month end', () => {
  assert.equal(computeExpiry('2026-01-31', 1), '2026-02-28');
  assert.equal(computeExpiry('2028-01-31', 1), '2028-02-29');
  assert.equal(computeExpiry('2026-11-15', 24), '2028-11-15');
  assert.equal(computeExpiry('2026-12-31', 2), '2027-02-28');
});

test('applyAdjustment rounds half away from zero to 4 dp', () => {
  assert.equal(applyAdjustment('100', '10'), '110.0000');
  assert.equal(applyAdjustment('100', '-5.5'), '94.5000');
  assert.equal(applyAdjustment('0.0001', '50'), '0.0002'); // 0.00015 -> 0.0002
  assert.equal(applyAdjustment('33.3333', '10'), '36.6666');
});

test('CSV round trip with quotes, commas, newlines; formula guard', () => {
  const rows = [
    ['a', 'b,c', 'd"e'],
    ['line\nbreak', '', '=SUM(A1)'],
  ];
  const text = toCsv(rows);
  assert.ok(text.includes("'=SUM(A1)"));
  const back = parseCsv(text);
  assert.deepEqual(back[0], rows[0]);
  assert.equal(back[1]![0], 'line\nbreak');
  assert.equal(back[1]![2], "'=SUM(A1)");
  assert.deepEqual(parseCsv('﻿x,y\r\n1,2'), [
    ['x', 'y'],
    ['1', '2'],
  ]);
  assert.throws(() => parseCsv('a,"b'));
});

test('Reader decimal rules', () => {
  const ok = new Reader({ a: '125.5', b: 3, c: '1e3', d: '1.23456', e: '-1', f: '0' }, ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.equal(ok.decimal('a', { dp: 4 }), '125.5000');
  assert.equal(ok.decimal('b', { dp: 2 }), '3.00');
  assert.equal(ok.decimal('c', { dp: 2 }), undefined);
  assert.equal(ok.decimal('d', { dp: 4 }), undefined);
  assert.equal(ok.decimal('e', { dp: 2 }), undefined);
  assert.equal(ok.decimal('f', { dp: 2, positive: true }), undefined);
  assert.deepEqual(ok.errs.map((x) => x.field).sort(), ['c', 'd', 'e', 'f']);
});

test('parsers reject unknown keys and enforce MRP rules', () => {
  fails(() => parseCategory({ name: 'X', tenantId: UUID }, 'create'), 'tenantId');
  fails(() => parseProductCreate({ name: 'P', categoryId: UUID, baseUomId: UUID, sellingPrice: '10', hack: 1 }), 'hack');
  fails(() => parseProductCreate({ name: 'P', categoryId: UUID, baseUomId: UUID, sellingPrice: '10' }), 'mrp'); // MRP required
  fails(() => parseProductCreate({ name: 'P', categoryId: UUID, baseUomId: UUID, sellingPrice: '11', mrp: '10' }), 'sellingPrice');
  const okNoMrp = parseProductCreate({ name: 'P', categoryId: UUID, baseUomId: UUID, sellingPrice: '11', mrpControlled: false });
  assert.equal(okNoMrp.price?.sellingPrice, '11.0000');
  fails(
    () => parseProductCreate({ name: 'P', categoryId: UUID, baseUomId: UUID, sellingPrice: '1', mrp: '2', expiryTracked: true, batchTracked: false }),
    'expiryTracked',
  );
  fails(() => parseProductPatch({}), 'body');
  fails(() => parseProductPatch({ price: { foo: 1 } }));
  fails(() => parseBarcode({ barcode: '5901234123458', kind: 'EAN13' }), 'barcode');
  fails(() => parseBarcode({ barcode: '2000000000008', kind: 'EAN13' }), 'barcode');
  assert.equal(parseBarcode({ generate: true }).generate, true);
});
