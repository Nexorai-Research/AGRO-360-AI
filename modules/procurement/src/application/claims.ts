import { DomainError, dec, mul, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { Reader } from '../domain/procurement.ts';
import { assertId, assertInScope, audit, emit, fieldError, nextCounter, notFound, scopeClause } from './common.ts';

// UC-311 shortage and damage claims, UC-100 rejection note and discrepancy workflow, UC-296 receipt discrepancy items (D2704 section 8).
// A claim is raised against a POSTED receipt line: SHORT (ordered more than received), EXCESS (received more than ordered), WRONG_ITEM, BATCH_MISMATCH, REJECTED, DAMAGED.
// OPEN -> CLAIMED (sent to the supplier) -> RESOLVED (credit note / replacement / accepted / returned) or WRITTEN_OFF by a DIFFERENT user (also a database CHECK).
// Rejected and damaged goods were never booked at cost and the bill is made from the received quantity, so resolving or writing off a claim has no ledger effect: it is a record
// with a value (quantity x unit cost) so the loss and the supplier's response can be reported. The credit note itself is received through the debit-note settlement (UC-298).

export const CLAIM_KINDS = ['SHORT', 'EXCESS', 'WRONG_ITEM', 'BATCH_MISMATCH', 'REJECTED', 'DAMAGED'] as const;
export const CLAIM_RESOLUTIONS = ['CREDIT_NOTE', 'REPLACEMENT', 'ACCEPTED_BY_SUPPLIER', 'RETURNED_TO_SUPPLIER'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

export interface ClaimView {
  id: string;
  number: string;
  grnId: string;
  grnNumber: string | null;
  grnLineId: string;
  supplierId: string;
  supplierName: string;
  branchId: string;
  skuId: string;
  skuCode: string;
  kind: ClaimKind;
  qty: string;
  value: string;
  status: 'OPEN' | 'CLAIMED' | 'RESOLVED' | 'WRITTEN_OFF';
  resolution: string | null;
  resolvedAmount: string | null;
  reference: string | null;
  note: string | null;
  raisedBy: string;
  raisedAt: string;
  ageDays: number;
  decidedBy: string | null;
  decisionNote: string | null;
}
const COLS = `c.id, c.number, c.grn_id, g.number AS grn_number, c.grn_line_id, c.supplier_id, s.name AS supplier_name, c.branch_id, c.sku_id, k.code AS sku_code, c.kind, c.qty::text, c.value::text,
  c.status, c.resolution, c.resolved_amount::text, c.reference, c.note, c.raised_by, c.raised_at, c.decided_by, c.decision_note,
  (now() AT TIME ZONE 'Asia/Kolkata')::date - (c.raised_at AT TIME ZONE 'Asia/Kolkata')::date AS age_days`;
const FROM = `procurement.receipt_claim c JOIN procurement.grn g ON g.tenant_id = c.tenant_id AND g.id = c.grn_id JOIN procurement.supplier s ON s.tenant_id = c.tenant_id AND s.id = c.supplier_id
  JOIN catalogue.sku k ON k.tenant_id = c.tenant_id AND k.id = c.sku_id`;
const view = (x: Record<string, any>): ClaimView => ({
  id: x.id,
  number: x.number,
  grnId: x.grn_id,
  grnNumber: x.grn_number ?? null,
  grnLineId: x.grn_line_id,
  supplierId: x.supplier_id,
  supplierName: x.supplier_name,
  branchId: x.branch_id,
  skuId: x.sku_id,
  skuCode: x.sku_code,
  kind: x.kind,
  qty: x.qty,
  value: x.value,
  status: x.status,
  resolution: x.resolution ?? null,
  resolvedAmount: x.resolved_amount ?? null,
  reference: x.reference ?? null,
  note: x.note ?? null,
  raisedBy: x.raised_by,
  raisedAt: (x.raised_at as Date).toISOString(),
  ageDays: Number(x.age_days),
  decidedBy: x.decided_by ?? null,
  decisionNote: x.decision_note ?? null,
});

async function load(tx: Tx, id: string, scope: readonly string[] | undefined, lock = false): Promise<ClaimView> {
  assertId(id, 'claim');
  const r = await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE c.id = $1 ${lock ? 'FOR UPDATE OF c' : ''}`, [id]);
  if (!r.rows[0]) throw notFound('claim');
  assertInScope(scope, r.rows[0].branch_id, 'claim');
  return view(r.rows[0]);
}
export const getClaim = (tx: Tx, id: string, scope?: readonly string[]): Promise<ClaimView> => load(tx, id, scope);

export async function listClaims(
  tx: Tx,
  f: { status?: string; supplierId?: string; kind?: string; grnId?: string; limit?: number; scope?: readonly string[] } = {},
): Promise<ClaimView[]> {
  const p: unknown[] = [];
  let where = 'WHERE true' + scopeClause(f.scope, 'c.branch_id', p);
  for (const [col, v] of [
    ['c.status', f.status],
    ['c.supplier_id::text', f.supplierId],
    ['c.kind', f.kind],
    ['c.grn_id::text', f.grnId],
  ] as const) {
    if (!v) continue;
    p.push(v);
    where += ` AND ${col} = $${p.length}`;
  }
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 500));
  return (await tx.query(`SELECT ${COLS} FROM ${FROM} ${where} ORDER BY c.raised_at DESC LIMIT $${p.length}`, p)).rows.map(view);
}

// ---- what a receipt line can still be claimed for ----------------------------------------------------------------------------------------------------
interface LineFacts {
  grnId: string;
  grnNo: string | null;
  grnStatus: string;
  supplierId: string;
  branchId: string;
  skuId: string;
  skuCode: string;
  lineNo: number;
  ordered: string | null;
  received: string;
  rejected: string;
  damaged: string;
  unitCost: string;
  batchNo: string | null;
}
async function lineFacts(tx: Tx, grnLineId: string): Promise<LineFacts> {
  assertId(grnLineId, 'receipt line');
  const r = await tx.query(
    `SELECT l.grn_id::text, g.number, g.status, g.supplier_id::text, g.branch_id::text, l.sku_id::text, k.code AS sku_code, l.line_no, l.ordered_qty::text, l.received_qty::text, l.rejected_qty::text,
            l.damaged_qty::text, l.unit_cost::text, l.batch_no
       FROM procurement.grn_line l JOIN procurement.grn g ON g.tenant_id = l.tenant_id AND g.id = l.grn_id JOIN catalogue.sku k ON k.tenant_id = l.tenant_id AND k.id = l.sku_id WHERE l.id = $1`,
    [grnLineId],
  );
  const x = r.rows[0];
  if (!x) throw notFound('receipt line');
  return {
    grnId: x.grn_id,
    grnNo: x.number,
    grnStatus: x.status,
    supplierId: x.supplier_id,
    branchId: x.branch_id,
    skuId: x.sku_id,
    skuCode: x.sku_code,
    lineNo: x.line_no,
    ordered: x.ordered_qty,
    received: x.received_qty,
    rejected: x.rejected_qty,
    damaged: x.damaged_qty,
    unitCost: x.unit_cost,
    batchNo: x.batch_no,
  };
}
/** The most a line can be claimed for under a kind, before the claims already raised. Null when the kind does not apply to the line. */
function capOf(l: LineFacts, kind: ClaimKind): bigint | null {
  const rec = dec(l.received);
  switch (kind) {
    case 'REJECTED':
      return dec(l.rejected);
    case 'DAMAGED':
      return dec(l.damaged);
    case 'SHORT':
      return l.ordered === null ? null : dec(l.ordered) > rec ? dec(l.ordered) - rec : 0n;
    case 'EXCESS':
      return l.ordered === null ? null : rec > dec(l.ordered) ? rec - dec(l.ordered) : 0n;
    default:
      return rec; // WRONG_ITEM, BATCH_MISMATCH: up to what was received
  }
}
async function claimedSoFar(tx: Tx, grnLineId: string, kind: ClaimKind): Promise<bigint> {
  const r = await tx.query<{ n: string }>(`SELECT coalesce(sum(qty), 0)::text AS n FROM procurement.receipt_claim WHERE grn_line_id = $1 AND kind = $2`, [
    grnLineId,
    kind,
  ]);
  return dec(r.rows[0]!.n);
}

async function insertClaim(tx: Tx, l: LineFacts, grnLineId: string, kind: ClaimKind, qty: bigint, note: string | null): Promise<string> {
  const id = uuidv7();
  const n = await nextCounter(tx, 'CLAIM');
  const number = `CLM-${String(n).padStart(5, '0')}`;
  await tx.query(
    `INSERT INTO procurement.receipt_claim (tenant_id, id, number, grn_id, grn_line_id, supplier_id, branch_id, sku_id, kind, qty, value, note, raised_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9::numeric, $10::numeric, $11, $12)`,
    [id, number, l.grnId, grnLineId, l.supplierId, l.branchId, l.skuId, kind, toFixed(qty, 6), toFixed(mul(qty, dec(l.unitCost)), 4), note, tx.ctx.actorId],
  );
  await audit(tx, 'procurement.claim.raise', 'procurement.receipt_claim', id, { number, kind, qty: toFixed(qty, 6), grnId: l.grnId });
  await emit(tx, 'ReceiptClaim', id, 'SupplierClaimRaised', { claimId: id, number, kind, supplierId: l.supplierId, grnId: l.grnId, qty: toFixed(qty, 6) });
  return id;
}

/** Raises one claim against a receipt line. Without a quantity the whole remaining claimable quantity of that kind is claimed. */
export async function raiseClaim(tx: Tx, body: unknown, scope?: readonly string[]): Promise<ClaimView> {
  const r = new Reader(body, ['grnLineId', 'kind', 'qty', 'note']);
  const grnLineId = r.uuid('grnLineId', { required: true }) as string | undefined;
  const kind = r.oneOf('kind', CLAIM_KINDS, true);
  const qty = r.decimal('qty', { dp: 6, positive: true }) as string | undefined;
  const note = r.str('note', { max: 500, nullable: true });
  r.done();
  const l = await lineFacts(tx, grnLineId!);
  assertInScope(scope, l.branchId, 'receipt line');
  if (l.grnStatus !== 'RECEIVED') throw new DomainError('GRN_NOT_POSTED', 'a claim is raised against a posted receipt');
  const cap = capOf(l, kind!);
  if (cap === null) throw fieldError('kind', `${kind} needs the ordered quantity, which this receipt line does not have`);
  const left = cap - (await claimedSoFar(tx, grnLineId!, kind!));
  if (left <= 0n) throw new DomainError('NOTHING_TO_CLAIM', `nothing is left to claim as ${kind} on this line`);
  const want = qty ? dec(qty) : left;
  if (want > left)
    throw new DomainError('CLAIM_EXCEEDS_RECEIPT', `at most ${toFixed(left, 6)} can still be claimed as ${kind} on this line`, {
      errors: [{ field: 'qty', message: `at most ${toFixed(left, 6)}` }],
    });
  const id = await insertClaim(tx, l, grnLineId!, kind!, want, note ?? null);
  return load(tx, id, scope);
}

/** UC-100: opens a claim for every rejected, damaged or short quantity of a posted receipt that has none yet. Safe to repeat. */
export async function raiseClaimsForReceipt(tx: Tx, grnId: string, scope?: readonly string[]): Promise<{ raised: ClaimView[] }> {
  assertId(grnId, 'receipt');
  const lines = await tx.query<{ id: string }>(`SELECT id::text FROM procurement.grn_line WHERE grn_id = $1 ORDER BY line_no`, [grnId]);
  if (!lines.rows[0]) throw notFound('receipt');
  const raised: string[] = [];
  for (const row of lines.rows) {
    const l = await lineFacts(tx, row.id);
    assertInScope(scope, l.branchId, 'receipt');
    if (l.grnStatus !== 'RECEIVED') throw new DomainError('GRN_NOT_POSTED', 'claims are raised from a posted receipt');
    for (const kind of ['REJECTED', 'DAMAGED', 'SHORT'] as const) {
      const cap = capOf(l, kind);
      if (cap === null) continue;
      const left = cap - (await claimedSoFar(tx, row.id, kind));
      if (left > 0n) raised.push(await insertClaim(tx, l, row.id, kind, left, 'raised from the receipt'));
    }
  }
  const out: ClaimView[] = [];
  for (const id of raised) out.push(await load(tx, id, scope));
  return { raised: out };
}

// ---- workflow ----------------------------------------------------------------------------------------------------------------------------------------
function needState(c: ClaimView, ok: ClaimView['status'][], to: string): void {
  if (!ok.includes(c.status)) throw new DomainError('INVALID_STATE', `a claim that is ${c.status} cannot be ${to}`);
}
export async function sendClaim(tx: Tx, id: string, scope?: readonly string[]): Promise<ClaimView> {
  const c = await load(tx, id, scope, true);
  needState(c, ['OPEN'], 'sent');
  await tx.query(`UPDATE procurement.receipt_claim SET status = 'CLAIMED', claimed_at = now(), version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'procurement.claim.send', 'procurement.receipt_claim', id, { number: c.number });
  return load(tx, id, scope);
}
export async function resolveClaim(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<ClaimView> {
  const r = new Reader(body, ['resolution', 'amount', 'reference', 'note']);
  const resolution = r.oneOf('resolution', CLAIM_RESOLUTIONS, true);
  const amount = r.decimal('amount', { dp: 2 }) as string | undefined;
  const reference = r.str('reference', { max: 100, nullable: true });
  const note = r.str('note', { max: 500, nullable: true });
  if (resolution === 'CREDIT_NOTE' && !amount) r.fail('amount', 'is required for a credit note');
  r.done();
  const c = await load(tx, id, scope, true);
  needState(c, ['OPEN', 'CLAIMED'], 'resolved');
  await tx.query(
    `UPDATE procurement.receipt_claim SET status = 'RESOLVED', resolution = $2, resolved_amount = $3::numeric, reference = $4, decision_note = $5, decided_by = $6, decided_at = now(), version = version + 1 WHERE id = $1`,
    [id, resolution, amount ?? null, reference ?? null, note ?? null, tx.ctx.actorId],
  );
  await audit(tx, 'procurement.claim.resolve', 'procurement.receipt_claim', id, { number: c.number, resolution });
  await emit(tx, 'ReceiptClaim', id, 'SupplierClaimResolved', { claimId: id, number: c.number, resolution, supplierId: c.supplierId });
  return load(tx, id, scope);
}
/** Gives up the claim. Another user than the one who raised it must do it, with a reason. */
export async function writeOffClaim(tx: Tx, id: string, body: unknown, scope?: readonly string[]): Promise<ClaimView> {
  const r = new Reader(body, ['note']);
  const note = r.str('note', { min: 3, max: 500, required: true }) as string | undefined;
  r.done();
  const c = await load(tx, id, scope, true);
  needState(c, ['OPEN', 'CLAIMED'], 'written off');
  if (c.raisedBy === tx.ctx.actorId) throw new DomainError('SELF_APPROVAL', 'the person who raised a claim cannot write it off');
  await tx.query(
    `UPDATE procurement.receipt_claim SET status = 'WRITTEN_OFF', decision_note = $2, decided_by = $3, decided_at = now(), version = version + 1 WHERE id = $1`,
    [id, note, tx.ctx.actorId],
  );
  await audit(tx, 'procurement.claim.writeoff', 'procurement.receipt_claim', id, { number: c.number, value: c.value });
  return load(tx, id, scope);
}

// ---- ageing (UC-311) --------------------------------------------------------------------------------------------------------------------------------
export const CLAIM_AGE_BUCKETS = ['0-7', '8-15', '16-30', '31+'] as const;
export interface ClaimAgeing {
  rows: {
    supplierId: string;
    supplierName: string;
    buckets: Record<(typeof CLAIM_AGE_BUCKETS)[number], { count: number; value: string }>;
    count: number;
    value: string;
  }[];
}
/** Open and sent-but-unanswered claims by supplier and age in days since they were raised. */
export async function claimsAgeing(tx: Tx, scope?: readonly string[]): Promise<ClaimAgeing> {
  const p: unknown[] = [];
  const where = scopeClause(scope, 'c.branch_id', p);
  const r = await tx.query(
    `SELECT c.supplier_id, s.name, CASE WHEN a <= 7 THEN '0-7' WHEN a <= 15 THEN '8-15' WHEN a <= 30 THEN '16-30' ELSE '31+' END AS bucket, count(*)::int AS n, sum(c.value)::text AS v
       FROM (SELECT c.*, (now() AT TIME ZONE 'Asia/Kolkata')::date - (c.raised_at AT TIME ZONE 'Asia/Kolkata')::date AS a FROM procurement.receipt_claim c WHERE c.status IN ('OPEN','CLAIMED')) c
       JOIN procurement.supplier s ON s.tenant_id = c.tenant_id AND s.id = c.supplier_id WHERE true ${where}
      GROUP BY c.supplier_id, s.name, bucket ORDER BY s.name`,
    p,
  );
  const by = new Map<string, ClaimAgeing['rows'][number]>();
  for (const x of r.rows) {
    let row = by.get(x.supplier_id);
    if (!row) {
      row = {
        supplierId: x.supplier_id,
        supplierName: x.name,
        buckets: Object.fromEntries(CLAIM_AGE_BUCKETS.map((b) => [b, { count: 0, value: '0.0000' }])) as ClaimAgeing['rows'][number]['buckets'],
        count: 0,
        value: '0.0000',
      };
      by.set(x.supplier_id, row);
    }
    row.buckets[x.bucket as (typeof CLAIM_AGE_BUCKETS)[number]] = { count: x.n, value: x.v };
    row.count += x.n;
    row.value = toFixed(dec(row.value) + dec(x.v), 4);
  }
  return { rows: [...by.values()] };
}

// ---- UC-296 the discrepancy items of a receipt, and UC-100 the printable rejection note --------------------------------------------------------------
export interface DiscrepancyLine {
  grnLineId: string;
  lineNo: number;
  skuCode: string;
  batchNo: string | null;
  ordered: string | null;
  received: string;
  short: string;
  excess: string;
  rejected: string;
  damaged: string;
  claimed: Record<string, string>;
}
export async function receiptDiscrepancies(
  tx: Tx,
  grnId: string,
  scope?: readonly string[],
): Promise<{ grnId: string; number: string | null; lines: DiscrepancyLine[] }> {
  assertId(grnId, 'receipt');
  const g = await tx.query(`SELECT number, branch_id::text FROM procurement.grn WHERE id = $1`, [grnId]);
  if (!g.rows[0]) throw notFound('receipt');
  assertInScope(scope, g.rows[0].branch_id, 'receipt');
  const ls = await tx.query<{ id: string }>(`SELECT id::text FROM procurement.grn_line WHERE grn_id = $1 ORDER BY line_no`, [grnId]);
  const lines: DiscrepancyLine[] = [];
  for (const row of ls.rows) {
    const l = await lineFacts(tx, row.id);
    const c = await tx.query<{ kind: string; n: string }>(
      `SELECT kind, sum(qty)::text AS n FROM procurement.receipt_claim WHERE grn_line_id = $1 GROUP BY kind`,
      [row.id],
    );
    lines.push({
      grnLineId: row.id,
      lineNo: l.lineNo,
      skuCode: l.skuCode,
      batchNo: l.batchNo,
      ordered: l.ordered,
      received: l.received,
      short: toFixed(capOf(l, 'SHORT') ?? 0n, 6),
      excess: toFixed(capOf(l, 'EXCESS') ?? 0n, 6),
      rejected: l.rejected,
      damaged: l.damaged,
      claimed: Object.fromEntries(c.rows.map((x) => [x.kind, x.n])),
    });
  }
  return { grnId, number: g.rows[0].number, lines };
}

const esc = (s: unknown): string => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
/** Printable rejection note for a posted receipt: the rejected and damaged lines with the reason and the claim numbers. PDF is not generated (no library decision, CR-42). */
export async function renderRejectionNoteHtml(tx: Tx, grnId: string, scope?: readonly string[]): Promise<string> {
  const d = await receiptDiscrepancies(tx, grnId, scope);
  const h = await tx.query(
    `SELECT g.number, to_char(g.receipt_date,'YYYY-MM-DD') AS d, g.challan_no, s.name AS supplier FROM procurement.grn g JOIN procurement.supplier s ON s.tenant_id = g.tenant_id AND s.id = g.supplier_id WHERE g.id = $1`,
    [grnId],
  );
  const reasons = await tx.query<{ id: string; reject_reason: string | null }>(`SELECT id::text, reject_reason FROM procurement.grn_line WHERE grn_id = $1`, [
    grnId,
  ]);
  const why = new Map(reasons.rows.map((x) => [x.id, x.reject_reason]));
  const claims = await listClaims(tx, { grnId, ...(scope ? { scope } : {}) });
  const rows = d.lines
    .filter((l) => Number(l.rejected) + Number(l.damaged) > 0)
    .map(
      (l) =>
        `<tr><td>${l.lineNo}</td><td>${esc(l.skuCode)}</td><td>${esc(l.batchNo ?? '')}</td><td>${esc(l.rejected)}</td><td>${esc(l.damaged)}</td><td>${esc(why.get(l.grnLineId) ?? '')}</td><td>${esc(
          claims
            .filter((c) => c.grnLineId === l.grnLineId)
            .map((c) => c.number)
            .join(', '),
        )}</td></tr>`,
    )
    .join('');
  const x = h.rows[0]!;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Rejection note ${esc(x.number)}</title></head><body><h1>Rejection note</h1><p>Receipt ${esc(x.number)} dated ${esc(x.d)} from ${esc(x.supplier)}${x.challan_no ? `, challan ${esc(x.challan_no)}` : ''}</p><table border="1" cellpadding="4"><thead><tr><th>#</th><th>Product</th><th>Batch</th><th>Rejected</th><th>Damaged</th><th>Reason</th><th>Claim</th></tr></thead><tbody>${rows}</tbody></table></body></html>`;
}
