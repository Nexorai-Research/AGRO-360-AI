// Platform shell only: health + session. No business endpoints - those arrive with their modules.
import { Controller, Get, Inject, Module, Req } from '@nestjs/common';
import type { NestModule, MiddlewareConsumer } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { JwtVerifier } from '#auth';
import type { AuthConfig } from '#auth';
import type { Pool } from '#db';
import type { AgroVisionPort, VisionProvider, WeatherProvider } from '#ai';
import { ProvisionerRegistry, assertWithinLimit, recordUsage } from '#platform';
import { identityProvisioner, isActiveUser, getEffectiveLimit } from '#identity';
import { skuActivityProbe, warehouseHasStock } from '#inventory';
import { catalogueProvisioner } from '#catalogue';
import type { SkuActivityProbe, SkuLimitGate } from '#catalogue';
import { allActiveAccounts, financeProvisioner, financeStructureProvisioner } from '#finance';
import type { ProcurementDeps } from '#procurement';
import { aesGcmCipher, customerProvisioner } from '#customer';
import type { MessageSender } from '#comms';
import type { SalesDeps } from '#sales';
import type { BranchDirectory, IdentityProvider } from '#identity';
import { allBranchesExist, orgProvisioner } from '#org';
import type { LedgerDirectory, StockProbe, UserDirectory } from '#org';
import { RATE_LIMIT, RateLimitGuard, RateLimiter } from './rate-limit.ts';
import type { RateLimitConfig } from './rate-limit.ts';
import { AuthGuard, ProblemFilter, Public, RequirePermission, VERIFIER, correlationMiddleware } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { ACCESS_TTL_MS, AccessResolver } from './access-resolver.ts';
import { IdentityController } from './identity.controller.ts';
import { SecurityController } from './security.controller.ts';
import { PlatformController } from './platform.controller.ts';
import { PlatformTenantController } from './platform-tenant.controller.ts';
import { OrgController } from './org.controller.ts';
import { CatalogueController } from './catalogue.controller.ts';
import { CommsController } from './comms.controller.ts';
import { InventoryController } from './inventory.controller.ts';
import { ReportingController } from './reporting.controller.ts';
import { AiController } from './ai.controller.ts';
import { AiInsightsController } from './ai-insights.controller.ts';
import { AiOpsController } from './ai-ops.controller.ts';
import { AiWeatherController } from './ai-weather.controller.ts';
import { AiSearchController } from './ai-search.controller.ts';
import { ContextController } from './context.controller.ts';
import { AiMarketingController } from './ai-marketing.controller.ts';
import { AiStaffController } from './ai-staff.controller.ts';
import type { ShelfVision } from './shelf-vision.ts';
import { AiAnalyticsController } from './ai-analytics.controller.ts';
import { AiAgroController } from './ai-agro.controller.ts';
import { anthropicVision } from './agro-vision.ts';
import { AiOcrController } from './ai-ocr.controller.ts';
import { AiReportsController } from './ai-reports.controller.ts';
import { AiActionsController } from './ai-actions.controller.ts';
import { AiForecastController } from './ai-forecast.controller.ts';
import { AiFeedsController } from './ai-feeds.controller.ts';
import { ProcurementController } from './procurement.controller.ts';
import { CustomerController, SalesController } from './sales.controller.ts';
import { CollectionsController } from './collections.controller.ts';
import { FinanceController } from './finance.controller.ts';
import { FinanceOpsController } from './finance-ops.controller.ts';
import { ComplianceController } from './compliance.controller.ts';
import { HrController } from './hr.controller.ts';
import { IntegrationController } from './integration.controller.ts';
import { PublicApiController } from './public-api.controller.ts';
import { OpsController } from './ops.controller.ts';
import { PlatformOpsController } from './platform-ops.controller.ts';
import { PlatformReleaseController, SyncController } from './sync.controller.ts';
import { ConnectorCertificationController, InboundController, IntegrationExtController } from './integration-ext.controller.ts';
import { observeRequest } from './metrics.ts';
import { ObservabilityController, PlatformObservabilityController } from './observability.controller.ts';
import { startTelemetry } from './telemetry.ts';
import type { Telemetry } from './telemetry.ts';
import type { IntegrationRuntime } from './scheduler.ts';
import { ComplianceAgriController } from './compliance-agri.controller.ts';
import { AgriController } from './agri.controller.ts';
import { TerritoryScopeInterceptor } from './territory-scope.ts';
import { CrmController } from './crm.controller.ts';
import { CrmAdminController } from './crm-admin.controller.ts';
import { AssistantController } from './assistant.controller.ts';
import { AiAssistantWritesController } from './ai-assistant-writes.controller.ts';
import { PortalController } from './portal.controller.ts';
import { GATE_TTL_MS, TenantGate } from './tenant-gate.ts';
import { MAX_JSON_BYTES, MAX_UPLOAD_JSON_BYTES, isDocumentUpload } from './body-limits.ts';
import {
  ACCESS_RESOLVER,
  BRANCH_DIRECTORY,
  IDP,
  LEDGER_DIRECTORY,
  SKU_ACTIVITY_PROBE,
  SKU_LIMIT,
  STOCK_PROBE,
  TOKEN_ROLE_FALLBACK,
  ENFORCE_MFA,
  USER_DIRECTORY,
  PG_POOL,
  PLATFORM_POOL,
  PROCUREMENT_DEPS,
  SALES_DEPS,
  KYC_CIPHER,
  COMMS_SECRET,
  AI_SECRET,
  ASSISTANT_CONFIG,
  WEATHER_PROVIDER,
  VISION_PROVIDER,
  SHELF_VISION,
  AGRO_VISION,
  MESSAGE_SENDER,
  PORTAL_DEV_OTP,
  PROVISIONERS,
  TENANT_GATE,
  INTEGRATION_RUNTIME,
  METRICS_TOKEN,
  TELEMETRY,
} from './tokens.ts';

