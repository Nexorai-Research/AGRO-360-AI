// Platform shell only: health + session. No business endpoints - those arrive with their modules.
import { Controller, Get, Inject, Module, Req } from '@nestjs/common';
import type { NestModule, MiddlewareConsumer } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { JwtVerifier } from '#auth';
import type { AuthConfig } from '#auth';
import type { Pool } from '#db';
import { RATE_LIMIT, RateLimitGuard } from './rate-limit.ts';
import type { RateLimitConfig } from './rate-limit.ts';
import { AuthGuard, ProblemFilter, Public, RequirePermission, VERIFIER, correlationMiddleware } from './http.ts';
import type { AuthedRequest } from './http.ts';

const PG_POOL = 'PG_POOL';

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
    return { userId: s.userId, tenantId: s.tenantId, roles: s.roles, branchScope: s.branchScope };
  }
}

export interface AppDeps {
  pool: Pool;
  auth: AuthConfig;
  /** Default 300 requests per minute per client. */
  rateLimit?: RateLimitConfig;
}

export function buildAppModule(deps: AppDeps) {
  @Module({
    controllers: [HealthController, SessionController],
    providers: [
      { provide: PG_POOL, useValue: deps.pool },
      { provide: VERIFIER, useValue: new JwtVerifier(deps.auth) },
      { provide: RATE_LIMIT, useValue: deps.rateLimit ?? { windowMs: 60_000, max: 300 } },
      { provide: APP_GUARD, useClass: RateLimitGuard },
      { provide: APP_GUARD, useClass: AuthGuard },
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
  const app = await NestFactory.create(buildAppModule(deps), { logger: ['error', 'warn'] });
  app.setGlobalPrefix('api/v1'); // ADR-C1
  app.enableShutdownHooks();
  const doc = SwaggerModule.createDocument(app, new DocumentBuilder().setTitle('AGRO 360 AI API').setVersion('0.1.0').addBearerAuth().build());
  SwaggerModule.setup('api/docs', app, doc, { jsonDocumentUrl: 'api/v1/openapi.json' });
  return app;
}
