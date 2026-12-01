import { test } from 'node:test';
import assert from 'node:assert/strict';

// the module reads the page address when it loads (config.js)
(globalThis as { location?: unknown }).location ??= { hostname: 'localhost', origin: 'http://localhost:5173' };
// @ts-expect-error plain browser module without types
const { searchText, prefillFrom, newCustomerProblem } = await import('../../apps/web/src/pages/counter-customer.js');

test('a phone number is searched by its digits, however it is written', () => {
  for (const typed of ['9876543210', '98765 43210', '98765-43210', '+91 98765 43210', '+91-9876543210', '919876543210', '09876543210', ' (98765) 43210 '])
    assert.equal(searchText(typed), '9876543210', typed);
  assert.equal(searchText('43210'), '43210', 'a part of the number');
  assert.equal(searchText('9123456789'), '9123456789', 'a mobile that starts with 91 is not cut');
});

test('a name, a village or a customer code is searched as typed', () => {
  for (const typed of ['Ramesh Patil', 'Wadgaon', 'CUS-00001', 'Demo Farmer 001']) assert.equal(searchText(typed), typed);
  assert.equal(searchText('  '), '');
});

test('the new customer form is filled from the search', () => {
  assert.deepEqual(prefillFrom('+91 98765 43210'), { name: '', mobile: '9876543210' });
  assert.deepEqual(prefillFrom('Kisan Test'), { name: 'Kisan Test', mobile: '' });
});

test('a new customer needs a name, a mobile and a village', () => {
  assert.match(newCustomerProblem({ name: '', mobile: '9876543210', village: 'W' }), /name/);
  assert.match(newCustomerProblem({ name: 'A', mobile: '12345', village: 'W' }), /mobile/);
  assert.match(newCustomerProblem({ name: 'A', mobile: '9876543210', village: ' ' }), /village/);
  assert.equal(newCustomerProblem({ name: 'A', mobile: '98765 43210', village: 'W' }), '');
});
