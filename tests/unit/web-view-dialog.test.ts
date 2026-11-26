// Operations owner PDF: the manufacturer View popup showed both Cancel and Close, which did the same thing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// @ts-expect-error plain browser module without types
const { isViewOnly } = (await import('../../apps/web/src/dialog-rules.js')) as { isViewOnly: (d: Record<string, unknown>) => boolean };

test('a dialog that only shows something is view-only', () => {
  assert.equal(isViewOnly({ submitLabel: 'Close', fields: [] }), true);
});

test('a dialog that asks or saves anything keeps its Cancel', () => {
  assert.equal(isViewOnly({ submitLabel: 'Save', fields: [] }), false);
  assert.equal(isViewOnly({ submitLabel: 'Delete', fields: [] }), false);
  assert.equal(isViewOnly({ submitLabel: 'Close', fields: [{ name: 'reason' }] }), false);
  assert.equal(isViewOnly({ submitLabel: 'Close', fields: [], submit: () => {} }), false);
  assert.equal(isViewOnly({ submitLabel: 'Close', fields: [], secondary: { label: 'Skip' } }), false);
});

test('the shared form dialog uses the rule for its Cancel button', () => {
  const ui = readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', 'ui.js'), 'utf8');
  assert.match(ui, /isViewOnly\(\{ submitLabel, fields, submit, secondary \}\)\s*\?\s*null/);
});
