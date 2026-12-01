// AGRO 360 AI web shell: sign-in, navigation and routing (hash based, no build step).
// Which menus appear depends on the token (platform operator vs franchise user) and the permissions the API reports for the user.
// This only shapes the screen; the API authorises every call itself.
import { api } from './api.js';
import { claims, init, login, logout, signedIn, takeSignOutNotice } from './auth.js';
import { applyFieldRules, clear, confirmDialog, h, mayLeave, setDatePrefs, toast } from './ui.js';
import { ico } from './icons.js';
import { openDrawer } from './drawer.js';
import { LANGS, getLang, setLang, storedLang, t } from './i18n.js';
import { useLanguage } from './i18n-dom.js';
import { mountAssistant } from './assistant.js';
import { accessDenied, breadcrumbs, notFound, commandPalette, headerTools, watchIdle, renderNav } from './shell.js';
import { menuOnSide, setMenuOnSide } from './menu-place.js';
import { menuResizer } from './menu-width.js';
import { applyPlatformUi, applyShopLook, LOOK_PERMISSION, uiStyleButton } from './platform-ui.js';
import { watchToolbars } from './toolbar-merge.js';
import { watchTabRows } from './tabs-scroll.js';
import { watchEmptyLists } from './empty-hint.js';
import { watchMonthInputs } from './month-select.js';
import { accountPage } from './pages/account.js';
import { auditPage, franchisesPage } from './pages/platform.js';
import { franchiseAccessPage } from './pages/franchise-access.js';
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
import { integrationPage } from './pages/integration.js';
import { configurationPage } from './pages/configuration.js';
import { importHistoryPage } from './pages/import-history.js';
import { openGstCalculator } from './pages/gst-calculator.js';
import { usersPage } from './pages/users.js';
import { customersPage } from './pages/customers.js';
import { complaintsPage, customerToolsPage, engagementPage, territoriesPage } from './pages/crm-admin.js';
import { collectionsPage } from './pages/collections.js';
import { financePage } from './pages/finance.js';
import { compliancePage } from './pages/compliance.js';
import { hrPage } from './pages/hr.js';
import { platformDashboardPage, reportsPage } from './pages/reports.js';
import { aiPage } from './pages/ai.js';
import { OBSERVABILITY_NAME, observabilityPage, platformObservabilityPage } from './pages/observability.js';
import { mountScene } from './scene.js';
import { replaceable } from './replaceable.js';
import { withScreenNeeds } from './screen-needs.js';
import { startTelemetry, trackScreen } from './telemetry.js';
import { startParallax } from './parallax.js';

const app = document.getElementById('app');

