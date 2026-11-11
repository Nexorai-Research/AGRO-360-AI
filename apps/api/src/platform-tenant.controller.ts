// Franchise-side endpoints of M01 (tenant scope): announcements (UC-017), branding (UC-424), support access approval (UC-014), full data export (UC-019).
// Thin adapters over #platform. Permissions reuse the franchise admin's existing ones: org.config.view to read, org.company.manage to decide or export.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Req, Res } from '@nestjs/common';
import { withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import {
  acknowledgeAnnouncement,
  decideSupportAccess,
  exportFranchiseData,
  listDataExports,
  listSupportAccess,
  myAnnouncements,
  myBranding,
  revokeSupportAccess,
} from '#platform';
import { RequirePermission } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { PG_POOL } from './tokens.ts';

@Controller('me')
export class PlatformTenantController {
  private readonly pool: Pool;
  constructor(@Inject(PG_POOL) pool: Pool) {
    this.pool = pool;
  }
  private ctx(req: AuthedRequest): RequestContext {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }
  private run<T>(req: AuthedRequest, fn: Parameters<typeof withTenant<T>>[2]): Promise<T> {
    return withTenant(this.pool, this.ctx(req), fn);
  }

  @Get('announcements') @RequirePermission('org.config.view') announcements(@Req() req: AuthedRequest) {
    return this.run(req, async (tx) => ({ items: await myAnnouncements(tx) }));
  }
  @Post('announcements/:id/acknowledge') @HttpCode(200) @RequirePermission('org.config.view') acknowledge(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.run(req, (tx) => acknowledgeAnnouncement(tx, id));
  }
  @Get('branding') @RequirePermission('org.config.view') async branding(@Req() req: AuthedRequest) {
    return { branding: await this.run(req, (tx) => myBranding(tx)) };
  }
  @Get('support-access') @RequirePermission('org.company.manage') supportAccess(@Req() req: AuthedRequest) {
    return this.run(req, async (tx) => ({ items: await listSupportAccess(tx) }));
  }
  @Post('support-access/:id/decision') @HttpCode(200) @RequirePermission('org.company.manage') decide(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.run(req, (tx) => decideSupportAccess(tx, id, body));
  }
  @Post('support-access/:id/revoke') @HttpCode(200) @RequirePermission('org.company.manage') revoke(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.run(req, (tx) => revokeSupportAccess(tx, id));
  }
  @Get('data-exports') @RequirePermission('org.company.manage') exports(@Req() req: AuthedRequest) {
    return this.run(req, async (tx) => ({ items: await listDataExports(tx) }));
  }
  @Post('data-exports') @HttpCode(200) @RequirePermission('org.company.manage') exportData(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: { setHeader(k: string, v: string): void },
  ) {
    res.setHeader('Cache-Control', 'no-store');
    return this.run(req, (tx) => exportFranchiseData(tx, body));
  }
}
