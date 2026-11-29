// Which buttons of a table row stay in view and which go behind "More". Pure.

/**
 * `items` in the order the screen gives them: { disabled?, danger? }. Buttons that can be pressed and destroy nothing stay in view: all of them on a
 * row of up to `most` buttons, the first `keep` on a longer row. Destructive buttons (Delete, Deactivate) and buttons that cannot be pressed right now
 * always go behind More, so a red button never sits on every row. A row with nothing else to show keeps its first button in view.
 */
export function splitActions(items, { keep = 2, most = 3 } = {}) {
  const usable = items.filter((x) => !x.disabled && !x.danger);
  let shown = usable.slice(0, items.length <= most ? most : keep);
  if (!shown.length) shown = items.slice(0, 1);
  return { shown, folded: items.filter((x) => !shown.includes(x)) };
}
