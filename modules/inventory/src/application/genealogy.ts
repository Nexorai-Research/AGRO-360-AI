import { UUID_RE } from '#kernel';
import type { Tx } from '#kernel';
import { inScope, notFound } from './common.ts';
import type { StockAccess } from './common.ts';

// UC-308 stock movement genealogy: where a quantity came from and where it went. Backward from a movement (its source document, the movement it reverses, its siblings in the same
// document) and forward from a batch (every receipt into it, every sale / transfer / write-off out of it, who it was sold on, what is left). Read-only; the movement ledger is the evidence.

export interface GenealogyMovement {
  id: string;
  type: string;
  warehouseId: string;
  skuId: string;
  batchId: string | null;
  qty: string;
  unitCost: string | null;
  sourceType: string | null;
  sourceId: string | null;
  sourceLineId: string | null;
  reversalOfId: string | null;
  businessDate: string;
  postedAt: string;
  postedBy: string | null;
  reasonCode: string | null;
}
const ZERO = '00000000-0000-0000-0000-000000000000';
const COLS = `m.id::text, m.movement_type, m.warehouse_id::text, m.sku_id::text, m.batch_id::text, m.qty_base::text, m.unit_cost::text, m.source_type, m.source_id::text, m.source_line_id::text,
  m.reversal_of_id::text, to_char(m.business_date, 'YYYY-MM-DD') AS business_date, m.posted_at, m.posted_by::text, m.reason_code, w.branch_id::text AS branch_id`;
const FROM = `inventory.stock_movement m JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id`;
const mv = (x: Record<string, any>): GenealogyMovement => ({
  id: x.id,
  type: x.movement_type,
  warehouseId: x.warehouse_id,
  skuId: x.sku_id,
  batchId: x.batch_id === ZERO ? null : x.batch_id,
  qty: x.qty_base,
  unitCost: x.unit_cost ?? null,
  sourceType: x.source_type ?? null,
  sourceId: x.source_id ?? null,
  sourceLineId: x.source_line_id ?? null,
  reversalOfId: x.reversal_of_id ?? null,
  businessDate: x.business_date,
  postedAt: (x.posted_at as Date).toISOString(),
  postedBy: x.posted_by ?? null,
  reasonCode: x.reason_code ?? null,
});
const scopeSql = (a: StockAccess, p: unknown[]): string => {
  if (a.scope.length === 0) return '';
  p.push([...a.scope]);
  return ` AND w.branch_id = ANY($${p.length}::uuid[])`;
};

export interface MovementGenealogy {
  movement: GenealogyMovement;
  /** the movement this one reverses, when it is a reversal */
  reverses: GenealogyMovement | null;
  /** movements posted later to reverse this one */
  reversedBy: GenealogyMovement[];
  /** the other movements of the same source document (for example the lines of one invoice or one transfer) */
  sameSource: GenealogyMovement[];
  /** movements of the same batch before this one: what the stock was made of */
  earlierInBatch: GenealogyMovement[];
}
export async function movementGenealogy(tx: Tx, a: StockAccess, movementId: string): Promise<MovementGenealogy> {
  if (!UUID_RE.test(movementId)) throw notFound('movement');
  const p: unknown[] = [movementId];
  const r = await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE m.id = $1`, p);
  const x = r.rows[0];
  if (!x || !inScope(a.scope, x.branch_id)) throw notFound('movement');
  const m = mv(x);
  const one = async (sql: string, v: unknown[]): Promise<GenealogyMovement[]> => {
    const q = [...v];
    const rows = await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE ${sql}${scopeSql(a, q)} ORDER BY m.posted_at, m.id LIMIT 200`, q);
    return rows.rows.map(mv);
  };
  const reverses = m.reversalOfId ? ((await one(`m.id = $1`, [m.reversalOfId]))[0] ?? null) : null;
  const reversedBy = await one(`m.reversal_of_id = $1`, [m.id]);
  const sameSource = m.sourceId ? await one(`m.source_type IS NOT DISTINCT FROM $1 AND m.source_id = $2 AND m.id <> $3`, [m.sourceType, m.sourceId, m.id]) : [];
  const earlierInBatch = await one(`m.sku_id = $1 AND m.batch_id = $2 AND (m.posted_at, m.id) < ($3::timestamptz, $4::uuid) AND m.warehouse_id = $5`, [
    m.skuId,
    m.batchId ?? ZERO,
    m.postedAt,
    m.id,
    m.warehouseId,
  ]);
  return { movement: m, reverses, reversedBy, sameSource, earlierInBatch: earlierInBatch.slice(-50) };
}

