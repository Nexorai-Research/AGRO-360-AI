// QA T-10 and T-13 to T-17: card labels, one way of refusing a form, the customer profile and small things.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const load = async (file: string): Promise<any> => import(`../../apps/web/src/${file}`);
const { invalidMessage, firstInvalid } = await load('form-check.js');
const src = (file: string) => readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', file), 'utf8');

test('T-13: a box that fails its rules is named in words', () => {
  const box = (validity: object, more: object = {}) => ({ validity: { valid: false, ...validity }, validationMessage: 'browser words', ...more });
  assert.equal(invalidMessage('Name', box({ valueMissing: true })), 'Name is required');
  assert.equal(invalidMessage('I agree', box({ valueMissing: true }, { type: 'checkbox' })), 'Tick "I agree" to continue');
  assert.equal(invalidMessage('Mobile', box({ customError: true }, { validationMessage: '5 more digits needed' })), '5 more digits needed');
  assert.equal(invalidMessage('Quantity', box({ rangeUnderflow: true }, { min: '1' })), 'Quantity cannot be less than 1');
  assert.equal(invalidMessage('PIN code', box({ patternMismatch: true }, { title: 'A 6-digit PIN code' })), 'PIN code: A 6-digit PIN code');
  assert.equal(invalidMessage('Name', { validity: { valid: true } }), '');
  const bad = { willValidate: true, validity: { valid: false } };
  assert.equal(firstInvalid({ elements: [{ willValidate: false, validity: { valid: false } }, { willValidate: true, validity: { valid: true } }, bad] }), bad);
});

test('T-13: both form dialogs check themselves instead of showing the browser bubble', () => {
  for (const file of ['ui.js', 'pages/purchase.js']) {
    assert.match(src(file), /novalidate: true/, file);
    assert.match(src(file), /firstInvalid\(form\)/, file);
  }
});

test('T-10 and T-16: card labels may wrap, bar figures use the app face, a saved bill offers no Cancel', () => {
  const css = src('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const rule of css.matchAll(/\n\.pd-kpi-label\s*\{([^}]*)\}/g)) assert.doesNotMatch(rule[1]!, /nowrap/);
  assert.doesNotMatch(src('flat.css'), /\.rc-line \{[^}]*monospace/);
  assert.match(src('pages/sales.js'), /submitLabel: 'Next bill',\s*cancel: false/);
});

test('T-15: the profile shows rupees, one crumb, and keeps erasing apart', () => {
  const page = src('pages/customers.js');
  assert.match(page, /tile\('Outstanding', rupees\(c\.outstanding\)/);
  assert.match(page, /b === 'NOT_DUE' \? 'Not due'/);
  assert.match(page, /class: 'danger-zone'/);
  assert.match(src('shell.js'), /route\.group !== route\.label/);
});

test('T-17: stock screens name a warehouse as the counter does', () => {
  assert.match(src('pages/inventory.js'), /render: \(x\) => `\$\{x\.branchName\} \/ \$\{whOf\(x\)\}/);
});
