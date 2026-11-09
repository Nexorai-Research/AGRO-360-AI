// M15 AI & Intelligence API. Thin adapter: this layer reads other modules through their public ports (M05 monthly demand) and hands plain numbers to #ai, which imports nothing.
// Every route declares a permission; the tenant and the branch scope come only from the verified token. Results are suggestions, never saved or acted on.
import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req } from '@nestjs/common';
import { DomainError, UUID_RE, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import { forecastDemand, scoreAnomalies, scoreCredit, suggestWith } from '#ai';
import { customerPaymentFacts } from '#credit';
import { monthlyDemand, suggestReorder } from '#inventory';
import { invoiceBaskets } from '#sales';
import { RequirePermission, assertBranchAllowed, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { PG_POOL } from './tokens.ts';

const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const whole = (field: string, v: string | undefined, def: number): number => {
  if (v === undefined) return def;
  if (!/^\d+$/.test(v)) throw bad(field, 'must be a whole number');
  return Number(v);
};

@Controller()
export class AiController {
  private readonly pool: Pool;
  constructor(@Inject(PG_POOL) pool: Pool) {
    this.pool = pool;
  }
  private ctx(req: AuthedRequest): RequestContext {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }

  /** Seasonal demand forecast for one product at one branch from its SALE_ISSUE history (M05 UC-302 seasonality). */
  @Get('ai/demand-forecast')
  @RequirePermission('inventory.view')
  async demandForecast(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ product?: string; branch?: string; months?: string; horizon?: string }>(q, ['product', 'branch', 'months', 'horizon']);
    if (!f.product || !UUID_RE.test(f.product)) throw bad('product', 'a product id is required');
    if (!f.branch || !UUID_RE.test(f.branch)) throw bad('branch', 'a branch id is required');
    assertBranchAllowed(req.subject!, f.branch);
    const months = whole('months', f.months, 24);
    const horizon = whole('horizon', f.horizon, 3);
    if (horizon < 1 || horizon > 12) throw bad('horizon', 'must be 1 to 12');
    const history = await withTenant(this.pool, this.ctx(req), (tx) =>
      monthlyDemand(tx, { canSeeValue: false, scope: req.subject!.branchScope }, { skuId: f.product!, branchId: f.branch!, months }),
    );
    return { productId: f.product, branchId: f.branch, history, ...forecastDemand(history, horizon) };
  }

  /** Scores a list of numbers (for example daily totals) and flags the unusual ones. */
  @Post('ai/anomalies')
  @HttpCode(200)
  @RequirePermission('inventory.view')
  anomalies(@Body() body: unknown) {
    const b = (body ?? {}) as { values?: unknown; threshold?: unknown };
    if (!Array.isArray(b.values) || b.values.length === 0 || b.values.length > 5000 || !b.values.every((v) => typeof v === 'number' && Number.isFinite(v)))
      throw bad('values', 'a list of 1 to 5000 numbers is required');
    if (b.threshold !== undefined && (typeof b.threshold !== 'number' || !(b.threshold > 0) || b.threshold > 100))
      throw bad('threshold', 'must be a number above 0 and up to 100');
    return scoreAnomalies(b.values as number[], b.threshold as number | undefined);
  }

  /** Seasonal reorder suggestion: M05's flat suggestion plus the forecast demand for the lead time + safety days that follow (UC-302 seasonality). A suggestion only. */
  @Get('ai/reorder-suggestion')
  @RequirePermission('inventory.view')
  async reorder(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ product?: string; branch?: string; leadTimeDays?: string; safetyDays?: string }>(q, [
      'product',
      'branch',
      'leadTimeDays',
      'safetyDays',
    ]);
    if (!f.product || !UUID_RE.test(f.product)) throw bad('product', 'a product id is required');
    if (!f.branch || !UUID_RE.test(f.branch)) throw bad('branch', 'a branch id is required');
    assertBranchAllowed(req.subject!, f.branch);
    const leadTimeDays = whole('leadTimeDays', f.leadTimeDays, 7);
    const safetyDays = whole('safetyDays', f.safetyDays, 3);
    const access = { canSeeValue: false, scope: req.subject!.branchScope };
    const { flat, history } = await withTenant(this.pool, this.ctx(req), async (tx) => ({
      flat: await suggestReorder(tx, access, { skuId: f.product!, branchId: f.branch!, leadTimeDays, safetyDays }),
      history: await monthlyDemand(tx, access, { skuId: f.product!, branchId: f.branch!, months: 24 }),
    }));
    const fc = forecastDemand(history, 3);
    // cover = lead time + safety days of forecast demand, taking each day at the daily rate of the month it falls in (30-day months)
    const cover = leadTimeDays + safetyDays;
    let need = 0;
    for (let d = 0, i = 0; d < cover; d += 30, i++) need += ((fc.forecast[Math.min(i, fc.forecast.length - 1)]?.qty ?? 0) / 30) * Math.min(30, cover - d);
    const seasonalLevel = Math.round(need * 1000) / 1000;
    return {
      flat,
      forecast: { method: fc.method, basis: fc.basis, nextMonths: fc.forecast },
      seasonalReorderLevel: fc.method === 'SEASONAL' ? seasonalLevel : null,
      note:
        fc.method === 'SEASONAL'
          ? 'Seasonal level = forecast demand over lead time + safety days. A suggestion only (M05-OD-04).'
          : 'Not enough history (24 months) for a seasonal level; use the flat suggestion.',
    };
  }

  /** Credit-risk score and call priority of one customer from the M09 payment behaviour. The customer is named as customerId so the territory scope rule (UC-158) applies. */
  @Get('ai/credit-risk')
  @RequirePermission('customer.ledger.view')
  async creditRisk(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ customerId?: string }>(q, ['customerId']);
    if (!f.customerId || !UUID_RE.test(f.customerId)) throw bad('customerId', 'a customer id is required');
    const facts = await withTenant(this.pool, this.ctx(req), (tx) => customerPaymentFacts(tx, f.customerId!));
    return { customerId: f.customerId, facts, ...scoreCredit(facts) };
  }

  /** Products usually bought with what is in the cart. Baskets come from the body, or - when `branch` is given and baskets are not - from the branch's recent invoices (M07). */
  @Post('ai/basket-suggestions')
  @HttpCode(200)
  @RequirePermission('inventory.view')
  async basket(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = (body ?? {}) as { baskets?: unknown; cart?: unknown; limit?: unknown; branch?: unknown };
    const ids = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string' && UUID_RE.test(x));
    if (!ids(b.cart) || b.cart.length === 0) throw bad('cart', 'a list of product ids is required');
    const limit = b.limit === undefined ? 5 : b.limit;
    if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > 20) throw bad('limit', 'must be a whole number from 1 to 20');
    let baskets: string[][];
    if (b.baskets !== undefined) {
      if (!Array.isArray(b.baskets) || b.baskets.length > 20000 || !b.baskets.every(ids)) throw bad('baskets', 'a list of product-id lists is required');
      baskets = b.baskets as string[][];
    } else {
      if (typeof b.branch !== 'string' || !UUID_RE.test(b.branch)) throw bad('branch', 'a branch id (or baskets) is required');
      assertBranchAllowed(req.subject!, b.branch);
      baskets = await withTenant(this.pool, this.ctx(req), (tx) => invoiceBaskets(tx, b.branch as string));
    }
    return { basketsUsed: baskets.length, suggestions: suggestWith(baskets, b.cart, limit) };
  }
}
