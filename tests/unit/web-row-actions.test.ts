import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { splitActions } from '../../apps/web/src/row-actions.js';

type Item = { name: string; disabled?: boolean; danger?: boolean };
const split = splitActions as (items: Item[]) => { shown: Item[]; folded: Item[] };
const names = (list: Item[]) => list.map((x) => x.name);

test('a short row of safe buttons is left alone', () => {
  const r = split([{ name: 'View' }, { name: 'Edit' }, { name: 'Print' }]);
  assert.deepEqual([names(r.shown), names(r.folded)], [['View', 'Edit', 'Print'], []]);
});

test('Delete goes behind More even on a short row', () => {
  const r = split([{ name: 'View' }, { name: 'Edit' }, { name: 'Delete', danger: true }]);
  assert.deepEqual([names(r.shown), names(r.folded)], [['View', 'Edit'], ['Delete']]);
});

test('a button that cannot be pressed goes behind More instead of sitting greyed on the row', () => {
  const r = split([{ name: 'View' }, { name: 'Edit', disabled: true }, { name: 'Delete', danger: true, disabled: true }]);
  assert.deepEqual([names(r.shown), names(r.folded)], [['View'], ['Edit', 'Delete']]);
});

test('a longer row keeps two that can be pressed and destroy nothing', () => {
  const r = split([{ name: 'View' }, { name: 'Edit', disabled: true }, { name: 'Delete', danger: true }, { name: 'Print' }, { name: 'Return' }]);
  assert.deepEqual(names(r.shown), ['View', 'Print']);
  assert.deepEqual(names(r.folded), ['Edit', 'Delete', 'Return']);
});

test('something stays in view even when every button is disabled or destructive', () => {
  const r = split([
    { name: 'A', danger: true },
    { name: 'B', disabled: true },
    { name: 'C', danger: true },
    { name: 'D', disabled: true },
  ]);
  assert.deepEqual([names(r.shown), names(r.folded)], [['A'], ['B', 'C', 'D']]);
});

test('a row with only Delete keeps it in view', () => {
  const r = split([{ name: 'Delete', danger: true }]);
  assert.deepEqual([names(r.shown), names(r.folded)], [['Delete'], []]);
});
