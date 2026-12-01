// HTTP contract shared by all controllers: error mapping (D2709), correlation id, authentication/authorization guard.
import type { ArgumentsHost, CanActivate, ExecutionContext, ExceptionFilter } from '@nestjs/common';
import { Catch, HttpException, Inject, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { DomainError, mapDbError } from '#kernel';
import { decide } from '#authz';
import type { Subject } from '#authz';
import type { JwtVerifier } from '#auth';
import { acceptCorrelationId, log } from '#observability';
import { ACCESS_RESOLVER, ENFORCE_MFA, TENANT_GATE, TOKEN_ROLE_FALLBACK } from './tokens.ts';
import { RateLimiter } from './rate-limit.ts';
import { reportError } from './error-sink.ts';
import type { AccessResolver } from './access-resolver.ts';
import type { TenantGate } from './tenant-gate.ts';

export const VERIFIER = 'JWT_VERIFIER';
const PUBLIC_KEY = 'public';
const PERMISSION_KEY = 'permission';

/** Marks an endpoint as not requiring authentication (health, OpenAPI). Everything else is authenticated by default. */
export const Public = () => SetMetadata(PUBLIC_KEY, true);
/** Declares the permission an endpoint needs. An authenticated endpoint WITHOUT this decorator is refused (default deny). */
export const RequirePermission = (permission: string) => SetMetadata(PERMISSION_KEY, permission);

export interface AuthedRequest {
  headers: Record<string, string | string[] | undefined>;
  correlationId?: string;
  subject?: Subject;
  /** Seconds since epoch of the user's last interactive login (the token's auth_time claim), when the IdP supplies it. */
  authTime?: number;
  method: string;
  url: string;
  body?: unknown;
}

/** Assigns a correlation id to every request (accepts a safe caller-supplied one) and returns it in X-Correlation-Id. */
export function correlationMiddleware(req: AuthedRequest, res: { setHeader(k: string, v: string): void }, next: () => void): void {
  const h = req.headers['x-correlation-id'];
  req.correlationId = acceptCorrelationId(Array.isArray(h) ? h[0] : h);
  res.setHeader('X-Correlation-Id', req.correlationId);
  next();
}

@Injectable()
export class AuthGuard implements CanActivate {
  private readonly reflector: Reflector;
  private readonly verifier: JwtVerifier;
  private readonly gate: TenantGate;
  private readonly access: AccessResolver;
  private readonly fallback: boolean;
  private readonly limiter: RateLimiter;
  private readonly enforceMfa: boolean;
  constructor(
    @Inject(Reflector) reflector: Reflector,
    @Inject(VERIFIER) verifier: JwtVerifier,
    @Inject(TENANT_GATE) gate: TenantGate,
    @Inject(ACCESS_RESOLVER) access: AccessResolver,
    @Inject(TOKEN_ROLE_FALLBACK) fallback: boolean,
    @Inject(RateLimiter) limiter: RateLimiter,
    @Inject(ENFORCE_MFA) enforceMfa: boolean,
  ) {
    this.enforceMfa = enforceMfa;
    this.limiter = limiter;
    this.fallback = fallback;
    this.reflector = reflector;
    this.verifier = verifier;
    this.gate = gate;
    this.access = access;
  }
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, targets)) return true;
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const header = req.headers.authorization;
    const principal = await this.verifier.verify(Array.isArray(header) ? header[0] : header);
    const verified = principal.subject;
    // each signed-in person has their own allowance, so a noisy device on a shared address cannot lock out the rest of the franchise
    this.limiter.hit(`user:${verified.tenantId ?? 'platform'}:${verified.userId}`, this.limiter.max, context.switchToHttp().getResponse());
    if (typeof principal.claims.auth_time === 'number') req.authTime = principal.claims.auth_time;
    let subject: Subject = verified;
    req.subject = subject;
    const permission = this.reflector.getAllAndOverride<string | undefined>(PERMISSION_KEY, targets);
    if (!permission) throw new DomainError('FORBIDDEN', 'endpoint declares no permission'); // default deny
    if (subject.tenantId !== null) {
      // Franchise lifecycle gate (UC-008): tenant-scope tokens are admitted only while their franchise is ACTIVE. Platform tokens have no franchise.
      await this.gate.assertActive(subject.tenantId);
      // Directory (UC-027..030): a known user must be ACTIVE; permissions and branch scope then come from the franchise's own role assignments.
      const acc = await this.access.resolve(subject.tenantId, subject.userId);
      if (acc) {
        if (acc.status === 'DEACTIVATED') throw new DomainError('USER_DEACTIVATED', 'this user account is deactivated');
        if (acc.status !== 'ACTIVE') throw new DomainError('USER_NOT_ACTIVE', 'this user account is not active');
        // The franchise's own policy (Settings > Security: mfaRequiredRoles) is enforced here, not only displayed: a sign-in with a single factor (acr 1) is refused for those roles.
        if (this.enforceMfa && acc.mfaRequired && !secondFactorUsed(principal.claims))
          throw new DomainError('MFA_REQUIRED', 'your role needs two-step sign-in; sign in again with your authenticator code');
        let permissions = acc.permissions;
        // Device-bound requests (UC-398/399): the header pair must match a REGISTERED device of THIS user; a device allow-list can only narrow the user's permissions.
        const devId = headerValue(req.headers['x-device-id']);
        if (devId !== undefined) {
          const dc = await this.access.device(subject.tenantId, acc.userId, devId, headerValue(req.headers['x-device-key']) ?? '');
          if (!dc.ok) throw new DomainError(dc.reason === 'REVOKED' ? 'DEVICE_REVOKED' : 'DEVICE_INVALID', 'this device is not allowed');
          if (dc.permissions) permissions = permissions.filter((p) => dc.permissions!.includes(p));
        }
        subject = { ...subject, permissions, branchScope: acc.branchScope, directoryUserId: acc.userId };
        req.subject = subject;
      } else if (!this.fallback) {
        // Strict mode: a tenant token whose subject has no directory entry gets nothing (token roles are not trusted for authorization).
        throw new DomainError('USER_NOT_PROVISIONED', 'this account is not set up in the franchise directory');
      }
    }
    const d = decide(subject, permission);
    if (!d.allow) throw new DomainError('FORBIDDEN', 'not permitted');
    return true;
  }
}

