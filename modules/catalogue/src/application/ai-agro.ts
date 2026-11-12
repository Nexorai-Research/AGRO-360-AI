import type { Tx } from '#kernel';

// Read-only feed for M15 (UC-255): the products whose composition holds one of the given active ingredients, with the flags that decide whether the AI may list them. Names are compared without
// case, spaces or punctuation.
export interface AgroSkuFact {
  skuId: string;
  code: string;
  name: string;
  active: boolean;
  banned: boolean;
  saleBlocked: boolean;
  /** Names of all active ingredients of the product (not only the matching ones). */
  ingredients: string[];
}
export async function skusWithIngredients(tx: Tx, normalisedNames: readonly string[]): Promise<AgroSkuFact[]> {
  if (normalisedNames.length === 0) return [];
  const r = await tx.query<{ id: string; code: string; name: string; active: boolean; banned: boolean; sale_blocked: boolean; ingredients: string[] }>(
    `SELECT s.id::text, s.code, s.name, (s.status = 'ACTIVE') AS active, (s.banned OR bool_or(i.banned)) AS banned, s.sale_blocked, array_agg(DISTINCT i.name ORDER BY i.name) AS ingredients
       FROM catalogue.sku s JOIN catalogue.sku_composition c ON c.tenant_id = s.tenant_id AND c.sku_id = s.id JOIN catalogue.ingredient i ON i.tenant_id = c.tenant_id AND i.id = c.ingredient_id
      GROUP BY s.id, s.code, s.name, s.status, s.banned, s.sale_blocked
     HAVING bool_or(lower(regexp_replace(i.name, '[^A-Za-z0-9]', '', 'g')) = ANY($1::text[]))
      ORDER BY s.code LIMIT 200`,
    [[...normalisedNames]],
  );
  return r.rows.map((x) => ({
    skuId: x.id,
    code: x.code,
    name: x.name,
    active: x.active,
    banned: x.banned,
    saleBlocked: x.sale_blocked,
    ingredients: x.ingredients,
  }));
}
