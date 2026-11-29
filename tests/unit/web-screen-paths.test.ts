import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = (name: string): string => readFileSync(new URL(`../../apps/web/src/pages/${name}`, import.meta.url), 'utf8');

// A failed list was swallowed on these forms, so a wrong address showed only as an empty drop-down.
test('the GST forms load suppliers and categories from the addresses the API serves', () => {
  const src = page('compliance.js');
  assert.doesNotMatch(src, /'\/categories'/);
  assert.doesNotMatch(src, /'\/suppliers\?/);
  assert.match(src, /'\/product-categories'/);
  assert.match(src, /'\/procurement\/suppliers\?limit=200'/);
});

test('the forecast accuracy screen drops empty sections instead of printing "null"', () => {
  const src = page('ai.js');
  const tab = src.slice(src.indexOf('async function accuracyTab()'), src.indexOf("sel.addEventListener('change'", src.indexOf('async function accuracyTab()')));
  assert.match(tab, /host\.replaceChildren\(\.\.\.sections\.filter\(Boolean\)\)/);
});
