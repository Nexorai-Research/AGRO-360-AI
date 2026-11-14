// Token verification (SAD V3.0 §10, ADR-A2). Tenant identity comes ONLY from the verified token (AB-02), never from a request body/header.
import type { webcrypto } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { JWTPayload, JWTVerifyGetKey } from 'jose';
import type { PlatformContext, RequestContext } from '#kernel';
import { DomainError, UUID_RE } from '#kernel';
import type { Subject } from '#authz';

type CryptoKey = webcrypto.CryptoKey;

export interface AuthConfig {
  issuer: string;
  audience: string;
  /** Remote JWKS endpoint (Keycloak). Ignored when `keyResolver` is provided (tests). */
  jwksUri?: string;
  keyResolver?: JWTVerifyGetKey | CryptoKey | Uint8Array;
  clockToleranceSeconds?: number;
  /** Longest accepted lifetime (exp - iat) of an access token. Default 24 h: far above the identity provider's own 5-15 minute tokens, far below 'never'. */
  maxLifetimeSeconds?: number;
}

export interface AuthenticatedPrincipal {
  subject: Subject;
  claims: JWTPayload;
}

const DEFAULT_MAX_LIFETIME_SECONDS = 24 * 60 * 60;

export class JwtVerifier {
  private readonly cfg: AuthConfig;
  private readonly keys: JWTVerifyGetKey | CryptoKey | Uint8Array;
  constructor(cfg: AuthConfig) {
    this.cfg = cfg;
    if (cfg.keyResolver) this.keys = cfg.keyResolver;
    else if (cfg.jwksUri) this.keys = createRemoteJWKSet(new URL(cfg.jwksUri), { cooldownDuration: 30_000, timeoutDuration: 5_000 });
    else throw new Error('JwtVerifier needs jwksUri or keyResolver');
  }

  async verify(bearer: string | undefined): Promise<AuthenticatedPrincipal> {
    if (!bearer || !/^Bearer\s+\S+$/i.test(bearer)) throw new DomainError('UNAUTHENTICATED', 'missing or malformed Authorization header');
    const token = bearer.replace(/^Bearer\s+/i, '');
    let payload: JWTPayload;
    try {
      const res = await jwtVerify(token, this.keys as CryptoKey, {
        issuer: this.cfg.issuer,
        audience: this.cfg.audience,
        algorithms: ['RS256', 'ES256', 'PS256'],
        // a validly signed token without an expiry would never expire; the identity provider always sets both, so their absence is refused (defence in depth)
        requiredClaims: ['exp', 'sub'],
        clockTolerance: this.cfg.clockToleranceSeconds ?? 5,
      });
      payload = res.payload;
      // a signed token whose expiry lies absurdly far ahead is as good as unlimited: refuse it (lifetime counted from iat, or from now when iat is absent)
      const issued = typeof payload.iat === 'number' ? payload.iat : Math.floor(Date.now() / 1000);
      if (typeof payload.exp !== 'number' || payload.exp - issued > (this.cfg.maxLifetimeSeconds ?? DEFAULT_MAX_LIFETIME_SECONDS))
        throw new Error('token lifetime too long');
    } catch {
      // Never reveal why (signature, expiry, audience...) to the caller.
      throw new DomainError('UNAUTHENTICATED', 'invalid or expired token');
    }
    return { subject: toSubject(payload), claims: payload };
  }
}

/** Maps verified claims to the authorization Subject. Rejects tokens that do not carry a valid tenant unless they are platform staff. */
export function toSubject(p: JWTPayload): Subject {
  const roles = Array.isArray(p.roles) ? p.roles.filter((r): r is string => typeof r === 'string') : [];
  const tid = typeof p.tid === 'string' ? p.tid : null;
  const isPlatform = roles.includes('platform_admin') || roles.includes('platform_support');
  if (tid !== null && !UUID_RE.test(tid)) throw new DomainError('UNAUTHENTICATED', 'token carries an invalid tenant claim');
  if (tid === null && !isPlatform) throw new DomainError('UNAUTHENTICATED', 'token carries no tenant');
  // Mixed-scope tokens are rejected outright (UC spec §2): platform operators have no franchise context, franchise users have no platform role.
  if (tid !== null && isPlatform) throw new DomainError('UNAUTHENTICATED', 'token mixes platform and franchise scope');
  if (!p.sub) throw new DomainError('UNAUTHENTICATED', 'token has no subject');
  const branches = Array.isArray(p.branch_scope) ? p.branch_scope.filter((b): b is string => typeof b === 'string' && UUID_RE.test(b)) : [];
  return { userId: p.sub, tenantId: tid, roles, branchScope: branches };
}

/**
 * Context for PLATFORM-scope operations. Requires a tenant-less platform operator with an attributable (UUID) subject; anything else is refused,
 * so a franchise user can never obtain one and platform actions are never anonymous.
 */
export function toPlatformContext(subject: Subject, correlationId: string): PlatformContext {
  const isPlatform = subject.roles.includes('platform_admin') || subject.roles.includes('platform_support');
  if (subject.tenantId !== null || !isPlatform) throw new DomainError('FORBIDDEN', 'this operation requires platform scope');
  if (!UUID_RE.test(subject.userId)) throw new DomainError('FORBIDDEN', 'platform operations require an attributable operator id');
  return { actorId: subject.userId, correlationId };
}

export function toRequestContext(subject: Subject, correlationId: string): RequestContext {
  if (!subject.tenantId) throw new DomainError('FORBIDDEN', 'this operation requires a tenant context');
  return { tenantId: subject.tenantId, actorId: UUID_RE.test(subject.userId) ? subject.userId : null, correlationId };
}
