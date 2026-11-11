import { DomainError, UUID_RE, ZERO_UUID, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertInScope, audit, emit, inScope, notFound } from './common.ts';
import type { StockAccess } from './common.ts';
import { findByBarcode } from '#catalogue';
import { invalid } from '../domain/inventory.ts';

// UC-083 serial number tracking. A serial is unique per product and moves IN_STOCK -> SOLD (linked to the sale document and the buyer) -> IN_STOCK again on a return, or IN_STOCK -> SCRAPPED.
// Every change appends to an immutable trail. The registry never exceeds the stock: the serials IN_STOCK for a product in a warehouse cannot outnumber its on-hand quantity (whole units).
// There is no per-product "serial tracked" flag in M04 yet, so the registry is explicit: serials exist only for what somebody registers.

export interface SerialView {
  id: string;
  skuId: string;
  serialNo: string;
  batchId: string | null;
  warehouseId: string;
  status: 'IN_STOCK' | 'SOLD' | 'SCRAPPED';
  soldSourceType: string | null;
  soldSourceId: string | null;
  soldPartyId: string | null;
  soldAt: string | null;
  history?: { event: string; warehouseId: string; sourceType: string | null; sourceId: string | null; note: string | null; at: string }[];
}
const SERIAL_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
const MAX_BATCH = 500;
const COLS = `s.id::text, s.sku_id::text, s.serial_no, s.batch_id::text, s.warehouse_id::text, s.status, s.sold_source_type, s.sold_source_id::text, s.sold_party_id::text, s.sold_at, w.branch_id::text AS branch_id`;
const FROM = `inventory.serial s JOIN org.warehouse w ON w.tenant_id = s.tenant_id AND w.id = s.warehouse_id`;
const view = (x: Record<string, any>): SerialView => ({
  id: x.id,
  skuId: x.sku_id,
  serialNo: x.serial_no,
  batchId: x.batch_id === ZERO_UUID ? null : x.batch_id,
  warehouseId: x.warehouse_id,
  status: x.status,
  soldSourceType: x.sold_source_type ?? null,
  soldSourceId: x.sold_source_id ?? null,
  soldPartyId: x.sold_party_id ?? null,
  soldAt: x.sold_at ? (x.sold_at as Date).toISOString() : null,
});
const needId = (v: unknown, field: string): string => {
  if (typeof v !== 'string' || !UUID_RE.test(v)) throw invalid([{ field, message: 'is required and must be an id' }]);
  return v.toLowerCase();
};
const needSerial = (v: unknown, field = 'serialNo'): string => {
  if (typeof v !== 'string' || !SERIAL_RE.test(v)) throw invalid([{ field, message: 'must be 1-64 letters, digits, . _ / -' }]);
  return v;
};
async function event(
  tx: Tx,
  serialId: string,
  ev: string,
  warehouseId: string,
  sourceType: string | null,
  sourceId: string | null,
  note: string | null,
): Promise<void> {
  await tx.query(
    `INSERT INTO inventory.serial_event (tenant_id, id, serial_id, event, warehouse_id, source_type, source_id, note, by_user) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7, $8)`,
    [uuidv7(), serialId, ev, warehouseId, sourceType, sourceId, note, tx.ctx.actorId],
  );
}
async function find(tx: Tx, a: StockAccess, skuId: string, serialNo: string, lock = false): Promise<Record<string, any>> {
  const r = await tx.query(`SELECT ${COLS} FROM ${FROM} WHERE s.sku_id = $1 AND s.serial_no = $2 ${lock ? 'FOR UPDATE OF s' : ''}`, [skuId, serialNo]);
  const x = r.rows[0];
  if (!x || !inScope(a.scope, x.branch_id)) throw notFound('serial number');
  return x;
}

