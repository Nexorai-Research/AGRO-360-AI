import { test } from 'node:test';
import assert from 'node:assert/strict';

type Line = { skuId: string; warehouseId: string };
// @ts-expect-error plain browser module without types
const { branchWarehouses, chooseWarehouse, moveLines } = (await import('../../apps/web/src/counter-stock.js')) as {
  branchWarehouses: (w: { id: string; branchId: string }[], b: string) => { id: string }[];
  chooseWarehouse: (list: { id: string }[], wanted: string) => string | undefined;
  moveLines: (lines: Line[], to: string, reservation?: Line | null) => Line[];
};

const warehouses = [
  { id: 'w1', branchId: 'main' },
  { id: 'w2', branchId: 'other' },
  { id: 'w3', branchId: 'main' },
];

test('the counter offers every warehouse of the branch, not only the first one', () => {
  assert.deepEqual(
    branchWarehouses(warehouses, 'main').map((w) => w.id),
    ['w1', 'w3'],
  );
});

test('the chosen warehouse is kept while it belongs to the branch, otherwise the first one is used', () => {
  const main = branchWarehouses(warehouses, 'main');
  assert.equal(chooseWarehouse(main, 'w3'), 'w3');
  assert.equal(chooseWarehouse(main, 'w2'), 'w1');
  assert.equal(chooseWarehouse(main, ''), 'w1');
  assert.equal(chooseWarehouse([], 'w1'), undefined);
});

test('changing the warehouse moves the lines on the bill, except the one that takes reserved stock', () => {
  const lines = [
    { skuId: 'a', warehouseId: 'w1' },
    { skuId: 'b', warehouseId: 'w1' },
  ];
  assert.deepEqual(
    moveLines(lines, 'w3').map((l) => l.warehouseId),
    ['w3', 'w3'],
  );
  assert.deepEqual(
    moveLines(lines, 'w3', { skuId: 'b', warehouseId: 'w1' }).map((l) => l.warehouseId),
    ['w3', 'w1'],
  );
  assert.equal(lines[0]!.warehouseId, 'w1', 'the old lines are not changed in place');
});
