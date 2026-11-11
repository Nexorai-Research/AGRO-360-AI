import { DomainError, Reader, add, dec, sub, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, fieldError, notFound, staleVersion } from './common.ts';

// UC-208 / 209 / 210 statutory registers are VIEWS over the stock ledger and the sales lines, never retyped. Per product and batch for a month: opening (movements before the month), receipts,
// sales (with customer, village, crop and pest captured on the sale), other movements, closing. `closing` is checked against the stock balances. Columns that vary by state are chosen by the report
// templates (UC-331), not here.

const MONTH_RE = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
const IN_TYPES = ['OPENING', 'GRN_RECEIPT', 'SALE_RETURN_IN', 'TRANSFER_IN', 'ADJUST_PLUS', 'QUARANTINE_IN'];
const SALE_TYPES = ['SALE_ISSUE'];

function range(period: string): { from: string; to: string } {
  if (!MONTH_RE.test(period)) throw fieldError('period', 'must be a month as YYYY-MM');
  const last = new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 0)).getUTCDate();
  return { from: `${period}-01`, to: `${period}-${String(last).padStart(2, '0')}` };
}

export interface RegisterRow {
  skuId: string;
  skuCode: string;
  skuName: string;
  batchId: string;
  batchNo: string;
  expiry: string | null;
  opening: string;
  receipts: string;
  sales: string;
  other: string;
  closing: string;
  stockOnHand: string;
  agrees: boolean;
}
export interface SaleEntry {
  date: string;
  invoice: string;
  skuCode: string;
  batchNo: string;
  qty: string;
  customer: string | null;
  village: string | null;
  farmerRef: string | null;
  crop: string | null;
  pest: string | null;
  dose: string | null;
  /** UC-209: the product is a subsidised fertiliser (M04 flag). */
  subsidized: boolean;
  missing: string[];
}
export interface ReceiptEntry {
  date: string;
  skuCode: string;
  batchNo: string;
  qty: string;
  supplier: string | null;
  invoice: string | null;
}
export interface Register {
  kind: 'PESTICIDE' | 'FERTILIZER' | 'SEED';
  period: string;
  from: string;
  to: string;
  rows: RegisterRow[];
  sales: SaleEntry[];
  receipts: ReceiptEntry[];
  /** Subsidised products carry a buyer: sales without a customer are flagged. */
  warnings: string[];
  /** UC-209 (fertiliser only): sales quantity split by the product's subsidised flag, with the buyers counted. */
  subsidySplit?: { subsidizedQty: string; otherQty: string; subsidizedSales: number; otherSales: number; subsidizedBuyers: number };
}

