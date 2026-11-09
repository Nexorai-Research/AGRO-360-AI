// M15 POS suggestions: products often bought together (co-purchase lift). Pure; the API layer supplies baskets (the product ids of each invoice).
export interface Suggestion {
  skuId: string;
  together: number;
  confidence: number;
  lift: number;
}
export function suggestWith(baskets: readonly (readonly string[])[], inCart: readonly string[], limit = 5, minTogether = 2): Suggestion[] {
  const cart = new Set(inCart);
  if (cart.size === 0 || baskets.length === 0) return [];
  const cartBaskets = baskets.filter((b) => b.some((s) => cart.has(s)));
  if (cartBaskets.length === 0) return [];
  const freq = new Map<string, number>();
  for (const b of baskets) for (const s of new Set(b)) freq.set(s, (freq.get(s) ?? 0) + 1);
  const together = new Map<string, number>();
  for (const b of cartBaskets) for (const s of new Set(b)) if (!cart.has(s)) together.set(s, (together.get(s) ?? 0) + 1);
  return [...together.entries()]
    .filter(([, n]) => n >= minTogether)
    .map(([skuId, n]) => ({
      skuId,
      together: n,
      confidence: Math.round((n / cartBaskets.length) * 1000) / 1000,
      lift: Math.round((n / cartBaskets.length / (freq.get(skuId)! / baskets.length)) * 1000) / 1000,
    }))
    .sort((a, b) => b.lift - a.lift || b.together - a.together || a.skuId.localeCompare(b.skuId))
    .slice(0, limit);
}
