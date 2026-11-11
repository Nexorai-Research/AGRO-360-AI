import { DomainError, cmp, dec, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { applyAdjustment, addDays, parseAssignments, parseEndList, parsePriceItems, parsePriceList, parsePublish } from '../domain/catalogue.ts';
import type { PriceItemInput } from '../domain/catalogue.ts';
import { audit, businessToday, emit, fieldError, lockCatalogue, notFound, staleVersion } from './common.ts';
import { priceOn } from './parts.ts';
import { branchPriceOn } from './product-rules.ts';
import { breakFor } from './agri-pricing.ts';

// UC-057 Pricing and price lists. The default price is the SKU's effective-dated price row (MRP + selling price). A price list (Retail, Wholesale, Dealer, Special) holds
// fixed prices or a percent markup/discount on that default, is linked to customers or customer categories, and is effective-dated. A published list never changes:
// a change is a new REVISION of the same code, published from a date, which closes the previous revision the day before.
//
// Which price applies (deterministic, documented in ADR 0006; UC-057 "price resolution is deterministic and documented"):
//   1. a published list assigned to THE CUSTOMER that has a line for the product and is in force on the date;
//   2. else one assigned to the customer's CATEGORY;
//   3. else the product's default selling price in force on the date.
// Within 1 or 2, if several lists qualify: the latest effective_from, then the latest published, then the code (alphabetical). Branch scope (UC-058, R5) will add a level
// between 2 and 3. A computed price above the MRP of an MRP-controlled item is capped at the MRP and flagged.

export interface PriceListView {
  id: string;
  code: string;
  revision: number;
  name: string;
  kind: string;
  status: 'DRAFT' | 'PUBLISHED' | 'ENDED';
  effectiveFrom: string | null;
  effectiveTo: string | null;
  notes: string | null;
  version: number;
  itemCount: number;
  publishedAt: string | null;
}
const COLS = `l.id, l.code, l.revision, l.name, l.kind, l.status, to_char(l.effective_from, 'YYYY-MM-DD') AS ef, to_char(l.effective_to, 'YYYY-MM-DD') AS et, l.notes, l.version,
  (SELECT count(*) FROM catalogue.price_list_item i WHERE i.tenant_id = l.tenant_id AND i.list_id = l.id)::int AS item_count, l.published_at`;
const lview = (r: Record<string, unknown>): PriceListView => ({
  id: r.id as string,
  code: r.code as string,
  revision: r.revision as number,
  name: r.name as string,
  kind: r.kind as string,
  status: r.status as PriceListView['status'],
  effectiveFrom: r.ef as string | null,
  effectiveTo: r.et as string | null,
  notes: r.notes as string | null,
  version: r.version as number,
  itemCount: r.item_count as number,
  publishedAt: r.published_at ? new Date(r.published_at as string).toISOString() : null,
});

export async function listPriceLists(tx: Tx, o: { status?: string; kind?: string; code?: string } = {}): Promise<PriceListView[]> {
  const r = await tx.query(
    `SELECT ${COLS} FROM catalogue.price_list l WHERE ($1::text IS NULL OR l.status = $1) AND ($2::text IS NULL OR l.kind = $2) AND ($3::text IS NULL OR l.code = $3) ORDER BY l.code, l.revision DESC`,
    [o.status ?? null, o.kind ?? null, o.code ?? null],
  );
  return r.rows.map(lview);
}
async function loadList(tx: Tx, id: string, forUpdate = false): Promise<PriceListView> {
  const r = await tx.query(`SELECT ${COLS} FROM catalogue.price_list l WHERE l.id = $1${forUpdate ? ' FOR UPDATE OF l' : ''}`, [id]);
  if (!r.rows[0]) throw notFound('price list');
  return lview(r.rows[0]);
}
export interface PriceItemView {
  skuId: string;
  code: string;
  name: string;
  price: string | null;
  adjustPct: string | null;
  /** What the line comes to today (fixed price, or the default selling price adjusted). */
  effectivePrice: string | null;
  mrp: string | null;
}
export async function getPriceList(tx: Tx, id: string) {
  const list = await loadList(tx, id);
  const today = await businessToday(tx);
  const items = await tx.query(
    `SELECT i.sku_id, s.code, s.name, i.price::text, i.adjust_pct::text FROM catalogue.price_list_item i JOIN catalogue.sku s ON s.tenant_id = i.tenant_id AND s.id = i.sku_id
      WHERE i.list_id = $1 ORDER BY s.code`,
    [id],
  );
  const itemViews: PriceItemView[] = [];
  for (const x of items.rows) {
    const base = await priceOn(tx, x.sku_id, list.effectiveFrom ?? today);
    itemViews.push({
      skuId: x.sku_id,
      code: x.code,
      name: x.name,
      price: x.price,
      adjustPct: x.adjust_pct,
      effectivePrice: x.price ?? (base && x.adjust_pct ? applyAdjustment(base.selling, x.adjust_pct) : null),
      mrp: base?.mrp ?? null,
    });
  }
  const asg = await tx.query(`SELECT scope, ref_id FROM catalogue.price_list_assignment WHERE list_id = $1 ORDER BY scope, ref_id`, [id]);
  return { ...list, items: itemViews, assignments: asg.rows.map((a) => ({ scope: a.scope as string, refId: a.ref_id as string })) };
}

export async function createPriceList(tx: Tx, body: unknown): Promise<PriceListView> {
  const input = parsePriceList(body, 'create');
  if ((await tx.query(`SELECT 1 FROM catalogue.price_list WHERE code = $1`, [input.code])).rowCount)
    throw fieldError('code', 'a price list with this code exists; revise it instead of creating another', 'DUPLICATE');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO catalogue.price_list (tenant_id, id, code, name, kind, notes, created_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6)`,
    [id, input.code, input.name, input.kind, input.notes ?? null, tx.ctx.actorId],
  );
  await audit(tx, 'catalogue.price_list.create', 'catalogue.price_list', id, { code: input.code, kind: input.kind });
  return loadList(tx, id);
}
export async function updatePriceList(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<PriceListView> {
  const p = parsePriceList(body, 'patch');
  const cur = await loadList(tx, id, true);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status !== 'DRAFT') throw new DomainError('PRICE_LIST_NOT_DRAFT', 'a published price list cannot be edited; revise it');
  await tx.query(`UPDATE catalogue.price_list SET name = $2, notes = $3, version = version + 1 WHERE id = $1`, [
    id,
    p.name ?? cur.name,
    p.notes !== undefined ? p.notes : cur.notes,
  ]);
  await audit(tx, 'catalogue.price_list.update', 'catalogue.price_list', id, { fields: Object.keys(p) });
  return loadList(tx, id);
}
export async function deletePriceList(tx: Tx, id: string): Promise<void> {
  const cur = await loadList(tx, id, true);
  if (cur.status !== 'DRAFT') throw new DomainError('PRICE_LIST_NOT_DRAFT', 'only a draft can be deleted');
  await tx.query(`DELETE FROM catalogue.price_list_assignment WHERE list_id = $1`, [id]);
  await tx.query(`DELETE FROM catalogue.price_list_item WHERE list_id = $1`, [id]);
  await tx.query(`DELETE FROM catalogue.price_list WHERE id = $1`, [id]);
  await audit(tx, 'catalogue.price_list.delete', 'catalogue.price_list', id, { code: cur.code, revision: cur.revision });
}

interface MrpProblem {
  index: number;
  code: string;
  message: string;
}
/** "Price list price above MRP rejected for MRP items": checks fixed prices, and percent lines against the default price in force on `onDate`. */
async function mrpProblems(tx: Tx, items: readonly PriceItemInput[], onDate: string): Promise<MrpProblem[]> {
  const out: MrpProblem[] = [];
  for (const [i, it] of items.entries()) {
    const sku = await tx.query<{ code: string; mrp_controlled: boolean; status: string }>(
      `SELECT code, mrp_controlled, status FROM catalogue.sku WHERE id = $1`,
      [it.skuId],
    );
    const s = sku.rows[0];
    if (!s) {
      out.push({ index: i, code: it.skuId, message: 'product not found' });
      continue;
    }
    if (s.status === 'ARCHIVED') {
      out.push({ index: i, code: s.code, message: 'is archived' });
      continue;
    }
    const base = await priceOn(tx, it.skuId, onDate);
    let price: string | null = it.price;
    if (price === null && it.adjustPct !== null) {
      if (!base) {
        out.push({ index: i, code: s.code, message: 'has no default price to adjust' });
        continue;
      }
      price = applyAdjustment(base.selling, it.adjustPct);
    }
    if (s.mrp_controlled && price !== null && base?.mrp && cmp(dec(price), dec(base.mrp)) > 0)
      out.push({ index: i, code: s.code, message: `price ${price} is above the MRP ${base.mrp}` });
  }
  return out;
}
const mrpError = (probs: MrpProblem[]): DomainError =>
  new DomainError('PRICE_ABOVE_MRP', probs.map((p) => `${p.code} ${p.message}`).join('; '), {
    errors: probs.map((p) => ({ field: `items[${p.index}]`, message: `${p.code} ${p.message}` })),
  });

export async function setPriceItems(tx: Tx, id: string, body: unknown, expectedVersion: number) {
  const { items } = parsePriceItems(body);
  const cur = await loadList(tx, id, true);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status !== 'DRAFT') throw new DomainError('PRICE_LIST_NOT_DRAFT', 'the lines of a published price list never change; revise it');
  const today = await businessToday(tx);
  const bad = await mrpProblems(tx, items, today);
  if (bad.length) {
    if (bad.every((b) => b.message.startsWith('price '))) throw mrpError(bad);
    throw new DomainError('VALIDATION_FAILED', bad.map((b) => `${b.code} ${b.message}`).join('; '), {
      errors: bad.map((b) => ({ field: `items[${b.index}].skuId`, message: `${b.code} ${b.message}` })),
    });
  }
  await tx.query(`DELETE FROM catalogue.price_list_item WHERE list_id = $1`, [id]);
  for (const it of items)
    await tx.query(`INSERT INTO catalogue.price_list_item (tenant_id, list_id, sku_id, price, adjust_pct) VALUES (shared.current_tenant(), $1, $2, $3, $4)`, [
      id,
      it.skuId,
      it.price,
      it.adjustPct,
    ]);
  await tx.query(`UPDATE catalogue.price_list SET version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'catalogue.price_list.items', 'catalogue.price_list', id, { lines: items.length });
  return getPriceList(tx, id);
}
/** Who the list applies to. Allowed on any list that has not ended; the customer master (M08) does not exist yet, so ids are accepted as opaque references. */
export async function setAssignments(tx: Tx, id: string, body: unknown, expectedVersion: number) {
  const { assignments } = parseAssignments(body);
  const cur = await loadList(tx, id, true);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status === 'ENDED') throw new DomainError('PRICE_LIST_NOT_DRAFT', 'an ended price list cannot be assigned');
  await tx.query(`DELETE FROM catalogue.price_list_assignment WHERE list_id = $1`, [id]);
  for (const a of assignments)
    await tx.query(`INSERT INTO catalogue.price_list_assignment (tenant_id, list_id, scope, ref_id) VALUES (shared.current_tenant(), $1, $2, $3)`, [
      id,
      a.scope,
      a.refId,
    ]);
  await tx.query(`UPDATE catalogue.price_list SET version = version + 1 WHERE id = $1`, [id]);
  await audit(tx, 'catalogue.price_list.assign', 'catalogue.price_list', id, { assignments: assignments.length });
  return getPriceList(tx, id);
}

