// QA T-04 to T-09, T-11 and T-12: the Home quick actions, the screens they open and the counter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const load = async (file: string): Promise<any> => import(`../../apps/web/src/${file}`);
const { isAtom, JOINED_FIGURES } = await load('cell-text.js');
const { productChoiceText, availableBySku } = await load('counter-choices.js');
const { orderLinesProblem } = await load('purchase-order-rules.js');
const { duesModel } = await load('collections-model.js');
const { PRODUCT_GAPS, productModel } = await load('area-models.js');
const src = (file: string) => readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', file), 'utf8');

test('T-04: a customer with only an advance on account is not counted as owing', () => {
  const dues = duesModel({
    totals: { NOT_DUE: '919.00' },
    rows: [
      { customerId: 'a', total: '500.00', buckets: { NOT_DUE: '500.00' } },
      { customerId: 'b', total: '419.00', buckets: { NOT_DUE: '419.00' } },
      { customerId: 'c', total: '0.00', onAccount: '611.00', buckets: {} },
    ],
  });
  assert.equal(dues.debtorCount, 2);
  assert.match(src('pages/home.js'), /const owing = duesModel\(r\)\.debtorCount/);
});

test('T-05: the MRP refusal is shown at the MRP box and the star follows the tick', () => {
  const page = src('pages/products.js');
  assert.match(page, /untick "MRP item"\)'\), \{ field: 'mrp' \}/);
  assert.match(page, /inputs\.mrpControlled\.addEventListener\('change', mark\)/);
});

test('T-06: the dashboard counts with the same rules the list filters with', () => {
  const p = (o: object) => ({ status: 'ACTIVE', sellable: true, sellingPrice: '10', reorderLevel: '1', regulatedType: 'NONE', ...o });
  const all = [
    p({}),
    p({ sellingPrice: null }),
    p({ reorderLevel: null }),
    p({ status: 'INACTIVE', saleBlocked: true }),
    p({ status: 'ARCHIVED', banned: true }),
  ];
  const model = productModel(all);
  for (const key of ['noPrice', 'noReorderLevel', 'blocked']) assert.equal(all.filter(PRODUCT_GAPS[key].has).length, model[key], key);
  const dashboard = src('pages/products-dashboard.js');
  for (const filter of [/gap: 'noPrice'/, /gap: 'noReorderLevel'/, /gap: 'blocked'/, /priceStatus: 'DRAFT'/]) assert.match(dashboard, filter);
});

test('T-07: the three "add" quick actions ask their screen for the new-record form', () => {
  const home = src('pages/home.js');
  for (const path of ['purchase', 'products', 'customers']) assert.match(home, new RegExp(`path: '${path}',[^}]*intent: 'new'`));
  for (const file of ['pages/purchase.js', 'pages/products.js', 'pages/customers.js']) assert.match(src(file), /ctx\.intent === 'new' && can\(/);
});

test('T-08: going to another page takes the side window away', () => {
  const drawer = src('drawer.js');
  assert.match(drawer, /addEventListener\('hashchange', onNavigate\)/);
  assert.match(drawer, /removeEventListener\('hashchange', onNavigate\)/);
});

test('T-09: amounts, codes and dates are one value; names still wrap between words', () => {
  for (const one of ['₹11,800.00', '−₹80.00', 'CGST+SGST', 'SKU-000006', '2027-03-31', '31/03/2027', '31 Mar 2027']) assert.ok(isAtom(one), one);
  for (const many of ['Demo Supplier 001', 'QA Test Seed 1kg']) assert.ok(!isAtom(many), many);
  assert.deepEqual('NPK 10-26-26 50kg'.split(JOINED_FIGURES), ['NPK ', '10-26-26', ' 50kg']);
  const css = src('styles.css');
  const rule = css.match(/\n\.table-wrap th,\r?\n\.table-wrap td \{([^}]*)\}/)?.[1] ?? '';
  assert.doesNotMatch(rule.replace(/\/\*[\s\S]*?\*\//g, ''), /anywhere|break-all|word-break: break-word/);
});

test('T-11: the product list says price and stock, counted per product over its batches', () => {
  const money = (v: unknown) => `₹${v}`;
  const p = { code: 'SKU-7', name: 'Seed', sellingPrice: '50' };
  assert.equal(productChoiceText(p, 0, money), 'SKU-7 - Seed · ₹50 · out of stock');
  assert.equal(productChoiceText(p, 12, money), 'SKU-7 - Seed · ₹50 · 12 in stock');
  assert.equal(productChoiceText({ ...p, sellingPrice: null }, null, money), 'SKU-7 - Seed'); // stock not known: nothing is claimed
  const held = availableBySku([
    { skuId: 'a', available: '3' },
    { skuId: 'a', available: '4' },
  ]);
  assert.equal(held.get('a'), 7);
  assert.match(src('flat.css'), /\.counter-side > \.pay-panel \{[^}]*position: static;[^}]*inset: auto;/);
});

test('T-12: purchase order lines are explained in the words of the form', () => {
  const line = { skuId: 'a', qty: '2', rate: '50', discountPct: '' };
  const empty = { skuId: '', qty: '', rate: '', discountPct: '' };
  assert.equal(orderLinesProblem([line, empty]), '');
  assert.match(orderLinesProblem([empty]), /Add at least one product/);
  assert.match(orderLinesProblem([{ ...line, skuId: '' }]), /Line 1: choose the product/);
  assert.match(orderLinesProblem([line, { ...empty, qty: '1' }]), /Line 2: choose the product/); // not silently dropped
  assert.match(orderLinesProblem([{ ...line, qty: '0' }]), /quantity/);
  assert.match(orderLinesProblem([{ ...line, rate: '' }]), /rate/);
  assert.equal(orderLinesProblem([{ ...line, rate: '0' }]), '');
  assert.match(orderLinesProblem([line, line]), /already on another line/);
});
