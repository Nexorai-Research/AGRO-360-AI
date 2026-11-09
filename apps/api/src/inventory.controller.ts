// Franchise-scope Inventory, Batch & Warehouse API (M05). Thin adapters over #inventory: the tenant comes ONLY from the verified token, every route declares a permission,
// every mutation requires an Idempotency-Key and runs in one tenant transaction. Cost and value need inventory.value.view; the user's branch scope filters in SQL.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import { getEffectiveLimit } from '#identity';
import {
  approveAdjustment,
  batchHistory,
  blockBatch,
  bulkReorderByCategory,
  cancelAdjustment,
  checkBalanceIntegrity,
  inventoryReconciliation,
  createAdjustment,
  createTransfer,
  decideExtension,
  deleteReorderRule,
  effectiveRule,
  getAdjustment,
  getOpeningStock,
  getTransfer,
  ledger,
  listAdjustments,
  listAlerts,
  listBatches,
  listExtensions,
  listOpeningStock,
  listReorderRules,
  listTransfers,
  moveToDamaged,
  postOpeningStock,
  productMovements,
  rejectAdjustment,
  requestExtension,
  runStockJobs,
  saveReorderRules,
  stockInquiry,
  submitAdjustment,
  suggestReorder,
  unblockBatch,
  valuation,
  writeOffStock,
} from '#inventory';
import type { StockAccess } from '#inventory';
import { RequirePermission, assertBranchAllowed, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { readIdempotencyKey, runIdempotent } from './idempotency.ts';
import { PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const pathOf = (req: AuthedRequest): string => req.url.split('?')[0] ?? req.url;
type TxOf = Parameters<Parameters<typeof withTenant>[2]>[0];
const num = (field: string, v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(n))
    throw new DomainError('VALIDATION_FAILED', `${field}: must be a whole number`, { errors: [{ field, message: 'must be a whole number' }] });
  return n;
};
const flag = (v: string | undefined): boolean | undefined => (v === undefined ? undefined : v === 'true' || v === '1');
const PAGE = ['limit', 'offset'] as const;

@Controller()
export class InventoryController {
  private readonly pool: Pool;
  constructor(@Inject(PG_POOL) pool: Pool) {
    this.pool = pool;
  }
  private ctx(req: AuthedRequest): RequestContext {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }
  private has(req: AuthedRequest, code: string): boolean {
    return req.subject!.permissions ? req.subject!.permissions.includes(code) : false;
  }
  private access(req: AuthedRequest): StockAccess {
    return { canSeeValue: this.has(req, 'inventory.value.view'), scope: req.subject!.branchScope };
  }
  private read<T>(req: AuthedRequest, fn: (tx: TxOf) => Promise<T>): Promise<T> {
    return withTenant(this.pool, this.ctx(req), fn);
  }
  private async write<T>(req: AuthedRequest, res: Res, scope: string, work: (tx: TxOf) => Promise<T>): Promise<T> {
    readIdempotencyKey(req.headers);
    const r = await runIdempotent(this.pool, this.ctx(req), { headers: req.headers, method: req.method, path: pathOf(req), body: req.body }, scope, work);
    if (r.replayed) res.setHeader('Idempotent-Replay', 'true');
    return r.result;
  }
  private branchParam(req: AuthedRequest, branchId: string | undefined): void {
    if (branchId !== undefined) assertBranchAllowed(req.subject!, branchId);
  }
  private async limitOf(tx: TxOf, req: AuthedRequest): Promise<string | null> {
    const id = tx.ctx.actorId;
    void req;
    return id ? getEffectiveLimit(tx, id, 'stock_adjustment_value') : null;
  }

  // ---- UC-068 stock inquiry, UC-067 ledger, UC-084 movement history ----------------------------------------------------------------------
  @Get('inventory/stock')
  @RequirePermission('inventory.view')
  stock(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{
      product?: string;
      q?: string;
      branch?: string;
      warehouse?: string;
      batch?: string;
      includeZero?: string;
      limit?: string;
      offset?: string;
    }>(q, ['product', 'q', 'branch', 'warehouse', 'batch', 'includeZero', ...PAGE]);
    this.branchParam(req, f.branch);
    return this.read(req, (tx) =>
      stockInquiry(tx, this.access(req), {
        skuId: f.product,
        q: f.q,
        branchId: f.branch,
        warehouseId: f.warehouse,
        batchId: f.batch,
        includeZero: flag(f.includeZero),
        limit: num('limit', f.limit),
        offset: num('offset', f.offset),
      }),
    );
  }
  @Get('inventory/ledger')
  @RequirePermission('inventory.view')
  ledgerList(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{
      product?: string;
      branch?: string;
      warehouse?: string;
      batch?: string;
      type?: string;
      from?: string;
      to?: string;
      limit?: string;
      offset?: string;
    }>(q, ['product', 'branch', 'warehouse', 'batch', 'type', 'from', 'to', ...PAGE]);
    this.branchParam(req, f.branch);
    return this.read(req, (tx) =>
      ledger(tx, this.access(req), {
        skuId: f.product,
        branchId: f.branch,
        warehouseId: f.warehouse,
        batchId: f.batch,
        type: f.type,
        from: f.from,
        to: f.to,
        limit: num('limit', f.limit),
        offset: num('offset', f.offset),
      }),
    );
  }
  @Get('inventory/products/:id/movements')
  @RequirePermission('inventory.view')
  movements(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ branch?: string; warehouse?: string; batch?: string; type?: string; from?: string; to?: string; limit?: string; offset?: string }>(
      q,
      ['branch', 'warehouse', 'batch', 'type', 'from', 'to', ...PAGE],
    );
    this.branchParam(req, f.branch);
    return this.read(req, (tx) =>
      productMovements(tx, this.access(req), id, {
        branchId: f.branch,
        warehouseId: f.warehouse,
        batchId: f.batch,
        type: f.type,
        from: f.from,
        to: f.to,
        limit: num('limit', f.limit),
        offset: num('offset', f.offset),
      }),
    );
  }

  // ---- UC-069 batches, UC-078 expiry --------------------------------------------------------------------------------------------------------
  @Get('inventory/batches')
  @RequirePermission('inventory.view')
  batches(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{
      product?: string;
      warehouse?: string;
      status?: string;
      expiringWithinDays?: string;
      expired?: string;
      withStockOnly?: string;
      limit?: string;
      offset?: string;
    }>(q, ['product', 'warehouse', 'status', 'expiringWithinDays', 'expired', 'withStockOnly', ...PAGE]);
    return this.read(req, (tx) =>
      listBatches(tx, this.access(req), {
        skuId: f.product,
        warehouseId: f.warehouse,
        status: f.status,
        expiringWithinDays: num('expiringWithinDays', f.expiringWithinDays),
        expired: flag(f.expired),
        withStockOnly: flag(f.withStockOnly),
        limit: num('limit', f.limit),
        offset: num('offset', f.offset),
      }),
    );
  }
  @Get('inventory/batches/:id/history')
  @RequirePermission('inventory.view')
  batchLog(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await batchHistory(tx, id) }));
  }
  @Post('inventory/batches/:id/block')
  @HttpCode(200)
  @RequirePermission('inventory.batch.manage')
  block(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'inventory.batch.block', (tx) => blockBatch(tx, id, body));
  }
  @Post('inventory/batches/:id/unblock')
  @HttpCode(200)
  @RequirePermission('inventory.batch.unblock')
  unblock(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'inventory.batch.unblock', (tx) => unblockBatch(tx, id, body));
  }
  @Post('inventory/batches/:id/extend')
  @RequirePermission('inventory.batch.manage')
  extend(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'inventory.batch.extend', (tx) => requestExtension(tx, id, body));
  }
  @Get('inventory/batch-extensions')
  @RequirePermission('inventory.view')
  extensions(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string }>(q, ['status']);
    return this.read(req, async (tx) => ({ items: await listExtensions(tx, f.status) }));
  }
  @Post('inventory/batch-extensions/:id/approve')
  @HttpCode(200)
  @RequirePermission('inventory.batch.extend.approve')
  approveExt(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'inventory.batch.extend.approve', (tx) => decideExtension(tx, id, 'APPROVED', body));
  }
  @Post('inventory/batch-extensions/:id/reject')
  @HttpCode(200)
  @RequirePermission('inventory.batch.extend.approve')
  rejectExt(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'inventory.batch.extend.reject', (tx) => decideExtension(tx, id, 'REJECTED', body));
  }

  // ---- UC-066 opening stock --------------------------------------------------------------------------------------------------------------
  @Get('inventory/opening')
  @RequirePermission('inventory.opening')
  openings(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listOpeningStock(tx, req.subject!.branchScope) }));
  }
  @Get('inventory/opening/:id')
  @RequirePermission('inventory.opening')
  opening(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getOpeningStock(tx, req.subject!.branchScope, id));
  }
  private postOpening(req: AuthedRequest, res: Res, body: unknown) {
    const dry = typeof body === 'object' && body !== null && (body as Record<string, unknown>).dryRun === true;
    res.status(dry ? 200 : 201);
    return this.write(req, res, 'inventory.opening.post', (tx) =>
      postOpeningStock(tx, { scope: req.subject!.branchScope, canPostLate: this.has(req, 'inventory.opening.late') }, body),
    );
  }
  @Post('inventory/opening')
  @RequirePermission('inventory.opening')
  openingPost(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.postOpening(req, res, body);
  }
  /** Import: the same contract, with products named by `skuCode` (a file the UI parsed). Send `dryRun: true` to validate the whole file without posting. */
  @Post('inventory/opening/import')
  @RequirePermission('inventory.opening')
  openingImport(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.postOpening(req, res, body);
  }

  // ---- UC-070 adjustments ------------------------------------------------------------------------------------------------------------------
  @Get('inventory/adjustments')
  @RequirePermission('inventory.view')
  adjustments(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; limit?: string; offset?: string }>(q, ['status', ...PAGE]);
    return this.read(req, (tx) => listAdjustments(tx, this.access(req), { status: f.status, limit: num('limit', f.limit), offset: num('offset', f.offset) }));
  }
  @Get('inventory/adjustments/:id')
  @RequirePermission('inventory.view')
  adjustment(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getAdjustment(tx, this.access(req), id));
  }
  @Post('inventory/adjustments')
  @RequirePermission('inventory.adjust.create')
  adjustmentCreate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'inventory.adjustment.create', (tx) => createAdjustment(tx, this.access(req), body));
  }
  @Post('inventory/adjustments/:id/submit')
  @HttpCode(200)
  @RequirePermission('inventory.adjust.create')
  adjustmentSubmit(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'inventory.adjustment.submit', (tx) => submitAdjustment(tx, this.access(req), id));
  }
  @Post('inventory/adjustments/:id/approve')
  @HttpCode(200)
  @RequirePermission('inventory.adjust.approve')
  adjustmentApprove(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'inventory.adjustment.approve', async (tx) =>
      approveAdjustment(tx, { ...this.access(req), approverLimit: await this.limitOf(tx, req) }, id),
    );
  }
  @Post('inventory/adjustments/:id/reject')
  @HttpCode(200)
  @RequirePermission('inventory.adjust.approve')
  adjustmentReject(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'inventory.adjustment.reject', (tx) => rejectAdjustment(tx, this.access(req), id, (body as { note?: unknown } | null)?.note));
  }
  @Post('inventory/adjustments/:id/cancel')
  @HttpCode(200)
  @RequirePermission('inventory.adjust.create')
  adjustmentCancel(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'inventory.adjustment.cancel', (tx) => cancelAdjustment(tx, this.access(req), id));
  }

  // ---- UC-071 transfers, UC-080 damaged stock ------------------------------------------------------------------------------------------
  @Get('inventory/transfers')
  @RequirePermission('inventory.view')
  transfers(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ purpose?: string; limit?: string; offset?: string }>(q, ['purpose', ...PAGE]);
    return this.read(req, (tx) => listTransfers(tx, this.access(req), { purpose: f.purpose, limit: num('limit', f.limit), offset: num('offset', f.offset) }));
  }
  @Get('inventory/transfers/:id')
  @RequirePermission('inventory.view')
  transfer(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getTransfer(tx, this.access(req), id));
  }
  @Post('inventory/transfers/internal')
  @RequirePermission('inventory.transfer')
  transferInternal(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'inventory.transfer.internal', (tx) =>
      createTransfer(tx, { ...this.access(req), canOverrideFefo: this.has(req, 'inventory.fefo.override') }, body),
    );
  }
  @Post('inventory/damage')
  @RequirePermission('inventory.damage')
  damage(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'inventory.damage.move', (tx) =>
      moveToDamaged(tx, { ...this.access(req), canOverrideFefo: this.has(req, 'inventory.fefo.override') }, body),
    );
  }
  @Post('inventory/damage/write-off')
  @RequirePermission('inventory.damage')
  writeOff(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    res.status(201);
    return this.write(req, res, 'inventory.damage.writeoff', async (tx) =>
      writeOffStock(tx, { ...this.access(req), actorLimit: await this.limitOf(tx, req) }, body),
    );
  }

  // ---- UC-075 reorder rules, UC-302 suggestion ------------------------------------------------------------------------------------------
  @Get('inventory/reorder-rules')
  @RequirePermission('inventory.view')
  rules(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ product?: string; branch?: string; limit?: string; offset?: string }>(q, ['product', 'branch', ...PAGE]);
    this.branchParam(req, f.branch);
    return this.read(req, (tx) =>
      listReorderRules(tx, this.access(req), { skuId: f.product, branchId: f.branch, limit: num('limit', f.limit), offset: num('offset', f.offset) }),
    );
  }
  @Get('inventory/reorder-rules/effective')
  @RequirePermission('inventory.view')
  effective(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ product?: string; branch?: string }>(q, ['product', 'branch']);
    if (!f.product || !f.branch)
      throw new DomainError('VALIDATION_FAILED', 'product and branch are required', {
        errors: [{ field: 'product', message: 'product and branch are required' }],
      });
    this.branchParam(req, f.branch);
    return this.read(req, (tx) => effectiveRule(tx, f.product!, f.branch!));
  }
  @Put('inventory/reorder-rules')
  @RequirePermission('inventory.reorder.manage')
  saveRules(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'inventory.reorder.save', (tx) => saveReorderRules(tx, this.access(req), body));
  }
  @Post('inventory/reorder-rules/bulk')
  @HttpCode(200)
  @RequirePermission('inventory.reorder.manage')
  bulkRules(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'inventory.reorder.bulk', (tx) => bulkReorderByCategory(tx, this.access(req), body));
  }
  @Delete('inventory/reorder-rules/:skuId/:branchId')
  @HttpCode(204)
  @RequirePermission('inventory.reorder.manage')
  async removeRule(@Req() req: AuthedRequest, @Param('skuId') skuId: string, @Param('branchId') branchId: string, @Res({ passthrough: true }) res: Res) {
    await this.write(req, res, 'inventory.reorder.delete', async (tx) => {
      await deleteReorderRule(tx, this.access(req), skuId, branchId);
      return null;
    });
  }
  @Get('inventory/reorder-suggestion')
  @RequirePermission('inventory.reorder.manage')
  suggestion(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ product?: string; branch?: string; windowDays?: string; leadTimeDays?: string; safetyDays?: string }>(q, [
      'product',
      'branch',
      'windowDays',
      'leadTimeDays',
      'safetyDays',
    ]);
    if (!f.product || !f.branch)
      throw new DomainError('VALIDATION_FAILED', 'product and branch are required', {
        errors: [{ field: 'product', message: 'product and branch are required' }],
      });
    this.branchParam(req, f.branch);
    return this.read(req, (tx) =>
      suggestReorder(tx, this.access(req), {
        skuId: f.product!,
        branchId: f.branch!,
        windowDays: num('windowDays', f.windowDays),
        leadTimeDays: num('leadTimeDays', f.leadTimeDays),
        safetyDays: num('safetyDays', f.safetyDays),
      }),
    );
  }

  // ---- UC-076/077 alerts, jobs, UC-079 valuation, integrity --------------------------------------------------------------------------------
  @Get('alerts')
  @RequirePermission('inventory.view')
  alerts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ type?: string; status?: string; branch?: string; limit?: string; offset?: string }>(q, ['type', 'status', 'branch', ...PAGE]);
    this.branchParam(req, f.branch);
    return this.read(req, (tx) =>
      listAlerts(tx, this.access(req), { type: f.type, status: f.status, branchId: f.branch, limit: num('limit', f.limit), offset: num('offset', f.offset) }),
    );
  }
  @Post('inventory/jobs/run')
  @HttpCode(200)
  @RequirePermission('inventory.jobs.run')
  runJobs(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'inventory.jobs.run', (tx) => runStockJobs(tx));
  }
  @Get('inventory/valuation')
  @RequirePermission('inventory.value.view')
  valuationReport(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ asOn?: string; branch?: string; groupBy?: string; includeZero?: string }>(q, ['asOn', 'branch', 'groupBy', 'includeZero']);
    this.branchParam(req, f.branch);
    return this.read(req, (tx) => valuation(tx, this.access(req), { asOn: f.asOn, branchId: f.branch, groupBy: f.groupBy, includeZero: flag(f.includeZero) }));
  }
  @Get('inventory/reconciliation')
  @RequirePermission('inventory.value.view')
  reconciliation(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ asOn?: string }>(q, ['asOn']);
    return this.read(req, (tx) => inventoryReconciliation(tx, this.access(req), { asOn: f.asOn }));
  }
  @Get('inventory/integrity')
  @RequirePermission('inventory.jobs.run')
  integrity(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => checkBalanceIntegrity(tx));
  }
}
