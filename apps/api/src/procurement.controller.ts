// Franchise-scope Procurement & Suppliers API (M06). Thin adapters over #procurement: the tenant comes ONLY from the verified token, every route declares a permission, every mutation
// requires an Idempotency-Key and runs in one tenant transaction, and a branch-restricted user only sees and changes their branches (cross-branch answers 404).
import { Body, Controller, StreamableFile, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { toRequestContext } from '#auth';
import { assertNoRestrictedIngredient, authorisationWarnings, tdsDueForBills } from '#compliance';
import { XLSX_MIME, toCsv, toXlsx } from '#reporting';
import type { Pool } from '#db';
import {
  createSupplierAdjustment,
  getSupplierAdjustment,
  listSupplierAdjustments,
  leadTimeHistory,
  supplierPerformance,
  approveRequisition,
  cancelRequisition,
  createRequisition,
  getRequisition,
  listRequisitions,
  markRequisitionConverted,
  rejectRequisition,
  submitRequisition,
  addBank,
  addContact,
  allocateAdvance,
  approvalInbox,
  approveGrnException,
  approveOrder,
  cancelGrn,
  cancelOrder,
  closeOrder,
  createBill,
  createGrn,
  createOrder,
  createPayment,
  createReturn,
  createReturnDraft,
  discardReturnDraft,
  getReturnDraft,
  listReturnDrafts,
  postReturnDraft,
  createSupplier,
  directPurchase,
  discardBill,
  getBill,
  getGrn,
  getOrder,
  getPayment,
  getReturn,
  getSettings,
  getSupplier,
  listBanks,
  listBills,
  listContacts,
  listGrns,
  listOrders,
  listPayments,
  listReturns,
  acknowledgeReturn,
  claimsAgeing,
  disputeReturn,
  getClaim,
  linkReplacement,
  listClaims,
  raiseClaim,
  raiseClaimsForReceipt,
  receiptDiscrepancies,
  renderDebitNoteHtml,
  renderRejectionNoteHtml,
  resolveClaim,
  returnLifecycle,
  sendClaim,
  settleReturn,
  writeOffClaim,
  listSuppliers,
  overrideVariance,
  payablesAging,
  grniReport,
  pendingLines,
  postBill,
  priceHistory,
  purchaseRegister,
  receiveGrn,
  registerCsv,
  agingTable,
  ledgerTable,
  registerTable,
  orderPrintHtml,
  rejectOrder,
  removeContact,
  retireBank,
  reverseGrn,
  reviseOrder,
  sendOrder,
  setSupplierStatus,
  submitOrder,
  supplierLedger,
  updateOrder,
  updateSettings,
  updateSupplier,
  verifyBank,
  applyLandedCost,
  cancelLandedCost,
  createLandedCost,
  createScheme,
  getLandedCost,
  getScheme,
  getSchemeClaim,
  listLandedCosts,
  listSchemeClaims,
  listSchemes,
  raiseSchemeClaim,
  rejectSchemeClaim,
  schemeFreeQtyFor,
  setSchemeStatus,
  settleSchemeClaim,
  awardRfq,
  openLowStockRequisition,
  cancelRfq,
  closeRfq,
  compareRfq,
  createRfq,
  getRfq,
  listRfqs,
  recordQuote,
  sendRfq,
} from '#procurement';
import type { Access, ProcurementDeps } from '#procurement';
import { lowStockRequisitionDraft } from '#inventory';
import { parseExpectedVersion } from '#platform';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { readIdempotencyKey, runIdempotent } from './idempotency.ts';
import { PG_POOL, PROCUREMENT_DEPS } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const pathOf = (req: AuthedRequest): string => req.url.split('?')[0] ?? req.url;
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
type TxOf = Parameters<Parameters<typeof withTenant>[2]>[0];

/** The products and the date a purchase document names, read defensively: validation of the body itself is the module's job. */
function purchaseFacts(body: unknown): { skuIds: string[]; onDate: string } {
  const b = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const lines = Array.isArray(b.lines) ? (b.lines as unknown[]) : [];
  const skuIds = lines
    .map((l) => (typeof l === 'object' && l !== null ? (l as Record<string, unknown>).skuId : undefined))
    .filter((v): v is string => typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v));
  const d = [b.orderDate, b.receiptDate, b.grnDate, b.date].find((v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) as string | undefined;
  return { skuIds, onDate: d ?? new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10) };
}

