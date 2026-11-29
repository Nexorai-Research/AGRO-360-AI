import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import { localizeDates } from '../../apps/web/src/date-text.js';

const fmt = (iso: string) => iso.split('-').reverse().join('/');
const loc = localizeDates as (t: string, f: (d: string) => string) => string;

test('a bare date and a date range follow the user format', () => {
  assert.equal(loc('2026-11-08', fmt), '08/11/2026');
  assert.equal(loc('2026-04-01 to 2026-04-30', fmt), '01/04/2026 to 30/04/2026');
  assert.equal(loc('DB-041 - exp 2028-11-08', fmt), 'DB-041 - exp 08/11/2028');
});

test('months, timestamps, codes and impossible dates are left alone', () => {
  assert.equal(loc('2026-11', fmt), '2026-11');
  assert.equal(loc('2026-11-08T10:00:00Z', fmt), '2026-11-08T10:00:00Z');
  assert.equal(loc('2026-11-08 10:00', fmt), '08/11/2026 10:00');
  assert.equal(loc('SKU-2026-11-0899', fmt), 'SKU-2026-11-0899');
  assert.equal(loc('1234-56-78', fmt), '1234-56-78');
  assert.equal(loc('PO1/26/000034', fmt), 'PO1/26/000034');
});
