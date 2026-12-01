// What the counter's product list says about each product, and what the chosen warehouse holds of it.

/** A product as the list shows it: price, and what the chosen warehouse holds. `stock` is null while it is not known. */
export const productChoiceText = ({ code, name, sellingPrice }, stock, money) =>
  [
    `${code} - ${name}`,
    Number(sellingPrice) > 0 ? money(sellingPrice) : null,
    stock === null ? null : stock > 0 ? `${stock.toLocaleString('en-IN')} in stock` : 'out of stock',
  ]
    .filter(Boolean)
    .join(' · ');

/** What each warehouse row of GET /inventory/stock adds up to per product. */
export const availableBySku = (rows) => rows.reduce((m, x) => m.set(x.skuId, (m.get(x.skuId) ?? 0) + Number(x.available ?? 0)), new Map());