/** Keycloak reports the strength of the sign-in as `acr` ("1" = password only, "2" or more = a second factor) and the methods used as `amr`. */
export function secondFactorUsed(claims: Record<string, unknown>): boolean {
  const acr = Number(claims.acr);
  if (Number.isFinite(acr) && acr >= 2) return true;
  const amr = claims.amr;
  return Array.isArray(amr) && amr.some((m) => m === 'otp' || m === 'mfa' || m === 'hwk' || m === 'swk');
}

/** First value of a possibly repeated header. */
function headerValue(h: string | string[] | undefined): string | undefined {
  return Array.isArray(h) ? h[0] : h;
}

/** BranchScopeGuard primitive (UC-030): call with the branch a request targets. Empty scope = unrestricted; a foreign-franchise branch id never gets here (RLS -> 404). */
export function assertBranchAllowed(subject: Subject, branchId: string): void {
  if (subject.branchScope.length > 0 && !subject.branchScope.includes(branchId)) throw new DomainError('FORBIDDEN', 'branch is outside your scope');
}

const STATUS: Record<string, number> = {
  UNAUTHENTICATED: 401,
  RATE_LIMITED: 429,
  IDEMPOTENCY_KEY_REUSED: 422,
  IDEMPOTENCY_IN_PROGRESS: 409,
  FORBIDDEN: 403,
  // WP-T3b ACR-014: business writes through the assistant are switched off on this server
  AI_WRITES_DISABLED: 403,
  MFA_REQUIRED: 403,
  FRESH_AUTH_REQUIRED: 403,
  NOT_FOUND: 404,
  VALIDATION: 422,
  DUPLICATE: 409,
  IDEMPOTENCY_CONFLICT: 409,
  STOCK_INSUFFICIENT: 409,
  PERIOD_LOCKED: 422,
  NO_PERIOD: 422,
  JOURNAL_UNBALANCED: 422,
  REFERENCE_NOT_FOUND: 422,
  // D2709 contract codes used by M01
  VALIDATION_FAILED: 400,
  INVALID_TRANSITION: 409,
  STALE_VERSION: 409,
  IMMUTABLE_RECORD: 409,
  IMMUTABLE_IDENTIFIER: 422,
  PLAN_NOT_ASSIGNABLE: 422,
  PLAN_LIMIT_REACHED: 402,
  MODULE_NOT_ENABLED: 403,
  FRANCHISE_SUSPENDED: 403,
  FRANCHISE_TERMINATED: 403,
  FRANCHISE_NOT_ACTIVE: 403,
  USER_DEACTIVATED: 403,
  USER_NOT_PROVISIONED: 403,
  DEVICE_REVOKED: 403,
  DEVICE_INVALID: 403,
  DEVICE_LIMIT_REACHED: 409,
  IDP_NOT_CONFIGURED: 503,
  IDP_UNAVAILABLE: 503,
  USER_NOT_LINKED: 409,
  USER_NOT_ACTIVE: 403,
  SELF_APPROVAL_FORBIDDEN: 403,
  ROLE_IN_USE: 409,
  SYSTEM_ROLE_IMMUTABLE: 409,
  LAST_ADMIN: 409,
  FULL_ACCESS_ROLE: 409,
  APPROVAL_STALE: 409,
  APPROVAL_ALREADY_PENDING: 409,
  // M03
  INVALID_STATE: 409,
  ALREADY_CHECKED_IN: 409,
  ALREADY_CHECKED_OUT: 409,
  NOT_CHECKED_IN: 409,
  EMPLOYEE_EXITED: 409,
  INSUFFICIENT_BALANCE: 409,
  LEAVE_OVERLAP: 409,
  NEGATIVE_NET: 422,
  NOTHING_TO_APPROVE: 409,
  OVERPAYMENT: 422,
  PAYMENTS_EXIST: 409,
  PAYROLL_RUN_EXISTS: 409,
  RUN_EXISTS: 409,
  RUN_EMPTY: 422,
  RECOVERY_EXCEEDS_BALANCE: 422,
  FY_OVERLAP: 409,
  FY_IN_USE: 409,
  NO_FINANCIAL_YEAR: 422,
  SERIES_NOT_CONFIGURED: 422,
  SERIES_EXHAUSTED: 409,
  SERIES_LOCKED: 409,
  LAST_SELLABLE_WAREHOUSE: 409,
  WAREHOUSE_HAS_STOCK: 409,
  LICENCE_INVALID: 422,
  TAX_RATE_NOT_FOUND: 422,
  HSN_NOT_MAPPED: 422,
  COSTING_CHANGE_NOT_ALLOWED: 409,
  WAREHOUSE_INACTIVE: 409,
  WAREHOUSE_NOT_SELLABLE: 422,
  WAREHOUSE_BRANCH_MISMATCH: 422,
  BRANCH_INACTIVE: 409,
  PAYMENT_MODE_DISABLED: 422,
  ACCOUNT_NOT_FOUND: 422,
  // M10
  SYSTEM_ACCOUNT_PROTECTED: 409,
  RETURN_HAS_WARNINGS: 409,
  DUPLICATE_IMPORT: 409,
  RCM_NOT_APPLICABLE: 422,
  RESTRICTED_INGREDIENT: 409,
  REGISTRATION_LAPSED: 409,
  SEED_LOT_EXPIRED: 409,
  LEGAL_HOLD: 409,
  COMPLIANCE_BLOCKED: 409,
  COMPLIANCE_APPROVAL_REQUIRED: 409,
  COMPLIANCE_DOCUMENT_REQUIRED: 409,
  QUARANTINE_REQUIRES_APPROVER: 409,
  RCM_TAX_ALREADY_BOOKED: 409,
  RCM_ALREADY_RECORDED: 409,
  TDS_NOT_ENABLED: 409,
  ACCOUNT_IN_USE: 409,
  ALREADY_REVERSED: 409,
  REVERSE_VIA_SOURCE: 409,
  OPENING_LOCKED: 409,
  UNLOCK_NOT_LATEST: 409,
  CONTROL_ACCOUNT_RESTRICTED: 403,
  RECONCILIATION_DIFFERENCE: 409,
  YEAR_END_CHECKS: 409,
  BANK_NOT_CONFIGURED: 503,
  // M04
  PRICE_ABOVE_MRP: 422,
  CATEGORY_TREE_INVALID: 422,
  CATEGORY_IN_USE: 409,
  DUPLICATE_WARNING: 409,
  STOCK_ON_HAND_WARNING: 409,
  UNIT_LOCKED: 409,
  // M05
  DUPLICATE_OPENING: 409,
  REASON_REQUIRED: 400,
  BATCH_EXPIRY_CONFLICT: 409,
  EXTENSION_ALREADY_PENDING: 409,
  APPROVAL_LIMIT_EXCEEDED: 403,
  APPROVAL_REQUIRED: 403,
  INTER_BRANCH_NOT_SUPPORTED: 501,
  TRACKING_LOCKED: 409,
  BANNED_INGREDIENT: 422,
  PRODUCT_NOT_SELLABLE: 422,
  HSN_MISSING: 422,
  HSN_NOT_IN_LIBRARY: 422,
  BATCH_REQUIRED: 422,
  EXPIRY_REQUIRED: 422,
  QUANTITY_PRECISION: 422,
  EXPORT_TOO_LARGE: 422,
  IMPORT_ALREADY_COMMITTED: 409,
  PRICE_LIST_NOT_DRAFT: 409,
  PRODUCT_INACTIVE: 409,
  PRICE_NOT_FOUND: 422,
  // M06 (conflicts with the current state are 409, bad input 422)
  SUPPLIER_BLOCKED: 409,
  SUPPLIER_INACTIVE: 409,
  PO_INVALID_TRANSITION: 409,
  PO_SELF_APPROVAL: 403,
  SELF_APPROVAL: 403,
  PO_APPROVAL_STALE: 409,
  PO_APPROVAL_LIMIT: 422,
  PO_HAS_RECEIPTS: 409,
  PO_NOTHING_RECEIVED: 409,
  PO_REVISION_OPEN: 409,
  PO_NOT_APPROVED: 409,
  PO_QTY_BELOW_RECEIVED: 422,
  PO_REQUIRED: 409,
  GRN_INVALID_STATE: 409,
  GRN_OVER_RECEIPT: 409,
  GRN_SELF_APPROVAL: 403,
  GRN_NO_EXCEPTION: 409,
  // M07 sales, M08 customer, M09 credit
  DUPLICATE_MOBILE: 409,
  CUSTOMER_INACTIVE: 409,
  CREDIT_HOLD: 409,
  CREDIT_LIMIT_EXCEEDED: 409,
  CREDIT_NOTE_EXCEEDS_DUE: 409,
  ALLOCATION_EXCEEDS_BALANCE: 409,
  ALLOCATION_EXCEEDS_RECEIPT: 409,
  NO_ADVANCE: 409,
  NO_RECEIVABLE: 409,
  UNALLOCATE_EXCEEDS_ALLOCATION: 409,
  NOTHING_TO_UNALLOCATE: 409,
  RECEIPT_VOID: 409,
  CHEQUE_NOT_DUE: 409,
  CHEQUE_INVALID_STATE: 409,
  HOLD_RULE_BREACHED: 403,
  SEASON_LIMIT_EXCEEDED: 409,
  INTEREST_NOT_ENABLED: 409,
  INTEREST_PERIOD_TAKEN: 409,
  RUN_NOT_DRAFT: 409,
  NOTHING_TO_CHARGE: 409,
  NOTHING_TO_SETTLE: 409,
  PROMISE_NOT_OPEN: 409,
  TASK_CLOSED: 409,
  WRITE_OFF_NOT_PROPOSED: 409,
  WRITE_OFF_SELF_APPROVAL: 403,
  WRITE_OFF_EXCEEDS_DUE: 409,
  NOTHING_RECOVERABLE: 409,
  SETTLEMENT_NOT_PENDING: 409,
  SETTLEMENT_SELF_APPROVAL: 403,
  SETTLEMENT_LIMIT: 403,
  SETTLEMENT_STALE: 409,
  DISCOUNT_LIMIT_EXCEEDED: 403,
  PRICE_OVERRIDE_NOT_ALLOWED: 403,
  PRICE_OVERRIDE_LIMIT: 403,
  BELOW_COST: 403,
  SHIFT_REQUIRED: 409,
  SHIFT_ALREADY_OPEN: 409,
  SHIFT_CLOSED: 409,
  CASH_DIFFERENCE_NEEDS_APPROVAL: 403,
  DAY_CLOSED: 409,
  DAY_ALREADY_CLOSED: 409,
  OPEN_SHIFTS: 409,
  RETURN_EXCEEDS_SOLD: 409,
  RETURN_WINDOW_EXCEEDED: 403,
  REFUND_LIMIT_EXCEEDED: 403,
  INVOICE_CANCELLED: 409,
  RETURNS_EXIST: 409,
  RECEIPTS_ALLOCATED: 409,
  QUANTITY_CAP_EXCEEDED: 409,
  GRN_PO_CLOSED: 409,
  GRN_BILLED: 409,
  GRN_NOT_POSTED: 409,
  GRN_REVERSAL_BLOCKED: 409,
  GRN_BATCH_REQUIRED: 422,
  GRN_EXPIRY_REQUIRED: 422,
  GRN_EXPIRY_INVALID: 422,
  GRN_SUBSTITUTION: 422,
  GRN_QUANTITY_MISMATCH: 422,
  BATCH_CLOSED: 409,
  WAREHOUSE_SELLABLE: 422,
  DIRECT_PURCHASE_DISABLED: 409,
  DUPLICATE_INVOICE: 409,
  BILL_BLOCKED: 409,
  BILL_VARIANCE_UNAPPROVED: 409,
  BILL_INVALID_STATE: 409,
  BILL_NO_VARIANCE: 409,
  BILL_NOT_POSTED: 409,
  RETURN_EXCEEDS_BILLED: 409,
  PAYMENT_EXCEEDS_OUTSTANDING: 409,
  ALLOCATION_EXCEEDS_PAYMENT: 409,
  ALLOCATION_INVALID: 422,
  BANK_NOT_VERIFIED: 409,
  BRANCH_STATE_MISSING: 422,
  // M08 Customer, Farmer & Crop Planning
  AREA_EXCEEDS_FARM: 400,
  AREA_EXCEEDS_PLOT: 400,
  CROP_OVERLAP: 409,
  PLOT_IN_USE: 409,
  VILLAGE_IN_TERRITORY: 409,
  BATCH_NOT_PURCHASED: 400,
  REOPEN_WINDOW_PASSED: 409,
  SLOT_OVERLAP: 409,
  SLOT_BOOKED: 409,
  CUSTOMER_IN_HOUSEHOLD: 409,
  KYC_NOT_CONFIGURED: 503,
  COMMS_NOT_CONFIGURED: 503,
  CHANNEL_SECRETS_NOT_CONFIGURED: 503,
  ASSISTANT_NOT_CONFIGURED: 503,
  ASSISTANT_UNAVAILABLE: 502,
  WEATHER_NOT_CONFIGURED: 503,
  WEATHER_UNAVAILABLE: 502,
  WEATHER_UNREADABLE: 502,
  AGRO_VISION_NOT_CONFIGURED: 503,
  AGRO_VISION_UNAVAILABLE: 502,
  AGRO_VISION_UNREADABLE: 502,
  SHELF_VISION_NOT_CONFIGURED: 503,
  SHELF_VISION_UNAVAILABLE: 502,
  SHELF_VISION_UNREADABLE: 502,
  SHELF_COUNT_EXISTS: 409,
  VISION_NOT_CONFIGURED: 503,
  VISION_UNAVAILABLE: 502,
  VISION_UNREADABLE: 502,
  AI_NOT_CONFIGURED: 503,
  INTEGRATION_NOT_CONFIGURED: 503,
  INBOUND_REJECTED: 401,
  CONNECTION_NOT_ACTIVE: 409,
  OPERATION_NOT_ENABLED: 409,
  CIRCUIT_OPEN: 503,
  CONNECTOR_NOT_CERTIFIED: 409,
  CONNECTOR_NOT_AVAILABLE: 503,
  CHECKLIST_INCOMPLETE: 409,
  IMPORT_ORDER: 409,
  CALIBRATION_OVERDUE: 409,
  UNSTABLE: 409,
  UPGRADE_REQUIRED: 426,
  UNKNOWN_KIND: 422,
  OP_ID_REUSED: 409,
  KEY_INVALID: 401,
  SCOPE_MISSING: 403,
  BACKUP_FAILED: 500,
  BACKUP_CORRUPT: 422,
  AI_APPROVER_NOT_ALLOWED: 403,
  APPROVAL_SAME_PERSON: 409,
  AI_DISABLED: 503,
  AI_QUOTA_EXCEEDED: 429,
  AI_TOOL_UNKNOWN: 404,
  AI_TOOL_DENIED: 403,
  AI_ARGS_INVALID: 400,
  AI_APPROVAL_INVALID: 409,
  AI_LIMIT_REACHED: 409,
  AI_INSUFFICIENT_DATA: 422,
  PAYLOAD_CHANGED: 409,
  RECOMMENDATION_EXPIRED: 409,
  ALREADY_OPEN: 409,
  PROMOTION_NOT_APPROVED: 409,
  PROMOTION_MISMATCH: 409,
  NO_RECOMMENDATION: 409,
  AI_PAYLOAD_INVALID: 400,
  AI_ACTION_UNKNOWN: 409,
  PRICE_BELOW_FLOOR: 422,
  PRICE_CHANGED: 409,
  PRICE_LIST_STALE: 409,
  PRICE_LIST_IS_DRAFT: 409,
  NO_WAREHOUSE: 422,
  ACTION_CHECK_FAILED: 409,
  VERSION_CONFLICT: 409,
  PORTAL_AUTH_FAILED: 401,
  UPI_NOT_AVAILABLE: 409,
  IMPORT_HAS_ERRORS: 409,
  GSTIN_CONFLICT: 409,
  MERGE_NOT_UNDOABLE: 409,
  CUSTOMER_HAS_DUES: 409,
  INSUFFICIENT_POINTS: 409,
  SEGMENT_NEEDS_FACTS: 422,
};

