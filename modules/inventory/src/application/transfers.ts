import { DomainError, UUID_RE, add, dec, mul, toFixed, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { allocateNumber, assertWarehousesUsable, financialYearLabelFor, getSetting } from '#org';
import { postJournal } from '#finance';
import { DAMAGE_REASONS, invalid, parseTransfer, Reader } from '../domain/inventory.ts';
import type { TransferInput } from '../domain/inventory.ts';
import { FEFO_SETTING, assertInScope, audit, businessToday, emit, inScope, maskValue, notFound, warehouseFacts } from './common.ts';
import type { StockAccess, WarehouseFacts } from './common.ts';
import { fefoCandidates, lockStockKeys, postMovement, splitFefo } from './movements.ts';
import type { FefoSlice } from './movements.ts';
import { refreshLowStock } from './alerts.ts';

// UC-071 Intra-branch warehouse transfer (godown <-> shop shelf), UC-078 moving problem stock to quarantine, UC-080 damaged stock and its write-off.
// One transaction posts the paired movements (OUT at the source, IN at the destination) at the SOURCE average cost, so branch stock and branch value are unchanged and there
// is no GL entry (acceptance: "no GL entry since value unchanged within branch"). Batch and expiry travel with the stock. Inter-branch transfers (in transit, receipt,
// discrepancies) are UC-072 / UC-087 in R5 and are refused here with a clear code.

export interface TransferView {
  id: string;
  number: string;
  kind: 'INTERNAL' | 'BRANCH';
  branchId: string;
  fromWarehouseId: string;
  toWarehouseId: string;
  status: 'POSTED' | 'CANCELLED';
  purpose: 'TRANSFER' | 'QUARANTINE' | 'DAMAGE';
  reasonCode: string | null;
  remarks: string | null;
  transferDate: string;
  createdBy: string;
  createdAt: string;
  lines?: { skuId: string; skuCode: string; skuName: string; batchId: string | null; batchNo: string | null; qty: string; unitCost: string | null }[];
}
const HEAD = `id, number, kind, branch_id, from_warehouse_id, to_warehouse_id, status, purpose, reason_code, remarks, to_char(transfer_date, 'YYYY-MM-DD') AS transfer_date, created_by, created_at`;
const head = (x: Record<string, any>): TransferView => ({
  id: x.id,
  number: x.number,
  kind: x.kind,
  branchId: x.branch_id,
  fromWarehouseId: x.from_warehouse_id,
  toWarehouseId: x.to_warehouse_id,
  status: x.status,
  purpose: x.purpose,
  reasonCode: x.reason_code ?? null,
  remarks: x.remarks ?? null,
  transferDate: x.transfer_date,
  createdBy: x.created_by,
  createdAt: (x.created_at as Date).toISOString(),
});

const purposeOf = (from: WarehouseFacts, to: WarehouseFacts): 'TRANSFER' | 'QUARANTINE' | 'DAMAGE' =>
  to.kind === 'DAMAGED' ? 'DAMAGE' : to.kind === 'QUARANTINE' || from.kind === 'QUARANTINE' ? 'QUARANTINE' : 'TRANSFER';

export async function createTransfer(
  tx: Tx,
  a: StockAccess & { canOverrideFefo?: boolean },
  body: unknown,
  force?: { purpose?: 'DAMAGE'; reasonCode?: string },
): Promise<TransferView> {
  const input: TransferInput = parseTransfer(body);
  const facts = await warehouseFacts(tx, [input.fromWarehouseId, input.toWarehouseId]);
  const from = facts.get(input.fromWarehouseId)!;
  const to = facts.get(input.toWarehouseId)!;
  assertInScope(a.scope, from.branchId);
  if (from.branchId !== to.branchId)
    throw new DomainError(
      'INTER_BRANCH_NOT_SUPPORTED',
      'this transfer crosses branches: inter-branch transfers with in-transit tracking (UC-072) are not built yet',
      { fromBranchId: from.branchId, toBranchId: to.branchId },
    );
  if (to.kind === 'IN_TRANSIT' || from.kind === 'IN_TRANSIT')
    throw invalid([{ field: 'toWarehouseId', message: 'the in-transit warehouse is managed by inter-branch transfers' }]);
  await assertWarehousesUsable(tx, [from.id, to.id], { sellable: false });
  const purpose = force?.purpose ?? purposeOf(from, to);
  if (force?.purpose === 'DAMAGE' && to.kind !== 'DAMAGED') throw invalid([{ field: 'toWarehouseId', message: 'must be a damaged-stock warehouse' }]);
  const date = input.transferDate ?? (await businessToday(tx));
  const asOf = await businessToday(tx);
  const fefoOn = await getSetting<boolean>(tx, FEFO_SETTING);
  // Problem stock (quarantine, damaged) is moved precisely because it is expired or blocked, so those batches are allowed when the purpose is not a plain transfer.
  const moveBlocked = purpose !== 'TRANSFER' || !from.sellable;

  const slices: { skuId: string; batchId: string; qty: string }[] = [];
  const keys: { skuId: string; batchId: string }[] = [];
  for (const [i, line] of input.lines.entries()) {
    if (line.batchId) {
      const b = await tx.query<{ sku_id: string; status: string; expiry_date: string | null }>(
        `SELECT sku_id::text, status, to_char(expiry_date, 'YYYY-MM-DD') AS expiry_date FROM inventory.batch WHERE id = $1`,
        [line.batchId],
      );
      if (!b.rows[0] || b.rows[0].sku_id !== line.skuId) throw invalid([{ field: `lines[${i}].batchId`, message: 'is not a batch of this product' }]);
      const blocked = b.rows[0].status !== 'ACTIVE' || (b.rows[0].expiry_date !== null && b.rows[0].expiry_date < asOf);
      if (blocked && !moveBlocked)
        throw new DomainError(
          'BATCH_NOT_TRANSFERABLE',
          `batch is ${b.rows[0].status.toLowerCase()} or expired; move it to quarantine or damaged stock instead`,
          { line: i },
        );
      if (fefoOn && !blocked) {
        const cands = await fefoCandidates(tx, { warehouseId: from.id, skuId: line.skuId, asOf, lock: false });
        const earlier = cands.find(
          (c) => c.batchId !== line.batchId && c.expiryDate !== null && (b.rows[0]!.expiry_date === null || c.expiryDate < b.rows[0]!.expiry_date),
        );
        if (earlier) {
          if (!line.fefoOverrideReason)
            throw new DomainError('FEFO_OVERRIDE_REASON_REQUIRED', 'an earlier-expiring batch exists; give a reason to choose this batch', {
              line: i,
              earlierBatchId: earlier.batchId,
            });
          if (!a.canOverrideFefo)
            throw new DomainError('FORBIDDEN', 'choosing a later batch than FEFO needs the batch-override permission (inventory.fefo.override)');
          await audit(tx, 'inventory.fefo.override', 'inventory.batch', line.batchId, { reason: line.fefoOverrideReason, skuId: line.skuId });
        }
      }
      slices.push({ skuId: line.skuId, batchId: line.batchId, qty: line.qty });
    } else {
      const cands = await fefoCandidates(tx, { warehouseId: from.id, skuId: line.skuId, asOf, lock: false, includeBlocked: moveBlocked });
      let split: FefoSlice[];
      try {
        split = splitFefo(cands, line.qty, line.skuId);
      } catch (e) {
        if (e instanceof DomainError && e.details)
          throw new DomainError(e.code, `line ${i + 1}: ${e.message.replace(/^[A-Z_]+: /, '')}`, { ...e.details, line: i });
        throw e;
      }
      for (const s of split) slices.push({ skuId: line.skuId, batchId: s.batchId, qty: s.qty });
    }
  }
  const fy = await financialYearLabelFor(tx, date);
  if (!fy) throw new DomainError('NO_FINANCIAL_YEAR', `no financial year covers ${date}`);
  const number = await allocateNumber(tx, { branchId: from.branchId, docType: 'TRANSFER', fy });
  const id = uuidv7();
  await tx.query(
    `INSERT INTO inventory.stock_transfer (tenant_id, id, number, kind, branch_id, from_warehouse_id, to_warehouse_id, purpose, reason_code, remarks, transfer_date, created_by)
     VALUES (shared.current_tenant(), $1, $2, 'INTERNAL', $3, $4, $5, $6, $7, $8, $9::date, $10)`,
    [id, number, from.branchId, from.id, to.id, purpose, force?.reasonCode ?? input.reasonCode ?? null, input.remarks ?? null, date, tx.ctx.actorId],
  );
  keys.push(...slices);
  await lockStockKeys(tx, keys);
  const outType = purpose === 'QUARANTINE' || from.kind === 'QUARANTINE' || to.kind === 'QUARANTINE' ? 'QUARANTINE_OUT' : 'TRANSFER_OUT';
  const inType = outType === 'QUARANTINE_OUT' ? 'QUARANTINE_IN' : 'TRANSFER_IN';
  for (const s of slices.sort((x, y) => (x.skuId + x.batchId).localeCompare(y.skuId + y.batchId))) {
    const lineId = uuidv7();
    const common = {
      skuId: s.skuId,
      batchId: s.batchId,
      qty: s.qty,
      sourceType: 'stock_transfer',
      sourceId: id,
      sourceLineId: lineId,
      businessDate: date,
      reasonCode: force?.reasonCode ?? input.reasonCode ?? purpose,
    };
    const out = await postMovement(tx, { ...common, warehouseId: from.id, type: outType, direction: 'OUT' });
    await postMovement(tx, { ...common, warehouseId: to.id, type: inType, direction: 'IN', unitCost: out.unitCost });
    await tx.query(
      `INSERT INTO inventory.stock_transfer_line (tenant_id, id, transfer_id, sku_id, batch_id, qty, unit_cost) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5::numeric, $6::numeric)`,
      [lineId, id, s.skuId, s.batchId, s.qty, out.unitCost],
    );
  }
  await audit(tx, 'inventory.transfer.post', 'inventory.stock_transfer', id, { number, purpose, from: from.id, to: to.id, lines: slices.length });
  await emit(tx, 'StockTransfer', id, 'TransferPosted', { transferId: id, branchId: from.branchId, fromWarehouseId: from.id, toWarehouseId: to.id, purpose });
  if (purpose !== 'TRANSFER' || from.sellable !== to.sellable) await refreshLowStock(tx, { skuIds: slices.map((s) => s.skuId), branchIds: [from.branchId] });
  return getTransfer(tx, a, id);
}

export async function getTransfer(tx: Tx, a: StockAccess, id: string): Promise<TransferView> {
  if (!UUID_RE.test(id)) throw notFound('transfer');
  const r = await tx.query(`SELECT ${HEAD} FROM inventory.stock_transfer WHERE id = $1`, [id]);
  const x = r.rows[0];
  if (!x || !inScope(a.scope, x.branch_id)) throw notFound('transfer');
  const lines = await tx.query(
    `SELECT l.sku_id, s.code AS sku_code, s.name AS sku_name, l.batch_id, b.batch_no, l.qty::text, l.unit_cost::text
       FROM inventory.stock_transfer_line l JOIN catalogue.sku s ON s.tenant_id = l.tenant_id AND s.id = l.sku_id LEFT JOIN inventory.batch b ON b.tenant_id = l.tenant_id AND b.id = l.batch_id
      WHERE l.transfer_id = $1 ORDER BY lower(s.name), b.expiry_date NULLS LAST`,
    [id],
  );
  return {
    ...head(x),
    lines: lines.rows.map((l) => ({
      skuId: l.sku_id,
      skuCode: l.sku_code,
      skuName: l.sku_name,
      batchId: l.batch_no ? l.batch_id : null,
      batchNo: l.batch_no ?? null,
      qty: l.qty,
      unitCost: maskValue(a, l.unit_cost),
    })),
  };
}

export async function listTransfers(
  tx: Tx,
  a: StockAccess,
  f: { purpose?: string | undefined; limit?: number | undefined; offset?: number | undefined },
): Promise<{ items: TransferView[]; total: number }> {
  if (f.purpose !== undefined && !['TRANSFER', 'QUARANTINE', 'DAMAGE'].includes(f.purpose))
    throw invalid([{ field: 'purpose', message: 'must be TRANSFER, QUARANTINE or DAMAGE' }]);
  const where = `($1::uuid[] IS NULL OR branch_id = ANY($1)) AND ($2::text IS NULL OR purpose = $2)`;
  const p = [a.scope.length > 0 ? [...a.scope] : null, f.purpose ?? null];
  const total = Number((await tx.query<{ n: string }>(`SELECT count(*)::text AS n FROM inventory.stock_transfer WHERE ${where}`, p)).rows[0]!.n);
  const r = await tx.query(
    `SELECT ${HEAD} FROM inventory.stock_transfer WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ${Math.min(Math.max(f.limit ?? 50, 1), 200)} OFFSET ${Math.max(f.offset ?? 0, 0)}`,
    p,
  );
  return { total, items: r.rows.map(head) };
}

// ---- UC-080 damaged stock ------------------------------------------------------------------------------------------------------------------
/** Moves stock into the branch's damaged-stock warehouse with a reason. When `toWarehouseId` is omitted the branch's single ACTIVE damaged warehouse is used. */
export async function moveToDamaged(tx: Tx, a: StockAccess & { canOverrideFefo?: boolean }, body: unknown): Promise<TransferView> {
  const raw = typeof body === 'object' && body !== null && !Array.isArray(body) ? { ...(body as Record<string, unknown>) } : {};
  const reasonCode = new Reader(raw, ['fromWarehouseId', 'toWarehouseId', 'reasonCode', 'remarks', 'transferDate', 'lines']);
  const reason = reasonCode.oneOf('reasonCode', DAMAGE_REASONS);
  const fromId = reasonCode.uuid('fromWarehouseId');
  reasonCode.done();
  if (!raw.toWarehouseId) {
    const from = (await warehouseFacts(tx, [fromId!])).get(fromId!)!;
    const dest = await tx.query<{ id: string }>(`SELECT id::text FROM org.warehouse WHERE branch_id = $1 AND kind = 'DAMAGED' AND status = 'ACTIVE'`, [
      from.branchId,
    ]);
    if (dest.rows.length !== 1)
      throw new DomainError(
        'DAMAGED_WAREHOUSE_REQUIRED',
        dest.rows.length === 0
          ? 'this branch has no active damaged-stock warehouse; create one in Settings'
          : 'this branch has several damaged-stock warehouses; choose one',
        { count: dest.rows.length },
      );
    raw.toWarehouseId = dest.rows[0]!.id;
  }
  const { reasonCode: _r, ...rest } = raw;
  return createTransfer(tx, a, rest, { purpose: 'DAMAGE', reasonCode: reason! });
}

export interface WriteOffView {
  id: string;
  warehouseId: string;
  totalValue: string | null;
  journalId: string | null;
  lines: number;
}
/**
 * Writes off damaged / quarantined stock (UC-080 "or written off", UC-078 "disposal ... with GL loss"): DAMAGE_WRITEOFF movements at the average cost and one journal
 * Dr 5020 Inventory write-off / Cr 1200 Inventory. A write-off above the actor's stock_adjustment_value limit is refused - raise a stock adjustment (reason DAMAGE),
 * which a second person approves.
 */
export async function writeOffStock(tx: Tx, a: StockAccess & { actorLimit: string | null }, body: unknown): Promise<WriteOffView> {
  const r = new Reader(body, ['warehouseId', 'reasonCode', 'remarks', 'writeOffDate', 'lines']);
  const warehouseId = r.uuid('warehouseId');
  const reasonCode = r.oneOf('reasonCode', DAMAGE_REASONS);
  const remarks = r.text('remarks', 1, 500, true);
  const date = r.date('writeOffDate', true) ?? (await businessToday(tx));
  const lines: { skuId: string; batchId?: string; qty: string }[] = [];
  r.array('lines', 1, 200).forEach((raw, i) => {
    const l = new Reader(raw, ['skuId', 'batchId', 'qty'], `lines[${i}]`);
    const skuId = l.uuid('skuId');
    const batchId = l.uuid('batchId', true);
    const qty = l.qty('qty');
    r.errs.push(...l.errs);
    if (skuId && qty) lines.push({ skuId, qty, ...(batchId ? { batchId } : {}) });
  });
  r.done();
  const wh = (await warehouseFacts(tx, [warehouseId!])).get(warehouseId!)!;
  assertInScope(a.scope, wh.branchId);
  if (wh.sellable || !['DAMAGED', 'QUARANTINE', 'VENDOR_RETURN', 'TRANSIT_LOSS'].includes(wh.kind))
    throw new DomainError(
      'WAREHOUSE_NOT_WRITE_OFF',
      'only stock in a damaged, quarantine, vendor-return or transit-loss warehouse can be written off; move it there first',
    );
  await assertWarehousesUsable(tx, [wh.id], { sellable: false });
  const asOf = await businessToday(tx);
  const slices: { skuId: string; batchId: string; qty: string }[] = [];
  for (const [i, l] of lines.entries()) {
    if (l.batchId) slices.push({ skuId: l.skuId, batchId: l.batchId, qty: l.qty });
    else {
      const cands = await fefoCandidates(tx, { warehouseId: wh.id, skuId: l.skuId, asOf, lock: false, includeBlocked: true });
      try {
        for (const s of splitFefo(cands, l.qty, l.skuId)) slices.push({ skuId: l.skuId, batchId: s.batchId, qty: s.qty });
      } catch (e) {
        if (e instanceof DomainError && e.details)
          throw new DomainError(e.code, `line ${i + 1}: ${e.message.replace(/^[A-Z_]+: /, '')}`, { ...e.details, line: i });
        throw e;
      }
    }
  }
  const id = uuidv7();
  await lockStockKeys(tx, slices);
  let total = 0n;
  for (const s of slices.sort((x, y) => (x.skuId + x.batchId).localeCompare(y.skuId + y.batchId))) {
    const m = await postMovement(tx, {
      warehouseId: wh.id,
      skuId: s.skuId,
      batchId: s.batchId,
      type: 'DAMAGE_WRITEOFF',
      qty: s.qty,
      direction: 'OUT',
      sourceType: 'damage_writeoff',
      sourceId: id,
      sourceLineId: uuidv7(),
      businessDate: date,
      reasonCode: reasonCode!,
      ...(remarks ? { memo: remarks } : {}),
    });
    total = add(total, mul(dec(s.qty), dec(m.unitCost)));
  }
  if (a.actorLimit !== null && total > dec(a.actorLimit))
    throw new DomainError(
      'APPROVAL_REQUIRED',
      `write-off value ${toFixed(total, 2)} is above your limit ${a.actorLimit}; raise a stock adjustment with reason DAMAGE for approval`,
      { value: toFixed(total, 4), limit: a.actorLimit },
    );
  let journalId: string | null = null;
  if (total > 0n)
    journalId = (
      await postJournal(tx, {
        journalDate: date,
        sourceType: 'damage_writeoff',
        sourceId: id,
        purpose: 'DAMAGE_WRITEOFF',
        lines: [
          { accountCode: '5020', debit: toFixed(total, 4), branchId: wh.branchId },
          { accountCode: '1200', credit: toFixed(total, 4), branchId: wh.branchId },
        ],
      })
    ).journalId;
  await audit(tx, 'inventory.writeoff.post', 'inventory.warehouse', wh.id, {
    writeOffId: id,
    reason: reasonCode,
    totalValue: toFixed(total, 4),
    lines: slices.length,
  });
  await emit(tx, 'StockWriteOff', id, 'StockWrittenOff', { writeOffId: id, warehouseId: wh.id, branchId: wh.branchId, reasonCode });
  return { id, warehouseId: wh.id, totalValue: maskValue(a, toFixed(total, 4)), journalId, lines: slices.length };
}
