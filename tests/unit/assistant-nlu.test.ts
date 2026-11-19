import { test } from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error plain browser module without types
const mod = (await import('../../apps/web/src/assistant-nlu.js')) as {
  parseCommand: (text: string, screens?: { path: string; label: string }[]) => Record<string, unknown>;
  findAmount: (text: string) => number | null;
  findMobile: (text: string) => string | null;
};
const { parseCommand, findAmount, findMobile } = mod;
const screens = [
  { path: 'home', label: 'Home' },
  { path: 'sales', label: 'Sales' },
];
const p = (s: string) => parseCommand(s, screens);

test('opens a screen in English, Hinglish and Hindi', () => {
  assert.deepEqual([p('open sales').intent, p('open sales').path], ['navigate', 'sales']);
  assert.equal(p('products kholo').path, 'products');
  assert.equal(p('ग्राहक खोलो').path, 'customers');
  assert.equal(p('collections').path, 'collections');
});

test('sales questions pick the right range', () => {
  assert.deepEqual([p("today's sales").intent, p("today's sales").range], ['sales', 'today']);
  assert.equal(p('aaj ki bikri kitni hui').range, 'today');
  assert.equal(p('sales this week').range, 'week');
  assert.equal(p('कल की बिक्री').range, 'yesterday');
});

test('stock, low stock, expiry and dues', () => {
  assert.deepEqual([p('stock of urea 50kg').intent, p('stock of urea 50kg').product], ['stock', 'urea 50kg']);
  assert.equal(p('urea ka stock kitna hai').product, 'urea');
  assert.equal(p('low stock').intent, 'low_stock');
  assert.deepEqual([p('expiring in 30 days').intent, p('expiring in 30 days').days], ['expiring', 30]);
  assert.equal(p('who owes me money').intent, 'dues');
  assert.deepEqual([p('ramesh ka baki').intent, p('ramesh ka baki').customer], ['customer_dues', 'Ramesh']);
});

test('adding a customer takes name, mobile and village from the sentence', () => {
  const c = p('add customer Ramesh Patil mobile 98765 43210 village Wadgaon');
  assert.deepEqual([c.intent, c.name, c.mobile, c.village], ['add_customer', 'Ramesh Patil', '9876543210', 'Wadgaon']);
  assert.equal(p('add customer Ramesh').mobile, null); // the assistant then asks for it instead of guessing
});

test('a payment needs an amount, names the customer and defaults to cash', () => {
  const a = p('received 500 from Ramesh in upi');
  assert.deepEqual([a.intent, a.customer, a.amount, a.mode], ['receive_payment', 'Ramesh', 500, 'UPI']);
  const b = p('Ramesh se 1200 liye');
  assert.deepEqual([b.customer, b.amount, b.mode], ['Ramesh', 1200, 'CASH']);
  assert.notEqual(p('Ramesh dues 500').intent, 'receive_payment');
});

test('settings commands', () => {
  assert.equal(p('dark mode').theme, 'dark');
  assert.equal(p('switch to marathi').lang, 'mr');
  assert.equal(p('हिंदी').lang, 'hi');
  assert.equal(p('sign out').intent, 'logout');
  assert.equal(p('hide header').intent, 'hide_header');
});

// WP-I17 / ACR-010 (OA-04, OA-05, OA-06): words never confirm. An exact negative cancels; anything else that sounds like a yes or no is only a 'reply' (it never confirms or cancels); nonsense is unknown.
// This replaces the earlier expectation that 'yes' and 'haan karo' are a confirmation.
test('an exact negative cancels; a yes, a haan karo and a negation-bearing phrase are only replies and never confirm; nonsense is unknown', () => {
  assert.equal(p('nahi').intent, 'cancel');
  assert.equal(p('cancel').intent, 'cancel');
  assert.equal(p('yes').intent, 'reply');
  assert.equal(p('haan karo').intent, 'reply');
  assert.equal(p('nahi karo').intent, 'reply', 'a negation with karo must not be read as a confirmation');
  assert.equal(p('mat karo').intent, 'reply');
  assert.equal(p('ok cancel').intent, 'reply', 'ambiguous: neither confirms nor cancels');
  assert.notEqual(p('yes').intent, 'confirm');
  assert.equal(p('xyzzy plugh').intent, 'unknown');
  assert.equal(p('').intent, 'unknown');
});

test('amounts and mobile numbers', () => {
  assert.equal(findAmount('pay 1,200 rupees'), 1200);
  assert.equal(findAmount('5 hazar'), 5000);
  assert.equal(findAmount('2 lakh'), 200000);
  assert.equal(findAmount('call 9876543210'), null);
  assert.equal(findMobile('mobile 98765 43210'), '9876543210');
  assert.equal(findMobile('mobile 1234567890'), null);
});
