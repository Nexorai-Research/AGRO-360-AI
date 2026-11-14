import type { webcrypto } from 'node:crypto';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportSPKI, generateKeyPair, SignJWT } from 'jose';
import { JwtVerifier, toPlatformContext, toRequestContext } from '#auth';

type CryptoKey = webcrypto.CryptoKey;
const ISS = 'http://issuer.test/realms/agro360';
const AUD = 'agro360-api';
const TID = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';

async function setup() {
  const pair = await generateKeyPair('RS256');
  const stranger = await generateKeyPair('RS256');
  const verifier = new JwtVerifier({ issuer: ISS, audience: AUD, keyResolver: pair.publicKey });
  return { verifier, priv: pair.privateKey, other: stranger.privateKey };
}
const sign = (key: CryptoKey, claims: Record<string, unknown>, o: { iss?: string; aud?: string; exp?: string } = {}) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256' })
    .setIssuer(o.iss ?? ISS)
    .setAudience(o.aud ?? AUD)
    .setSubject('user-1')
    .setIssuedAt()
    .setExpirationTime(o.exp ?? '5m')
    .sign(key);
const good = { tid: TID, roles: ['cashier'], branch_scope: [] };

test('a valid token yields a tenant-bound subject', async () => {
  const { verifier, priv } = await setup();
  const { subject } = await verifier.verify(`Bearer ${await sign(priv, good)}`);
  assert.equal(subject.tenantId, TID);
  assert.deepEqual(subject.roles, ['cashier']);
  assert.equal(toRequestContext(subject, 'corr-12345678').tenantId, TID);
});
test('rejects: missing header, wrong scheme, garbage', async () => {
  const { verifier } = await setup();
  for (const h of [undefined, '', 'Basic abc', 'Bearer', 'Bearer not.a.jwt']) {
    await assert.rejects(verifier.verify(h), /UNAUTHENTICATED/);
  }
});
test('rejects: wrong signing key, wrong issuer, wrong audience, expired', async () => {
  const { verifier, priv, other } = await setup();
  await assert.rejects(verifier.verify(`Bearer ${await sign(other, good)}`), /UNAUTHENTICATED/);
  await assert.rejects(verifier.verify(`Bearer ${await sign(priv, good, { iss: 'http://evil' })}`), /UNAUTHENTICATED/);
  await assert.rejects(verifier.verify(`Bearer ${await sign(priv, good, { aud: 'other-api' })}`), /UNAUTHENTICATED/);
  await assert.rejects(verifier.verify(`Bearer ${await sign(priv, good, { exp: '-1m' })}`), /UNAUTHENTICATED/);
});
test('rejects an unsigned (alg=none) token', async () => {
  const { verifier } = await setup();
  const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const t = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ iss: ISS, aud: AUD, sub: 'x', tid: TID, roles: ['franchise_admin'], exp: 9999999999 })}.`;
  await assert.rejects(verifier.verify(`Bearer ${t}`), /UNAUTHENTICATED/);
});
test('rejects: no tenant for a non-platform user, malformed tenant claim', async () => {
  const { verifier, priv } = await setup();
  await assert.rejects(verifier.verify(`Bearer ${await sign(priv, { roles: ['cashier'] })}`), /UNAUTHENTICATED/);
  await assert.rejects(verifier.verify(`Bearer ${await sign(priv, { tid: "x'; drop table", roles: ['cashier'] })}`), /UNAUTHENTICATED/);
});
test('platform staff may have no tenant, but cannot obtain a tenant request context', async () => {
  const { verifier, priv } = await setup();
  const { subject } = await verifier.verify(`Bearer ${await sign(priv, { roles: ['platform_admin'] })}`);
  assert.equal(subject.tenantId, null);
  assert.throws(() => toRequestContext(subject, 'corr-12345678'), /FORBIDDEN/);
});
test('the failure message never reveals why the token was rejected', async () => {
  const { verifier, priv } = await setup();
  await assert.rejects(
    verifier.verify(`Bearer ${await sign(priv, good, { exp: '-1m' })}`),
    (e: Error) => e.message === 'UNAUTHENTICATED: invalid or expired token',
  );
});

test('mixed-scope tokens (franchise claim + platform role) are rejected at verification', async () => {
  const { verifier, priv } = await setup();
  await assert.rejects(verifier.verify(`Bearer ${await sign(priv, { tid: TID, roles: ['platform_admin'] })}`), /UNAUTHENTICATED/);
  await assert.rejects(verifier.verify(`Bearer ${await sign(priv, { tid: TID, roles: ['cashier', 'platform_support'] })}`), /UNAUTHENTICATED/);
});
test('platform context: only a tenant-less platform operator with a UUID subject; franchise users and anonymous ids are refused', async () => {
  const { verifier, priv } = await setup();
  const OP = '0193aaaa-0000-7000-8000-0000000000aa';
  const signAs = (claims: Record<string, unknown>, sub: string) =>
    new SignJWT(claims).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject(sub).setIssuedAt().setExpirationTime('5m').sign(priv);
  const platform = (await verifier.verify(`Bearer ${await signAs({ roles: ['platform_admin'] }, OP)}`)).subject;
  assert.deepEqual(toPlatformContext(platform, 'corr-12345678'), { actorId: OP, correlationId: 'corr-12345678' });
  const anonymous = (await verifier.verify(`Bearer ${await signAs({ roles: ['platform_admin'] }, 'user-1')}`)).subject;
  assert.throws(() => toPlatformContext(anonymous, 'corr-12345678'), /FORBIDDEN/);
  const tenantUser = (await verifier.verify(`Bearer ${await signAs(good, OP)}`)).subject;
  assert.throws(() => toPlatformContext(tenantUser, 'corr-12345678'), /FORBIDDEN/);
});

test('rejects a validly signed token that has no expiry, a token that is not valid yet, and an HMAC token signed with the public key', async () => {
  const pair = await generateKeyPair('RS256');
  const verifier = new JwtVerifier({ issuer: ISS, audience: AUD, keyResolver: pair.publicKey });
  const base = () => new SignJWT(good).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject('user-1');
  // control: the same builder with an expiry is accepted
  assert.equal((await verifier.verify(`Bearer ${await base().setIssuedAt().setExpirationTime('5m').sign(pair.privateKey)}`)).subject.tenantId, TID);
  // no `exp`: a signed token that would never expire
  await assert.rejects(verifier.verify(`Bearer ${await base().setIssuedAt().sign(pair.privateKey)}`), /UNAUTHENTICATED/);
  await assert.rejects(verifier.verify(`Bearer ${await base().sign(pair.privateKey)}`), /UNAUTHENTICATED/);
  // `nbf` in the future
  await assert.rejects(
    verifier.verify(`Bearer ${await base().setIssuedAt().setNotBefore('1h').setExpirationTime('2h').sign(pair.privateKey)}`),
    /UNAUTHENTICATED/,
  );
  // algorithm confusion: HS256 with the public key as the shared secret
  const pem = await exportSPKI(pair.publicKey);
  const hs = await new SignJWT(good)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuer(ISS)
    .setAudience(AUD)
    .setSubject('user-1')
    .setExpirationTime('5m')
    .sign(new TextEncoder().encode(pem));
  await assert.rejects(verifier.verify(`Bearer ${hs}`), /UNAUTHENTICATED/);
});

test('a token whose lifetime exceeds the maximum is refused (default 24 h, configurable); normal identity-provider lifetimes are accepted', async () => {
  const pair = await generateKeyPair('RS256');
  const mint = (exp: string | number, iat?: number) => {
    const j = new SignJWT(good).setProtectedHeader({ alg: 'RS256' }).setIssuer(ISS).setAudience(AUD).setSubject('user-1');
    if (iat !== undefined) j.setIssuedAt(iat);
    else j.setIssuedAt();
    return j.setExpirationTime(exp).sign(pair.privateKey);
  };
  const standard = new JwtVerifier({ issuer: ISS, audience: AUD, keyResolver: pair.publicKey });
  for (const ok of ['5m', '15m', '24h']) assert.equal((await standard.verify(`Bearer ${await mint(ok)}`)).subject.tenantId, TID, ok);
  for (const bad of ['25h', '7d', 4102444800]) await assert.rejects(standard.verify(`Bearer ${await mint(bad)}`), /UNAUTHENTICATED/, String(bad));
  // lifetime is counted from iat: an old token with a far expiry measured from ITS issue time is refused, one that is only recent is fine
  const now = Math.floor(Date.now() / 1000);
  await assert.rejects(standard.verify(`Bearer ${await mint(now + 60, now - 3 * 86_400)}`), /UNAUTHENTICATED/);
  // configurable: a stricter deployment can shorten it
  const strict = new JwtVerifier({ issuer: ISS, audience: AUD, keyResolver: pair.publicKey, maxLifetimeSeconds: 600 });
  assert.equal((await strict.verify(`Bearer ${await mint('5m')}`)).subject.tenantId, TID);
  await assert.rejects(strict.verify(`Bearer ${await mint('15m')}`), /UNAUTHENTICATED/);
});
