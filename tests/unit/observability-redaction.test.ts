import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redact } from '#observability';

// UC-278: a log line carries secrets and personal data nowhere (the franchise id and user id are fine; a mobile number, e-mail or bank details are not).
test('log redaction: secrets and personal data are removed at every depth, ids and figures are kept', () => {
  const out = redact({
    tenantId: 't1',
    userId: 'u1',
    count: 3,
    password: 'x',
    nested: {
      authorization: 'Bearer abc',
      apiKey: 'k',
      customer: { mobile: '9876543210', phone: '1', email: 'a@b.in', aadhaar: '1234', bankAccountNo: '5', ifsc: 'HDFC0', dob: '2000-01-01', name: 'kept' },
    },
    list: [{ token: 't', ok: 1 }],
  });
  assert.deepEqual(out, {
    tenantId: 't1',
    userId: 'u1',
    count: 3,
    password: '[redacted]',
    nested: {
      authorization: '[redacted]',
      apiKey: '[redacted]',
      customer: {
        mobile: '[redacted]',
        phone: '[redacted]',
        email: '[redacted]',
        aadhaar: '[redacted]',
        bankAccountNo: '[redacted]',
        ifsc: '[redacted]',
        dob: '[redacted]',
        name: 'kept',
      },
    },
    list: [{ token: '[redacted]', ok: 1 }],
  });
});
