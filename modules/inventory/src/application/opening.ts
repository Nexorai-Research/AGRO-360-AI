import { DomainError, ZERO_UUID, add, dec, mul, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertBaseQuantityFits, getTracking } from '#catalogue';
import { assertWarehousesUsable } from '#org';
import { postJournal } from '#finance';
import { invalid, parseOpening } from '../domain/inventory.ts';
import type { OpeningLineInput } from '../domain/inventory.ts';
import { assertInScope, audit, businessToday, emit, notFound, warehouseFacts } from './common.ts';
import { ensureBatch, postMovement } from './movements.ts';
import { refreshLowStock } from './alerts.ts';

// UC-066 Opening stock: loads the physical stock at go-live as OPENING movements and ONE journal (Dr Inventory 1200, Cr Opening Balance Equity 3020) of equal value.
// - one posting per (warehouse, product, batch): opening is a one-time event, a second one is refused (D2705 section 2);
// - once other stock transactions exist in the warehouse, opening needs the late-opening permission (Franchise Admin) and a reason;
// - `dryRun` validates a whole import and rolls everything back, returning what would have been posted.

export const INVENTORY_ACCOUNT = '1200';
export const OPENING_EQUITY_ACCOUNT = '3020';

export interface OpeningResult {
  id: string | null;
  warehouseId: string;
  asOnDate: string;
  lineCount: number;
  totalValue: string;
  late: boolean;
  journalId: string | null;
  dryRun: boolean;
}

