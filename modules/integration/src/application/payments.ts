// Payments (UC-271, D3402): a payment request (through a connection, or a static UPI QR with manual confirmation), the provider's events, refunds with approval, and the reconciliation of the
// provider's settlements. Money moves only at the provider; this module records what happened and what does not agree. A captured payment tells the API layer through `onCaptured`, which is
// where a receipt is recorded in the accounts (M09/M10): this module never posts to the ledger.
import { DomainError, writeAudit } from '#kernel';
import type { Pool, RequestContext, Tx } from '#kernel';
import { withTenant } from '#kernel';
import {
  MAX_REQUESTS_PER_CUSTOMER_PER_HOUR,
  METHODS,
  PURPOSES,
  VPA,
  canMove,
  checkAmount,
  matchLine,
  missingInProvider,
  refundAllowed,
  upiLink,
} from '../domain/payments.ts';
import type { CapturedPayment, IntentStatus } from '../domain/payments.ts';
import { assertId, bad, iso, notFound, obj, optText, text } from './common.ts';
import { callConnector, getConnection } from './connectors.ts';
import type { CallDeps, InboundHandler } from './connectors.ts';
import { dec, toFixed } from '#kernel';

export interface IntentView {
  id: string;
  reference: string;
  connectionId: string | null;
  amount: string;
  method: string;
  purpose: string;
  sourceType: string | null;
  sourceId: string | null;
  customerId: string | null;
  branchId: string | null;
  status: IntentStatus;
  providerRef: string | null;
  payUrl: string | null;
  capturedAmount: string | null;
  refundedAmount: string;
  fee: string | null;
  capturedAt: string | null;
  expiresAt: string | null;
  failureReason: string | null;
  createdAt: string | null;
}
const COLS = `id, reference, connection_id, amount::text, method, purpose, source_type, source_id, customer_id, branch_id, status, provider_ref, pay_url, captured_amount::text, refunded_amount::text, fee::text, captured_at, expires_at, failure_reason, created_at`;
const view = (r: Record<string, unknown>): IntentView => ({
  id: r.id as string,
  reference: r.reference as string,
  connectionId: (r.connection_id as string | null) ?? null,
  amount: r.amount as string,
  method: r.method as string,
  purpose: r.purpose as string,
  sourceType: (r.source_type as string | null) ?? null,
  sourceId: (r.source_id as string | null) ?? null,
  customerId: (r.customer_id as string | null) ?? null,
  branchId: (r.branch_id as string | null) ?? null,
  status: r.status as IntentStatus,
  providerRef: (r.provider_ref as string | null) ?? null,
  payUrl: (r.pay_url as string | null) ?? null,
  capturedAmount: (r.captured_amount as string | null) ?? null,
  refundedAmount: r.refunded_amount as string,
  fee: (r.fee as string | null) ?? null,
  capturedAt: iso(r.captured_at),
  expiresAt: iso(r.expires_at),
  failureReason: (r.failure_reason as string | null) ?? null,
  createdAt: iso(r.created_at),
});

