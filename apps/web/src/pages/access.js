// Access control. The same editor is used twice:
//  - here, inside a franchise: pick a person, then switch on or off what they can use (the role gives the base; this is the difference for one person);
//  - on the platform console (franchise-access.js): pick a franchise, then switch on or off what the whole franchise may use (this replaces choosing a plan).
// The editor shows the menus of the header with a switch each, then pages and single features, with search and a save bar.
import { api, qs } from '../api.js';
import { badge, confirmDialog, h, onPlatform, setLeaveCheck, toast } from '../ui.js';

// ---- the menus, their pages and the permission areas that belong to them ------------------------------------------------------------------------------
const MODULES = [
  'Administration',
  'Operations',
  'Setup',
  'Customers',
  'Accounts',
  'AI & intelligence',
  'Reports & analytics',
  'Staff & payroll',
  'Other features',
];
// permission area (first part of the code) -> [menu, page]
const AREAS = {
  identity: ['Administration', 'Users, roles and security'],
  product: ['Operations', 'Products'],
  pricing: ['Operations', 'Products'],
  inventory: ['Operations', 'Inventory'],
  purchase: ['Operations', 'Purchases'],
  sales: ['Operations', 'Sales and billing'],
  pos: ['Operations', 'Sales and billing'],
  receipt: ['Operations', 'Sales and billing'],
  agri: ['Operations', 'Agri advice'],
  tax: ['Operations', 'GST calculator'],
  integration: ['Setup', 'Integrations and jobs'],
  customer: ['Customers', 'Customers'],
  credit: ['Customers', 'Collections and credit'],
  crm: ['Customers', 'Complaints and engagement'],
  territory: ['Customers', 'Villages and territories'],
  comms: ['Customers', 'Messages'],
  privacy: ['Customers', 'Customer privacy'],
  finance: ['Accounts', 'Accounting'],
  compliance: ['Accounts', 'Compliance and tax'],
  ai: ['AI & intelligence', 'AI and intelligence'],
  reports: ['Reports & analytics', 'Reports'],
  hr: ['Staff & payroll', 'Staff and payroll'],
};
const placeOf = (code) => {
  if (code.startsWith('org.screen_look')) return ['Setup', 'Screen look']; // its own card, so it is easy to find
  const area = code.split('.')[0];
  if (area === 'org') return code.startsWith('org.document') ? ['Administration', 'Documents'] : ['Setup', 'Settings and configuration'];
  return AREAS[area] ?? ['Other features', 'Other'];
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// codes whose automatic name would read badly
const FEATURE_NAMES = {
  'tax.gst_calculator.use': 'Use the GST calculator (button in the top bar)',
  'org.screen_look.choose': 'Let people choose their screen look (Green or Blue)',
};
const SHORT_WORDS = { pos: 'billing counter', uom: 'units' };
const shortName = (code) =>
  code
    .split('.')
    .slice(1)
    .join(' ')
    .replace(/[_-]+/g, ' ')
    .replace(/\b(pos|uom)\b/g, (w) => SHORT_WORDS[w]);
// the platform console reads the names with no screen around them to explain them: the verb comes first, a bare verb gets its object, short forms are written out
const VERBS =
  /^(manage|view|create|update|approve|reverse|cancel|print|export|import|verify|assign|override|deactivate|allocate|review|lock|pay|prepare|decide|report|use)$/;
// words that describe the thing and so come before it: "discount unlimited" -> "Unlimited discount", "leave self" -> "Own leave"
const QUALIFIERS = { unlimited: 'unlimited', restricted: 'restricted', self: 'own' };
const OBJECTS = { pricing: 'price lists', product: 'products', receipt: 'receipts', purchase: 'purchases', inventory: 'stock', sales: 'invoices' };
const LONG_WORDS = { rcm: 'reverse charge', grn: 'goods receipt', dayend: 'day end', followup: 'follow-up', config: 'configuration' };
const fullName = (code) => {
  const words = shortName(code)
    .replace(/\b(rcm|grn|dayend|followup|config)\b/g, (w) => LONG_WORDS[w])
    .split(' ');
  if (words.length > 1 && QUALIFIERS[words.at(-1)]) words.unshift(QUALIFIERS[words.pop()]);
  if (!VERBS.test(words.at(-1))) return words.join(' ');
  const verb = words.pop();
  if (words.join(' ') === 'restricted') words.push('ingredients'); // the only restricted list there is
  return [verb, ...(words.length ? words : [OBJECTS[code.split('.')[0]] ?? code.split('.')[0]])].join(' ');
};
/** The shop's own wording, as it was. */
const shopName = (code) => code.split('.').slice(1).join(' ').replace(/[_-]+/g, ' ');
const featureName = (code) => FEATURE_NAMES[code] ?? cap(onPlatform() ? fullName(code) : shopName(code));
/** Some descriptions carry the number of the requirement or design they came from, e.g. "(UC-114)", "(D2704 section 10)": not for people to read. */
const plainDescription = (text) => text.replace(/\s*\((?:UC-|D\d{3,})[^)]*\)/g, '');

