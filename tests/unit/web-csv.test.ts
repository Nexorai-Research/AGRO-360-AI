import { test } from 'node:test';
import assert from 'node:assert/strict';

// The browser modules read `location` when they load; give them a stand-in so the pure CSV function can be tested in Node.
(globalThis as { location?: unknown }).location = { origin: 'http://localhost', hash: '' };
// @ts-expect-error plain browser module without types
const { toCsv } = (await import('../../apps/web/src/ui.js')) as { toCsv: (titles: string[], rows: string[][]) => string };

test('CSV export quotes cells and neutralises spreadsheet formulas', () => {
  const csv = toCsv(
    ['Name', 'Note'],
    [
      ['Ravi, K', '=HYPERLINK("x")'],
      ['A', 'say "hi"'],
    ],
  );
  const lines = csv.split('\r\n');
  assert.equal(lines[0], 'Name,Note');
  assert.equal(lines[1], '"Ravi, K","\'=HYPERLINK(""x"")"');
  assert.equal(lines[2], 'A,"say ""hi"""');
});
