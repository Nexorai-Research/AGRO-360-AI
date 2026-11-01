// HTTP contract shared by all controllers: error mapping (D2709), correlation id, authentication/authorization guard.
import type { ArgumentsHost, CanActivate, ExecutionContext, ExceptionFilter } from '@nestjs/common';
import { Catch, HttpException, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DomainError } from '#kernel';
import { decide } from '#authz';
import type { Subject } from '#authz';
import type { JwtVerifier } from '#auth';
import { acceptCorrelationId, log } from '#observability';

export const VERIFIER = 'JWT_VERIFIER';
const PUBLIC_KEY = 'public';
const PERMISSION_KEY = 'permission';

/** Marks an endpoint as not requiring authentication (health, OpenAPI). Everything else is authenticated by default. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Declares the permission an endpoint needs. An authenticated endpoint WITHOUT this decorator is refused (default deny). */
export const RequirePermission = (permission: string) => SetMetadata(PERMISSION_KEY, permission);

export interface AuthedRequest {
  headers: Record<string, string | string[] | undefined>;
  correlationId?: string;
  subject?: Subject;
  method: string;
  url: string;
}

/** Assigns a correlation id to every request (accepts a safe caller-supplied one) and returns it in X-Correlation-Id. */
export function correlationMiddleware(req: AuthedRequest, res: { setHeader(k: string, v: string): void }, next: () => void): void {
  const h = req.headers['x-correlation-id'];
  req.correlationId = acceptCorrelationId(Array.isArray(h) ? h[0] : h);
  res.setHeader('X-Correlation-Id', req.correlationId);
  next();
}

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly reflector: Reflector;
  private readonly verifier: JwtVerifier;
  constructor(@Inject(Reflector) reflector: Reflector, @Inject(VERIFIER) verifier: JwtVerifier) {
    this.reflector = reflector;
    this.verifier = verifier;
  }
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization;
    const { subject } = await this.verifier.verify(Array.isArray(header) ? header[0] : header);
    req.subject = subject;
    const permission = this.reflector.getAllAndOverride<string | undefined>(PERMISSION_KEY, targets);
    if (!permission) throw new DomainError('FORBIDDEN', 'endpoint declares no permission'); // default deny
    const d = decide(subject, permission);
    if (!d.allow) throw new DomainError('FORBIDDEN', 'not permitted');
    return true;
  }
}

const STATUS: Record<string, number> = {
  UNAUTHENTICATED: 401,
  RATE_LIMITED: 429,
  IDEMPOTENCY_KEY_REUSED: 422,
  IDEMPOTENCY_IN_PROGRESS: 409,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  VALIDATION: 422,
  DUPLICATE: 409,
  IDEMPOTENCY_CONFLICT: 409,
  STOCK_INSUFFICIENT: 409,
  PERIOD_LOCKED: 422,
  NO_PERIOD: 422,
  JOURNAL_UNBALANCED: 422,
  REFERENCE_NOT_FOUND: 422,
};

/** One error shape for every failure (RFC 7807 style). Internal errors never leak their message or stack to the client. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  catch(err: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<AuthedRequest>();
    const res = http.getResponse<{ status(n: number): { json(b: unknown): void } }>();
    let status = 500;
    let code = 'INTERNAL';
    let detail = 'internal error';
    if (err instanceof DomainError) {
      status = STATUS[err.code] ?? 422;
      code = err.code;
      detail = err.message.replace(`${err.code}: `, '');
    } else if (err instanceof HttpException) {
      status = err.getStatus();
      code = status === 404 ? 'NOT_FOUND' : status === 400 ? 'VALIDATION' : 'HTTP_ERROR';
      detail = status >= 500 ? 'internal error' : err.message;
    }
    if (status >= 500) log('error', 'unhandled error', { path: req.url, correlationId: req.correlationId, error: String((err as Error)?.message ?? err) });
    res.status(status).json({ type: `urn:agro360:error:${code}`, title: code, status, detail, correlationId: req.correlationId });
  }
}