export interface PaymentDeps {
  /** The franchise's UPI address and the name on it (M03 payment mode UPI + company profile), for a static QR. */
  upi(tx: Tx): Promise<{ vpa: string; payeeName: string } | null>;
  /** A payment was captured: the API layer records it in the accounts. Called once per intent, in the same transaction. */
  onCaptured?(tx: Tx, intent: IntentView): Promise<void>;
  newReference?: () => string;
}
const ref = (): string => `PAY${Date.now().toString(36).toUpperCase()}${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

/**
 * Creates a payment request. Without a connection it is a UPI link/QR the customer pays by app and a person confirms against the bank message (the amount is then entered by that person, not
 * trusted). With a connection the provider is asked through the governed call; a timeout leaves the request UNKNOWN, to be settled by the provider's event or a status check, never assumed.
 */
export async function createPayment(pool: Pool, ctx: RequestContext, deps: PaymentDeps, call: CallDeps | null, body: unknown): Promise<IntentView> {
  const b = obj(body);
  const a = checkAmount(b.amount);
  if (!a.ok) throw bad('amount', a.reason);
  const method = String(b.method ?? (b.connectionId ? 'UPI' : 'UPI_QR_MANUAL'));
  if (!(METHODS as readonly string[]).includes(method)) throw bad('method', `must be one of ${METHODS.join(', ')}`);
  const purpose = String(b.purpose ?? 'INVOICE');
  if (!(PURPOSES as readonly string[]).includes(purpose)) throw bad('purpose', `must be one of ${PURPOSES.join(', ')}`);
  for (const k of ['customerId', 'sourceId', 'connectionId', 'branchId']) if (b[k] !== undefined && b[k] !== null) assertId(b[k], k);
  const sourceType = optText(b.sourceType, 'sourceType', 40);
  if ((b.connectionId == null) !== (method === 'UPI_QR_MANUAL'))
    throw bad('method', method === 'UPI_QR_MANUAL' ? 'a manual UPI QR has no connection' : 'a gateway payment needs a connection');
  const reference = deps.newReference ? deps.newReference() : ref();
  const prep = await withTenant(pool, ctx, async (tx) => {
    if (b.customerId) {
      const n = Number(
        (
          await tx.query<{ n: string }>(
            `SELECT count(*) AS n FROM integration.payment_intent WHERE customer_id = $1 AND created_at > now() - interval '1 hour'`,
            [b.customerId],
          )
        ).rows[0]!.n,
      );
      if (n >= MAX_REQUESTS_PER_CUSTOMER_PER_HOUR)
        throw new DomainError('RATE_LIMITED', `at most ${MAX_REQUESTS_PER_CUSTOMER_PER_HOUR} payment requests for one customer in an hour`);
    }
    let payUrl: string | null = null;
    if (method === 'UPI_QR_MANUAL') {
      const u = await deps.upi(tx);
      if (!u || !VPA.test(u.vpa)) throw new DomainError('UPI_NOT_CONFIGURED', 'the franchise has no UPI address set (Settings > Payment modes)');
      payUrl = upiLink({ vpa: u.vpa, payeeName: u.payeeName, amount: a.amount, reference });
    } else {
      const c = await getConnection(tx, String(b.connectionId));
      if (c.status !== 'ACTIVE') throw new DomainError('CONNECTION_NOT_ACTIVE', 'the connection is not active');
    }
    const id = (
      await tx.query<{ id: string }>(
        `INSERT INTO integration.payment_intent (tenant_id, id, connection_id, reference, amount, method, purpose, source_type, source_id, customer_id, branch_id, status, pay_url, expires_at, created_by)
         VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, now() + interval '30 minutes', $12) RETURNING id`,
        [
          b.connectionId ?? null,
          reference,
          a.amount,
          method,
          purpose,
          sourceType,
          b.sourceId ?? null,
          b.customerId ?? null,
          b.branchId ?? null,
          method === 'UPI_QR_MANUAL' ? 'PENDING' : 'CREATED',
          payUrl,
          ctx.actorId,
        ],
      )
    ).rows[0]!.id;
    await writeAudit(tx, { action: 'integration.payment.create', targetType: 'payment_intent', targetId: id, detail: { amount: a.amount, method, purpose } });
    return id;
  });
  if (method !== 'UPI_QR_MANUAL') {
    if (!call) throw new DomainError('INTEGRATION_NOT_CONFIGURED', 'connectors are not configured on this server');
    const out = await callConnector(
      pool,
      ctx,
      call,
      String(b.connectionId),
      'createIntent',
      { reference, amount: a.amount, currency: 'INR', method },
      reference,
    );
    await withTenant(pool, ctx, async (tx) => {
      if (out.status === 'SUCCEEDED') {
        const r = obj(out.result);
        await tx.query(`UPDATE integration.payment_intent SET status = 'PENDING', provider_ref = $2, pay_url = $3, updated_at = now() WHERE id = $1`, [
          prep,
          String(r.providerRef ?? reference),
          typeof r.payUrl === 'string' ? r.payUrl : null,
        ]);
      } else if (out.status === 'UNKNOWN')
        await tx.query(`UPDATE integration.payment_intent SET status = 'UNKNOWN', failure_reason = $2, updated_at = now() WHERE id = $1`, [
          prep,
          'the provider did not answer; status will be checked',
        ]);
      else
        await tx.query(`UPDATE integration.payment_intent SET status = 'FAILED', failure_reason = $2, updated_at = now() WHERE id = $1`, [
          prep,
          out.error?.message ?? 'the provider refused',
        ]);
    });
  }
  return withTenant(pool, ctx, (tx) => getPayment(tx, prep));
}

export async function getPayment(tx: Tx, id: string): Promise<IntentView> {
  assertId(id, 'payment');
  const r = (await tx.query(`SELECT ${COLS} FROM integration.payment_intent WHERE id = $1`, [id])).rows[0];
  if (!r) throw notFound('payment');
  return view(r);
}
export async function listPayments(tx: Tx, f: { status?: string; customerId?: string; limit?: number }): Promise<IntentView[]> {
  if (f.customerId) assertId(f.customerId, 'customer');
  return (
    await tx.query(
      `SELECT ${COLS} FROM integration.payment_intent WHERE ($1::text IS NULL OR status = $1) AND ($2::uuid IS NULL OR customer_id = $2) ORDER BY created_at DESC, id LIMIT $3`,
      [f.status ?? null, f.customerId ?? null, Math.min(Math.max(f.limit ?? 50, 1), 200)],
    )
  ).rows.map(view);
}

/** Applies a provider event or a manual confirmation. Idempotent: a second capture of the same payment changes nothing and calls `onCaptured` no more. */
export async function applyPaymentEvent(
  tx: Tx,
  deps: PaymentDeps,
  o: { reference?: string; providerRef?: string; kind: 'CAPTURED' | 'FAILED'; amount?: string; fee?: string | null; reason?: string },
): Promise<IntentView> {
  const row = (
    await tx.query(
      `SELECT ${COLS} FROM integration.payment_intent WHERE ($1::text IS NOT NULL AND reference = $1) OR ($2::text IS NOT NULL AND provider_ref = $2) FOR UPDATE`,
      [o.reference ?? null, o.providerRef ?? null],
    )
  ).rows[0];
  if (!row) throw new DomainError('UNKNOWN_REFERENCE', 'no payment request has this reference');
  const cur = view(row);
  const to: IntentStatus = o.kind === 'CAPTURED' ? 'CAPTURED' : 'FAILED';
  if (cur.status === to) return cur;
  if (!canMove(cur.status, to)) throw new DomainError('INVALID_TRANSITION', `a payment that is ${cur.status.toLowerCase()} cannot become ${to.toLowerCase()}`);
  if (to === 'CAPTURED') {
    // the amount that arrived must be the amount asked; anything else is held for a person instead of being booked as paid
    const got = o.amount ?? cur.amount;
    if (dec(got) !== dec(cur.amount)) throw new DomainError('AMOUNT_MISMATCH', `the provider reports ${got} but ${cur.amount} was asked`);
    const r = await tx.query(
      `UPDATE integration.payment_intent SET status = 'CAPTURED', captured_amount = $2, fee = $3, captured_at = now(), failure_reason = NULL, updated_at = now() WHERE id = $1 RETURNING ${COLS}`,
      [cur.id, got, o.fee ?? null],
    );
    const v = view(r.rows[0]!);
    await writeAudit(tx, { action: 'integration.payment.captured', targetType: 'payment_intent', targetId: cur.id, detail: { amount: got } });
    if (deps.onCaptured) {
      await deps.onCaptured(tx, v);
      return getPayment(tx, cur.id); // the hook may have written a note on the payment
    }
    return v;
  }
  const r = await tx.query(`UPDATE integration.payment_intent SET status = 'FAILED', failure_reason = $2, updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [
    cur.id,
    (o.reason ?? 'the payment failed').slice(0, 200),
  ]);
  return view(r.rows[0]!);
}

