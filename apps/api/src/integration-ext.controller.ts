// M16 slice 3 API: connectors and connections, inbound messages, payments, catalogue feeds, operator-assisted tasks, the import wizard and devices. Thin adapters over #integration; the tenant
// comes only from the verified token (except the inbound endpoint, which is verified by signature), every route declares a permission, and mutations need an Idempotency-Key.
import { createHash } from 'node:crypto';
import { Body, Controller, Get, Headers, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import { DomainError, withPlatform, withTenant } from '#kernel';
import type { Pool } from '#db';
import { toPlatformContext } from '#auth';
import {
  abandonImport,
  assignLabel,
  authenticateDevice,
  callConnector,
  cancelTask,
  captureWeight,
  commitImport,
  completeTask,
  confirmManual,
  connectorCatalogue,
  createConnection,
  createPayment,
  createTask,
  decideFeedItem,
  decideRefund,
  getConnection,
  getPayment,
  importPlan,
  importSettlements,
  ingestInbound,
  listBatches,
  listConnections,
  listConnectorRuns,
  listDevices,
  listFeedItems,
  listImportSessions,
  listInbound,
  listLabels,
  listPayments,
  listReadings,
  listRefunds,
  listSettlements,
  listTasks,
  paymentByReference,
  paymentInbound,
  reconciliation,
  recordCalibration,
  recordCertification,
  refreshPayment,
  registerDevice,
  replayRun,
  manifestOf,
  requestRefund,
  resolveSettlement,
  rotateInboundSecret,
  setConnectionStatus,
  setDeviceStatus,
  stageFeed,
  syncLabels,
  tickTask,
  validateImport,
  sandboxProvider,
} from '#integration';
import type { CallDeps, ImportEntity } from '#integration';
import { RequirePermission, Public, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { INTEGRATION_RUNTIME, PG_POOL, PLATFORM_POOL, SKU_ACTIVITY_PROBE, SKU_LIMIT } from './tokens.ts';
import type { IntegrationRuntime } from './scheduler.ts';
import {
  buildAdapters,
  receiptOnCapture,
  cataloguePort,
  feedApplier,
  importEntities,
  labelPusher,
  paymentDeps,
  pricePort,
  unitPort,
} from './connector-adapters.ts';
import { readIdempotencyKey } from './idempotency.ts';
import type { CatalogueDeps, SkuActivityProbe, SkuLimitGate } from '#catalogue';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const NOT_CONFIGURED = new DomainError('INTEGRATION_NOT_CONFIGURED', 'this server has no integration runtime (INTEGRATION_SECRET)');

@Controller('integration')
export class IntegrationExtController extends CrmBase {
  private readonly rt: IntegrationRuntime | null;
  private readonly adapters: ReturnType<typeof buildAdapters>;
  private readonly entities: ImportEntity[];
  private readonly catalogueDeps: CatalogueDeps;
  constructor(
    @Inject(PG_POOL) pool: Pool,
    @Inject(INTEGRATION_RUNTIME) rt: IntegrationRuntime | null,
    @Inject(SKU_ACTIVITY_PROBE) probe: SkuActivityProbe,
    @Inject(SKU_LIMIT) limit: SkuLimitGate,
  ) {
    super(pool);
    this.rt = rt;
    this.adapters = buildAdapters(pool, cataloguePort);
    this.catalogueDeps = { probe, limit };
    this.entities = importEntities(this.catalogueDeps);
  }
  private get secret(): string | null {
    return this.rt?.webhooks.secret ?? null;
  }
  private get call(): CallDeps {
    return { adapters: this.adapters.registry };
  }
  private get pay() {
    return paymentDeps(receiptOnCapture);
  }
  private perms(req: AuthedRequest): readonly string[] {
    return req.subject!.permissions ? [...req.subject!.permissions] : [];
  }

  // ---- connectors and connections (UC-412, UC-425) ---------------------------------------------------------------------------------------------------------------------
  @Get('connectors') @RequirePermission('integration.connector.manage') catalogue(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await connectorCatalogue(tx) }));
  }
  @Get('connections') @RequirePermission('integration.connector.manage') connections(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listConnections(tx) }));
  }
  @Post('connections') @HttpCode(201) @RequirePermission('integration.connector.manage') createConn(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.connection.create', (tx) => createConnection(tx, body, this.secret));
  }
  @Get('connections/:id') @RequirePermission('integration.connector.manage') connection(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getConnection(tx, id));
  }
  @Post('connections/:id/pause') @HttpCode(200) @RequirePermission('integration.connector.manage') pauseConn(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.connection.pause', (tx) => setConnectionStatus(tx, id, 'PAUSED'), { id });
  }
  @Post('connections/:id/resume') @HttpCode(200) @RequirePermission('integration.connector.manage') resumeConn(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.connection.resume', (tx) => setConnectionStatus(tx, id, 'ACTIVE'), { id });
  }
  @Post('connections/:id/disable') @HttpCode(200) @RequirePermission('integration.connector.manage') disableConn(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.connection.disable', (tx) => setConnectionStatus(tx, id, 'DISABLED'), { id });
  }
  @Post('connections/:id/rotate-inbound-secret') @HttpCode(200) @RequirePermission('integration.connector.manage') rotateConn(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.connection.rotate', (tx) => rotateInboundSecret(tx, id, this.secret), { id });
  }
  /** A governed call, for support and for the screens: the Idempotency-Key header is the call's idempotency key. */
  @Post('connections/:id/call') @HttpCode(200) @RequirePermission('integration.connector.manage') async callConn(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    if (!this.rt) throw NOT_CONFIGURED;
    const b = obj(body);
    return callConnector(this.pool, this.ctx(req), this.call, id, String(b.operation ?? ''), obj(b.input), readIdempotencyKey(req.headers));
  }
  @Get('connector-runs') @RequirePermission('integration.connector.manage') connectorRuns(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ connectionId?: string; status?: string; limit?: string }>(q, ['connectionId', 'status', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listConnectorRuns(tx, {
        ...(f.connectionId ? { connectionId: f.connectionId } : {}),
        ...(f.status ? { status: f.status } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Post('connector-runs/:id/replay') @HttpCode(200) @RequirePermission('integration.connector.manage') replayConnectorRun(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    readIdempotencyKey(req.headers);
    return replayRun(this.pool, this.ctx(req), this.call, id, obj(obj(body).input));
  }
  @Get('inbound-events') @RequirePermission('integration.connector.manage') inbound(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; limit?: string }>(q, ['status', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listInbound(tx, { ...(f.status ? { status: f.status } : {}), ...(f.limit ? { limit: Number(f.limit) } : {}) }),
    }));
  }

  // ---- payments (UC-271) ------------------------------------------------------------------------------------------------------------------------------------------------------
  /** A payment request. The Idempotency-Key makes the reference, so a retry returns the same request instead of creating a second. */
  @Post('payments') @HttpCode(201) @RequirePermission('integration.payment.use') async payment(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const key = readIdempotencyKey(req.headers);
    const reference = `P${createHash('sha256')
      .update(`${this.ctx(req).tenantId}|${key}`)
      .digest('hex')
      .slice(0, 24)
      .toUpperCase()}`;
    try {
      return await createPayment(this.pool, this.ctx(req), { ...this.pay, newReference: () => reference }, this.rt ? this.call : null, body);
    } catch (e) {
      if (e instanceof DomainError && e.code === 'DUPLICATE') {
        res.setHeader('Idempotent-Replay', 'true');
        res.status(200);
        const again = await withTenant(this.pool, this.ctx(req), (tx) => paymentByReference(tx, reference));
        if (again) return again;
      }
      throw e;
    }
  }
  @Get('payments') @RequirePermission('integration.payment.use') payments(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; customerId?: string; limit?: string }>(q, ['status', 'customerId', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listPayments(tx, {
        ...(f.status ? { status: f.status } : {}),
        ...(f.customerId ? { customerId: f.customerId } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Get('payments/:id') @RequirePermission('integration.payment.use') paymentGet(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getPayment(tx, id));
  }
  @Post('payments/:id/confirm') @HttpCode(200) @RequirePermission('integration.payment.use') confirm(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.payment.confirm', (tx) => confirmManual(tx, this.pay, id, body), { id });
  }
  @Post('payments/:id/refresh') @HttpCode(200) @RequirePermission('integration.payment.use') refresh(@Req() req: AuthedRequest, @Param('id') id: string) {
    if (!this.rt) throw NOT_CONFIGURED;
    return refreshPayment(this.pool, this.ctx(req), this.pay, this.call, id, readIdempotencyKey(req.headers));
  }
  @Post('payments/:id/refunds') @HttpCode(201) @RequirePermission('integration.payment.use') refundAsk(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.refund.request', (tx) => requestRefund(tx, id, body), { id });
  }
  @Get('refunds') @RequirePermission('integration.payment.manage') refunds(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ paymentId?: string }>(q, ['paymentId']);
    return this.read(req, async (tx) => ({ items: await listRefunds(tx, f.paymentId) }));
  }
  @Post('refunds/:id/approve') @HttpCode(200) @RequirePermission('integration.payment.manage') refundApprove(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
  ) {
    readIdempotencyKey(req.headers);
    return decideRefund(this.pool, this.ctx(req), this.rt ? this.call : null, id, true);
  }
  @Post('refunds/:id/reject') @HttpCode(200) @RequirePermission('integration.payment.manage') refundReject(@Req() req: AuthedRequest, @Param('id') id: string) {
    readIdempotencyKey(req.headers);
    return decideRefund(this.pool, this.ctx(req), null, id, false);
  }
  @Post('settlements/import/:connectionId') @HttpCode(200) @RequirePermission('integration.payment.manage') settlementsImport(
    @Req() req: AuthedRequest,
    @Param('connectionId') cid: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.settlement.import', (tx) => importSettlements(tx, cid, body), { cid });
  }
  @Get('settlements') @RequirePermission('integration.payment.manage') settlements(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ matchStatus?: string; connectionId?: string; limit?: string }>(q, ['matchStatus', 'connectionId', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listSettlements(tx, {
        ...(f.matchStatus ? { matchStatus: f.matchStatus } : {}),
        ...(f.connectionId ? { connectionId: f.connectionId } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Get('reconciliation') @RequirePermission('integration.payment.manage') recon(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => reconciliation(tx));
  }
  @Post('settlements/:id/resolve') @HttpCode(200) @RequirePermission('integration.payment.manage') settlementResolve(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.settlement.resolve', (tx) => resolveSettlement(tx, id, body), { id });
  }

  // ---- catalogue feeds (UC-412, UC-419) -----------------------------------------------------------------------------------------------------------------------------------
  @Post('feeds') @HttpCode(201) @RequirePermission('integration.feed.manage') feedStage(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.feed.stage', (tx) => stageFeed(tx, cataloguePort, body));
  }
  @Get('feeds') @RequirePermission('integration.feed.manage') feeds(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listBatches(tx) }));
  }
  @Get('feeds/:id/items') @RequirePermission('integration.feed.manage') feedItems(@Req() req: AuthedRequest, @Param('id') id: string, @Query() q: unknown) {
    const f = singleValued<{ status?: string }>(q, ['status']);
    return this.read(req, async (tx) => ({ items: await listFeedItems(tx, id, f.status) }));
  }
  @Post('feed-items/:id/approve') @HttpCode(200) @RequirePermission('integration.feed.manage') feedApprove(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.feed.approve', (tx) => decideFeedItem(tx, id, true, body, this.perms(req), feedApplier(this.catalogueDeps)), {
      id,
    });
  }
  @Post('feed-items/:id/reject') @HttpCode(200) @RequirePermission('integration.feed.manage') feedReject(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.feed.reject', (tx) => decideFeedItem(tx, id, false, body, this.perms(req), feedApplier(this.catalogueDeps)), {
      id,
    });
  }

  // ---- assisted tasks (UC-417, UC-418) -----------------------------------------------------------------------------------------------------------------------------------
  @Post('tasks') @HttpCode(201) @RequirePermission('integration.task.manage') taskCreate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.task.create', (tx) => createTask(tx, body));
  }
  @Get('tasks') @RequirePermission('integration.task.manage') tasks(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string }>(q, ['status']);
    return this.read(req, async (tx) => ({ items: await listTasks(tx, f.status) }));
  }
  @Post('tasks/:id/tick') @HttpCode(200) @RequirePermission('integration.task.manage') taskTick(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.task.tick', (tx) => tickTask(tx, id, body), { id });
  }
  @Post('tasks/:id/complete') @HttpCode(200) @RequirePermission('integration.task.manage') taskComplete(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.task.complete', (tx) => completeTask(tx, id, body), { id });
  }
  @Post('tasks/:id/cancel') @HttpCode(200) @RequirePermission('integration.task.manage') taskCancel(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.task.cancel', (tx) => cancelTask(tx, id), { id });
  }

  // ---- import wizard (UC-277) ------------------------------------------------------------------------------------------------------------------------------------------------
  @Get('imports/plan') @RequirePermission('integration.import.manage') importsPlan(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await importPlan(tx, this.entities, this.perms(req)) }));
  }
  @Post('imports/validate') @HttpCode(201) @RequirePermission('integration.import.manage') importsValidate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.import.validate', (tx) => validateImport(tx, this.entities, this.perms(req), body));
  }
  @Post('imports/:id/commit') @HttpCode(200) @RequirePermission('integration.import.manage') importsCommit(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.import.commit', (tx) => commitImport(tx, this.entities, this.perms(req), id, body), { id });
  }
  @Post('imports/:id/abandon') @HttpCode(200) @RequirePermission('integration.import.manage') importsAbandon(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.import.abandon', (tx) => abandonImport(tx, id), { id });
  }
  @Get('imports') @RequirePermission('integration.import.manage') imports(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listImportSessions(tx) }));
  }

  // ---- devices (UC-G15, UC-G18) ---------------------------------------------------------------------------------------------------------------------------------------------------
  @Post('devices') @HttpCode(201) @RequirePermission('integration.device.manage') deviceRegister(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.device.register', (tx) => registerDevice(tx, body));
  }
  @Get('devices') @RequirePermission('integration.device.use') devices(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ branchId?: string }>(q, ['branchId']);
    return this.read(req, async (tx) => ({ items: await listDevices(tx, f.branchId) }));
  }
  @Post('devices/:id/calibration') @HttpCode(200) @RequirePermission('integration.device.manage') deviceCalibrate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.device.calibrate', (tx) => recordCalibration(tx, id, body), { id });
  }
  @Post('devices/:id/disable') @HttpCode(200) @RequirePermission('integration.device.manage') deviceDisable(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.device.disable', (tx) => setDeviceStatus(tx, id, 'DISABLED'), { id });
  }
  @Post('devices/:id/enable') @HttpCode(200) @RequirePermission('integration.device.manage') deviceEnable(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.device.enable', (tx) => setDeviceStatus(tx, id, 'ACTIVE'), { id });
  }
  @Post('devices/:id/readings') @HttpCode(201) @RequirePermission('integration.device.use') reading(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.read(req, (tx) => captureWeight(tx, unitPort, id, body, this.has(req, 'integration.device.manage')));
  }
  @Get('devices/:id/readings') @RequirePermission('integration.device.use') readings(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, async (tx) => ({ items: await listReadings(tx, id) }));
  }
  @Post('devices/:id/labels') @HttpCode(201) @RequirePermission('integration.device.manage') labelAssign(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.label.assign', (tx) => assignLabel(tx, id, body), { id });
  }
  @Post('devices/:id/labels/sync') @HttpCode(200) @RequirePermission('integration.device.manage') labelSync(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'integration.label.sync', (tx) => syncLabels(tx, pricePort, labelPusher(this.adapters.sandbox), id), { id });
  }
  @Get('labels') @RequirePermission('integration.device.use') labels(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ deviceId?: string; status?: string }>(q, ['deviceId', 'status']);
    return this.read(req, async (tx) => ({ items: await listLabels(tx, f) }));
  }
  /** The scale itself reports it is alive, with its own key (no person signed in). */
  @Public() @Post('devices/:tenantId/:id/heartbeat') @HttpCode(200) async heartbeat(
    @Param('tenantId') tenantId: string,
    @Param('id') id: string,
    @Headers('x-adapter-key') key: string | undefined,
  ) {
    await withTenant(this.pool, { tenantId, actorId: null, correlationId: 'heartbeat' }, (tx) => authenticateDevice(tx, id, key)).catch(() => {
      throw new DomainError('DEVICE_INVALID', 'the device key is missing or wrong');
    });
    return { ok: true, at: new Date().toISOString() };
  }

  // ---- platform: certification ---------------------------------------------------------------------------------------------------------------------------------------------------
}

