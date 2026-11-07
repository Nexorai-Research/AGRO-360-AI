import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MOBILE_PATTERN, gstinChecksumOk, isGstStateCode, isRepeatedDigits, normalizeMobile } from '#kernel';

test('mobile: +91, 91, a leading 0, spaces and dashes are normalised to 10 digits', () => {
  for (const v of ['+919000066120', '919000066120', '09000066120', '90000 66120', '90000-66120']) assert.equal(normalizeMobile(v), '9000066120');
  assert.equal(normalizeMobile('900006612'), '900006612', 'a short number is left for the length check to reject');
});
test('mobile: must start 6-9; a repeated digit is a placeholder', () => {
  assert.equal(MOBILE_PATTERN.test('9000066120'), true);
  for (const v of ['0000066122', '1000066123', '5000000103']) assert.equal(MOBILE_PATTERN.test(v), false);
  assert.equal(isRepeatedDigits('9999999999'), true);
  assert.equal(isRepeatedDigits('9999999998'), false);
});
test('GST state code: 01-38 and 97 only', () => {
  for (const v of ['01', '27', '38', '97']) assert.equal(isGstStateCode(v), true, v);
  for (const v of ['00', '39', '99', 'MH', '7']) assert.equal(isGstStateCode(v), false, v);
});
test('GSTIN check character is verified', () => {
  assert.equal(gstinChecksumOk('27AAPFU0939F1ZV'), true);
  assert.equal(gstinChecksumOk('27AAPFU0939F1Z0'), false);
  assert.equal(gstinChecksumOk('27aapfu0939f1zv'), false);
});