/** A person confirms a static-QR payment against the bank message. The amount is typed by that person, who must hold payment.use; the bank reference is kept as the evidence. */
export async function confirmManual(tx: Tx, deps: PaymentDeps, id: string, body: unknown): Promise<IntentView> {
  assertId(id, 'payment');
  const b = obj(body);
  const cur = await getPayment(tx, id);
  if (cur.method !== 'UPI_QR_MANUAL') throw new DomainError('INVALID_TRANSITION', 'only a manual UPI payment is confirmed by hand');
  const utr = text(b.bankReference, 'bankReference', 6, 40);
  const a = checkAmount(b.amount);
  if (!a.ok) throw bad('amount', a.reason);
  await tx.query(`UPDATE integration.payment_intent SET provider_ref = $2 WHERE id = $1`, [id, `UTR-${utr}`]);
  return applyPaymentEvent(tx, deps, { reference: cur.reference, kind: 'CAPTURED', amount: a.amount });
}

/** Asks the provider for the status of an UNKNOWN or PENDING request (the poll that stands in for a lost webhook). */
export async function refreshPayment(pool: Pool, ctx: RequestContext, deps: PaymentDeps, call: CallDeps, id: string, nonce: string): Promise<IntentView> {
  const cur = await withTenant(pool, ctx, (tx) => getPayment(tx, id));
  if (!cur.connectionId) throw new DomainError('INVALID_TRANSITION', 'a manual payment has no provider to ask');
  if (!['PENDING', 'UNKNOWN', 'CREATED'].includes(cur.status)) return cur;
  const out = await callConnector(
    pool,
    ctx,
    call,
    cur.connectionId,
    'getStatus',
    { providerRef: cur.providerRef ?? cur.reference, amount: cur.amount },
    `status-${cur.reference}-${nonce}`,
  );
  if (out.status !== 'SUCCEEDED') return cur;
  const s = String(obj(out.result).status ?? '').toUpperCase();
  return withTenant(pool, ctx, async (tx) => {
    if (s === 'CAPTURED' || s === 'SUCCESS') return applyPaymentEvent(tx, deps, { reference: cur.reference, kind: 'CAPTURED' });
    if (s === 'FAILED') return applyPaymentEvent(tx, deps, { reference: cur.reference, kind: 'FAILED', reason: 'the provider reports the payment failed' });
    if (cur.status === 'UNKNOWN' && s === 'PENDING') {
      await tx.query(`UPDATE integration.payment_intent SET status = 'PENDING', failure_reason = NULL WHERE id = $1`, [cur.id]);
      return getPayment(tx, cur.id);
    }
    return cur;
  });
}

