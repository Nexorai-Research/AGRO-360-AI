// Franchise-scope security & self-service API (M02): sessions, logout-all, unlock, MFA reset (IdP-backed), preferences, security policy, devices, security
// events and incidents. Thin adapters over #identity. The tenant and the acting user come ONLY from the verified token; target users are looked up inside the
// caller's franchise (RLS), so another franchise's ids are indistinguishable from missing ones.
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, withTenant, writeAudit } from '#kernel';
import type { RequestContext, Tx } from '#kernel';
import { ROLE_PERMISSIONS } from '#authz';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import {
  addIncidentNote,
  assignIncident,
  createIncident,
  deactivateOwnAccount,
  getIdpSubject,
  idpUsername,
  getIncident,
  getPreferences,
  getSecurityPolicy,
  listAuditEvents,
  listDevices,
  listIncidents,
  listSecurityEvents,
  recordSecurityEvent,
  registerDevice,
  revokeDevice,
  setDevicePermissions,
  transitionIncident,
  updatePreferences,
  updateSecurityPolicy,
} from '#identity';
import type { IdentityProvider } from '#identity';
import { parseExpectedVersion } from '#platform';
import type { AccessResolver } from './access-resolver.ts';
import { RequirePermission, requireFreshAuth, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { withLocations } from './geo.ts';
import { runIdempotent } from './idempotency.ts';
import { ACCESS_RESOLVER, IDP, PG_POOL } from './tokens.ts';

interface Res {
  setHeader(k: string, v: string): void;
}
const pathOf = (req: AuthedRequest): string => req.url.split('?')[0] ?? req.url;
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const maskSession = (ip: string | null): string | null => {
  const v4 = ip ? /^(\d{1,3})\.(\d{1,3})\./.exec(ip) : null;
  return v4 ? `${v4[1]}.${v4[2]}.*.*` : ip ? '***' : null;
};

@Controller()
export class SecurityController {
  private readonly pool: Pool;
  private readonly access: AccessResolver;
  private readonly idp: IdentityProvider | null;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(ACCESS_RESOLVER) access: AccessResolver, @Inject(IDP) idp: IdentityProvider | null) {
    this.pool = pool;
    this.access = access;
    this.idp = idp;
  }

  private ctx(req: AuthedRequest): RequestContext {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }
  private provider(): IdentityProvider {
    if (!this.idp) throw new DomainError('IDP_NOT_CONFIGURED', 'the identity provider is not configured for this deployment');
    return this.idp;
  }
  private perms(req: AuthedRequest): ReadonlySet<string> {
    const s = req.subject!;
    return new Set(s.permissions ?? s.roles.flatMap((r) => ROLE_PERMISSIONS[r] ?? []));
  }
  /** The caller's own directory entry. A caller with no entry (transitional token-role path) has no profile to act on. */
  private async self(tx: Tx, req: AuthedRequest): Promise<{ userId: string; sub: string }> {
    const sub = req.subject!.userId;
    const r = await tx.query<{ id: string }>(`SELECT id FROM identity.user_account WHERE keycloak_sub::text = $1`, [sub]);
    if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'no directory entry for this account');
    return { userId: r.rows[0].id, sub };
  }
  private read<T>(req: AuthedRequest, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(this.pool, this.ctx(req), fn);
  }
  private async write<T>(req: AuthedRequest, res: Res, scope: string, work: (tx: Tx) => Promise<T>, extra?: unknown): Promise<T> {
    const ctx = this.ctx(req);
    const r = await runIdempotent(
      this.pool,
      ctx,
      { headers: req.headers, method: req.method, path: pathOf(req), body: extra === undefined ? req.body : { body: req.body, extra } },
      scope,
      work,
    );
    this.access.invalidateTenant(ctx.tenantId);
    if (r.replayed) res.setHeader('Idempotent-Replay', 'true');
    return r.result;
  }
  private version(req: AuthedRequest, b: Record<string, unknown>): number {
    const h = req.headers['if-match'];
    return parseExpectedVersion(Array.isArray(h) ? h[0] : (h ?? b.expectedVersion));
  }
  private reason(b: Record<string, unknown>): string {
    const r = typeof b.reason === 'string' ? b.reason.trim() : '';
    if (r.length < 10 || r.length > 500)
      throw new DomainError('VALIDATION_FAILED', 'reason: is required: 10-500 characters', {
        errors: [{ field: 'reason', message: 'is required: 10-500 characters' }],
      });
    return r;
  }

  // ---- sessions & logout (UC-022, UC-031) -------------------------------------------------------------------------------------------------
  @Get('auth/sessions')
  @RequirePermission('identity.session.view')
  async sessions(@Req() req: AuthedRequest) {
    const idp = this.provider();
    return { items: (await withLocations(await idp.listSessions(req.subject!.userId))).map((s) => ({ ...s, ip: maskSession(s.ip) })) };
  }
  @Delete('auth/sessions/:id')
  @HttpCode(204)
  @RequirePermission('identity.session.view')
  async revokeOwnSession(@Req() req: AuthedRequest, @Param('id') id: string) {
    const idp = this.provider();
    await idp.revokeSession(req.subject!.userId, id); // a session that is not yours (or gone) is a quiet no-op: nothing about other users is revealed
  }
  /** Logout from every device. Idempotent; revocation is effective for refresh immediately (access tokens expire within their 15-minute lifetime). */
  @Post('auth/logout-all')
  @HttpCode(204)
  @RequirePermission('identity.session.view')
  async logoutAll(@Req() req: AuthedRequest) {
    await this.provider().revokeSessions(req.subject!.userId);
  }
  @Get('users/:id/sessions')
  @RequirePermission('identity.user.manage')
  async userSessions(@Req() req: AuthedRequest, @Param('id') id: string) {
    const sub = await this.read(req, (tx) => getIdpSubject(tx, id));
    if (!sub) throw new DomainError('USER_NOT_LINKED', 'this user has not signed in yet');
    return { items: (await withLocations(await this.provider().listSessions(sub))).map((s) => ({ ...s, ip: maskSession(s.ip) })) };
  }
  @Delete('users/:id/sessions/:sid')
  @HttpCode(204)
  @RequirePermission('identity.user.manage')
  async revokeUserSession(@Req() req: AuthedRequest, @Param('id') id: string, @Param('sid') sid: string) {
    const sub = await this.read(req, async (tx) => {
      const s = await getIdpSubject(tx, id);
      await writeAudit(tx, { action: 'identity.session.revoke', targetType: 'identity.user', targetId: id, detail: { sessionId: sid } });
      return s;
    });
    if (sub) await this.provider().revokeSession(sub, sid);
  }

  // ---- unlock (UC-032), MFA reset (UC-026) -----------------------------------------------------------------------------------------------
  @Post('users/:id\\:unlock')
  @HttpCode(200)
  @RequirePermission('identity.user.manage')
  unlock(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const reason = this.reason(obj(body));
    return this.write(req, res, 'identity.user.unlock', async (tx) => {
      const sub = await getIdpSubject(tx, id);
      if (!sub) throw new DomainError('USER_NOT_LINKED', 'this user has not signed in yet');
      await writeAudit(tx, { action: 'identity.user.unlock', targetType: 'identity.user', targetId: id, detail: { reason } }); // audited BEFORE the IdP call: no action without a record
      await this.provider().unlock(sub);
      return { id, unlocked: true };
    });
  }
  @Post('users/:id\\:reset-2fa')
  @HttpCode(200)
  @RequirePermission('identity.user.manage')
  reset2fa(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    requireFreshAuth(req);
    const reason = this.reason(obj(body));
    return this.write(req, res, 'identity.user.reset2fa', async (tx) => {
      const sub = await getIdpSubject(tx, id);
      if (!sub) throw new DomainError('USER_NOT_LINKED', 'this user has not signed in yet');
      await writeAudit(tx, { action: 'identity.user.reset2fa', targetType: 'identity.user', targetId: id, detail: { reason } });
      const idp = this.provider();
      await idp.resetMfa(sub);
      await idp.revokeSessions(sub);
      return { id, mfaReset: true };
    });
  }

  // ---- preferences (UC-033) & security policy (UC-025/026) --------------------------------------------------------------------------------
  @Get('me/preferences')
  @RequirePermission('identity.session.view')
  prefs(@Req() req: AuthedRequest) {
    return this.read(req, async (tx) => getPreferences(tx, (await this.self(tx, req)).userId));
  }
  @Put('me/preferences')
  @RequirePermission('identity.session.view')
  putPrefs(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'identity.preferences.update', async (tx) => updatePreferences(tx, (await this.self(tx, req)).userId, body));
  }
  /**
   * The web app calls this once after it boots. It records one sign-in per interactive login (told apart by the token's auth_time), so the security centre and the
   * audit trail show when people signed in. The IdP does not push these events to us in this release.
   */
  /**
   * A Franchise Admin switches their own account off (the web asks three times first, with a different message each time; all three must be answered). The platform console sees the
   * account as deactivated and can switch it back on; the same login id and password then work again. The login stops at once: the identity provider disables it and ends its sessions.
   */
  @Post('me/deactivate-account')
  @HttpCode(200)
  @RequirePermission('identity.session.view')
  async deactivateAccount(@Req() req: AuthedRequest, @Res({ passthrough: true }) res: Res, @Body() body: unknown) {
    const b = obj(body);
    if (b.confirmations !== 3)
      throw new DomainError('VALIDATION_FAILED', 'confirmations: all three confirmations are required', {
        errors: [{ field: 'confirmations', message: 'all three confirmations are required' }],
      });
    const out = await this.write(req, res, 'identity.user.self_deactivate', async (tx) => {
      const { userId } = await this.self(tx, req);
      const r = await deactivateOwnAccount(tx, userId);
      const code = (await tx.query<{ code: string }>(`SELECT code FROM platform.tenant WHERE id = shared.current_tenant()`)).rows[0]?.code ?? '';
      // the platform console reads this to show that the owner switched the account off
      await tx.query(
        `INSERT INTO platform.franchise_admin_login (tenant_id, login_id, state, state_changed_at, state_by) VALUES (shared.current_tenant(), $1, 'DEACTIVATED_BY_OWNER', now(), $2)
         ON CONFLICT (tenant_id) DO UPDATE SET state = 'DEACTIVATED_BY_OWNER', state_changed_at = now(), state_by = $2, updated_at = now()`,
        [idpUsername(r.username, code), userId],
      );
      return r;
    });
    if (out.sub && this.idp) {
      await this.idp.setEnabled(out.sub, false).catch(() => undefined);
      await this.idp.revokeSessions(out.sub).catch(() => undefined);
    }
    return { deactivated: true };
  }

  @Post('me/sign-in-seen')
  @HttpCode(200)
  @RequirePermission('identity.session.view')
  signInSeen(@Req() req: AuthedRequest) {
    // read-style transaction, not `write()`: this is called on every app boot and mostly records nothing, so it must not take an idempotency row or flush the tenant's access cache
    return this.read(req, async (tx) => {
      const { userId } = await this.self(tx, req);
      const marker = req.authTime === undefined ? null : String(req.authTime);
      if (marker === null) return { recorded: false };
      // two tabs / a reload and a retry can arrive together: serialise per user and login so only one records it
      await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`signin:${userId}:${marker}`]);
      const seen = await tx.query(`SELECT 1 FROM identity.security_event WHERE type = 'LOGIN_SUCCESS' AND user_id = $1 AND detail->>'authTime' = $2 LIMIT 1`, [
        userId,
        marker,
      ]);
      if (seen.rowCount) return { recorded: false };
      await recordSecurityEvent(tx, {
        type: 'LOGIN_SUCCESS',
        userId,
        ip:
          (req as unknown as { ip?: string; socket?: { remoteAddress?: string } }).ip ??
          (req as unknown as { socket?: { remoteAddress?: string } }).socket?.remoteAddress ??
          null,
        detail: { authTime: marker },
      });
      await writeAudit(tx, { action: 'identity.session.sign_in', targetType: 'identity.user', targetId: userId });
      return { recorded: true };
    });
  }
  @Get('settings/security')
  @RequirePermission('identity.security.manage')
  policy(@Req() req: AuthedRequest) {
    return this.read(req, (tx) => getSecurityPolicy(tx));
  }
  @Put('settings/security')
  @RequirePermission('identity.security.manage')
  putPolicy(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    // 0 = "never customised": the first save sends the version it read (0); every later save sends the current version.
    const h = req.headers['if-match'];
    const raw = String(Array.isArray(h) ? h[0] : (h ?? b.expectedVersion ?? ''))
      .replace(/^W\//, '')
      .replace(/"/g, '')
      .trim();
    if (!/^(0|[1-9][0-9]{0,9})$/.test(raw))
      throw new DomainError('VALIDATION_FAILED', 'expectedVersion: is required', {
        errors: [{ field: 'expectedVersion', message: 'is required (If-Match header or body field)' }],
      });
    const expected = Number(raw);
    return this.write(req, res, 'identity.security.policy', (tx) => updateSecurityPolicy(tx, b, expected), { expected });
  }

  // ---- devices (UC-398, UC-399) -----------------------------------------------------------------------------------------------------------
  /** Registers the CALLER's device. The device key is shown once in this response and never again. */
  @Post('devices')
  @RequirePermission('identity.session.view')
  registerOwnDevice(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'identity.device.register', async (tx) => registerDevice(tx, (await this.self(tx, req)).userId, body));
  }
  @Get('devices')
  @RequirePermission('identity.session.view')
  async devices(@Req() req: AuthedRequest, @Query() q: unknown) {
    const { userId } = singleValued<{ userId?: string }>(q, ['userId']);
    return {
      items: await this.read(req, async (tx) => {
        const me = await this.self(tx, req);
        if (userId !== undefined && userId !== me.userId) {
          if (!this.perms(req).has('identity.user.manage')) throw new DomainError('FORBIDDEN', 'not permitted'); // others' devices need user.manage
          return listDevices(tx, { userId });
        }
        return listDevices(tx, { userId: me.userId });
      }),
    };
  }
  @Post('devices/:id\\:revoke')
  @HttpCode(200)
  @RequirePermission('identity.session.view')
  revokeDeviceRoute(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'identity.device.revoke', async (tx) => {
      const me = await this.self(tx, req);
      const dev = (await listDevices(tx, { deviceId: id }))[0];
      if (!dev) throw new DomainError('NOT_FOUND', 'device not found');
      if (dev.userId !== me.userId && !this.perms(req).has('identity.user.manage')) throw new DomainError('NOT_FOUND', 'device not found'); // not yours: indistinguishable from missing
      return revokeDevice(tx, id, obj(body).reason);
    });
  }
  @Put('devices/:id/permissions')
  @RequirePermission('identity.user.manage')
  devicePermissions(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'identity.device.permissions', (tx) => setDevicePermissions(tx, id, obj(body).permissions));
  }

  // ---- franchise audit trail (read-only) ----------------------------------------------------------------------------------------------------
  @Get('audit')
  @RequirePermission('identity.security.manage')
  audit(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.read(req, (tx) => listAuditEvents(tx, singleValued(q, ['actor', 'action', 'entity', 'from', 'to', 'limit', 'cursor'])));
  }

  // ---- security events & incidents (UC-404, UC-403) ---------------------------------------------------------------------------------------
  @Get('security/events')
  @RequirePermission('identity.security.manage')
  async events(@Req() req: AuthedRequest, @Query() q: unknown) {
    const rows = await this.read(req, (tx) => listSecurityEvents(tx, singleValued(q, ['type', 'userId', 'limit'])));
    // the place comes from the full address; only the masked address and the place leave the server
    const located = await withLocations(rows.map((e) => ({ ...e, ip: e.ipFull })));
    return { items: located.map(({ ipFull: _full, ...e }, i) => ({ ...e, ip: rows[i]!.ip })) };
  }
  /** Ingestion point for IdP / gateway signals (service identity will replace the admin permission when the adapter runs unattended). Runs the anomaly rules. */
  @Post('security/events')
  @RequirePermission('identity.security.manage')
  ingest(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    return this.write(req, res, 'identity.security.event', (tx) =>
      recordSecurityEvent(tx, { type: b.type as string, userId: (b.userId as string | undefined) ?? null, ip: (b.ip as string | undefined) ?? null }),
    );
  }
  @Get('security/incidents')
  @RequirePermission('identity.security.manage')
  async incidents(@Req() req: AuthedRequest, @Query() q: unknown) {
    const { status } = singleValued<{ status?: string }>(q, ['status']);
    return { items: await this.read(req, (tx) => listIncidents(tx, status)) };
  }
  @Get('security/incidents/:id')
  @RequirePermission('identity.security.manage')
  incident(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getIncident(tx, id));
  }
  @Post('security/incidents')
  @RequirePermission('identity.security.manage')
  openIncident(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'identity.incident.open', (tx) => createIncident(tx, body));
  }
  @Post('security/incidents/:id\\:transition')
  @HttpCode(200)
  @RequirePermission('identity.security.manage')
  transition(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b);
    return this.write(req, res, 'identity.incident.transition', (tx) => transitionIncident(tx, id, b.status, expected), { expected });
  }
  @Post('security/incidents/:id\\:assign')
  @HttpCode(200)
  @RequirePermission('identity.security.manage')
  assign(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'identity.incident.assign', (tx) => assignIncident(tx, id, obj(body).assigneeId));
  }
  @Post('security/incidents/:id/notes')
  @RequirePermission('identity.security.manage')
  note(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'identity.incident.note', (tx) => addIncidentNote(tx, id, obj(body).note));
  }
}
