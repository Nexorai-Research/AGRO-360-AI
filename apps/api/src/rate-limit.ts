// Rate limiting (SAD V3.0 §10.4). In-memory fixed window per client key: correct for a single API instance and for dev/CI.
// When the API runs as several instances this store is replaced by Redis (same interface) - see ADR 0002.
//
// Two buckets, so one noisy device on a shared office address cannot lock out a whole franchise:
//   1. before sign-in is checked, per network address. Anonymous traffic gets the configured limit; a request that carries a bearer token gets ten times that (the token is not verified
//      yet, so this only stops a flood from one address);
//   2. after the token is verified, per signed-in user (franchise + user): every person has their own allowance, whatever address they share.
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '#kernel';

export interface RateLimitConfig {
  windowMs: number;
  /** Max requests per window per client (per user once signed in). */
  max: number;
}
export const RATE_LIMIT = 'RATE_LIMIT_CONFIG';
/** A request that carries a token is counted against its address at this multiple of the limit, because the shared office address is the case being protected. */
const TOKEN_ADDRESS_FACTOR = 10;

interface Req {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}
export interface RateRes {
  setHeader(k: string, v: string | number): void;
}

@Injectable()
export class RateLimiter {
  private readonly cfg: RateLimitConfig;
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  constructor(@Inject(RATE_LIMIT) cfg: RateLimitConfig) {
    this.cfg = cfg;
  }
  get max(): number {
    return this.cfg.max;
  }
  /** Counts one request against `key`; throws RATE_LIMITED past `max`. Sets the usual headers when `res` is given. */
  hit(key: string, max: number, res?: RateRes): void {
    const now = Date.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    let e = this.hits.get(key);
    if (!e || e.resetAt <= now) {
      e = { count: 0, resetAt: now + this.cfg.windowMs };
      this.hits.set(key, e);
    }
    e.count++;
    res?.setHeader('X-RateLimit-Limit', max);
    res?.setHeader('X-RateLimit-Remaining', Math.max(0, max - e.count));
    if (e.count > max) {
      res?.setHeader('Retry-After', Math.ceil((e.resetAt - now) / 1000));
      throw new DomainError('RATE_LIMITED', 'too many requests');
    }
  }
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly limiter: RateLimiter;
  constructor(@Inject(RateLimiter) limiter: RateLimiter) {
    this.limiter = limiter;
  }
  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const req = http.getRequest<Req>();
    const res = http.getResponse<RateRes>();
    const address = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const auth = req.headers.authorization;
    const hasToken = typeof (Array.isArray(auth) ? auth[0] : auth) === 'string' && /^Bearer\s+\S+/i.test(String(Array.isArray(auth) ? auth[0] : auth));
    this.limiter.hit(`ip:${address}`, hasToken ? this.limiter.max * TOKEN_ADDRESS_FACTOR : this.limiter.max, res);
    return true;
  }
}