/** Marks requests nobody paid within their time as EXPIRED. Money arriving late is still accepted (EXPIRED can become CAPTURED). */
export async function expireStale(tx: Tx): Promise<number> {
  return (
    (
      await tx.query(
        `UPDATE integration.payment_intent SET status = 'EXPIRED', updated_at = now() WHERE status IN ('PENDING','CREATED') AND expires_at < now()`,
      )
    ).rowCount ?? 0
  );
}

/** The inbound handler for payment providers: captured and failed events. An unknown reference is quarantined. */
export const paymentInbound = (deps: PaymentDeps): InboundHandler => ({
  async handle(tx, _conn, ev) {
    const d = ev.data;
    if (ev.type === 'payment.captured')
      await applyPaymentEvent(tx, deps, {
        ...(typeof d.reference === 'string' ? { reference: d.reference } : {}),
        ...(typeof d.providerRef === 'string' ? { providerRef: d.providerRef } : {}),
        kind: 'CAPTURED',
        ...(typeof d.amount === 'string' ? { amount: d.amount } : {}),
        fee: typeof d.fee === 'string' ? d.fee : null,
      });
    else if (ev.type === 'payment.failed')
      await applyPaymentEvent(tx, deps, {
        ...(typeof d.reference === 'string' ? { reference: d.reference } : {}),
        kind: 'FAILED',
        reason: typeof d.reason === 'string' ? d.reason : 'failed',
      });
    // other event types are stored and ignored
  },
});

// ---- refunds ---------------------------------------------------------------------------------------------------------------------------------------------------------------------
export interface RefundView {
  id: string;
  intentId: string;
  amount: string;
  reason: string;
  status: string;
  providerRef: string | null;
  requestedBy: string;
  decidedBy: string | null;
}
const RCOLS = `id, intent_id, amount::text, reason, status, provider_ref, requested_by, decided_by`;
const rview = (r: Record<string, unknown>): RefundView => ({
  id: r.id as string,
  intentId: r.intent_id as string,
  amount: r.amount as string,
  reason: r.reason as string,
  status: r.status as string,
  providerRef: (r.provider_ref as string | null) ?? null,
  requestedBy: r.requested_by as string,
  decidedBy: (r.decided_by as string | null) ?? null,
});

