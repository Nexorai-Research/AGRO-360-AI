import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_META, argsMatch, reviewToolRequests, REFUSED_TEXT } from '../../apps/api/src/assistant-catalogue.ts';
import { TOOLS, TOOL_NAMES } from '../../apps/api/src/assistant-core.ts';

// WP-T3a / WP-T3d: the catalogue describes every tool the model is offered, and the review is a pure function.
const use = (name: string, input: unknown) => ({ type: 'tool_use', id: 't1', name, input });
const pay = { customerId: 'c1', amount: 5, mode: 'CASH' };

test('every tool the model is offered is in the catalogue, and nothing else is', () => {
  assert.deepEqual([...Object.keys(TOOL_META)].sort(), [...TOOL_NAMES].sort());
  for (const t of TOOLS) assert.ok(TOOL_META[t.name], t.name);
});

test('classes: reads and screen actions are A; record_payment is class C tier T3 with its permission; no tool is class B or D', () => {
  assert.equal(TOOL_META.record_payment!.class, 'C');
  assert.equal(TOOL_META.record_payment!.tier, 'T3');
  assert.deepEqual(TOOL_META.record_payment!.permissions, ['receipt.create']);
  assert.equal(TOOL_META.record_payment!.confirm, 'card');
  assert.equal(TOOL_META.add_customer!.tier, null, 'open decision VF-04');
  assert.equal(
    Object.values(TOOL_META).every((m) => m.class === 'A' || m.class === 'C'),
    true,
  );
});

test('arguments are checked for presence, type, allowed values and length', () => {
  const schema = { required: ['a'], properties: { a: { type: 'string', maxLength: 3 }, m: { type: 'string', enum: ['X', 'Y'] }, n: { type: 'number' } } };
  assert.equal(argsMatch(schema, { a: 'abc' }), true);
  assert.equal(argsMatch(schema, {}), false);
  assert.equal(argsMatch(schema, { a: null }), false);
  assert.equal(argsMatch(schema, { a: 'abcd' }), false);
  assert.equal(argsMatch(schema, { a: 'a', m: 'Z' }), false);
  assert.equal(argsMatch(schema, { a: 'a', n: 'five' }), false);
  assert.equal(argsMatch(schema, { a: 'a', n: '5' }), true, 'F1: a numeric string is accepted for a number (normalised by the review)');
  assert.equal(argsMatch(schema, 'text'), false);
  assert.equal(argsMatch(schema, [1]), false);
  assert.equal(argsMatch(schema, { a: 'a', extra: 1 }), true);
});

test('review: a valid request passes unchanged; text is kept', () => {
  const content = [{ type: 'text', text: 'ok' }, use('record_payment', pay)];
  const r = reviewToolRequests(content, 'tool_use', ['receipt.create']);
  assert.deepEqual(r, { content, stopReason: 'tool_use', refusals: [] });
});

test('review: unknown, malformed and denied calls are removed with a fixed sentence; prototype names are unknown', () => {
  for (const [call, held, reason] of [
    [use('delete_everything', {}), ['receipt.create'], 'UNKNOWN'],
    [use('constructor', {}), [], 'UNKNOWN'],
    [use('__proto__', {}), [], 'UNKNOWN'],
    [use('record_payment', { ...pay, mode: 'BITCOIN' }), ['receipt.create'], 'INVALID'],
    [use('record_payment', pay), [], 'DENIED'],
  ] as const) {
    const r = reviewToolRequests([{ type: 'text', text: 'x' }, call], 'tool_use', held);
    assert.equal(r.refusals[0]!.reason, reason, call.name);
    assert.equal(
      r.content.some((b) => b.type === 'tool_use'),
      false,
    );
    assert.equal(r.content[r.content.length - 1]!.text, REFUSED_TEXT);
    assert.equal(r.stopReason, 'end_turn');
  }
});

test('review: when permissions are not established the permission part is skipped (the API stays the authority); a good call beside a bad one is kept', () => {
  assert.equal(reviewToolRequests([use('record_payment', pay)], 'tool_use', undefined).refusals.length, 0);
  const r = reviewToolRequests([use('record_payment', pay), use('nope', {})], 'tool_use', ['receipt.create']);
  assert.equal(r.content.filter((b) => b.type === 'tool_use').length, 1);
  assert.equal(r.stopReason, 'tool_use');
  assert.equal(r.refusals.length, 1);
});

// F1: the server review normalises the two representations the browser tools already accept, explicitly, and passes the NORMALISED arguments on. Nothing else is coerced.
const PAYMENT = { customerId: 'c1', mode: 'CASH' };
const pass = (name: string, input: unknown, held: string[] = ['receipt.create']) => reviewToolRequests([use(name, input)], 'tool_use', held);
const inputOf = (r: ReturnType<typeof pass>): Record<string, unknown> | undefined =>
  r.content.find((b) => b.type === 'tool_use')?.input as Record<string, unknown> | undefined;