export async function buildRegister(tx: Tx, kind: Register['kind'], period: string, scope: readonly string[] = []): Promise<Register> {
  const { from, to } = range(period);
  const sc = scope.length ? [...scope] : null;
  const mv = await tx.query(
    `SELECT m.sku_id::text, m.batch_id::text,
            coalesce(sum(m.qty_base) FILTER (WHERE m.business_date < $2::date), 0)::text AS opening,
            coalesce(sum(m.qty_base) FILTER (WHERE m.business_date BETWEEN $2::date AND $3::date AND m.movement_type = ANY($4::text[])), 0)::text AS receipts,
            coalesce(sum(-m.qty_base) FILTER (WHERE m.business_date BETWEEN $2::date AND $3::date AND m.movement_type = ANY($5::text[])), 0)::text AS sales,
            coalesce(sum(m.qty_base) FILTER (WHERE m.business_date BETWEEN $2::date AND $3::date AND NOT (m.movement_type = ANY($4::text[])) AND NOT (m.movement_type = ANY($5::text[]))), 0)::text AS other,
            coalesce(sum(m.qty_base) FILTER (WHERE m.business_date <= $3::date), 0)::text AS closing
       FROM inventory.stock_movement m JOIN catalogue.sku s ON s.tenant_id = m.tenant_id AND s.id = m.sku_id JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
      WHERE s.regulated_type = $1 AND m.business_date <= $3::date AND ($6::uuid[] IS NULL OR w.branch_id = ANY($6::uuid[])) GROUP BY m.sku_id, m.batch_id`,
    [kind, from, to, IN_TYPES, SALE_TYPES, sc],
  );
  const ids = [...new Set(mv.rows.map((x) => x.sku_id as string))];
  const names = ids.length
    ? await tx.query(`SELECT id::text, code, name FROM catalogue.sku WHERE id = ANY($1::uuid[])`, [ids])
    : { rows: [] as Record<string, string>[] };
  const sku = new Map(names.rows.map((x) => [x.id, x]));
  const batches = await tx.query(`SELECT id::text, batch_no, to_char(expiry_date,'YYYY-MM-DD') AS e FROM inventory.batch WHERE sku_id = ANY($1::uuid[])`, [
    ids,
  ]);
  const bt = new Map(batches.rows.map((x) => [x.id, x]));
  const bal = ids.length
    ? await tx.query(
        `SELECT b.sku_id::text, b.batch_id::text, sum(b.on_hand)::text AS q FROM inventory.stock_balance b JOIN org.warehouse w ON w.tenant_id = b.tenant_id AND w.id = b.warehouse_id
          WHERE b.sku_id = ANY($1::uuid[]) AND ($2::uuid[] IS NULL OR w.branch_id = ANY($2::uuid[])) GROUP BY b.sku_id, b.batch_id`,
        [ids, sc],
      )
    : { rows: [] as Record<string, string>[] };
  const onHand = new Map(bal.rows.map((x) => [`${x.sku_id}|${x.batch_id}`, x.q]));
  const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 7);
  const current = period >= today;
  const rows: RegisterRow[] = mv.rows
    .map((x): RegisterRow => {
      const s = sku.get(x.sku_id)!;
      const b = bt.get(x.batch_id);
      const held = onHand.get(`${x.sku_id}|${x.batch_id}`) ?? '0';
      return {
        skuId: x.sku_id,
        skuCode: s.code,
        skuName: s.name,
        batchId: x.batch_id,
        batchNo: b?.batch_no ?? '(untracked)',
        expiry: b?.e ?? null,
        opening: toFixed(dec(x.opening), 3),
        receipts: toFixed(dec(x.receipts), 3),
        sales: toFixed(dec(x.sales), 3),
        other: toFixed(dec(x.other), 3),
        closing: toFixed(dec(x.closing), 3),
        stockOnHand: toFixed(dec(held), 3),
        // for the current month the register's closing must equal the live balance; earlier months are history and are not compared
        agrees: !current || dec(x.closing) === dec(held),
      };
    })
    .filter((r) => dec(r.opening) !== 0n || dec(r.receipts) !== 0n || dec(r.sales) !== 0n || dec(r.other) !== 0n || dec(r.closing) !== 0n)
    .sort((a, b) => (a.skuCode === b.skuCode ? (a.batchNo < b.batchNo ? -1 : 1) : a.skuCode < b.skuCode ? -1 : 1));
  const sales = await tx.query(
    `SELECT to_char(i.invoice_date,'YYYY-MM-DD') AS d, i.number, s.code, coalesce(b.batch_no, '') AS batch_no, l.qty_base::text AS qty, coalesce(i.customer_name, c.name) AS customer,
            c.village, i.farmer_ref, l.crop, l.target_pest, l.dose, s.is_subsidized, s.requires_farmer_id, s.requires_recommendation
       FROM sales.invoice_line l JOIN sales.invoice i ON i.tenant_id = l.tenant_id AND i.id = l.invoice_id JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id
       LEFT JOIN inventory.batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id LEFT JOIN customer.customer c ON c.tenant_id = i.tenant_id AND c.id = i.customer_id
      WHERE s.regulated_type = $1 AND i.status = 'FINALIZED' AND i.invoice_date BETWEEN $2::date AND $3::date AND ($4::uuid[] IS NULL OR i.branch_id = ANY($4::uuid[])) ORDER BY i.invoice_date, i.number, l.line_no`,
    [kind, from, to, sc],
  );
  const warnings: string[] = [];
  const saleRows: SaleEntry[] = sales.rows.map((x) => {
    const missing: string[] = [];
    if (kind !== 'SEED' && !x.customer) missing.push('buyer');
    if (kind === 'PESTICIDE') {
      if (x.requires_recommendation && !x.crop) missing.push('crop');
      if (x.requires_recommendation && !x.target_pest) missing.push('pest');
    }
    if (x.requires_farmer_id && !x.farmer_ref) missing.push('farmer reference');
    if (missing.length) warnings.push(`${x.number} ${x.code}: ${missing.join(', ')} not captured`);
    return {
      date: x.d,
      invoice: x.number,
      skuCode: x.code,
      batchNo: x.batch_no,
      qty: x.qty,
      customer: x.customer ?? null,
      village: x.village ?? null,
      farmerRef: x.farmer_ref ?? null,
      crop: x.crop ?? null,
      pest: x.target_pest ?? null,
      dose: x.dose ?? null,
      subsidized: x.is_subsidized === true,
      missing,
    };
  });
  let subsidySplit: Register['subsidySplit'];
  if (kind === 'FERTILIZER') {
    let sq = 0n;
    let oq = 0n;
    const buyers = new Set<string>();
    for (const e of saleRows) {
      if (e.subsidized) {
        sq = add(sq, dec(e.qty));
        buyers.add(e.farmerRef ?? e.customer ?? e.invoice);
      } else oq = add(oq, dec(e.qty));
    }
    subsidySplit = {
      subsidizedQty: toFixed(sq, 3),
      otherQty: toFixed(oq, 3),
      subsidizedSales: saleRows.filter((e) => e.subsidized).length,
      otherSales: saleRows.filter((e) => !e.subsidized).length,
      subsidizedBuyers: buyers.size,
    };
  }
  const rec = await tx.query(
    `SELECT to_char(m.business_date,'YYYY-MM-DD') AS d, s.code, coalesce(b.batch_no, '') AS batch_no, m.qty_base::text AS qty, sp.name AS supplier, pb.supplier_invoice_no AS inv
       FROM inventory.stock_movement m JOIN catalogue.sku s ON s.tenant_id = m.tenant_id AND s.id = m.sku_id JOIN org.warehouse w ON w.tenant_id = m.tenant_id AND w.id = m.warehouse_id
       LEFT JOIN inventory.batch b ON b.tenant_id = m.tenant_id AND b.id = m.batch_id
       LEFT JOIN procurement.grn_line gl ON m.source_type = 'procurement.grn' AND gl.tenant_id = m.tenant_id AND gl.id = m.source_line_id
       LEFT JOIN procurement.grn g ON g.tenant_id = gl.tenant_id AND g.id = gl.grn_id LEFT JOIN procurement.supplier sp ON sp.tenant_id = g.tenant_id AND sp.id = g.supplier_id
       LEFT JOIN procurement.purchase_bill_line pbl ON pbl.tenant_id = gl.tenant_id AND pbl.grn_line_id = gl.id LEFT JOIN procurement.purchase_bill pb ON pb.tenant_id = pbl.tenant_id AND pb.id = pbl.bill_id
      WHERE s.regulated_type = $1 AND m.movement_type = 'GRN_RECEIPT' AND m.business_date BETWEEN $2::date AND $3::date AND ($4::uuid[] IS NULL OR w.branch_id = ANY($4::uuid[])) ORDER BY m.business_date, s.code`,
    [kind, from, to, sc],
  );
  return {
    kind,
    period,
    from,
    to,
    rows,
    sales: saleRows,
    receipts: rec.rows.map((x) => ({ date: x.d, skuCode: x.code, batchNo: x.batch_no, qty: x.qty, supplier: x.supplier ?? null, invoice: x.inv ?? null })),
    warnings,
    ...(subsidySplit ? { subsidySplit } : {}),
  };
}

