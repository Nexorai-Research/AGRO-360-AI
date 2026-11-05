import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { parseOtpRequest, parseOtpVerify } from '../domain/privacy.ts';
import { audit } from './common.ts';

// UC-159 customer self-service portal: mobile OTP sign-in and a session that belongs to ONE customer of ONE franchise. The one-time code and the session token are stored as HMAC hashes only.
// Sending the code is M14's job (the API queues it as a service message); this module only issues and checks it. Limits: a code is valid 5 minutes, allows 5 guesses, and a customer can be
// sent 3 codes in 15 minutes. A shared mobile (several customers on one number) never signs in, because that could show one farmer another's bills.

const OTP_MINUTES = 5;
const MAX_GUESSES = 5;
const MAX_CODES_PER_15_MIN = 3;
export const SESSION_HOURS = 12;
const hmac = (secret: string, v: string): string => createHmac('sha256', secret).update(v).digest('hex');
const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Issues a code for the customer who owns this mobile. Returns null (and nothing is sent) when there is no single active customer for it - the caller answers the same either way, so a number cannot be probed. */
export async function startPortalOtp(tx: Tx, body: unknown, secret: string): Promise<{ customerId: string; code: string; expiresAt: string } | null> {
  const { mobile } = parseOtpRequest(body);
  const owners = (await tx.query<{ id: string }>(`SELECT id FROM customer.customer WHERE mobile = $1 AND status = 'ACTIVE'`, [mobile])).rows;
  if (owners.length !== 1) return null;
  const customerId = owners[0]!.id;
  const recent = Number(
    (
      await tx.query<{ n: string }>(
        `SELECT count(*)::text AS n FROM customer.portal_otp WHERE customer_id = $1 AND created_at > now() - interval '15 minutes'`,
        [customerId],
      )
    ).rows[0]!.n,
  );
  if (recent >= MAX_CODES_PER_15_MIN) throw new DomainError('RATE_LIMITED', 'too many codes requested; try again in a few minutes');
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const expires = new Date(Date.now() + OTP_MINUTES * 60_000);
  await tx.query(`INSERT INTO customer.portal_otp (tenant_id, id, customer_id, code_hash, expires_at) VALUES (shared.current_tenant(), $1,$2,$3,$4)`, [
    uuidv7(),
    customerId,
    hmac(secret, `${customerId}:${code}`),
    expires,
  ]);
  return { customerId, code, expiresAt: expires.toISOString() };
}
/** Checks the code and opens a session. Every wrong guess counts; after 5 the code is dead. The token is returned once and never stored. */
export async function verifyPortalOtp(
  tx: Tx,
  body: unknown,
  secret: string,
  tenantId: string,
): Promise<{ token: string; customerId: string; expiresAt: string }> {
  const { mobile, code } = parseOtpVerify(body);
  const fail = (): never => {
    throw new DomainError('PORTAL_AUTH_FAILED', 'the code is wrong or has expired');
  };
  const owners = (await tx.query<{ id: string }>(`SELECT id FROM customer.customer WHERE mobile = $1 AND status = 'ACTIVE'`, [mobile])).rows;
  if (owners.length !== 1) return fail();
  const customerId = owners[0]!.id;
  const otp = (
    await tx.query(
      `SELECT id, code_hash, attempts FROM customer.portal_otp WHERE customer_id = $1 AND used_at IS NULL AND expires_at > now() ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [customerId],
    )
  ).rows[0];
  if (!otp || otp.attempts >= MAX_GUESSES) return fail();
  if (!same(otp.code_hash as string, hmac(secret, `${customerId}:${code}`))) {
    await tx.query(`UPDATE customer.portal_otp SET attempts = attempts + 1 WHERE id = $1`, [otp.id]);
    return fail();
  }
  await tx.query(`UPDATE customer.portal_otp SET used_at = now() WHERE id = $1`, [otp.id]);
  const raw = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_HOURS * 3_600_000);
  await tx.query(`INSERT INTO customer.portal_session (tenant_id, id, customer_id, token_hash, expires_at) VALUES (shared.current_tenant(), $1,$2,$3,$4)`, [
    uuidv7(),
    customerId,
    hmac(secret, raw),
    expires,
  ]);
  await audit(tx, 'customer.portal.sign_in', 'customer.customer', customerId, {});
  // the token names its franchise so a request needs no other lookup: <tenant>.<random>
  return { token: `${tenantId}.${raw}`, customerId, expiresAt: expires.toISOString() };
}
/** The customer a token belongs to, or null (unknown, expired or revoked). */
export async function portalSessionCustomer(tx: Tx, rawToken: string, secret: string): Promise<string | null> {
  const r = (
    await tx.query<{ customer_id: string }>(
      `SELECT s.customer_id FROM customer.portal_session s JOIN customer.customer c ON c.tenant_id = s.tenant_id AND c.id = s.customer_id
      WHERE s.token_hash = $1 AND s.revoked_at IS NULL AND s.expires_at > now() AND c.status = 'ACTIVE'`,
      [hmac(secret, rawToken)],
    )
  ).rows[0];
  return r?.customer_id ?? null;
}
export async function revokePortalSession(tx: Tx, rawToken: string, secret: string): Promise<void> {
  await tx.query(`UPDATE customer.portal_session SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL`, [hmac(secret, rawToken)]);
}
/** The portal sign-in log of a customer (owner only), newest first. */
export async function portalSessions(tx: Tx, customerId: string): Promise<{ id: string; createdAt: string; expiresAt: string; revoked: boolean }[]> {
  const r = await tx.query(
    `SELECT id, created_at, expires_at, revoked_at FROM customer.portal_session WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [customerId],
  );
  return r.rows.map((x) => ({
    id: x.id,
    createdAt: new Date(x.created_at).toISOString(),
    expiresAt: new Date(x.expires_at).toISOString(),
    revoked: x.revoked_at !== null,
  }));
}
