// One line of tools above a list: the list's own search, filters, Columns and Download CSV sit in the page's toolbar that stands right above it, instead of on a
// second line. The same elements are moved, so they work as before; the stylesheet decides their order. A list with no toolbar above keeps its own line.

/** A box of page controls: a toolbar, a row made only of buttons, or a line made here earlier. */
const isHost = (el) =>
  el.classList.contains('toolbar') ||
  el.classList.contains('tool-line') ||
  (el.classList.contains('actions') && el.children.length > 0 && [...el.children].every((c) => ['BUTTON', 'A', 'DETAILS'].includes(c.tagName)));
/** A button standing by itself, such as "New customer" above its list. */
const isLoneButton = (el) => el.tagName === 'BUTTON' && el.classList.contains('btn');
/** Things that may stand between the controls and their list without separating them: a line of help, or an empty holder. */
const skippable = (el) => !isHost(el) && !isLoneButton(el) && (el.tagName === 'P' || (!el.children.length && !(el.textContent ?? '').trim()));
/** A list inside one of these belongs to it, not to a toolbar outside. */
const encloses = (el) =>
  el.tagName === 'SECTION' || el.tagName === 'DIALOG' || el.tagName === 'MAIN' || el.classList.contains('card') || el.classList.contains('drill-card');

/** The page controls (a toolbar, a row of buttons or a lone button) directly above a list block, looking through the boxes around it; else null. */
export function toolbarAbove(block) {
  let node = block;
  for (let level = 0; level < 4 && node; level += 1) {
    let before = node.previousElementSibling;
    while (before && skippable(before)) before = before.previousElementSibling;
    if (before) return isHost(before) || isLoneButton(before) ? before : null;
    node = node.parentElement;
    if (!node || encloses(node)) return null;
  }
  return null;
}

/** Moves each list's tools up into the page controls above it, and takes away the ones whose list has been redrawn. `moved` remembers where they came from. */
export function mergeToolbars(root, moved, makeLine = () => document.createElement('div')) {
  for (const [tools, { home, bar }] of moved) {
    if (home.isConnected && tools.isConnected) continue;
    if (!home.isConnected)
      tools.remove(); // the list was drawn again (with tools of its own) or the screen changed
    else {
      for (const b of tools.querySelectorAll?.('[data-twin-hidden]') ?? []) {
        b.hidden = false;
        delete b.dataset.twinHidden;
      }
      home.prepend(tools); // the controls were drawn again: back home, and up again below
    }
    bar.classList.remove('has-table-tools');
    moved.delete(tools);
  }
  for (const tools of root.querySelectorAll('.table-block > .table-tools')) {
    const home = tools.parentElement;
    let bar = toolbarAbove(home);
    // one list to a line of controls: a second list below keeps its own line
    if (!bar || [...bar.children].some((c) => c.classList.contains('table-tools'))) continue;
    if (isLoneButton(bar)) {
      // give the button a line to share
      const line = makeLine();
      line.classList.add('tool-line');
      bar.before(line);
      line.append(bar);
      bar = line;
    }
    bar.classList.add('tool-line');
    bar.classList.add('has-table-tools');
    bar.append(tools);
    hideTwinButtons(bar, tools);
    moved.set(tools, { home, bar });
  }
}

/** The page's own toolbar already has a button with the same words (its own "Download CSV"): the list's twin is hidden, so one line never shows two. */
export function hideTwinButtons(bar, tools) {
  if (typeof bar.querySelectorAll !== 'function') return;
  const own = new Set([...bar.querySelectorAll('button')].filter((b) => !tools.contains(b)).map((b) => b.textContent.trim().toLowerCase()));
  // the page already searches the server: the list's own "Search in this list" box would be a second, different search (AUX-013)
  const ownSearch = [...bar.querySelectorAll('input[type="search"]')].some((i) => !tools.contains(i));
  if (ownSearch)
    for (const i of tools.querySelectorAll(':scope > input.table-search')) {
      i.hidden = true;
      i.dataset.twinHidden = '1';
    }
  for (const b of tools.querySelectorAll(':scope > button')) {
    if (own.has(b.textContent.trim().toLowerCase())) {
      b.hidden = true;
      b.dataset.twinHidden = '1';
    }
  }
}

/** Whether things at these heights (their middles) sit on more than one line. */
export const onSeveralLines = (middles) => middles.length > 1 && Math.max(...middles) - Math.min(...middles) > 20;

/** Columns, Download CSV and the page's own buttons stay together: where a full line would part them, all of them go down to the right end of the next. */
function keepRightGroupTogether(root) {
  for (const line of root.querySelectorAll('.tool-line.has-table-tools')) {
    line.classList.remove('split');
    const group = line.querySelectorAll(
      ':scope > .table-tools > .col-picker, :scope > .table-tools > button, :scope > button, :scope > a.btn, :scope > .row-actions, :scope > details',
    );
    const middles = [...group].filter((el) => el.getClientRects().length).map((el) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2);
    if (onSeveralLines(middles)) line.classList.add('split');
  }
}

/** Keeps the merge up to date while screens draw. Returns a function that stops it. */
export function watchToolbars(root) {
  const moved = new Map();
  const run = () => {
    mergeToolbars(root, moved);
    keepRightGroupTogether(root);
  };
  const watcher = new MutationObserver(run);
  watcher.observe(root, { childList: true, subtree: true });
  const onResize = () => keepRightGroupTogether(root);
  window.addEventListener('resize', onResize);
  run();
  return () => {
    watcher.disconnect();
    window.removeEventListener('resize', onResize);
  };
}