export async function postOpeningStock(tx: Tx, a: { scope: readonly string[]; canPostLate: boolean }, body: unknown): Promise<OpeningResult> {
  const raw = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  const dryRun = raw.dryRun === true;
  const { dryRun: _d, ...rest } = raw;
  // `skuCode` lets an import file refer to products by code; it is resolved to the id before validation of the rest.
  const resolved = await resolveSkuCodes(tx, rest);
  const input = parseOpening(resolved);
  const wh = (await warehouseFacts(tx, [input.warehouseId])).get(input.warehouseId)!;
  assertInScope(a.scope, wh.branchId);
  await assertWarehousesUsable(tx, [input.warehouseId], { sellable: false });
  const today = await businessToday(tx);
  if (input.asOnDate > today) throw invalid([{ field: 'asOnDate', message: 'cannot be in the future' }]);

  const others = await tx.query<{ x: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM inventory.stock_movement WHERE warehouse_id = $1 AND movement_type <> 'OPENING') AS x`,
    [input.warehouseId],
  );
  const late = others.rows[0]!.x;
  if (late) {
    if (!input.reason) throw new DomainError('REASON_REQUIRED', 'opening stock after stock transactions exist needs a reason', { field: 'reason' });
    if (!a.canPostLate) throw new DomainError('FORBIDDEN', 'opening stock after stock transactions exist needs the Franchise Admin (inventory.opening.late)');
  }

  await tx.query('SAVEPOINT opening');
  try {
    const id = uuidv7();
    const seen = new Set<string>();
    const prepared: { line: OpeningLineInput; lineId: string; batchId: string; value: bigint }[] = [];
    let total = 0n;
    // Lines are processed in a fixed (product, batch) order so concurrent postings take the balance rows in the same order (no deadlocks).
    const ordered = [...input.lines].sort((x, y) => (x.skuId + (x.batchNo ?? '')).localeCompare(y.skuId + (y.batchNo ?? '')));
    const problems: { field: string; message: string; error: DomainError }[] = [];
    for (const [i, line] of ordered.entries()) {
      const trk = await getTracking(tx, line.skuId);
      if (trk.status !== 'ACTIVE')
        throw new DomainError('PRODUCT_INACTIVE', `product ${trk.code} is ${trk.status.toLowerCase()}; opening stock needs an active product`, { line: i });
      await assertBaseQuantityFits(tx, { skuId: line.skuId, qty: line.qty, field: `lines[${i}].qty` }); // 2.5 of a whole-unit product is not possible
      let batchId: string;
      try {
        batchId = await ensureBatch(tx, {
          skuId: line.skuId,
          batchNo: line.batchNo,
          mfgDate: line.mfgDate,
          expiryDate: line.expiryDate,
          receivedDate: input.asOnDate,
          unitCost: line.unitCost,
        });
      } catch (e) {
        // collect every line's batch / expiry problem so the check reports all bad rows, not just the first
        if (e instanceof DomainError && (e.code === 'BATCH_REQUIRED' || e.code === 'EXPIRY_REQUIRED')) {
          problems.push({ field: `lines[${i}]`, message: e.message, error: e });
          continue;
        }
        throw e;
      }
      const key = `${line.skuId}|${batchId}`;
      if (seen.has(key)) throw invalid([{ field: `lines[${i}]`, message: 'the same product and batch appears twice' }]);
      seen.add(key);
      const dup = await tx.query<{ x: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM inventory.stock_movement WHERE warehouse_id = $1 AND sku_id = $2 AND batch_id = $3 AND movement_type = 'OPENING') AS x`,
        [input.warehouseId, line.skuId, batchId],
      );
      if (dup.rows[0]!.x)
        throw new DomainError(
          'DUPLICATE_OPENING',
          `opening stock for ${trk.code}${line.batchNo ? ` batch ${line.batchNo}` : ''} was already posted in this warehouse`,
          { line: i },
        );
      const value = mul(dec(line.qty), dec(line.unitCost));
      total = add(total, value);
      prepared.push({ line, lineId: uuidv7(), batchId, value });
    }
    if (problems.length === 1) throw problems[0]!.error; // one problem keeps its own code
    if (problems.length > 1) throw invalid(problems.map(({ field, message }) => ({ field, message })));
    const totalValue = toFixed(total, 4);
    let journalId: string | null = null;
    if (total > 0n) {
      journalId = (
        await postJournal(tx, {
          journalDate: input.asOnDate,
          sourceType: 'opening_stock',
          sourceId: id,
          purpose: 'OPENING_STOCK',
          lines: [
            { accountCode: INVENTORY_ACCOUNT, debit: totalValue, branchId: wh.branchId },
            { accountCode: OPENING_EQUITY_ACCOUNT, credit: totalValue, branchId: wh.branchId },
          ],
        })
      ).journalId;
    }
    await tx.query(
      `INSERT INTO inventory.opening_stock (tenant_id, id, branch_id, warehouse_id, as_on_date, total_value, line_count, late, reason, journal_id, posted_by)
       VALUES (shared.current_tenant(), $1, $2, $3, $4::date, $5::numeric, $6, $7, $8, $9, $10)`,
      [id, wh.branchId, input.warehouseId, input.asOnDate, totalValue, prepared.length, late, input.reason ?? null, journalId, tx.ctx.actorId],
    );
    for (const p of prepared) {
      await tx.query(
        `INSERT INTO inventory.opening_stock_line (tenant_id, id, opening_id, sku_id, batch_id, qty, unit_cost) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::numeric, $6::numeric)`,
        [p.lineId, id, p.line.skuId, p.batchId, p.line.qty, p.line.unitCost],
      );
      await postMovement(tx, {
        warehouseId: input.warehouseId,
        skuId: p.line.skuId,
        batchId: p.batchId,
        type: 'OPENING',
        qty: p.line.qty,
        direction: 'IN',
        unitCost: p.line.unitCost,
        sourceType: 'opening',
        sourceId: id,
        sourceLineId: p.lineId,
        businessDate: input.asOnDate,
        ...(input.reason ? { reasonCode: 'OPENING', memo: input.reason } : { reasonCode: 'OPENING' }),
      });
    }
    await audit(tx, 'inventory.opening.post', 'inventory.opening_stock', id, { warehouseId: input.warehouseId, lines: prepared.length, totalValue, late });
    await emit(tx, 'OpeningStock', id, 'OpeningStockPosted', {
      openingId: id,
      warehouseId: input.warehouseId,
      branchId: wh.branchId,
      lineCount: prepared.length,
      late,
    });
    await refreshLowStock(tx, { skuIds: prepared.map((p) => p.line.skuId), branchIds: [wh.branchId] });
    const result: OpeningResult = {
      id,
      warehouseId: input.warehouseId,
      asOnDate: input.asOnDate,
      lineCount: prepared.length,
      totalValue,
      late,
      journalId,
      dryRun,
    };
    if (dryRun) {
      await tx.query('ROLLBACK TO SAVEPOINT opening');
      return { ...result, id: null, journalId: null };
    }
    await tx.query('RELEASE SAVEPOINT opening');
    return result;
  } catch (e) {
    await tx.query('ROLLBACK TO SAVEPOINT opening');
    throw e;
  }
}

