// Shell pieces shared by every screen: grouped navigation, breadcrumbs, command palette (Ctrl/Cmd+K) and the Access Denied state.
// Like the rest of the web app this only shapes the screen - the API authorises every call itself.
import { h, onPlatform } from './ui.js';
import { ico } from './icons.js';
import { dateLocales, t } from './i18n.js';
import { replaceable } from './replaceable.js';
import { menuOnSide } from './menu-place.js';

const COLLAPSE_KEY = 'agro360.sidebar';
export const sidebarCollapsed = () => {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === '1';
  } catch {
    return false; // blocked storage: the choice just lasts for this page
  }
};
export function setSidebarCollapsed(on) {
  try {
    localStorage.setItem(COLLAPSE_KEY, on ? '1' : '0');
  } catch {
    /* not remembered */
  }
  document.querySelector('.shell')?.classList.toggle('collapsed', on);
}

/** Routes in menu order, bucketed by `group` (first appearance decides the group order). */
export function groupRoutes(routes) {
  const groups = [];
  for (const r of routes) {
    let g = groups.find((x) => x.name === r.group);
    if (!g) groups.push((g = { name: r.group ?? 'General', items: [] }));
    g.items.push(r);
  }
  return groups;
}

// One distinct icon per screen (the first letter alone made six screens "C" and three "P"/"S")
const ICONS = {
  home: 'home',
  account: 'user',
  users: 'users',
  access: 'shield',
  roles: 'shield',
  security: 'lock',
  'audit-log': 'file',
  observability: 'activity',
  documents: 'file',
  integrations: 'shield',
  products: 'package',
  inventory: 'building',
  purchase: 'cart',
  sales: 'receipt',
  customers: 'sprout',
  collections: 'wallet',
  finance: 'clipboard',
  compliance: 'shield',
  hr: 'users',
  reports: 'clipboard',
  ai: 'sparkle',
  dashboard: 'home',
  complaints: 'message',
  territories: 'map',
  'customer-tools': 'wrench',
  engagement: 'heart',
  'import-history': 'download',
  settings: 'sliders',
  configuration: 'sliders',
  franchises: 'store',
  'franchise-access': 'shield',
  plans: 'clipboard',
  audit: 'file',
};

const GROUP_ICONS = {
  General: 'home',
  Administration: 'shield',
  Operations: 'package',
  Customers: 'sprout',
  Accounts: 'wallet',
  Reports: 'clipboard',
  Intelligence: 'sparkle',
  Setup: 'sliders',
  Platform: 'store',
};

/**
 * Top menu: a Home icon, then one button per group. Clicking a group opens a dropdown with its screens (a group with a single screen is a plain link).
 * Only one dropdown is open at a time; a click elsewhere, Esc or choosing a screen closes it. `current` is the active route.
 */
