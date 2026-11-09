import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, emit, fieldError, nextNo, notFound, staleVersion, today } from './common.ts';
import { openQuarantine } from './quarantine.ts';

// UC-326 product samples and inspections. The quantity leaves stock through an adjustment with a reason (the caller's `deductStock` callback posts it, so the movement stays in the stock ledger and the
// sample can be traced from stock to result). Every hand-over is an immutable custody event. A result is immutable; FAIL with batch action QUARANTINE holds the batch through M05 (UC-327).

export type DeductStock = (a: { skuId: string; batchId: string; warehouseId: string; qty: string; sampleNo: string; date: string }) => Promise<string | null>;
export interface SampleView {
  id: string;
  sampleNo: string;
  skuId: string;
  batchId: string;
  warehouseId: string;
  qty: string;
  purpose: 'INTERNAL' | 'AUTHORITY';
  authority: string | null;
  takenBy: string;
  takenOn: string;
  status: 'TAKEN' | 'IN_CUSTODY' | 'RESULT_RECORDED' | 'CLOSED';
  adjustmentId: string | null;
  caseId: string | null;
  recallId: string | null;
  version: number;
  custody?: { from: string; to: string; note: string | null; at: string }[];
  results?: { outcome: string; lab: string | null; reportRef: string | null; detail: string | null; batchAction: string | null; at: string }[];
}
const COLS = `id::text, sample_no, sku_id::text, batch_id::text, warehouse_id::text, qty::text, purpose, authority, taken_by, to_char(taken_on,'YYYY-MM-DD') AS d, status, adjustment_id::text, case_id::text, recall_id::text, version`;
const view = (x: Record<string, unknown>): SampleView => ({
  id: x.id as string,
  sampleNo: x.sample_no as string,
  skuId: x.sku_id as string,
  batchId: x.batch_id as string,
  warehouseId: x.warehouse_id as string,
  qty: x.qty as string,
  purpose: x.purpose as SampleView['purpose'],
  authority: (x.authority as string | null) ?? null,
  takenBy: x.taken_by as string,
  takenOn: x.d as string,
  status: x.status as SampleView['status'],
  adjustmentId: (x.adjustment_id as string | null) ?? null,
  caseId: (x.case_id as string | null) ?? null,
  recallId: (x.recall_id as string | null) ?? null,
  version: x.version as number,
});
export async function listSamples(tx: Tx, f: { status?: string; batchId?: string } = {}): Promise<SampleView[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM compliance.sample WHERE ($1::text IS NULL OR status = $1) AND ($2::uuid IS NULL OR batch_id = $2) ORDER BY taken_on DESC, sample_no DESC LIMIT 300`,
    [f.status ?? null, f.batchId ?? null],
  );
  return r.rows.map(view);
}
export async function getSample(tx: Tx, id: string): Promise<SampleView> {
  assertId(id, 'sample');
  const r = await tx.query(`SELECT ${COLS} FROM compliance.sample WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('sample');
  const ev = await tx.query(`SELECT from_party, to_party, note, at FROM compliance.sample_event WHERE sample_id = $1 ORDER BY at, id`, [id]);
  const res = await tx.query(
    `SELECT outcome, lab, report_ref, detail, batch_action, recorded_at FROM compliance.sample_result WHERE sample_id = $1 ORDER BY recorded_at`,
    [id],
  );
  return {
    ...view(r.rows[0]),
    custody: ev.rows.map((e) => ({ from: e.from_party, to: e.to_party, note: e.note ?? null, at: (e.at as Date).toISOString() })),
    results: res.rows.map((e) => ({
      outcome: e.outcome,
      lab: e.lab ?? null,
      reportRef: e.report_ref ?? null,
      detail: e.detail ?? null,
      batchAction: e.batch_action ?? null,
      at: (e.recorded_at as Date).toISOString(),
    })),
  };
}
export async function takeSample(tx: Tx, body: unknown, deductStock?: DeductStock, userId?: string): Promise<SampleView> {
  const r = new Reader(body, ['batchId', 'warehouseId', 'qty', 'purpose', 'authority', 'takenBy', 'takenOn', 'caseId', 'recallId']);
  const batchId = r.uuid('batchId', { required: true });
  const warehouseId = r.uuid('warehouseId', { required: true });
  const qty = r.decimal('qty', { dp: 6, positive: true, required: true });
  const purpose = r.oneOf('purpose', ['INTERNAL', 'AUTHORITY'] as const, true);
  const authority = r.str('authority', { min: 2, max: 200, nullable: true });
  const takenBy = r.str('takenBy', { min: 2, max: 120, required: true });
  const takenOn = r.date('takenOn') ?? (await today(tx));
  const caseId = r.uuid('caseId', { nullable: true });
  const recallId = r.uuid('recallId', { nullable: true });
  if (purpose === 'AUTHORITY' && !authority) r.fail('authority', 'name the authority that took the sample');
  r.done();
  if (takenOn > (await today(tx))) throw fieldError('takenOn', 'cannot be in the future');
  const b = await tx.query<{ sku_id: string }>(`SELECT sku_id::text FROM inventory.batch WHERE id = $1`, [batchId]);
  if (!b.rows[0]) throw fieldError('batchId', 'batch not found');
  if (caseId && !(await tx.query(`SELECT 1 FROM compliance.product_case WHERE id = $1`, [caseId])).rows[0]) throw fieldError('caseId', 'case not found');
  if (recallId && !(await tx.query(`SELECT 1 FROM compliance.recall_case WHERE id = $1`, [recallId])).rows[0]) throw fieldError('recallId', 'recall not found');
  const id = uuidv7();
  const no = await nextNo(tx, 'SAMPLE', 'SMP');
  const adjustmentId = deductStock
    ? await deductStock({ skuId: b.rows[0].sku_id, batchId: batchId!, warehouseId: warehouseId!, qty: qty!, sampleNo: no, date: takenOn })
    : null;
  await tx.query(
    `INSERT INTO compliance.sample (tenant_id, id, sample_no, sku_id, batch_id, warehouse_id, qty, purpose, authority, taken_by, taken_on, adjustment_id, case_id, recall_id, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7, $8, $9, $10::date, $11, $12, $13, $14)`,
    [
      id,
      no,
      b.rows[0].sku_id,
      batchId,
      warehouseId,
      qty,
      purpose,
      authority ?? null,
      takenBy,
      takenOn,
      adjustmentId,
      caseId ?? null,
      recallId ?? null,
      userId ?? null,
    ],
  );
  await tx.query(
    `INSERT INTO compliance.sample_event (tenant_id, id, sample_id, from_party, to_party, note, actor_id) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [uuidv7(), id, 'Stock', takenBy, 'sample taken', userId ?? null],
  );
  await audit(tx, 'compliance.sample.take', 'compliance.sample', id, { sampleNo: no, qty, adjustmentId });
  return getSample(tx, id);
}
/** A hand-over of the sample: who gave it to whom, with a note. Timestamped and immutable. */
export async function addCustody(tx: Tx, id: string, body: unknown, userId?: string): Promise<SampleView> {
  const r = new Reader(body, ['from', 'to', 'note']);
  const from = r.str('from', { min: 1, max: 120, required: true });
  const to = r.str('to', { min: 1, max: 120, required: true });
  const note = r.str('note', { min: 1, max: 500, nullable: true });
  r.done();
  assertId(id, 'sample');
  const u = await tx.query(
    `UPDATE compliance.sample SET status = CASE WHEN status = 'TAKEN' THEN 'IN_CUSTODY' ELSE status END, version = version + 1 WHERE id = $1 AND status <> 'CLOSED' RETURNING id`,
    [id],
  );
  if (!u.rows[0]) throw notFound('open sample');
  await tx.query(
    `INSERT INTO compliance.sample_event (tenant_id, id, sample_id, from_party, to_party, note, actor_id) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [uuidv7(), id, from, to, note ?? null, userId ?? null],
  );
  return getSample(tx, id);
}
export async function recordResult(tx: Tx, id: string, body: unknown, userId?: string): Promise<SampleView> {
  const r = new Reader(body, ['outcome', 'lab', 'reportRef', 'detail', 'batchAction']);
  const outcome = r.oneOf('outcome', ['PASS', 'FAIL', 'INCONCLUSIVE'] as const, true);
  const lab = r.str('lab', { min: 2, max: 200, nullable: true });
  const reportRef = r.str('reportRef', { min: 1, max: 200, nullable: true });
  const detail = r.str('detail', { min: 2, max: 1000, nullable: true });
  const batchAction = r.oneOf('batchAction', ['NONE', 'QUARANTINE'] as const) ?? 'NONE';
  if (outcome === 'FAIL' && batchAction === 'NONE')
    r.fail('batchAction', 'a failed sample needs a decision about the batch (QUARANTINE, or NONE with a reason in detail)');
  if (outcome === 'FAIL' && batchAction === 'NONE' && !detail) r.fail('detail', 'say why the batch stays on sale');
  r.done();
  assertId(id, 'sample');
  const s = await tx.query<{ batch_id: string; status: string }>(`SELECT batch_id::text, status FROM compliance.sample WHERE id = $1 FOR UPDATE`, [id]);
  if (!s.rows[0]) throw notFound('sample');
  if (s.rows[0].status === 'CLOSED') throw new DomainError('INVALID_STATE', 'the sample is closed');
  await tx.query(
    `INSERT INTO compliance.sample_result (tenant_id, id, sample_id, outcome, lab, report_ref, detail, batch_action, recorded_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
    [uuidv7(), id, outcome, lab ?? null, reportRef ?? null, detail ?? null, batchAction, userId ?? null],
  );
  await tx.query(`UPDATE compliance.sample SET status = 'RESULT_RECORDED', version = version + 1 WHERE id = $1`, [id]);
  if (outcome === 'FAIL' && batchAction === 'QUARANTINE')
    await openQuarantine(
      tx,
      { batchId: s.rows[0].batch_id, reasonCode: 'SAMPLE_FAIL', reason: `sample failed${detail ? `: ${detail}` : ''}` },
      { sourceType: 'compliance.sample', sourceId: id },
      userId,
    );
  await audit(tx, 'compliance.sample.result', 'compliance.sample', id, { outcome, batchAction });
  if (outcome === 'FAIL') await emit(tx, 'compliance.sample', id, 'SampleFailed', { sampleId: id, batchId: s.rows[0].batch_id });
  return getSample(tx, id);
}
export async function closeSample(tx: Tx, id: string, version: number): Promise<SampleView> {
  assertId(id, 'sample');
  const cur = await tx.query(`SELECT status, version FROM compliance.sample WHERE id = $1 FOR UPDATE`, [id]);
  if (!cur.rows[0]) throw notFound('sample');
  if (cur.rows[0].version !== version) throw staleVersion(cur.rows[0].version);
  if (cur.rows[0].status !== 'RESULT_RECORDED') throw new DomainError('INVALID_STATE', 'record a result before closing the sample');
  await tx.query(`UPDATE compliance.sample SET status = 'CLOSED', closed_at = now(), version = version + 1 WHERE id = $1`, [id]);
  return getSample(tx, id);
}
