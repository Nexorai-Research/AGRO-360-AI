// UC-158: field-officer territory scope. A user whose role holds `customer.scope.territory` may only see customers in the villages of the territories assigned to them,
// plus the customers they registered. The permission RESTRICTS (roles without it are unchanged).
//   - any request that names a customer (path, query or body) is refused with 403 when that customer exists but is outside the scope;
//   - customer lists (the search, duplicates, complaints, tasks, bookings ...) only return visible rows.
// Not covered, on purpose: customer-group lists show group names and member counts only; the village-level demand estimate is an aggregate.
import type { CallHandler, ExecutionContext, NestInterceptor } from '@nestjs/common';
import { Inject, Injectable } from '@nestjs/common';
import type { Observable } from 'rxjs';
import { from, mergeMap } from 'rxjs';
import { DomainError, UUID_RE, withTenant } from '#kernel';
import type { Pool } from '#db';
import type { Subject } from '#authz';
import { partitionVisible } from '#customer';
import type { ScopeWho } from '#customer';
import type { AuthedRequest } from './http.ts';
import { PG_POOL } from './tokens.ts';

export const SCOPE_PERMISSION = 'customer.scope.territory';
const ID_KEYS = ['customerId', 'survivorId', 'mergedId', 'decisionMakerId', 'payerId', 'leaderCustomerId'];

export const isScoped = (s: Subject): boolean => s.tenantId !== null && (s.permissions ?? []).includes(SCOPE_PERMISSION);
/** For spreading into a search call: `...scopeOf(subject)` is empty for unrestricted users. */
export const scopeOf = (s: Subject): { scope?: ScopeWho } => (isScoped(s) ? { scope: whoOf(s) } : {});
const whoOf = (s: Subject): ScopeWho => ({ officerId: s.directoryUserId ?? s.userId, actorIds: [s.userId, ...(s.directoryUserId ? [s.directoryUserId] : [])] });

/** Every customer id a request names. */
export function namedCustomerIds(req: { path?: string; url?: string; query?: unknown; body?: unknown }): string[] {
  const out: string[] = [];
  const m = /\/customers\/([0-9a-f-]{36})(?:[/:?]|$)/i.exec(req.path ?? req.url ?? '');
  if (m?.[1] !== undefined) out.push(m[1]);
  const scan = (o: unknown): void => {
    if (typeof o !== 'object' || o === null) return;
    const r = o as Record<string, unknown>;
    for (const k of ID_KEYS) if (typeof r[k] === 'string') out.push(r[k]);
    if (Array.isArray(r.customerIds)) for (const x of r.customerIds) if (typeof x === 'string') out.push(x);
    if (Array.isArray(r.members))
      for (const x of r.members)
        if (typeof x === 'object' && x !== null && typeof (x as Record<string, unknown>).customerId === 'string')
          out.push((x as { customerId: string }).customerId);
  };
  scan(req.query);
  scan(req.body);
  return out.filter((x) => UUID_RE.test(x));
}

/** Removes what the scoped user may not see from a list answer. Pure: `visible` is the set of visible ids among the ones named in the body. */
export function customerIdsInBody(body: unknown): string[] {
  const out: string[] = [];
  if (typeof body !== 'object' || body === null) return out;
  const items = (body as { items?: unknown }).items;
  if (!Array.isArray(items)) return out;
  for (const it of items) {
    if (typeof it !== 'object' || it === null) continue;
    const r = it as Record<string, unknown>;
    if (typeof r.customerId === 'string') out.push(r.customerId);
    if (Array.isArray(r.customers)) for (const c of r.customers) if (typeof (c as Record<string, unknown>)?.id === 'string') out.push((c as { id: string }).id);
  }
  return out;
}
export function filterBody(body: unknown, visible: Set<string>, known: Set<string>): unknown {
  if (typeof body !== 'object' || body === null) return body;
  const b = body as { items?: unknown[] };
  if (!Array.isArray(b.items)) return body;
  const hide = (id: unknown): boolean => typeof id === 'string' && known.has(id) && !visible.has(id);
  const items = b.items
    .map((it) => {
      if (typeof it !== 'object' || it === null) return it;
      const r = it as Record<string, unknown>;
      if (Array.isArray(r.customers)) {
        const kept = r.customers.filter((c) => !hide((c as { id?: unknown })?.id));
        return kept.length < 2 ? null : { ...r, customers: kept }; // a duplicate group needs two visible members
      }
      return hide(r.customerId) ? null : it;
    })
    .filter((x) => x !== null);
  return { ...b, items };
}

@Injectable()
export class TerritoryScopeInterceptor implements NestInterceptor {
  private readonly pool: Pool;
  constructor(@Inject(PG_POOL) pool: Pool) {
    this.pool = pool;
  }
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<AuthedRequest & { path?: string; query?: unknown; body?: unknown }>();
    const s = req.subject;
    if (!s || !isScoped(s)) return next.handle();
    const who = whoOf(s);
    const ctx = { tenantId: s.tenantId!, actorId: null, correlationId: 'territory-scope' };
    const check = async (): Promise<void> => {
      const ids = namedCustomerIds(req);
      if (ids.length === 0) return;
      const { hidden } = await withTenant(this.pool, ctx, (tx) => partitionVisible(tx, who, ids));
      if (hidden.size > 0) throw new DomainError('FORBIDDEN', 'this customer is outside your territory');
    };
    return from(check()).pipe(
      mergeMap(() =>
        next.handle().pipe(
          mergeMap(async (body) => {
            const ids = customerIdsInBody(body);
            if (ids.length === 0) return body;
            const { visible, hidden } = await withTenant(this.pool, ctx, (tx) => partitionVisible(tx, who, ids));
            return filterBody(body, visible, new Set([...visible, ...hidden]));
          }),
        ),
      ),
    );
  }
}
