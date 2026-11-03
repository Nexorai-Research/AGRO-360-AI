// AGRO 360 AI web shell: sign-in, navigation and routing (hash based, no build step).
// Which menus appear depends on the token (platform operator vs franchise user) and the permissions the API reports for the user.
// This only shapes the screen; the API authorises every call itself.
import { api } from './api.js';
import { claims, init, login, logout, signedIn } from './auth.js';
import { clear, h, toast } from './ui.js';
import { accountPage } from './pages/account.js';
import { auditPage, franchisesPage, plansPage } from './pages/platform.js';
import { inventoryPage } from './pages/inventory.js';
import { productsPage } from './pages/products.js';
import { purchasePage } from './pages/purchase.js';
import { rolesPage } from './pages/roles.js';
import { settingsPage } from './pages/settings.js';
import { securityPage } from './pages/security.js';
import { usersPage } from './pages/users.js';

const app = document.getElementById('app');

const TENANT_ROUTES = [
  { path: 'account', label: 'My account', page: accountPage, need: null },
  { path: 'users', label: 'Users', page: usersPage, need: 'identity.user.manage' },
  { path: 'roles', label: 'Roles & permissions', page: rolesPage, need: 'identity.role.manage' },
  { path: 'security', label: 'Security centre', page: securityPage, need: 'identity.security.manage' },
  { path: 'products', label: 'Products', page: productsPage, need: 'product.view' },
  { path: 'inventory', label: 'Inventory', page: inventoryPage, need: 'inventory.view' },
  { path: 'purchase', label: 'Purchases', page: purchasePage, need: 'purchase.view' },
  { path: 'settings', label: 'Settings', page: settingsPage, need: 'org.config.view' },
];
const PLATFORM_ROUTES = [
  { path: 'franchises', label: 'Franchises', page: franchisesPage, need: null },
  { path: 'plans', label: 'Plans', page: plansPage, need: null },
  { path: 'audit', label: 'Audit trail', page: auditPage, need: null },
];

export function applyTheme(theme) {
  document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
}

function signInScreen(message) {
  clear(app);
  app.append(
    h(
      'main',
      { class: 'signin' },
      h('h1', {}, 'AGRO 360 AI'),
      h(
        'p',
        { class: 'muted' },
        'Sign in with your username followed by @ and your franchise code, for example asha@GANESH. Platform staff use their own login name.',
      ),
      message ? h('p', { class: 'form-error', role: 'alert' }, message) : null,
      h('button', { class: 'btn primary big', onClick: () => login() }, 'Sign in'),
    ),
  );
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
  let routes = isPlatform ? PLATFORM_ROUTES : TENANT_ROUTES;
  let who = c?.preferred_username ?? c?.sub ?? 'user';
  let perms = [];

  if (!isPlatform) {
    try {
      const me = await api('GET', '/me');
      perms = me.permissions ?? [];
      routes = TENANT_ROUTES.filter((r) => r.need === null || perms.includes(r.need));
      const prefs = await api('GET', '/me/preferences').catch(() => null);
      if (prefs) {
        applyTheme(prefs.theme);
        who = prefs.displayName || who;
      }
    } catch (e) {
      return signInScreen(`Your account cannot use the application: ${e.message}`);
    }
  }

  const nav = h('nav', { 'aria-label': 'Main' });
  const main = h('main', { id: 'main', tabindex: '-1' });
  const ctx = { mount: (node) => main.replaceChildren(node), applyTheme, perms };
  clear(app);
  app.append(
    h(
      'div',
      { class: 'shell' },
      h(
        'aside',
        {},
        h('div', { class: 'brand' }, 'AGRO 360 AI', h('small', {}, isPlatform ? 'Platform console' : 'Franchise')),
        nav,
        h('div', { class: 'who' }, h('span', {}, who), h('button', { class: 'btn small', onClick: () => logout() }, 'Sign out')),
      ),
      main,
    ),
  );

  async function route() {
    const key = location.hash.replace(/^#\/?/, '') || routes[0]?.path;
    const r = routes.find((x) => x.path === key) ?? routes[0];
    nav.replaceChildren(...routes.map((x) => h('a', { href: `#/${x.path}`, 'aria-current': x === r ? 'page' : null }, x.label)));
    if (!r) return main.replaceChildren(h('p', { class: 'empty' }, 'Your role has no screens in this release.'));
    main.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
    try {
      await r.page(ctx);
    } catch (e) {
      main.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
      toast(e.message, 'err');
    }
    main.focus({ preventScroll: true });
  }
  window.addEventListener('hashchange', route);
  await route();
}

start().catch((e) => signInScreen(e.message));
