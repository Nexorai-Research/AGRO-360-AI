// An empty list that only says "Nothing to show yet." also says how to add the first entry, using the screen's own create button (AUX-014).

const CREATE = /^(New|Add|Record|Open|Plan a|Take|Quarantine|Log|Report|Propose|Calculate|Import|Register|Set|Map)\b/;

/** The label of the create button to point at, from the labels of the buttons near an empty list (closest first); '' when there is none. Pure. */
export function createLabel(labels) {
  return labels.map((l) => String(l ?? '').trim()).find((l) => CREATE.test(l) && l.length <= 40) ?? '';
}

/** The sentence added after a short empty message. Pure. */
export const hintText = (label) => (label ? ` Press "${label}" to add the first one.` : '');

function enrich(p) {
  if (p.dataset.hinted) return;
  p.dataset.hinted = '1';
  const text = p.textContent.trim();
  if (text.length > 40 || /press|use |add |click/i.test(text)) return; // a message that already says what to do is left alone
  let node = p;
  const near = [];
  for (let level = 0; level < 4 && node && !near.length; level += 1) {
    node = node.parentElement;
    if (!node || node.tagName === 'MAIN') break;
    near.push(...[...node.querySelectorAll('button')].filter((b) => !b.disabled && b.offsetParent !== null).map((b) => b.textContent));
  }
  const label = createLabel(near);
  if (label) p.append(document.createTextNode(hintText(label)));
}

/** Watches `root` and adds the hint to every short empty message drawn under it. */
export function watchEmptyLists(root) {
  const scan = () => {
    for (const p of root.querySelectorAll('main p.empty:not([data-hinted])')) enrich(p);
  };
  scan();
  const mo = new MutationObserver(scan);
  mo.observe(root, { childList: true, subtree: true });
  return () => mo.disconnect();
}
