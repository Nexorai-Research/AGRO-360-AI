// Approval token (UC-269, D3305, D04): bound to tenant, actor, action, target, the canonical payload hash, tool version and expiry. Single use.
// Any change to the payload changes the hash, so an old approval cannot authorize the edited payload. Pure: time and the secret are passed in.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { DomainError } from '#kernel';

/** Stable JSON: keys sorted, so the same payload always gives the same hash whatever the key order. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') {
    if (typeof v === 'number' && !Number.isFinite(v)) throw new DomainError('AI_PAYLOAD_INVALID', 'payload has a non-finite number');
    return JSON.stringify(v) ?? 'null';
  }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}
export const payloadHash = (payload: unknown): string => createHash('sha256').update(canonicalJson(payload)).digest('hex');

export interface ApprovalClaims {
  tenantId: string;
  actorId: string;
  action: string;
  targetId: string;
  payloadHash: string;
  toolVersion: number;
  policyVersion: string;
  /** Epoch milliseconds. */
  expiresAt: number;
  /** Random unique id: the single-use marker and the idempotency key of the command (D3305). */
  nonce: string;
}

const sign = (secret: string, body: string): string => createHmac('sha256', secret).update(body).digest('base64url');

export const MAX_TTL_MS = 15 * 60_000;

export function issueApproval(secret: string, claims: ApprovalClaims, now: number): string {
  if (secret.length < 32) throw new DomainError('AI_APPROVAL_CONFIG', 'approval secret is too short');
  if (claims.expiresAt <= now) throw new DomainError('AI_APPROVAL_INVALID', 'expiry is in the past');
  if (claims.expiresAt - now > MAX_TTL_MS) throw new DomainError('AI_APPROVAL_INVALID', 'approval may live at most 15 minutes');
  const body = Buffer.from(canonicalJson(claims), 'utf8').toString('base64url');
  return `${body}.${sign(secret, body)}`;
}

export interface Expected {
  tenantId: string;
  actorId: string;
  action: string;
  targetId: string;
  payload: unknown;
  toolVersion: number;
  policyVersion: string;
}

/** Checks signature, expiry and every binding. `isUsed` says whether the nonce was already spent; the caller marks it spent in the same transaction as the command. */
export function verifyApproval(secret: string, token: string, expected: Expected, now: number, isUsed: (nonce: string) => boolean): ApprovalClaims {
  const deny = (why: string): never => {
    throw new DomainError('AI_APPROVAL_INVALID', why);
  };
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return deny('malformed approval');
  const good = Buffer.from(sign(secret, body));
  const given = Buffer.from(sig);
  if (good.length !== given.length || !timingSafeEqual(good, given)) return deny('bad signature');
  const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as ApprovalClaims;
  if (c.expiresAt <= now) return deny('approval expired');
  if (c.tenantId !== expected.tenantId) return deny('different tenant');
  if (c.actorId !== expected.actorId) return deny('different actor');
  if (c.action !== expected.action || c.targetId !== expected.targetId) return deny('different action or target');
  if (c.toolVersion !== expected.toolVersion || c.policyVersion !== expected.policyVersion) return deny('tool or policy version changed');
  if (c.payloadHash !== payloadHash(expected.payload)) return deny('payload changed after approval');
  if (isUsed(c.nonce)) return deny('approval already used');
  return c;
}
