import type { Tx } from '#kernel';

// Read-only feed for M15 package C1 (UC-381 data quality of prices): counts of active products without a price and with a selling price below the latest purchase price, plus a few
// product codes to look at first. Cost is compared inside the query; no cost or price leaves this function, so the caller needs no cost permission to see the COUNTS, but the API layer
// still asks for inventory.value.view before showing the source.
export interface PriceQualityCounts {
  activeProducts: number;
  withoutPrice: number;
  belowCost: number;
  examples: { withoutPrice: string[]; belowCost: string[] };
}
export async function priceQualityCounts(tx: Tx): Promise<PriceQualityCounts> {
  const r = await tx.query<{ code: string; has_price: boolean; below: boolean }>(
    `SELECT s.code,
            (p.selling_price IS NOT NULL) AS has_price,
            (p.selling_price IS NOT NULL AND p.purchase_price IS NOT NULL AND p.purchase_price > 0 AND p.selling_price < p.purchase_price) AS below
       FROM catalogue.sku s
       LEFT JOIN LATERAL (SELECT selling_price, purchase_price FROM catalogue.sku_price x
                           WHERE x.sku_id = s.id AND x.effective_from <= (now() AT TIME ZONE 'Asia/Kolkata')::date
                           ORDER BY x.effective_from DESC, x.created_at DESC LIMIT 1) p ON true
      WHERE s.active ORDER BY s.code`,
  );
  const noPrice = r.rows.filter((x) => !x.has_price);
  const below = r.rows.filter((x) => x.below);
  return {
    activeProducts: r.rows.length,
    withoutPrice: noPrice.length,
    belowCost: below.length,
    examples: { withoutPrice: noPrice.slice(0, 5).map((x) => x.code), belowCost: below.slice(0, 5).map((x) => x.code) },
  };
}
