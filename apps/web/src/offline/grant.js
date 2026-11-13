// Offline authentication policy (UC-392) and signed updates (UC-410), device side. The server gives a signed grant ("this person may work offline on this device until ..."); the device checks the
// Ed25519 signature with the public key it was given and refuses to work after the expiry. An update is installed only if its manifest is signed by the platform and the downloaded file has
// the checksum the manifest names. Uses Web Crypto, which has Ed25519 in current browsers and in Node.

const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function verify(publicKeyB64, text, signatureB64) {
  try {
    const key = await crypto.subtle.importKey('spki', unb64(publicKeyB64), { name: 'Ed25519' }, false, ['verify']);
    return await crypto.subtle.verify({ name: 'Ed25519' }, key, unb64(signatureB64), new TextEncoder().encode(text));
  } catch {
    return false;
  }
}

/** { ok: true, claims, hoursLeft } or { ok: false, reason: BAD_SIGNATURE | MALFORMED | WRONG_DEVICE | EXPIRED } */
export async function checkOfflineGrant({ publicKey, grant, signature, deviceId, now = new Date() }) {
  if (!(await verify(publicKey, grant, signature))) return { ok: false, reason: 'BAD_SIGNATURE' };
  let c;
  try {
    c = JSON.parse(grant);
  } catch {
    return { ok: false, reason: 'MALFORMED' };
  }
  if (c.v !== 1 || !c.expiresAt) return { ok: false, reason: 'MALFORMED' };
  if (c.deviceId !== deviceId) return { ok: false, reason: 'WRONG_DEVICE' };
  const left = Date.parse(c.expiresAt) - now.getTime();
  if (left <= 0) return { ok: false, reason: 'EXPIRED' };
  return { ok: true, claims: c, hoursLeft: Math.round((left / 3_600_000) * 10) / 10 };
}

export async function sha256Hex(bytes) {
  return hex(await crypto.subtle.digest('SHA-256', bytes));
}

function newer(a, b) {
  const x = String(a).split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}
/** { ok: true, release } or { ok: false, reason: BAD_SIGNATURE | MALFORMED | CHECKSUM_MISMATCH | NOT_NEWER } */
export async function checkRelease({ publicKey, manifest, signature, fileBytes, currentVersion }) {
  if (!(await verify(publicKey, manifest, signature))) return { ok: false, reason: 'BAD_SIGNATURE' };
  let m;
  try {
    m = JSON.parse(manifest);
  } catch {
    return { ok: false, reason: 'MALFORMED' };
  }
  if ((await sha256Hex(fileBytes)) !== m.sha256) return { ok: false, reason: 'CHECKSUM_MISMATCH' };
  if (!newer(m.version, currentVersion)) return { ok: false, reason: 'NOT_NEWER' };
  return { ok: true, release: m };
}
