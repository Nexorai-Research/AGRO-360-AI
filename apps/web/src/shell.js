// Shell pieces shared by every screen: grouped navigation, breadcrumbs, command palette (Ctrl/Cmd+K) and the Access Denied state.
// Like the rest of the web app this only shapes the screen - the API authorises every call itself.
import { h } from './ui.js';
import { t } from './i18n.js';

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
  home: '\u{1F3E0}',
  account: '\u{1F464}',
  users: '\u{1F465}',
  roles: '\u{1F6E1}\uFE0F',
  security: '\u{1F512}',
  'audit-log': '\u{1F4DC}',
  documents: '\u{1F4C4}',
  products: '\u{1F4E6}',
  inventory: '\u{1F3ED}',
  purchase: '\u{1F6D2}',
  sales: '\u{1F9FE}',
  customers: '\u{1F9D1}\u200D\u{1F33E}',
  collections: '\u{1F4B0}',
  complaints: '\u{1F4E3}',
  territories: '\u{1F5FA}\uFE0F',
  'customer-tools': '\u{1F9F0}',
  engagement: '\u{1F91D}',
  'import-history': '\u{1F4E5}',
  settings: '\u2699\uFE0F',
  configuration: '\u{1F39B}\uFE0F',
  franchises: '\u{1F3EA}',
  plans: '\u{1F4CB}',
  audit: '\u{1F4DC}',
};

/** Sidebar links under group labels. `current` is the active route. */
export function renderNav(nav, routes, current) {
  nav.replaceChildren(
    ...groupRoutes(routes).flatMap((g) => [
      h('p', { class: 'nav-group' }, t(g.name)),
      ...g.items.map((x) =>
        h(
          'a',
          { href: `#/${x.path}`, title: t(x.label), 'aria-current': current && x.path === current.path ? 'page' : null },
          h('span', { class: 'nav-ico', 'aria-hidden': 'true' }, x.icon ?? ICONS[x.path] ?? t(x.label).charAt(0)),
          h('span', { class: 'nav-label' }, t(x.label)),
        ),
      ),
    ]),
  );
}

/** Breadcrumbs: Home > group > page. */
export function breadcrumbs(route, home) {
  const parts = [];
  if (home && route.path !== home.path) parts.push(h('a', { href: `#/${home.path}` }, t(home.label)));
  if (route.group && route.group !== 'General') parts.push(h('span', {}, t(route.group)));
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
        : [h('li', { class: 'muted' }, 'No matching screen')]),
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

/** Header tools: clock (in the user's own timezone), language, fullscreen, theme. */
export function headerTools({ timezone, languages, lang, onLang, onTheme }) {
  const clock = h('span', { class: 'clock', 'aria-hidden': 'true' });
  const tick = () => {
    const fmt = { hour: '2-digit', minute: '2-digit' };
    try {
      clock.textContent = new Date().toLocaleTimeString([], { ...fmt, timeZone: timezone || undefined });
    } catch {
      clock.textContent = new Date().toLocaleTimeString([], fmt); // unknown timezone name
    }
  };
  tick();
  setInterval(tick, 30_000);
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
    '\u26F6',
  );
  const theme = h(
    'button',
    {
      type: 'button',
      class: 'btn small icon',
      'aria-label': 'Switch light and dark theme',
      onClick: () => onTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark'),
    },
    '\u25D1',
  );
  return h('div', { class: 'tools' }, clock, sel, full, theme);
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