/** Only these detail keys may reach the client; everything else in DomainError.details stays server-side. */
function publicDetails(err: DomainError): Record<string, unknown> {
  const d = err.details ?? {};
  const out: Record<string, unknown> = {};
  // WP-T3b C5 (ACR-011): the state of the person's own assistant proposal travels with the refusal. Marked by the proposal domain only, so no other module's error body changes.
  if (err.code === 'INVALID_TRANSITION' && typeof d.proposalState === 'string') out.state = d.proposalState;
  if (Array.isArray(d.errors)) out.errors = d.errors;
  else if (typeof d.field === 'string') out.errors = [{ field: d.field, message: err.message.replace(`${err.code}: `, '') }];
  if (typeof d.currentVersion === 'number') out.currentVersion = d.currentVersion;
  if (err.code === 'LICENCE_INVALID') for (const k of ['state', 'categoryCode']) if (k in d) out[k] = d[k];
  // UC-117: the overdue amount and age, so the counter can say it in its own words (they are the customer's own figures, already shown on the customer page)
  if (err.code === 'CREDIT_OVERDUE' || err.code === 'CREDIT_OVERDUE_CONFIRM_REQUIRED') for (const k of ['amount', 'days']) if (k in d) out[k] = d[k];
  if (err.code === 'PLAN_LIMIT_REACHED') for (const k of ['metric', 'limit', 'used']) if (k in d) out[k] = d[k];
  // M04: a warning the caller can acknowledge (confirmDuplicate / confirmStock) carries what it must show the user.
  if (err.code === 'DUPLICATE_WARNING' && 'matches' in d) out.matches = d.matches;
  if (err.code === 'STOCK_ON_HAND_WARNING' && 'stockByBranch' in d) out.stockByBranch = d.stockByBranch;
  if (err.code === 'DUPLICATE_INVOICE' && typeof d.billId === 'string') out.billId = d.billId;
  if (['GRN_OVER_RECEIPT', 'BILL_BLOCKED', 'BILL_VARIANCE_UNAPPROVED'].includes(err.code)) for (const k of ['lines', 'notes']) if (k in d) out[k] = d[k];
  if (err.code === 'BANNED_INGREDIENT' && 'ingredients' in d) out.ingredients = d.ingredients;
  return out;
}

