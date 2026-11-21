// Franchise-scope Identity & Access API (M02): users, roles, permission matrix, role limits, approvals. Thin adapters over #identity; tenant comes ONLY from the
// verified token, every route declares a permission, every mutation requires an Idempotency-Key and runs in one tenant transaction (audit + outbox included).
import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { DomainError, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import { ROLE_PERMISSIONS } from '#authz';
import { toRequestContext } from '#auth';
import type { Pool } from '#db';
import {
  createRole,
  createUser,
  deactivateUser,
  decideApproval,
  deleteRole,
  getUser,
  listApprovals,
  listPermissions,
  listRoles,
  getUserAccess,
  listUsers,
  setUserAccess,
  reactivateUser,
  renameRole,
  setRoleLimits,
  setRolePermissions,
  updateUser,
} from '#identity';
import type { BranchDirectory } from '#identity';
import { parseExpectedVersion } from '#platform';
import type { AccessResolver } from './access-resolver.ts';
import { RequirePermission, requireFreshAuth, singleValued } from './http.ts';
import type { AuthedRequest } from './http.ts';
import { readIdempotencyKey, runIdempotent } from './idempotency.ts';
import { ACCESS_RESOLVER, BRANCH_DIRECTORY, PG_POOL } from './tokens.ts';

interface Res {
  status(n: number): unknown;
  setHeader(k: string, v: string): void;
}
const pathOf = (req: AuthedRequest): string => req.url.split('?')[0] ?? req.url;
const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});

@Controller()
export class IdentityController {
  private readonly pool: Pool;
  private readonly access: AccessResolver;
  private readonly branches: BranchDirectory;
  constructor(@Inject(PG_POOL) pool: Pool, @Inject(ACCESS_RESOLVER) access: AccessResolver, @Inject(BRANCH_DIRECTORY) branches: BranchDirectory) {
    this.pool = pool;
    this.access = access;
    this.branches = branches;
  }

