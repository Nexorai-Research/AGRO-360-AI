import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as needs from '../../apps/web/src/screen-needs.js';

const N = needs as Record<'missingNeeds' | 'withScreenNeeds', (...a: any[]) => any>;

test('Sales, Purchases and Inventory say so when the branches and warehouses cannot be read', () => {
  for (const path of ['sales', 'purchase', 'inventory']) {
    assert.deepEqual(N.missingNeeds(path, [`${path}.view`]), ['org.config.view']);
    assert.deepEqual(N.missingNeeds(path, ['org.config.view']), []);
  }
});

test('only a screen with something missing is replaced; the menu keeps every entry', () => {
  const page = () => 'real';
  const routes = [
    { path: 'sales', page },
    { path: 'products', page },
  ];
  const explain = () => 'explained';
  const lacking = N.withScreenNeeds(routes, [], explain);
  assert.equal(lacking.length, 2);
  assert.equal(lacking[0].page, explain);
  assert.equal(lacking[1].page, page);
  assert.equal(N.withScreenNeeds(routes, ['org.config.view'], explain)[0].page, page);
});