test('F1 amount: a number and a numeric string both reach the browser as the number; invalid strings are refused', () => {
  assert.equal(inputOf(pass('record_payment', { ...PAYMENT, amount: 500 }))?.amount, 500);
  const fromString = pass('record_payment', { ...PAYMENT, amount: '500' });
  assert.equal(inputOf(fromString)?.amount, 500, 'normalised to a number');
  assert.equal(typeof inputOf(fromString)?.amount, 'number');
  assert.equal(inputOf(pass('record_payment', { ...PAYMENT, amount: ' 12.50 ' }))?.amount, 12.5);
  for (const bad of ['', '   ', 'abc', '12abc', '1e3', '0x10', 'NaN', 'Infinity', '-', '1,000', '5 0', null, true, [5], { v: 5 }]) {
    const r = pass('record_payment', { ...PAYMENT, amount: bad });
    assert.equal(inputOf(r), undefined, JSON.stringify(bad));
    assert.equal(r.refusals[0]?.reason, 'INVALID', JSON.stringify(bad));
  }
  assert.equal(inputOf(pass('record_payment', { ...PAYMENT, amount: Number.POSITIVE_INFINITY })), undefined);
  assert.equal(inputOf(pass('record_payment', { ...PAYMENT, amount: Number.NaN })), undefined);
});

test('F1 hidden: booleans and the exact strings true and false are normalised to booleans; every other value is refused', () => {
  assert.equal(inputOf(pass('toggle_header', { hidden: true }, []))?.hidden, true);
  assert.equal(inputOf(pass('toggle_header', { hidden: false }, []))?.hidden, false);
  assert.equal(inputOf(pass('toggle_header', { hidden: 'true' }, []))?.hidden, true);
  assert.equal(inputOf(pass('toggle_header', { hidden: 'false' }, []))?.hidden, false, '"false" must not become true');
  for (const bad of ['yes', 'TRUE', 'False', '1', '0', '', 1, 0, null, {}, []]) {
    const r = pass('toggle_header', { hidden: bad }, []);
    assert.equal(inputOf(r), undefined, JSON.stringify(bad));
    assert.equal(r.refusals[0]?.reason, 'INVALID', JSON.stringify(bad));
  }
});

test('F1 security: normalisation never changes which tools or permissions are accepted, and the original request is not mutated', () => {
  assert.equal(pass('delete_everything', { amount: '5' }).refusals[0]?.reason, 'UNKNOWN');
  assert.equal(pass('record_payment', { ...PAYMENT, amount: '500' }, []).refusals[0]?.reason, 'DENIED', 'a valid string amount does not grant the permission');
  assert.equal(pass('record_payment', { ...PAYMENT, amount: '500' }, ['sales.view']).refusals[0]?.reason, 'DENIED');
  const original = { ...PAYMENT, amount: '500', extra: 'x' };
  const block = use('record_payment', original);
  const r = reviewToolRequests([block], 'tool_use', ['receipt.create']);
  assert.equal(original.amount, '500', 'the request object is untouched');
  assert.equal((block as { input: { amount: unknown } }).input.amount, '500');
  assert.deepEqual(inputOf(r), { customerId: 'c1', mode: 'CASH', amount: 500, extra: 'x' }, 'other keys pass through unchanged');
  // other string properties are never coerced
  assert.equal(pass('open_customer', { customerId: '500' }, []).content[0]?.type, 'tool_use');
  assert.equal(inputOf(pass('open_customer', { customerId: '500' }, []))?.customerId, '500');
});

// G22 / ACR-010: business writes (class C) are removed when the server does not allow chat writes; reads and navigation are untouched; the text says it is switched off.
test('class C tools are blocked when writes are not allowed, with their own reason and sentence; class A is untouched', () => {
  const pay = use('record_payment', { customerId: 'c1', amount: 5, mode: 'CASH' });
  const cust = use('add_customer', { name: 'A', mobile: '9876543210' });
  const read = use('get', { path: '/customers' });
  const r = reviewToolRequests([pay, cust, read], 'tool_use', ['receipt.create', 'customer.create'], false);
  assert.deepEqual(
    r.refusals.map((x) => [x.tool, x.reason]),
    [
      ['record_payment', 'BLOCKED'],
      ['add_customer', 'BLOCKED'],
    ],
  );
  assert.equal(r.content.filter((b) => b.type === 'tool_use').length, 1, 'the read stays');
  assert.match(String(r.content[r.content.length - 1]!.text), /switched off on this server/);
  const allowed = reviewToolRequests([pay], 'tool_use', ['receipt.create'], true);
  assert.equal(allowed.refusals.length, 0);
  const onlyWrite = reviewToolRequests([pay], 'tool_use', ['receipt.create'], false);
  assert.equal(onlyWrite.stopReason, 'end_turn');
  // a write blocked by the switch is never reported as an invalid request or a permission problem
  assert.equal(onlyWrite.refusals[0]!.reason, 'BLOCKED');
});
