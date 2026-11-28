// Report tabs: the toolbar broke Download Excel onto a second line at 1100-1180px (and with the side menu), short card rows left half the screen empty, a chosen
// filter looked like an unchosen one, and Custom reports said nothing useful when empty.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = join(import.meta.dirname, '..', '..', 'apps', 'web', 'src');
const read = (file: string) => readFileSync(join(src, file), 'utf8');
const css = read('flat.css').replace(/\/\*[\s\S]*?\*\//g, '');
const reports = read('pages/reports.js');

test('the report toolbar is compact enough to stay on one row', () => {
  assert.match(css, /\.reports-screen \.toolbar\.report-bar:not\(\.report-filters\)\s*\{[^}]*gap:\s*8px 10px/);
  assert.match(css, /\.reports-screen \.toolbar\.report-bar:not\(\.report-filters\) select\s*\{[^}]*max-width/);
});

test('a short row of cards fills its width, and a lone card does not stretch right across', () => {
  assert.match(css, /\.reports-screen \.rcards\s*\{[^}]*flex-wrap:\s*wrap/);
  assert.match(css, /\.reports-screen \.rcards \.rcard:only-child\s*\{[^}]*max-width/);
});

test('a chosen filter of a report tab is marked', () => {
  assert.match(reports, /for \(const \{ el \} of filters\) el\.classList\.toggle\('chosen', el\.value !== ''\);/);
});

test('an empty list of custom reports says what to do, and shared reports are marked', () => {
  assert.match(reports, /'No custom reports yet\.',\s*'Choose sales, purchases, stock or receivables/);
  assert.match(reports, /chip\('Shared with you', 'off'\)/);
});