const TENANT_ROUTES = [
  { group: 'General', path: 'home', label: 'Home', page: (ctx) => homePage(ctx, ctx.who), need: null },
  { group: 'General', path: 'account', label: 'My account', page: accountPage, need: null },
  { group: 'Administration', path: 'users', label: 'Users', page: usersPage, need: 'identity.user.manage' },
  { group: 'Administration', path: 'roles', label: 'Roles & permissions', page: rolesPage, need: 'identity.role.manage' },
  { group: 'Administration', path: 'security', label: 'Security centre', page: securityPage, need: 'identity.security.manage' },
  { group: 'Administration', path: 'observability', label: OBSERVABILITY_NAME, page: observabilityPage, need: 'identity.security.manage' },
  { group: 'Administration', path: 'audit-log', label: 'Audit trail', page: franchiseAuditPage, need: 'identity.security.manage' },
  { group: 'Administration', path: 'documents', label: 'Documents', page: documentsPage, need: 'org.document.view' },
  {
    group: 'Administration',
    path: 'integrations',
    label: 'Integrations',
    page: integrationPage,
    need: undefined,
    any: ['integration.health.view', 'integration.job.view', 'integration.connector.manage', 'integration.payment.use', 'integration.device.use'],
  },
  { group: 'Operations', path: 'products', label: 'Products', page: productsPage, need: 'product.view' },
  { group: 'Operations', path: 'inventory', label: 'Inventory', page: inventoryPage, need: 'inventory.view' },
  { group: 'Operations', path: 'purchase', label: 'Purchases', page: purchasePage, need: 'purchase.view' },
  { group: 'Operations', path: 'sales', label: 'Sales', page: salesPage, need: 'sales.view' },
  { group: 'Accounts', path: 'finance', label: 'Accounting', page: financePage, need: 'finance.account.view' },
  { group: 'Accounts', path: 'compliance', label: 'Compliance & tax', page: compliancePage, need: 'compliance.registers.view' },
  { group: 'Intelligence', path: 'ai', label: 'AI & intelligence', page: aiPage, need: 'ai.assistant.use' },
  {
    group: 'Reports',
    path: 'reports',
    label: 'Reports & analytics',
    page: reportsPage,
    need: undefined,
    any: ['reports.sales', 'reports.financial', 'reports.purchase', 'reports.receivables'],
  },
  {
    group: 'Staff',
    path: 'hr',
    label: 'Staff & payroll',
    page: hrPage,
    need: undefined,
    any: [
      'hr.employee.manage',
      'hr.attendance.self',
      'hr.attendance.view',
      'hr.leave.self',
      'hr.payslip.self',
      'hr.salary.view',
      'hr.payroll.prepare',
      'hr.field.self',
    ],
  },
  { group: 'Customers', path: 'customers', label: 'Customers', page: customersPage, need: 'customer.view' },
  {
    group: 'Customers',
    path: 'collections',
    label: 'Collections',
    page: collectionsPage,
    need: undefined,
    // shown only to a role that holds the permission of at least one of its tabs (an empty screen helps nobody)
    any: [
      'credit.followup',
      'credit.promise',
      'customer.ledger.view',
      'reports.receivables',
      'credit.interest',
      'credit.reminders',
      'credit.followup.assign',
      'credit.settings.manage',
    ],
  },
  { group: 'Customers', path: 'complaints', label: 'Complaints', page: complaintsPage, need: 'customer.view' },
  { group: 'Customers', path: 'territories', label: 'Villages & territories', page: territoriesPage, need: 'customer.view' },
  { group: 'Customers', path: 'customer-tools', label: 'Customer tools', page: customerToolsPage, need: 'customer.view' },
  { group: 'Customers', path: 'engagement', label: 'Engagement', page: engagementPage, need: 'customer.view' },
  { group: 'Operations', path: 'import-history', label: 'Import history', page: importHistoryPage, need: 'product.import' },
  { group: 'Setup', path: 'settings', label: 'Settings', page: settingsPage, need: 'org.config.view' },
  { group: 'Setup', path: 'configuration', label: 'Configuration', page: configurationPage, need: 'org.settings.manage' },
];
const PLATFORM_ROUTES = [
  { group: 'Platform', path: 'dashboard', label: 'Dashboard', page: platformDashboardPage, need: null },
  { group: 'Platform', path: 'franchises', label: 'Franchises', page: franchisesPage, need: null },
  { group: 'Platform', path: 'franchise-access', label: 'Access control', page: franchiseAccessPage, need: null },
  { group: 'Platform', path: 'observability', label: OBSERVABILITY_NAME, page: platformObservabilityPage, need: null },
  { group: 'Platform', path: 'audit', label: 'Audit trail', page: auditPage, need: null },
];

const IDLE_MS = 30 * 60 * 1000;
const THEME_KEY = 'agro360.theme';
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
startParallax(); // scroll parallax for the landing page and every screen's title block (opt-in attributes, see parallax.js)
mountScene().catch(() => {}); // the flat three.js background; without WebGL the plain flat page stays

function signInScreen(message) {
  document.body.classList.remove('platform-console');
  applyPlatformUi(false);
  clear(app);
  app.append(landing({ message, onSignIn: () => login(), onTheme: applyTheme }));
}

const explainMissingNeeds = (ctx) =>
  ctx.mount(
    h(
      'div',
      { class: 'notice-bar', role: 'note' },
      h(
        'span',
        {},
        'This screen also needs the permission "View organisation configuration" (branches and warehouses). Ask your administrator to give it to you.',
      ),
    ),
  );