export async function publishPriceList(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<PriceListView> {
  const { effectiveFrom } = parsePublish(body);
  await lockCatalogue(tx, 'pricelist');
  const cur = await loadList(tx, id, true);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status !== 'DRAFT') throw new DomainError('PRICE_LIST_NOT_DRAFT', 'this price list is already published');
  const today = await businessToday(tx);
  if (effectiveFrom < today) throw fieldError('effectiveFrom', 'cannot be in the past; prices are effective-dated and never rewritten');
  if (cur.itemCount === 0) throw new DomainError('VALIDATION_FAILED', 'a price list needs at least one line before it is published');
  const items = (await tx.query(`SELECT sku_id, price::text, adjust_pct::text FROM catalogue.price_list_item WHERE list_id = $1`, [id])).rows.map(
    (x): PriceItemInput => ({ skuId: x.sku_id, price: x.price, adjustPct: x.adjust_pct }),
  );
  const bad = await mrpProblems(tx, items, effectiveFrom);
  if (bad.length) throw mrpError(bad);
  const prev = (
    await tx.query<{ id: string; ef: string; et: string | null }>(
      `SELECT id, to_char(effective_from, 'YYYY-MM-DD') AS ef, to_char(effective_to, 'YYYY-MM-DD') AS et FROM catalogue.price_list WHERE code = $1 AND status <> 'DRAFT' AND id <> $2 ORDER BY revision DESC LIMIT 1`,
      [cur.code, id],
    )
  ).rows[0];
  if (prev) {
    if (effectiveFrom <= prev.ef) throw fieldError('effectiveFrom', `must be after ${prev.ef}, when revision before this one started`);
    const closeOn = addDays(effectiveFrom, -1);
    if (prev.et === null || prev.et > closeOn)
      await tx.query(
        `UPDATE catalogue.price_list SET effective_to = $2, status = CASE WHEN $2::date < (now() AT TIME ZONE 'Asia/Kolkata')::date THEN 'ENDED' ELSE status END WHERE id = $1`,
        [prev.id, closeOn],
      );
  }
  await tx.query(
    `UPDATE catalogue.price_list SET status = 'PUBLISHED', effective_from = $2, published_by = $3, published_at = now(), version = version + 1 WHERE id = $1`,
    [id, effectiveFrom, tx.ctx.actorId],
  );
  await audit(tx, 'catalogue.price_list.publish', 'catalogue.price_list', id, { code: cur.code, revision: cur.revision, effectiveFrom });
  await emit(tx, 'catalogue.price_list', id, 'PriceListPublished', { priceListId: id, code: cur.code, revision: cur.revision, effectiveFrom });
  return loadList(tx, id);
}
export async function endPriceList(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<PriceListView> {
  const { effectiveTo } = parseEndList(body);
  const cur = await loadList(tx, id, true);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status !== 'PUBLISHED') throw new DomainError('INVALID_TRANSITION', 'only a published price list can be ended');
  const today = await businessToday(tx);
  if (effectiveTo < today || effectiveTo < cur.effectiveFrom!) throw fieldError('effectiveTo', 'cannot be in the past or before the list started');
  if (cur.effectiveTo !== null && effectiveTo > cur.effectiveTo)
    throw fieldError('effectiveTo', 'a list can be shortened, not extended; publish a new revision');
  await tx.query(`UPDATE catalogue.price_list SET effective_to = $2, status = 'ENDED', version = version + 1 WHERE id = $1`, [id, effectiveTo]);
  await audit(tx, 'catalogue.price_list.end', 'catalogue.price_list', id, { code: cur.code, effectiveTo });
  await emit(tx, 'catalogue.price_list', id, 'PriceListPublished', { priceListId: id, code: cur.code, revision: cur.revision, endedOn: effectiveTo });
  return loadList(tx, id);
}
/** A new DRAFT revision of the same code, starting as a copy of the latest revision (lines and assignments). Rolling back = revise an old revision and publish. */
export async function revisePriceList(tx: Tx, id: string): Promise<PriceListView> {
  await lockCatalogue(tx, 'pricelist');
  const src = await loadList(tx, id);
  if (src.status === 'DRAFT') throw new DomainError('INVALID_TRANSITION', 'a draft is already editable');
  const open = await tx.query(`SELECT 1 FROM catalogue.price_list WHERE code = $1 AND status = 'DRAFT'`, [src.code]);
  if (open.rowCount) throw new DomainError('INVALID_STATE', 'this price list already has a draft revision; finish or delete it first');
  const rev = Number((await tx.query<{ n: number }>(`SELECT max(revision) + 1 AS n FROM catalogue.price_list WHERE code = $1`, [src.code])).rows[0]!.n);
  const nid = uuidv7();
  await tx.query(
    `INSERT INTO catalogue.price_list (tenant_id, id, code, revision, name, kind, notes, created_by) SELECT tenant_id, $2, code, $3, name, kind, notes, $4 FROM catalogue.price_list WHERE id = $1`,
    [id, nid, rev, tx.ctx.actorId],
  );
  await tx.query(
    `INSERT INTO catalogue.price_list_item (tenant_id, list_id, sku_id, price, adjust_pct) SELECT tenant_id, $2, sku_id, price, adjust_pct FROM catalogue.price_list_item WHERE list_id = $1`,
    [id, nid],
  );
  await tx.query(
    `INSERT INTO catalogue.price_list_assignment (tenant_id, list_id, scope, ref_id) SELECT tenant_id, $2, scope, ref_id FROM catalogue.price_list_assignment WHERE list_id = $1`,
    [id, nid],
  );
  await audit(tx, 'catalogue.price_list.revise', 'catalogue.price_list', nid, { code: src.code, revision: rev, from: id });
  return loadList(tx, nid);
}