/** One error shape for every failure (RFC 7807 style). Internal errors never leak their message or stack to the client. */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  catch(raw: unknown, host: ArgumentsHost): void {
    // a database complaint about a malformed value (an id that is not a UUID, a bad date) becomes a clean 404 / 400 here too, whichever code path let it through
    const err = raw instanceof HttpException ? raw : mapDbError(raw);
    const http = host.switchToHttp();
    const req = http.getRequest<AuthedRequest>();
    const res = http.getResponse<{ status(n: number): { json(b: unknown): void } }>();
    let status = 500;
    let code = 'INTERNAL';
    let detail = 'internal error';
    let extra: Record<string, unknown> = {};
    if (err instanceof DomainError) {
      status = STATUS[err.code] ?? 422;
      code = err.code;
      detail = err.message.replace(`${err.code}: `, '');
      extra = publicDetails(err);
    } else if (err instanceof HttpException) {
      status = err.getStatus();
      code = status === 404 ? 'NOT_FOUND' : status === 400 ? 'VALIDATION' : 'HTTP_ERROR';
      detail = status >= 500 ? 'internal error' : err.message;
    }
    // Security monitoring: every authentication failure, authorization denial and rate-limit refusal leaves one structured line (who, where, what code, correlation id). It carries no
    // header, token, body or query string (those can hold secrets or personal data), and never says WHY a token was refused. Identity fields are present only when verified.
    if (status === 401 || status === 403 || status === 429)
      log('warn', status === 429 ? 'security.rate_limited' : 'security.denied', {
        status,
        code,
        method: req.method,
        route: String(req.url ?? '')
          .split('?')[0]!
          .slice(0, 200),
        tenantId: req.subject?.tenantId ?? null,
        userId: req.subject?.userId ?? null,
        correlationId: req.correlationId,
      });
    if (status >= 500)
      reportError({ status, code, method: req.method, url: req.url, correlationId: req.correlationId, franchiseId: req.subject?.tenantId ?? null });
    if (status >= 500) log('error', 'unhandled error', { path: req.url, correlationId: req.correlationId, error: String((err as Error)?.message ?? err) });
    res.status(status).json({ type: `urn:agro360:error:${code}`, title: code, status, detail, correlationId: req.correlationId, ...extra });
  }
}

