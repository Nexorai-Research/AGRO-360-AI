// Franchise-scope Procurement & Suppliers API (M06). Thin adapters over #procurement: the tenant comes ONLY from the verified token, every route declares a permission, every mutation
// requires an Idempotency-Key and runs in one tenant transaction, and a branch-restricted user only sees and changes their branches (cross-branch answers 404).
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { toRequestContext } from '#auth';
import { assertNoRestrictedIngredient, authorisationWarnings } from '#compliance';
import type { Pool } from '#db';
import {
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
} from '#procurement';
import type { Access, ProcurementDeps } from '#procurement';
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
  ) {
    const f = singleValued<{ from?: string; to?: string }>(q, ['from', 'to']);
    return this.read(req, (tx) => supplierLedger(tx, id, f));
  }

  // ---- UC-095..097, UC-099 purchase orders -----------------------------------------------------------------------------------------------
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
    return this.write(req, res, 'procurement.payment.create', (tx) => createPayment(tx, body, this.scope(req)));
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
  @Get('reports/payables-aging') @RequirePermission('purchase.supplier.ledger.view') aging(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ asOf?: string; supplierId?: string }>(q, ['asOf', 'supplierId']);
    return this.read(req, (tx) => payablesAging(tx, { ...f, scope: this.scope(req) }));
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
}