@Controller('health')
export class HealthController {
  private readonly pool: Pool;
  constructor(@Inject(PG_POOL) pool: Pool) {
    this.pool = pool;
  }
  /** Liveness: the process is up. No dependencies are touched. */
  @Public() @Get('live') live() {
    return { status: 'ok' };
  }
  /** Readiness: the database answers. Detail is deliberately minimal (no versions, hosts, or error text). */
  @Public() @Get('ready') async ready() {
    try {
      await this.pool.query('SELECT 1');
      return { status: 'ready' };
    } catch {
      const { ServiceUnavailableException } = await import('@nestjs/common');
      throw new ServiceUnavailableException('not ready');
    }
  }
}

@Controller('me')
export class SessionController {
  /** Who am I, according to the verified token. Never echoes the token itself. */
  @Get() @RequirePermission('identity.session.view') me(@Req() req: AuthedRequest) {
    const s = req.subject!;
    // `permissions` (directory-resolved) lets the UI hide menus; the server still enforces every call.
    return { userId: s.userId, tenantId: s.tenantId, roles: s.roles, branchScope: s.branchScope, permissions: s.permissions ? [...s.permissions] : undefined };
  }
}

export interface AppDeps {
  /** Tenant-scope connection (role agro_app, RLS). */
  pool: Pool;
  /** Platform-scope connection (role agro_platform: NOBYPASSRLS, privileges only on platform.*). Never the same credentials as `pool`. */
  platformPool: Pool;
  auth: AuthConfig;
  /** Default 300 requests per minute per client. */
  rateLimit?: RateLimitConfig;
  /** Day-one default provisioners registered by the owning modules (M02/M03/M10/...). Default: none registered yet. */
  provisioners?: ProvisionerRegistry;
  /** How long a franchise's lifecycle status may be cached per API instance. Default 15 s; 0 disables caching (tests). Must stay well under 60 s (UC-008). */
  tenantGateTtlMs?: number;
  /** How long a user's resolved permissions may be cached per instance (M02). Default 10 s; 0 disables caching (tests). */
  accessTtlMs?: number;
  /** Branch lookup for user branch assignments (M03 owns branches). Default: the org module. */
  branches?: BranchDirectory;
  /** Ports M03 needs from modules above it (INV-08). Defaults are the real implementations; tests may substitute. */
  stockProbe?: StockProbe;
  ledger?: LedgerDirectory;
  userDirectory?: UserDirectory;
  /** Ports M04 needs from modules above it. Defaults are the real implementations; tests may substitute. */
  skuProbe?: SkuActivityProbe;
  skuLimit?: SkuLimitGate;
  /** Ports M06 needs from modules above it (the approval limit lives in M02). Default: the real implementation; tests may substitute. */
  procurement?: ProcurementDeps;
  /** Ports M07 needs from modules above it (role limits live in M02). Default: the real implementation; tests may substitute. */
  sales?: SalesDeps;
  /** IdP adapter for sessions / unlock / MFA reset (Keycloak). Absent => those endpoints answer 503 IDP_NOT_CONFIGURED. */
  idp?: IdentityProvider;
  /**
   * Transitional (CR-025): accept the token's roles for tenant users with no directory entry. Default true so existing callers keep working; the production
   * entrypoint (main.ts) turns it OFF unless IDENTITY_TOKEN_ROLE_FALLBACK=true.
   */
  tokenRoleFallback?: boolean;
  /** Refuse a single-factor sign-in (token acr below 2) for the roles in the franchise's mfaRequiredRoles policy. main.ts turns it on with ENFORCE_MFA=true; off by default so local sign-ins keep working. */
  enforceMfa?: boolean;
  /** Serve the OpenAPI document and Swagger UI. Off unless asked for (API_DOCS=true): they map every endpoint, platform routes included. */
  docs?: boolean;
  /** Browser origins allowed to call the API (CORS). Default none: the API is same-origin only unless configured. */
  corsOrigins?: string[];
  /** 32-byte base64 key that encrypts KYC documents (M08 UC-146). Absent => the KYC endpoints answer 503. */
  kycKey?: string;
  /** Secret that signs opt-out links and hashes portal codes and sessions (M08 UC-147 / UC-159). Absent => those endpoints answer 503. */
  commsSecret?: string;
  /** Secret (32+ characters) that signs M15 approval tokens. Absent => AI approve / execute answer 503 AI_NOT_CONFIGURED. */
  aiSecret?: string;
  /** Anthropic key and model for the AI assistant (POST /assistant/chat). Absent => that endpoint answers 503 ASSISTANT_NOT_CONFIGURED. */
  assistant?: {
    provider: 'api' | 'claude-cli';
    apiKey: string;
    model: string;
    baseUrl: string;
    cliPath: string;
    allowWrites?: boolean;
    chatReceiptLimit?: string | null;
  };
  /** The forecast service for weather alerts (UC-257). Absent => no forecast is fetched and the weather answers say so. */
  weather?: WeatherProvider;
  /** The photo reader for shelf stock estimation (UC-G16). Absent => POST /ai/shelf-check answers 503 SHELF_VISION_NOT_CONFIGURED. */
  shelfVision?: ShelfVision;
  /** The vision service that reads invoices, labels and documents (UC-266, UC-G09, UC-G10). Absent => those uploads answer 503 VISION_NOT_CONFIGURED (classification falls back to keywords). */
  vision?: VisionProvider;
  /** The photo service of the crop doctor (UC-254). Absent => the ASSISTANT key is used when configured, else the photo path answers 503 AGRO_VISION_NOT_CONFIGURED (typed symptoms still work). */
  agroVision?: AgroVisionPort;
  /** The gateway that really sends SMS / WhatsApp (M14 port). Absent => messages stay QUEUED. */
  messageSender?: MessageSender;
  /** M16: webhook secret and sender, backup store, extra integrity checks. Absent => webhooks and backups answer 503 INTEGRATION_NOT_CONFIGURED and those jobs do not run. */
  integration?: IntegrationRuntime;
  /** Bearer token for GET /ops/metrics (UC-278). Absent => that route answers 404. */
  metricsToken?: string;
  /** Application observability recorder. Default: started with the app; `false` switches it off (tests that must not write usage rows). */
  telemetry?: Telemetry | false;
  /** Development only: the portal returns the sign-in code in its answer. Never set in production. */
  portalDevOtp?: boolean;
}

