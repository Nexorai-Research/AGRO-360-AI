// A row of tabs that is wider than the screen: it stays on one line, scrolls sideways, shows ‹ › buttons when there is more to either side, and keeps the
// chosen tab in view. The tabs themselves are not moved or changed, so every screen's own tab code works as before.

/** Which arrows a scrolled row needs. Pure. */
export function edgeState({ scrollLeft, clientWidth, scrollWidth }) {
  const slack = 2;
  return { left: scrollLeft > slack, right: scrollLeft + clientWidth < scrollWidth - slack };
}

const ACTIVE = '.tab.on, .btn.primary, [aria-selected="true"], [aria-current="page"]';

function enhance(bar) {
  if (bar.dataset.scrollReady) return;
  bar.dataset.scrollReady = '1';
  bar.classList.add('tabs-scroll');
  const doc = bar.ownerDocument;
  const arrow = (dir) => {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = `tabs-arrow tabs-arrow-${dir}`;
    b.setAttribute('aria-label', dir === 'left' ? 'Show earlier tabs' : 'Show more tabs');
    b.textContent = dir === 'left' ? '‹' : '›';
    b.hidden = true;
    b.addEventListener('click', () => bar.scrollBy({ left: (dir === 'left' ? -1 : 1) * Math.max(160, bar.clientWidth * 0.7), behavior: 'smooth' }));
    return b;
  };
  const left = arrow('left');
  const right = arrow('right');
  // the arrows sit beside the row, not inside it, so a screen that looks for its tabs with ".tabs button" never finds them
  let holder = bar.parentElement;
  if (holder?.classList.contains('tabs-holder')) {
    for (const old of holder.querySelectorAll(':scope > .tabs-arrow')) old.remove(); // a screen redrew its tab row in place
  } else {
    holder = doc.createElement('div');
    holder.className = 'tabs-holder';
    bar.before(holder);
  }
  holder.append(left, bar, right);
  const sync = () => {
    const s = edgeState(bar);
    left.hidden = !s.left;
    right.hidden = !s.right;
  };
  const showActive = () => {
    const on = bar.querySelector(ACTIVE);
    if (!on) return;
    const a = on.getBoundingClientRect();
    const b = bar.getBoundingClientRect();
    if (a.left < b.left || a.right > b.right) bar.scrollLeft += a.left - b.left - (b.width - a.width) / 2;
  };
  bar.addEventListener('scroll', sync, { passive: true });
  new MutationObserver(() => (showActive(), sync())).observe(bar, { subtree: true, attributes: true, attributeFilter: ['class', 'aria-selected'] });
  new ResizeObserver(sync).observe(bar);
  showActive();
  sync();
}

/** Watches `root` and fits every tab row drawn under it. */
export function watchTabRows(root) {
  const scan = () => {
    for (const bar of root.querySelectorAll('.tabs')) if (!bar.closest('dialog') && bar.isConnected) enhance(bar);
  };
  scan();
  const mo = new MutationObserver(scan);
  mo.observe(root, { childList: true, subtree: true });
  return () => mo.disconnect();
}