export interface BatchGenealogy {
  batch: { id: string; skuId: string; skuCode: string; batchNo: string | null; expiryDate: string | null; status: string };
  /** every inward movement: opening, receipts, transfers in, returns, plus adjustments */
  origin: GenealogyMovement[];
  /** every outward movement: sales, transfers out, write-offs, adjustments */
  outflow: GenealogyMovement[];
  /** sales of this batch grouped by source document, net of returns */
  soldOn: { sourceType: string | null; sourceId: string; qty: string }[];
  onHand: { warehouseId: string; onHand: string; reserved: string }[];
  /** quantity received in total, sent out in total, and what the ledger leaves (must equal on hand) */
  totals: { received: string; sentOut: string; net: string };
}
export async function batchGenealogy(tx: Tx, a: StockAccess, batchId: string): Promise<BatchGenealogy> {
  if (!UUID_RE.test(batchId)) throw notFound('batch');
  const b = await tx.query(
    `SELECT b.id::text, b.sku_id::text, s.code AS sku_code, b.batch_no, to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry_date, b.status
       FROM inventory.batch b JOIN catalogue.sku s ON s.tenant_id = b.tenant_id AND s.id = b.sku_id WHERE b.id = $1`,
    [batchId],
  );
  const x = b.rows[0];
  if (!x) throw notFound('batch');
  const p: unknown[] = [batchId];
  const rows = await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE m.batch_id = $1${scopeSql(a, p)} ORDER BY m.posted_at, m.id LIMIT 1000`, p);
  const all = rows.rows.map(mv);
  if (a.scope.length > 0 && all.length === 0) throw notFound('batch'); // a batch with no movement in your branches is not visible to you
  const origin = all.filter((m) => !m.qty.startsWith('-'));
  const outflow = all.filter((m) => m.qty.startsWith('-'));
  const sold = new Map<string, { sourceType: string | null; sourceId: string; qty: bigint }>();
  const scale = (q: string): bigint => {
    const [i, f = ''] = q.replace('-', '').split('.');
    const v = BigInt(i! + f.padEnd(6, '0').slice(0, 6));
    return q.startsWith('-') ? -v : v;
  };
  for (const m of all) {
    if (!m.sourceId || (m.type !== 'SALE_ISSUE' && m.type !== 'SALE_RETURN_IN')) continue;
    const k = `${m.sourceType}|${m.sourceId}`;
    const cur = sold.get(k) ?? { sourceType: m.sourceType, sourceId: m.sourceId, qty: 0n };
    cur.qty += -scale(m.qty); // an issue is negative stock, so the sale quantity is its negation
    sold.set(k, cur);
  }
  const fmt = (v: bigint): string => `${v < 0n ? '-' : ''}${(v < 0n ? -v : v) / 1000000n}.${String((v < 0n ? -v : v) % 1000000n).padStart(6, '0')}`;
  const bp: unknown[] = [batchId];
  const bal = await tx.query(
    `SELECT bal.warehouse_id::text, bal.on_hand::text, bal.reserved::text FROM inventory.stock_balance bal JOIN org.warehouse w ON w.tenant_id = bal.tenant_id AND w.id = bal.warehouse_id
      WHERE bal.batch_id = $1${scopeSql(a, bp)} ORDER BY bal.warehouse_id`,
    bp,
  );
  const received = all.filter((m) => !m.qty.startsWith('-')).reduce((s, m) => s + scale(m.qty), 0n);
  const sentOut = all.filter((m) => m.qty.startsWith('-')).reduce((s, m) => s - scale(m.qty), 0n);
  return {
    batch: { id: x.id, skuId: x.sku_id, skuCode: x.sku_code, batchNo: x.batch_no ?? null, expiryDate: x.expiry_date ?? null, status: x.status },
    origin,
    outflow,
    soldOn: [...sold.values()].filter((s) => s.qty !== 0n).map((s) => ({ sourceType: s.sourceType, sourceId: s.sourceId, qty: fmt(s.qty) })),
    onHand: bal.rows.map((r) => ({ warehouseId: r.warehouse_id, onHand: r.on_hand, reserved: r.reserved })),
    totals: { received: fmt(received), sentOut: fmt(sentOut), net: fmt(received - sentOut) },
  };
}
