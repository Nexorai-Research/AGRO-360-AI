// Access control: pick a person, then switch on or off what they can use, module by module (the menus in the header), page by page, down to the small features. The role still gives
// the base; what is set here is the difference for this one person (a grant adds a permission, a deny takes one away), applied on their next request. Franchise admins have full access
// by role, nobody changes their own access, and you can only hand out what you hold yourself (the server enforces all three).
import { api, qs } from '../api.js';
import { badge, h, page, toast } from '../ui.js';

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
  const area = code.split('.')[0];
  if (area === 'org') return code.startsWith('org.document') ? ['Administration', 'Documents'] : ['Setup', 'Settings and configuration'];
  return AREAS[area] ?? ['Other features', 'Other'];
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const featureName = (code) => cap(code.split('.').slice(1).join(' ').replace(/[_-]+/g, ' '));

export async function accessPage(ctx) {
  const root = h('div');
  let users = [];
  let catalogue = [];
  let selected = null; // the access view of the chosen person
  let draft = new Set(); // what is switched on now, before saving
  let openModule = 'Operations';
  const ui = { q: '', userQ: '', show: 'all' };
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
    draft = new Set(selected.effective);
    drawAll();
  }

  /** menu -> page -> [permission], from the catalogue (only the modules in the franchise plan are listed). */
  function tree() {
    const t = new Map(MODULES.map((m) => [m, new Map()]));
    for (const p of catalogue) {
      if (!p.enabled) continue;
      const [m, pg] = placeOf(p.code);
      const pages = t.get(m);
      if (!pages.has(pg)) pages.set(pg, []);
      pages.get(pg).push(p);
    }
    return t;
  }

  // ---- left: the people --------------------------------------------------------------------------------------------------------------------------
  function peopleList() {
    const box = h('ul', { class: 'ac-people' });
    const paint = () => {
      const needle = ui.userQ.trim().toLowerCase();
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
                  h('span', { class: 'ac-person-text' }, h('strong', {}, u.fullName), h('small', { class: 'muted' }, u.username)),
                  u.status === 'ACTIVE' ? null : badge(u.status.replace('_', ' '), u.status === 'DEACTIVATED' ? 'off' : 'warn'),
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
        value: ui.userQ,
        onInput: (e) => ((ui.userQ = e.target.value), paint()),
      }),
      box,
    );
  }

  // ---- right: what the chosen person can do ----------------------------------------------------------------------------------------------------
  function changes() {
    const was = new Set(selected.effective);
    return { added: [...draft].filter((c) => !was.has(c)).length, removed: [...was].filter((c) => !draft.has(c)).length };
  }
  const lockedWhy = (p) => {
    if (selected.fullAccess) return 'A Franchise Admin has full access. Change the role to change what this person can do.';
    if (selected.status === 'DEACTIVATED') return 'This account is deactivated.';
    if (!held.has(p.code) && !selected.effective.includes(p.code)) return 'You do not hold this permission yourself, so you cannot give it to someone else.';
    if (!held.has(p.code)) return 'You do not hold this permission yourself, so you cannot take it away.';
    return null;
  };

  function detail() {
    const t = tree();
    const total = catalogue.filter((p) => p.enabled).length;
    const on = [...draft].filter((c) => catalogue.some((p) => p.code === c && p.enabled)).length;
    const head = h(
      'header',
      { class: 'ac-head card' },
      h(
        'div',
        {},
        h('h2', {}, selected.fullName),
        h('p', { class: 'muted small' }, `${selected.username} · ${selected.roles.map((r) => r.name).join(', ') || 'no role'} · ${on} of ${total} features on`),
      ),
      selected.fullAccess ? badge('Full access (Franchise Admin)', 'ok') : selected.status === 'DEACTIVATED' ? badge('Deactivated', 'off') : null,
    );
    const modules = h('div', { class: 'ac-modules', role: 'tablist', 'aria-label': 'Menus' });
    const body = h('div', { class: 'ac-body' });
    const bar = h('div', { class: 'rp-savebar', hidden: true });
    const menuSwitches = []; // the switches that have to be re-drawn when something changes: the menus' ...
    const pageSwitches = []; // ... and the pages'

    const setMany = (codes, value) => {
      for (const c of codes) {
        const p = catalogue.find((x) => x.code === c);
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
      const usable = codes.filter((c) => !lockedWhy(catalogue.find((x) => x.code === c)));
      box.disabled = usable.length === 0;
      box.addEventListener('change', () => setMany(codes, box.checked));
      into.push(() => {
        const s = state(codes);
        box.checked = s.all;
        box.indeterminate = s.some;
      });
      return box;
    };

    function paintModules() {
      menuSwitches.length = 0;
      modules.replaceChildren(
        ...MODULES.filter((m) => t.get(m).size).map((m) => {
          const codes = [...t.get(m).values()].flat().map((p) => p.code);
          const s = state(codes);
          const sw = master(codes, `Turn the whole ${m} menu on or off`, menuSwitches);
          sw.addEventListener('click', (e) => e.stopPropagation());
          const card = h(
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
          return card;
        }),
      );
      refreshMasters();
    }

    function paintBody() {
      pageSwitches.length = 0;
      const pages = t.get(openModule) ?? new Map();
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
          const wasOn = selected.effective.includes(p.code);
          const origin = selected.granted.includes(p.code)
            ? 'Extra for this person'
            : selected.denied.includes(p.code)
              ? 'Taken away for this person'
              : selected.fromRole.includes(p.code)
                ? 'From the role'
                : '';
          return h(
            'label',
            { class: `rp-item${why ? ' locked' : ''}${draft.has(p.code) !== wasOn ? ' changed' : ''}`, title: why ?? p.code },
            h(
              'span',
              { class: 'rp-item-text' },
              h('strong', {}, featureName(p.code)),
              h('small', { class: 'muted' }, p.description ?? p.code),
              origin ? h('em', { class: `ac-origin ${origin[0] === 'E' ? 'plus' : origin[0] === 'T' ? 'minus' : ''}` }, origin) : null,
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
      refreshMasters();
    }

    function refreshMasters() {
      for (const f of [...menuSwitches, ...pageSwitches]) f();
    }
    function refresh() {
      const n = changes();
      bar.hidden = n.added + n.removed === 0;
      bar.replaceChildren(
        h('span', {}, `${n.added} turned on, ${n.removed} turned off, not saved yet`),
        h(
          'div',
          { class: 'rp-bar-actions' },
          h('button', { type: 'button', class: 'btn', onClick: () => ((draft = new Set(selected.effective)), drawAll()) }, 'Discard'),
          h('button', { type: 'button', class: 'btn primary', onClick: save }, 'Save access'),
        ),
      );
      paintModules();
      paintBody();
    }
    async function save(e) {
      e.currentTarget.disabled = true;
      try {
        selected = await api('PUT', `/users/${selected.userId}/access`, { body: { permissions: [...draft] } });
        draft = new Set(selected.effective);
        toast('Access saved. It applies on their next request.');
        drawAll();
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
        value: ui.q,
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
            { type: 'button', class: ui.show === k ? 'on' : '', 'aria-pressed': ui.show === k ? 'true' : 'false', onClick: () => ((ui.show = k), drawAll()) },
            label,
          ),
        ),
      ),
    );
    paintModules();
    paintBody();
    refresh();
    return h(
      'div',
      { class: 'ac-main' },
      head,
      selected.fullAccess
        ? h(
            'p',
            { class: 'ac-note card' },
            'A Franchise Admin can use everything in the franchise. To give this person less, change their role on the Users screen.',
          )
        : null,
      modules,
      tools,
      body,
      bar,
    );
  }

  function drawAll() {
    root.replaceChildren(
      page(
        'Access control',
        'Choose a person, then switch on or off what they can use: whole menus, pages, or single features. The role gives the starting point; what you change here applies to this person only.',
        h(
          'div',
          { class: 'ac' },
          peopleList(),
          selected
            ? detail()
            : h(
                'div',
                { class: 'ac-empty card' },
                h('h2', {}, 'Choose a person'),
                h('p', { class: 'muted' }, 'Pick someone from the list to see and change what they can use.'),
              ),
        ),
      ),
    );
  }

  ctx.mount(root);
  try {
    const [, perms] = await Promise.all([loadUsers(), api('GET', '/permissions')]);
    catalogue = perms.items;
    drawAll();
  } catch (e) {
    root.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
  }
}
