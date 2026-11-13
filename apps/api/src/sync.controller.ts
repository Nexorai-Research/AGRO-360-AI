// Offline sync API (M16 slice 2): config, push, status, pull, offline grant, health, conflicts, settings and signed releases. Thin adapters over #integration; the operations a device may send
// are the appliers below, each calling the owning module's own command, so a sale made offline goes through exactly the checks of a sale made online.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, withPlatform } from '#kernel';
import type { Pool } from '#db';
import { toPlatformContext } from '#auth';
import { NO_EXTRA_ACCESS, productChanges } from '#catalogue';
import type { SalesDeps } from '#sales';
import { buildAppliers } from './sync-appliers.ts';
import {
  assertCompatible,
  decodeCursor,
  encodeCursor,
  getConflict,
  getSyncSettings,
  issueOfflineGrant,
  latestRelease,
  listConflicts,
  listFailedOps,
  markPulled,
  opStatuses,
  publishRelease,
  putSyncSettings,
  pushOps,
  resolveConflict,
  signingKeys,
  syncHealth,
  withdrawRelease,
} from '#integration';
import type { PushActor, SigningKeys } from '#integration';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { CrmBase } from './agri.controller.ts';
import { INTEGRATION_RUNTIME, PG_POOL, PLATFORM_POOL, SALES_DEPS } from './tokens.ts';
import type { IntegrationRuntime } from './scheduler.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});

