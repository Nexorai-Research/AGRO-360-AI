import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderTemplate, validateTemplate, placeholdersOf } from '../../modules/comms/src/domain/template.ts';
import { ProviderError, classify, decideAfterFailure, retryDelaySeconds, MAX_ATTEMPTS } from '../../modules/comms/src/domain/delivery.ts';

const vars = [
  { name: 'ticketNo', required: true },
  { name: 'shop', required: false },
];

test('a template renders its variables and picks the language, English when there is no translation', () => {
  const bodies = { en: 'Complaint {{ticketNo}} resolved {{shop}}', hi: 'शिकायत {{ticketNo}}' };
  assert.deepEqual(renderTemplate(bodies, vars, { ticketNo: 'T-1', shop: 'at Wadgaon' }, 'en'), { body: 'Complaint T-1 resolved at Wadgaon', language: 'en' });
  assert.deepEqual(renderTemplate(bodies, vars, { ticketNo: 'T-1' }, 'hi'), { body: 'शिकायत T-1', language: 'hi' });
  assert.equal(renderTemplate(bodies, vars, { ticketNo: 'T-1' }, 'mr').language, 'en');
});

test('a missing required variable, an undeclared value and an over-long value are refused before anything is queued', () => {
  const bodies = { en: 'Ticket {{ticketNo}}' };
  assert.throws(() => renderTemplate(bodies, vars, {}, 'en'), /ticketNo is required/);
  assert.throws(() => renderTemplate(bodies, vars, { ticketNo: '  ' }, 'en'), /ticketNo is required/);
  assert.throws(() => renderTemplate(bodies, vars, { ticketNo: 'x', other: 'y' }, 'en'), /other is not a variable/);
  assert.throws(() => renderTemplate(bodies, vars, { ticketNo: 'x'.repeat(201) }, 'en'), /longer than 200/);
});

test('values are inserted as text in one pass: placeholders inside a value are not expanded, control characters are removed', () => {
  const r = renderTemplate({ en: 'A {{ticketNo}} B {{shop}}' }, vars, { ticketNo: '{{shop}}', shop: 'ok\u0000\u001b[31m' }, 'en');
  assert.equal(r.body, 'A {{shop}} B ok[31m');
});

test('a template must declare the variables it uses and needs an English text', () => {
  assert.throws(() => validateTemplate({ en: 'Hi {{name}}' }, []), /not declared/);
  assert.throws(() => validateTemplate({ hi: 'x' }, []), /English text is required/);
  assert.throws(() => validateTemplate({ en: 'x', fr: 'y' }, []), /not a supported language/);
  assert.throws(() => validateTemplate({ en: 'x' }, [{ name: 'a b', required: true }]), /not a valid variable name/);
  assert.throws(
    () =>
      validateTemplate({ en: 'x' }, [
        { name: 'a', required: true },
        { name: 'a', required: false },
      ]),
    /declared twice/,
  );
  assert.doesNotThrow(() => validateTemplate({ en: 'Hi {{ticketNo}}' }, vars));
  assert.deepEqual(placeholdersOf('{{a}} {{ b }} {{a}}'), ['a', 'b']);
});

test('failure classes: permanent fails at once, unknown is never retried, transient backs off and then gives up', () => {
  assert.equal(classify(new ProviderError('PERMANENT', 'x')), 'PERMANENT');
  assert.equal(classify(new Error('plain')), 'TRANSIENT', 'an adapter that throws a plain Error is treated as a temporary failure');
  assert.deepEqual(decideAfterFailure('PERMANENT', 1), { status: 'FAILED', failureClass: 'PERMANENT', delaySeconds: null });
  assert.deepEqual(decideAfterFailure('UNKNOWN', 1), { status: 'UNKNOWN', failureClass: 'UNKNOWN', delaySeconds: null });
  assert.deepEqual(decideAfterFailure('TRANSIENT', 1), { status: 'QUEUED', failureClass: 'TRANSIENT', delaySeconds: 600 });
  assert.deepEqual(decideAfterFailure('TRANSIENT', MAX_ATTEMPTS), { status: 'FAILED', failureClass: 'EXHAUSTED', delaySeconds: null });
});

test('the wait doubles, is capped, and a provider Retry-After wins when it is longer', () => {
  assert.deepEqual(
    [1, 2, 3, 4].map((n) => retryDelaySeconds(n)),
    [600, 1200, 2400, 4800],
  );
  assert.equal(retryDelaySeconds(30), 6 * 3600);
  assert.equal(retryDelaySeconds(1, 3600), 3600);
  assert.equal(retryDelaySeconds(1, 5), 600);
  assert.equal(retryDelaySeconds(1, 10 * 3600), 6 * 3600, 'a provider cannot push a retry past the cap');
});