export function buildAppModule(deps: AppDeps) {
  @Module({
    controllers: [
      HealthController,
      SessionController,
      PlatformController,
      PlatformTenantController,
      IdentityController,
      SecurityController,
      OrgController,
      CatalogueController,
      InventoryController,
      CommsController,
      ReportingController,
      AiController,
      AiInsightsController,
      AiOpsController,
      AiWeatherController,
      AiSearchController,
      ContextController,
      AiMarketingController,
      AiStaffController,
      AiAnalyticsController,
      AiAgroController,
      AiOcrController,
      AiActionsController,
      AiReportsController,
      AiForecastController,
      AiFeedsController,
      ProcurementController,
      AgriController,
      CrmController,
      CrmAdminController,
      AssistantController,
      AiAssistantWritesController,
      PortalController,
      CustomerController,
      SalesController,
      CollectionsController,
      FinanceController,
      FinanceOpsController,
      ComplianceController,
      ComplianceAgriController,
      HrController,
      IntegrationController,
      PublicApiController,
      OpsController,
      PlatformOpsController,
      SyncController,
      PlatformReleaseController,
      IntegrationExtController,
      InboundController,
      ConnectorCertificationController,
      ObservabilityController,
      PlatformObservabilityController,
    ],
    providers: [
      { provide: PG_POOL, useValue: deps.pool },
      { provide: PLATFORM_POOL, useValue: deps.platformPool },
      {
        provide: PROVISIONERS,
        useValue:
          deps.provisioners ??
          new ProvisionerRegistry()
            .register(identityProvisioner)
            .register(orgProvisioner)
            .register(catalogueProvisioner)
            .register(financeProvisioner)
            .register(financeStructureProvisioner)
            .register(customerProvisioner),
      },
      { provide: SKU_ACTIVITY_PROBE, useValue: deps.skuProbe ?? skuActivityProbe },
      { provide: SKU_LIMIT, useValue: deps.skuLimit ?? ({ assertCanAdd: (tx, n) => assertWithinLimit(tx, 'limit.skus', n) } satisfies SkuLimitGate) },
      {
        provide: PROCUREMENT_DEPS,
        useValue: deps.procurement ?? ({ approvalLimit: (tx, userId) => getEffectiveLimit(tx, userId, 'po_value_without_approval') } satisfies ProcurementDeps),
      },
      {
        provide: SALES_DEPS,
        useValue:
          deps.sales ??
          ({
            limit: (tx, userId, key) => (userId ? getEffectiveLimit(tx, userId, key) : Promise.resolve(null)),
            // UC-012 / UC-423: every finalized invoice counts against the plan's monthly invoice limit, in the sale's own transaction (idempotent on the invoice id)
            onInvoiceFinalized: async (tx, invoiceId) => {
              await recordUsage(tx, { metric: 'limit.invoices_per_month', quantity: 1, eventKey: `invoice:${invoiceId}` });
            },
          } satisfies SalesDeps),
      },
      { provide: STOCK_PROBE, useValue: deps.stockProbe ?? { warehouseHasStock } },
      { provide: LEDGER_DIRECTORY, useValue: deps.ledger ?? { allActiveAccounts } },
      { provide: USER_DIRECTORY, useValue: deps.userDirectory ?? { isActiveUser } },
      { provide: BRANCH_DIRECTORY, useValue: deps.branches ?? { allExist: allBranchesExist } },
      { provide: ACCESS_TTL_MS, useValue: deps.accessTtlMs ?? 10_000 },
      { provide: ACCESS_RESOLVER, useClass: AccessResolver },
      { provide: IDP, useValue: deps.idp ?? null },
      { provide: KYC_CIPHER, useValue: deps.kycKey ? aesGcmCipher(deps.kycKey) : null },
      { provide: COMMS_SECRET, useValue: deps.commsSecret ?? null },
      { provide: AI_SECRET, useValue: deps.aiSecret ?? null },
      { provide: ASSISTANT_CONFIG, useValue: deps.assistant ?? null },
      { provide: WEATHER_PROVIDER, useValue: deps.weather ?? null },
      { provide: VISION_PROVIDER, useValue: deps.vision ?? null },
      { provide: SHELF_VISION, useValue: deps.shelfVision ?? null },
      {
        provide: AGRO_VISION,
        useValue: deps.agroVision ?? (deps.assistant?.provider === 'api' && deps.assistant.apiKey ? anthropicVision(deps.assistant) : null),
      },
      { provide: MESSAGE_SENDER, useValue: deps.messageSender ?? null },
      { provide: INTEGRATION_RUNTIME, useValue: deps.integration ?? null },
      { provide: METRICS_TOKEN, useValue: deps.metricsToken ?? null },
      { provide: TELEMETRY, useValue: deps.telemetry || null },
      { provide: PORTAL_DEV_OTP, useValue: deps.portalDevOtp ?? false },
      { provide: TOKEN_ROLE_FALLBACK, useValue: deps.tokenRoleFallback ?? true },
      { provide: ENFORCE_MFA, useValue: deps.enforceMfa ?? false },
      { provide: GATE_TTL_MS, useValue: deps.tenantGateTtlMs ?? 15_000 },
      { provide: TENANT_GATE, useClass: TenantGate },
      { provide: VERIFIER, useValue: new JwtVerifier(deps.auth) },
      { provide: RATE_LIMIT, useValue: deps.rateLimit ?? { windowMs: 60_000, max: 300 } },
      RateLimiter,
      { provide: APP_GUARD, useClass: RateLimitGuard },
      { provide: APP_GUARD, useClass: AuthGuard },
      { provide: APP_INTERCEPTOR, useClass: TerritoryScopeInterceptor },
      { provide: APP_FILTER, useClass: ProblemFilter },
    ],
  })
  class AppModule implements NestModule {
    configure(consumer: MiddlewareConsumer) {
      consumer.apply(correlationMiddleware).forRoutes('{*path}');
    }
  }
  return AppModule;
}

