// Franchise-scope Sales (M07), Customer (M08) and Credit (M09) API. Thin adapters over #sales, #customer and #credit: the tenant comes ONLY from the verified token, every route declares a
// permission, every mutation requires an Idempotency-Key and runs in one tenant transaction, and a branch-restricted user only sees and changes their branches (cross-branch answers 404).
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import { DomainError, dec, toFixed, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { enqueueMessage } from '#comms';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import {
  createCategory,
  createCustomer,
  currentCrops,
  customerComplaintSummary,
  getLoyalty,
  customerOpenDocuments,
  householdOf,
  listApplications,
  listBookings,
  listCases,
  listInteractions,
  listTasks,
  seasonWindow,
  landSummary,
  seasonPair,
  getConsents,
  getCustomer,
  listCategories,
  searchCustomers,
  setConsents,
  setCustomerStatus,
  updateCategory,
  updateCustomer,
} from '#customer';
import {
  allocateReceipt,
  createReceipt,
  createTerm,
  customersOnCreditHold,
  customerLedger,
  getCreditAccount,
  getReceipt,
  holdHistory,
  limitHistory,
  listGuarantors,
  listPromises,
  listReceipts,
  listTerms,
  receivablesAging,
  setCreditHold,
  setCreditLimit,
  unallocateReceipt,
} from '#credit';
import { getEffectiveLimit } from '#identity';
import {
  acceptQuotation,
  cancelChallan,
  cancelDocument,
  convertToInvoice,
  createChallan,
  createQuotation,
  createSalesOrder,
  getChallan,
  getDocument,
  listChallans,
  listDocuments,
  markDelivered,
  markReturned,
  quotationToOrder,
  rejectQuotation,
  sendQuotation,
  addCashMovement,
  cancelInvoice,
  closeDay,
  closeShift,
  createShareLink,
  createSalesReturn,
  customerPurchases,
  dayEndSummary,
  listDayEndSchedules,
  postponeDayEnd,
  setDayEndSchedule,
  deleteHeldCart,
  finalizeInvoice,
  getInvoice,
  getSalesReturn,
  getSalesSettings,
  getShift,
  holdCart,
  hsnSummary,
  listDayEnds,
  listHeldCarts,
  listInvoices,
  listSalesReturns,
  listShifts,
  openShift,
  openShiftOf,
  previewInvoice,
  registerCsv,
  renderInvoiceHtml,
  renderInvoicePdf,
  renderCreditNotePdf,
  resumeHeldCart,
  salesRegister,
  sharedInvoiceHtml,
  updateSalesSettings,
  activatePromotion,
  advancesOf,
  createPromotion,
  crossSell,
  endPromotion,
  evaluatePromotions,
  getPromotion,
  listPromotions,
  subsidizedSales,
  takeAdvance,
} from '#sales';
import type { FinalizeInvoiceCommand, SalesAccess, SalesDeps } from '#sales';
import { quickStock } from '#inventory';
import { parseExpectedVersion } from '#platform';
import { Public, RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { scopeOf } from './territory-scope.ts';
import { readIdempotencyKey, runIdempotent } from './idempotency.ts';
import { PG_POOL, SALES_DEPS } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const pathOf = (req: AuthedRequest): string => req.url.split('?')[0] ?? req.url;
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
type TxOf = Parameters<Parameters<typeof withTenant>[2]>[0];

/** Shared plumbing of the three controllers. */
abstract class Base {
  protected readonly pool: Pool;
  protected readonly deps: SalesDeps;
  constructor(pool: Pool, deps: SalesDeps) {
    this.pool = pool;
    this.deps = deps;
  }
  protected ctx(req: AuthedRequest): RequestContext {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }
  protected has(req: AuthedRequest, code: string): boolean {
    const p = req.subject!.permissions;
    return p ? p.includes(code) : false;
  }
  protected access(req: AuthedRequest): SalesAccess {
    const h = (c: string): boolean => this.has(req, c);
    return {
      discountUnlimited: h('sales.discount.unlimited'),
      belowCost: h('sales.below_cost'),
      priceOverride: h('sales.price.override') || h('sales.price.override.unlimited'),
      priceOverrideUnlimited: h('sales.price.override.unlimited'),
      credit: h('sales.credit'),
      creditOverride: h('sales.credit.override'),
      wholesale: h('sales.wholesale'),
      backdateClosedDay: h('pos.dayend.override'),
      refundUnlimited: h('sales.return.refund.unlimited'),
      licenceOverride: h('org.licence.override'),
      fefoOverride: h('inventory.fefo.override'),
    };
  }
  protected scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  protected read<T>(req: AuthedRequest, fn: (tx: TxOf) => Promise<T>): Promise<T> {
    return withTenant(this.pool, this.ctx(req), fn);
  }
  protected async write<T>(req: AuthedRequest, res: Res, scope: string, work: (tx: TxOf) => Promise<T>, extra?: unknown): Promise<T> {
    readIdempotencyKey(req.headers);
    const r = await runIdempotent(
      this.pool,
      this.ctx(req),
      { headers: req.headers, method: req.method, path: pathOf(req), body: extra === undefined ? req.body : { body: req.body, extra } },
      scope,
      work,
    );
    if (r.replayed) res.setHeader('Idempotent-Replay', 'true');
    return r.result;
  }
  protected version(req: AuthedRequest, body: Record<string, unknown>): number {
    const h = req.headers['if-match'];
    return parseExpectedVersion(Array.isArray(h) ? h[0] : (h ?? body.expectedVersion));
  }
  protected clean(b: Record<string, unknown>): Record<string, unknown> {
    const { expectedVersion: _v, ...rest } = b;
    return rest;
  }
}

// ======================================================================= M08 customers ===========================================================
@Controller()
export class CustomerController extends Base {
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(SALES_DEPS) deps: SalesDeps) {
    super(pool, deps);
  }

  @Get('customer-categories') @RequirePermission('customer.view') categories(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listCategories(tx) }));
  }
  @Post('customer-categories') @RequirePermission('customer.category.manage') postCategory(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'customer.category.create', (tx) => createCategory(tx, body));
  }
  @Patch('customer-categories/:id') @RequirePermission('customer.category.manage') patchCategory(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.category.update', (tx) => updateCategory(tx, id, this.clean(b), v), { v });
  }

  @Get('customers') @RequirePermission('customer.view') customers(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string; categoryId?: string; status?: string; villageId?: string; territoryId?: string; officerId?: string; limit?: string }>(
      q,
      ['q', 'categoryId', 'status', 'villageId', 'territoryId', 'officerId', 'limit'],
    );
    return this.read(req, async (tx) => {
      const found = await searchCustomers(tx, {
        ...(f.villageId ? { villageId: f.villageId } : {}),
        ...(f.territoryId ? { territoryId: f.territoryId } : {}),
        // UC-158: ?officerId=me lists the customers of the caller's own territories
        ...(f.officerId ? { officerId: f.officerId === 'me' ? (req.subject!.directoryUserId ?? req.subject!.userId) : f.officerId } : {}),
        ...(f.q ? { q: f.q } : {}),
        ...(f.categoryId ? { categoryId: f.categoryId } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
        ...scopeOf(req.subject!),
      });
      const held = await customersOnCreditHold(tx);
      return { items: found.map((c) => ({ ...c, creditHold: held.has(c.id) })) };
    });
  }
  @Post('customers/quick') @RequirePermission('customer.create') quick(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'customer.quick', (tx) => createCustomer(tx, body, 'quick'));
  }
  @Get('customers/:id') @RequirePermission('customer.view') customer(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getCustomer(tx, id));
  }
  @Patch('customers/:id') @RequirePermission('customer.update') patchCustomer(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'customer.update', (tx) => updateCustomer(tx, id, this.clean(b), v), { v });
  }
  @Post('customers/:id/status') @HttpCode(200) @RequirePermission('customer.update') status(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const s = obj(body).status;
    if (s !== 'ACTIVE' && s !== 'INACTIVE')
      throw new DomainError('VALIDATION_FAILED', 'status: must be ACTIVE or INACTIVE', {
        errors: [{ field: 'status', message: 'must be ACTIVE or INACTIVE' }],
      });
    return this.write(req, res, 'customer.status', (tx) => setCustomerStatus(tx, id, s));
  }
  @Get('customers/:id/consents') @RequirePermission('customer.view') consents(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getConsents(tx, id));
  }
  @Put('customers/:id/consents') @RequirePermission('customer.consent') putConsents(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'customer.consent', (tx) => setConsents(tx, id, body));
  }
  @Get('customers/:id/purchases') @RequirePermission('customer.view') purchases(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string; skuId?: string; season?: string; year?: string; limit?: string; offset?: string }>(q, [
      'from',
      'to',
      'skuId',
      'season',
      'year',
      'limit',
      'offset',
    ]);
    // UC-148: a season filter (Kharif / Rabi / Zaid and the year it starts in) is a date window
    if (f.season) {
      if (!['KHARIF', 'RABI', 'ZAID'].includes(f.season) || !/^\d{4}$/.test(f.year ?? ''))
        throw new DomainError('VALIDATION_FAILED', 'season: needs KHARIF, RABI or ZAID and a year', {
          errors: [{ field: 'season', message: 'needs KHARIF, RABI or ZAID and a year (YYYY)' }],
        });
      const w = seasonWindow(f.season as 'KHARIF' | 'RABI' | 'ZAID', Number(f.year));
      f.from = w.from;
      f.to = w.to;
    }
    return this.read(req, async (tx) => ({
      items: await customerPurchases(tx, id, {
        ...(f.from ? { from: f.from } : {}),
        ...(f.to ? { to: f.to } : {}),
        ...(f.skuId ? { skuId: f.skuId } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
        ...(f.offset ? { offset: Number(f.offset) } : {}),
        scope: this.scope(req),
      }),
    }));
  }
  /**
   * UC-145 Customer 360: profile, land and current crops, purchases this season and last, the credit position with ageing and last payments, and the consents. Every value is
   * computed from real records; sections the caller may not see (finance) are left out. Complaints, interactions, loyalty and the other CRM sections are added by their own use cases.
   */
  @Get('customers/:id/360') @RequirePermission('customer.view') view360(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => {
      const profile = await getCustomer(tx, id);
      const asOn = (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
      const pair = seasonPair(asOn);
      const scope = this.scope(req);
      const summarise = async (w: { season: string; year: number; from: string; to: string }) => {
        const rows = (await customerPurchases(tx, id, { from: w.from, to: w.to, limit: 500, scope })) as {
          invoice_id: string;
          status: string;
          line_total: string;
        }[];
        const live = rows.filter((r) => r.status !== 'CANCELLED');
        let amount = 0n;
        for (const r of live) amount += dec(r.line_total);
        return { season: w.season, year: w.year, from: w.from, to: w.to, invoices: new Set(live.map((r) => r.invoice_id)).size, amount: toFixed(amount, 2) };
      };
      const finance = this.has(req, 'customer.ledger.view');
      const aging = finance ? ((await receivablesAging(tx, asOn, { customerId: id, branchScope: scope })).rows[0] ?? null) : null;
      return {
        profile,
        land: await landSummary(tx, id),
        currentCrops: await currentCrops(tx, id),
        purchases: { thisSeason: await summarise(pair.current), lastSeason: await summarise(pair.previous) },
        recentPurchases: await customerPurchases(tx, id, { limit: 10, scope }),
        credit: finance ? await getCreditAccount(tx, id) : null,
        aging,
        lastPayments: finance ? await listReceipts(tx, { customerId: id, limit: 5, scope }) : null,
        // M09 UC-170: the promise history belongs on the 360 view
        promises: finance ? await listPromises(tx, { customerId: id, limit: 10 }) : null,
        consents: (await getConsents(tx, id)).current.filter((c) => c.granted),
        // the CRM sections (UC-145): each is the customer's own records; open orders and quotations come from M07 through a port; "AI insights" (M15) is not built
        complaints: await customerComplaintSummary(tx, id),
        interactions: await listInteractions(tx, id, { limit: 5, showGeo: false }),
        serviceCases: await listCases(tx, id, 3),
        followUps: await listTasks(tx, { customerId: id, status: 'OPEN', limit: 10 }),
        applications: await listApplications(tx, id, { limit: 5 }),
        upcomingBookings: (await listBookings(tx, { customerId: id, from: new Date().toISOString(), limit: 5 })).filter(
          (b) => b.status === 'REQUESTED' || b.status === 'CONFIRMED',
        ),
        household: await householdOf(tx, id),
        loyalty: await getLoyalty(tx, id),
        // open orders and quotations: M08 cannot import M07, so the sales documents come in through this port
        openDocuments: await customerOpenDocuments(tx, id, {
          list: async (t, kind, customerId) =>
            (await listDocuments(t, kind, { customerId, scope })).map((d) => ({
              id: d.id,
              kind: d.kind,
              number: d.number,
              status: d.status,
              total: d.total,
              validUntil: d.validUntil,
              expectedDate: d.expectedDate,
              expired: d.expired,
            })),
        }),
      };
    });
  }

  // ---- M09: credit account, ledger ------------------------------------------------------------------------------------------------------
  @Get('customers/:id/credit') @RequirePermission('customer.ledger.view') credit(@Req() req: AuthedRequest, @Param('id') id: string) {
    // the credit review: the account, the limit history, the hold history, the guarantors (with a warning when one of them is overdue) and the promises to pay
    return this.read(req, async (tx) => {
      const g = await listGuarantors(tx, id);
      return {
        account: await getCreditAccount(tx, id),
        history: await limitHistory(tx, id),
        holds: await holdHistory(tx, id),
        guarantors: g.items,
        warnings: g.warnings,
        promises: await listPromises(tx, { customerId: id, limit: 20 }),
      };
    });
  }
  @Put('customers/:id/credit-limit') @RequirePermission('credit.limit.manage') putLimit(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(
      req,
      res,
      'credit.limit.set',
      // UC-161: the approver's own limit (M02, credit_limit_amount); no limit configured = nothing is capped, a limit above it needs the unlimited right
      async (tx) =>
        setCreditLimit(tx, id, this.clean(b), v, {
          canExceedRoleLimit: this.has(req, 'credit.limit.unlimited'),
          // the limits hang on the directory user (not the IdP subject the token carries)
          roleLimit:
            (req.subject!.directoryUserId ?? tx.ctx.actorId)
              ? await getEffectiveLimit(tx, (req.subject!.directoryUserId ?? tx.ctx.actorId)!, 'credit_limit_amount')
              : null,
        }),
      { v },
    );
  }
  @Post('customers/:id/credit-hold') @HttpCode(200) @RequirePermission('credit.hold') hold(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.hold', (tx) => setCreditHold(tx, id, true, body));
  }
  @Post('customers/:id/credit-release') @HttpCode(200) @RequirePermission('credit.hold') release(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.release', (tx) => setCreditHold(tx, id, false, body, { canOverride: this.has(req, 'credit.hold.override') }));
  }
  @Get('customers/:id/ledger') @RequirePermission('customer.ledger.view') ledger(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    return this.read(req, (tx) => customerLedger(tx, id, { ...(f.from ? { from: f.from } : {}), ...(f.to ? { to: f.to } : {}) }));
  }

  @Get('credit/terms') @RequirePermission('customer.view') terms(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listTerms(tx) }));
  }
  @Post('credit/terms') @RequirePermission('credit.terms.manage') postTerm(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'credit.term.create', (tx) => createTerm(tx, body));
  }

  @Get('receipts') @RequirePermission('customer.ledger.view') receipts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ customerId?: string; limit?: string }>(q, ['customerId', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listReceipts(tx, {
        ...(f.customerId ? { customerId: f.customerId } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
        scope: this.scope(req),
      }),
    }));
  }
  @Post('receipts') @RequirePermission('receipt.create') postReceipt(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'credit.receipt.create', async (tx) => {
      const b = obj(body);
      return createReceipt(tx, body, this.scope(req), typeof b.branchId === 'string' ? await openShiftOf(tx, tx.ctx.actorId, b.branchId) : null);
    });
  }
  @Get('receipts/:id') @RequirePermission('customer.ledger.view') receipt(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getReceipt(tx, id, this.scope(req)));
  }
  @Post('receipts/:id/allocate') @HttpCode(200) @RequirePermission('receipt.allocate') allocate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.receipt.allocate', (tx) => allocateReceipt(tx, id, body, this.scope(req)));
  }
  @Post('receipts/:id/unallocate') @HttpCode(200) @RequirePermission('receipt.allocate') unallocate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'credit.receipt.unallocate', (tx) => unallocateReceipt(tx, id, body, this.scope(req)));
  }
  @Get('reports/receivables/aging') @RequirePermission('reports.receivables') aging(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ asOn?: string; village?: string; categoryId?: string; officerId?: string; territoryId?: string }>(q, [
      'asOn',
      'village',
      'categoryId',
      'officerId',
      'territoryId',
    ]);
    return this.read(req, async (tx) => {
      const asOn = f.asOn ?? (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
      return receivablesAging(tx, asOn, {
        branchScope: this.scope(req),
        ...(f.village ? { village: f.village } : {}),
        ...(f.categoryId ? { categoryId: f.categoryId } : {}),
        // UC-167 with M08 UC-158: the field-officer filter
        ...(f.officerId ? { officerId: f.officerId === 'me' ? (req.subject!.directoryUserId ?? req.subject!.userId) : f.officerId } : {}),
        ...(f.territoryId ? { territoryId: f.territoryId } : {}),
      });
    });
  }
}

