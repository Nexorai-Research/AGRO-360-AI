// Count cards on the reports opened a window that showed only the number again ("no further breakdown"), and the Customers report had no graphs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const pages = join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', 'pages');
const reports = readFileSync(join(pages, 'reports.js'), 'utf8').replace(/\s+/g, ' ');
const charts = readFileSync(join(pages, 'report-charts.js'), 'utf8');

/** The source from a card's label to the start of the next card, so a drill is looked for on that card only. */
const card = (start: string): string => {
  const at = reports.indexOf(start);
  assert.ok(at >= 0, `card not found: ${start}`);
  const next = reports.indexOf('kpiCard({', at + start.length);
  return reports.slice(at, next < 0 ? at + 900 : next);
};

for (const [name, start] of [
  ['Inventory group count', 'label: plain(d.groupBy).replace(/^./, (c) => c.toUpperCase()), value: String(rows.length)'],
  ['Purchases previous period', "label: 'Previous period', icon: 'calendar', value: m(d.previous.value)"],
  ['Walk-in sales', "label: 'Walk-in sales (no customer)'"],
  ['Staff count', "label: 'Staff', value: String(rows.length)"],
  ['Audit areas', "label: 'Areas', value: String((d.summary ?? []).length)"],
] as const)
  test(`${name} opens its records`, () => assert.match(card(start), /drill: /));

test('the Customers report draws who bought, what they spend and how concentrated', () => {
  for (const title of ['New against returning customers', 'Spend of the biggest customers', 'Where the spending comes from'])
    assert.ok(reports.includes(title), title);
});

test('a chart whose rows have their own order can ask to keep it', () => {
  assert.match(charts, /rank = true/);
  assert.match(charts, /rank && !isSequence/);
});