/** The MRP a typed sale price must not exceed: the MRP in force on the date for an MRP-controlled product, else null (no ceiling, or no price row yet). */
export async function mrpCeiling(tx: Tx, skuId: string, onDate: string): Promise<string | null> {
  const c = await tx.query<{ mrp_controlled: boolean }>(`SELECT mrp_controlled FROM catalogue.sku WHERE id = $1`, [skuId]);
  if (!c.rows[0]?.mrp_controlled) return null;
  return (await priceOn(tx, skuId, onDate))?.mrp ?? null;
}

// ---- resolution (PriceFor) ---------------------------------------------------------------------------------------------------------------
export interface ResolvedPrice {
  skuId: string;
  onDate: string;
  price: string;
  mrp: string | null;
  source: 'CUSTOMER_LIST' | 'CATEGORY_LIST' | 'TIER_BREAK' | 'BRANCH_PRICE' | 'SUBSIDY_FIXED' | 'DEFAULT';
  priceListId: string | null;
  priceListCode: string | null;
  priceListRevision: number | null;
  cappedAtMrp: boolean;
  /** UC-064: a subsidized product sells at its fixed MRP only: no override and no discount. */
  locked: boolean;
}
/**
 * PriceFor(sku, customer, date): the price a sale line uses, plus WHICH list and revision produced it so the sale can store them (D2901 §3). `customerId` and
 * `customerCategoryId` are opaque ids until the customer master (M08) exists.
 */
