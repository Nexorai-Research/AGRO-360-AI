import type { Tx } from '#kernel';

// M15 read-only ports (UC-264 product search, UC-267 marketing message). Nothing is written. The caller (the API layer) checks product.view.

export interface SearchableProduct {
  id: string;
  code: string;
  name: string;
  localName: string | null;
  brand: string | null;
  category: string | null;
  crop: string | null;
  regulatedType: string;
}
/** The active products with the words a farmer may use for them. At most `limit` (the catalogue of one shop is a few thousand). */
export async function listSearchableProducts(tx: Tx, limit = 20000): Promise<SearchableProduct[]> {
  const r = await tx.query<{
    id: string;
    code: string;
    name: string;
    local_name: string | null;
    brand: string | null;
    category: string | null;
    crop: string | null;
    regulated_type: string;
  }>(
    `SELECT s.id::text, s.code, s.name, s.local_name, b.name AS brand, c.name AS category, s.crop, s.regulated_type
       FROM catalogue.sku s
       LEFT JOIN catalogue.brand b ON b.tenant_id = s.tenant_id AND b.id = s.brand_id
       LEFT JOIN catalogue.category c ON c.tenant_id = s.tenant_id AND c.id = s.category_id
      WHERE s.status = 'ACTIVE' AND NOT s.banned
      ORDER BY s.name, s.id LIMIT $1`,
    [limit],
  );
  return r.rows.map((x) => ({
    id: x.id,
    code: x.code,
    name: x.name,
    localName: x.local_name,
    brand: x.brand,
    category: x.category,
    crop: x.crop,
    regulatedType: x.regulated_type,
  }));
}

export interface MarketingProduct {
  id: string;
  name: string;
  regulatedType: string;
  sellable: boolean;
}
/** One product for a marketing text: its name and whether it may be promoted (active, not banned, not blocked from sale). Null = no such product. */
export async function marketingProduct(tx: Tx, skuId: string): Promise<MarketingProduct | null> {
  const r = await tx.query<{ id: string; name: string; regulated_type: string; ok: boolean }>(
    `SELECT id::text, name, regulated_type, (status = 'ACTIVE' AND NOT banned AND NOT sale_blocked AND sellable) AS ok FROM catalogue.sku WHERE id = $1`,
    [skuId],
  );
  const x = r.rows[0];
  return x ? { id: x.id, name: x.name, regulatedType: x.regulated_type, sellable: x.ok } : null;
}
