// M14 Communications & Notifications API: templates, channel settings, the in-app notification centre, alert rules, delivery logs, opt-outs, bulk campaigns and the provider webhooks.
// Thin adapters over #comms: the tenant comes ONLY from the verified token (webhooks: from the URL, and nothing is accepted without a valid signature of that franchise), every route
// declares a permission, every mutation requires an Idempotency-Key and runs in one tenant transaction. A user reads and clears only their own notifications.
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, UUID_RE, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import type { Pool } from '#db';
import {
  addOptOut,
  applyDeliveryReports,
  approveCampaign,
  approveCatalogueTemplate as approveTemplate,
  archiveOld,
  campaignReport,
  cancelCampaign,
  channelSecrets,
  channelSender,
  createCampaign,
  createCatalogueTemplate as createTemplate,
  dailyDigest,
  dispatchQueued,
  getCampaign,
  getCatalogueTemplate as getTemplate,
  handleInbound,
  listCampaigns,
  listChannels,
  listLogs,
  listNotifications,
  listOptOuts,
  listRules,
  listCatalogueTemplates as listTemplates,
  markAllRead,
  markRead,
  parseSmsWebhook,
  parseWhatsAppWebhook,
  previewCatalogueTemplate as previewTemplate,
  removeOptOut,
  resendFailed,
  retireCatalogueTemplate as retireTemplate,
  saveChannel,
  saveRules,
  sendCampaignBatch,
  setCatalogueProviderStatus as setProviderStatus,
  unreadCount,
  updateCatalogueDraft as updateDraft,
  verifySignature,
  webhookChallenge,
} from '#comms';
import type { Fetch } from '#comms';
import { segmentMembers } from '#customer';
import type { KycCipher } from '#customer';
import { CrmBase } from './agri.controller.ts';
import { segmentFacts } from './crm-admin.controller.ts';
import { Public, RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import type { TenantGate } from './tenant-gate.ts';
import { KYC_CIPHER, PG_POOL, TENANT_GATE } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
interface RawReq extends AuthedRequest {
  rawBody?: Buffer;
}
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const whole = (field: string, v: string | undefined): number | undefined => {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v)) throw bad(field, 'must be a whole number');
  return Number(v);
};
const first = (h: string | string[] | undefined): string | undefined => (Array.isArray(h) ? h[0] : h);
const realFetch: Fetch = (url, init) => fetch(url, init as RequestInit) as unknown as ReturnType<Fetch>;

