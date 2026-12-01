// Platform Console API (M01). PLATFORM scope only: every route requires a tenant-less platform token (mixed-scope tokens are rejected at verification) and an
// explicit permission. Controllers are thin adapters: parse HTTP -> call the #platform module -> map the result. No business rule lives here.
import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import type { PlatformContext } from '#kernel';
import {
  createFirstAdmin,
  findOwnerAccount,
  findPrimaryAdmin,
  idpUsername,
  linkIdentity,
  listPermissions,
  OPT_IN_PERMISSIONS,
  reactivateUser,
} from '#identity';
import type { IdentityProvider } from '#identity';
import { decide } from '#authz';
import { toPlatformContext } from '#auth';
import { log } from '#observability';
import type { Pool } from '#db';
import {
  adminLoginsFor,
  adminPasswordIssuedAt,
  assignSubscription,
  markOwnerPasswordChanged,
  revealAdminPassword,
  saveAdminLogin,
  setAdminLoginState,
  createAnnouncement,
  endSupportAccess,
  listAnnouncements,
  publishAnnouncement,
  requestSupportAccess,
  setBranding,
  terminateFranchise,
  useSupportAccess,
  withdrawAnnouncement,
  createFranchise,
  getFranchiseFeatures,
  setFranchiseFeatures,
  createPlan,
  createVersion,
  getFranchise,
  getPlan,
  listFranchises,
  listPlans,
  parseAssignSubscription,
  parseCreateFranchise,
  parseExpectedVersion,
  publishVersion,
  queryAudit,
  reactivateFranchise,
  recordAdminCredentialsIssued,
  retirePlan,
  retireVersion,
  runProvisioning,
  suspendFranchise,
  updateDraftVersion,
  updateFranchise,
} from '#platform';
import type { AuditQuery, ListQuery, ProvisionerRegistry, Sealer } from '#platform';
import { RequirePermission, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { readIdempotencyKey, requestHash } from './idempotency.ts';
import type { TenantGate } from './tenant-gate.ts';
import { temporaryPassword } from './temp-password.ts';
import type { AccessResolver } from './access-resolver.ts';
import { ACCESS_RESOLVER, IDP, KYC_CIPHER, PG_POOL, PLATFORM_POOL, PROVISIONERS, TENANT_GATE } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}

const pathOf = (req: AuthedRequest): string => req.url.split('?')[0] ?? req.url;

/** What the console shows right after a franchise is created (or when the login is re-issued): the sign-in id and a one-time password, shown once. */
export type AdminCredentials =
  | { status: 'READY'; loginId: string; temporaryPassword: string; mustChangePassword: true }
  | { status: 'FAILED' | 'NOT_AVAILABLE'; loginId: string | null; reason: string };

@Controller('platform')
export class PlatformController {
  private readonly platform: Pool;
  private readonly app: Pool;
  private readonly registry: ProvisionerRegistry;
  private readonly idp: IdentityProvider | null;
  private readonly gate: TenantGate;
  /** Seals the issued one-time password of a franchise's first admin (same key as the other sealed data); null = the password is not kept. */
  private readonly vault: Sealer | null;
  private readonly access: AccessResolver;
  constructor(
    @Inject(PLATFORM_POOL) platform: Pool,
    @Inject(PG_POOL) app: Pool,
    @Inject(PROVISIONERS) registry: ProvisionerRegistry,
    @Inject(TENANT_GATE) gate: TenantGate,
    @Inject(IDP) idp: IdentityProvider | null,
    @Inject(KYC_CIPHER) vault: Sealer | null,
    @Inject(ACCESS_RESOLVER) access: AccessResolver,
  ) {
    this.access = access;
    this.vault = vault;
    this.idp = idp;
    this.platform = platform;
    this.app = app;
    this.registry = registry;
    this.gate = gate;
  }

