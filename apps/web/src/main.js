// AGRO 360 AI web shell: sign-in, navigation and routing (hash based, no build step).
// Which menus appear depends on the token (platform operator vs franchise user) and the permissions the API reports for the user.
// This only shapes the screen; the API authorises every call itself.
import { api } from './api.js';
import { claims, init, login, logout, signedIn } from './auth.js';
import { clear, h, setDatePrefs, toast } from './ui.js';
import { LANGS, getLang, setLang, storedLang, t } from './i18n.js';
import { accessDenied, breadcrumbs, notFound, commandPalette, headerTools, watchIdle, renderNav, setSidebarCollapsed, sidebarCollapsed } from './shell.js';
import { accountPage } from './pages/account.js';
import { auditPage, franchisesPage, plansPage } from './pages/platform.js';
import { inventoryPage } from './pages/inventory.js';
import { homePage } from './pages/home.js';
import { landing } from './pages/landing.js';
import { productsPage } from './pages/products.js';
import { purchasePage } from './pages/purchase.js';
import { salesPage } from './pages/sales.js';
import { rolesPage } from './pages/roles.js';
import { settingsPage } from './pages/settings.js';
import { securityPage } from './pages/security.js';
import { franchiseAuditPage } from './pages/audit.js';
import { documentsPage } from './pages/documents.js';
import { configurationPage } from './pages/configuration.js';
import { importHistoryPage } from './pages/import-history.js';
import { usersPage } from './pages/users.js';
import { customersPage } from './pages/customers.js';
import { complaintsPage, customerToolsPage, engagementPage, territoriesPage } from './pages/crm-admin.js';
import { collectionsPage } from './pages/collections.js';

const app = document.getElementById('app');

const TENANT_ROUTES = [
  { group: 'General', path: 'home', label: 'Home', page: (ctx) => homePage(ctx, ctx.who), need: null },
  { group: 'General', path: 'account', label: 'My account', page: accountPage, need: null },
  { group: 'Administration', path: 'users', label: 'Users', page: usersPage, need: 'identity.user.manage' },
  { group: 'Administration', path: 'roles', label: 'Roles & permissions', page: rolesPage, need: 'identity.role.manage' },
  { group: 'Administration', path: 'security', label: 'Security centre', page: securityPage, need: 'identity.security.manage' },
  { group: 'Administration', path: 'audit-log', label: 'Audit trail', page: franchiseAuditPage, need: 'identity.security.manage' },
  { group: 'Administration', path: 'documents', label: 'Documents', page: documentsPage, need: 'org.document.view' },
  { group: 'Operations', path: 'products', label: 'Products', page: productsPage, need: 'product.view' },
  { group: 'Operations', path: 'inventory', label: 'Inventory', page: inventoryPage, need: 'inventory.view' },
  { group: 'Operations', path: 'purchase', label: 'Purchases', page: purchasePage, need: 'purchase.view' },
  { group: 'Operations', path: 'sales', label: 'Sales', page: salesPage, need: 'sales.view' },
  { group: 'Customers', path: 'customers', label: 'Customers', page: customersPage, need: 'customer.view' },
  { group: 'Customers', path: 'collections', label: 'Collections', page: collectionsPage, need: null },
  { group: 'Customers', path: 'complaints', label: 'Complaints', page: complaintsPage, need: 'customer.view' },
  { group: 'Customers', path: 'territories', label: 'Villages & territories', page: territoriesPage, need: 'customer.view' },
  { group: 'Customers', path: 'customer-tools', label: 'Customer tools', page: customerToolsPage, need: 'customer.view' },
  { group: 'Customers', path: 'engagement', label: 'Engagement', page: engagementPage, need: 'customer.view' },
  { group: 'Operations', path: 'import-history', label: 'Import history', page: importHistoryPage, need: 'product.import' },
  { group: 'Setup', path: 'settings', label: 'Settings', page: settingsPage, need: 'org.config.view' },
  { group: 'Setup', path: 'configuration', label: 'Configuration', page: configurationPage, need: 'org.settings.manage' },
];
const PLATFORM_ROUTES = [
  { group: 'Platform', path: 'franchises', label: 'Franchises', page: franchisesPage, need: null },
  { group: 'Platform', path: 'plans', label: 'Plans', page: plansPage, need: null },
  { group: 'Platform', path: 'audit', label: 'Audit trail', page: auditPage, need: null },
];