/** Creates (but does not listen) the HTTP app. Used by main.ts and by integration tests. */
export async function createApp(deps: AppDeps) {
  const telemetry = deps.telemetry === false ? null : (deps.telemetry ?? startTelemetry(deps.pool, deps.platformPool));
  const app = await NestFactory.create<NestExpressApplication>(buildAppModule({ ...deps, telemetry: telemetry ?? false }), {
    logger: ['error', 'warn'],
    rawBody: true,
  });
  if (telemetry && !deps.telemetry) {
    const close = app.close.bind(app);
    app.close = async (...a: Parameters<typeof close>) => {
      await telemetry.stop();
      return close(...a);
    };
  }
  // Product import (UC-061) posts up to 10,000 CSV rows in one JSON body; everything else is small. Auth and rate limiting still run before any handler.
  // Provider webhooks (M14) are signed over the exact bytes they send, so those routes keep the raw body next to the parsed one.
  // A customer document upload (KYC, guarantor paper) carries a file of up to 10 MB as base64 (about 13.4 MB), so the parser accepts 15 MB; every other route keeps the 6 MB limit,
  // refused up front from Content-Length before a single byte is read.
  app.use(
    (
      req: { method?: string; url?: string; headers: Record<string, string | string[] | undefined> },
      res: NodeJS.WritableStream & { status(n: number): { type(t: string): { send(b: unknown): void } } },
      next: () => void,
    ) => {
      const declared = Number(req.headers['content-length'] ?? 0);
      if (declared > MAX_JSON_BYTES && !isDocumentUpload(req.method, req.url)) {
        res.status(413).type('application/problem+json').send({
          type: 'urn:agro360:error:PAYLOAD_TOO_LARGE',
          title: 'PAYLOAD_TOO_LARGE',
          status: 413,
          detail: 'the request is larger than 6 MB',
        });
        return;
      }
      next();
    },
  );
  app.useBodyParser('json', {
    limit: MAX_UPLOAD_JSON_BYTES,
    verify: (req: { method?: string; url?: string; rawBody?: Buffer }, _res: unknown, buf: Buffer) => {
      // the Content-Length check above does not see a chunked body, so the 6 MB limit is enforced here on the bytes actually read
      if (buf.length > MAX_JSON_BYTES && !isDocumentUpload(req.method, req.url))
        throw Object.assign(new Error('the request is larger than 6 MB'), { status: 413, statusCode: 413, type: 'entity.too.large' });
      if (req.url?.includes('/webhooks/')) req.rawBody = buf;
    },
  });
  app.setGlobalPrefix('api/v1'); // ADR-C1
  app.enableShutdownHooks();
  if (deps.corsOrigins?.length) {
    app.enableCors({
      origin: deps.corsOrigins,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'If-Match', 'X-Device-Id', 'X-Device-Key', 'X-Correlation-Id'],
      maxAge: 600,
    });
  }
  app.disable('x-powered-by'); // do not announce the framework on every response
  app.use(
    (req: Parameters<NonNullable<typeof telemetry>['request']>[0], res: { statusCode: number; on(e: 'finish', f: () => void): void }, next: () => void) => {
      const t0 = process.hrtime.bigint();
      res.on('finish', () => {
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        observeRequest(req.method, res.statusCode, ms / 1e3);
        try {
          telemetry?.request(req, res.statusCode, ms); // by now the guard has set req.subject; a recording problem never reaches the caller
        } catch {
          /* best effort */
        }
      });
      next();
    },
  );
  app.use((_req: unknown, res: { setHeader(k: string, v: string): void }, next: () => void) => {
    // sent over plain HTTP too (browsers ignore HSTS there); the public entry point (Caddy) sets the same headers
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=(self), payment=(), usb=()');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  if (deps.docs) {
    const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('AGRO 360 AI API').setVersion('0.1.0').addBearerAuth().build());
    SwaggerModule.setup('api/docs', app, doc, { jsonDocumentUrl: 'api/v1/openapi.json' });
  }
  return app;
}