  // ---- helpers -------------------------------------------------------------------------------------------------------------------------------
  private ctx(req: AuthedRequest): PlatformContext {
    return toPlatformContext(req.subject!, req.correlationId ?? 'unknown');
  }
  private idem(req: AuthedRequest, extra?: unknown) {
    return {
      key: readIdempotencyKey(req.headers),
      requestHash: requestHash(req.method, pathOf(req), extra === undefined ? req.body : { body: req.body, extra }),
    };
  }
  private pii(req: AuthedRequest): boolean {
    return decide(req.subject!, 'platform.franchise.pii').allow;
  }
  private replay(res: Res, replayed: boolean): void {
    if (replayed) res.setHeader('Idempotent-Replay', 'true');
  }

  // ---- franchises (UC-001..008) -------------------------------------------------------------------------------------------------------------
  /** UC-001 + UC-002 + UC-003. 201 when the franchise is ACTIVE; 202 when provisioning has not completed (franchise stays DRAFT and unusable; retry resumes). */
  @Post('franchises')
  @RequirePermission('platform.franchise.create')
  async create(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const ctx = this.ctx(req);
    const idem = this.idem(req);
    const input = parseCreateFranchise(body);
    const r = await createFranchise({ platform: this.platform, app: this.app }, ctx, idem, input, this.registry, (i) =>
      this.assertEmailFree(i.contact.email, ctx.correlationId),
    );
    this.replay(res, r.replayed);
    // A new franchise starts with the Administration menu (users, roles, security, documents) and the Settings screen, where its admin finds Access control for their own staff: the platform administrator then gives it the rest on the Access control screen.
    if (!r.replayed && r.provisioning.status === 'READY') {
      const cat = await withTenant(this.app, { tenantId: r.created.tenantId, actorId: null, correlationId: ctx.correlationId }, (tx) => listPermissions(tx));
      const start = cat.filter((p) => p.code.startsWith('identity.') || p.code.startsWith('org.document.') || p.code === 'org.config.view').map((p) => p.code);
      await setFranchiseFeatures(this.platform, ctx, r.created.tenantId, start, new Set(cat.map((p) => p.code)));
    }
    // The first admin gets a login right away: an id and a one-time password, returned once so the console can show them. A replay never shows it again.
    const adminCredentials =
      !r.replayed && r.provisioning.status === 'READY' ? await this.issueAdminLogin(ctx, r.created.tenantId, r.created.code, input.contact, 'CREATED') : null;
    const detail = await getFranchise(this.platform, ctx, r.created.tenantId, this.registry, { pii: this.pii(req) });
    res.setHeader('ETag', `"${detail.version}"`);
    res.setHeader('Location', `/api/v1/platform/franchises/${r.created.tenantId}`);
    res.status(r.provisioning.status === 'READY' ? (r.replayed ? 200 : 201) : 202);
    return adminCredentials ? { ...detail, adminCredentials } : detail;
  }