/**
 * Query parameters are allow-listed (AB-12): unknown names are refused, not ignored, and every value must be a single string, so `?status=a&status=b`,
 * `?q[x]=1` or `?__proto__=x` never reach the query builders.
 */
export function singleValued<T>(q: unknown, allowed: readonly string[]): T {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries((q ?? {}) as Record<string, unknown>)) {
    if (!allowed.includes(k))
      throw new DomainError('VALIDATION_FAILED', `${k}: is not an accepted parameter`, { errors: [{ field: k, message: 'is not an accepted parameter' }] });
    if (typeof v !== 'string')
      throw new DomainError('VALIDATION_FAILED', `${k}: must be a single value`, { errors: [{ field: k, message: 'must be a single value' }] });
    out[k] = v;
  }
  // `limit` is a page size: a whole number from 1 to 5000. Negative, zero, fractional or absurd values are refused instead of being passed on to a heavy query.
  if (out.limit !== undefined && !(/^[0-9]{1,4}$/.test(out.limit) && Number(out.limit) >= 1 && Number(out.limit) <= 5000))
    throw new DomainError('VALIDATION_FAILED', 'limit: must be a whole number from 1 to 5000', {
      errors: [{ field: 'limit', message: 'must be a whole number from 1 to 5000' }],
    });
  return out as T;
}