let menuListeners = null;
export function renderNav(nav, routes, current) {
  const closeAll = () => {
    for (const d of nav.querySelectorAll('.dd.open')) {
      d.classList.remove('open');
      d.querySelector('button')?.setAttribute('aria-expanded', 'false');
    }
  };
  // down the side a group stays open until its own button closes it; a narrow window shows the top menu, so it behaves as the top menu
  const asSide = () => !!nav.closest('.sidemenu') && matchMedia('(min-width: 901px)').matches;
  if (menuListeners) {
    document.removeEventListener('click', menuListeners.click);
    document.removeEventListener('keydown', menuListeners.key);
  }
  menuListeners = {
    click: (e) => !asSide() && !nav.contains(e.target) && closeAll(),
    key: (e) => e.key === 'Escape' && !asSide() && closeAll(),
  };
  document.addEventListener('click', menuListeners.click);
  document.addEventListener('keydown', menuListeners.key);

  const link = (x, extra = {}) =>
    h(
      'a',
      { href: `#/${x.path}`, title: t(x.label), 'aria-current': current && x.path === current.path ? 'page' : null, ...extra },
      h('span', { class: 'nav-ico', 'aria-hidden': 'true' }, ICONS[x.path] ? ico(ICONS[x.path]) : t(x.label).charAt(0)),
      h('span', { class: 'nav-label' }, t(x.label)),
    );
  const home = routes.find((r) => r.path === 'home');
  const rest = routes.filter((r) => r.path !== 'home');
  const items = [];
  if (home)
    items.push(
      h(
        'a',
        {
          class: 'nav-home',
          href: `#/${home.path}`,
          title: t(home.label),
          'aria-label': t(home.label),
          'aria-current': current?.path === 'home' ? 'page' : null,
        },
        ico('home'),
        h('span', { class: 'nav-home-text' }, t(home.label)),
      ),
    );
  for (const g of groupRoutes(rest)) {
    if (g.items.length === 1 || g.name === 'Platform') {
      items.push(...g.items.map((x) => link(x, { class: 'nav-top' })));
      continue;
    }
    const active = !!current && g.items.some((x) => x.path === current.path);
    const btn = h(
      'button',
      { type: 'button', class: 'nav-top', title: t(g.name), 'aria-haspopup': 'true', 'aria-expanded': 'false', 'aria-current': active ? 'true' : null },
      h('span', { class: 'nav-ico', 'aria-hidden': 'true' }, ico(GROUP_ICONS[g.name] ?? 'circle')),
      h('span', { class: 'nav-label' }, t(g.name)),
      h('span', { class: 'caret', 'aria-hidden': 'true' }, ico('chevron-down', 'ico caret-ico')),
    );
    const menu = h(
      'div',
      { class: 'dd-menu' },
      g.items.map((x) => link(x, { onClick: () => !asSide() && closeAll() })),
    );
    const dd = h('div', { class: 'dd' }, btn, menu);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (dd.dataset.hover === '1') {
        delete dd.dataset.hover; // the pointer already opened it by resting here: a click then keeps it open instead of closing it again
        return;
      }
      const wasOpen = dd.classList.contains('open');
      closeAll();
      if (!wasOpen) {
        dd.classList.add('open');
        btn.setAttribute('aria-expanded', 'true');
      }
    });
    // Hover menu: with a mouse the dropdown opens when the pointer rests on the group and closes shortly after it leaves (the delay lets the pointer cross the gap to the
    // list). Touch and pen keep the tap behaviour above, and the keyboard (Enter/Space, Esc) works as before; clicking still toggles it.
    let leaveTimer = 0;
    const openHover = () => {
      clearTimeout(leaveTimer);
      if (asSide() || dd.classList.contains('open')) return;
      closeAll();
      dd.classList.add('open');
      dd.dataset.hover = '1';
      btn.setAttribute('aria-expanded', 'true');
    };
    dd.addEventListener('pointerenter', (e) => e.pointerType === 'mouse' && openHover());
    dd.addEventListener('pointerleave', (e) => {
      if (e.pointerType !== 'mouse' || asSide()) return;
      clearTimeout(leaveTimer);
      leaveTimer = setTimeout(() => {
        delete dd.dataset.hover;
        dd.classList.remove('open');
        btn.setAttribute('aria-expanded', 'false');
      }, 220);
    });
    if (active && menuOnSide()) {
      dd.classList.add('open');
      btn.setAttribute('aria-expanded', 'true');
    }
    items.push(dd);
  }
  nav.replaceChildren(...items);
}

/** Breadcrumbs: Home > group > page. */
export function breadcrumbs(route, home) {
  const parts = [];
  if (home && route.path !== home.path) parts.push(h('a', { href: `#/${home.path}` }, t(home.label)));
  // a screen named like its menu group is written once: "Home / Customers", not "Customers / Customers"
  if (route.group && route.group !== 'General' && route.group !== route.label) parts.push(h('span', {}, t(route.group)));
  parts.push(h('span', { 'aria-current': 'page' }, t(route.label)));
  return h(
    'nav',
    { class: 'crumbs', 'aria-label': 'Breadcrumb' },
    parts.flatMap((p, i) => (i ? [h('span', { class: 'crumb-sep', 'aria-hidden': 'true' }, '/'), p] : [p])),
  );
}

/** Shown for an address that is not a screen at all (a mistyped or old link), instead of silently showing Home under the wrong URL. */
export function notFound(home) {
  return h(
    'div',
    { class: 'empty denied', role: 'alert' },
    h('strong', {}, t('Page not found')),
    h('p', {}, 'There is no screen at this address. Use the menu, or press Ctrl+K to search for a screen.'),
    home ? h('a', { class: 'btn primary', href: `#/${home.path}` }, t('Back to home')) : null,
  );
}

/** Empty state shown instead of a redirect when the user opens a screen their role does not include. */
export function accessDenied(route, home) {
  return h(
    'div',
    { class: 'empty denied', role: 'alert' },
    h('strong', {}, t('Access denied')),
    h('p', {}, `Your role does not include ${route ? `"${route.label}"` : 'this screen'}. Ask your administrator if you need it.`),
    home ? h('a', { class: 'btn primary', href: `#/${home.path}` }, t('Back to home')) : null,
  );
}