async function start() {
  setLang(storedLang() ?? 'en');
  await useLanguage(getLang()); // the sign-in page and every screen after it speak the language chosen last time
  let ok = false;
  let problem = null;
  try {
    ok = await init();
  } catch (e) {
    problem = e.message;
  }
  if (!ok || !signedIn()) return signInScreen(problem ?? takeSignOutNotice());

  const c = claims();
  const isPlatform = Array.isArray(c?.roles) && c.roles.some((r) => r === 'platform_admin' || r === 'platform_support');
  document.body.classList.toggle('platform-console', Boolean(isPlatform)); // platform.css: every rule there needs this class
  applyPlatformUi(Boolean(isPlatform)); // which of its two designs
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
      routes = withScreenNeeds(
        TENANT_ROUTES.filter((r) => (r.any ? r.any.some((p) => perms.includes(p)) : r.need === null || perms.includes(r.need))),
        perms,
        explainMissingNeeds,
      );
      menuConfig = await api('GET', '/config/menu').catch(() => null); // names and order only; a failure just keeps the defaults
      const prefs = await api('GET', '/me/preferences').catch(() => null);
      if (prefs) {
        if (!stored()) paint(prefs.theme); // the account preference is the default; a choice made on this device wins
        who = prefs.displayName || who;
        timezone = prefs.timezone ?? null;
        setDatePrefs({ dateFormat: prefs.dateFormat, timezone });
        if (!storedLang() && prefs.language) {
          setLang(prefs.language);
          await useLanguage(getLang());
        }
      }
    } catch (e) {
      return signInScreen(`Your account cannot use the application: ${e.message}`);
    }
  }
  // the look this person chose on My account, for a franchise that has been given the choice; everyone else keeps the green look
  if (!isPlatform && perms.includes(LOOK_PERMISSION)) applyShopLook(c?.sub);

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
  const nav = h('nav', { 'aria-label': 'Main', class: 'topnav' });
  const main = h('main', { id: 'main', tabindex: '-1' });
  const crumbs = h('div', { class: 'crumbs-slot' });
  // a screen that changes the language (My account > Preferences) asks the shell to switch: the choice is remembered on this device and the shell is painted again in that language
  const applyLanguage = (l) => {
    setLang(l);
    return start().catch((e) => signInScreen(e.message));
  };
  const ctx = { mount: (node) => main.replaceChildren(node), applyTheme, applyLanguage, perms, who, userSub: c?.sub ?? null }; // `ctx.sub` is the screen's sub-path, so the signed-in subject lives under its own name
  // a quick action opens its screen in a slide-over side window; the page behind it stays as it was
  ctx.openRoute = (path, { onClose, intent } = {}) => {
    const r = routes.find((x) => x.path === path);
    if (!r) return false;
    openDrawer({
      title: r.label,
      onClose,
      run: async (body) => {
        const inner = Object.assign(Object.create(ctx), { mount: (node) => body.replaceChildren(node), sub: [], intent });
        await r.page(inner);
      },
    });
    return true;
  };
  const go = (r) => {
    location.hash = `#/${r.path}`;
  };
  const openPalette = commandPalette(routes, go);
  const shell = h('div', { class: 'shell topshell' });
  const tools = h(
    'div',
    { class: 'navtools' },
    h('button', { type: 'button', class: 'search-btn', onClick: openPalette }, h('span', {}, t('Search screens...')), h('kbd', {}, 'Ctrl K')),
    headerTools({
      timezone,
      languages: LANGS,
      lang: getLang(),
      onTheme: applyTheme,
      design: isPlatform ? uiStyleButton() : null,
      onCalculator: perms.includes('tax.gst_calculator.use') ? openGstCalculator : null,
      onLang: (l) => {
        setLang(l);
        if (!isPlatform) api('PUT', '/me/preferences', { body: { language: l } }).catch(() => {});
        // UC-275: the app shell is cached so the installed app opens without a network. Failure to register is harmless: the app then works online only.
        if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

        start().catch((e) => signInScreen(e.message)); // repaint the shell in the new language
      },
    }),
  );
  // the power button asks first; saying no keeps the person signed in. (The 30-minute idle sign-out and forced sign-outs do not ask.)
  const askLogout = async () => {
    if (await confirmDialog('Sign out', 'Are you sure you want to log out?', 'Yes, log out')) logout();
  };
  const signedAs = h(
    'div',
    { class: 'who-top' },
    h('span', { class: 'welcome' }, 'Welcome, ', h('b', {}, who)),
    h('button', { type: 'button', class: 'power', 'aria-label': t('Sign out'), title: t('Sign out'), onClick: askLogout }, ico('power')),
  );
  const hide = h(
    'button',
    { type: 'button', class: 'nav-hide', 'aria-expanded': 'true', 'aria-label': 'Hide menu', title: 'Hide menu' },
    h('span', { 'aria-hidden': 'true' }, ico('chevron-up')),
    h('span', { class: 'nav-btn-text' }, 'Hide'),
  );
  // where the menu sits: the top bar as before, or a list down the left side. The white header is the same either way.
  // along the top both buttons are icons only (named by tooltip), so they take no room from the menu; down the side they carry their words
  const placeText = h('span', { class: 'nav-btn-text' });
  const place = h('button', { type: 'button', class: 'nav-place' }, h('span', { 'aria-hidden': 'true' }, ico('replace')), placeText);
  const applyPlace = (side) => {
    shell.classList.toggle('sidemenu', side);
    const name = t(side ? 'Top menu' : 'Side menu');
    placeText.textContent = name;
    place.title = name;
    place.setAttribute('aria-label', name);
  };
  place.addEventListener('click', () => {
    const side = !shell.classList.contains('sidemenu');
    setMenuOnSide(side);
    applyPlace(side);
    route().catch((e) => toast(e.message, 'err')); // draws the menu again for its new place
  });
  applyPlace(menuOnSide());
  const navbar = h('div', { class: 'navbar' }, nav, place, hide);
  // once the blue bar is hidden it is gone completely; this small tab (shown only then) brings it back
  const show = h(
    'button',
    { type: 'button', class: 'nav-show', 'aria-expanded': 'false', 'aria-label': t('Show menu') },
    h('span', { 'aria-hidden': 'true' }, ico('chevron-down')),
    h('span', {}, t('Show menu')),
  );
  const setNavHidden = (off) => {
    shell.classList.toggle('header-hidden', off);
    hide.setAttribute('aria-expanded', String(!off));
    show.setAttribute('aria-expanded', String(!off));
    if (off) show.focus();
    else hide.focus();
  };
  hide.addEventListener('click', () => setNavHidden(true));
  show.addEventListener('click', () => setNavHidden(false));
  shell.append(
    h(
      'header',
      { class: 'brandbar' },
      // the logo plays a short entrance and a soft shine every few seconds (CSS only; it stands still for people who ask for less motion)
      h(
        'span',
        { class: 'brand-logo-wrap' },
        h('img', { class: 'brand-logo', src: '/src/assets/medhavya-logo.jpg', alt: 'Medhavya Systems', width: 96, height: 64 }),
      ),
      isPlatform ? h('span', { class: 'platform-tag' }, 'Platform console') : null,
      tools,
      signedAs,
    ),
    navbar,
    menuResizer(shell, nav),
    h('div', { class: 'nav-show-wrap' }, show),
    h('div', { class: 'content' }, crumbs, main),
  );
  clear(app);
  app.append(shell);
  // platform.css: what sticks to the top of a long screen sticks below whatever is fixed there: the top menu, or the header above a side menu
  if (isPlatform) {
    const head = shell.querySelector('.brandbar');
    const sizes = new ResizeObserver(() => {
      const alongTop = navbar.offsetWidth > shell.clientWidth / 2;
      const fixed = alongTop ? navbar.offsetHeight : navbar.offsetWidth ? head.offsetHeight : 0;
      shell.style.setProperty('--p-head-h', `${head.offsetHeight}px`);
      shell.style.setProperty('--p-menu-h', `${fixed}px`);
    });
    sizes.observe(navbar);
    sizes.observe(head);
  }
  if (isPlatform)
    replaceable('platform-column-menu', () => {
      const close = (e) => {
        if (e.type === 'keydown' && e.key !== 'Escape') return;
        for (const d of document.querySelectorAll('details.col-picker[open]')) if (e.type === 'keydown' || !d.contains(e.target)) d.open = false;
      };
      document.addEventListener('keydown', close);
      document.addEventListener('click', close);
      return () => (document.removeEventListener('keydown', close), document.removeEventListener('click', close));
    });
  // Validation by field name on every box the screens and dialogs draw (mobile, e-mail, PIN, GSTIN, amounts, percentages, no future dates for past events).
  document.querySelectorAll('.ai-fab, .ai-panel').forEach((n) => n.remove()); // a repaint (language change) mounts a fresh assistant
  if (!isPlatform)
    mountAssistant({
      routes,
      perms,
      who,
      go,
      applyTheme,
      setLanguage: (l) => {
        setLang(l);
        api('PUT', '/me/preferences', { body: { language: l } }).catch(() => {});
        useLanguage(l)
          .then(() => start())
          .catch((e) => signInScreen(e.message));
      },
      toggleHeader: (hidden) => {
        if (shell.classList.contains('header-hidden') !== hidden) hide.click();
      },
      openCustomer: (id) => {
        location.hash = `#/customers/${id}`;
      },
      logout: () => logout(),
    });
  applyFieldRules(document.body);
  replaceable('shell-field-rules', () => {
    const watcher = new MutationObserver(() => applyFieldRules(document.body));
    watcher.observe(document.body, { childList: true, subtree: true });
    return () => watcher.disconnect();
  });
  // a list's search, filters, Columns and Download CSV share one line with the page's toolbar above it
  replaceable('shell-toolbar-merge', () => watchToolbars(document.body));
  // a tab row wider than the screen stays on one line with ‹ › buttons and keeps the chosen tab in view
  replaceable('shell-tab-rows', () => watchTabRows(document.body));
  // an empty list says how to add its first entry
  replaceable('shell-empty-hints', () => watchEmptyLists(document.body));
  // month boxes offer MM/YYYY like the dates
  replaceable('shell-month-select', () => watchMonthInputs(document.body));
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
    if (routes.length && (!known || (rest.length && key !== 'customers' && key !== 'observability' && key !== 'franchise-access'))) {
      renderNav(nav, routes, null);
      crumbs.replaceChildren(h('span', {}, t('Page not found')));
      return main.replaceChildren(notFound(home));
    }
    const denied = known && !routes.some((x) => x.path === known.path); // a real screen this role does not have: say so instead of silently redirecting
    const r = denied ? known : (routes.find((x) => x.path === key) ?? home);
    renderNav(nav, routes, denied ? null : r);
    if (!r) return main.replaceChildren(h('p', { class: 'empty' }, 'Your role has no screens in this release.'));
    crumbs.replaceChildren(breadcrumbs(r, home));
    if (denied) return main.replaceChildren(accessDenied(r, home));
    main.replaceChildren(h('p', { class: 'muted' }, t('Loading')));
    const opened = performance.now();
    let failed = false;
    try {
      await r.page(ctx);
    } catch (e) {
      failed = true;
      main.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
      toast(e.message, 'err');
    }
    if (!isPlatform) trackScreen(location.hash, performance.now() - opened, failed); // application observability: which screen, how long it took
    main.focus({ preventScroll: true });
  }
  if (!isPlatform) startTelemetry();
  replaceable('shell-route', () => {
    const onAddress = (e) => mayLeave(e) && route();
    window.addEventListener('hashchange', onAddress);
    return () => window.removeEventListener('hashchange', onAddress);
  });
  paint(document.documentElement.dataset.themeChoice);
  await route();
}

// UC-275: the app shell is cached so the installed app opens without a network. Failure to register is harmless: the app then works online only.
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

start().catch((e) => signInScreen(e.message));