/**
 * The editor. Options:
 *  catalogue   [{ code, description, enabled }]  every feature that can be switched
 *  effective   codes that are on now
 *  origin(p)   a short note under a feature ("From the role" ...) or ''
 *  lockedWhy(p) why a feature cannot be changed, or null
 *  head        { title, subtitle, badge }
 *  note        a sentence under the header (optional)
 *  initialMenu the menu shown first
 *  onSave(codes) -> Promise: stores the set; the editor then calls onSaved
 *  onSaved()   draw again (new data)
 */
export function accessEditor({ catalogue, effective, origin = () => '', lockedWhy = () => null, head, note, initialMenu = 'Operations', onSave, onSaved }) {
  let draft = new Set(effective);
  let openModule = initialMenu;
  const ui = { q: '', show: 'all' };
  const tree = new Map(MODULES.map((m) => [m, new Map()]));
  for (const p of catalogue) {
    if (!p.enabled) continue;
    const [m, pg] = placeOf(p.code);
    if (!tree.get(m).has(pg)) tree.get(m).set(pg, []);
    tree.get(m).get(pg).push(p);
  }
  const byCode = new Map(catalogue.map((p) => [p.code, p]));
  const total = catalogue.filter((p) => p.enabled).length;
  const was = new Set(effective);
  const changes = () => ({ added: [...draft].filter((c) => !was.has(c)).length, removed: [...was].filter((c) => !draft.has(c)).length });

  const subtitle = h('p', { class: 'muted small' });
  const modules = h('div', { class: 'ac-modules', role: 'tablist', 'aria-label': 'Menus' });
  const body = h('div', { class: 'ac-body' });
  const bar = h('div', { class: 'rp-savebar', hidden: true });
  const menuSwitches = [];
  const pageSwitches = [];

  // Changes that are not saved are lost when the editor is left: ask first (a link, another franchise or tab), and let the browser ask on reload or close.
  const unsaved = () => bar.isConnected && !bar.hidden;
  let asking = false;
  const ask = async () => {
    asking = true;
    try {
      return await confirmDialog('Leave without saving?', 'The access changes you made are not saved yet.', 'Leave without saving');
    } finally {
      asking = false;
    }
  };
  const stopWatching = () => {
    setLeaveCheck(null);
    document.removeEventListener('click', onLeaveClick, true);
    window.removeEventListener('beforeunload', onUnload);
  };
  async function onLeaveClick(e) {
    if (!unsaved()) return;
    // links, Back and the screen search change the address (onAddress); these two redraw the page without doing so
    const way = e.target.closest?.('.ac-side button, .tabs button');
    if (!way) return;
    e.preventDefault();
    e.stopPropagation();
    if (!(await ask())) return;
    bar.hidden = true;
    way.click();
  }
  // Asked by the router: the address is put back at once, and only a "yes" goes on to the new one.
  function onAddress(e) {
    if (!unsaved()) return true;
    const target = location.hash;
    history.pushState(null, '', new URL(e.oldURL).hash || '#/franchise-access');
    if (!asking)
      ask().then((yes) => {
        if (!yes) return;
        bar.hidden = true;
        location.hash = target;
      });
    return false;
  }
  function onUnload(e) {
    if (unsaved()) e.preventDefault();
  }
  window.__agroAccessGuard?.(); // one editor at a time: drop the watch of the one drawn before
  if (onPlatform()) {
    window.__agroAccessGuard = stopWatching;
    setLeaveCheck(onAddress);
    document.addEventListener('click', onLeaveClick, true);
    window.addEventListener('beforeunload', onUnload);
  }

  const setMany = (codes, value) => {
    for (const c of codes) {
      const p = byCode.get(c);
      if (!p || lockedWhy(p)) continue;
      if (value) draft.add(c);
      else draft.delete(c);
    }
    refresh();
  };
  const state = (codes) => {
    const n = codes.filter((c) => draft.has(c)).length;
    return { n, all: n === codes.length && n > 0, some: n > 0 && n < codes.length };
  };
  const master = (codes, label, into) => {
    const box = h('input', { type: 'checkbox', class: 'rp-switch', 'aria-label': label });
    box.disabled = codes.every((c) => lockedWhy(byCode.get(c)));
    box.addEventListener('change', () => setMany(codes, box.checked));
    into.push(() => {
      const s = state(codes);
      box.checked = s.all;
      box.indeterminate = s.some;
    });
    return box;
  };
  const refreshSwitches = () => {
    for (const f of [...menuSwitches, ...pageSwitches]) f();
  };

  function paintModules() {
    menuSwitches.length = 0;
    modules.replaceChildren(
      ...MODULES.filter((m) => tree.get(m).size).map((m) => {
        const codes = [...tree.get(m).values()].flat().map((p) => p.code);
        const s = state(codes);
        const sw = master(codes, `Turn the whole ${m} menu on or off`, menuSwitches);
        sw.addEventListener('click', (e) => e.stopPropagation());
        return h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: `ac-module${openModule === m ? ' on' : ''}${s.n === 0 ? ' none' : ''}`,
            'aria-selected': openModule === m ? 'true' : 'false',
            onClick: () => ((openModule = m), paintModules(), paintBody()),
          },
          h('span', { class: 'ac-module-name' }, m),
          h('span', { class: 'ac-module-count' }, `${s.n}/${codes.length}`),
          h('span', { class: 'ac-module-sw' }, sw),
        );
      }),
    );
    refreshSwitches();
  }

  function paintBody() {
    pageSwitches.length = 0;
    const pages = tree.get(openModule) ?? new Map();
    const needle = ui.q.trim().toLowerCase();
    const cards = [];
    for (const [pg, perms] of pages) {
      const shown = perms.filter((p) => {
        if (ui.show === 'on' && !draft.has(p.code)) return false;
        if (ui.show === 'off' && draft.has(p.code)) return false;
        return !needle || `${featureName(p.code)} ${p.description ?? ''} ${pg}`.toLowerCase().includes(needle);
      });
      if (!shown.length) continue;
      const codes = perms.map((p) => p.code);
      const rows = shown.map((p) => {
        const why = lockedWhy(p);
        const box = h('input', {
          type: 'checkbox',
          class: 'rp-switch',
          checked: draft.has(p.code) ? true : null,
          disabled: why ? true : null,
          'aria-label': `${pg}: ${featureName(p.code)}`,
        });
        box.addEventListener('change', () => (box.checked ? draft.add(p.code) : draft.delete(p.code), refresh()));
        const from = origin(p);
        return h(
          'label',
          { class: `rp-item${why ? ' locked' : ''}${draft.has(p.code) !== was.has(p.code) ? ' changed' : ''}`, title: why ?? p.code },
          h(
            'span',
            { class: 'rp-item-text' },
            h('strong', {}, featureName(p.code)),
            h('small', { class: 'muted' }, onPlatform() ? plainDescription(p.description ?? p.code) : (p.description ?? p.code)),
            from ? h('em', { class: `ac-origin ${from.startsWith('Extra') ? 'plus' : from.startsWith('Taken') ? 'minus' : ''}` }, from) : null,
          ),
          box,
        );
      });
      cards.push(
        h(
          'section',
          { class: 'rp-card' },
          h(
            'header',
            { class: 'rp-card-head' },
            h('h3', {}, pg),
            h('span', { class: 'rp-count' }, `${state(codes).n}/${codes.length}`),
            h('span', { class: 'rp-master', title: 'All of this page' }, master(codes, `Turn every ${pg} feature on or off`, pageSwitches)),
          ),
          h('div', { class: 'rp-items' }, rows),
        ),
      );
    }
    body.replaceChildren(
      h('div', { class: 'rp-grid' }, ...(cards.length ? cards : [h('p', { class: 'empty' }, 'No feature matches. Clear the search or the filter.')])),
    );
    refreshSwitches();
  }

  function refresh() {
    const n = changes();
    bar.hidden = n.added + n.removed === 0;
    bar.replaceChildren(
      h('span', {}, `${n.added} turned on, ${n.removed} turned off, not saved yet`),
      h(
        'div',
        { class: 'rp-bar-actions' },
        h('button', { type: 'button', class: 'btn', onClick: () => ((draft = new Set(effective)), refresh()) }, 'Discard'),
        h('button', { type: 'button', class: 'btn primary', onClick: save }, 'Save access'),
      ),
    );
    const on = `${[...draft].filter((c) => byCode.get(c)?.enabled).length} of ${total} features on`;
    if (onPlatform()) subtitle.replaceChildren(h('span', {}, head.subtitle), ' · ', h('span', {}, on));
    else subtitle.textContent = `${head.subtitle} · ${on}`;
    paintModules();
    paintBody();
  }
  async function save(e) {
    e.currentTarget.disabled = true;
    try {
      await onSave([...draft]);
      bar.hidden = true; // saved: nothing to warn about
      toast('Access saved. It applies on the next request.');
      onSaved();
    } catch (err) {
      toast(err.message, 'err');
      e.currentTarget.disabled = false;
    }
  }

  const tools = h(
    'div',
    { class: 'rp-tools' },
    h('input', {
      type: 'search',
      class: 'rp-search',
      placeholder: 'Search features (for example discount, stock, report)…',
      'aria-label': 'Search features',
      onInput: (e) => ((ui.q = e.target.value), paintBody()),
    }),
    h(
      'div',
      { class: 'rp-seg', role: 'group', 'aria-label': 'Show features' },
      [
        ['all', 'All'],
        ['on', 'On'],
        ['off', 'Off'],
      ].map(([k, label]) =>
        h(
          'button',
          {
            type: 'button',
            class: ui.show === k ? 'on' : '',
            'aria-pressed': ui.show === k ? 'true' : 'false',
            onClick: (e) => {
              ui.show = k;
              e.currentTarget.parentElement
                .querySelectorAll('button')
                .forEach((b) => (b.classList.toggle('on', b === e.currentTarget), b.setAttribute('aria-pressed', b === e.currentTarget ? 'true' : 'false')));
              paintBody();
            },
          },
          label,
        ),
      ),
    ),
  );
  const root = h(
    'div',
    { class: 'ac-main' },
    h('header', { class: 'ac-head card' }, h('div', {}, h('h2', {}, head.title), subtitle), head.badge ?? null),
    note ? h('p', { class: 'ac-note card' }, note) : null,
    modules,
    tools,
    body,
    bar,
  );
  refresh();
  return root;
}

