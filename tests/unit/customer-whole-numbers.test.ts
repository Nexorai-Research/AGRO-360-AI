// Customer owner PDF: whole numbers for promised amounts, guarantor cover and applied quantities; names, relations and mobile numbers of other contacts; no expired KYC documents.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOutcome, parseGuarantor, parsePromise } from '../../modules/credit/src/domain/collections.ts';
import { parseApplication, parseContact, parseKyc } from '../../modules/customer/src/domain/crm.ts';

// @ts-expect-error plain browser module without types
const rules = (await import('../../apps/web/src/customer-rules.js')) as {
  wholeField: (label: string) => { validate: (v: string) => string };
  personNameProblem: (v: string) => string;
  contactMobileProblem: (v: string) => string;
};

const fieldError = (re: RegExp) => (e: unknown) => re.test((e as Error).message);

test('a promise, a call outcome and a guarantor take whole rupees only', () => {
  for (const amount of ['0.12', '10.50', '100.75']) {
    assert.throws(() => parsePromise({ amount, promiseDate: '2027-03-01' }), fieldError(/whole number/), amount);
    assert.throws(
      () => parseGuarantor({ relationship: 'friend', name: 'Sunil Kale', mobile: '9876543210', limitCovered: amount }),
      fieldError(/Amount Covered must be a whole number/),
      amount,
    );
    assert.throws(() => parseOutcome({ outcome: 'PROMISE', promiseAmount: amount, promiseDate: '2027-03-01' }), fieldError(/whole number/), amount);
  }
  assert.equal(parsePromise({ amount: '500', promiseDate: '2027-03-01' }).amount, '500.00');
});

test('an applied quantity is a positive whole number', () => {
  const body = { productName: 'Test', unit: 'litre', appliedOn: '2026-01-15' };
  assert.throws(() => parseApplication({ ...body, qty: '0.12' }), fieldError(/Quantity must be a whole number/));
  assert.throws(() => parseApplication({ ...body, qty: '0' }));
  assert.equal(Number(parseApplication({ ...body, qty: '2' }).qty), 2);
});

test('another phone number needs a name in letters, a 6-9 mobile and a relation from the list', () => {
  const ok = parseContact({ name: 'सुनील काळे', phone: '9876543210', relation: 'son' });
  assert.equal(ok.relation, 'Son');
  assert.throws(() => parseContact({ name: '122', phone: '9876543210' }), fieldError(/letters only/));
  assert.throws(() => parseContact({ name: 'Ravi', phone: '2222222222' }), fieldError(/6, 7, 8, or 9/));
  assert.throws(() => parseContact({ name: 'Ravi', phone: '98765432101' }));
  assert.throws(() => parseContact({ name: 'Ravi', phone: '9876543210', relation: '11111' }), fieldError(/must be one of/));
});

test('a KYC document that has already expired is refused; today and later are accepted', () => {
  const file = { docType: 'AADHAAR', filename: 'a.pdf', contentBase64: Buffer.from('%PDF-1.4 test').toString('base64') };
  const mask = (s: string): string => s;
  assert.throws(() => parseKyc({ ...file, expiresOn: '2020-01-01' }, mask), fieldError(/Past dates are not allowed/));
  const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  assert.equal(parseKyc({ ...file, expiresOn: today }, mask).expiresOn, today);
});

test('the forms say the same things while typing', () => {
  const whole = rules.wholeField('Amount');
  assert.equal(whole.validate('500'), '');
  assert.match(whole.validate('0.12'), /whole number/);
  assert.match(whole.validate('0'), /1 or more/);
  assert.equal(rules.personNameProblem('Asha D’Souza'), '');
  assert.match(rules.personNameProblem('122'), /letters only/);
  assert.match(rules.contactMobileProblem('22222222222222'), /10-digit/);
});
