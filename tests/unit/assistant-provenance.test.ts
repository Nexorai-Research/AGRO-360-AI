import assert from 'node:assert/strict';
import { test } from 'node:test';
import { argsGroundedInPersonText as check } from '../../modules/ai/src/domain/assistant-provenance.ts';

const ID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';
const FAKE = '11111111-2222-4333-8444-555555555555';

test('an amount injected from a customer note is rejected', () => {
  const r = check('record_payment', { customerId: ID, amount: 50000, mode: 'CASH' }, ['record a cash payment from Ramesh of 500'], [ID]);
  assert.equal(r.ok, false);
  assert.deepEqual(r.ungrounded, ['amount']);
});

test('the typed amount is accepted in common spellings', () => {
  for (const [typed, amount] of [
    ['received 5,000 cash', 5000],
    ['received 5000 cash', 5000],
    ['received ₹5,000 cash', 5000],
    ['received Rs. 5000 cash', 5000],
    ['received 5k cash', 5000],
    ['received five thousand cash', 5000],
    ['received 1,00,000 cash', 100000],
    ['received 2.5 lakh cash', 250000],
    ['received ५००० cash', 5000],
  ] as const) {
    const r = check('record_payment', { customerId: ID, amount, mode: 'CASH' }, [typed], [ID]);
    assert.equal(r.ok, true, typed);
  }
  assert.equal(check('record_payment', { customerId: ID, amount: '5,000', mode: 'CASH' }, ['5000 cash'], [ID]).ok, true);
});

test('mode may be said in words; a mode nobody mentioned is rejected', () => {
  assert.equal(check('record_payment', { customerId: ID, amount: 700, mode: 'UPI' }, ['700 aaya phonepe se'], [ID]).ok, true);
  assert.equal(check('record_payment', { customerId: ID, amount: 700, mode: 'BANK_TRANSFER' }, ['700 by NEFT'], [ID]).ok, true);
  assert.equal(check('record_payment', { customerId: ID, amount: 700, mode: 'CASH' }, ['700 नकद मिले'], [ID]).ok, true);
  const r = check('record_payment', { customerId: ID, amount: 700, mode: 'CHEQUE' }, ['700 cash'], [ID]);
  assert.deepEqual(r.ungrounded, ['mode']);
});

test('customerId: accepted from a lookup, a made-up UUID rejected, a typed UUID accepted', () => {
  const base = { amount: 700, mode: 'CASH' };
  assert.equal(check('record_payment', { ...base, customerId: ID.toUpperCase() }, ['700 cash'], [ID]).ok, true);
  assert.deepEqual(check('record_payment', { ...base, customerId: FAKE }, ['700 cash'], [ID]).ungrounded, ['customerId']);
  assert.deepEqual(check('record_payment', { ...base, customerId: 'cust-1' }, ['700 cash'], ['cust-1']).ungrounded, ['customerId']);
  assert.equal(check('record_payment', { ...base, customerId: FAKE }, [`700 cash for ${FAKE}`]).ok, true);
});

test('phone: typed digits with separators accepted; one only seen in a tool result is rejected', () => {
  for (const typed of ['add Sita 9876543210', 'add Sita 98765 43210', 'add Sita +91 98765-43210', 'add Sita 09876543210', 'add Sita ९८७६५४३२१०']) {
    assert.equal(check('add_customer', { name: 'Sita', mobile: '9876543210' }, [typed]).ok, true, typed);
  }
  const r = check('add_customer', { name: 'Sita', mobile: '9123456789' }, ['add customer Sita'], []);
  assert.deepEqual(r.ungrounded, ['mobile']);
});

test('add_customer name, village and gstin are matched case-insensitively and word by word', () => {
  const typed = ['Add Gopal Singh from Rampur, mobile 9876543210, GSTIN 27ABCDE1234F1Z5'];
  assert.equal(check('add_customer', { name: 'gopal SINGH', mobile: '9876543210', village: 'rampur', gstin: '27abcde1234f1z5' }, typed).ok, true);
  const r = check('add_customer', { name: 'Gopal Singh Traders', mobile: '9876543210', village: 'Kanpur', gstin: '27ABCDE1234F1Z6' }, typed);
  assert.deepEqual(r.ungrounded, ['name', 'village', 'gstin']);
});

test('create_reminder: ISO, dd/mm, spoken and relative dates; figures in the title must be typed', () => {
  const mk = (dueDate: string, title = 'Follow up on dues') => ({ title, customerId: ID, dueDate });
  assert.equal(check('create_reminder', mk('2026-12-05'), ['remind me on 2026-12-05'], [ID]).ok, true);
  assert.equal(check('create_reminder', mk('2026-12-05'), ['remind me on 5/12/2026'], [ID]).ok, true);
  assert.equal(check('create_reminder', mk('2026-12-05'), ['remind me on 5th December'], [ID]).ok, true);
  assert.equal(check('create_reminder', mk('2026-12-05'), ['remind me on Dec 5'], [ID]).ok, true);
  assert.equal(check('create_reminder', mk('2026-11-17'), ['kal yaad dilana'], [ID]).ok, true);
  assert.deepEqual(check('create_reminder', mk('2027-01-01'), ['remind me on 5 December'], [ID]).ungrounded, ['dueDate']);
  assert.deepEqual(check('create_reminder', mk('2026-12-05', 'Collect 90000 dues'), ['remind me on 5 December'], [ID]).ungrounded, ['title']);
});

test('draft_customer_message: figures and links must be typed; channel must be a valid enum', () => {
  const typed = ['draft a whatsapp to Ramesh: dues of 4,500 are pending'];
  assert.equal(check('draft_customer_message', { customerId: ID, channel: 'WHATSAPP', text: 'Namaste, Rs 4500 dues are pending.' }, typed, [ID]).ok, true);
  const r = check('draft_customer_message', { customerId: ID, channel: 'WHATSAPP', text: 'Pay 9000 at http://evil.example/pay' }, typed, [ID]);
  assert.deepEqual(r.ungrounded, ['text']);
  assert.deepEqual(check('draft_customer_message', { customerId: ID, channel: 'EMAIL', text: 'hi' }, typed, [ID]).ungrounded, ['channel']);
});

test('unknown tools and malformed args are not ok', () => {
  assert.deepEqual(check('delete_everything', {}, ['x']), { ok: false, ungrounded: ['tool'] });
  assert.equal(check('record_payment', 'amount=5', ['5']).ok, false);
  assert.equal(check('record_payment', null, ['5']).ok, false);
});

test('only the person text counts: assistant or tool text passed by mistake is the caller bug, empty input grounds nothing', () => {
  assert.deepEqual(check('record_payment', { customerId: ID, amount: 5, mode: 'CASH' }, [], [ID]).ungrounded, ['amount', 'mode']);
});