/** Registers serials for stock that is in a warehouse. The count of serials IN_STOCK may not exceed the on-hand quantity. */
export async function registerSerials(tx: Tx, a: StockAccess, body: unknown): Promise<{ registered: number; serials: SerialView[] }> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['skuId', 'warehouseId', 'batchId', 'serials', 'sourceType', 'sourceId'].includes(k)) throw invalid([{ field: k, message: 'is not a known field' }]);
  const skuId = needId(b.skuId, 'skuId');
  const warehouseId = needId(b.warehouseId, 'warehouseId');
  const batchId = b.batchId === undefined ? ZERO_UUID : needId(b.batchId, 'batchId');
  if (!Array.isArray(b.serials) || b.serials.length < 1 || b.serials.length > MAX_BATCH)
    throw invalid([{ field: 'serials', message: `give 1 to ${MAX_BATCH} serial numbers` }]);
  const serials = b.serials.map((s, i) => needSerial(s, `serials[${i}]`));
  if (new Set(serials).size !== serials.length) throw invalid([{ field: 'serials', message: 'the same serial number appears twice' }]);
  if (b.sourceType !== undefined && (typeof b.sourceType !== 'string' || b.sourceType.length > 60))
    throw invalid([{ field: 'sourceType', message: 'must be text up to 60 characters' }]);
  const sourceId = b.sourceId === undefined ? null : needId(b.sourceId, 'sourceId');
  const wh = await tx.query<{ branch_id: string }>(`SELECT branch_id::text FROM org.warehouse WHERE id = $1`, [warehouseId]);
  if (!wh.rows[0]) throw notFound('warehouse');
  assertInScope(a.scope, wh.rows[0].branch_id);
  const bal = await tx.query<{ on_hand: string }>(
    `SELECT on_hand::text FROM inventory.stock_balance WHERE warehouse_id = $1 AND sku_id = $2 AND batch_id = $3 FOR UPDATE`,
    [warehouseId, skuId, batchId],
  );
  if (!bal.rows[0]) throw new DomainError('STOCK_INSUFFICIENT', 'there is no stock of this product in that warehouse and batch to give serial numbers to');
  const dup = await tx.query<{ serial_no: string }>(`SELECT serial_no FROM inventory.serial WHERE sku_id = $1 AND serial_no = ANY($2::text[])`, [
    skuId,
    serials,
  ]);
  if (dup.rows[0])
    throw new DomainError('DUPLICATE_SERIAL', `serial number ${dup.rows[0].serial_no} already exists for this product`, { serialNo: dup.rows[0].serial_no });
  const have = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM inventory.serial WHERE sku_id = $1 AND warehouse_id = $2 AND batch_id = $3 AND status = 'IN_STOCK'`,
    [skuId, warehouseId, batchId],
  );
  if (Number(have.rows[0]!.n) + serials.length > Math.floor(Number(bal.rows[0].on_hand)))
    throw new DomainError(
      'SERIAL_EXCEEDS_STOCK',
      `${Number(have.rows[0]!.n) + serials.length} serial numbers would be in stock but only ${bal.rows[0].on_hand} units are on hand`,
      {
        onHand: bal.rows[0].on_hand,
      },
    );
  const out: SerialView[] = [];
  for (const s of serials) {
    const id = uuidv7();
    await tx.query(
      `INSERT INTO inventory.serial (tenant_id, id, sku_id, serial_no, batch_id, warehouse_id, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
      [id, skuId, s, batchId, warehouseId, tx.ctx.actorId],
    );
    await event(tx, id, 'RECEIVED', warehouseId, (b.sourceType as string | undefined) ?? null, sourceId, null);
    out.push({
      id,
      skuId,
      serialNo: s,
      batchId: batchId === ZERO_UUID ? null : batchId,
      warehouseId,
      status: 'IN_STOCK',
      soldSourceType: null,
      soldSourceId: null,
      soldPartyId: null,
      soldAt: null,
    });
  }
  await audit(tx, 'inventory.serial.register', 'inventory.serial', undefined, { skuId, warehouseId, count: serials.length });
  return { registered: serials.length, serials: out };
}