export async function requestRefund(tx: Tx, id: string, body: unknown): Promise<RefundView> {
  const b = obj(body);
  const cur = await getPayment(tx, id);
  const a = checkAmount(b.amount);
  if (!a.ok) throw bad('amount', a.reason);
  const reason = text(b.reason, 'reason', 5, 300);
  const pending =
    (
      await tx.query<{ s: string | null }>(
        `SELECT coalesce(sum(amount), 0)::text AS s FROM integration.payment_refund WHERE intent_id = $1 AND status IN ('REQUESTED','APPROVED')`,
        [id],
      )
    ).rows[0]!.s ?? '0';
  if (!refundAllowed(cur.capturedAmount, toFixed(dec(cur.refundedAmount) + dec(pending), 2), a.amount))
    throw new DomainError('REFUND_EXCEEDS_PAYMENT', 'the refunds would be more than the amount captured');
  const r = await tx.query(
    `INSERT INTO integration.payment_refund (tenant_id, id, intent_id, amount, reason, requested_by) VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4) RETURNING ${RCOLS}`,
    [id, a.amount, reason, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'integration.refund.request', targetType: 'payment_refund', targetId: r.rows[0]!.id as string, detail: { amount: a.amount } });
  return rview(r.rows[0]!);
}
/** A different person approves; then the provider is asked (idempotent on the refund id). A manual payment's refund is completed by the person who returns the money, and recorded. */
export async function decideRefund(pool: Pool, ctx: RequestContext, call: CallDeps | null, refundId: string, approve: boolean): Promise<RefundView> {
  assertId(refundId, 'refund');
  const r = await withTenant(pool, ctx, async (tx) => {
    const x = (
      await tx.query<{ intent_id: string; amount: string; status: string; requested_by: string }>(
        `SELECT intent_id, amount::text, status, requested_by FROM integration.payment_refund WHERE id = $1 FOR UPDATE`,
        [refundId],
      )
    ).rows[0];
    if (!x) throw notFound('refund');
    if (x.status !== 'REQUESTED') throw new DomainError('INVALID_TRANSITION', `a refund that is ${x.status.toLowerCase()} cannot be decided`);
    if (x.requested_by === ctx.actorId) throw new DomainError('SELF_APPROVAL_FORBIDDEN', 'a different person must approve a refund');
    await tx.query(`UPDATE integration.payment_refund SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1`, [
      refundId,
      approve ? 'APPROVED' : 'REJECTED',
      ctx.actorId,
    ]);
    return { ...x, intent: await getPayment(tx, x.intent_id) };
  });
  if (!approve)
    return withTenant(pool, ctx, async (tx) => rview((await tx.query(`SELECT ${RCOLS} FROM integration.payment_refund WHERE id = $1`, [refundId])).rows[0]!));
  let status = 'COMPLETED';
  let providerRef: string | null = null;
  if (r.intent.connectionId) {
    if (!call) throw new DomainError('INTEGRATION_NOT_CONFIGURED', 'connectors are not configured on this server');
    const out = await callConnector(
      pool,
      ctx,
      call,
      r.intent.connectionId,
      'refund',
      { providerRef: r.intent.providerRef, amount: r.amount },
      `refund-${refundId}`,
    );
    status = out.status === 'SUCCEEDED' ? 'COMPLETED' : out.status === 'UNKNOWN' ? 'APPROVED' : 'FAILED';
    providerRef = out.status === 'SUCCEEDED' ? String(obj(out.result).providerRef ?? '') || null : null;
  }
  return withTenant(pool, ctx, async (tx) => {
    const u = await tx.query(`UPDATE integration.payment_refund SET status = $2, provider_ref = $3 WHERE id = $1 RETURNING ${RCOLS}`, [
      refundId,
      status,
      providerRef,
    ]);
    if (status === 'COMPLETED')
      await tx.query(`UPDATE integration.payment_intent SET refunded_amount = refunded_amount + $2, updated_at = now() WHERE id = $1`, [r.intent.id, r.amount]);
    await writeAudit(tx, { action: 'integration.refund.decide', targetType: 'payment_refund', targetId: refundId, detail: { status } });
    return rview(u.rows[0]!);
  });
}
export async function listRefunds(tx: Tx, intentId?: string): Promise<RefundView[]> {
  if (intentId) assertId(intentId, 'payment');
  return (
    await tx.query(`SELECT ${RCOLS} FROM integration.payment_refund WHERE ($1::uuid IS NULL OR intent_id = $1) ORDER BY created_at DESC LIMIT 100`, [
      intentId ?? null,
    ])
  ).rows.map(rview);
}

