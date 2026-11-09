import { Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, emit, fieldError, notFound } from './common.ts';
import { openQuarantine } from './quarantine.ts';

// UC-332 authenticity and provenance evidence. A check records the code (manufacturer code or QR text), how it was checked and the result. FAILED holds the batch: it is quarantined in M05 and a
// quarantine case is opened (UNVERIFIABLE is recorded and listed, not held, because the franchise decides). Verification through a manufacturer service is optional: the adapter's answer is passed in
// as `method: SERVICE`; without one a person records a MANUAL check.

export interface AuthenticityView {
  id: string;
  skuId: string;
  batchId: string | null;
  code: string;
  context: string;
  method: string;
  outcome: 'VERIFIED' | 'FAILED' | 'UNVERIFIABLE';
  evidenceRef: string | null;
  note: string | null;
  quarantineId: string | null;
  checkedAt: string;
}
const COLS = `id::text, sku_id::text, batch_id::text, code_text, context, method, outcome, evidence_ref, note, quarantine_id::text, checked_at`;
const view = (x: Record<string, unknown>): AuthenticityView => ({
  id: x.id as string,
  skuId: x.sku_id as string,
  batchId: (x.batch_id as string | null) ?? null,
  code: x.code_text as string,
  context: x.context as string,
  method: x.method as string,
  outcome: x.outcome as AuthenticityView['outcome'],
  evidenceRef: (x.evidence_ref as string | null) ?? null,
  note: (x.note as string | null) ?? null,
  quarantineId: (x.quarantine_id as string | null) ?? null,
  checkedAt: (x.checked_at as Date).toISOString(),
});
export async function recordAuthenticityCheck(tx: Tx, body: unknown, userId?: string): Promise<AuthenticityView> {
  const r = new Reader(body, ['skuId', 'batchId', 'code', 'context', 'method', 'outcome', 'evidenceRef', 'note']);
  const skuId = r.uuid('skuId', { required: true });
  const batchId = r.uuid('batchId', { nullable: true });
  const code = r.str('code', { min: 2, max: 200, required: true });
  const context = r.oneOf('context', ['RECEIPT', 'SALE', 'STOCK', 'OTHER'] as const, true);
  const method = r.oneOf('method', ['MANUAL', 'SERVICE'] as const) ?? 'MANUAL';
  const outcome = r.oneOf('outcome', ['VERIFIED', 'FAILED', 'UNVERIFIABLE'] as const, true);
  const evidenceRef = r.str('evidenceRef', { min: 1, max: 300, nullable: true });
  const note = r.str('note', { min: 1, max: 500, nullable: true });
  r.done();
  if (!(await tx.query(`SELECT 1 FROM catalogue.sku WHERE id = $1`, [skuId])).rows[0]) throw fieldError('skuId', 'product not found');
  if (batchId) {
    const b = await tx.query<{ sku_id: string }>(`SELECT sku_id::text FROM inventory.batch WHERE id = $1`, [batchId]);
    if (!b.rows[0]) throw fieldError('batchId', 'batch not found');
    if (b.rows[0].sku_id !== skuId) throw fieldError('batchId', 'the batch belongs to another product');
  }
  const id = uuidv7();
  let quarantineId: string | null = null;
  if (outcome === 'FAILED' && batchId) {
    const q = await openQuarantine(
      tx,
      { batchId, reasonCode: 'AUTHENTICITY', reason: `authenticity check failed for code ${code}` },
      { sourceType: 'compliance.authenticity_check', sourceId: id },
      userId,
    );
    quarantineId = q.id;
  }
  await tx.query(
    `INSERT INTO compliance.authenticity_check (tenant_id, id, sku_id, batch_id, code_text, context, method, outcome, evidence_ref, note, quarantine_id, checked_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
    [id, skuId, batchId ?? null, code, context, method, outcome, evidenceRef ?? null, note ?? null, quarantineId, userId ?? null],
  );
  await audit(tx, 'compliance.authenticity.check', 'compliance.authenticity_check', id, { outcome, held: !!quarantineId });
  if (outcome !== 'VERIFIED') await emit(tx, 'compliance.authenticity_check', id, 'SuspectProductFound', { checkId: id, outcome, batchId: batchId ?? null });
  return getAuthenticity(tx, id);
}
export async function listAuthenticity(tx: Tx, f: { skuId?: string; batchId?: string; outcome?: string } = {}): Promise<AuthenticityView[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM compliance.authenticity_check WHERE ($1::uuid IS NULL OR sku_id = $1) AND ($2::uuid IS NULL OR batch_id = $2) AND ($3::text IS NULL OR outcome = $3) ORDER BY checked_at DESC LIMIT 300`,
    [f.skuId ?? null, f.batchId ?? null, f.outcome ?? null],
  );
  return r.rows.map(view);
}
export async function getAuthenticity(tx: Tx, id: string): Promise<AuthenticityView> {
  assertId(id, 'authenticity check');
  const r = await tx.query(`SELECT ${COLS} FROM compliance.authenticity_check WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('authenticity check');
  return view(r.rows[0]);
}