@Controller()
export class CommsController extends CrmBase {
  private readonly cipher: KycCipher | null;
  private readonly gate: TenantGate;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(KYC_CIPHER) cipher: KycCipher | null, @Inject(TENANT_GATE) gate: TenantGate) {
    super(pool);
    this.cipher = cipher;
    this.gate = gate;
  }
  private me(req: AuthedRequest): string {
    const id = req.subject!.directoryUserId ?? req.subject!.userId;
    if (!id) throw new DomainError('FORBIDDEN', 'notifications belong to a signed-in user');
    return id;
  }

  // ---- UC-241 templates -----------------------------------------------------------------------------------------------------------------------------------------------------
  @Get('notifications/templates') @RequirePermission('comms.template.manage') templates(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ eventKey?: string; channel?: string; language?: string; status?: string }>(q, ['eventKey', 'channel', 'language', 'status']);
    return this.read(req, async (tx) => ({ items: await listTemplates(tx, f) }));
  }
  @Get('notifications/templates/:id') @RequirePermission('comms.template.manage') template(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getTemplate(tx, id));
  }
  @Post('notifications/templates') @RequirePermission('comms.template.manage') postTemplate(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'comms.template.create', (tx) => createTemplate(tx, body));
  }
  @Patch('notifications/templates/:id') @RequirePermission('comms.template.manage') patchTemplate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.template.edit', (tx) => updateDraft(tx, id, body), { id });
  }
  @Post('notifications/templates/:id/approve') @HttpCode(200) @RequirePermission('comms.template.manage') approve(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.template.approve', (tx) => approveTemplate(tx, id), { id });
  }
  @Post('notifications/templates/:id/retire') @HttpCode(200) @RequirePermission('comms.template.manage') retire(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.template.retire', (tx) => retireTemplate(tx, id), { id });
  }
  @Post('notifications/templates/:id/provider-status') @HttpCode(200) @RequirePermission('comms.template.manage') providerStatus(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.template.provider_status', (tx) => setProviderStatus(tx, id, body), { id });
  }
  @Post('notifications/templates/:id/preview') @HttpCode(200) @RequirePermission('comms.template.manage') preview(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    return this.read(req, (tx) => previewTemplate(tx, id, obj(body).values));
  }

  // ---- UC-242 / 243 / 244 channel settings -----------------------------------------------------------------------------------------------------------------------------------
  @Get('settings/channels') @RequirePermission('comms.channel.manage') channels(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listChannels(tx) }));
  }
  @Put('settings/channels/sms') @RequirePermission('comms.channel.manage') putSms(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.channel.sms', (tx) => saveChannel(tx, 'SMS', body, this.cipher));
  }
  @Put('settings/channels/whatsapp') @RequirePermission('comms.channel.manage') putWhatsapp(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.channel.whatsapp', (tx) => saveChannel(tx, 'WHATSAPP', body, this.cipher));
  }
  @Put('settings/channels/email') @RequirePermission('comms.channel.manage') putEmail(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.channel.email', (tx) => saveChannel(tx, 'EMAIL', body, this.cipher));
  }
  /**
   * Sends what is queued through the franchise's own channel settings and archives old notifications. Without a stored credential nothing is sent and the answer says so. This is the
   * manual form of the job; the scheduler (M16) will call the same code.
   */
  @Post('notifications/dispatch') @HttpCode(200) @RequirePermission('comms.channel.manage') dispatch(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.dispatch', async (tx) => ({
      dispatch: await dispatchQueued(tx, this.cipher ? channelSender(tx, this.cipher, realFetch) : null),
      archive: await archiveOld(tx),
      providerConfigured: this.cipher !== null,
    }));
  }

  // ---- UC-245 in-app notification centre (own notifications only) -------------------------------------------------------------------------------------------------------
  @Get('notifications') @RequirePermission('comms.notification.self') inbox(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ unread?: string; category?: string; limit?: string; offset?: string }>(q, ['unread', 'category', 'limit', 'offset']);
    return this.read(req, (tx) =>
      listNotifications(tx, this.me(req), {
        unreadOnly: f.unread === 'true' || f.unread === '1',
        ...(f.category ? { category: f.category } : {}),
        ...(whole('limit', f.limit) !== undefined ? { limit: whole('limit', f.limit)! } : {}),
        ...(whole('offset', f.offset) !== undefined ? { offset: whole('offset', f.offset)! } : {}),
      }),
    );
  }
  @Get('notifications/unread-count') @RequirePermission('comms.notification.self') unread(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ unread: await unreadCount(tx, this.me(req)) }));
  }
  @Get('notifications/digest') @RequirePermission('comms.notification.self') digest(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await dailyDigest(tx, this.me(req)) }));
  }
  @Post('notifications/read-all') @HttpCode(200) @RequirePermission('comms.notification.self') readAll(
    @Req() req: AuthedRequest,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.notification.read_all', (tx) => markAllRead(tx, this.me(req)));
  }
  @Post('notifications/:id/read') @HttpCode(200) @RequirePermission('comms.notification.self') read1(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.notification.read', (tx) => markRead(tx, this.me(req), id), { id });
  }

  // ---- UC-246 alert rules ---------------------------------------------------------------------------------------------------------------------------------------------------
  @Get('notifications/rules') @RequirePermission('comms.rules.manage') rules(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res) {
    // the first read creates the franchise's default rules, so this read is a write for a new franchise
    return this.write(req, res, 'comms.rules.defaults', (tx) => listRules(tx));
  }
  @Put('notifications/rules') @RequirePermission('comms.rules.manage') putRules(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.rules.save', (tx) => saveRules(tx, body));
  }

  // ---- UC-248 delivery logs and opt-outs ---------------------------------------------------------------------------------------------------------------------------------
  @Get('notifications/logs') @RequirePermission('comms.log.view') logs(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ status?: string; channel?: string; campaignId?: string; q?: string; from?: string; to?: string; limit?: string; offset?: string }>(
      q,
      ['status', 'channel', 'campaignId', 'q', 'from', 'to', 'limit', 'offset'],
    );
    const { limit, offset, ...rest } = f;
    for (const k of ['from', 'to'] as const) if (rest[k] !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(rest[k]!)) throw bad(k, 'must be a date (YYYY-MM-DD)');
    return this.read(req, (tx) =>
      listLogs(tx, {
        ...rest,
        ...(whole('limit', limit) !== undefined ? { limit: whole('limit', limit)! } : {}),
        ...(whole('offset', offset) !== undefined ? { offset: whole('offset', offset)! } : {}),
      }),
    );
  }
  @Post('notifications/logs/:id/resend') @HttpCode(200) @RequirePermission('comms.log.view') resend(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.message.resend', (tx) => resendFailed(tx, id), { id });
  }
  @Get('notifications/opt-outs') @RequirePermission('comms.log.view') optOuts(@Req() req: AuthedRequest, @Query() q: unknown) {
    const f = singleValued<{ channel?: string }>(q, ['channel']);
    return this.read(req, async (tx) => ({ items: await listOptOuts(tx, f) }));
  }
  @Post('notifications/opt-outs') @RequirePermission('comms.log.view') postOptOut(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'comms.opt_out.add', (tx) => addOptOut(tx, body));
  }
  @Post('notifications/opt-outs/:id/remove') @HttpCode(200) @RequirePermission('comms.channel.manage') delOptOut(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.opt_out.remove', (tx) => removeOptOut(tx, id, obj(body).note), { id });
  }

  // ---- UC-247 campaigns ---------------------------------------------------------------------------------------------------------------------------------------------------
  /** The customers of the campaign's segment (M08 UC-156), as the API reads them; M14 then applies consent, opt-out and address rules. */
  private async members(tx: Parameters<Parameters<typeof withTenant>[2]>[0], body: Record<string, unknown>) {
    const segmentId = body.segmentId;
    if (typeof segmentId !== 'string' || !UUID_RE.test(segmentId)) throw bad('segmentId', 'a segment id is required');
    const { members } = await segmentMembers(tx, segmentId, segmentFacts);
    return members.map((m) => ({ id: m.id, mobile: m.mobile }));
  }
  @Post('campaigns/preview') @HttpCode(200) @RequirePermission('comms.campaign.manage') campaignPreview(@Req() req: AuthedRequest, @Body() body: unknown) {
    return this.read(req, async (tx) => createCampaign(tx, body, await this.members(tx, obj(body)), { previewOnly: true }));
  }
  @Post('campaigns') @RequirePermission('comms.campaign.manage') postCampaign(
    @Req() req: AuthedRequest,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    res.status(201);
    return this.write(req, res, 'comms.campaign.create', async (tx) => createCampaign(tx, body, await this.members(tx, obj(body))));
  }
  @Get('campaigns') @RequirePermission('comms.campaign.manage') campaigns(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => ({ items: await listCampaigns(tx) }));
  }
  @Get('campaigns/:id') @RequirePermission('comms.campaign.manage') campaign(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getCampaign(tx, id));
  }
  @Post('campaigns/:id/approve') @HttpCode(200) @RequirePermission('comms.campaign.approve') approveCamp(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.campaign.approve', (tx) => approveCampaign(tx, id), { id });
  }
  @Post('campaigns/:id/send') @HttpCode(200) @RequirePermission('comms.campaign.manage') sendCamp(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.campaign.send', (tx) => sendCampaignBatch(tx, id), { id });
  }
  @Post('campaigns/:id/cancel') @HttpCode(200) @RequirePermission('comms.campaign.manage') cancelCamp(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Res({ passthrough: true }) res: Res,
  ) {
    return this.write(req, res, 'comms.campaign.cancel', (tx) => cancelCampaign(tx, id), { id });
  }
  @Get('campaigns/:id/report') @RequirePermission('comms.campaign.manage') campReport(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => campaignReport(tx, id));
  }

  // ---- provider webhooks (no login: the franchise is in the URL and the signature proves it) ----------------------------------------------------------------------------------
  private async webhookTenant(tenantId: string): Promise<RequestContext> {
    if (!UUID_RE.test(tenantId)) throw new DomainError('NOT_FOUND', 'not found');
    await this.gate.assertActive(tenantId).catch(() => {
      throw new DomainError('NOT_FOUND', 'not found');
    });
    return { tenantId, actorId: null, correlationId: 'webhook' };
  }
  private async receive(
    req: RawReq,
    tenantId: string,
    channel: 'WHATSAPP' | 'SMS',
    provider: string,
    header: string,
    parse: (payload: unknown) => ReturnType<typeof parseWhatsAppWebhook>,
  ) {
    const ctx = await this.webhookTenant(tenantId);
    const raw = req.rawBody;
    if (!raw || !this.cipher) throw new DomainError('UNAUTHENTICATED', 'invalid signature');
    return withTenant(this.pool, ctx, async (tx) => {
      const cfg = await channelSecrets(tx, channel, this.cipher);
      if (!cfg?.webhookSecret || !verifySignature(cfg.webhookSecret, raw, first(req.headers[header])))
        throw new DomainError('UNAUTHENTICATED', 'invalid signature');
      const parsed = parse(req.body);
      const delivery = await applyDeliveryReports(tx, provider, parsed.reports);
      let optedOut = 0;
      for (const i of parsed.inbound) if ((await handleInbound(tx, channel, i.from, i.text)).optedOut) optedOut++;
      return { received: parsed.reports.length + parsed.inbound.length, delivery, optedOut };
    });
  }
  /** WhatsApp subscription handshake: the provider calls this once with the verify token set in the channel settings. */
  @Public() @Get('webhooks/whatsapp/:tenantId') async whatsappVerify(
    @Param('tenantId') tenantId: string,
    @Query() q: Record<string, string>,
    @Res({ passthrough: true }) res: Res,
  ) {
    const ctx = await this.webhookTenant(tenantId);
    const cfg = this.cipher ? await withTenant(this.pool, ctx, (tx) => channelSecrets(tx, 'WHATSAPP', this.cipher)) : null;
    const challenge = cfg
      ? webhookChallenge({ mode: q['hub.mode'], token: q['hub.verify_token'], challenge: q['hub.challenge'] }, String(cfg.settings.verifyToken ?? ''))
      : null;
    if (challenge === null) throw new DomainError('FORBIDDEN', 'verification failed');
    res.setHeader('Content-Type', 'text/plain');
    return challenge;
  }
  @Public() @Post('webhooks/whatsapp/:tenantId') @HttpCode(200) whatsapp(@Req() req: RawReq, @Param('tenantId') tenantId: string) {
    return this.receive(req, tenantId, 'WHATSAPP', 'whatsapp', 'x-hub-signature-256', parseWhatsAppWebhook);
  }
  @Public() @Post('webhooks/sms/:provider/:tenantId') @HttpCode(200) sms(
    @Req() req: RawReq,
    @Param('provider') provider: string,
    @Param('tenantId') tenantId: string,
  ) {
    if (!/^[a-z0-9_-]{2,40}$/i.test(provider)) throw new DomainError('NOT_FOUND', 'not found');
    return this.receive(req, tenantId, 'SMS', provider.toLowerCase(), 'x-signature', parseSmsWebhook);
  }
}
