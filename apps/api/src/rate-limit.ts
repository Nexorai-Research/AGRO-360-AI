// Rate limiting (SAD V3.0 §10.4). In-memory fixed window per client key: correct for a single API instance and for dev/CI.
// When the API runs as several instances this store is replaced by Redis (same interface) - see ADR 0002.
import type { CanActivate, ExecutionContext } from '@nestjs/common';
import { Inject, Injectable } from '@nestjs/common';
import { DomainError } from '#kernel';

export interface RateLimitConfig {
  windowMs: number;
  /** Max requests per window per client. */
  max: number;
}
export const RATE_LIMIT = 'RATE_LIMIT_CONFIG';

interface Req {
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  socket?: { remoteAddress?: string };
}
interface Res {
  setHeader(k: string, v: string | number): void;
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  private readonly cfg: RateLimitConfig;
  private readonly hits = new Map<string, { count: number; resetAt: number }>();
  constructor(@Inject(RATE_LIMIT) cfg: RateLimitConfig) {
    this.cfg = cfg;
  }
  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const req = http.getRequest<Req>();
    const res = http.getResponse<Res>();
    const key = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const now = Date.now();
    if (this.hits.size > 10_000) for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    let e = this.hits.get(key);
    if (!e || e.resetAt <= now) {
      e = { count: 0, resetAt: now + this.cfg.windowMs };
      this.hits.set(key, e);
    }
    e.count++;
    res.setHeader('X-RateLimit-Limit', this.cfg.max);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, this.cfg.max - e.count));
    if (e.count > this.cfg.max) {
      res.setHeader('Retry-After', Math.ceil((e.resetAt - now) / 1000));
      throw new DomainError('RATE_LIMITED', 'too many requests');
    }
    return true;
  }
}
