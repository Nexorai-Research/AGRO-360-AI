// The platform console's side menu can be made wider or narrower by its right edge (drag, arrow keys, or double-click). Narrowed far enough it shows the icons only.
// The chosen width is remembered in this browser. platform.css draws both states from --p-side and .side-mini on the shell.
import { h } from './ui.js';

const KEY = 'agro360.platform.sideWidth';
const MINI = 64; // just the icons
const USUAL = 248;
const MIN = 180; // the narrowest width that still carries the words
const STEP = 16;

/** Between the two states there is nothing: a width too small for words becomes the icon strip. `max` is where the longest menu name fits on one line. */
export const sideWidth = (px, max = Infinity) => (px < (MINI + MIN) / 2 ? MINI : Math.round(Math.min(max, Math.max(MIN, px))));

/** The width at which the longest name in the menu sits on one line - no wider. Measured, so it is right for every language; the layout is put back before it is drawn. */
function longestNameWidth(shell, navbar) {
  const before = shell.style.getPropertyValue('--p-side');
  const mini = shell.classList.contains('side-mini');
  shell.classList.remove('side-mini');
  shell.classList.add('side-measuring'); // names unwrapped and in the weight of the chosen one
  shell.style.setProperty('--p-side', '640px');
  const left = navbar.getBoundingClientRect().left;
  const text = document.createRange();
  let widest = 0;
  for (const label of navbar.querySelectorAll('.topnav .nav-label')) {
    text.selectNodeContents(label);
    const item = getComputedStyle(label.closest('a, button'));
    widest = Math.max(widest, text.getBoundingClientRect().right - left + parseFloat(item.paddingRight) + parseFloat(item.marginRight));
  }
  shell.classList.remove('side-measuring');
  shell.classList.toggle('side-mini', mini);
  shell.style.setProperty('--p-side', before);
  return widest ? Math.max(MIN, Math.ceil(widest) + 2) : Infinity; // no menu drawn yet: no limit to apply
}

const stored = () => {
  try {
    const n = Number(localStorage.getItem(KEY));
    return n ? sideWidth(n) : USUAL;
  } catch {
    return USUAL;
  }
};

export function mountSideResize(shell, navbar) {
  const handle = h('div', {
    class: 'side-resizer',
    role: 'separator',
    tabindex: 0,
    'aria-orientation': 'vertical',
    'aria-label': 'Menu width',
    'aria-valuemin': MINI,
    title: 'Drag to change the menu width',
  });
  let width = stored();
  let max = Infinity;
  /** Looked at afresh when the person starts to resize: the language, and so the longest name, may have changed. */
  const limit = () => {
    max = longestNameWidth(shell, navbar);
    if (Number.isFinite(max)) handle.setAttribute('aria-valuemax', String(max));
  };
  const apply = (px) => {
    width = sideWidth(px, max);
    shell.style.setProperty('--p-side', `${width}px`);
    shell.classList.toggle('side-mini', width === MINI);
    handle.setAttribute('aria-valuenow', String(width));
  };
  const keep = () => {
    try {
      localStorage.setItem(KEY, String(width));
    } catch {
      /* not remembered */
    }
  };
  const set = (px) => (apply(px), keep());

  handle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    limit();
    handle.setPointerCapture(e.pointerId);
    shell.classList.add('side-dragging');
  });
  handle.addEventListener('pointermove', (e) => {
    if (handle.hasPointerCapture(e.pointerId)) apply(e.clientX - shell.getBoundingClientRect().left);
  });
  handle.addEventListener('lostpointercapture', () => {
    shell.classList.remove('side-dragging');
    keep();
  });
  handle.addEventListener('dblclick', () => (limit(), set(width === MINI ? max : MINI)));
  handle.addEventListener('keydown', (e) => {
    limit();
    const next = {
      ArrowLeft: width <= MIN ? MINI : width - STEP,
      ArrowRight: width === MINI ? MIN : width + STEP,
      Home: MINI,
      End: max,
      Enter: width === MINI ? max : MINI,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    set(next);
  });

  // icons alone do not say where they lead: the name comes up as a tooltip (the menu is drawn again on every screen change, so it is set on the way in)
  const name = (e) => {
    const item = e.target.closest?.('a, button');
    const label = item?.querySelector('.nav-label, .nav-btn-text');
    if (!item || !label) return;
    if (shell.classList.contains('side-mini')) item.title = label.textContent.trim();
    else if (item.matches('a')) item.removeAttribute('title');
  };
  navbar.addEventListener('pointerover', name);
  navbar.addEventListener('focusin', name);

  shell.append(handle);
  apply(width);
  // once the menu is drawn, a width remembered from a longer language is brought back to what this one needs
  requestAnimationFrame(() => {
    if (!shell.classList.contains('sidemenu') || width === MINI) return;
    limit();
    apply(width);
  });
}