/** Import files name products by code. Replaces `skuCode` with the product id; unknown codes are reported against their line. */
async function resolveSkuCodes(tx: Tx, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const lines = body.lines;
  if (!Array.isArray(lines)) return body;
  const codes = [
    ...new Set(
      lines.flatMap((l) =>
        typeof l === 'object' && l !== null && typeof (l as Record<string, unknown>).skuCode === 'string' ? [(l as Record<string, string>).skuCode!] : [],
      ),
    ),
  ];
  const byCode = new Map<string, string>();
  if (codes.length > 0) {
    const r = await tx.query<{ code: string; id: string }>(`SELECT code, id::text AS id FROM catalogue.sku WHERE code = ANY($1::text[])`, [codes]);
    for (const x of r.rows) byCode.set(x.code, x.id);
  }
  const errs: { field: string; message: string }[] = [];
  const out = lines.map((l, i) => {
    if (typeof l !== 'object' || l === null) return l;
    const { skuCode, ...rest } = l as Record<string, unknown>;
    if (typeof skuCode !== 'string') return l;
    if ('skuId' in rest) {
      errs.push({ field: `lines[${i}].skuCode`, message: 'give either skuId or skuCode, not both' });
      return rest;
    }
    const id = byCode.get(skuCode);
    if (!id) {
      errs.push({ field: `lines[${i}].skuCode`, message: `no product with code ${skuCode}` });
      return rest;
    }
    return { ...rest, skuId: id };
  });
  if (errs.length) throw invalid(errs);
  return { ...body, lines: out };
}

export async function listOpeningStock(
  tx: Tx,
  scope: readonly string[],
): Promise<
  {
    id: string;
    branchId: string;
    warehouseId: string;
    asOnDate: string;
    lineCount: number;
    totalValue: string;
    late: boolean;
    reason: string | null;
    postedAt: string;
  }[]
> {
  const r = await tx.query(
    `SELECT id, branch_id, warehouse_id, to_char(as_on_date, 'YYYY-MM-DD') AS as_on_date, line_count, total_value::text, late, reason, posted_at
       FROM inventory.opening_stock WHERE ($1::uuid[] IS NULL OR branch_id = ANY($1)) ORDER BY posted_at DESC, id DESC LIMIT 200`,
    [scope.length > 0 ? [...scope] : null],
  );
  return r.rows.map((x) => ({
    id: x.id,
    branchId: x.branch_id,
    warehouseId: x.warehouse_id,
    asOnDate: x.as_on_date,
    lineCount: x.line_count,
    totalValue: x.total_value,
    late: x.late,
    reason: x.reason ?? null,
    postedAt: (x.posted_at as Date).toISOString(),
  }));
}

export async function getOpeningStock(tx: Tx, scope: readonly string[], id: string) {
  const head = await tx.query(
    `SELECT id, branch_id, warehouse_id, to_char(as_on_date, 'YYYY-MM-DD') AS as_on_date, total_value::text, late, reason, journal_id FROM inventory.opening_stock WHERE id = $1`,
    [id],
  );
  const h = head.rows[0];
  if (!h || (scope.length > 0 && !scope.includes(h.branch_id))) throw notFound('opening stock');
  const lines = await tx.query(
    `SELECT l.sku_id, s.code AS sku_code, s.name AS sku_name, l.batch_id, b.batch_no, to_char(b.expiry_date, 'YYYY-MM-DD') AS expiry_date, l.qty::text, l.unit_cost::text
       FROM inventory.opening_stock_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id LEFT JOIN inventory.batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id
      WHERE l.opening_id = $1 ORDER BY lower(s.name), b.batch_no`,
    [id],
  );
  return {
    id: h.id as string,
    branchId: h.branch_id as string,
    warehouseId: h.warehouse_id as string,
    asOnDate: h.as_on_date as string,
    totalValue: h.total_value as string,
    late: h.late as boolean,
    reason: (h.reason as string | null) ?? null,
    journalId: (h.journal_id as string | null) ?? null,
    lines: lines.rows.map((x) => ({
      skuId: x.sku_id as string,
      skuCode: x.sku_code as string,
      skuName: x.sku_name as string,
      batchId: x.batch_id === ZERO_UUID ? null : (x.batch_id as string),
      batchNo: (x.batch_no as string | null) ?? null,
      expiryDate: (x.expiry_date as string | null) ?? null,
      qty: x.qty as string,
      unitCost: x.unit_cost as string,
    })),
  };
}
