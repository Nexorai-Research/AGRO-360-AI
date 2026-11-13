// Signatures the devices can check (UC-392 offline grant, UC-410 signed updates). Ed25519: the server signs, a device holds only the public key. The key pair is derived from the server
// secret, so nothing extra is stored; changing the secret changes the key and every device has to be given the new public key (documented in the runbook).
import { createHash, createHmac, createPrivateKey, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';

const PKCS8_ED25519 = Buffer.from('302e020100300506032b657004220420', 'hex');

export interface SigningKeys {
  sign(text: string): string;
  /** Base64 of the SPKI DER public key; give this to the devices. */
  publicKey: string;
}
export function signingKeys(serverSecret: string): SigningKeys {
  const seed = createHmac('sha256', serverSecret).update('ed25519-signing-seed-v1').digest();
  const priv = createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: 'der', type: 'pkcs8' });
  const publicKey = createPublicKey(priv).export({ type: 'spki', format: 'der' }).toString('base64');
  return { sign: (text) => edSign(null, Buffer.from(text), priv).toString('base64'), publicKey };
}
export function verifySignature(publicKeyB64: string, text: string, signatureB64: string): boolean {
  try {
    const pub = createPublicKey({ key: Buffer.from(publicKeyB64, 'base64'), format: 'der', type: 'spki' });
    return edVerify(null, Buffer.from(text), pub, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}

export interface GrantClaims {
  v: 1;
  tenantId: string;
  userId: string;
  deviceId: string;
  /** SHA-256 of the sorted permission list at the time of the grant: a device can show "your rights changed" without carrying the list. */
  permissionsHash: string;
  issuedAt: string;
  expiresAt: string;
}
export const permissionsHash = (perms: readonly string[]): string =>
  createHash('sha256')
    .update([...perms].sort().join('\n'))
    .digest('hex');
/** The text that is signed is exactly the JSON the device is given back, so there is nothing to re-serialise. */
export function makeGrant(keys: SigningKeys, c: Omit<GrantClaims, 'v'>): { grant: string; signature: string } {
  const grant = JSON.stringify({ v: 1, ...c });
  return { grant, signature: keys.sign(grant) };
}
export type GrantVerdict = { ok: true; claims: GrantClaims } | { ok: false; reason: 'BAD_SIGNATURE' | 'EXPIRED' | 'WRONG_DEVICE' | 'MALFORMED' };
export function checkGrant(publicKey: string, grant: string, signature: string, deviceId: string, now: Date): GrantVerdict {
  if (!verifySignature(publicKey, grant, signature)) return { ok: false, reason: 'BAD_SIGNATURE' };
  let c: GrantClaims;
  try {
    c = JSON.parse(grant) as GrantClaims;
  } catch {
    return { ok: false, reason: 'MALFORMED' };
  }
  if (c.v !== 1 || !c.expiresAt) return { ok: false, reason: 'MALFORMED' };
  if (c.deviceId !== deviceId) return { ok: false, reason: 'WRONG_DEVICE' };
  if (Date.parse(c.expiresAt) <= now.getTime()) return { ok: false, reason: 'EXPIRED' };
  return { ok: true, claims: c };
}

export interface ReleaseManifest {
  platform: string;
  version: string;
  sha256: string;
  url: string;
  notes: string | null;
  publishedAt: string;
}
export const makeManifest = (m: ReleaseManifest): string => JSON.stringify(m);
/** What a device does before it installs: the signature is ours, and the file it downloaded has the checksum the manifest names. */
export function checkRelease(
  publicKey: string,
  manifest: string,
  signature: string,
  downloadedSha256: string,
): { ok: boolean; reason?: 'BAD_SIGNATURE' | 'CHECKSUM_MISMATCH' } {
  if (!verifySignature(publicKey, manifest, signature)) return { ok: false, reason: 'BAD_SIGNATURE' };
  const m = JSON.parse(manifest) as ReleaseManifest;
  return m.sha256 === downloadedSha256 ? { ok: true } : { ok: false, reason: 'CHECKSUM_MISMATCH' };
}