  private ctx(req: AuthedRequest): RequestContext {
    return toRequestContext(req.subject!, req.correlationId ?? 'unknown');
  }
  /** What the caller may delegate: his own resolved permissions (directory) or, transitionally, those of his token roles. */
  private actor(req: AuthedRequest): ReadonlySet<string> {
    const s = req.subject!;
    return new Set(s.permissions ?? s.roles.flatMap((r) => ROLE_PERMISSIONS[r] ?? []));
  }
  private read<T>(req: AuthedRequest, fn: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T>): Promise<T> {
    return withTenant(this.pool, this.ctx(req), fn);
  }
  /** Runs a mutation once per Idempotency-Key and drops cached permissions of this franchise on this instance (other replicas converge within the TTL). */
  private async write<T>(
    req: AuthedRequest,
    res: Res,
    scope: string,
    work: (tx: Parameters<Parameters<typeof withTenant>[2]>[0]) => Promise<T>,
    extra?: unknown,
  ): Promise<T> {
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
  private version(req: AuthedRequest, body: Record<string, unknown>): number {
    const h = req.headers['if-match'];
    return parseExpectedVersion(Array.isArray(h) ? h[0] : (h ?? body.expectedVersion));
  }

  // ---- users (UC-027, UC-030) -------------------------------------------------------------------------------------------------------------
  @Get('users')
  @RequirePermission('identity.user.manage')
  users(@Req() req: AuthedRequest, @Query() q: unknown) {
    return this.read(req, (tx) => listUsers(tx, singleValued(q, ['status', 'q', 'limit', 'cursor', 'order'])));
  }
  @Get('users/:id')
  @RequirePermission('identity.user.manage')
  user(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getUser(tx, id));
  }
  /** What one person can do: the role's permissions plus the extra grants and removals set for this person (the Access control screen). */
  @Get('users/:id/access')
  @RequirePermission('identity.user.manage')
  userAccess(@Req() req: AuthedRequest, @Param('id') id: string) {
    return this.read(req, (tx) => getUserAccess(tx, id));
  }
  /** Sets what one person can do. `permissions` is the wanted set; the server stores only the difference from the role. */
  @Put('users/:id/access')
  @RequirePermission('identity.user.manage')
  setAccess(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    readIdempotencyKey(req.headers);
    const wanted = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).permissions : undefined;
    return this.write(req, res, 'identity.user.access', async (tx) => {
      const me = await tx.query<{ id: string }>(`SELECT id FROM identity.user_account WHERE keycloak_sub::text = $1`, [req.subject!.userId]);
      return setUserAccess(tx, this.actor(req), me.rows[0]?.id ?? null, id, wanted);
    });
  }
  @Post('users')
  @RequirePermission('identity.user.manage')
  createUserRoute(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    readIdempotencyKey(req.headers);
    return this.write(req, res, 'identity.user.create', (tx) => createUser(tx, { branches: this.branches }, this.actor(req), body));
  }
  @Patch('users/:id')
  @RequirePermission('identity.user.manage')
  async patchUser(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b);
    const { expectedVersion: _v, ...patch } = b;
    return this.write(req, res, 'identity.user.update', (tx) => updateUser(tx, { branches: this.branches }, this.actor(req), id, patch, expected), {
      expected,
    });
  }
  @Post('users/:id\\:deactivate')
  @HttpCode(200)
  @RequirePermission('identity.user.manage')
  deactivate(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    requireFreshAuth(req);
    const raw = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).reason : undefined;
    const reason = typeof raw === 'string' ? raw.trim() : '';
    if (reason.length < 10 || reason.length > 500)
      throw new DomainError('VALIDATION_FAILED', 'reason: is required: 10-500 characters', {
        errors: [{ field: 'reason', message: 'is required: 10-500 characters' }],
      });
    return this.write(req, res, 'identity.user.deactivate', (tx) => deactivateUser(tx, id, undefined, reason));
  }
  @Post('users/:id\\:reactivate')
  @HttpCode(200)
  @RequirePermission('identity.user.manage')
  reactivate(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    return this.write(req, res, 'identity.user.reactivate', (tx) => reactivateUser(tx, id));
  }

  // ---- roles, permission matrix, limits (UC-028, UC-029, UC-034) ---------------------------------------------------------------------------
  @Get('permissions')
  @RequirePermission('identity.role.manage')
  async permissions(@Req() req: AuthedRequest) {
    return { items: await this.read(req, (tx) => listPermissions(tx)) };
  }
  @Get('roles')
  @RequirePermission('identity.role.manage')
  async roles(@Req() req: AuthedRequest) {
    return { items: await this.read(req, (tx) => listRoles(tx)) };
  }
  @Post('roles')
  @RequirePermission('identity.role.manage')
  roleCreate(@Req() req: AuthedRequest, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    return this.write(req, res, 'identity.role.create', (tx) => createRole(tx, this.actor(req), b));
  }
  @Patch('roles/:id')
  @RequirePermission('identity.role.manage')
  rolePatch(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b);
    return this.write(req, res, 'identity.role.rename', (tx) => renameRole(tx, id, b.name, expected), { expected });
  }
  @Delete('roles/:id')
  @HttpCode(204)
  @RequirePermission('identity.role.manage')
  async roleDelete(@Req() req: AuthedRequest, @Param('id') id: string, @Res({ passthrough: true }) res: Res) {
    await this.write(req, res, 'identity.role.delete', async (tx) => {
      await deleteRole(tx, id);
      return { deleted: true };
    });
  }
  @Put('roles/:id/permissions')
  @RequirePermission('identity.role.manage')
  rolePermissions(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b);
    return this.write(req, res, 'identity.role.permissions', (tx) => setRolePermissions(tx, this.actor(req), id, b.permissions, expected), { expected });
  }
  @Put('roles/:id/limits')
  @RequirePermission('identity.role.manage')
  roleLimits(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    const b = obj(body);
    const expected = this.version(req, b);
    return this.write(req, res, 'identity.role.limits', (tx) => setRoleLimits(tx, id, b, expected), { expected });
  }

  // ---- approvals (UC-034) -----------------------------------------------------------------------------------------------------------------
  @Get('approvals')
  @RequirePermission('identity.approval.review')
  async approvals(@Req() req: AuthedRequest, @Query() q: unknown) {
    const { status } = singleValued<{ status?: string }>(q, ['status']);
    return { items: await this.read(req, (tx) => listApprovals(tx, status)) };
  }
  @Post('approvals/:id\\:approve')
  @HttpCode(200)
  @RequirePermission('identity.approval.review')
  approve(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.decide(req, res, id, 'APPROVED', body);
  }
  @Post('approvals/:id\\:reject')
  @HttpCode(200)
  @RequirePermission('identity.approval.review')
  reject(@Req() req: AuthedRequest, @Param('id') id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Res) {
    return this.decide(req, res, id, 'REJECTED', body);
  }
  private decide(req: AuthedRequest, res: Res, id: string, d: 'APPROVED' | 'REJECTED', body: unknown) {
    const b = obj(body);
    if (typeof b.payloadHash !== 'string')
      throw new DomainError('VALIDATION_FAILED', 'payloadHash: is required', {
        errors: [{ field: 'payloadHash', message: 'is required: the hash of the request you reviewed' }],
      });
    const note = typeof b.note === 'string' ? b.note : undefined;
    return this.write(
      req,
      res,
      `identity.approval.${d}`,
      async (tx) => (await decideApproval(tx, this.actor(req), id, d, { expectedPayloadHash: b.payloadHash as string, ...(note ? { note } : {}) })).approval,
    );
  }
}
