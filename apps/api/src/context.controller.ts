// Business Context Engine API (Prompt 12). Read-only. Each route is guarded by the permission of the part it returns; the combined route and the AI view return every part the person may see and name
// the parts they may not (DENIED), so a missing figure is never mistaken for a zero. The franchise is the signed-in session's, never a request value; a tenant id in the query is not read.
import { Body, Controller, Get, HttpCode, Inject, Post, Query, Req, Res } from '@nestjs/common';
import { DomainError } from '#kernel';
import type { Pool } from '#db';
import { toAiView } from '#reporting';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { PG_POOL } from './tokens.ts';
import { projectionStatus, rebuildProjections } from './context-projection.ts';
import type { Who } from './ai-scan.ts';
import {
  branchesElement,
  businessContext,
  checkBranch,
  customerLookup,
  dashboardElement,
  expiryElement,
  productLookup,
  projectedElement,
  salesElement,
  stockElement,
} from './context-data.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const limitOf = (v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  if (!/^\d{1,4}$/.test(v)) throw bad('limit', 'must be a whole number');
  return Number(v);
};
const dateOf = (field: string, v: string | undefined): string | undefined => {
  if (v === undefined) return undefined;
  if (!DATE.test(v)) throw bad(field, 'must be a date (YYYY-MM-DD)');
  return v;
};

@Controller()
export class ContextController extends CrmBase {
  constructor(@Inject(PG_POOL) pool: Pool) {
    super(pool);
  }
  private who(req: AuthedRequest): Who {
    const uid = req.subject!.directoryUserId ?? req.subject!.userId;
    return { perms: req.subject!.permissions ?? [], scope: req.subject!.branchScope, roles: req.subject!.roles, ...(uid ? { userId: uid } : {}) };
  }
  private filters(req: AuthedRequest, q: unknown) {
    const f = singleValued<{ branchId?: string; from?: string; to?: string; limit?: string; source?: string }>(q, [
      'branchId',
      'from',
      'to',
      'limit',
      'source',
    ]);
    if (f.source !== undefined && f.source !== 'auto' && f.source !== 'live') throw bad('source', 'must be auto or live');
    return {
      branchId: f.branchId,
      from: dateOf('from', f.from),
      to: dateOf('to', f.to),
      limit: limitOf(f.limit),
      source: f.source as 'auto' | 'live' | undefined,
    };
  }

  /** The whole picture: branches, dashboard, sales, stock and expiry, each with its source, freshness and status, and a completeness verdict. */
  @Get('context/business') @RequirePermission('reports.sales') business(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = this.filters(req, q);
    return this.read(req, (tx) => businessContext(tx, this.who(req), f));
  }
  @Get('context/branches') @RequirePermission('reports.sales') branches(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ element: await branchesElement(tx, this.who(req)) }));
  }
  @Get('context/sales') @RequirePermission('reports.sales') sales(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = this.filters(req, q);
    return this.read(req, async (tx) => {
      const w = this.who(req);
      const ff = { ...f, branchId: await checkBranch(tx, w, f.branchId) };
      return { element: await salesElement(tx, w, ff), dashboard: await dashboardElement(tx, w, ff) };
    });
  }
  @Get('context/inventory') @RequirePermission('inventory.view') inventory(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = this.filters(req, q);
    return this.read(req, async (tx) => {
      const w = this.who(req);
      const ff = { ...f, branchId: await checkBranch(tx, w, f.branchId) };
      return { stock: await stockElement(tx, w, ff), expiry: await expiryElement(tx, w, ff) };
    });
  }
  @Get('context/products') @RequirePermission('product.view') products(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string; limit?: string }>(q, ['q', 'limit']);
    return this.read(req, (tx) => productLookup(tx, this.who(req), f.q, limitOf(f.limit)));
  }
  @Get('context/customers') @RequirePermission('customer.view') customers(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string; limit?: string }>(q, ['q', 'limit']);
    return this.read(req, (tx) => customerLookup(tx, this.who(req), f.q, limitOf(f.limit)));
  }
  /** Receivables and cash, payables, the receivables control-account check and tax. Each part says whether it was read live or from the stored projection, and how old and how far behind that is. */
  @Get('context/finance') @RequirePermission('reports.financial') finance(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = this.filters(req, q);
    return this.read(req, async (tx) => {
      const w = this.who(req);
      return {
        position: await projectedElement(tx, w, 'finance.position', f.source),
        payables: await projectedElement(tx, w, 'finance.payables', f.source),
        reconciliation: await projectedElement(tx, w, 'finance.reconciliation', f.source),
        tax: await projectedElement(tx, w, 'tax.summary', f.source),
      };
    });
  }
  @Get('context/compliance') @RequirePermission('compliance.registers.view') compliance(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = this.filters(req, q);
    return this.read(req, async (tx) => ({ element: await projectedElement(tx, this.who(req), 'compliance.alerts', f.source) }));
  }
  @Get('context/payroll') @RequirePermission('hr.salary.view') payroll(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = this.filters(req, q);
    return this.read(req, async (tx) => ({ element: await projectedElement(tx, this.who(req), 'payroll.outlook', f.source) }));
  }
  @Get('context/communications') @RequirePermission('crm.greeting.manage') communications(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = this.filters(req, q);
    return this.read(req, async (tx) => ({ element: await projectedElement(tx, this.who(req), 'comms.delivery', f.source) }));
  }
  /** Health of the stored projections: status, age, how many changes are not reflected and for how long, failures. Metadata only. */
  @Get('context/projections') @RequirePermission('reports.sales') projections(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await projectionStatus(tx) }));
  }
  /** Reads the owners again for the named projections (all when none), including quarantined ones. Audited. Needs all-branch access because the projections cover the whole franchise. */
  @Post('context/projections/rebuild') @HttpCode(200) @RequirePermission('reports.financial') rebuild(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: { setHeader(k: string, v: string): void },
  ) {
    if (req.subject!.branchScope.length > 0) throw new DomainError('FORBIDDEN', 'a rebuild needs access to all branches');
    const b = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    const kinds = b.kinds;
    if (kinds !== undefined && (!Array.isArray(kinds) || kinds.some((k) => typeof k !== 'string') || kinds.length > 20))
      throw bad('kinds', 'must be a list of context kinds');
    return this.write(req, res as never, 'context.projections.rebuild', (tx) => rebuildProjections(tx, kinds as string[] | undefined));
  }
  /**
   * What an AI feature (M15) may be given: tier T0, read-only facts with provenance and freshness, bounded in size, with personal data removed and customer records withheld. It is the same
   * context under the same person's access, never a wider one; AI-written claims are never mixed into it.
   */
  @Get('context/ai') @RequirePermission('reports.sales') forAi(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = this.filters(req, q);
    return this.read(req, async (tx) => {
      const ctx = await businessContext(tx, this.who(req), f);
      return { asOf: ctx.asOf, scope: ctx.scope, completeness: ctx.completeness, view: toAiView(ctx.elements) };
    });
  }
}