  /**
   * The first admin's e-mail must not belong to another account, or the login cannot be made: refuse before anything is created. A connected identity provider
   * that cannot be asked (error, or no answer in 5 s) also refuses: an unchecked e-mail is not a free one. With no provider connected there is nothing to ask.
   */
  private async assertEmailFree(email: string, correlationId: string): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    let taken: boolean;
    try {
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('no answer in time')), 5_000);
      });
      taken = (await Promise.race([this.idp?.emailExists?.(email), late])) ?? false;
    } catch (e) {
      log('warn', 'could not check whether the admin e-mail is already used', { correlationId, error: String((e as Error)?.message ?? e).slice(0, 200) });
      throw new DomainError('IDP_UNAVAILABLE', 'Could not check the e-mail right now. Nothing was created; try again in a moment', { field: 'contact.email' });
    } finally {
      clearTimeout(timer);
    }
    if (taken) throw new DomainError('DUPLICATE', 'Email already exists', { field: 'contact.email' });
  }

  /**
   * Creates (or finds) the first Franchise Admin, the identity-provider account and a one-time password. Never throws: a franchise is created either way, and a failure is
   * reported to the console (and written to the audit trail) so the operator can use "Issue a new login" later.
   */
  private async issueAdminLogin(
    ctx: PlatformContext,
    tenantId: string,
    code: string,
    contact: { fullName: string; mobile: string; email: string },
    how: 'CREATED' | 'REISSUED',
  ): Promise<AdminCredentials> {
    const tctx = { tenantId, actorId: null, correlationId: ctx.correlationId };
    let loginId: string | null = null;
    try {
      const admin = await withTenant(this.app, tctx, (tx) =>
        createFirstAdmin(tx, { fullName: contact.fullName, mobile: contact.mobile, email: contact.email }),
      );
      loginId = idpUsername(admin.username, code);
      const idp = this.idp;
      if (!idp?.setTemporaryPassword) {
        await recordAdminCredentialsIssued(this.platform, ctx, tenantId, 'FAILED', { loginId, reason: 'identity provider not connected' });
        return {
          status: 'NOT_AVAILABLE',
          loginId,
          reason: 'The identity provider is not connected, so no password could be set. The admin account exists; connect the provider and issue a new login.',
        };
      }
      let sub = (await withTenant(this.app, tctx, (tx) => findPrimaryAdmin(tx)))?.sub ?? null;
      if (!sub) {
        sub = (await idp.createUser({ username: loginId, email: contact.email, fullName: contact.fullName, mobile: contact.mobile, tenantId })).sub;
        await withTenant(this.app, tctx, (tx) => linkIdentity(tx, admin.userId, sub!));
      }
      const password = temporaryPassword();
      await idp.setTemporaryPassword(sub, password);
      await saveAdminLogin(this.platform, ctx, tenantId, loginId, password, this.vault);
      await recordAdminCredentialsIssued(this.platform, ctx, tenantId, how, { loginId, stored: this.vault !== null });
      return { status: 'READY', loginId, temporaryPassword: password, mustChangePassword: true };
    } catch (e) {
      const reason = e instanceof Error ? e.message.slice(0, 200) : 'unknown error';
      await recordAdminCredentialsIssued(this.platform, ctx, tenantId, 'FAILED', { loginId, reason }).catch(() => undefined);
      return {
        status: 'FAILED',
        loginId,
        reason: `The login could not be created (${reason}). The franchise is created; use "Issue a new login" to try again.`,
      };
    }
  }

  /** Re-issues the first admin's login with a new one-time password (the old password stops working). For a franchise that is ACTIVE or SUSPENDED. */
  @Post('franchises/:id\\:issue-admin-login')
  @RequirePermission('platform.franchise.update')
  async issueAdminLoginRoute(@Req() req: AuthedRequest, @Param('id') id: string): Promise<AdminCredentials> {
    const ctx = this.ctx(req);
    const f = await getFranchise(this.platform, ctx, id, this.registry, { pii: true });
    if (f.status !== 'ACTIVE' && f.status !== 'SUSPENDED')
      throw new DomainError('INVALID_TRANSITION', 'a login can only be issued for an active or suspended franchise');
    if (!f.contact?.fullName || !f.contact.mobile) throw new DomainError('VALIDATION_FAILED', 'the franchise has no admin contact to create a login for');
    return this.issueAdminLogin(ctx, f.id, f.code, { fullName: f.contact.fullName, mobile: f.contact.mobile, email: f.contact.email ?? '' }, 'REISSUED');
  }

  /**
   * Asks the identity provider whether the owner has chosen their own password since the console issued one; if so the issued password is wiped and only the date is kept.
   * Never throws into a page: an identity provider that is down simply leaves things as they were.
   */
  private async syncOwnerPassword(ctx: PlatformContext, tenantId: string): Promise<void> {
    const idp = this.idp;
    if (!idp?.passwordSetAt) return;
    const issued = await adminPasswordIssuedAt(this.platform, ctx, tenantId);
    if (!issued || issued.changed) return;
    const owner = await withTenant(this.app, { tenantId, actorId: null, correlationId: ctx.correlationId }, (tx) => findOwnerAccount(tx));
    if (!owner?.sub) return;
    const setAt = await idp.passwordSetAt(owner.sub);
    if (setAt && setAt.getTime() > issued.issuedAt.getTime() + 2000) await markOwnerPasswordChanged(this.platform, ctx, tenantId, setAt);
  }

  /** Shows the owner's login id and the password the console issued (until the owner chooses their own). Needs the permission that unmasks franchise contact data; every look is audited. */
  @Get('franchises/:id/admin-login')
  @RequirePermission('platform.franchise.pii')
  async adminLoginRoute(@Req() req: AuthedRequest, @Param('id') id: string) {
    const ctx = this.ctx(req);
    await getFranchise(this.platform, ctx, id, this.registry, { pii: false }); // 404 for an unknown franchise
    await this.syncOwnerPassword(ctx, id).catch(() => undefined);
    const r = await revealAdminPassword(this.platform, ctx, id, this.vault);
    return { adminLogin: r.login, password: r.password, vaultOn: this.vault !== null };
  }

  /** The owner switched their own account off; the console switches it back on. The same login id and password work again. */
  @Post('franchises/:id\\:activate-admin')
  @HttpCode(200)
  @RequirePermission('platform.franchise.update')
  async activateAdminRoute(@Req() req: AuthedRequest, @Param('id') id: string) {
    const ctx = this.ctx(req);
    const f = await getFranchise(this.platform, ctx, id, this.registry, { pii: false });
    if (f.status !== 'ACTIVE' && f.status !== 'SUSPENDED')
      throw new DomainError('INVALID_TRANSITION', 'the admin account can only be switched on for an active or suspended franchise');
    const tctx = { tenantId: id, actorId: null, correlationId: ctx.correlationId };
    const owner = await withTenant(this.app, tctx, (tx) => findOwnerAccount(tx));
    if (!owner) throw new DomainError('NOT_FOUND', 'this franchise has no admin account');
    if (owner.status !== 'DEACTIVATED') throw new DomainError('INVALID_TRANSITION', 'the admin account is not deactivated');
    await withTenant(this.app, tctx, (tx) => reactivateUser(tx, owner.userId));
    if (owner.sub && this.idp) await this.idp.setEnabled(owner.sub, true);
    await setAdminLoginState(this.platform, ctx, id, 'ACTIVE');
    return { adminLogin: (await adminLoginsFor(this.platform, ctx, [id])).get(id) ?? null };
  }

  /**
   * What the franchise may use: the permission catalogue and the codes allowed. A franchise nobody has restricted yet is shown as allowed everything (that is what it has).
   * This is the replacement for choosing a plan: the people of the franchise only ever see, and can only ever do, what is ticked here.
   */
  @Get('franchises/:id/access')
  @RequirePermission('platform.franchise.read')
  async franchiseAccess(@Req() req: AuthedRequest, @Param('id') id: string) {
    const ctx = this.ctx(req);
    const f = await getFranchise(this.platform, ctx, id, this.registry, { pii: false });
    const cat = await withTenant(this.app, { tenantId: id, actorId: null, correlationId: ctx.correlationId }, (tx) => listPermissions(tx));
    const feats = await getFranchiseFeatures(this.platform, ctx, id);
    return {
      franchise: { id: f.id, displayName: f.displayName, code: f.code, status: f.status },
      restricted: feats.restricted,
      allowed: feats.restricted ? feats.allowed : cat.map((p) => p.code).filter((c) => !OPT_IN_PERMISSIONS.includes(c)),
      catalogue: cat.map((p) => ({ code: p.code, module: p.module, description: p.description, enabled: true })),
    };
  }

  @Put('franchises/:id/access')
  @RequirePermission('platform.franchise.update')
  async setFranchiseAccess(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown) {
    const ctx = this.ctx(req);
    await getFranchise(this.platform, ctx, id, this.registry, { pii: false });
    const wanted = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).permissions : undefined;
    if (!Array.isArray(wanted) || wanted.some((c) => typeof c !== 'string'))
      throw new DomainError('VALIDATION_FAILED', 'permissions: must be a list of permission codes', {
        errors: [{ field: 'permissions', message: 'must be a list of permission codes' }],
      });
    const cat = await withTenant(this.app, { tenantId: id, actorId: null, correlationId: ctx.correlationId }, (tx) => listPermissions(tx));
    const known = new Set(cat.map((p) => p.code));
    const bad = (wanted as string[]).filter((c) => !known.has(c));
    if (bad.length)
      throw new DomainError('VALIDATION_FAILED', `permissions: unknown ${bad[0]}`, {
        errors: bad.map((c) => ({ field: 'permissions', message: `unknown permission ${c}` })),
      });
    const r = await setFranchiseFeatures(this.platform, ctx, id, wanted as string[], known);
    this.access.invalidateTenant(id); // the franchise's people see the change on their next request
    return { restricted: r.restricted, allowed: r.allowed };
  }

  @Get('franchises')
  @RequirePermission('platform.franchise.read')
  async list(@Req() req: AuthedRequest, @Query() query: ListQuery) {
    const ctx = this.ctx(req);
    const list = await listFranchises(this.platform, ctx, singleValued<ListQuery>(query, ['status', 'plan', 'state', 'q', 'sort', 'limit', 'cursor']), {
      pii: this.pii(req),
    });
    // has an owner chosen their own password since? (looked at for the rows still showing an issued one, a few at a time)
    let logins = await adminLoginsFor(
      this.platform,
      ctx,
      list.items.map((i) => i.id),
    );
    const waiting = list.items.filter((i) => logins.get(i.id)?.passwordStatus === 'TEMPORARY').slice(0, 20);
    if (waiting.length) {
      await Promise.allSettled(waiting.map((i) => this.syncOwnerPassword(ctx, i.id)));
      logins = await adminLoginsFor(
        this.platform,
        ctx,
        list.items.map((i) => i.id),
      );
    }
    return { ...list, items: list.items.map((i) => ({ ...i, adminLogin: logins.get(i.id) ?? null })) };
  }

  @Get('franchises/:id')
  @RequirePermission('platform.franchise.read')
  async detail(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    const ctx = this.ctx(req);
    const d = await getFranchise(this.platform, ctx, id, this.registry, { pii: this.pii(req) });
    res.setHeader('ETag', `"${d.version}"`);
    await this.syncOwnerPassword(ctx, id).catch(() => undefined);
    return { ...d, adminLogin: (await adminLoginsFor(this.platform, ctx, [id])).get(id) ?? null };
  }

  /** UC-007. Optimistic locking is mandatory: send the version you read as `If-Match` (or `expectedVersion` in the body). */
  @Patch('franchises/:id')
  @RequirePermission('platform.franchise.update')
  async update(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const header = req.headers['if-match'];
    const fromBody = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).expectedVersion : undefined;
    const expected = parseExpectedVersion(Array.isArray(header) ? header[0] : (header ?? fromBody));
    const { expectedVersion: _drop, ...patch } = (typeof body === 'object' && body !== null && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
    const r = await updateFranchise(this.platform, this.ctx(req), this.idem(req, { expected }), id, patch, expected);
    this.replay(res, r.replayed);
    res.setHeader('ETag', `"${r.result.version}"`);
    return r.result;
  }

  // ---- UC-017 announcements, UC-424 branding, UC-014 support access, UC-009 terminate ----------------------------------------------------
  @Get('announcements')
  @RequirePermission('platform.franchise.read')
  announcements(@Req() req: AuthedRequest) {
    return listAnnouncements(this.platform, this.ctx(req)).then((items) => ({ items }));
  }
  @Post('announcements')
  @RequirePermission('platform.franchise.update')
  async announcementCreate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const r = await createAnnouncement(this.platform, this.ctx(req), this.idem(req), body);
    this.replay(res, r.replayed);
    return r.result;
  }
  @Post('announcements/:id\\:publish')
  @HttpCode(200)
  @RequirePermission('platform.franchise.update')
  async announcementPublish(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    const r = await publishAnnouncement(this.platform, this.ctx(req), this.idem(req), id);
    this.replay(res, r.replayed);
    return r.result;
  }
  @Post('announcements/:id\\:withdraw')
  @HttpCode(200)
  @RequirePermission('platform.franchise.update')
  async announcementWithdraw(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    const r = await withdrawAnnouncement(this.platform, this.ctx(req), this.idem(req), id);
    this.replay(res, r.replayed);
    return r.result;
  }
  @Put('franchises/:id/branding')
  @RequirePermission('platform.franchise.update')
  async branding(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const r = await setBranding(this.platform, this.ctx(req), this.idem(req), id, body);
    this.replay(res, r.replayed);
    return r.result;
  }
  @Post('franchises/:id/support-access')
  @RequirePermission('platform.tenant.view')
  async supportRequest(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const r = await requestSupportAccess(this.platform, this.ctx(req), this.idem(req), id, body);
    this.replay(res, r.replayed);
    return r.result;
  }
  @Get('franchises/:id/support-access/check')
  @RequirePermission('platform.tenant.view')
  supportCheck(@Req() req: AuthedRequest, @Param('id') id: string, @Query('purpose') purpose?: string) {
    return useSupportAccess(this.platform, this.ctx(req), id, purpose ?? 'support look-in');
  }
  @Post('franchises/:id/support-access/:rid\\:end')
  @HttpCode(200)
  @RequirePermission('platform.tenant.view')
  supportEnd(@Req() req: AuthedRequest, @Param('id') id: string, @Param('rid') rid: string) {
    return endSupportAccess(this.platform, this.ctx(req), id, rid);
  }
  @Post('franchises/:id\\:terminate')
  @HttpCode(200)
  @RequirePermission('platform.franchise.suspend')
  async terminate(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const r = await terminateFranchise(this.platform, this.ctx(req), this.idem(req), id, body);
    this.gate.invalidate(id);
    this.replay(res, r.replayed);
    return r.result;
  }

  @Post('franchises/:id\\:suspend')
  @HttpCode(200)
  @RequirePermission('platform.franchise.suspend')
  async suspend(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const r = await suspendFranchise(this.platform, this.ctx(req), this.idem(req), id, body);
    this.gate.invalidate(id);
    this.replay(res, r.replayed);
    return r.result;
  }

  @Post('franchises/:id\\:reactivate')
  @HttpCode(200)
  @RequirePermission('platform.franchise.suspend')
  async reactivate(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const r = await reactivateFranchise(this.platform, this.ctx(req), this.idem(req), id, body);
    this.gate.invalidate(id);
    this.replay(res, r.replayed);
    return r.result;
  }

  /** UC-003 reprovision / resume: runs only the steps that are not DONE yet; never overwrites tenant customisation. */
  @Post('franchises/:id\\:reprovision')
  @HttpCode(200)
  @RequirePermission('platform.franchise.create')
  async reprovision(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    readIdempotencyKey(req.headers); // required on every mutating call (D2709); the operation itself is naturally idempotent
    const ctx = this.ctx(req);
    const outcome = await runProvisioning({ platform: this.platform, app: this.app }, ctx, id, this.registry);
    this.gate.invalidate(id);
    const detail = await getFranchise(this.platform, ctx, id, this.registry, { pii: this.pii(req) });
    res.status(outcome.status === 'READY' ? 200 : 202);
    return detail;
  }

  // ---- subscription & entitlements (UC-011, UC-422) -----------------------------------------------------------------------------------------
  @Put('franchises/:id/subscription')
  @RequirePermission('platform.subscription.manage')
  async assign(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const input = parseAssignSubscription(body);
    if (input.overrides.length > 0 && !decide(req.subject!, 'platform.entitlement.manage').allow) throw new DomainError('FORBIDDEN', 'not permitted');
    const r = await assignSubscription(this.platform, this.ctx(req), this.idem(req), id, input);
    this.replay(res, r.replayed);
    return r.result;
  }

  @Get('franchises/:id/entitlements')
  @RequirePermission('platform.franchise.read')
  async entitlements(@Req() req: AuthedRequest, @Param('id') id: string) {
    const d = await getFranchise(this.platform, this.ctx(req), id, this.registry, { pii: false });
    return { subscription: d.subscription, entitlements: d.entitlements };
  }

  // ---- plans (UC-010) -----------------------------------------------------------------------------------------------------------------------
  @Get('plans')
  @RequirePermission('platform.plan.read')
  async plans(@Req() req: AuthedRequest) {
    return { items: await listPlans(this.platform, this.ctx(req)) };
  }

  @Get('plans/:id')
  @RequirePermission('platform.plan.read')
  async plan(@Req() req: AuthedRequest, @Param('id') id: string) {
    return getPlan(this.platform, this.ctx(req), id);
  }

  @Post('plans')
  @RequirePermission('platform.plan.manage')
  async planCreate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const r = await createPlan(this.platform, this.ctx(req), this.idem(req), body);
    this.replay(res, r.replayed);
    if (r.replayed) res.status(200);
    return r.result;
  }

  @Post('plans/:id/versions')
  @RequirePermission('platform.plan.manage')
  async versionCreate(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const r = await createVersion(this.platform, this.ctx(req), this.idem(req), id, body);
    this.replay(res, r.replayed);
    if (r.replayed) res.status(200);
    return r.result;
  }

  @Put('plans/:id/versions/:versionId')
  @RequirePermission('platform.plan.manage')
  async versionUpdate(
    @Req() req: AuthedRequest,
    @Param('id') id: string,
    @Param('versionId') versionId: string,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: Res,
  ) {
    const r = await updateDraftVersion(this.platform, this.ctx(req), this.idem(req), id, versionId, body);
    this.replay(res, r.replayed);
    return r.result;
  }

  @Post('plans/:id/versions/:versionId\\:publish')
  @HttpCode(200)
  @RequirePermission('platform.plan.manage')
  async versionPublish(@Req() req: AuthedRequest, @Param('id') id: string, @Param('versionId') versionId: string, @Res({ passthrough: true }) res: Res) {
    const r = await publishVersion(this.platform, this.ctx(req), this.idem(req), id, versionId);
    this.replay(res, r.replayed);
    return r.result;
  }

  @Post('plans/:id/versions/:versionId\\:retire')
  @HttpCode(200)
  @RequirePermission('platform.plan.manage')
  async versionRetire(@Req() req: AuthedRequest, @Param('id') id: string, @Param('versionId') versionId: string, @Res({ passthrough: true }) res: Res) {
    const r = await retireVersion(this.platform, this.ctx(req), this.idem(req), id, versionId);
    this.replay(res, r.replayed);
    return r.result;
  }

  @Post('plans/:id\\:retire')
  @HttpCode(200)
  @RequirePermission('platform.plan.manage')
  async planRetire(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    const r = await retirePlan(this.platform, this.ctx(req), this.idem(req), id);
    this.replay(res, r.replayed);
    return r.result;
  }

  // ---- audit (UC-018) -----------------------------------------------------------------------------------------------------------------------
  @Get('audit')
  @RequirePermission('platform.audit.read')
  async audit(@Req() req: AuthedRequest, @Query() query: AuditQuery) {
    return queryAudit(this.platform, this.ctx(req), singleValued<AuditQuery>(query, ['actor', 'action', 'franchiseId', 'from', 'to', 'limit', 'cursor']));
  }
}
