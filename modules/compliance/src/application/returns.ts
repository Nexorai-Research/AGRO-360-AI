import { createHash } from 'node:crypto';
import { DomainError, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { buildGstr1, buildGstr3b, hsnReport, itcOfBills, periodRange, PERIOD_RE } from '../domain/returns.ts';
import type { Gstr1, Gstr3b, InData, ItcBill, OutData, RcmFigure } from '../domain/returns.ts';
import { assertId, audit, emit, fieldError, notFound } from './common.ts';
import { getSettings } from './settings.ts';
import { loadItcConfig } from './itc.ts';

// UC-201 / 202 / 203: GSTR-1 sections, GSTR-3B figures and the HSN summary, built from the sales and purchase registers the caller reads through the M07 / M06 ports. Nothing is retyped. A snapshot freezes
// the data used for filing; a later change in the books never alters it, and the next snapshot lists what changed (amendments). Filing itself happens outside the system.

export interface SnapshotMeta {
  id: string;
  returnType: 'GSTR1' | 'GSTR3B';
  period: string;
  version: number;
  checksum: string;
  note: string | null;
  createdAt: string;
}
const meta = (r: Record<string, unknown>): SnapshotMeta => ({
  id: r.id as string,
  returnType: r.return_type as 'GSTR1' | 'GSTR3B',
  period: r.period as string,
  version: r.version as number,
  checksum: r.checksum as string,
  note: (r.note as string | null) ?? null,
  createdAt: (r.created_at as Date).toISOString(),
});
const SNAP = `id::text, return_type, period, version, checksum, note, created_at`;

export function requirePeriod(period: unknown): string {
  if (typeof period !== 'string' || !PERIOD_RE.test(period)) throw fieldError('period', 'must be a month as YYYY-MM');
  return period;
}

async function latestSnapshot(tx: Tx, type: 'GSTR1' | 'GSTR3B', period: string): Promise<{ meta: SnapshotMeta; payload: Record<string, unknown> } | null> {
  const r = await tx.query(`SELECT ${SNAP}, payload FROM compliance.gst_snapshot WHERE return_type = $1 AND period = $2 ORDER BY version DESC LIMIT 1`, [
    type,
    period,
  ]);
  return r.rows[0] ? { meta: meta(r.rows[0]), payload: r.rows[0].payload as Record<string, unknown> } : null;
}

type DocRef = { number: string; value: string; kind: 'INVOICE' | 'NOTE' };
const documentsOf = (d: OutData): DocRef[] => [
  ...d.invoices.filter((i) => i.status !== 'CANCELLED').map((i) => ({ number: i.number, value: i.total, kind: 'INVOICE' as const })),
  ...d.notes.map((n) => ({ number: n.number, value: n.total, kind: 'NOTE' as const })),
];

export interface Gstr1View extends Gstr1 {
  period: string;
  gstin: string | null;
  snapshot: SnapshotMeta | null;
}
export async function gstr1For(tx: Tx, d: OutData, period: string, gstin: string | null): Promise<Gstr1View> {
  const s = await getSettings(tx);
  const snap = await latestSnapshot(tx, 'GSTR1', period);
  const prev = snap ? ((snap.payload.documents as DocRef[] | undefined) ?? null) : null;
  const g = buildGstr1(d, { hsnDigits: s.hsnDigits, b2cLargeLimit: s.b2cLargeLimit, uqcOverrides: s.uqcOverrides, gstin, previous: prev });
  return { ...g, period, gstin, snapshot: snap ? snap.meta : null };
}

export async function hsnFor(tx: Tx, d: OutData) {
  const s = await getSettings(tx);
  return { ...hsnReport(d, { hsnDigits: s.hsnDigits, uqcOverrides: s.uqcOverrides }), hsnDigits: s.hsnDigits, from: d.from, to: d.to };
}

const sha = (o: unknown): string => createHash('sha256').update(JSON.stringify(o)).digest('hex');

async function insertSnapshot(
  tx: Tx,
  type: 'GSTR1' | 'GSTR3B',
  period: string,
  payload: Record<string, unknown>,
  note: string | null,
  userId?: string,
): Promise<SnapshotMeta> {
  const v = (
    await tx.query<{ n: number }>(`SELECT coalesce(max(version), 0)::int + 1 AS n FROM compliance.gst_snapshot WHERE return_type = $1 AND period = $2`, [
      type,
      period,
    ])
  ).rows[0]!.n;
  const id = uuidv7();
  const row = await tx.query(
    `INSERT INTO compliance.gst_snapshot (tenant_id, id, return_type, period, version, payload, checksum, note, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::jsonb, $6, $7, $8) RETURNING ${SNAP}`,
    [id, type, period, v, JSON.stringify(payload), sha(payload), note, userId ?? null],
  );
  await audit(tx, 'compliance.snapshot.create', 'compliance.gst_snapshot', id, { returnType: type, period, version: v });
  await emit(tx, 'compliance.gst_snapshot', id, 'ReturnDataPrepared', { returnType: type, period, version: v });
  return meta(row.rows[0]!);
}

/** UC-201: freeze the GSTR-1 data. A snapshot with warnings (missing GSTIN, HSN ...) is refused until the caller acknowledges them. */
export async function freezeGstr1(
  tx: Tx,
  d: OutData,
  period: string,
  o: { gstin: string | null; note?: string | null; acknowledgeWarnings?: boolean; userId?: string },
): Promise<SnapshotMeta> {
  const g = await gstr1For(tx, d, period, o.gstin);
  if (g.warnings.length && !o.acknowledgeWarnings)
    throw new DomainError('RETURN_HAS_WARNINGS', `${g.warnings.length} warning(s) in the data; fix them or freeze with acknowledgeWarnings`, {
      warnings: g.warnings,
    });
  const { snapshot: _s, ...data } = g;
  return insertSnapshot(tx, 'GSTR1', period, { gstr1: data, documents: documentsOf(d), gstin: o.gstin }, o.note ?? null, o.userId);
}

export interface Gstr3bView extends Gstr3b {
  period: string;
  gstr1: { taxable: string; tax: string };
  snapshot: SnapshotMeta | null;
}
export async function rcmFigures(tx: Tx, from: string, to: string): Promise<RcmFigure[]> {
  const r = await tx.query(
    `SELECT taxable::text, cgst::text, sgst::text, igst::text, itc_claimable FROM compliance.rcm_entry WHERE status <> 'REVERSED' AND entry_date BETWEEN $1::date AND $2::date`,
    [from, to],
  );
  return r.rows.map((x) => ({ taxable: x.taxable, cgst: x.cgst, sgst: x.sgst, igst: x.igst, claimable: x.itc_claimable }));
}
export async function itcFor(tx: Tx, inward: InData): Promise<ItcBill[]> {
  return itcOfBills(inward.bills, await loadItcConfig(tx));
}
/** UC-202: the monthly summary figures. Read-only; the outward side is the same data as GSTR-1, so the two agree by construction and `matchesGstr1` says whether GSTR-1's own checks hold. */
export async function gstr3bFor(tx: Tx, out: OutData, inward: InData, period: string, gstin: string | null): Promise<Gstr3bView> {
  const g1 = await gstr1For(tx, out, period, gstin);
  const itc = await itcFor(tx, inward);
  const rcm = await rcmFigures(tx, out.from, out.to);
  const g = buildGstr3b(g1, itc, rcm, inward.notes);
  const snap = await latestSnapshot(tx, 'GSTR3B', period);
  return { ...g, period, gstr1: { taxable: g1.summary.taxable, tax: g1.summary.tax }, snapshot: snap ? snap.meta : null };
}
export async function freezeGstr3b(
  tx: Tx,
  out: OutData,
  inward: InData,
  period: string,
  o: { gstin: string | null; note?: string | null; userId?: string },
): Promise<SnapshotMeta> {
  const { snapshot: _s, ...g } = await gstr3bFor(tx, out, inward, period, o.gstin);
  return insertSnapshot(tx, 'GSTR3B', period, { gstr3b: g, gstin: o.gstin }, o.note ?? null, o.userId);
}

export async function listSnapshots(tx: Tx, f: { returnType?: string; period?: string } = {}): Promise<SnapshotMeta[]> {
  const r = await tx.query(
    `SELECT ${SNAP} FROM compliance.gst_snapshot WHERE ($1::text IS NULL OR return_type = $1) AND ($2::text IS NULL OR period = $2) ORDER BY period DESC, return_type, version DESC LIMIT 200`,
    [f.returnType ?? null, f.period ?? null],
  );
  return r.rows.map(meta);
}
export async function getSnapshot(tx: Tx, id: string): Promise<SnapshotMeta & { payload: Record<string, unknown> }> {
  assertId(id, 'snapshot');
  const r = await tx.query(`SELECT ${SNAP}, payload FROM compliance.gst_snapshot WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('snapshot');
  return { ...meta(r.rows[0]), payload: r.rows[0].payload as Record<string, unknown> };
}
export { periodRange };