/** Inbound messages from outside systems: no sign-in, the signature over the raw body is the proof. The answer is always short. */
@Controller('inbound')
export class InboundController {
  private readonly pool: Pool;
  private readonly rt: IntegrationRuntime | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(INTEGRATION_RUNTIME) rt: IntegrationRuntime | null) {
    this.pool = pool;
    this.rt = rt;
  }
  @Public() @Post(':tenantId/:connectionId') @HttpCode(200) receive(
    @Req() req: AuthedRequest & { rawBody?: Buffer },
    @Param('tenantId') tenantId: string,
    @Param('connectionId') connectionId: string,
    @Headers('x-agro360-timestamp') timestamp: string | undefined,
    @Headers('x-agro360-signature') signature: string | undefined,
  ) {
    if (!req.rawBody) throw new DomainError('VALIDATION_FAILED', 'the raw body is not available');
    return ingestInbound(
      this.pool,
      tenantId,
      connectionId,
      { timestamp, signature, rawBody: req.rawBody.toString('utf8') },
      this.rt?.webhooks.secret ?? null,
      paymentInbound(paymentDeps(receiptOnCapture)),
    );
  }
}

/** Platform operator: run the certification suite for a connector and record the result. */
@Controller('platform')
export class ConnectorCertificationController {
  private readonly platform: Pool;
  constructor(@Inject(PLATFORM_POOL) platform: Pool) {
    this.platform = platform;
  }
  @Post('connectors/:key/certify') @HttpCode(200) @RequirePermission('platform.release.manage') certify(@Req() req: AuthedRequest, @Param('key') key: string) {
    const m = manifestOf(key);
    if (!m) throw new DomainError('NOT_FOUND', 'connector not found');
    if (m.local) throw new DomainError('VALIDATION_FAILED', 'a connector that works inside this system needs no certification');
    const op = key === 'esl-sandbox' ? 'pushPrice' : 'createIntent';
    const input = key === 'esl-sandbox' ? { price: '10.00' } : { reference: 'cert-ref-1', amount: '10.00', currency: 'INR', method: 'UPI' };
    return withPlatform(this.platform, toPlatformContext(req.subject!, req.correlationId ?? 'unknown'), (tx) =>
      recordCertification(tx, key, () => sandboxProvider(), op, input),
    );
  }
}
