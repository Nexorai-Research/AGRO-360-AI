import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shortStockMessage } from '../../modules/inventory/src/domain/inventory.ts';
import { taxGapMessage } from '../../modules/catalogue/src/domain/catalogue.ts';

// @ts-expect-error plain browser module without types
const { categoryTracking } = (await import('../../apps/web/src/product-rules.js')) as {
  categoryTracking: (c?: { batchRequired?: boolean; expiryRequired?: boolean }) => { batchTracked: boolean; expiryTracked: boolean };
};
// ui.js reads `location` when it loads; give it a stand-in
(globalThis as { location?: unknown }).location = { origin: 'http://localhost', hash: '' };
// @ts-expect-error plain browser module without types
const { mobileStartDropped } = (await import('../../apps/web/src/ui.js')) as { mobileStartDropped: (v: string) => boolean };

test("a new product takes its category's batch and expiry rule", () => {
  assert.deepEqual(categoryTracking({ batchRequired: true, expiryRequired: true }), { batchTracked: true, expiryTracked: true });
  assert.deepEqual(categoryTracking({ batchRequired: true }), { batchTracked: true, expiryTracked: false });
  assert.deepEqual(categoryTracking(undefined), { batchTracked: false, expiryTracked: false });
});

test('the mobile box can say why leading digits vanished', () => {
  assert.equal(mobileStartDropped('12345'), true);
  assert.equal(mobileStartDropped('0'), true);
  assert.equal(mobileStartDropped('98765'), false);
  assert.equal(mobileStartDropped('+91'), false);
  assert.equal(mobileStartDropped(''), false);
});

test('a document dated before the tax mapping starts says from which date it works', () => {
  assert.match(taxGapMessage('2026-11-29', '2026-11-24'), /start on 2026-11-29, but the document is dated 2026-11-24/);
  assert.equal(taxGapMessage(null, '2026-11-24'), 'this product has no HSN code or tax category on the document date');
});

test('a short-stock message names the product and the warehouse', () => {
  const m = shortStockMessage({ code: 'SKU-1', name: 'Urea 45 kg', warehouse: 'Shop counter', requested: '10.000000', available: '2.500000' });
  assert.equal(m, 'not enough stock of SKU-1 Urea 45 kg in Shop counter: requested 10, available 2.5');
  assert.match(shortStockMessage({ code: 'A', name: 'B', warehouse: 'C', requested: '100', available: '0.000000' }), /requested 100, available 0$/);
});
