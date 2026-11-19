/** Every JSON route is limited to 6 MB, except the customer document upload (a file of up to 10 MB sent as base64, about 13.4 MB). */
export const MAX_JSON_BYTES = 6 * 1024 * 1024;
export const MAX_UPLOAD_JSON_BYTES = 15 * 1024 * 1024;

/** POST /api/v1/customers/:id/documents: the only route that takes a file in its body. */
export const isDocumentUpload = (method: string | undefined, url: string | undefined): boolean =>
  method === 'POST' && /^\/api\/v1\/customers\/[0-9a-f-]{36}\/documents\/?(\?.*)?$/i.test(url ?? '');
