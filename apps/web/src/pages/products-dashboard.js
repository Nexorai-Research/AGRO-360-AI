// The Dashboard tab of Products: how many are on sale, what is missing on them (HSN, price, reorder level) and how the catalogue is made up.
import { api } from '../api.js';
import { h } from '../ui.js';
import { attempt, bars, card, dashboard, failed, tile, todo } from './dashboard-kit.js';
import { productModel } from '../area-models.js';

const PAGE = 200; // the most the API gives in one answer
const MOST = 2000;

/** Reads the product list page by page, up to MOST products. */
async function allProducts() {
  const items = [];
  let total;
  do {
    const r = await api('GET', `/products?limit=${PAGE}&offset=${items.length}`);
    total = r.total;
    items.push(...r.items);
    if (!r.items.length) break;
  } while (items.length < Math.min(total, MOST));
  return { items, total };
}

export async function productsDashboard(ctx, go) {
  const [all, drafts, noTax] = await Promise.all([
    allProducts(),
    attempt(true, () => api('GET', '/price-lists?status=DRAFT')),
    // the same list as Tax mapping, so the card and the list always give one number (AUX-131)
    attempt(true, () => api('GET', '/products/missing-hsn')),
  ]);
  const m = productModel(all.items);
  const partial = all.items.length < all.total;
  const toList = () => go('products');
  // opens the list with only what the figure counted: `gap` is a key of PRODUCT_GAPS, `status` a value of the list's status filter
  const toListOf = (filter) => () => go('products', filter);
  const unpricedList = toListOf({ gap: 'noPrice' });
  const toDrafts = () => go('prices', { priceStatus: 'DRAFT' });

  const tiles = [
    tile({
      tone: 'blue',
      icon: 'package',
      label: 'Active products',
      value: String(m.active),
      note: partial ? `Counted from the first ${all.items.length} of ${all.total}` : `${m.inactive} inactive`,
      open: toListOf({ status: 'ACTIVE' }),
    }),
    tile({
      tone: (noTax?.data?.total ?? m.missingHsn) ? 'red' : 'green',
      icon: 'file',
      label: 'No tax set up',
      value: String(noTax?.data?.total ?? m.missingHsn),
      note: 'A bill cannot work out their tax',
      open: () => go('tax'),
    }),
    tile({
      tone: m.noPrice ? 'orange' : 'green',
      icon: 'rupee',
      label: 'Without selling price',
      value: String(m.noPrice),
      note: 'Sellable products with no price',
      open: unpricedList,
    }),
    tile({
      tone: 'purple',
      icon: 'ban',
      label: 'Banned or blocked',
      value: String(m.blocked),
      note: 'Cannot be sold',
      open: toListOf({ gap: 'blocked' }),
    }),
  ];

  const category = card(
    'Products by category',
    'Active products',
    bars(
      m.byCategory.map((r) => ({ ...r, shown: String(r.total) })),
      { empty: 'No active product.', open: () => go('categories') },
    ),
    { open: () => go('categories') },
  );
  const type = card(
    'Regulated products',
    'Active products by type',
    bars(
      m.byType.map((r) => ({ ...r, shown: String(r.total) })),
      { empty: 'No active product.', open: toList },
    ),
  );
  const work = card(
    'To complete',
    null,
    todo([
      { icon: 'file', tone: 'red', label: 'Products with no tax set up', count: noTax?.data?.total ?? m.missingHsn, open: () => go('tax') },
      { icon: 'rupee', tone: 'orange', label: 'Products without a selling price', count: m.noPrice, open: unpricedList },
      { icon: 'alert', tone: 'blue', label: 'Products without a reorder level', count: m.noReorderLevel, open: toListOf({ gap: 'noReorderLevel' }) },
      { icon: 'clipboard', tone: 'purple', label: 'Price lists still in draft', count: drafts.data?.items.length, open: toDrafts },
    ]),
  );
  const unpriced = m.unpriced.length
    ? card(
        'Give these a price',
        'The first few without one',
        h(
          'ul',
          { class: 'pd-todo' },
          m.unpriced.map((p) => h('li', {}, h('button', { type: 'button', onClick: unpricedList }, h('span', { class: 'lbl' }, `${p.code} · ${p.name}`)))),
        ),
      )
    : null;
  const draftError = drafts.error ? card('Price lists', null, failed(drafts)) : null;

  return dashboard(tiles, [work, category], [type, unpriced, draftError]);
}
