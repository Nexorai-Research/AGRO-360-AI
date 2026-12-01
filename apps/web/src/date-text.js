// Dates written inside text (2026-11-08, "2026-04-01 to 2026-04-30", "exp 2028-11-08") shown in the user's date format. Pure.

// a bare calendar date: not part of a longer number, not followed by a time (a timestamp is formatted where it is drawn)
const ISO_DAY = /(?<![\d-])(\d{4})-(\d{2})-(\d{2})(?![\d:T-])/g;

/** `text` with every bare YYYY-MM-DD date passed through `format` (which receives the YYYY-MM-DD string). Text without a date is returned as it is. */
export function localizeDates(text, format) {
  const s = String(text ?? '');
  return s.includes('-')
    ? s.replace(ISO_DAY, (all, y, m, d) => (Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31 ? format(all) : all))
    : s;
}

/** Rewrites the dates in every text node under `root` (used on table cells), leaving inputs and code alone. */
export function localizeDatesIn(root, format) {
  if (!root?.ownerDocument) return;
  const walker = root.ownerDocument.createTreeWalker(root, 4 /* NodeFilter.SHOW_TEXT */);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (n.parentElement?.closest('input, textarea, select, code, pre')) continue;
    const next = localizeDates(n.nodeValue, format);
    if (next !== n.nodeValue) n.nodeValue = next;
  }
}
