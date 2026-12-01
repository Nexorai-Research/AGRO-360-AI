// How wide the side menu is. The strip on its inner edge is dragged with a mouse or a finger, or moved with the arrow keys; a double click puts the usual width back.
// At its narrowest the menu is a rail of icons; at its widest it is just wide enough for its longest name, so no empty room is ever added.
// The width is remembered on this device. In a right-to-left language the menu is on the right, so the same movements are mirrored.
import { h } from './ui.js';
import { t } from './i18n.js';

const KEY = 'agro360.menuWidth';
/** icons: the rail. textFrom: the narrowest menu that still shows names; anything dragged below it becomes the rail. */
export const MENU_WIDTH = { icons: 76, textFrom: 150, usual: 248 };
const MOST = 1000; // a saved number past this is not a menu width
const STEP = 16; // pixels per arrow key

/** The widest the menu may be: the room its longest name needs, and never more than 40% of the window. Pure. */
export function widestMenu(longestName, windowWidth) {
  return Math.round(Math.max(MENU_WIDTH.textFrom, Math.min(longestName, windowWidth * 0.4)));
}

/** A dragged width made real: the icon rail, or a width with names that is no wider than `widest`. Pure. */
export function fitMenuWidth(width, widest) {
  if (width < MENU_WIDTH.textFrom) return MENU_WIDTH.icons;
  return Math.round(Math.min(width, widest));
}

export function savedMenuWidth(store = () => localStorage) {
  try {
    const w = Number(store().getItem(KEY));
    return w >= MENU_WIDTH.icons && w <= MOST ? w : MENU_WIDTH.usual;
  } catch {
    return MENU_WIDTH.usual; // blocked storage
  }
}

export function saveMenuWidth(width, store = () => localStorage) {
  try {
    store().setItem(KEY, String(width));
  } catch {
    /* not remembered */
  }
}

/** The room the longest name needs: the menu is laid out once at its natural width, every group open, and measured before anything is painted. */
function longestNameWidth(shell) {
  const bar = shell.querySelector('.navbar');
  if (!bar?.offsetParent) return Infinity; // not on screen: nothing to measure, so only the window limits it
  const rail = shell.classList.contains('menu-icons');
  shell.classList.remove('menu-icons');
  shell.classList.add('menu-measure');
  const width = Math.ceil(bar.getBoundingClientRect().width);
  shell.classList.remove('menu-measure');
  shell.classList.toggle('menu-icons', rail);
  return width;
}

/** The strip to drag. `shell` carries the width as --side-w, which the stylesheet's grid reads; `nav` is the list of names in the menu. */
export function menuResizer(shell, nav) {
  const strip = h('div', {
    class: 'nav-resize',
    role: 'separator',
    tabindex: '0',
    'aria-orientation': 'vertical',
    'aria-label': t('Menu width'),
    'aria-valuemin': MENU_WIDTH.icons,
    title: t('Drag to change the menu width. Double-click for the usual width.'),
  });
  let chosen = savedMenuWidth(); // what the person asked for
  let width = chosen; // what is shown: the same, as far as the names and the window allow
  const rtl = () => document.documentElement.dir === 'rtl';
  const widest = () => widestMenu(longestNameWidth(shell), innerWidth);
  const show = (asked) => {
    const most = widest();
    width = fitMenuWidth(asked, most);
    shell.classList.toggle('menu-icons', width === MENU_WIDTH.icons);
    shell.style.setProperty('--side-w', `${width}px`);
    strip.setAttribute('aria-valuenow', String(width));
    strip.setAttribute('aria-valuemax', String(most));
  };
  const set = (asked) => {
    show(asked);
    chosen = width;
  };
  show(chosen);
  // the menu is drawn after this strip, and again for each screen and language: fit it to the names it then has.
  // A narrower fit is not saved, so what was chosen comes back when there is room for it.
  // (the list itself is passed in: this strip is made before the menu is put into the shell)
  new MutationObserver(() => show(chosen)).observe(nav, { childList: true });

  let pointer = null;
  strip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault(); // no text gets selected while dragging
    pointer = e.pointerId;
    strip.setPointerCapture?.(pointer);
    shell.classList.add('menu-resizing');
  });
  strip.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointer) return;
    const box = shell.getBoundingClientRect();
    set(rtl() ? box.right - e.clientX : e.clientX - box.left);
  });
  const end = (e) => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    shell.classList.remove('menu-resizing');
    saveMenuWidth(chosen);
  };
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) strip.addEventListener(name, end);
  strip.addEventListener('dblclick', () => {
    set(MENU_WIDTH.usual);
    saveMenuWidth(chosen);
  });
  strip.addEventListener('keydown', (e) => {
    const wider = rtl() ? 'ArrowLeft' : 'ArrowRight';
    const narrower = rtl() ? 'ArrowRight' : 'ArrowLeft';
    const rail = width === MENU_WIDTH.icons;
    const to = {
      [wider]: rail ? MENU_WIDTH.textFrom : width + STEP,
      [narrower]: width - STEP,
      Home: MENU_WIDTH.icons,
      End: MOST,
    }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    set(to);
    saveMenuWidth(chosen);
  });
  return strip;
}