@Controller('sync')
export class SyncController extends CrmBase {
  private readonly keys: SigningKeys | null;
  private readonly salesDeps: SalesDeps;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(INTEGRATION_RUNTIME) rt: IntegrationRuntime | null, @Inject(SALES_DEPS) salesDeps: SalesDeps) {
    super(pool);
    this.keys = rt?.webhooks.secret ? signingKeys(rt.webhooks.secret) : null;
    this.salesDeps = salesDeps;
  }
  private actor(req: AuthedRequest): PushActor {
    return { userId: req.subject!.directoryUserId ?? req.subject!.userId ?? null, permissions: req.subject!.permissions ? [...req.subject!.permissions] : [] };
  }
  private needKeys(): SigningKeys {
    if (!this.keys) throw new DomainError('INTEGRATION_NOT_CONFIGURED', 'signing is not configured on this server (INTEGRATION_SECRET)');
    return this.keys;
  }
  private version0(req: AuthedRequest): string | undefined {
    const h = req.headers['x-client-version'];
    return Array.isArray(h) ? h[0] : h;
  }

  /** What a device needs to know before it works offline: the oldest app version allowed, the grace period, the public key that signs grants and releases. */
  @Get('config') @RequirePermission('integration.sync.use') config(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => {
      const s = await assertCompatible(tx, this.version0(req));
      return {
        ...s,
        serverTime: new Date().toISOString(),
        publicKey: this.keys?.publicKey ?? null,
        kinds: ['SALE_INVOICE', 'CUSTOMER_CREATE'],
        pullEntities: ['products'],
      };
    });
  }

  /** Send operations. No Idempotency-Key: every operation carries its own id and a resend returns the stored answer. */
  @Post('push') @HttpCode(200) @RequirePermission('integration.sync.use') push(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = obj(body);
    const merged = { ...b, appVersion: b.appVersion ?? this.version0(req) };
    return this.read(req, (tx) =>
      pushOps(
        tx,
        merged,
        buildAppliers(req.subject!.branchScope, (c) => this.has(req, c), this.salesDeps),
        this.actor(req),
      ),
    );
  }
  @Post('status') @HttpCode(200) @RequirePermission('integration.sync.use') status(@Req() req: AuthedRequest, @Body() body: unknown) {
    const b = obj(body);
    const ids = Array.isArray(b.clientOpIds) ? b.clientOpIds.filter((x): x is string => typeof x === 'string') : [];
    return this.read(req, async (tx) => ({ items: await opStatuses(tx, String(b.deviceId ?? ''), ids) }));
  }

  /** The change feed for reference data (UC-419): products, with the position to continue from. A device keeps the cursor and sends it back. */
  @Get('pull') @RequirePermission('integration.sync.use') pull(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ entity?: string; deviceId?: string; cursor?: string; limit?: string }>(q, ['entity', 'deviceId', 'cursor', 'limit']);
    if (f.entity !== 'products') throw new DomainError('VALIDATION_FAILED', 'entity: only products can be pulled');
    if (!this.has(req, 'product.view')) throw new DomainError('FORBIDDEN', 'pulling products needs product.view');
    const after = decodeCursor(f.cursor);
    if (f.cursor && !after) throw new DomainError('VALIDATION_FAILED', 'cursor: is not a cursor this server gave out');
    return this.read(req, async (tx) => {
      await assertCompatible(tx, this.version0(req));
      if (f.deviceId) await markPulled(tx, f.deviceId, this.actor(req));
      const r = await productChanges(tx, after, f.limit ? Number(f.limit) : 200, NO_EXTRA_ACCESS);
      return { items: r.items, cursor: r.next ? encodeCursor(r.next.at, r.next.id) : null, more: r.more, serverTime: new Date().toISOString() };
    });
  }

  @Post('offline-grant') @HttpCode(200) @RequirePermission('integration.sync.use') grant(@Req() req: AuthedRequest, @Body() body: unknown) {
    const keys = this.needKeys();
    return this.read(req, (tx) => issueOfflineGrant(tx, keys, String(obj(body).deviceId ?? ''), this.actor(req)));
  }

  @Get('releases/latest') @RequirePermission('integration.sync.use') latest(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ platform?: string }>(q, ['platform']);
    const keys = this.needKeys();
    return this.read(req, (tx) => latestRelease(tx, f.platform ?? 'WEB', keys));
  }

  // ---- for the people who look after devices -------------------------------------------------------------------------------------------------------------------
  @Get('health') @RequirePermission('integration.sync.manage') health(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => syncHealth(tx));
  }
  @Get('settings') @RequirePermission('integration.sync.manage') settings(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getSyncSettings(tx));
  }
  @Put('settings') @RequirePermission('integration.sync.manage') putSettings(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const b = obj(body);
    const v = this.version(req, b);
    return this.write(req, res, 'integration.sync.settings', (tx) => putSyncSettings(tx, this.clean(b), v), { v });
  }
  @Get('conflicts') @RequirePermission('integration.sync.manage') conflicts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; deviceId?: string; limit?: string }>(q, ['status', 'deviceId', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listConflicts(tx, {
        ...(f.status ? { status: f.status } : {}),
        ...(f.deviceId ? { deviceId: f.deviceId } : {}),
        ...(f.limit ? { limit: Number(f.limit) } : {}),
      }),
    }));
  }
  @Get('conflicts/:id') @RequirePermission('integration.sync.manage') conflict(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getConflict(tx, id));
  }
  @Post('conflicts/:id/retry') @HttpCode(200) @RequirePermission('integration.sync.manage') retry(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(
      req,
      res,
      'integration.sync.retry',
      (tx) =>
        resolveConflict(
          tx,
          id,
          'retry',
          body,
          buildAppliers(req.subject!.branchScope, (c) => this.has(req, c), this.salesDeps),
          this.actor(req),
        ),
      { id },
    );
  }
  @Post('conflicts/:id/discard') @HttpCode(200) @RequirePermission('integration.sync.manage') discard(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(
      req,
      res,
      'integration.sync.discard',
      (tx) =>
        resolveConflict(
          tx,
          id,
          'discard',
          body,
          buildAppliers(req.subject!.branchScope, (c) => this.has(req, c), this.salesDeps),
          this.actor(req),
        ),
      { id },
    );
  }
  @Get('failed-ops') @RequirePermission('integration.sync.manage') failed(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ deviceId?: string; limit?: string }>(q, ['deviceId', 'limit']);
    return this.read(req, async (tx) => ({
      items: await listFailedOps(tx, { ...(f.deviceId ? { deviceId: f.deviceId } : {}), ...(f.limit ? { limit: Number(f.limit) } : {}) }),
    }));
  }
}

/** Platform operator: publish and withdraw signed app releases (UC-410). */
@Controller('platform')
export class PlatformReleaseController {
  private readonly platform: Pool;
  private readonly keys: SigningKeys | null;
  constructor(@Inject(PLATFORM_POOL) platform: Pool, @Inject(INTEGRATION_RUNTIME) rt: IntegrationRuntime | null) {
    this.platform = platform;
    this.keys = rt?.webhooks.secret ? signingKeys(rt.webhooks.secret) : null;
  }
  @Post('app-releases') @HttpCode(201) @RequirePermission('platform.release.manage') publish(@Req() req: AuthedRequest, @Body() body: unknown) {
    if (!this.keys) throw new DomainError('INTEGRATION_NOT_CONFIGURED', 'signing is not configured on this server (INTEGRATION_SECRET)');
    const keys = this.keys;
    return withPlatform(this.platform, toPlatformContext(req.subject!, req.correlationId ?? 'unknown'), (tx) => publishRelease(tx, keys, body));
  }
  @Post('app-releases/:id/withdraw') @HttpCode(200) @RequirePermission('platform.release.manage') withdraw(@Req() req: AuthedRequest, @Param('id') id: string) {
    return withPlatform(this.platform, toPlatformContext(req.subject!, req.correlationId ?? 'unknown'), (tx) => withdrawRelease(tx, id));
  }
}
