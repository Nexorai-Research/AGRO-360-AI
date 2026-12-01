import { config } from './config.js';
import { accessToken, endBlockedSession, login } from './auth.js';
import { readSse } from './stream.js';
import { changesData, noteDataChange } from './read-cache.js';

export class ApiError extends Error {
  constructor(status, body) {
    super(describe(status, body));
    this.status = status;
    this.body = body;
    this.fields = Array.isArray(body?.errors) ? body.errors : [];
  }
}

function describe(status, b) {
  if (status === 429) return 'Too many requests in a short time. Please wait a minute and try again.';
  const msg = b?.detail ?? b?.message ?? b?.title ?? b?.code ?? `request failed (${status})`;
  const fields = Array.isArray(b?.errors) ? b.errors.map((e) => `${e.field}: ${e.message}`).join('; ') : '';
  return fields || String(msg); // the field list already carries the message, so do not say it twice
}

const uuid = () => crypto.randomUUID();
/** Server codes meaning nobody of this franchise may work now (apps/api/src/tenant-gate.ts). */
const BLOCKED_FRANCHISE = new Set(['FRANCHISE_SUSPENDED', 'FRANCHISE_TERMINATED', 'FRANCHISE_NOT_ACTIVE']);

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
  let r;
  try {
    r = await fetch(config.apiBase + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    if (changesData(method, path)) noteDataChange(); // the answer was lost, so it may have been saved
    throw e;
  }
  if (r.ok && changesData(method, path)) noteDataChange();
  if (r.status === 204) return null;
  let data;
  try {
    data = await r.json();
  } catch {
    data = null;
  }
  if (!r.ok) {
    if (r.status === 403 && data?.title === 'FRESH_AUTH_REQUIRED') askFreshLogin();
    const error = new ApiError(r.status, data);
    if (r.status === 403 && BLOCKED_FRANCHISE.has(data?.title)) endBlockedSession(`Your account cannot use the application: ${error.message}`);
    throw error;
  }
  return data;
}

/**
 * A POST whose answer is a stream of events (the assistant's words as they are written, UC-249). `onEvent(name, data)` is called for each event; the promise resolves when the stream ends.
 * A refusal before the first event (not configured, rate limit, signed out) is an ApiError exactly as for api(); an `error` event after the stream began is thrown as an ApiError too.
 */
export async function apiStream(path, { body, signal, onEvent }) {
  const token = await accessToken();
  if (!token) throw new ApiError(401, { title: 'You are signed out' });
  const r = await fetch(config.apiBase + path, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream', 'Idempotency-Key': uuid() },
    body: JSON.stringify(body),
    signal,
  });
  if (!r.ok) {
    let data;
    try {
      data = await r.json();
    } catch {
      data = null;
    }
    throw new ApiError(r.status, data);
  }
  if (!(r.headers.get('content-type') ?? '').includes('text/event-stream')) {
    const e = new ApiError(502, { title: 'The server did not stream the answer' });
    e.notStream = true; // a proxy or an older server: the caller may ask the same question the old way
    throw e;
  }
  let failed = null;
  await readSse(r, (name, data) => {
    if (name === 'error') {
      // 502, not 503: 503 means "not switched on" to the assistant, and a hiccup in one answer must not turn it off for the session
      failed = new ApiError(502, { code: data?.code, detail: data?.message ?? 'the AI service stopped answering' });
      failed.streamed = true;
    } else onEvent(name, data);
  });
  if (failed) throw failed;
}

/** A GET whose answer is text (a CSV export, a printable statement), with the same sign-in as every other call. */
export async function apiText(path) {
  const token = await accessToken();
  if (!token) throw new ApiError(401, { title: 'You are signed out' });
  const r = await fetch(config.apiBase + path, { headers: { Authorization: `Bearer ${token}` } });
  const text = await r.text();
  if (!r.ok) {
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
    throw new ApiError(r.status, data);
  }
  return text;
}

/** A GET whose answer is a file (an Excel export), with the same sign-in as every other call. */
export async function apiBlob(path) {
  const token = await accessToken();
  if (!token) throw new ApiError(401, { title: 'You are signed out' });
  const r = await fetch(config.apiBase + path, { headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok) {
    let data;
    try {
      data = await r.json();
    } catch {
      data = null;
    }
    throw new ApiError(r.status, data);
  }
  return r.blob();
}

export const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
};

/** Sensitive actions need a recent login: tell the user, and on confirm send them to the login page with the password prompt forced. */
let asking = false;
function askFreshLogin() {
  if (asking) return;
  asking = true;
  const dlg = document.createElement('dialog');
  dlg.className = 'modal';
  const title = document.createElement('h2');
  title.textContent = 'Confirm it is you';
  const text = document.createElement('p');
  text.className = 'muted';
  text.textContent = 'This action needs a recent sign-in. Sign in again, then repeat the action.';
  const actions = document.createElement('div');
  actions.className = 'actions';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn';
  cancel.textContent = 'Cancel';
  const go = document.createElement('button');
  go.type = 'button';
  go.className = 'btn primary';
  go.textContent = 'Sign in again';
  const done = () => {
    asking = false;
    dlg.close();
    dlg.remove();
  };
  cancel.addEventListener('click', done);
  dlg.addEventListener('cancel', done);
  go.addEventListener('click', () => login({ fresh: true }));
  actions.append(cancel, go);
  dlg.append(title, text, actions);
  document.body.append(dlg);
  dlg.showModal();
}