/** Sensitive actions need a recent interactive login. A token with no auth_time claim cannot be judged and is let through; Keycloak always sends it. */
export function requireFreshAuth(req: AuthedRequest, maxAgeSeconds = 900, now = Date.now()): void {
  if (req.authTime === undefined) return;
  if (now / 1000 - req.authTime > maxAgeSeconds) throw new DomainError('FRESH_AUTH_REQUIRED', 'please confirm it is you: sign in again to continue');
}

/** Largest accepted lead of `auth_time` over the server clock, in seconds. A claim from the future is not a recent login. */
const AUTH_TIME_SKEW_SECONDS = 60;
/**
 * The STRICT step-up check (WP-T3b, D-T3b-05). Unlike `requireFreshAuth`, a token with no `auth_time`, or with one that is not a finite number, or that lies in the future, does NOT
 * pass: the sign-in age cannot be judged, so the answer is "sign in again". `requireFreshAuth` is unchanged and keeps its fail-open behaviour for its existing callers.
 * Observed on 2026-11-25: a development password-grant token from the realm carries no `auth_time`, so this check refuses such a token by design.
 */
export function requireStrictFreshAuth(req: AuthedRequest, maxAgeSeconds = 900, now = Date.now()): void {
  const t = req.authTime;
  const again = (): DomainError => new DomainError('FRESH_AUTH_REQUIRED', 'please confirm it is you: sign in again to continue');
  if (typeof t !== 'number' || !Number.isFinite(t)) throw again();
  if (t > now / 1000 + AUTH_TIME_SKEW_SECONDS) throw again();
  if (now / 1000 - t > maxAgeSeconds) throw again();
}

/** True when the strict check passes (the form the assistant approval needs: the application layer receives a yes or a no). */
export function strictFreshAuthOk(req: AuthedRequest, maxAgeSeconds = 900, now = Date.now()): boolean {
  try {
    requireStrictFreshAuth(req, maxAgeSeconds, now);
    return true;
  } catch {
    return false;
  }
}
