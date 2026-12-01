// QA T-01: a new customer with a taken mobile was refused with a message out of view at the end of step 2, and there was no way back to the box that fixes it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Problem = Error & { code: string; field: string };
// @ts-expect-error plain browser module without types
const { duplicateProblem } = (await import('../../apps/web/src/customer-rules.js')) as {
  duplicateProblem: (code: string, match: { name: string; code: string } | null) => Problem;
};

test('a taken mobile names the owner and is shown at the mobile box', () => {
  const e = duplicateProblem('DUPLICATE_MOBILE', { name: 'Test Kisan', code: 'CUS-00007' });
  assert.equal(e.field, 'mobile');
  assert.match(e.message, /Test Kisan \(CUS-00007\)/);
  assert.match(e.message, /This phone is shared by family members/);
  assert.match(duplicateProblem('DUPLICATE_MOBILE', null).message, /already registered/);
});

test('the same name in a village points at a box the person can tick, not at an API flag', () => {
  const e = duplicateProblem('DUPLICATE_WARNING', null);
  assert.equal(e.field, 'confirmDuplicate');
  assert.match(e.message, /different person with the same name/);
  assert.doesNotMatch(e.message, /confirmDuplicate|send /);
});

test('the wizard offers Back, brings a refusal to step 1, and the dialog scrolls its error into view', () => {
  const src = (f: string) => readFileSync(join(import.meta.dirname, '..', '..', 'apps', 'web', 'src', f), 'utf8');
  const page = src('pages/customers.js');
  assert.match(page, /name: 'confirmDuplicate'/);
  assert.match(page, /back: \{ label: 'Back'/);
  assert.match(page, /openError: refused/);
  assert.match(page, /submit: canLand \? checkMobileFree/);
  assert.match(src('ui.js'), /err\.scrollIntoView\(\{ block: 'center' \}\)/);
});