/** IN_STOCK -> SOLD, linked to the sale document (and the buyer when known). A serial that is not in stock cannot be sold. */
export async function sellSerial(tx: Tx, a: StockAccess, body: unknown): Promise<SerialView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b))
    if (!['skuId', 'serialNo', 'sourceType', 'sourceId', 'partyId'].includes(k)) throw invalid([{ field: k, message: 'is not a known field' }]);
  const skuId = needId(b.skuId, 'skuId');
  const serialNo = needSerial(b.serialNo);
  if (typeof b.sourceType !== 'string' || b.sourceType.length < 1 || b.sourceType.length > 60)
    throw invalid([{ field: 'sourceType', message: 'is required (for example sales.invoice)' }]);
  const sourceId = needId(b.sourceId, 'sourceId');
  const partyId = b.partyId === undefined ? null : needId(b.partyId, 'partyId');
  const x = await find(tx, a, skuId, serialNo, true);
  if (x.status !== 'IN_STOCK')
    throw new DomainError('SERIAL_NOT_IN_STOCK', `serial number ${serialNo} is ${String(x.status).toLowerCase().replace('_', ' ')}`, { status: x.status });
  await tx.query(
    `UPDATE inventory.serial SET status = 'SOLD', sold_source_type = $2, sold_source_id = $3, sold_party_id = $4, sold_at = now(), updated_at = now() WHERE id = $1`,
    [x.id, b.sourceType, sourceId, partyId],
  );
  await event(tx, x.id, 'SOLD', x.warehouse_id, b.sourceType, sourceId, null);
  await audit(tx, 'inventory.serial.sell', 'inventory.serial', x.id, { skuId, serialNo, sourceId });
  await emit(tx, 'Serial', x.id, 'SerialSold', { serialId: x.id, skuId, sourceId });
  return getSerial(tx, a, skuId, serialNo);
}

/** SOLD -> IN_STOCK, into the warehouse the goods came back to (a sale return). The stock quantity itself comes back through the return document. */
export async function returnSerial(tx: Tx, a: StockAccess, body: unknown): Promise<SerialView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['skuId', 'serialNo', 'warehouseId', 'note'].includes(k)) throw invalid([{ field: k, message: 'is not a known field' }]);
  const skuId = needId(b.skuId, 'skuId');
  const serialNo = needSerial(b.serialNo);
  const warehouseId = needId(b.warehouseId, 'warehouseId');
  if (b.note !== undefined && (typeof b.note !== 'string' || b.note.length > 300))
    throw invalid([{ field: 'note', message: 'must be text up to 300 characters' }]);
  const wh = await tx.query<{ branch_id: string }>(`SELECT branch_id::text FROM org.warehouse WHERE id = $1`, [warehouseId]);
  if (!wh.rows[0]) throw notFound('warehouse');
  assertInScope(a.scope, wh.rows[0].branch_id);
  const x = await find(tx, a, skuId, serialNo, true);
  if (x.status !== 'SOLD') throw new DomainError('SERIAL_NOT_SOLD', `serial number ${serialNo} was not sold`, { status: x.status });
  await tx.query(
    `UPDATE inventory.serial SET status = 'IN_STOCK', warehouse_id = $2, sold_source_type = NULL, sold_source_id = NULL, sold_party_id = NULL, sold_at = NULL, updated_at = now() WHERE id = $1`,
    [x.id, warehouseId],
  );
  await event(tx, x.id, 'RETURNED', warehouseId, x.sold_source_type, x.sold_source_id, (b.note as string | undefined) ?? null);
  await audit(tx, 'inventory.serial.return', 'inventory.serial', x.id, { skuId, serialNo, warehouseId });
  return getSerial(tx, a, skuId, serialNo);
}

