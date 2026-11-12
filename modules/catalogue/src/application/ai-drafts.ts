import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { audit } from './common.ts';
import { createPriceList, getPriceList, revisePriceList, setAssignments, setPriceItems } from './pricing.ts';

// M15 ports (ADR 0018, UC-262, UC-263). The AI may only DRAFT in the catalogue: a price-list revision or a new list, in status DRAFT, never published and never assigned to anyone by itself
// (a price list with no assignment changes no sale). A person with pricing.manage reviews it, edits it and publishes it, as for any list. Idempotent: the same key gives the same draft.

export interface AiProductFacts {
  skuId: string;
  code: string;
  name: string;
  /** Shelf life recorded on the product master, in months; null = not recorded. */
  shelfLifeMonths: number | null;
  mrpControlled: boolean;
  isSubsidized: boolean;
}
/** Facts about products that the AI needs and the stock modules do not hold. Read-only. */
export async function aiProductFacts(tx: Tx, skuIds: readonly string[]): Promise<AiProductFacts[]> {
  if (skuIds.length === 0) return [];
  const r = await tx.query<{ id: string; code: string; name: string; shelf_life_months: number | null; mrp_controlled: boolean; is_subsidized: boolean }>(
    `SELECT id::text, code, name, shelf_life_months, mrp_controlled, is_subsidized FROM catalogue.sku WHERE id = ANY($1::uuid[])`,
    [skuIds],
  );
  return r.rows.map((x) => ({
    skuId: x.id,
    code: x.code,
    name: x.name,
    shelfLifeMonths: x.shelf_life_months,
    mrpControlled: x.mrp_controlled,
    isSubsidized: x.is_subsidized,
  }));
}

export interface AiPriceDraft {
  id: string;
  code: string;
  revision: number;
  status: string;
  /** True when this call made it; false when the same key had already made it. */
  created: boolean;
  /** How it was made: a DRAFT revision of an existing list, or a new list with one line. */
  how: 'REVISION' | 'NEW_LIST';
}
const tagOf = (key: string): string => `[AI:${key}]`;

/**
 * Drafts one price line. With `sourceListId` (the published list the current price comes from) a new DRAFT revision of that list is made and the product's line is set to the new price;
 * without it a new list with a single line is drafted (assigned to the customer category when one is given). Prices above the MRP are refused by the catalogue itself.
 */
export async function draftPriceChange(
  tx: Tx,
  p: {
    skuId: string;
    price: string;
    categoryId: string | null;
    sourceListId: string | null;
    kind: 'RETAIL' | 'SPECIAL';
    name: string;
    note: string;
    key: string;
  },
): Promise<AiPriceDraft> {
  const tag = tagOf(p.key);
  const done = await tx.query<{ id: string; code: string; revision: number; status: string; rev1: boolean }>(
    `SELECT id::text, code, revision, status, (revision = 1) AS rev1 FROM catalogue.price_list WHERE position($1 in coalesce(notes, '')) > 0 LIMIT 1`,
    [tag],
  );
  if (done.rows[0]) {
    const d = done.rows[0];
    return { id: d.id, code: d.code, revision: d.revision, status: d.status, created: false, how: p.sourceListId ? 'REVISION' : 'NEW_LIST' };
  }
  const note = `${tag} ${p.note}`.slice(0, 500);
  if (p.sourceListId) {
    const src = await getPriceList(tx, p.sourceListId);
    if (src.status === 'DRAFT') throw new DomainError('PRICE_LIST_IS_DRAFT', 'the price list this price comes from is itself a draft');
    const newest = await tx.query<{ revision: number; status: string }>(
      `SELECT revision, status FROM catalogue.price_list WHERE code = $1 ORDER BY revision DESC LIMIT 1`,
      [src.code],
    );
    const top = newest.rows[0];
    if (top && top.status === 'DRAFT') throw new DomainError('INVALID_STATE', 'this price list already has a draft revision; finish or delete it first');
    if (top && top.revision > src.revision)
      throw new DomainError('PRICE_LIST_STALE', 'a newer revision of this price list exists; ask for a fresh price proposal');
    const rev = await revisePriceList(tx, p.sourceListId);
    const full = await getPriceList(tx, rev.id);
    const items = full.items
      .filter((i) => i.skuId !== p.skuId)
      .map((i) => ({ skuId: i.skuId, price: i.price, adjustPct: i.adjustPct }))
      .concat([{ skuId: p.skuId, price: p.price, adjustPct: null }]);
    await setPriceItems(tx, rev.id, { items }, full.version);
    await tx.query(`UPDATE catalogue.price_list SET notes = $2 WHERE id = $1`, [rev.id, note]);
    await audit(tx, 'catalogue.price_list.ai_draft', 'catalogue.price_list', rev.id, { how: 'REVISION', skuId: p.skuId, price: p.price });
    return { id: rev.id, code: rev.code, revision: rev.revision, status: 'DRAFT', created: true, how: 'REVISION' };
  }
  const code = `AI-${p.key
    .replace(/[^A-Za-z0-9]/g, '')
    .slice(-12)
    .toUpperCase()}`;
  const list = await createPriceList(tx, { code, name: p.name.slice(0, 80), kind: p.kind, notes: note });
  const withItems = await setPriceItems(tx, list.id, { items: [{ skuId: p.skuId, price: p.price }] }, list.version);
  if (p.categoryId) await setAssignments(tx, list.id, { assignments: [{ scope: 'CUSTOMER_CATEGORY', refId: p.categoryId }] }, withItems.version);
  await audit(tx, 'catalogue.price_list.ai_draft', 'catalogue.price_list', list.id, { how: 'NEW_LIST', skuId: p.skuId, price: p.price });
  return { id: list.id, code: list.code, revision: list.revision, status: 'DRAFT', created: true, how: 'NEW_LIST' };
}
