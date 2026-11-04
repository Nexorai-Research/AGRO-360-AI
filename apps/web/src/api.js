import { config } from './config.js';
import { accessToken } from './auth.js';

export class ApiError extends Error {
  constructor(status, body) {
    super(describe(status, body));
    this.status = status;
    this.body = body;
    this.fields = Array.isArray(body?.errors) ? body.errors : [];
  }
}

function describe(status, b) {
  const msg = b?.detail ?? b?.message ?? b?.title ?? b?.code ?? `request failed (${status})`;
  const fields = Array.isArray(b?.errors) ? b.errors.map((e) => `${e.field}: ${e.message}`).join('; ') : '';
  return fields ? `${msg} - ${fields}` : String(msg);
}

const uuid = () => crypto.randomUUID();

/**
 * One call to the API. Mutations always carry an Idempotency-Key (the server requires it); pass `version` for optimistic-lock endpoints.
 * Returns the parsed JSON body (null for 204).
 */
export async function api(method, path, { body, version, headers } = {}) {
  const token = await accessToken();
  if (!token) throw new ApiError(401, { title: 'You are signed out' });
  const h = { Authorization: `Bearer ${token}`, ...headers };
  if (method !== 'GET') h['Idempotency-Key'] = headers?.['Idempotency-Key'] ?? uuid(); // a retry of the same bill reuses its key (UC-111: a double-click never makes two invoices)
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (version !== undefined) h['If-Match'] = `"${version}"`;
  const r = await fetch(config.apiBase + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  if (r.status === 204) return null;
  let data;
  try {
    data = await r.json();
  } catch {
    data = null;
  }
  if (!r.ok) throw new ApiError(r.status, data);
  return data;
}

export const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};
