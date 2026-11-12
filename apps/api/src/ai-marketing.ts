// UC-267 marketing message text: reads the facts a template may use (the shop name from the branch, a catalogue product, its price-list price) and fills the template. The AI only DRAFTS; this
// text is stored as a message DRAFT through the existing campaign-message proposal, and a different person queues it in communications (consent, quiet hours and the weekly cap are checked there).
import { DomainError } from '#kernel';
import type { Tx } from '#kernel';
import { marketingProduct, priceFor } from '#catalogue';
import { getBranch } from '#org';
import { LANGUAGES, TEMPLATE_CODES, composeMessage } from '#ai';
import type { Composed, Lang, MarketingChannel, TemplateCode } from '#ai';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const bad = (field: string, message: string): DomainError =>
  new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });

export interface MarketingAsk {
  template: unknown;
  language: unknown;
  channel: MarketingChannel;
  branchId: string;
  branchScope: readonly string[];
  product?: unknown;
  shop?: unknown;
}
export interface MarketingFacts {
  composed: Composed;
  template: TemplateCode;
  language: Lang;
  shop: string;
  product: { id: string; name: string; regulatedType: string } | null;
  /** The price in force (from the price list), only when the template quotes it. */
  price: string | null;
  notes: string[];
}

export async function marketingFacts(tx: Tx, a: MarketingAsk): Promise<MarketingFacts> {
  const template = (a.template === undefined || a.template === null ? 'WIN_BACK' : a.template) as TemplateCode;
  if (!TEMPLATE_CODES.includes(template)) throw bad('template', `one of ${TEMPLATE_CODES.join(', ')}`);
  const language = (a.language === undefined || a.language === null ? 'en' : a.language) as Lang;
  if (!LANGUAGES.includes(language)) throw bad('language', 'one of en, hi, mr');
  const branch = await getBranch(tx, a.branchId, a.branchScope);
  const shop = typeof a.shop === 'string' && a.shop.trim() ? a.shop.trim() : branch.name;
  let product: MarketingFacts['product'] = null;
  const notes: string[] = [];
  if (a.product !== undefined && a.product !== null && a.product !== '') {
    if (typeof a.product !== 'string' || !UUID.test(a.product)) throw bad('product', 'must be a product id');
    const p = await marketingProduct(tx, a.product);
    if (!p) throw new DomainError('NOT_FOUND', 'product not found');
    if (!p.sellable) throw bad('product', 'is not on sale (inactive, banned or blocked), so it cannot be advertised');
    product = { id: p.id, name: p.name, regulatedType: p.regulatedType };
    if (p.regulatedType === 'PESTICIDE' || p.regulatedType === 'FERTILIZER')
      notes.push('Regulated product: the text only says it is available. What it does is on the registered label in the shop, never in a message.');
  }
  let price: string | null = null;
  if (template === 'PRICE_LISTED') {
    if (!product) throw bad('product', 'a product is required to quote its price');
    try {
      price = Number((await priceFor(tx, { skuId: product.id, branchId: a.branchId })).price).toString();
    } catch (e) {
      if (e instanceof DomainError && e.code === 'PRICE_NOT_FOUND') throw bad('product', 'has no price in force in the price list, so no price can be quoted');
      throw e;
    }
  }
  let composed: Composed;
  try {
    composed = composeMessage({ template, language, channel: a.channel, shop, product: product?.name ?? null, price });
  } catch (e) {
    const f = e as { field?: string; fieldMessage?: string };
    if (f.field) throw bad(f.field, f.fieldMessage ?? 'is not valid');
    throw e;
  }
  notes.push(
    'This is a draft. Sending stays in communications: a different person queues it there, and consent, quiet hours and the weekly cap are checked per customer at that moment. No SMS or WhatsApp provider is connected yet, so nothing is delivered until one is.',
  );
  return { composed, template, language, shop, product, price, notes };
}
