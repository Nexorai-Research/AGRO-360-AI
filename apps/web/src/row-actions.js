// Which buttons of a table row stay in view and which go behind "More". Pure.

/**
 * `items` in the order the screen gives them: { disabled?, danger? }. A row with up to `most` buttons is left as it is. A longer one shows the first
 * `keep` that can be pressed and do not destroy anything; the rest are folded, in their own order.
 */
export function splitActions(items, { keep = 2, most = 3 } = {}) {
  if (items.length <= most) return { shown: items, folded: [] };
  let shown = items.filter((x) => !x.disabled && !x.danger).slice(0, keep);
  if (!shown.length) shown = items.slice(0, 1);
  return { shown, folded: items.filter((x) => !shown.includes(x)) };
}
