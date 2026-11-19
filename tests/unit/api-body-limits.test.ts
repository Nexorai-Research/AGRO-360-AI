import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_JSON_BYTES, MAX_UPLOAD_JSON_BYTES, isDocumentUpload } from '../../apps/api/src/body-limits.ts';

const ID = '01a1ea15-2f67-7148-964d-5c50a3861bae';

test('only the customer document upload may carry a file-sized body', () => {
  assert.equal(isDocumentUpload('POST', `/api/v1/customers/${ID}/documents`), true);
  assert.equal(isDocumentUpload('POST', `/api/v1/customers/${ID}/documents/`), true);
  assert.equal(isDocumentUpload('POST', `/api/v1/customers/${ID}/documents?x=1`), true);
  assert.equal(isDocumentUpload('GET', `/api/v1/customers/${ID}/documents`), false);
  assert.equal(isDocumentUpload('POST', `/api/v1/customers/${ID}/documents/${ID}/content`), false);
  assert.equal(isDocumentUpload('POST', `/api/v1/customers/${ID}/farms`), false);
  assert.equal(isDocumentUpload('POST', '/api/v1/products/import'), false);
  assert.equal(isDocumentUpload(undefined, undefined), false);
});

test('a 10 MB file as base64 fits the upload limit but not the ordinary one', () => {
  const base64 = Math.ceil((10 * 1024 * 1024) / 3) * 4;
  assert.ok(base64 > MAX_JSON_BYTES);
  assert.ok(base64 + 4096 < MAX_UPLOAD_JSON_BYTES);
});
