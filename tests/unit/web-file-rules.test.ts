import { test } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error plain browser module without types
import * as rules from '../../apps/web/src/file-rules.js';

const R = rules as Record<'fileAllowed' | 'allowedNames', (...a: any[]) => any>;
const DOCS = '.pdf,.doc,.docx,.xls,.xlsx,.csv,.jpg,.jpeg,.png';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

test('every type the Documents upload offers is taken', () => {
  for (const [name, type] of [
    ['a.pdf', 'application/pdf'],
    ['a.docx', DOCX],
    ['a.xls', 'application/vnd.ms-excel'],
    ['a.csv', 'text/csv'],
    ['SCAN.JPG', 'image/jpeg'],
  ])
    assert.equal(R.fileAllowed(DOCS, { name, type }), true, name);
});

test('an extension rule works whatever type the computer reports', () => {
  assert.equal(R.fileAllowed('.csv', { name: 'villages.csv', type: 'application/vnd.ms-excel' }), true);
  assert.equal(R.fileAllowed('.csv,text/csv', { name: 'statement.csv', type: 'application/vnd.ms-excel' }), true);
  assert.equal(R.fileAllowed('.json,.csv,.txt', { name: 'gstr2b.json', type: 'application/json' }), true);
  assert.equal(R.fileAllowed('.json,.csv,.txt', { name: 'gstr2b.txt', type: '' }), true);
});

test('MIME and wildcard rules are matched against the type', () => {
  assert.equal(R.fileAllowed('application/pdf,image/jpeg,image/png', { name: 'scan', type: 'image/png' }), true);
  assert.equal(R.fileAllowed('image/*', { name: 'p.webp', type: 'image/webp' }), true);
  assert.equal(R.fileAllowed('image/jpeg,image/png', { name: 'p.webp', type: 'image/webp' }), false);
});

test('a type that is not listed is refused; no list takes anything', () => {
  assert.equal(R.fileAllowed(DOCS, { name: 'run.exe', type: 'application/x-msdownload' }), false);
  assert.equal(R.fileAllowed('.csv', { name: 'csv', type: '' }), false);
  assert.equal(R.fileAllowed('.pdf', { name: 'a.pdf.exe', type: '' }), false);
  assert.equal(R.fileAllowed('', { name: 'run.exe', type: '' }), true);
});

test('the refusal names the allowed types once each, as one word', () => {
  assert.equal(R.allowedNames('.csv,text/csv'), 'CSV');
  assert.equal(R.allowedNames('application/pdf,image/jpeg,image/png'), 'PDF/JPG/PNG');
  assert.ok(!R.allowedNames(DOCS).includes(' '));
});
