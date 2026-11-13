// Platform operator view (UC-278 status page, UC-276 infrastructure backup status). Platform scope only: the numbers come from a database function that returns counts across franchises
// and nothing else, so this connection never reads a franchise's rows.
import { Body, Controller, Get, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { withPlatform } from '#kernel';
import type { Pool } from '#db';
import { toPlatformContext } from '#auth';
import { infraBackupStatus, platformStatus, reportInfraBackup } from '#integration';
import { RequirePermission } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { PLATFORM_POOL } from './tokens.ts';

@Controller('platform')
export class PlatformOpsController {
  private readonly platform: Pool;
  constructor(@Inject(PLATFORM_POOL) platform: Pool) {
    this.platform = platform;
  }
  private ctx(req: AuthedRequest) {
    return toPlatformContext(req.subject!, req.correlationId ?? 'unknown');
  }
  @Get('status') @RequirePermission('platform.audit.read') status(@Req() req: AuthedRequest) {
    return withPlatform(this.platform, this.ctx(req), (tx) => platformStatus(tx));
  }
  /** The whole-database backup reports its runs here (scripts/ops/report-backup.ts). */
  @Post('infra-backups') @HttpCode(201) @RequirePermission('platform.ops.manage') report(@Req() req: AuthedRequest, @Body() body: unknown) {
    return withPlatform(this.platform, this.ctx(req), (tx) => reportInfraBackup(tx, body));
  }
  @Get('infra-backups/status') @RequirePermission('platform.audit.read') backups(@Req() req: AuthedRequest) {
    return withPlatform(this.platform, this.ctx(req), (tx) => infraBackupStatus(tx));
  }
}
