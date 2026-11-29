import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { monthChoices } from '../../apps/web/src/month-select.js';

test('months are offered newest first as MM/YYYY, inside the limits', () => {
  assert.deepEqual(monthChoices({ today: '2026-11', min: '2026-09', max: '2026-11' }), [
    ['2026-11', '11/2026'],
    ['2026-10', '10/2026'],
    ['2026-09', '09/2026'],
  ]);
  const open = monthChoices({ today: '2026-01' });
  assert.equal(open[0][0], '2027-01');
  assert.equal(open.at(-1)[0], '2023-01');
  assert.ok(monthChoices({ today: '2026-11', value: '2019-04' }).some(([v]: string[]) => v === '2019-04'));
});