/** Command palette: type to filter the screens this user may open, Enter to go. Returns open(). */
let paletteKey = null;
export function commandPalette(routes, go) {
  document.querySelector('dialog.palette')?.remove();
  if (paletteKey) document.removeEventListener('keydown', paletteKey);
  const dlg = h('dialog', { class: 'modal palette', 'aria-label': 'Go to a screen' });
  const input = h('input', { type: 'search', placeholder: 'Go to a screen...', 'aria-label': 'Search screens', autocomplete: 'off' });
  const list = h('ul', { class: 'palette-list', role: 'listbox' });
  let shown = [];
  let at = 0;
  const paint = () => {
    const q = input.value.trim().toLowerCase();
    shown = routes.filter((r) => !q || `${r.label} ${t(r.label)} ${r.group ?? ''}`.toLowerCase().includes(q));
    at = Math.min(at, Math.max(shown.length - 1, 0));
    list.replaceChildren(
      ...(shown.length
        ? shown.map((r, i) =>
            h(
              'li',
              { role: 'option', 'aria-selected': String(i === at) },
              h('button', { type: 'button', onClick: () => pick(r) }, h('span', {}, t(r.label)), h('small', {}, t(r.group ?? 'General'))),
            ),
          )
        : [h('li', { class: 'muted' }, onPlatform() ? 'No screen has that name. This search finds screens only.' : 'No matching screen')]),
    );
  };
  const close = () => dlg.open && dlg.close();
  const pick = (r) => {
    close();
    go(r);
  };
  input.addEventListener('input', () => {
    at = 0;
    paint();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      at = (at + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % (shown.length || 1);
      paint();
    } else if (e.key === 'Enter' && shown[at]) {
      e.preventDefault();
      pick(shown[at]);
    }
  });
  dlg.addEventListener('click', (e) => e.target === dlg && close());
  dlg.addEventListener('cancel', close); // Esc closes the palette
  input.addEventListener('keydown', (e) => e.key === 'Escape' && (e.preventDefault(), close())); // a type=search box swallows the first Esc to clear itself
  dlg.append(input, list);
  document.body.append(dlg);
  const open = () => {
    if (dlg.open) return;
    input.value = '';
    at = 0;
    paint();
    dlg.showModal();
    input.focus();
  };
  paletteKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      open();
    }
  };
  document.addEventListener('keydown', paletteKey);
  return open;
}

/** Header tools: clock (in the user's own timezone), language, fullscreen, theme, GST calculator. */
export function headerTools({ timezone, languages, lang, onLang, onTheme, onCalculator, design = null }) {
  const clock = h('span', { class: 'clock', 'aria-hidden': 'true' });
  const tick = () => {
    const fmt = { hour: '2-digit', minute: '2-digit' };
    try {
      clock.textContent = new Date().toLocaleTimeString(dateLocales(), { ...fmt, timeZone: timezone || undefined });
    } catch {
      clock.textContent = new Date().toLocaleTimeString(dateLocales(), fmt); // unknown timezone name
    }
  };
  tick();
  replaceable('shell-clock', () => {
    const timer = setInterval(tick, 30_000);
    return () => clearInterval(timer);
  });
  const sel = h(
    'select',
    { 'aria-label': 'Language', class: 'tool-select', onChange: (e) => onLang(e.target.value) },
    languages.map(([v, l]) => h('option', { value: v, selected: v === lang || null }, l)),
  );
  const full = h(
    'button',
    {
      type: 'button',
      class: 'btn small icon',
      'aria-label': 'Toggle full screen',
      onClick: () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.()),
    },
    ico('maximize'),
  );
  const theme = h(
    'button',
    {
      type: 'button',
      class: 'btn small icon',
      'aria-label': 'Switch light and dark theme',
      onClick: () => onTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'),
    },
    ico('contrast'),
  );
  // the GST calculator opens as a pop-up in the middle of the screen; the button exists only for a person who holds tax.gst_calculator.use
  const calc = onCalculator
    ? h(
        'button',
        { type: 'button', class: 'btn small icon', 'aria-label': 'GST calculator', title: 'GST calculator', onClick: onCalculator },
        ico('calculator'),
      )
    : null;
  return h('div', { class: 'tools' }, clock, sel, full, theme, design, calc);
}

/** Signs the user out after `ms` without any keyboard, mouse or touch activity (the reference rule is 30 minutes). Checked against the clock, so a sleeping laptop cannot outlive it. */
let idleOn = false;
export function watchIdle(ms, onIdle) {
  if (idleOn) return; // the shell is rebuilt on a language change; one watcher is enough
  idleOn = true;
  let last = Date.now();
  const seen = () => {
    last = Date.now();
  };
  for (const ev of ['pointerdown', 'keydown', 'touchstart', 'scroll']) addEventListener(ev, seen, { passive: true });
  setInterval(() => {
    if (Date.now() - last >= ms) onIdle();
  }, 15_000);
}