// ---- the Access control tab of Settings, inside a franchise: the people on the left, the editor on the right -------------------------------------------------------
export async function accessSection(ctx) {
  const root = h('div');
  let users = [];
  let catalogue = [];
  let selected = null;
  let userQ = '';
  const held = new Set(ctx.perms);

  async function loadUsers() {
    const all = [];
    let cursor;
    for (let i = 0; i < 5; i++) {
      const r = await api('GET', `/users${qs({ limit: 200, order: 'newest', cursor })}`);
      all.push(...r.items);
      if (!r.next_cursor) break;
      cursor = r.next_cursor;
    }
    users = all;
  }
  async function choose(id) {
    selected = await api('GET', `/users/${id}/access`);
    drawAll();
  }

  function peopleList() {
    const box = h('ul', { class: 'ac-people' });
    const paint = () => {
      const needle = userQ.trim().toLowerCase();
      const shown = users.filter((u) => !needle || `${u.fullName} ${u.username} ${u.mobile}`.toLowerCase().includes(needle));
      box.replaceChildren(
        ...(shown.length
          ? shown.map((u) =>
              h(
                'li',
                {},
                h(
                  'button',
                  {
                    type: 'button',
                    class: `ac-person${selected?.userId === u.id ? ' on' : ''}`,
                    onClick: () => choose(u.id).catch((e) => toast(e.message, 'err')),
                  },
                  h('span', { class: 'ac-avatar', 'aria-hidden': 'true' }, u.fullName.slice(0, 1).toUpperCase()),
                  // the status sits under the name, so the name keeps the full width of the list (AUX-155)
                  h(
                    'span',
                    { class: 'ac-person-text', title: `${u.fullName} (${u.username})` },
                    h('strong', {}, u.fullName),
                    h('small', { class: 'muted' }, u.username),
                    u.status === 'ACTIVE'
                      ? null
                      : badge(
                          u.status
                            .replace('_', ' ')
                            .toLowerCase()
                            .replace(/^./, (c) => c.toUpperCase()),
                          u.status === 'DEACTIVATED' ? 'off' : 'warn',
                        ),
                  ),
                ),
              ),
            )
          : [h('li', { class: 'muted small' }, 'No one matches.')]),
      );
    };
    paint();
    return h(
      'aside',
      { class: 'ac-side card' },
      h('h2', {}, `People (${users.length})`),
      h('input', {
        type: 'search',
        class: 'rp-search',
        placeholder: 'Find a person…',
        'aria-label': 'Find a person',
        value: userQ,
        onInput: (e) => ((userQ = e.target.value), paint()),
      }),
      box,
    );
  }

  function editor() {
    const s = selected;
    return accessEditor({
      catalogue,
      effective: s.effective,
      head: {
        title: s.fullName,
        subtitle: `${s.username} · ${s.roles.map((r) => r.name).join(', ') || 'no role'}`,
        badge: s.fullAccess ? badge('Full access (Franchise Admin)', 'ok') : s.status === 'DEACTIVATED' ? badge('Deactivated', 'off') : null,
      },
      note: s.fullAccess ? 'A Franchise Admin can use everything in the franchise. To give this person less, change their role on the Users screen.' : null,
      origin: (p) =>
        s.granted.includes(p.code)
          ? 'Extra for this person'
          : s.denied.includes(p.code)
            ? 'Taken away for this person'
            : s.fromRole.includes(p.code)
              ? 'From the role'
              : '',
      lockedWhy: (p) => {
        if (s.fullAccess) return 'A Franchise Admin has full access. Change the role to change what this person can do.';
        if (s.status === 'DEACTIVATED') return 'This account is deactivated.';
        if (!held.has(p.code) && !s.effective.includes(p.code)) return 'You do not hold this permission yourself, so you cannot give it to someone else.';
        if (!held.has(p.code)) return 'You do not hold this permission yourself, so you cannot take it away.';
        return null;
      },
      onSave: async (codes) => {
        selected = await api('PUT', `/users/${s.userId}/access`, { body: { permissions: codes } });
      },
      onSaved: () => drawAll(),
    });
  }

  function drawAll() {
    root.replaceChildren(
      h(
        'p',
        { class: 'muted' },
        'Choose a person, then switch on or off what they can use: whole menus, pages, or single features. The role gives the starting point; what you change here applies to this person only. Only what the platform has allowed for your franchise is listed.',
      ),
      h(
        'div',
        { class: 'ac' },
        peopleList(),
        selected
          ? editor()
          : h(
              'div',
              { class: 'ac-empty card' },
              h('h2', {}, 'Choose a person'),
              h('p', { class: 'muted' }, 'Pick someone from the list to see and change what they can use.'),
            ),
      ),
    );
  }

  try {
    const [, perms] = await Promise.all([loadUsers(), api('GET', '/permissions')]);
    catalogue = perms.items;
    drawAll();
  } catch (e) {
    root.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
  }
  return root;
}
