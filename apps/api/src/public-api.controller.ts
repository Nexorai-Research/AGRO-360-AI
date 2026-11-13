// The public REST API (UC-272): read-only, versioned (/public/v1), authenticated by an API key in the X-Api-Key header instead of a person's token. A key belongs to ONE franchise and carries
// scopes; every call is rate limited per key (UC-406), counted in the hourly usage table, and answers with the same error shape as the rest of the API. Nothing here writes business data.
import { Controller, Get, Inject, Query, Req, Res } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import type { Tx } from '#kernel';
import type { Pool } from '#db';
import { listProducts, NO_EXTRA_ACCESS } from '#catalogue';
import { stockInquiry } from '#inventory';
import { listInvoices } from '#sales';
import { PUBLIC_ROUTES, authenticateKey, buildOpenApi, consumeRate, recordUsage } from '#integration';
import type { KeyContext, Scope } from '#integration';
import { Public, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { RateLimiter } from './rate-limit.ts';
import type { RateRes } from './rate-limit.ts';
import { PG_POOL, TENANT_GATE } from './tokens.ts';
import type { TenantGate } from './tenant-gate.ts';

const header = (req: AuthedRequest, name: string): string | undefined => {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
};
const num = (v: string | undefined, d: number, max: number): number => {
  if (v === undefined) return d;
  if (!/^\d{1,5}$/.test(v)) throw new DomainError('VALIDATION_FAILED', 'limit and offset must be whole numbers');
  return Math.min(Number(v), max);
};

@Controller('public/v1')
export class PublicApiController {
  private readonly pool: Pool;
  private readonly gate: TenantGate;
  private readonly limiter: RateLimiter;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(TENANT_GATE) gate: TenantGate, @Inject(RateLimiter) limiter: RateLimiter) {
    this.pool = pool;
    this.gate = gate;
    this.limiter = limiter;
  }

  /** Key check, franchise status, then the per-key rate limit. Only after all three does the call run. */
  private async enter<T>(req: AuthedRequest, res: RateRes, scope: Scope, work: (tx: Tx, k: KeyContext) => Promise<T>): Promise<T> {
    const k = await authenticateKey(this.pool, header(req, 'x-api-key'), scope, new Date(), (req as unknown as { ip?: string }).ip);
    await this.gate.assertActive(k.tenantId);
    // the allowance is counted in the database, so it is one number for every API instance
    const rate = await withTenant(this.pool, { tenantId: k.tenantId, actorId: null, correlationId: req.correlationId ?? 'public-api' }, (tx) =>
      consumeRate(tx, k.keyId, k.perMinute),
    );
    res.setHeader('X-RateLimit-Limit', rate.limit);
    res.setHeader('X-RateLimit-Remaining', rate.remaining);
    if (!rate.allowed) {
      res.setHeader('Retry-After', rate.resetSeconds);
      await recordUsage(this.pool, k.tenantId, k.keyId, 'throttled');
      throw new DomainError('RATE_LIMITED', 'too many requests');
    }
    const out = await withTenant(this.pool, { tenantId: k.tenantId, actorId: null, correlationId: req.correlationId ?? 'public-api' }, (tx) => work(tx, k));
    await recordUsage(this.pool, k.tenantId, k.keyId, 'served');
    return out;
  }

  /** The description of this API, generated from the same route table the handlers take their scopes from. No key needed. */
  @Public() @Get('openapi.json') openapi() {
    return buildOpenApi();
  }

  @Public() @Get('products') products(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: RateRes, @Query() q: unknown) {
    const f = singleValued<{ q?: string; limit?: string; offset?: string }>(q, ['q', 'limit', 'offset']);
    return this.enter(req, res, PUBLIC_ROUTES.products.scope, async (tx) => {
      const r = await listProducts(
        tx,
        { status: 'ACTIVE', ...(f.q ? { q: f.q } : {}), limit: num(f.limit, 50, 200), offset: num(f.offset, 0, 100000) },
        NO_EXTRA_ACCESS,
      );
      return {
        total: r.total,
        items: r.items.map((p) => ({
          id: p.id,
          code: p.code,
          name: p.name,
          localName: p.localName,
          category: p.categoryName,
          brand: p.brandName,
          baseUnit: p.baseUomCode,
          packSize: p.packSize,
          packUnit: p.packUomCode,
          sellable: p.sellable,
          batchTracked: p.batchTracked,
          expiryTracked: p.expiryTracked,
        })),
      };
    });
  }

  @Public() @Get('stock') stock(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: RateRes, @Query() q: unknown) {
    const f = singleValued<{ skuId?: string; branchId?: string; limit?: string; offset?: string }>(q, ['skuId', 'branchId', 'limit', 'offset']);
    return this.enter(req, res, PUBLIC_ROUTES.stock.scope, async (tx) => {
      const r = await stockInquiry(
        tx,
        { canSeeValue: false, scope: [] },
        {
          ...(f.skuId ? { skuId: f.skuId } : {}),
          ...(f.branchId ? { branchId: f.branchId } : {}),
          limit: num(f.limit, 100, 500),
          offset: num(f.offset, 0, 100000),
        },
      );
      return {
        total: r.total,
        items: r.items.map((s) => ({
          skuId: s.skuId,
          skuCode: s.skuCode,
          skuName: s.skuName,
          branchId: s.branchId,
          branchName: s.branchName,
          warehouse: s.warehouseCode,
          batchNo: s.batchNo,
          expiryDate: s.expiryDate,
          onHand: s.onHand,
          reserved: s.reserved,
          available: s.available,
        })),
      };
    });
  }

  @Public() @Get('invoices') invoices(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: RateRes, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; branchId?: string; limit?: string; offset?: string }>(q, [
      'from',
      'to',
      'branchId',
      'limit',
      'offset',
    ]);
    return this.enter(req, res, PUBLIC_ROUTES.invoices.scope, async (tx) => {
      const rows = await listInvoices(tx, { from: f.from, to: f.to, branchId: f.branchId, limit: num(f.limit, 50, 200), offset: num(f.offset, 0, 100000) });
      // customer names stay inside the franchise: the public API shows the document, not the person
      return {
        items: rows.map((i) => ({
          id: i.id,
          number: i.number,
          type: i.docType,
          status: i.status,
          branchId: i.branchId,
          date: i.invoiceDate,
          tender: i.tenderMode,
          total: i.total,
          credit: i.creditAmount,
        })),
      };
    });
  }
}
