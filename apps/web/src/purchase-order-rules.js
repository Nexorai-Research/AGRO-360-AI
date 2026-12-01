// What is wrong with the lines of a purchase order, in the words of the form, before the server is asked (its own words name API fields).
const typed = (l) => Boolean(l.skuId || l.qty || l.rate || l.discountPct);

/** '' when the lines can be sent. A line left completely empty is ignored; a half-filled one is reported, never silently dropped. */
export function orderLinesProblem(lines) {
  if (!lines.some(typed)) return 'Add at least one product: choose it in a line, then enter its quantity and rate.';
  const seen = new Set();
  for (const [i, l] of lines.entries()) {
    if (!typed(l)) continue;
    const at = `Line ${i + 1}`;
    if (!l.skuId) return `${at}: choose the product, or remove the line.`;
    if (!(Number(l.qty) > 0)) return `${at}: enter a quantity greater than 0.`;
    if (l.rate === '' || l.rate === undefined || !(Number(l.rate) >= 0)) return `${at}: enter the rate (0 or more).`;
    if (seen.has(l.skuId)) return `${at}: this product is already on another line. Put the whole quantity on one line.`;
    seen.add(l.skuId);
  }
  return '';
}
