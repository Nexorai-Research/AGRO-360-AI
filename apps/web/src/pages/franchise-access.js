// Platform console: Access control for a franchise. Pick a franchise, then tick the menus, pages and single features it may use. This replaces choosing a plan: the franchise's people
// only ever see, and can only ever do, what is ticked here (on top of what their own roles and the franchise admin allow them).
import { api } from '../api.js';
import { badge, h, page, toast } from '../ui.js';
import { accessEditor } from './access.js';
import { accessDashboard } from './platform-dashboards.js';
import { viewSwitch } from './view-switch.js';

export async function franchiseAccessPage(ctx) {
  const root = h('div');
  let franchises = [];
  let current = null; // { franchise, restricted, allowed, catalogue }
  let q = '';
  let wanted = ctx.sub?.[0] ?? null;

  async function loadList() {
    const r = await api('GET', `/platform/franchises?limit=100`);
    franchises = r.items;
  }
  async function choose(id) {
    current = await api('GET', `/platform/franchises/${id}/access`);
    location.hash = `#/franchise-access/${id}`;
    draw();
  }

  function list() {
    const box = h('ul', { class: 'ac-people' });
    const paint = () => {
      const needle = q.trim().toLowerCase();
      const shown = franchises.filter((f) => !needle || `${f.displayName} ${f.code} ${f.franchiseId}`.toLowerCase().includes(needle));
      box.replaceChildren(
        ...(shown.length
          ? shown.map((f) =>
              h(
                'li',
                {},
                h(
                  'button',
                  {
                    type: 'button',
                    class: `ac-person${current?.franchise.id === f.id ? ' on' : ''}`,
                    onClick: () => choose(f.id).catch((e) => toast(e.message, 'err')),
                  },
                  h('span', { class: 'ac-avatar', 'aria-hidden': 'true' }, f.displayName.slice(0, 1).toUpperCase()),
                  h('span', { class: 'ac-person-text' }, h('strong', {}, f.displayName), h('small', { class: 'muted' }, `${f.franchiseId} / ${f.code}`)),
                  f.status === 'ACTIVE' ? null : badge(f.status, f.status === 'SUSPENDED' ? 'warn' : 'off'),
                ),
              ),
            )
          : [h('li', { class: 'muted small' }, 'No franchise matches.')]),
      );
    };
    paint();
    return h(
      'aside',
      { class: 'ac-side card' },
      h('h2', {}, `Franchises (${franchises.length})`),
      h('input', {
        type: 'search',
        class: 'rp-search',
        placeholder: 'Find a franchise…',
        'aria-label': 'Find a franchise',
        value: q,
        onInput: (e) => ((q = e.target.value), paint()),
      }),
      box,
    );
  }

  function editor() {
    const c = current;
    return accessEditor({
      catalogue: c.catalogue,
      effective: c.allowed,
      initialMenu: 'Operations',
      head: {
        title: c.franchise.displayName,
        subtitle: `${c.franchise.code} · ${c.franchise.status}`,
        badge: c.restricted ? null : badge('Not restricted yet: everything is on', 'warn'),
      },
      note: c.restricted
        ? 'Only what is switched on here can be used by this franchise and its people. Turning something off hides it from them at once.'
        : 'This franchise has not been restricted yet, so it can use everything (a new franchise starts with only the Administration menu and Settings). Saving turns the list on: from then on only what is ticked is available to it.',
      onSave: async (codes) => {
        await api('PUT', `/platform/franchises/${c.franchise.id}/access`, { body: { permissions: codes } });
      },
      onSaved: () => choose(c.franchise.id).catch((e) => toast(e.message, 'err')),
    });
  }

  const view = viewSwitch('Access', () => draw(), 'Access summary');
  const SUBTITLE =
    'Choose a franchise, then switch on the menus, pages and features it should get. There are no plans: a franchise sees exactly what you give it here.';
  const openOne = async (id) => {
    await view.back();
    await choose(id).catch((e) => toast(e.message, 'err'));
  };

  function draw() {
    if (view.on)
      return root.replaceChildren(
        page(
          'Access control',
          SUBTITLE,
          view.tabs(),
          view.body(() => accessDashboard(ctx, view.back, openOne)),
        ),
      );
    root.replaceChildren(
      page(
        'Access control',
        SUBTITLE,
        view.tabs(),
        h(
          'div',
          { class: 'ac' },
          list(),
          current
            ? editor()
            : h(
                'div',
                { class: 'ac-empty card' },
                h('h2', {}, 'Choose a franchise'),
                h('p', { class: 'muted' }, 'Pick a franchise from the list to see and change what it can use.'),
              ),
        ),
      ),
    );
  }

  ctx.mount(root);
  try {
    await loadList();
    if (wanted) {
      current = await api('GET', `/platform/franchises/${wanted}/access`).catch(() => null);
      wanted = null;
    }
    draw();
  } catch (e) {
    root.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
  }
}
