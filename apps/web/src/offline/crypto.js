// Encrypted local data (UC-393). A key is derived from the person's PIN or password with PBKDF2 (SHA-256) and a random salt, and every stored value is sealed with AES-256-GCM, so a lost
// or copied device shows nothing without the PIN, and a changed byte is detected. The PIN is never stored; a small "verifier" value tells whether a PIN is right without keeping it.

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
export const DEFAULT_ITERATIONS = 310_000;

export function newSalt() {
  return b64(crypto.getRandomValues(new Uint8Array(16)));
}
export async function deriveKey(pin, saltB64, iterations = DEFAULT_ITERATIONS) {
  const base = await crypto.subtle.importKey('raw', enc.encode(pin), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt: unb64(saltB64), iterations, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
}
export async function seal(key, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(value)));
  return { v: 1, iv: b64(iv), ct: b64(ct) };
}
export async function open(key, sealed) {
  if (!sealed || sealed.v !== 1) throw new Error('not a sealed value');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(sealed.iv) }, key, unb64(sealed.ct));
  return JSON.parse(dec.decode(pt));
}

/** Wraps a storage port so everything written is sealed and everything read is opened. Keys stay readable (they are only ids and sequence numbers). */
export function sealedStore(inner, key) {
  return {
    async get(k) {
      const v = await inner.get(k);
      return v === undefined ? undefined : open(key, v);
    },
    async put(k, v) {
      await inner.put(k, await seal(key, v));
    },
    delete: (k) => inner.delete(k),
    async list(prefix) {
      return Promise.all((await inner.list(prefix)).map(async ([k, v]) => [k, await open(key, v)]));
    },
  };
}

const VERIFIER_KEY = 'meta:verifier';
/** First use: choose a PIN. Later: unlock. Returns the sealed store, or throws WRONG_PIN. `iterations` is lowered in tests only. */
export async function unlockStore(inner, pin, iterations = DEFAULT_ITERATIONS) {
  const meta = await inner.get('meta:crypto');
  if (!meta) {
    const salt = newSalt();
    const key = await deriveKey(pin, salt, iterations);
    await inner.put('meta:crypto', { salt, iterations });
    await inner.put(VERIFIER_KEY, await seal(key, { ok: true }));
    return sealedStore(inner, key);
  }
  const key = await deriveKey(pin, meta.salt, meta.iterations);
  try {
    await open(key, await inner.get(VERIFIER_KEY));
  } catch {
    throw Object.assign(new Error('wrong PIN'), { code: 'WRONG_PIN' });
  }
  return sealedStore(inner, key);
}