/** IN_STOCK -> SCRAPPED (damaged beyond use). The reason is mandatory. */
export async function scrapSerial(tx: Tx, a: StockAccess, body: unknown): Promise<SerialView> {
  const b = (body ?? {}) as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!['skuId', 'serialNo', 'reason'].includes(k)) throw invalid([{ field: k, message: 'is not a known field' }]);
  const skuId = needId(b.skuId, 'skuId');
  const serialNo = needSerial(b.serialNo);
  if (typeof b.reason !== 'string' || b.reason.trim().length < 3 || b.reason.length > 300)
    throw invalid([{ field: 'reason', message: 'is required (3 to 300 characters)' }]);
  const x = await find(tx, a, skuId, serialNo, true);
  if (x.status !== 'IN_STOCK') throw new DomainError('SERIAL_NOT_IN_STOCK', `serial number ${serialNo} is not in stock`, { status: x.status });
  await tx.query(`UPDATE inventory.serial SET status = 'SCRAPPED', updated_at = now() WHERE id = $1`, [x.id]);
  await event(tx, x.id, 'SCRAPPED', x.warehouse_id, null, null, b.reason);
  await audit(tx, 'inventory.serial.scrap', 'inventory.serial', x.id, { skuId, serialNo });
  return getSerial(tx, a, skuId, serialNo);
}

export async function getSerial(tx: Tx, a: StockAccess, skuId: string, serialNo: string): Promise<SerialView> {
  if (!UUID_RE.test(skuId)) throw notFound('serial number');
  const x = await find(tx, a, skuId, serialNo);
  const h = await tx.query(
    `SELECT event, warehouse_id::text, source_type, source_id::text, note, at FROM inventory.serial_event WHERE serial_id = $1 ORDER BY at, id`,
    [x.id],
  );
  return {
    ...view(x),
    history: h.rows.map((e) => ({
      event: e.event,
      warehouseId: e.warehouse_id,
      sourceType: e.source_type ?? null,
      sourceId: e.source_id ?? null,
      note: e.note ?? null,
      at: (e.at as Date).toISOString(),
    })),
  };
}

export async function listSerials(
  tx: Tx,
  a: StockAccess,
  f: {
    skuId?: string | undefined;
    warehouseId?: string | undefined;
    status?: string | undefined;
    soldSourceId?: string | undefined;
    limit?: number | undefined;
  },
): Promise<SerialView[]> {
  const where: string[] = [];
  const p: unknown[] = [];
  const bind = (v: unknown): string => {
    p.push(v);
    return `$${p.length}`;
  };
  for (const [k, col] of [
    ['skuId', 's.sku_id'],
    ['warehouseId', 's.warehouse_id'],
    ['soldSourceId', 's.sold_source_id'],
  ] as const) {
    const v = f[k];
    if (v === undefined) continue;
    if (!UUID_RE.test(v)) throw invalid([{ field: k, message: 'must be an id' }]);
    where.push(`${col} = ${bind(v.toLowerCase())}`);
  }
  if (f.status !== undefined) {
    if (!['IN_STOCK', 'SOLD', 'SCRAPPED'].includes(f.status)) throw invalid([{ field: 'status', message: 'is not a valid status' }]);
    where.push(`s.status = ${bind(f.status)}`);
  }
  if (a.scope.length > 0) where.push(`w.branch_id = ANY(${bind([...a.scope])}::uuid[])`);
  const r = await tx.query(
    `SELECT ${COLS} FROM ${FROM} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY s.serial_no LIMIT ${Math.min(Math.max(f.limit ?? 200, 1), 500)}`,
    p,
  );
  return r.rows.map(view);
}

// ---- UC-089 barcode scan in stock operations ---------------------------------------------------------------------------------------------------
export interface ScanResult {
  kind: 'PRODUCT' | 'BATCH' | 'SERIAL';
  skuId: string;
  skuCode: string;
  skuName: string;
  skuStatus: string;
  batchId: string | null;
  batchNo: string | null;
  serial: SerialView | null;
  /** stock of the product in the branches the user can see (or the one warehouse asked for), earliest expiry first; `suggested` is the FEFO pick */
  stock: {
    warehouseId: string;
    batchId: string | null;
    batchNo: string | null;
    expiryDate: string | null;
    onHand: string;
    available: string;
    suggested: boolean;
  }[];
}
/**
 * What a scanner read means: a product barcode (M04 port), else a batch number, else a serial number. A batch number that exists on two products is ambiguous and refused with the
 * candidates, never guessed. The stock lines tell the operator what is there and which batch FEFO would pick.
 */