export async function priceFor(
  tx: Tx,
  p: { skuId: string; onDate?: string; customerId?: string; customerCategoryId?: string; qty?: string; branchId?: string },
): Promise<ResolvedPrice> {
  const onDate = p.onDate ?? (await businessToday(tx));
  const sku = await tx.query<{ mrp_controlled: boolean; is_subsidized: boolean }>(`SELECT mrp_controlled, is_subsidized FROM catalogue.sku WHERE id = $1`, [
    p.skuId,
  ]);
  if (!sku.rows[0]) throw notFound('product');
  const base = await priceOn(tx, p.skuId, onDate);
  if (!base) throw new DomainError('PRICE_NOT_FOUND', 'this product has no price in force on that date', { skuId: p.skuId });
  if (sku.rows[0].is_subsidized) {
    if (!base.mrp) throw new DomainError('PRICE_NOT_FOUND', 'a subsidized product needs its fixed MRP', { skuId: p.skuId });
    return {
      skuId: p.skuId,
      onDate,
      price: base.mrp,
      mrp: base.mrp,
      source: 'SUBSIDY_FIXED',
      priceListId: null,
      priceListCode: null,
      priceListRevision: null,
      cappedAtMrp: false,
      locked: true,
    };
  }
  const find = async (scope: 'CUSTOMER' | 'CUSTOMER_CATEGORY', ref: string) =>
    (
      await tx.query<{ id: string; code: string; revision: number; price: string | null; adjust_pct: string | null }>(
        `SELECT l.id, l.code, l.revision, i.price::text, i.adjust_pct::text FROM catalogue.price_list l
           JOIN catalogue.price_list_assignment a ON a.tenant_id = l.tenant_id AND a.list_id = l.id AND a.scope = $1 AND a.ref_id = $2
           JOIN catalogue.price_list_item i ON i.tenant_id = l.tenant_id AND i.list_id = l.id AND i.sku_id = $3
          WHERE l.status <> 'DRAFT' AND l.effective_from <= $4::date AND (l.effective_to IS NULL OR l.effective_to >= $4::date)
          ORDER BY l.effective_from DESC, l.published_at DESC, l.code ASC LIMIT 1`,
        [scope, ref, p.skuId, onDate],
      )
    ).rows[0];
  let hit: Awaited<ReturnType<typeof find>>;
  let source: ResolvedPrice['source'] = 'DEFAULT';
  let tierBreak: Awaited<ReturnType<typeof breakFor>> = null;
  if (p.customerId && (hit = await find('CUSTOMER', p.customerId))) source = 'CUSTOMER_LIST';
  else if (p.qty !== undefined && (tierBreak = await breakFor(tx, { skuId: p.skuId, qty: p.qty, onDate, categoryId: p.customerCategoryId }))) {
    hit = undefined; // UC-289: the quantity break beats the category list; a negotiated customer list beats both
    source = 'TIER_BREAK';
  } else if (p.customerCategoryId && (hit = await find('CUSTOMER_CATEGORY', p.customerCategoryId))) source = 'CATEGORY_LIST';
  else hit = undefined;
  // UC-058: a branch price replaces the product's normal selling price when no customer / category / tier price applies
  const branchPrice = !hit && !tierBreak && p.branchId ? await branchPriceOn(tx, p.skuId, p.branchId, onDate) : null;
  if (branchPrice !== null) source = 'BRANCH_PRICE';
  let price = hit
    ? (hit.price ?? applyAdjustment(base.selling, hit.adjust_pct!))
    : tierBreak
      ? (tierBreak.price ?? applyAdjustment(base.selling, tierBreak.adjustPct!))
      : (branchPrice ?? base.selling);
  let capped = false;
  if ((hit || tierBreak || branchPrice !== null) && sku.rows[0].mrp_controlled && base.mrp && cmp(dec(price), dec(base.mrp)) > 0) {
    price = base.mrp;
    capped = true;
  }
  return {
    skuId: p.skuId,
    onDate,
    price,
    mrp: base.mrp,
    source,
    priceListId: hit?.id ?? null,
    priceListCode: hit?.code ?? null,
    priceListRevision: hit?.revision ?? null,
    cappedAtMrp: capped,
    locked: false,
  };
}