/** Totals row of a register, for the printout. */
export function registerTotals(rows: readonly RegisterRow[]): Record<'opening' | 'receipts' | 'sales' | 'other' | 'closing', string> {
  const t = { opening: 0n, receipts: 0n, sales: 0n, other: 0n, closing: 0n };
  for (const r of rows) for (const k of Object.keys(t) as (keyof typeof t)[]) t[k] = add(t[k], dec(r[k]));
  return {
    opening: toFixed(t.opening, 3),
    receipts: toFixed(t.receipts, 3),
    sales: toFixed(t.sales, 3),
    other: toFixed(t.other, 3),
    closing: toFixed(t.closing, 3),
  };
}
/** opening + receipts - sales + other = closing, per row. */
export const rowBalances = (r: RegisterRow): boolean => sub(add(add(dec(r.opening), dec(r.receipts)), dec(r.other)), dec(r.sales)) === dec(r.closing);

// ---- seed lots (UC-210) ---------------------------------------------------------------------------------------------------------------------------
export interface SeedLotView {
  id: string;
  batchId: string;
  batchNo: string;
  skuCode: string;
  skuName: string;
  variety: string;
  producer: string | null;
  lotNo: string | null;
  germinationPct: string;
  testDate: string;
  validTo: string;
  expired: boolean;
  version: number;
}
const COLS = `l.id::text, l.batch_id::text, b.batch_no, s.code, s.name, l.variety, l.producer, l.lot_no, l.germination_pct::text AS g, to_char(l.test_date,'YYYY-MM-DD') AS td, to_char(l.valid_to,'YYYY-MM-DD') AS vt,
  (l.valid_to < (now() AT TIME ZONE 'Asia/Kolkata')::date) AS expired, l.version`;