@Controller('procurement')
export class ProcurementController {
  private readonly pool: Pool;
  private readonly deps: ProcurementDeps;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(PROCUREMENT_DEPS) deps: ProcurementDeps) {
    this.pool = pool;
    this.deps = deps;
  }
  private ctx(req: AuthedRequest): RequestContext {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }
  private access(req: AuthedRequest): Access {
    const p = req.subject!.permissions;
    const has = (c: string): boolean => (p ? p.includes(c) : false);
    return { canSeeBank: has('purchase.supplier.bank.view'), canApproveUnlimited: has('purchase.order.approve.unlimited') };
  }
  /** Branches the caller is restricted to (empty = all). */
  private scope(req: AuthedRequest): readonly string[] {
    return req.subject!.branchScope;
  }
  private read<T>(req: AuthedRequest, fn: (tx: TxOf) => Promise<T>): Promise<T> {
    return withTenant(this.pool, this.ctx(req), fn);
  }
  private async write<T>(req: AuthedRequest, res: Res, scope: string, work: (tx: TxOf) => Promise<T>, extra?: unknown): Promise<T> {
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
  private version(req: AuthedRequest, body: Record<string, unknown>): number {
    const h = req.headers['if-match'];
    return parseExpectedVersion(Array.isArray(h) ? h[0] : (h ?? body.expectedVersion));
  }
  /** Optional optimistic lock: If-Match / expectedVersion when the client sends one. */
  private optVersion(req: AuthedRequest, body: Record<string, unknown>): number | undefined {
    const h = req.headers['if-match'];
    const raw = Array.isArray(h) ? h[0] : (h ?? body.expectedVersion);
    return raw === undefined ? undefined : parseExpectedVersion(raw);
  }
  /** Query strings are text: turn `limit` into a number and keep the other filters as they are. */
  private lst<T extends { limit?: string }>(f: T): Omit<T, 'limit'> & { limit?: number } {
    const { limit, ...rest } = f;
    return { ...rest, ...(limit ? { limit: Number(limit) } : {}) };
  }
  private clean(b: Record<string, unknown>): Record<string, unknown> {
    const { expectedVersion: _v, ...rest } = b;
    return rest;
  }

  // ---- settings --------------------------------------------------------------------------------------------------------------------------
  @Get('settings') @RequirePermission('purchase.view') settings(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getSettings(tx));
  }
  @Patch('settings') @RequirePermission('purchase.settings.manage') patchSettings(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'procurement.settings.update', (tx) => updateSettings(tx, this.clean(b), v), { v });
  }

  // ---- UC-091 / UC-092 suppliers ---------------------------------------------------------------------------------------------------------
  @Get('suppliers') @RequirePermission('purchase.view') suppliers(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ q?: string; status?: string; limit?: string }>(q, ['q', 'status', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listSuppliers(tx, { ...(f.q ? { q: f.q } : {}), ...(f.status ? { status: f.status } : {}), ...(f.limit ? { limit: Number(f.limit) } : {}) }),
    }));
  }
  @Post('suppliers') @RequirePermission('purchase.supplier.manage') postSupplier(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'procurement.supplier.create', (tx) => createSupplier(tx, body));
  }
  @Get('suppliers/:id') @RequirePermission('purchase.view') supplier(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getSupplier(tx, id));
  }
  @Patch('suppliers/:id') @RequirePermission('purchase.supplier.manage') patchSupplier(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'procurement.supplier.update', (tx) => updateSupplier(tx, id, this.clean(b), v), { v });
  }
  @Post('suppliers/:id/status') @HttpCode(200) @RequirePermission('purchase.supplier.manage') supplierStatus(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.supplier.status', (tx) => setSupplierStatus(tx, id, body));
  }
  @Get('suppliers/:id/contacts') @RequirePermission('purchase.view') contacts(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listContacts(tx, id) }));
  }
  @Post('suppliers/:id/contacts') @RequirePermission('purchase.supplier.manage') postContact(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'procurement.supplier.contact', (tx) => addContact(tx, id, body));
  }
  @Delete('suppliers/:id/contacts/:cid') @HttpCode(204) @RequirePermission('purchase.supplier.manage') async delContact(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('cid') cid: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    await this.write(req, res, 'procurement.supplier.contact.remove', async (tx) => {
      await removeContact(tx, id, cid);
      return null;
    });
  }
  @Get('suppliers/:id/banks') @RequirePermission('purchase.view') banks(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listBanks(tx, id, this.access(req)) }));
  }
  @Post('suppliers/:id/banks') @RequirePermission('purchase.supplier.bank.manage') postBank(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'procurement.supplier.bank.add', (tx) => addBank(tx, id, body, this.access(req)));
  }
  @Post('suppliers/:id/banks/:bid/verify') @HttpCode(200) @RequirePermission('purchase.supplier.bank.verify') verifyBankRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('bid') bid: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.supplier.bank.verify', (tx) => verifyBank(tx, id, bid, this.access(req)));
  }
  @Post('suppliers/:id/banks/:bid/retire') @HttpCode(200) @RequirePermission('purchase.supplier.bank.manage') retireBankRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('bid') bid: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.supplier.bank.retire', (tx) => retireBank(tx, id, bid, this.access(req)));
  }
  @Get('suppliers/:id/ledger') @RequirePermission('purchase.supplier.ledger.view') ledger(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<{ from?: string; to?: string; format?: string }>(q, ['from', 'to', 'format']);
    const { format, ...rest } = f;
    return this.read(req, async (tx) => {
      const r = await supplierLedger(tx, id, rest);
      return format === 'xlsx' || format === 'csv' ? this.table(res, ledgerTable(r), format) : r;
    });
  }

  // ---- UC-095..097, UC-099 purchase orders -----------------------------------------------------------------------------------------------
  /** UC-097 printable order (HTML the browser prints or saves as PDF). */
  @Get('purchase-orders/:id/print') @RequirePermission('purchase.view') async printOrder(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    const html = await this.read(req, (tx) => orderPrintHtml(tx, id, this.scope(req)));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return html;
  }
  @Get('purchase-orders') @RequirePermission('purchase.view') orders(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; supplierId?: string; branchId?: string; q?: string; from?: string; to?: string; limit?: string }>(q, [
      'status',
      'supplierId',
      'branchId',
      'q',
      'from',
      'to',
      'limit',
    ]);
    return this.read(req, async (tx) => ({ items: await listOrders(tx, { ...this.lst(f), scope: this.scope(req) }) }));
  }
  @Get('purchase-orders/approvals') @RequirePermission('purchase.order.approve') approvals(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await approvalInbox(tx, this.scope(req)) }));
  }
  @Post('purchase-orders') @RequirePermission('purchase.order.create') postOrder(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'procurement.order.create', async (tx) => {
      // UC-211 / UC-317: a restricted ingredient blocks the purchase; a missing dealer authorisation is a warning on the order
      const { skuIds, onDate } = purchaseFacts(body);
      await assertNoRestrictedIngredient(tx, skuIds, onDate);
      const warnings = await authorisationWarnings(tx, skuIds, onDate);
      const order = await createOrder(tx, body, this.scope(req));
      return warnings.length ? { ...order, complianceWarnings: warnings } : order;
    });
  }
  @Get('purchase-orders/:id') @RequirePermission('purchase.view') order(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getOrder(tx, id, this.scope(req)));
  }
  @Patch('purchase-orders/:id') @RequirePermission('purchase.order.create') patchOrder(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.optVersion(req, b);
    return this.write(req, res, 'procurement.order.update', (tx) => updateOrder(tx, id, this.clean(b), v, this.scope(req)), { v });
  }
  @Post('purchase-orders/:id/submit') @HttpCode(200) @RequirePermission('purchase.order.create') submit(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const v = this.optVersion(req, obj(body));
    return this.write(req, res, 'procurement.order.submit', (tx) => submitOrder(tx, this.deps, id, v, this.scope(req)), { v });
  }
  @Post('purchase-orders/:id/approve') @HttpCode(200) @RequirePermission('purchase.order.approve') approve(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const v = this.optVersion(req, obj(body));
    return this.write(
      req,
      res,
      'procurement.order.approve',
      (tx) => approveOrder(tx, this.deps, this.access(req), id, this.clean(obj(body)), v, this.scope(req)),
      { v },
    );
  }
  // ---- UC-109 supplier rating, UC-301 lead-time history --------------------------------------------------------------------------------
  @Get('suppliers-performance') @RequirePermission('purchase.supplier.ledger.view') performance(
    @Req() req: AuthedRequest,
    @Query() q: { from?: string; to?: string; supplierId?: string },
  ) {
    return this.read(req, (tx) =>
      supplierPerformance(tx, { from: q.from ?? '', to: q.to ?? '', ...(q.supplierId ? { supplierId: q.supplierId } : {}), scope: this.scope(req) }),
    );
  }
  @Get('suppliers/:id/lead-times') @RequirePermission('purchase.supplier.ledger.view') leadTimes(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: { from?: string; to?: string },
  ) {
    return this.read(req, (tx) => leadTimeHistory(tx, id, { ...(q.from ? { from: q.from } : {}), ...(q.to ? { to: q.to } : {}), scope: this.scope(req) }));
  }

  // ---- UC-093 / 094 purchase requisitions -------------------------------------------------------------------------------------------------
  @Get('requisitions') @RequirePermission('purchase.view') requisitions(@Req() req: AuthedRequest, @Query('status') status?: string) {
    return this.read(req, async (tx) => ({ items: await listRequisitions(tx, { status, scope: this.scope(req) }) }));
  }
  @Get('requisitions/:id') @RequirePermission('purchase.view') requisition(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getRequisition(tx, id, this.scope(req)));
  }
  @Post('requisitions') @RequirePermission('purchase.order.create') requisitionCreate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.requisition.create', (tx) => createRequisition(tx, body, this.scope(req)));
  }
  /** UC-076 one-click "Create PO" from a low-stock alert: a draft requisition for the quantity the reorder rule calls for. One is open per product and branch at a time. */
  @Post('requisitions/from-alert/:alertId') @RequirePermission('purchase.order.create') requisitionFromAlert(
    @Req() req: AuthedRequest,
    @Param('alertId') alertId: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.requisition.from_alert', async (tx) => {
      const d = await lowStockRequisitionDraft(tx, { canSeeValue: false, scope: this.scope(req) }, alertId);
      const open = await openLowStockRequisition(tx, d.skuId, d.branchId);
      if (open) throw new DomainError('DUPLICATE', `requisition ${open.number} for this product is already open`, { requisitionId: open.id });
      return createRequisition(
        tx,
        { branchId: d.branchId, source: 'LOW_STOCK', reason: `Low stock alert: ${d.basis}`, lines: [{ skuId: d.skuId, qty: d.qty }] },
        this.scope(req),
      );
    });
  }
  @Post('requisitions/:id/submit') @HttpCode(200) @RequirePermission('purchase.order.create') requisitionSubmit(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.requisition.submit', (tx) => submitRequisition(tx, id, this.scope(req)));
  }
  @Post('requisitions/:id/approve') @HttpCode(200) @RequirePermission('purchase.order.approve') requisitionApprove(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.requisition.approve', (tx) => approveRequisition(tx, id, this.scope(req)));
  }
  @Post('requisitions/:id/reject') @HttpCode(200) @RequirePermission('purchase.order.approve') requisitionReject(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.requisition.reject', (tx) => rejectRequisition(tx, id, obj(body).note, this.scope(req)));
  }
  @Post('requisitions/:id/cancel') @HttpCode(200) @RequirePermission('purchase.order.create') requisitionCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.requisition.cancel', (tx) => cancelRequisition(tx, id, this.scope(req)));
  }
  // ---- UC-G04 / G05 supplier quotation request, comparison and award ------------------------------------------------------------------
  @Get('rfqs') @RequirePermission('purchase.view') rfqs(@Req() req: AuthedRequest, @Query('status') status?: string) {
    return this.read(req, async (tx) => ({ items: await listRfqs(tx, { status, scope: this.scope(req) }) }));
  }
  @Get('rfqs/:id') @RequirePermission('purchase.view') rfq(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getRfq(tx, id, this.scope(req)));
  }
  @Get('rfqs/:id/comparison') @RequirePermission('purchase.view') rfqComparison(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => compareRfq(tx, id, this.scope(req)));
  }
  @Post('rfqs') @RequirePermission('purchase.order.create') rfqCreate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'procurement.rfq.create', (tx) => createRfq(tx, body, this.scope(req)));
  }
  @Post('rfqs/:id/send') @HttpCode(200) @RequirePermission('purchase.order.create') rfqSend(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.rfq.send', (tx) => sendRfq(tx, id, this.scope(req)));
  }
  @Post('rfqs/:id/quotes') @HttpCode(200) @RequirePermission('purchase.order.create') rfqQuote(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.rfq.quote', (tx) => recordQuote(tx, id, body, this.scope(req)));
  }
  @Post('rfqs/:id/close') @HttpCode(200) @RequirePermission('purchase.order.create') rfqClose(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.rfq.close', (tx) => closeRfq(tx, id, this.scope(req)));
  }
  @Post('rfqs/:id/award') @HttpCode(200) @RequirePermission('purchase.order.approve') rfqAward(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.rfq.award', (tx) => awardRfq(tx, id, body, this.scope(req)));
  }
  @Post('rfqs/:id/cancel') @HttpCode(200) @RequirePermission('purchase.order.create') rfqCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.rfq.cancel', (tx) => cancelRfq(tx, id, this.scope(req)));
  }
  @Post('requisitions/:id/convert') @HttpCode(200) @RequirePermission('purchase.order.create') requisitionConvert(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.requisition.convert', (tx) =>
      markRequisitionConverted(tx, id, String(obj(body).purchaseOrderId ?? ''), this.scope(req)),
    );
  }

  @Post('purchase-orders/:id/reject') @HttpCode(200) @RequirePermission('purchase.order.approve') reject(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const v = this.optVersion(req, obj(body));
    return this.write(req, res, 'procurement.order.reject', (tx) => rejectOrder(tx, id, this.clean(obj(body)), v, this.scope(req)), { v });
  }
  @Post('purchase-orders/:id/send') @HttpCode(200) @RequirePermission('purchase.order.send') send(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.order.send', (tx) => sendOrder(tx, id, body, this.scope(req)));
  }
  @Post('purchase-orders/:id/cancel') @HttpCode(200) @RequirePermission('purchase.order.create') cancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const v = this.optVersion(req, obj(body));
    return this.write(req, res, 'procurement.order.cancel', (tx) => cancelOrder(tx, id, this.clean(obj(body)), v, this.scope(req)), { v });
  }
  @Post('purchase-orders/:id/close') @HttpCode(200) @RequirePermission('purchase.order.create') close(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const v = this.optVersion(req, obj(body));
    return this.write(req, res, 'procurement.order.close', (tx) => closeOrder(tx, id, this.clean(obj(body)), v, this.scope(req)), { v });
  }
  @Post('purchase-orders/:id/revise') @RequirePermission('purchase.order.create') revise(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'procurement.order.revise', (tx) => reviseOrder(tx, id, this.scope(req)));
  }

  // ---- UC-098..100 goods receipts -----------------------------------------------------------------------------------------------------
  @Get('goods-receipts') @RequirePermission('purchase.view') grns(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; supplierId?: string; poId?: string; branchId?: string; limit?: string }>(q, [
      'status',
      'supplierId',
      'poId',
      'branchId',
      'limit',
    ]);
    return this.read(req, async (tx) => ({ items: await listGrns(tx, { ...this.lst(f), scope: this.scope(req) }) }));
  }
  @Post('goods-receipts') @RequirePermission('purchase.grn.create') postGrn(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'procurement.grn.create', async (tx) => {
      const { skuIds, onDate } = purchaseFacts(body);
      await assertNoRestrictedIngredient(tx, skuIds, onDate);
      return createGrn(tx, body, this.scope(req));
    });
  }
  @Get('goods-receipts/:id') @RequirePermission('purchase.view') grn(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getGrn(tx, id, this.scope(req)));
  }
  @Post('goods-receipts/:id/receive') @HttpCode(200) @RequirePermission('purchase.grn.create') receive(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.grn.receive', (tx) => receiveGrn(tx, id, this.scope(req)));
  }
  @Post('goods-receipts/:id/cancel') @HttpCode(200) @RequirePermission('purchase.grn.create') cancelGrnRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.grn.cancel', (tx) => cancelGrn(tx, id, this.scope(req)));
  }
  @Post('goods-receipts/:id/approve-exception') @HttpCode(200) @RequirePermission('purchase.grn.approve_exception') grnException(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.grn.exception', (tx) => approveGrnException(tx, id, body, this.scope(req)));
  }
  @Post('goods-receipts/:id/reverse') @HttpCode(200) @RequirePermission('purchase.grn.reverse') reverseRoute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.grn.reverse', (tx) => reverseGrn(tx, id, body, this.scope(req)));
  }

  // ---- UC-101 / UC-102 purchase bills -------------------------------------------------------------------------------------------------
  @Get('purchase-bills') @RequirePermission('purchase.view') bills(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{
      supplierId?: string;
      status?: string;
      matchStatus?: string;
      open?: string;
      from?: string;
      to?: string;
      branchId?: string;
      limit?: string;
    }>(q, ['supplierId', 'status', 'matchStatus', 'open', 'from', 'to', 'branchId', 'limit']);
    const { open, limit, ...rest } = f;
    return this.read(req, async (tx) => ({
      items: await listBills(tx, { ...rest, ...(open === 'true' ? { open: true } : {}), ...(limit ? { limit: Number(limit) } : {}), scope: this.scope(req) }),
    }));
  }
  // ---- UC-356 supplier credit / debit adjustments --------------------------------------------------------------------------------------------------------
  @Get('supplier-adjustments') @RequirePermission('purchase.supplier.ledger.view') supplierAdjustments(@Req() req: AuthedRequest, @Query() q: unknown) {
    const supplierId = typeof (q as { supplierId?: unknown })?.supplierId === 'string' ? (q as { supplierId: string }).supplierId : undefined;
    return this.read(req, (tx) => listSupplierAdjustments(tx, { ...(supplierId ? { supplierId } : {}), scope: this.scope(req) }));
  }
  @Get('supplier-adjustments/:id') @RequirePermission('purchase.supplier.ledger.view') supplierAdjustment(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getSupplierAdjustment(tx, id, this.scope(req)));
  }
  @Post('supplier-adjustments') @RequirePermission('purchase.supplier.adjustment') postSupplierAdjustment(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    // the Idempotency-Key header is the key the domain stores; a client cannot choose another in the body
    const { idempotencyKey: _ignored, ...rest } = typeof body === 'object' && body !== null && !Array.isArray(body) ? (body as Record<string, unknown>) : {};
    const key = readIdempotencyKey(req.headers);
    return this.write(req, res, 'procurement.adjustment.create', (tx) => createSupplierAdjustment(tx, { ...rest, idempotencyKey: key }, this.scope(req)));
  }
  @Post('purchase-bills') @RequirePermission('purchase.bill.create') postBillRoute(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'procurement.bill.create', (tx) => createBill(tx, body, this.scope(req)));
  }
  @Post('purchase-bills/direct') @RequirePermission('purchase.bill.direct') direct(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'procurement.bill.direct', (tx) => directPurchase(tx, body, this.scope(req)));
  }
  @Get('purchase-bills/:id') @RequirePermission('purchase.view') bill(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getBill(tx, id, this.scope(req)));
  }
  @Post('purchase-bills/:id/post') @HttpCode(200) @RequirePermission('purchase.bill.create') postBillNow(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.bill.post', (tx) => postBill(tx, id, this.scope(req)));
  }
  @Post('purchase-bills/:id/override') @HttpCode(200) @RequirePermission('purchase.bill.override') override(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.bill.override', (tx) => overrideVariance(tx, id, body, this.scope(req)));
  }
  @Delete('purchase-bills/:id') @HttpCode(204) @RequirePermission('purchase.bill.create') async discard(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    await this.write(req, res, 'procurement.bill.discard', async (tx) => {
      await discardBill(tx, id, this.scope(req));
      return null;
    });
  }

  // ---- UC-100 / UC-296 / UC-311 receipt discrepancies and supplier claims; UC-103 / UC-298 debit-note lifecycle -----------------------------------------
  @Get('goods-receipts/:id/discrepancies') @RequirePermission('purchase.view') discrepancies(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => receiptDiscrepancies(tx, id, this.scope(req)));
  }
  @Get('goods-receipts/:id/rejection-note') @RequirePermission('purchase.view') async rejectionNote(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    const html = await this.read(req, (tx) => renderRejectionNoteHtml(tx, id, this.scope(req)));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return html;
  }
  @Post('goods-receipts/:id/claims') @HttpCode(201) @RequirePermission('purchase.grn.create') claimsFromReceipt(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.claim.raise_all', (tx) => raiseClaimsForReceipt(tx, id, this.scope(req)));
  }
  @Get('supplier-claims') @RequirePermission('purchase.view') claims(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; supplierId?: string; kind?: string; grnId?: string; limit?: string }>(q, [
      'status',
      'supplierId',
      'kind',
      'grnId',
      'limit',
    ]);
    return this.read(req, async (tx) => ({ items: await listClaims(tx, { ...this.lst(f), scope: this.scope(req) }) }));
  }
  @Get('supplier-claims/ageing') @RequirePermission('purchase.view') claimAge(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => claimsAgeing(tx, this.scope(req)));
  }
  @Get('supplier-claims/:id') @RequirePermission('purchase.view') claim(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getClaim(tx, id, this.scope(req)));
  }
  @Post('supplier-claims') @HttpCode(201) @RequirePermission('purchase.grn.create') newClaim(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.claim.raise', (tx) => raiseClaim(tx, body, this.scope(req)));
  }
  @Post('supplier-claims/:id/send') @HttpCode(200) @RequirePermission('purchase.grn.create') claimSend(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.claim.send', (tx) => sendClaim(tx, id, this.scope(req)));
  }
  @Post('supplier-claims/:id/resolve') @HttpCode(200) @RequirePermission('purchase.grn.create') claimResolve(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.claim.resolve', (tx) => resolveClaim(tx, id, body, this.scope(req)));
  }
  @Post('supplier-claims/:id/write-off') @HttpCode(200) @RequirePermission('purchase.grn.reverse') claimWriteOff(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.claim.writeoff', (tx) => writeOffClaim(tx, id, body, this.scope(req)));
  }
  @Get('purchase-returns/:id/lifecycle') @RequirePermission('purchase.view') retLifecycle(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => returnLifecycle(tx, id, this.scope(req)));
  }
  @Get('purchase-returns/:id/print') @RequirePermission('purchase.view') async retPrint(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    const html = await this.read(req, (tx) => renderDebitNoteHtml(tx, id, this.scope(req)));
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return html;
  }
  @Post('purchase-returns/:id/acknowledge') @HttpCode(200) @RequirePermission('purchase.return.create') retAck(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.return.acknowledge', (tx) => acknowledgeReturn(tx, id, body, this.scope(req)));
  }
  @Post('purchase-returns/:id/dispute') @HttpCode(200) @RequirePermission('purchase.return.create') retDispute(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.return.dispute', (tx) => disputeReturn(tx, id, body, this.scope(req)));
  }
  @Post('purchase-returns/:id/settle') @HttpCode(200) @RequirePermission('purchase.return.create') retSettle(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.return.settle', (tx) => settleReturn(tx, id, body, this.scope(req)));
  }
  @Post('purchase-returns/:id/replacements') @HttpCode(200) @RequirePermission('purchase.return.create') retReplacement(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.return.replacement', (tx) => linkReplacement(tx, id, body, this.scope(req)));
  }

  // ---- UC-103 returns -----------------------------------------------------------------------------------------------------------------
  @Get('purchase-returns') @RequirePermission('purchase.view') returns(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ supplierId?: string; billId?: string; limit?: string }>(q, ['supplierId', 'billId', 'limit']);
    return this.read(req, async (tx) => ({ items: await listReturns(tx, { ...this.lst(f), scope: this.scope(req) }) }));
  }
  @Post('purchase-returns') @RequirePermission('purchase.return.create') postReturn(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'procurement.return.create', (tx) => createReturn(tx, body, this.scope(req)));
  }
  @Get('purchase-returns/:id') @RequirePermission('purchase.view') ret(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getReturn(tx, id, this.scope(req)));
  }

  // ---- UC-263 / UC-269 purchase return DRAFTS: nothing moves until a person posts the draft ------------------------------------------------
  @Get('purchase-return-drafts') @RequirePermission('purchase.view') returnDrafts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; supplierId?: string; billId?: string; limit?: string }>(q, ['status', 'supplierId', 'billId', 'limit']);
    return this.read(req, async (tx) => ({ items: await listReturnDrafts(tx, { ...this.lst(f), scope: this.scope(req) }) }));
  }
  @Post('purchase-return-drafts') @RequirePermission('purchase.return.create') postReturnDraftNew(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'procurement.return_draft.create', (tx) => createReturnDraft(tx, body, this.scope(req)));
  }
  @Get('purchase-return-drafts/:id') @RequirePermission('purchase.view') returnDraft(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getReturnDraft(tx, id, this.scope(req)));
  }
  @Post('purchase-return-drafts/:id/post') @HttpCode(200) @RequirePermission('purchase.return.create') returnDraftPost(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.return_draft.post', (tx) => postReturnDraft(tx, id, body, this.scope(req)));
  }
  @Post('purchase-return-drafts/:id/discard') @HttpCode(200) @RequirePermission('purchase.return.create') returnDraftDiscard(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.return_draft.discard', (tx) => discardReturnDraft(tx, id, body, this.scope(req)));
  }

  // ---- UC-104 payments ----------------------------------------------------------------------------------------------------------------
  @Get('supplier-payments') @RequirePermission('purchase.view') payments(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ supplierId?: string; limit?: string }>(q, ['supplierId', 'limit']);
    return this.read(req, async (tx) => ({ items: await listPayments(tx, { ...this.lst(f), scope: this.scope(req) }) }));
  }
  @Post('supplier-payments') @RequirePermission('purchase.payment.create') postPayment(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'procurement.payment.create', (tx) => createPayment(tx, body, this.scope(req), this.deps.tdsDue ?? tdsDueForBills));
  }
  @Get('supplier-payments/:id') @RequirePermission('purchase.view') payment(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getPayment(tx, id, this.scope(req)));
  }
  @Post('supplier-payments/:id/allocate') @HttpCode(200) @RequirePermission('purchase.payment.create') allocate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.payment.allocate', (tx) => allocateAdvance(tx, id, body, this.scope(req)));
  }

  // ---- reports (UC-099, UC-105, UC-108, UC-110) ------------------------------------------------------------------------------------------
  @Get('reports/payables-aging') @RequirePermission('purchase.supplier.ledger.view') aging(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<{ asOf?: string; supplierId?: string; format?: string }>(q, ['asOf', 'supplierId', 'format']);
    const { format, ...rest } = f;
    return this.read(req, async (tx) => {
      const r = await payablesAging(tx, { ...rest, scope: this.scope(req) });
      return format === 'xlsx' || format === 'csv' ? this.table(res, agingTable(r), format) : r;
    });
  }
  /** One table, two formats; XLSX comes from the M13 writer (no library). */
  private table(
    res: Res,
    t: { name: string; columns: { key: string; label: string }[]; rows: Record<string, string | number | null>[] },
    format: 'xlsx' | 'csv',
  ) {
    if (format === 'xlsx') {
      res.setHeader('Content-Type', XLSX_MIME);
      res.setHeader('Content-Disposition', `attachment; filename="${t.name}.xlsx"`);
      return new StreamableFile(toXlsx(t.columns, t.rows, t.name.replace(/-/g, ' ')));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${t.name}.csv"`);
    return toCsv(t.columns, t.rows);
  }
  /** UC-179 acceptance: the receipts no posted bill has released yet, compared with the GRNI accrual account. */
  @Get('reports/grni') @RequirePermission('reports.purchase') grni(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ asOf?: string; supplierId?: string }>(q, ['asOf', 'supplierId']);
    return this.read(req, (tx) => grniReport(tx, { ...f, scope: this.scope(req) }));
  }
  @Get('reports/pending-orders') @RequirePermission('purchase.view') pending(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ supplierId?: string }>(q, ['supplierId']);
    return this.read(req, async (tx) => ({ items: await pendingLines(tx, { ...f, scope: this.scope(req) }) }));
  }
  @Get('reports/purchase-register') @RequirePermission('reports.purchase') async register(
    @Req() req: AuthedRequest,
    @Query() q: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const f = singleValued<{ from?: string; to?: string; supplierId?: string; branchId?: string; format?: string }>(q, [
      'from',
      'to',
      'supplierId',
      'branchId',
      'format',
    ]);
    const { format, ...rest } = f;
    const r = await this.read(req, (tx) => purchaseRegister(tx, { ...rest, scope: this.scope(req) }));
    if (format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="purchase-register.csv"');
      return registerCsv(r);
    }
    if (format === 'xlsx') return this.table(res, registerTable(r), 'xlsx');
    return r;
  }
  @Get('products/:id/purchase-history') @RequirePermission('reports.purchase') history(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Query() q: unknown,
  ) {
    const f = singleValued<{ supplierId?: string; limit?: string }>(q, ['supplierId', 'limit']);
    return this.read(req, (tx) =>
      priceHistory(tx, id, { ...(f.supplierId ? { supplierId: f.supplierId } : {}), ...(f.limit ? { limit: Number(f.limit) } : {}), scope: this.scope(req) }),
    );
  }

  // ---- UC-106 supplier schemes and claims ---------------------------------------------------------------------------------------------------
  @Get('schemes') @RequirePermission('purchase.view') schemes(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ supplierId?: string; skuId?: string; status?: string; activeOn?: string }>(q, ['supplierId', 'skuId', 'status', 'activeOn']);
    return this.read(req, async (tx) => ({ items: await listSchemes(tx, f) }));
  }
  @Get('schemes/free-qty') @RequirePermission('purchase.view') schemeFreeQty(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ supplierId?: string; skuId?: string; qty?: string; onDate?: string }>(q, ['supplierId', 'skuId', 'qty', 'onDate']);
    return this.read(req, (tx) => schemeFreeQtyFor(tx, { supplierId: f.supplierId ?? '', skuId: f.skuId ?? '', qty: f.qty ?? '', onDate: f.onDate }));
  }
  @Get('schemes/claims') @RequirePermission('purchase.view') schemeClaims(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; supplierId?: string; schemeId?: string }>(q, ['status', 'supplierId', 'schemeId']);
    return this.read(req, async (tx) => ({ items: await listSchemeClaims(tx, f) }));
  }
  @Get('schemes/claims/:id') @RequirePermission('purchase.view') schemeClaim(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getSchemeClaim(tx, id));
  }
  @Post('schemes/claims/:id/settle') @HttpCode(200) @RequirePermission('purchase.order.create') schemeClaimSettle(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.scheme.claim.settle', (tx) => settleSchemeClaim(tx, id, body));
  }
  @Post('schemes/claims/:id/reject') @HttpCode(200) @RequirePermission('purchase.order.create') schemeClaimReject(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.scheme.claim.reject', (tx) => rejectSchemeClaim(tx, id, obj(body).note));
  }
  @Get('schemes/:id') @RequirePermission('purchase.view') scheme(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getScheme(tx, id));
  }
  @Post('schemes') @RequirePermission('purchase.order.create') schemeCreate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.scheme.create', (tx) => createScheme(tx, body));
  }
  @Post('schemes/:id/status') @HttpCode(200) @RequirePermission('purchase.order.create') schemeStatus(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.scheme.status', (tx) => setSchemeStatus(tx, id, obj(body).status));
  }
  @Post('schemes/:id/claims') @RequirePermission('purchase.order.create') schemeClaimRaise(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.scheme.claim', (tx) => raiseSchemeClaim(tx, id, body));
  }

  // ---- UC-107 / UC-305 landed cost ----------------------------------------------------------------------------------------------------------
  @Get('landed-costs') @RequirePermission('purchase.view') landedCosts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ grnId?: string; status?: string }>(q, ['grnId', 'status']);
    return this.read(req, async (tx) => ({ items: await listLandedCosts(tx, { ...f, scope: this.scope(req) }) }));
  }
  @Get('landed-costs/:id') @RequirePermission('purchase.view') landedCost(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getLandedCost(tx, id, this.scope(req)));
  }
  @Post('landed-costs') @RequirePermission('purchase.grn.create') landedCostCreate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.landed_cost.create', (tx) => createLandedCost(tx, body, this.scope(req)));
  }
  @Post('landed-costs/:id/apply') @HttpCode(200) @RequirePermission('purchase.order.approve') landedCostApply(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.landed_cost.apply', (tx) => applyLandedCost(tx, id, this.scope(req)));
  }
  @Post('landed-costs/:id/cancel') @HttpCode(200) @RequirePermission('purchase.grn.create') landedCostCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'procurement.landed_cost.cancel', (tx) => cancelLandedCost(tx, id, this.scope(req)));
  }
}