// ---- settlements and reconciliation (D3402 s5) -------------------------------------------------------------------------------------------------------------------------
export interface SettlementView {
  id: string;
  providerRef: string;
  amount: string;
  fee: string;
  net: string;
  payoutDate: string;
  bankReference: string | null;
  matchStatus: string;
  intentId: string | null;
  note: string | null;
}
const SCOLS = `id, provider_ref, amount::text, fee::text, net::text, payout_date::text, bank_reference, match_status, intent_id, note`;
const sview = (r: Record<string, unknown>): SettlementView => ({
  id: r.id as string,
  providerRef: r.provider_ref as string,
  amount: r.amount as string,
  fee: r.fee as string,
  net: r.net as string,
  payoutDate: r.payout_date as string,
  bankReference: (r.bank_reference as string | null) ?? null,
  matchStatus: r.match_status as string,
  intentId: (r.intent_id as string | null) ?? null,
  note: (r.note as string | null) ?? null,
});

/** Imports a provider settlement report (a list of lines) and matches each with our captured payments. Re-importing the same lines changes nothing. */
export async function importSettlements(
  tx: Tx,
  connectionId: string,
  body: unknown,
): Promise<{ imported: number; duplicates: number; byStatus: Record<string, number> }> {
  assertId(connectionId, 'connection');
  await getConnection(tx, connectionId);
  const lines = obj(body).lines;
  if (!Array.isArray(lines) || lines.length === 0 || lines.length > 5000) throw bad('lines', 'send 1 to 5000 settlement lines');
  const byStatus: Record<string, number> = {};
  let imported = 0;
  let duplicates = 0;
  for (const [i, raw] of lines.entries()) {
    const l = obj(raw);
    const num = (k: string, d?: string): string => {
      const v = l[k] === undefined ? d : String(l[k]);
      if (v === undefined || !/^-?\d{1,12}(\.\d{1,2})?$/.test(v)) throw bad(`lines[${i}].${k}`, 'must be an amount with at most two decimals');
      return v;
    };
    const providerRef = text(l.providerRef, `lines[${i}].providerRef`, 3, 120);
    const amount = num('amount');
    const fee = num('fee', '0');
    const taxOnFee = num('taxOnFee', '0');
    const net = num('net', toFixed(dec(amount) - dec(fee) - dec(taxOnFee), 2));
    const payout = String(l.payoutDate ?? '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(payout)) throw bad(`lines[${i}].payoutDate`, 'must be a date (YYYY-MM-DD)');
    const ours = (
      await tx.query<{ id: string; amount: string; fee: string | null }>(
        `SELECT id, captured_amount::text AS amount, fee::text FROM integration.payment_intent WHERE provider_ref = $1 AND status = 'CAPTURED'`,
        [providerRef],
      )
    ).rows[0];
    const cap: CapturedPayment | undefined = ours ? { id: ours.id, providerRef, amount: ours.amount, fee: ours.fee } : undefined;
    // the provider's own arithmetic must hold: net = amount less fee less tax on the fee (the tax is added back so the comparison is amount less fee)
    const status = matchLine({ providerRef, amount, fee, net: toFixed(dec(net) + dec(taxOnFee), 2) }, cap);
    const ins = await tx.query(
      `INSERT INTO integration.settlement_line (tenant_id, id, connection_id, provider_ref, amount, fee, tax_on_fee, net, payout_date, bank_reference, match_status, intent_id)
       VALUES (shared.current_tenant(), gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (tenant_id, connection_id, provider_ref) DO NOTHING RETURNING id`,
      [
        connectionId,
        providerRef,
        amount,
        fee,
        taxOnFee,
        net,
        payout,
        typeof l.bankReference === 'string' ? l.bankReference.slice(0, 60) : null,
        status,
        cap?.id ?? null,
      ],
    );
    if (!ins.rows[0]) duplicates++;
    else {
      imported++;
      byStatus[status] = (byStatus[status] ?? 0) + 1;
    }
  }
  await writeAudit(tx, { action: 'integration.settlement.import', targetType: 'connection', targetId: connectionId, detail: { imported, duplicates } });
  return { imported, duplicates, byStatus };
}
export async function listSettlements(tx: Tx, f: { matchStatus?: string; connectionId?: string; limit?: number }): Promise<SettlementView[]> {
  if (f.connectionId) assertId(f.connectionId, 'connection');
  return (
    await tx.query(
      `SELECT ${SCOLS} FROM integration.settlement_line WHERE ($1::text IS NULL OR match_status = $1) AND ($2::uuid IS NULL OR connection_id = $2) ORDER BY payout_date DESC, id LIMIT $3`,
      [f.matchStatus ?? null, f.connectionId ?? null, Math.min(Math.max(f.limit ?? 100, 1), 500)],
    )
  ).rows.map(sview);
}
/** The reconciliation view: the lines that do not agree, and our captured payments the provider has not paid out. */
export async function reconciliation(tx: Tx, graceDays = 3, now: Date = new Date()) {
  const exceptions = await listSettlements(tx, {});
  const captured = (
    await tx.query<{ id: string; provider_ref: string; amount: string; fee: string | null; captured_at: Date }>(
      `SELECT id, provider_ref, captured_amount::text AS amount, fee::text, captured_at FROM integration.payment_intent WHERE status = 'CAPTURED' AND provider_ref IS NOT NULL AND connection_id IS NOT NULL`,
    )
  ).rows;
  const settled = new Set((await tx.query<{ provider_ref: string }>(`SELECT provider_ref FROM integration.settlement_line`)).rows.map((r) => r.provider_ref));
  const missing = missingInProvider(
    captured.map((c) => ({ id: c.id, providerRef: c.provider_ref, amount: c.amount, fee: c.fee, capturedAt: c.captured_at })),
    settled,
    now,
    graceDays,
  );
  const counts: Record<string, number> = {};
  for (const e of exceptions) counts[e.matchStatus] = (counts[e.matchStatus] ?? 0) + 1;
  return { counts, exceptions: exceptions.filter((e) => !['MATCHED'].includes(e.matchStatus)), missingInProvider: missing };
}
/** A person closes an exception with a written reason (the booking of fees or a chargeback is done in the accounts). */
export async function resolveSettlement(tx: Tx, id: string, body: unknown): Promise<SettlementView> {
  assertId(id, 'settlement line');
  const note = text(obj(body).note, 'note', 5, 300);
  const r = await tx.query(
    `UPDATE integration.settlement_line SET match_status = 'MATCHED', note = $2, resolved_by = $3, resolved_at = now() WHERE id = $1 AND match_status <> 'MATCHED' RETURNING ${SCOLS}`,
    [id, note, tx.ctx.actorId],
  );
  if (!r.rows[0]) {
    if (!(await tx.query(`SELECT 1 FROM integration.settlement_line WHERE id = $1`, [id])).rowCount) throw notFound('settlement line');
    throw new DomainError('INVALID_TRANSITION', 'the line already agrees');
  }
  await writeAudit(tx, { action: 'integration.settlement.resolve', targetType: 'settlement_line', targetId: id, detail: { note } });
  return sview(r.rows[0]);
}

export async function paymentByReference(tx: Tx, reference: string): Promise<IntentView | null> {
  const r = (await tx.query(`SELECT ${COLS} FROM integration.payment_intent WHERE reference = $1`, [reference])).rows[0];
  return r ? view(r) : null;
}