const FROM = `FROM compliance.seed_lot l JOIN inventory.batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id JOIN catalogue.sku s ON s.tenant_id = b.tenant_id AND s.id = b.sku_id`;
const sview = (x: Record<string, unknown>): SeedLotView => ({
  id: x.id as string,
  batchId: x.batch_id as string,
  batchNo: x.batch_no as string,
  skuCode: x.code as string,
  skuName: x.name as string,
  variety: x.variety as string,
  producer: (x.producer as string | null) ?? null,
  lotNo: (x.lot_no as string | null) ?? null,
  germinationPct: x.g as string,
  testDate: x.td as string,
  validTo: x.vt as string,
  expired: x.expired as boolean,
  version: x.version as number,
});
export async function listSeedLots(tx: Tx): Promise<SeedLotView[]> {
  return (await tx.query(`SELECT ${COLS} ${FROM} ORDER BY l.valid_to, s.code`)).rows.map(sview);
}
export async function saveSeedLot(tx: Tx, body: unknown, userId?: string): Promise<SeedLotView> {
  const r = new Reader(body, ['batchId', 'variety', 'producer', 'lotNo', 'germinationPct', 'testDate', 'validTo']);
  const batchId = r.uuid('batchId', { required: true });
  const variety = r.str('variety', { min: 1, max: 100, required: true });
  const producer = r.str('producer', { max: 150, nullable: true });
  const lotNo = r.str('lotNo', { max: 60, nullable: true });
  const germ = r.decimal('germinationPct', { dp: 2, max: '100', required: true });
  const td = r.date('testDate', { required: true });
  const vt = r.date('validTo', { required: true });
  if (td && vt && vt < td) r.fail('validTo', 'cannot be before the test date');
  r.done();
  const b = await tx.query(
    `SELECT s.regulated_type FROM inventory.batch b JOIN catalogue.sku s ON s.tenant_id = b.tenant_id AND s.id = b.sku_id WHERE b.id = $1`,
    [batchId],
  );
  if (!b.rows[0]) throw fieldError('batchId', 'batch not found');
  if (b.rows[0].regulated_type !== 'SEED') throw fieldError('batchId', 'the product of this batch is not a regulated seed product');
  const id = uuidv7();
  const u = await tx.query(
    `INSERT INTO compliance.seed_lot (tenant_id, id, batch_id, variety, producer, lot_no, germination_pct, test_date, valid_to, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::numeric, $7::date, $8::date, $9)
     ON CONFLICT (tenant_id, batch_id) DO UPDATE SET variety = EXCLUDED.variety, producer = EXCLUDED.producer, lot_no = EXCLUDED.lot_no, germination_pct = EXCLUDED.germination_pct,
       test_date = EXCLUDED.test_date, valid_to = EXCLUDED.valid_to, version = compliance.seed_lot.version + 1, updated_at = now() RETURNING id::text`,
    [id, batchId, variety, producer ?? null, lotNo ?? null, germ, td, vt, userId ?? null],
  );
  await audit(tx, 'compliance.seed_lot.save', 'compliance.seed_lot', u.rows[0]!.id as string, { batchId, germinationPct: germ, validTo: vt });
  return (await listSeedLots(tx)).find((x) => x.id === u.rows[0]!.id)!;
}
export async function getSeedLot(tx: Tx, id: string): Promise<SeedLotView> {
  assertId(id, 'seed lot');
  const r = await tx.query(`SELECT ${COLS} ${FROM} WHERE l.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('seed lot');
  return sview(r.rows[0]);
}
export async function touchSeedLot(tx: Tx, id: string, version: number): Promise<void> {
  const u = await tx.query(`UPDATE compliance.seed_lot SET updated_at = now() WHERE id = $1 AND version = $2 RETURNING id`, [id, version]);
  if (!u.rows[0]) throw staleVersion(0);
}

/** A seed lot past its validity is blocked like an expired batch. Batches with no seed-lot record are outside this check. */
export async function assertSeedLotValid(tx: Tx, batchIds: readonly string[], onDate: string): Promise<void> {
  const ids = [...new Set(batchIds.filter((b) => /^[0-9a-f-]{36}$/i.test(b)))];
  if (!ids.length) return;
  const r = await tx.query(
    `SELECT b.batch_no, to_char(l.valid_to,'YYYY-MM-DD') AS vt FROM compliance.seed_lot l JOIN inventory.batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id WHERE l.batch_id = ANY($1::uuid[]) AND l.valid_to < $2::date`,
    [ids, onDate],
  );
  if (r.rows.length)
    throw new DomainError('SEED_LOT_EXPIRED', `seed lot past its validity: ${r.rows.map((x) => `${x.batch_no} (valid to ${x.vt})`).join(', ')}`, {
      lots: r.rows,
    });
}