const IDLE_MS = 30 * 60 * 1000;
const THEME_KEY = 'agro360.theme';
const THEMES = [
  ['light', 'Light'],
  ['dark', 'Dark'],
  ['system', 'Auto'],
];
const stored = () => {
  try {
    return localStorage.getItem(THEME_KEY);
  } catch {
    return null; // private window / blocked storage: the choice just lasts for this page
  }
};
/** Shows a theme. 'system' follows the operating system and keeps following it while the page is open. */
function paint(theme) {
  const t = theme === 'dark' || theme === 'light' ? theme : 'system';
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.themeChoice = t;
  for (const b of document.querySelectorAll('.theme-switch button')) b.setAttribute('aria-pressed', String(b.dataset.theme === t));
}
/** A user's choice: shown at once and remembered on this device. */
export function applyTheme(theme) {
  try {
    localStorage.setItem(THEME_KEY, theme === 'dark' || theme === 'light' ? theme : 'system');
  } catch {
    /* not remembered */
  }
  paint(theme);
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => paint(document.documentElement.dataset.themeChoice));
paint(stored() ?? 'system');

function signInScreen(message) {
  clear(app);
  app.append(landing({ message, onSignIn: () => login() }));
}

async function start() {
  let ok = false;
  let problem = null;
  try {
    ok = await init();
  } catch (e) {
    problem = e.message;
  }
  if (!ok || !signedIn()) return signInScreen(problem);

  const c = claims();
  const isPlatform = Array.isArray(c?.roles) && c.roles.some((r) => r === 'platform_admin' || r === 'platform_support');
  const allRoutes = isPlatform ? PLATFORM_ROUTES : TENANT_ROUTES;
  let routes = allRoutes;
  let who = c?.preferred_username ?? c?.sub ?? 'user';
  let perms = [];
  let timezone = null;
  let menuConfig = null;
  setLang(storedLang() ?? 'en');

  if (!isPlatform) {
    try {
      const me = await api('GET', '/me');
      perms = me.permissions ?? [];
      api('POST', '/me/sign-in-seen', { body: {} }).catch(() => {}); // lets the security centre and audit trail show this sign-in
      routes = TENANT_ROUTES.filter((r) => r.need === null || perms.includes(r.need));
      menuConfig = await api('GET', '/config/menu').catch(() => null); // names and order only; a failure just keeps the defaults
      const prefs = await api('GET', '/me/preferences').catch(() => null);
      if (prefs) {
        if (!stored()) paint(prefs.theme); // the account preference is the default; a choice made on this device wins
        who = prefs.displayName || who;
        timezone = prefs.timezone ?? null;
        setDatePrefs({ dateFormat: prefs.dateFormat, timezone });
        if (!storedLang() && prefs.language) setLang(prefs.language);
      }
    } catch (e) {
      return signInScreen(`Your account cannot use the application: ${e.message}`);
    }
  }

  if (menuConfig) {
    const lang = getLang();
    const by = new Map(menuConfig.items.map((m) => [m.key, m]));
    const named = (r) => {
      const m = by.get(r.path);
      return m ? { ...r, label: m.labels[lang] || m.labels.en || r.label, order: m.sortOrder } : { ...r, order: 999 };
    };
    // The home screen always stays first; everything else follows the configured order.
    routes = routes.map(named).sort((a, b) => (a.path === 'home' ? -1 : b.path === 'home' ? 1 : a.order - b.order));
  }
  const nav = h('nav', { 'aria-label': 'Main' });
  const main = h('main', { id: 'main', tabindex: '-1' });
  const crumbs = h('div', { class: 'crumbs-slot' });
  const ctx = { mount: (node) => main.replaceChildren(node), applyTheme, perms, who, userSub: c?.sub ?? null }; // `ctx.sub` is the screen's sub-path, so the signed-in subject lives under its own name
  const go = (r) => {
    location.hash = `#/${r.path}`;
  };
  const openPalette = commandPalette(routes, go);
  const shell = h('div', { class: sidebarCollapsed() ? 'shell collapsed' : 'shell' });
  const collapse = h(
    'button',
    {
      type: 'button',
      class: 'btn small icon',
      'aria-label': 'Collapse or expand the menu',
      onClick: () =>
        window.matchMedia('(max-width: 760px)').matches ? shell.classList.toggle('menu-open') : setSidebarCollapsed(!shell.classList.contains('collapsed')),
    },
    '\u2630',
  );
  shell.append(
    h(
      'aside',
      {},
      h('div', { class: 'brand' }, 'AGRO 360 AI', h('small', {}, isPlatform ? 'Platform console' : 'Franchise')),
      nav,
      h(
        'div',
        { class: 'theme-switch', role: 'group', 'aria-label': 'Colour theme' },
        THEMES.map(([v, l]) => h('button', { type: 'button', 'data-theme': v, 'aria-pressed': 'false', onClick: () => applyTheme(v) }, l)),
      ),
      h('div', { class: 'who' }, h('span', {}, who), h('button', { class: 'btn small', onClick: () => logout() }, t('Sign out'))),
    ),
    h(
      'div',
      { class: 'content' },
      h(
        'header',
        { class: 'topbar' },
        collapse,
        h('button', { type: 'button', class: 'search-btn', onClick: openPalette }, h('span', {}, t('Search screens...')), h('kbd', {}, 'Ctrl K')),
        headerTools({
          timezone,
          languages: LANGS,
          lang: getLang(),
          onTheme: applyTheme,
          onLang: (l) => {
            setLang(l);
            if (!isPlatform) api('PUT', '/me/preferences', { body: { language: l } }).catch(() => {});
            start().catch((e) => signInScreen(e.message)); // repaint the shell in the new language
          },
        }),
      ),
      crumbs,
      main,
    ),
  );
  clear(app);
  app.append(shell);
  watchIdle(IDLE_MS, () => logout()); // 30 minutes without activity ends the web session

  async function route() {
    // a screen can have a sub-path (#/customers/<id>): the first segment picks the screen, the rest goes to it as ctx.sub
    const [first, ...rest] = location.hash
      .replace(/^#\/?/, '')
      .split('/')
      .filter((part, i) => i === 0 || part !== '');
    ctx.sub = rest;
    const key = first || routes[0]?.path;
    const home = routes[0];
    const known = allRoutes.find((x) => x.path === key);
    // an address that is no screen (or extra path parts on a screen that takes none) is "not found", not Home under the wrong URL
    if (routes.length && (!known || (rest.length && key !== 'customers'))) {
      renderNav(nav, routes, null);
      crumbs.replaceChildren(h('span', {}, t('Page not found')));
      return main.replaceChildren(notFound(home));
    }
    const denied = known && !routes.some((x) => x.path === known.path); // a real screen this role does not have: say so instead of silently redirecting
    const r = denied ? known : (routes.find((x) => x.path === key) ?? home);
    renderNav(nav, routes, denied ? null : r);
    shell.classList.remove('menu-open'); // on a phone the drawer closes once a screen is chosen
    if (!r) return main.replaceChildren(h('p', { class: 'empty' }, 'Your role has no screens in this release.'));
    crumbs.replaceChildren(breadcrumbs(r, home));
    if (denied) return main.replaceChildren(accessDenied(r, home));
    main.replaceChildren(h('p', { class: 'muted' }, t('Loading')));
    try {
      await r.page(ctx);
    } catch (e) {
      main.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
      toast(e.message, 'err');
    }
    main.focus({ preventScroll: true });
  }
  window.addEventListener('hashchange', route);
  paint(document.documentElement.dataset.themeChoice);
  await route();
}

start().catch((e) => signInScreen(e.message));