// ======================================================================= M07 sales ===============================================================
const CMD_KEYS = [
  'branchId',
  'invoiceDate',
  'tenderMode',
  'tenders',
  'customerId',
  'customerCategoryId',
  'farmerRef',
  'billDiscountPct',
  'billDiscountAmount',
  'wholesale',
  'vehicleNo',
  'transporter',
  'creditOverrideReason',
  'confirmOverdue',
  'redeemPoints',
  'reservationId',
  'licenceOverrideReason',
  'lines',
] as const;

@Controller()
export class SalesController extends Base {
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(SALES_DEPS) deps: SalesDeps) {
    super(pool, deps);
  }
  /** Only the documented fields reach the domain (mass-assignment guard); idempotencyKey comes from the header, never the body. */
  private command(req: AuthedRequest, body: unknown): Omit<FinalizeInvoiceCommand, 'idempotencyKey'> {
    const b = obj(body);
    const unknown = Object.keys(b).filter((k) => !(CMD_KEYS as readonly string[]).includes(k));
    if (unknown.length)
      throw new DomainError('VALIDATION_FAILED', `${unknown[0]}: is not an accepted field`, {
        errors: unknown.map((f) => ({ field: f, message: 'is not an accepted field' })),
      });
    if (typeof b.branchId !== 'string')
      throw new DomainError('VALIDATION_FAILED', 'branchId: is required', { errors: [{ field: 'branchId', message: 'is required' }] });
    if (this.scope(req).length > 0 && !this.scope(req).includes(b.branchId)) throw new DomainError('NOT_FOUND', 'branch not found');
    const cmd = b as unknown as Omit<FinalizeInvoiceCommand, 'idempotencyKey'>;
    const lines = Array.isArray(cmd.lines) ? cmd.lines : [];
    const discounts =
      cmd.billDiscountPct !== undefined ||
      cmd.billDiscountAmount !== undefined ||
      lines.some((l) => l && (l.discountPct !== undefined || l.discountAmount !== undefined));
    if (discounts && !this.has(req, 'sales.discount')) throw new DomainError('FORBIDDEN', 'discounts need the sales.discount permission');
    if ((cmd.tenders?.length || cmd.tenderMode) && !this.has(req, 'sales.payment'))
      throw new DomainError('FORBIDDEN', 'accepting payment needs the sales.payment permission');
    return cmd;
  }

  // ---- UC-122 quotation, UC-123 sales order, UC-125 convert to invoice, UC-126 delivery challan ----------------------------------------------
  /** A line discount needs the same permission as at the POS. */
  private docGuard(req: AuthedRequest, body: unknown): unknown {
    const lines = Array.isArray(obj(body).lines) ? (obj(body).lines as unknown[]) : [];
    if (lines.some((l) => obj(l).discountPct !== undefined) && !this.has(req, 'sales.discount'))
      throw new DomainError('FORBIDDEN', 'discounts need the sales.discount permission');
    return body;
  }
  private convertExtras(req: AuthedRequest, body: unknown): Record<string, unknown> {
    const b = obj(body);
    if (b.tenders !== undefined && !this.has(req, 'sales.payment')) throw new DomainError('FORBIDDEN', 'accepting payment needs the sales.payment permission');
    return b;
  }
  /** UC-068 POS quick stock: what is on hand and available for a product at the cashier's branch, by batch with expiry. Cost and value are never returned here. */
  @Get('sales/quick-stock') @RequirePermission('sales.view') quickStock(@Req() req: AuthedRequest, @Query() q: { product?: string; branch?: string }) {
    if (!q.product) throw new DomainError('VALIDATION_FAILED', 'product: is required', { errors: [{ field: 'product', message: 'is required' }] });
    const scope = this.scope(req);
    const branch = q.branch ?? (scope.length === 1 ? scope[0] : undefined);
    if (!branch) throw new DomainError('VALIDATION_FAILED', 'branch: is required', { errors: [{ field: 'branch', message: 'is required' }] });
    if (scope.length > 0 && !scope.includes(branch)) throw new DomainError('NOT_FOUND', 'branch not found');
    return this.read(req, (tx) => quickStock(tx, scope, q.product!, branch));
  }
  @Get('sales/quotations') @RequirePermission('sales.view') quotations(@Req() req: AuthedRequest, @Query() q: { status?: string; customerId?: string }) {
    return this.read(req, async (tx) => ({
      items: await listDocuments(tx, 'QUOTATION', { status: q.status, customerId: q.customerId, scope: this.scope(req) }),
    }));
  }
  @Get('sales/quotations/:id') @RequirePermission('sales.view') quotation(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getDocument(tx, id, 'QUOTATION', this.scope(req)));
  }
  @Post('sales/quotations') @RequirePermission('sales.pos.use') quotationCreate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.quotation.create', (tx) => createQuotation(tx, this.docGuard(req, body), this.access(req), this.deps, this.scope(req)));
  }
  @Post('sales/quotations/:id/send') @HttpCode(200) @RequirePermission('sales.pos.use') quotationSend(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.quotation.send', (tx) => sendQuotation(tx, id, this.scope(req)));
  }
  @Post('sales/quotations/:id/accept') @HttpCode(200) @RequirePermission('sales.pos.use') quotationAccept(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.quotation.accept', (tx) => acceptQuotation(tx, id, this.scope(req)));
  }
  @Post('sales/quotations/:id/reject') @HttpCode(200) @RequirePermission('sales.pos.use') quotationReject(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.quotation.reject', (tx) => rejectQuotation(tx, id, obj(body).reason, this.scope(req)));
  }
  @Post('sales/quotations/:id/cancel') @HttpCode(200) @RequirePermission('sales.pos.use') quotationCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.quotation.cancel', (tx) => cancelDocument(tx, id, 'QUOTATION', this.scope(req)));
  }
  @Post('sales/quotations/:id/to-order') @RequirePermission('sales.pos.use') quotationToOrder(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.quotation.to_order', (tx) => quotationToOrder(tx, id, this.access(req), this.deps, this.scope(req)));
  }
  @Post('sales/quotations/:id/to-invoice') @RequirePermission('sales.pos.use') quotationToInvoice(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const key = readIdempotencyKey(req.headers);
    return this.write(req, res, 'sales.quotation.to_invoice', (tx) =>
      convertToInvoice(tx, id, 'QUOTATION', key, this.convertExtras(req, body), this.access(req), this.deps, this.scope(req)),
    );
  }
  @Get('sales/orders') @RequirePermission('sales.view') orders(@Req() req: AuthedRequest, @Query() q: { status?: string; customerId?: string }) {
    return this.read(req, async (tx) => ({ items: await listDocuments(tx, 'ORDER', { status: q.status, customerId: q.customerId, scope: this.scope(req) }) }));
  }
  @Get('sales/orders/:id') @RequirePermission('sales.view') order(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getDocument(tx, id, 'ORDER', this.scope(req)));
  }
  @Post('sales/orders') @RequirePermission('sales.pos.use') orderCreate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.order.create', (tx) => createSalesOrder(tx, this.docGuard(req, body), this.access(req), this.deps, this.scope(req)));
  }
  @Post('sales/orders/:id/cancel') @HttpCode(200) @RequirePermission('sales.pos.use') orderCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.order.cancel', (tx) => cancelDocument(tx, id, 'ORDER', this.scope(req)));
  }
  @Post('sales/orders/:id/to-invoice') @RequirePermission('sales.pos.use') orderToInvoice(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const key = readIdempotencyKey(req.headers);
    return this.write(req, res, 'sales.order.to_invoice', (tx) =>
      convertToInvoice(tx, id, 'ORDER', key, this.convertExtras(req, body), this.access(req), this.deps, this.scope(req)),
    );
  }
  @Get('sales/challans') @RequirePermission('sales.view') challans(@Req() req: AuthedRequest, @Query() q: { status?: string; sourceId?: string }) {
    return this.read(req, async (tx) => ({ items: await listChallans(tx, { status: q.status, sourceId: q.sourceId, scope: this.scope(req) }) }));
  }
  @Get('sales/challans/:id') @RequirePermission('sales.view') challan(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getChallan(tx, id, this.scope(req)));
  }
  // ---- UC-124 advance, UC-115 schemes, UC-130 subsidized record, UC-140 cross-sell ----------------------------------------------------
  @Get('sales/orders/:id/advances') @RequirePermission('sales.view') orderAdvances(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => advancesOf(tx, id, this.scope(req)));
  }
  @Post('sales/orders/:id/advances') @RequirePermission('sales.pos.use') orderAdvance(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.order.advance', (tx) => takeAdvance(tx, id, body, this.scope(req)));
  }
  @Get('sales/promotions') @RequirePermission('sales.view') promotions(@Req() req: AuthedRequest, @Query('status') status?: string) {
    return this.read(req, async (tx) => ({ items: await listPromotions(tx, status) }));
  }
  @Get('sales/promotions/:id') @RequirePermission('sales.view') promotion(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getPromotion(tx, id));
  }
  @Post('sales/promotions') @RequirePermission('sales.pos.use') promotionCreate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.promotion.create', (tx) => createPromotion(tx, body));
  }
  @Post('sales/promotions/:id/activate') @HttpCode(200) @RequirePermission('sales.discount.unlimited') promotionActivate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.promotion.activate', (tx) => activatePromotion(tx, id));
  }
  @Post('sales/promotions/:id/end') @HttpCode(200) @RequirePermission('sales.discount.unlimited') promotionEnd(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.promotion.end', (tx) => endPromotion(tx, id));
  }
  @Post('sales/promotions/evaluate') @HttpCode(200) @RequirePermission('sales.pos.use') promotionEvaluate(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.read(req, (tx) => evaluatePromotions(tx, body));
  }
  @Get('sales/subsidized') @RequirePermission('sales.view') subsidized(
    @Req() req: AuthedRequest,
    @Query() q: { from?: string; to?: string; branchId?: string },
  ) {
    return this.read(req, (tx) => subsidizedSales(tx, { from: q.from ?? '', to: q.to ?? '', branchId: q.branchId, scope: this.scope(req) }));
  }
  @Post('sales/cross-sell') @HttpCode(200) @RequirePermission('sales.pos.use') crossSellSuggest(
    @Req() req: AuthedRequest,
    @Body() body: { skuIds?: string[]; branchId?: string; limit?: number },
  ) {
    return this.read(req, async (tx) => ({ items: await crossSell(tx, { skuIds: body?.skuIds ?? [], branchId: body?.branchId, limit: body?.limit }) }));
  }
  @Post('sales/challans') @RequirePermission('sales.pos.use') challanCreate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.challan.create', (tx) => createChallan(tx, body, this.scope(req)));
  }
  @Post('sales/challans/:id/deliver') @HttpCode(200) @RequirePermission('sales.pos.use') challanDeliver(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.challan.deliver', (tx) => markDelivered(tx, id, body, this.scope(req)));
  }
  @Post('sales/challans/:id/return') @HttpCode(200) @RequirePermission('sales.pos.use') challanReturn(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.challan.return', (tx) => markReturned(tx, id, obj(body).reason, this.scope(req)));
  }
  @Post('sales/challans/:id/cancel') @HttpCode(200) @RequirePermission('sales.pos.use') challanCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.challan.cancel', (tx) => cancelChallan(tx, id, this.scope(req)));
  }

  @Get('sales/settings') @RequirePermission('sales.view') settings(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getSalesSettings(tx));
  }
  @Patch('sales/settings') @RequirePermission('sales.settings.manage') patchSettings(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'sales.settings.update', (tx) => updateSalesSettings(tx, this.clean(b), v), { v });
  }

  /** UC-111: price, discount and tax live; nothing is written. */
  @Post('sales/invoices/preview') @HttpCode(200) @RequirePermission('sales.pos.use') preview(@Req() req: AuthedRequest, @Body() body: unknown) {
    return previewInvoice(this.pool, this.ctx(req), this.command(req, body), this.access(req), this.deps);
  }
  /** UC-111 / UC-116 / UC-117 / UC-118: creates and finalizes one invoice (Idempotency-Key header); the server recomputes every price, tax and total. */
  @Post('sales/invoices') @RequirePermission('sales.pos.use') async invoice(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const key = readIdempotencyKey(req.headers);
    const cmd = this.command(req, body);
    const r = await finalizeInvoice(this.pool, this.ctx(req), { ...cmd, idempotencyKey: key }, this.access(req), this.deps);
    if (r.replayed) res.setHeader('Idempotent-Replay', 'true');
    res.status(r.replayed ? 200 : 201);
    return r.result;
  }
  @Get('sales/invoices') @RequirePermission('sales.view') invoices(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{
      from?: string;
      to?: string;
      branchId?: string;
      customerId?: string;
      cashierId?: string;
      status?: string;
      q?: string;
      limit?: string;
      offset?: string;
    }>(q, ['from', 'to', 'branchId', 'customerId', 'cashierId', 'status', 'q', 'limit', 'offset']);
    return this.read(req, async (tx) => ({
      items: await listInvoices(tx, {
        ...f,
        limit: f.limit ? Number(f.limit) : undefined,
        offset: f.offset ? Number(f.offset) : undefined,
        scope: this.scope(req),
      }),
    }));
  }
  @Get('sales/invoices/:id') @RequirePermission('sales.view') getOne(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getInvoice(tx, id, this.scope(req)));
  }
  @Post('sales/invoices/:id/cancel') @HttpCode(200) @RequirePermission('sales.invoice.cancel') cancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'sales.invoice.cancel', (tx) => cancelInvoice(tx, id, body, this.scope(req)));
  }
  @Get('sales/invoices/:id/print') @RequirePermission('sales.invoice.print') async print(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<{ paper?: string }>(q, ['paper']);
    // a print writes a log row (so a reprint is marked Duplicate), hence a transaction with a write; GET is still safe to repeat
    const html = await this.read(req, (tx) =>
      renderInvoiceHtml(tx, id, { paper: f.paper === '80mm' ? '80mm' : f.paper === 'A4' ? 'A4' : undefined, scope: this.scope(req) }),
    );
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    return html;
  }
  @Get('sales/invoices/:id/pdf') @RequirePermission('sales.invoice.print') async printPdf(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    const pdf = await this.read(req, (tx) => renderInvoicePdf(tx, id, this.scope(req)));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="invoice.pdf"');
    return new StreamableFile(pdf);
  }
  /** A secure link to the invoice; with `{ "send": true }` it also goes to the customer on WhatsApp through M14 (consent and quiet hours apply there; the provider is a mock until a real one is set up). */
  @Post('sales/invoices/:id/share') @RequirePermission('sales.invoice.print') share(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    const send = (body as { send?: unknown } | null | undefined)?.send === true;
    return this.write(req, res, 'sales.invoice.share', async (tx) => {
      const link = await createShareLink(tx, id, 30, this.scope(req));
      if (!send) return link;
      const path = `/api/v1/public/invoices/${link.token}`;
      const host = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '');
      const proto = String(req.headers['x-forwarded-proto'] ?? 'http');
      const url = host ? `${proto}://${host}${path}` : path;
      const inv = (await tx.query<{ customer_id: string | null; number: string }>(`SELECT customer_id, number FROM sales.invoice WHERE id = $1`, [id])).rows[0];
      if (!inv?.customer_id) throw new DomainError('VALIDATION_FAILED', 'send: a walk-in invoice has no customer to send it to');
      const message = await enqueueMessage(tx, {
        customerId: inv.customer_id,
        purpose: 'TRANSACTIONAL',
        channel: 'WHATSAPP',
        templateKey: 'sales.invoice',
        bodies: {
          en: `Your invoice ${inv.number} is ready: ${url}`,
          hi: `आपका इनवॉइस ${inv.number} तैयार है: ${url}`,
          mr: `तुमचे इनव्हॉइस ${inv.number} तयार आहे: ${url}`,
        },
        sourceType: 'sales.invoice',
        sourceId: id,
      });
      return { ...link, path, url, message };
    });
  }
  /** Public link: opens exactly one invoice for the holder of an unexpired token (UC-120). Rate limited like every route. */
  @Public() @Get('public/invoices/:token') async publicInvoice(@Param('token') token: string, @Res({ passthrough: true }) res: Res) {
    const html = await sharedInvoiceHtml(this.pool, token);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    res.setHeader('Cache-Control', 'no-store');
    return html;
  }

  // ---- returns -----------------------------------------------------------------------------------------------------------------------------
  @Post('sales/returns') @RequirePermission('sales.return') postReturn(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'sales.return.create', (tx) => createSalesReturn(tx, body, this.scope(req), this.access(req), this.deps));
  }
  @Get('sales/returns') @RequirePermission('sales.view') returns(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ invoiceId?: string; limit?: string }>(q, ['invoiceId', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listSalesReturns(tx, {
        ...(f.invoiceId ? { invoiceId: f.invoiceId } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
        scope: this.scope(req),
      }),
    }));
  }
  @Get('sales/returns/:id/pdf') @RequirePermission('sales.invoice.print') async returnPdf(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    const pdf = await this.read(req, (tx) => renderCreditNotePdf(tx, id, this.scope(req)));
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', 'inline; filename="credit-note.pdf"');
    return new StreamableFile(pdf);
  }
  @Get('sales/returns/:id') @RequirePermission('sales.view') oneReturn(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getSalesReturn(tx, id, this.scope(req)));
  }

  // ---- held carts (UC-121) ---------------------------------------------------------------------------------------------------------------------
  @Post('sales/held') @RequirePermission('sales.pos.use') hold(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'sales.held.create', (tx) => holdCart(tx, body, this.scope(req)));
  }
  @Get('sales/held') @RequirePermission('sales.pos.use') held(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branchId?: string }>(q, ['branchId']);
    return this.read(req, async (tx) => ({ items: await listHeldCarts(tx, f.branchId, this.scope(req)) }));
  }
  @Get('sales/held/:id') @RequirePermission('sales.pos.use') resume(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => resumeHeldCart(tx, id, this.access(req), this.deps, this.scope(req)));
  }
  @Delete('sales/held/:id') @HttpCode(204) @RequirePermission('sales.pos.use') async dropHeld(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    await this.write(req, res, 'sales.held.delete', async (tx) => {
      await deleteHeldCart(tx, id);
      return null;
    });
  }

  // ---- shifts and day-end (UC-131 / UC-132) ---------------------------------------------------------------------------------------------------
  @Get('pos/shifts') @RequirePermission('pos.shift') shifts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branchId?: string; status?: string; mine?: string }>(q, ['branchId', 'status', 'mine']);
    return this.read(req, async (tx) => ({
      items: await listShifts(tx, {
        ...(f.branchId ? { branchId: f.branchId } : {}),
        ...(f.status ? { status: f.status } : {}),
        mine: f.mine === 'true' || !this.has(req, 'pos.dayend'),
        scope: this.scope(req),
      }),
    }));
  }
  @Post('pos/shifts/open') @HttpCode(201) @RequirePermission('pos.shift') open(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'pos.shift.open', (tx) => openShift(tx, body, this.scope(req)));
  }
  @Get('pos/shifts/:id') @RequirePermission('pos.shift') shift(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getShift(tx, id, this.scope(req)));
  }
  @Post('pos/shifts/:id/close') @HttpCode(200) @RequirePermission('pos.shift') close(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'pos.shift.close', (tx) => closeShift(tx, id, body, { isManager: this.has(req, 'pos.dayend') }, this.scope(req)));
  }
  @Post('pos/shifts/:id/cash-movements') @HttpCode(201) @RequirePermission('pos.shift') cash(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'pos.cash.movement', (tx) => addCashMovement(tx, id, body, this.scope(req)));
  }
  @Get('pos/day-end') @RequirePermission('pos.dayend') dayEnds(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branchId?: string; businessDate?: string }>(q, ['branchId', 'businessDate']);
    return this.read(req, async (tx) =>
      f.branchId && f.businessDate
        ? { preview: await dayEndSummary(tx, f.branchId, f.businessDate, this.scope(req)) }
        : { items: await listDayEnds(tx, f.branchId, this.scope(req)) },
    );
  }
  @Post('pos/day-end') @HttpCode(201) @RequirePermission('pos.dayend') dayEnd(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'pos.dayend', (tx) => closeDay(tx, body, this.scope(req)));
  }

  // automatic day-end: a closing time, a reminder window and a postpone per branch (the timer closes the day, see scheduler.ts)
  @Get('pos/day-end-schedules') @RequirePermission('pos.dayend') dayEndSchedules(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listDayEndSchedules(tx, this.scope(req)) }));
  }
  @Put('pos/day-end-schedules/:branchId') @RequirePermission('pos.dayend') putDayEndSchedule(
    @Req() req: AuthedRequest,
    @Param('branchId') branchId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'pos.dayend.schedule', (tx) => setDayEndSchedule(tx, branchId, body, this.scope(req)));
  }
  @Post('pos/day-end-schedules/:branchId/postpone') @HttpCode(200) @RequirePermission('pos.dayend') postponeDayEndRoute(
    @Req() req: AuthedRequest,
    @Param('branchId') branchId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'pos.dayend.postpone', (tx) => postponeDayEnd(tx, branchId, body, this.scope(req)));
  }

  // ---- reports (UC-139) --------------------------------------------------------------------------------------------------------------------------
  @Get('reports/sales-register') @RequirePermission('reports.sales') async register(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<{ from?: string; to?: string; branchId?: string; customerId?: string; cashierId?: string; status?: string; format?: string }>(q, [
      'from',
      'to',
      'branchId',
      'customerId',
      'cashierId',
      'status',
      'format',
    ]);
    const { format, ...rest } = f;
    const r = await this.read(req, (tx) => salesRegister(tx, { ...rest, scope: this.scope(req) }));
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="sales-register.csv"');
      return registerCsv(r.rows);
    }
    return r;
  }
  @Get('reports/hsn-summary') @RequirePermission('reports.sales') hsn(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    if (!f.from || !f.to)
      throw new DomainError('VALIDATION_FAILED', 'from and to are required', { errors: [{ field: 'from', message: 'from and to are required' }] });
    const range = { from: f.from, to: f.to };
    return this.read(req, (tx) => hsnSummary(tx, { ...range, scope: this.scope(req) }));
  }
}
