// Customer self-service portal API (M08 UC-159) and the public opt-out link (UC-147). These routes are PUBLIC to the Keycloak gate: a farmer signs in with a mobile OTP, and every request carries a
// portal token that belongs to ONE customer of ONE franchise (`<tenant id>.<random>`; only its hash is stored). Nothing here takes a customer id from the caller: the customer is the token's.
import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import { DomainError, UUID_RE, dec, toFixed, withTenant } from '#kernel';
import type { RequestContext } from '#kernel';
import type { Pool } from '#db';
import { customerLedger, customerOutstanding, receivablesAging } from '#credit';
import { customerPurchases } from '#sales';
import { getCompanyProfile, listPaymentModes } from '#org';
import { applyOptOutLink, readOptOutToken, recordUnstoredDelivery } from '#comms';
import type { MessageSender } from '#comms';
import { getCustomer, getLoyalty, listPlans, portalSessionCustomer, revokePortalSession, startPortalOtp, verifyPortalOtp } from '#customer';
import { Public } from './http.ts';
import type { AuthedRequest } from './http.ts';
import type { TenantGate } from './tenant-gate.ts';
import { COMMS_SECRET, MESSAGE_SENDER, PG_POOL, PLATFORM_POOL, PORTAL_DEV_OTP, TENANT_GATE } from './tokens.ts';

const obj = (b: unknown): Record<string, unknown> => (typeof b === 'object' && b !== null && !Array.isArray(b) ? (b as Record<string, unknown>) : {});
const bad = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const GENERIC = { message: 'If this mobile number is registered, a code has been sent.' };