export async function scanBarcode(tx: Tx, a: StockAccess, q: { code: string; warehouseId?: string | undefined }): Promise<ScanResult> {
  const code = typeof q.code === 'string' ? q.code.trim() : '';
  if (code.length < 1 || code.length > 128) throw invalid([{ field: 'code', message: 'must be 1 to 128 characters' }]);
  if (q.warehouseId !== undefined && !UUID_RE.test(q.warehouseId)) throw invalid([{ field: 'warehouseId', message: 'must be an id' }]);
  let kind: ScanResult['kind'] = 'PRODUCT';
  let skuId: string | null = null;
  let batchId: string | null = null;
  let serial: SerialView | null = null;
  const prod = await findByBarcode(tx, code);
  if (prod) skuId = prod.id;
  if (!skuId) {
    const b = await tx.query<{ id: string; sku_id: string }>(`SELECT id::text, sku_id::text FROM inventory.batch WHERE batch_no = $1 LIMIT 3`, [code]);
    if (b.rows.length > 1)
      throw new DomainError('AMBIGUOUS_CODE', `batch number ${code} exists on more than one product; scan the product barcode first`, {
        products: b.rows.map((r) => r.sku_id),
      });
    if (b.rows[0]) {
      kind = 'BATCH';
      skuId = b.rows[0].sku_id;
      batchId = b.rows[0].id;
    }
  }
  if (!skuId) {
    const s = await tx.query<{ sku_id: string }>(`SELECT s.sku_id::text FROM ${FROM} WHERE s.serial_no = $1 LIMIT 3`, [code]);
    if (s.rows.length > 1)
      throw new DomainError('AMBIGUOUS_CODE', `serial number ${code} exists on more than one product; scan the product barcode first`, {
        products: s.rows.map((r) => r.sku_id),
      });
    if (s.rows[0]) {
      kind = 'SERIAL';
      skuId = s.rows[0].sku_id;
      serial = await getSerial(tx, a, skuId, code);
      batchId = serial.batchId;
    }
  }
  if (!skuId) throw notFound('barcode');
  const sku = await tx.query<{ code: string; name: string; status: string }>(`SELECT code, name, status FROM catalogue.sku WHERE id = $1`, [skuId]);
  const p: unknown[] = [skuId];
  let extra = '';
  if (a.scope.length > 0) {
    p.push([...a.scope]);
    extra += ` AND w.branch_id = ANY($${p.length}::uuid[])`;
  }
  if (q.warehouseId) {
    p.push(q.warehouseId.toLowerCase());
    extra += ` AND bal.warehouse_id = $${p.length}`;
  }
  if (batchId) {
    p.push(batchId);
    extra += ` AND bal.batch_id = $${p.length}`;
  }
  const st = await tx.query(
    `SELECT bal.warehouse_id::text, bal.batch_id::text, b.batch_no, to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry_date, bal.on_hand::text, (bal.on_hand - bal.reserved)::text AS available
       FROM inventory.stock_balance bal JOIN org.warehouse w ON w.tenant_id = bal.tenant_id AND w.id = bal.warehouse_id
       LEFT JOIN inventory.batch b ON b.tenant_id = bal.tenant_id AND b.id = bal.batch_id
      WHERE bal.sku_id = $1 AND bal.on_hand > 0${extra} ORDER BY b.expiry_date NULLS LAST, bal.batch_id, bal.warehouse_id LIMIT 100`,
    p,
  );
  let pick = true;
  const stock = st.rows.map((r) => {
    const suggested = pick && Number(r.available) > 0;
    if (suggested) pick = false;
    return {
      warehouseId: r.warehouse_id,
      batchId: r.batch_id === ZERO_UUID ? null : r.batch_id,
      batchNo: r.batch_no ?? null,
      expiryDate: r.expiry_date ?? null,
      onHand: r.on_hand,
      available: r.available,
      suggested,
    };
  });
  return {
    kind,
    skuId,
    skuCode: sku.rows[0]!.code,
    skuName: sku.rows[0]!.name,
    skuStatus: sku.rows[0]!.status,
    batchId,
    batchNo: batchId ? (stock[0]?.batchNo ?? null) : null,
    serial,
    stock,
  };
}