@Controller()
export class PortalController {
  private readonly pool: Pool;
  private readonly platformPool: Pool;
  private readonly gate: TenantGate;
  private readonly secret: string | null;
  private readonly sender: MessageSender | null;
  private readonly devOtp: boolean;
  constructor(
    @Inject(PG_POOL) pool: Pool,
    @Inject(PLATFORM_POOL) platformPool: Pool,
    @Inject(TENANT_GATE) gate: TenantGate,
    @Inject(COMMS_SECRET) secret: string | null,
    @Inject(MESSAGE_SENDER) sender: MessageSender | null,
    @Inject(PORTAL_DEV_OTP) devOtp: boolean,
  ) {
    this.pool = pool;
    this.platformPool = platformPool;
    this.gate = gate;
    this.secret = secret;
    this.sender = sender;
    this.devOtp = devOtp;
  }
  private key(): string {
    if (!this.secret) throw new DomainError('COMMS_NOT_CONFIGURED', 'the portal needs COMMS_SECRET in this deployment');
    return this.secret;
  }
  private ctx(tenantId: string): RequestContext {
    return { tenantId, actorId: null, correlationId: 'portal' };
  }
  /** The franchise a portal URL / request names, by its code. Unknown and not-active franchises look the same (404). */
  private async tenantByCode(code: unknown): Promise<string> {
    if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{2,40}$/.test(code)) throw bad('franchiseCode', 'is required');
    const r = await this.platformPool.query<{ id: string }>(`SELECT id FROM platform.tenant WHERE lower(code) = lower($1)`, [code]);
    const id = r.rows[0]?.id;
    if (!id) throw new DomainError('NOT_FOUND', 'franchise not found');
    await this.gate.assertActive(id).catch(() => {
      throw new DomainError('NOT_FOUND', 'franchise not found');
    });
    return id;
  }
  /** Authenticates a portal request: returns the franchise and the ONE customer the token belongs to. */
  private async session(req: AuthedRequest): Promise<{ tenantId: string; customerId: string; raw: string }> {
    const h = req.headers.authorization;
    const m = /^Bearer\s+([0-9a-f-]{36})\.([A-Za-z0-9_-]{20,80})$/i.exec(Array.isArray(h) ? (h[0] ?? '') : (h ?? ''));
    if (!m) throw new DomainError('UNAUTHENTICATED', 'sign in again');
    const [, tenantId, raw] = m as unknown as [string, string, string];
    const customerId = await withTenant(this.pool, this.ctx(tenantId), (tx) => portalSessionCustomer(tx, raw, this.key()));
    if (!customerId) throw new DomainError('UNAUTHENTICATED', 'sign in again');
    return { tenantId, customerId, raw };
  }

  // ---- sign-in -------------------------------------------------------------------------------------------------------------------------------------------------------------
  /** Asks for a code. The answer is the same whether or not the number is registered, so numbers cannot be probed. */
  @Public() @Post('portal/auth/otp') @HttpCode(200) async otp(@Body() body: unknown) {
    const b = obj(body);
    const tenantId = await this.tenantByCode(b.franchiseCode);
    const issued = await withTenant(this.pool, this.ctx(tenantId), (tx) => startPortalOtp(tx, { mobile: b.mobile }, this.key()));
    if (!issued) return GENERIC;
    const text = `${issued.code} is your sign-in code. It is valid for 5 minutes. Do not share it.`;
    let delivered = false;
    if (this.sender) {
      // sent directly: the code is never written to the message table
      try {
        await this.sender.send({
          id: issued.customerId,
          channel: 'SMS',
          recipient: String(b.mobile),
          body: text,
          language: 'en',
          idempotencyKey: globalThis.crypto.randomUUID(),
        });
        delivered = true;
      } catch {
        delivered = false;
      }
    }
    await withTenant(this.pool, this.ctx(tenantId), (tx) =>
      recordUnstoredDelivery(tx, {
        customerId: issued.customerId,
        channel: 'SMS',
        purpose: 'TRANSACTIONAL',
        templateKey: 'portal.otp',
        ok: delivered,
        ...(delivered ? {} : { error: 'no message provider is configured' }),
      }),
    );
    // development only: with PORTAL_DEV_OTP the code is returned so the flow can be tried without an SMS gateway. Never enable it in production.
    return this.devOtp ? { ...GENERIC, devCode: issued.code } : GENERIC;
  }
  @Public() @Post('portal/auth/verify') @HttpCode(200) async verify(@Body() body: unknown) {
    const b = obj(body);
    const tenantId = await this.tenantByCode(b.franchiseCode);
    const { franchiseCode: _c, ...rest } = b;
    const r = await withTenant(this.pool, this.ctx(tenantId), (tx) => verifyPortalOtp(tx, rest, this.key(), tenantId));
    return { token: r.token, expiresAt: r.expiresAt };
  }
  @Public() @Post('portal/auth/logout') @HttpCode(204) async logout(@Req() req: AuthedRequest) {
    const s = await this.session(req);
    await withTenant(this.pool, this.ctx(s.tenantId), (tx) => revokePortalSession(tx, s.raw, this.key()));
  }

  // ---- what a farmer sees: their own record only ---------------------------------------------------------------------------------------------------------------------------
  @Public() @Get('portal/me') async me(@Req() req: AuthedRequest) {
    const s = await this.session(req);
    return withTenant(this.pool, this.ctx(s.tenantId), async (tx) => {
      const c = await getCustomer(tx, s.customerId);
      const co = await getCompanyProfile(tx).catch(() => null);
      return {
        name: c.name,
        code: c.code,
        village: c.village,
        language: c.language,
        shop: (co as { legalName?: string; tradeName?: string } | null)?.tradeName ?? (co as { legalName?: string } | null)?.legalName ?? null,
      };
    });
  }
  @Public() @Get('portal/me/invoices') async invoices(@Req() req: AuthedRequest, @Query('limit') limit?: string) {
    const s = await this.session(req);
    return withTenant(this.pool, this.ctx(s.tenantId), async (tx) => ({
      items: await customerPurchases(tx, s.customerId, { limit: Math.min(Number(limit) || 50, 200) }),
    }));
  }
  @Public() @Get('portal/me/ledger') async ledger(@Req() req: AuthedRequest) {
    const s = await this.session(req);
    return withTenant(this.pool, this.ctx(s.tenantId), (tx) => customerLedger(tx, s.customerId, {}));
  }
  @Public() @Get('portal/me/outstanding') async outstanding(@Req() req: AuthedRequest) {
    const s = await this.session(req);
    return withTenant(this.pool, this.ctx(s.tenantId), async (tx) => {
      const asOn = (await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Kolkata')::date, 'YYYY-MM-DD') AS d`)).rows[0]!.d;
      return {
        outstanding: await customerOutstanding(tx, s.customerId),
        aging: (await receivablesAging(tx, asOn, { customerId: s.customerId })).rows[0] ?? null,
      };
    });
  }
  @Public() @Get('portal/me/loyalty') async loyalty(@Req() req: AuthedRequest) {
    const s = await this.session(req);
    return withTenant(this.pool, this.ctx(s.tenantId), (tx) => getLoyalty(tx, s.customerId));
  }
  /** Current crops with their derived stage - the only "advisory" the product can give today (there is no approved knowledge base yet). */
  @Public() @Get('portal/me/crops') async crops(@Req() req: AuthedRequest) {
    const s = await this.session(req);
    return withTenant(this.pool, this.ctx(s.tenantId), async (tx) => ({
      items: (await listPlans(tx, s.customerId)).filter((p) => ['PLANNED', 'SOWN', 'GROWING'].includes(p.status)),
    }));
  }
  /** A UPI payment link (`upi://pay?...`) for dues, to the franchise's UPI id. The amount cannot exceed what the customer owes. */
  @Public() @Get('portal/me/pay-link') async payLink(@Req() req: AuthedRequest, @Query('amount') amount?: string) {
    const s = await this.session(req);
    return withTenant(this.pool, this.ctx(s.tenantId), async (tx) => {
      const owed = await customerOutstanding(tx, s.customerId);
      const want = amount === undefined ? owed : amount;
      if (!/^\d{1,9}(\.\d{1,2})?$/.test(want) || dec(want) <= 0n) throw bad('amount', 'must be an amount greater than 0');
      if (dec(want) > dec(owed)) throw bad('amount', `cannot be more than the ${toFixed(dec(owed), 2)} due`);
      const upi = (await listPaymentModes(tx)).find((m) => m.code === 'UPI' && m.enabled && m.upiVpa);
      if (!upi) throw new DomainError('UPI_NOT_AVAILABLE', 'this shop has not set up UPI payments');
      const c = await getCustomer(tx, s.customerId);
      const co = (await getCompanyProfile(tx).catch(() => null)) as { legalName?: string; tradeName?: string } | null;
      const q = new URLSearchParams({
        pa: upi.upiVpa!,
        pn: co?.tradeName ?? co?.legalName ?? 'Shop',
        am: toFixed(dec(want), 2),
        cu: 'INR',
        tn: `Dues ${c.code}`,
      });
      return { amount: toFixed(dec(want), 2), link: `upi://pay?${q.toString()}` };
    });
  }

  // ---- opt-out link (UC-147): no login, a signed token --------------------------------------------------------------------------------------------------------------------------
  @Public() @Post('public/opt-out/:token') @HttpCode(200) async optOut(@Param('token') token: string) {
    const t = this.secret ? readOptOutToken(this.secret, token) : null;
    if (!t || !UUID_RE.test(t.tenantId) || !UUID_RE.test(t.customerId)) throw new DomainError('NOT_FOUND', 'link not found');
    await withTenant(this.pool, this.ctx(t.tenantId), (tx) => applyOptOutLink(tx, t.customerId)).catch(() => {
      throw new DomainError('NOT_FOUND', 'link not found');
    });
    return { message: 'You will not receive offers or greetings from this shop any more.' };
  }
}
