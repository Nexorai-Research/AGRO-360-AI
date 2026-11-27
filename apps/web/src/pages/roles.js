// M02 UC-028 / UC-029 / UC-034: roles, the permission matrix and approval limits.
// Layout: the roles on the left (with a search), the chosen role on the right: its name and numbers, then two tabs, "Permissions" (one card per area, a switch per permission, a search
// and a Granted / Not granted filter, a bar that appears when something changed) and "Approval limits".
import { api } from '../api.js';
import { badge, confirmDialog, formDialog, h, page, toast } from '../ui.js';
import { rolesDashboard } from './admin-dashboards.js';
import { viewSwitch } from './view-switch.js';
import { ico } from '../icons.js';

const LIMITS = [
  ['line_discount_pct', 'Line discount (%)'],
  ['bill_discount_pct', 'Bill discount (%)'],
  ['price_override_pct', 'Price override (%)'],
  ['credit_override_amount', 'Credit override (amount)'],
  ['po_value_without_approval', 'Purchase order without approval (amount)'],
  ['stock_adjustment_value', 'Stock adjustment (amount)'],
  ['cash_refund_amount', 'Cash refund (amount)'],
  ['credit_limit_amount', 'Credit limit you may set (amount)'],
];

const AREA_NAMES = {
  pos: 'Billing counter',
  org: 'Organisation',
  agri: 'Agriculture',
  comms: 'Messages',
  ai: 'AI',
  crm: 'CRM',
  gst: 'GST',
  kyc: 'KYC',
  hr: 'HR',
  erp: 'ERP',
  api: 'API',
  sms: 'SMS',
  mfa: 'MFA',
};
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const words = (s) => s.replace(/[._-]+/g, ' ').trim();
/** "pricing" -> "Pricing", "ai" -> "AI" */
const areaName = (a) => AREA_NAMES[a] ?? cap(words(a));
/** "pricing.price.create" -> "Price create" (the area is the card title, so it is left off) */
const permName = (code) => cap(words(code.split('.').slice(1).join('.') || code));

export async function rolesPage(ctx) {
  const root = h('div');
  let selected = null;
  let tab = 'permissions';
  let roleFilter = '';
  // the permission search and the Granted / Not granted filter; `open` holds the areas the person opened or closed by hand (area -> true / false)
  const view = { q: '', show: 'all', open: new Map() };
  let draft = new Set(); // what is ticked now, before saving
  let draftFor = null;

  const switcher = viewSwitch('Roles', () => load());
  const SUBTITLE = 'System roles are fixed. To change what a role can do, clone it and edit the copy. You can only grant permissions you hold yourself.';

  async function load() {
    if (switcher.on)
      return root.replaceChildren(
        page(
          'Roles & permissions',
          SUBTITLE,
          switcher.tabs(),
          switcher.body(() => rolesDashboard(ctx, switcher.back)),
        ),
      );
    const [roles, perms] = await Promise.all([api('GET', '/roles'), api('GET', '/permissions')]);
    if (!selected || !roles.items.some((r) => r.id === selected)) selected = roles.items[0]?.id ?? null;
    const role = roles.items.find((r) => r.id === selected);
    if (role && draftFor !== `${role.id}:${role.version}`) {
      draft = new Set(role.permissions);
      draftFor = `${role.id}:${role.version}`;
    }
    const side = sidebar(roles.items);
    const main = role ? detail(role, perms.items, roles.items) : h('p', { class: 'empty' }, 'No roles.');
    root.replaceChildren(
      page(
        'Roles & permissions',
        SUBTITLE,
        switcher.tabs(),
        h('div', { class: 'toolbar plain' }, h('button', { type: 'button', class: 'btn primary small', onClick: () => create(roles.items) }, 'New role')),
        h('div', { class: 'rp' }, side, main),
      ),
    );
  }

  function sidebar(items) {
    const listBox = h('ul', { class: 'rp-roles' });
    const paint = () => {
      const needle = roleFilter.trim().toLowerCase();
      const shown = items.filter((r) => !needle || r.name.toLowerCase().includes(needle));
      listBox.replaceChildren(
        ...(shown.length
          ? shown.map((r) =>
              h(
                'li',
                {},
                h(
                  'button',
                  {
                    type: 'button',
                    class: `rp-role${r.id === selected ? ' on' : ''}`,
                    'aria-current': r.id === selected ? 'true' : null,
                    onClick: () => {
                      selected = r.id;
                      tab = 'permissions';
                      view.q = '';
                      view.show = 'all';
                      load();
                    },
                  },
                  h('span', { class: 'rp-role-name' }, r.name),
                  h(
                    'small',
                    { class: 'muted' },
                    String(r.assignedUsers),
                    ' ',
                    r.assignedUsers === 1 ? 'user' : 'users',
                    r.isSystem ? ' · ' : '',
                    r.isSystem ? 'system' : '',
                  ),
                ),
              ),
            )
          : [h('li', { class: 'muted small' }, 'No role matches.')]),
      );
    };
    paint();
    return h(
      'aside',
      { class: 'rp-side card' },
      h('h2', {}, `Roles (${items.length})`),
      items.length > 6
        ? h('input', {
            type: 'search',
            class: 'rp-search',
            placeholder: 'Find a role…',
            'aria-label': 'Find a role',
            value: roleFilter,
            onInput: (e) => ((roleFilter = e.target.value), paint()),
          })
        : null,
      listBox,
    );
  }

  async function create(roles, presetClone = '') {
    await formDialog({
      title: presetClone ? 'Clone role' : 'New role',
      fields: [
        { name: 'name', label: 'Role name', required: true },
        {
          name: 'cloneFrom',
          label: 'Start from',
          type: 'select',
          value: presetClone,
          options: [{ value: '', label: 'Empty role' }, ...roles.map((r) => ({ value: r.id, label: r.name }))],
        },
      ],
      submit: async (v) => {
        const r = await api('POST', '/roles', { body: v.cloneFrom ? { name: v.name, cloneFromRoleId: v.cloneFrom } : { name: v.name } });
        selected = r.id;
        toast('Role created');
      },
    }).then((r) => r && load());
  }

  function detail(role, allPerms, rolesList) {
    const have = new Set(role.permissions);
    // a permission you do not hold yourself cannot be granted (the server refuses it); unless the role already has it, its switch is locked and says why
    const lockedWhy = (p) =>
      role.isSystem
        ? 'System roles cannot be changed. Clone the role to make your own.'
        : !p.enabled
          ? 'The platform has not enabled this for your franchise'
          : !have.has(p.code) && !ctx.perms.includes(p.code)
            ? 'You do not hold this permission yourself, so you cannot grant it'
            : null;
    const groups = [...Map.groupBy(allPerms, (p) => p.code.split('.')[0])];
    const pane = h('div', { class: 'rp-pane' });
    const head = h('header', { class: 'rp-head card' });
    const total = allPerms.length;

    const changes = () => [...draft].filter((c) => !have.has(c)).length + [...have].filter((c) => !draft.has(c)).length;

    // ---- the header: name, numbers, delete
    const paintHead = () =>
      head.replaceChildren(
        h(
          'div',
          {},
          h('h2', {}, role.name),
          h(
            'p',
            { class: 'muted small' },
            String(role.assignedUsers),
            ' ',
            role.assignedUsers === 1 ? 'user' : 'users',
            ' · ',
            String(draft.size),
            ' ',
            'of',
            ' ',
            String(total),
            ' ',
            'permissions granted',
          ),
        ),
        h(
          'div',
          { class: 'rp-head-actions' },
          role.isSystem ? badge('System role - read only', 'off') : null,
          role.isSystem ? h('button', { type: 'button', class: 'btn small primary', onClick: () => create(rolesList, role.id) }, 'Clone role') : null,
          role.isSystem
            ? null
            : h(
                'button',
                {
                  type: 'button',
                  class: 'btn small danger',
                  onClick: async () => {
                    if (await confirmDialog('Delete role', `Delete "${role.name}"? Only roles with no users can be deleted.`, 'Delete')) {
                      try {
                        await api('DELETE', `/roles/${role.id}`);
                        toast('Role deleted');
                        selected = null;
                        await load();
                      } catch (e) {
                        toast(e.message, 'err');
                      }
                    }
                  },
                },
                'Delete role',
              ),
        ),
      );

    // ---- the tabs
    const tabs = h(
      'div',
      { class: 'rp-tabs', role: 'tablist' },
      [
        ['permissions', 'Permissions'],
        ['limits', 'Approval limits'],
      ].map(([k, label]) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: `rp-tab${tab === k ? ' on' : ''}`,
            'aria-selected': tab === k ? 'true' : 'false',
            onClick: () => {
              tab = k;
              tabs.querySelectorAll('.rp-tab').forEach((b, i) => {
                const on = i === (k === 'permissions' ? 0 : 1);
                b.classList.toggle('on', on);
                b.setAttribute('aria-selected', on ? 'true' : 'false');
              });
              paintPane();
            },
          },
          label,
        ),
      ),
    );

    // ---- the permissions tab
    function permissionsPane() {
      const grid = h('div', { class: 'rp-grid' });
      const summary = h('span', { class: 'muted small', 'aria-live': 'polite' });
      const bar = h('div', { class: 'rp-savebar', hidden: true });
      const cards = []; // { items: [{p, box}], count, master }

      const refresh = () => {
        for (const c of cards) {
          const on = c.items.filter((x) => draft.has(x.p.code)).length;
          c.count.textContent = `${on}/${c.items.length}`;
          c.master.checked = on === c.items.length && on > 0;
          c.master.indeterminate = on > 0 && on < c.items.length;
        }
        paintHead();
        const n = changes();
        bar.hidden = n === 0;
        bar.replaceChildren(
          h('span', {}, `${n} unsaved change${n === 1 ? '' : 's'}`),
          h(
            'div',
            { class: 'rp-bar-actions' },
            h(
              'button',
              {
                type: 'button',
                class: 'btn',
                onClick: () => {
                  draft = new Set(have);
                  paintPane();
                },
              },
              'Discard',
            ),
            h(
              'button',
              {
                type: 'button',
                class: 'btn primary',
                onClick: async (e) => {
                  e.currentTarget.disabled = true;
                  try {
                    await api('PUT', `/roles/${role.id}/permissions`, { version: role.version, body: { permissions: [...draft] } });
                    toast('Permissions saved');
                    await load();
                  } catch (err) {
                    toast(err.message, 'err');
                    e.currentTarget.disabled = false;
                  }
                },
              },
              'Save permissions',
            ),
          ),
        );
      };

      const setOne = (p, on) => (on ? draft.add(p.code) : draft.delete(p.code));

      // Expand all / Collapse all: acts on the areas shown now and says which one the next click does
      const allBtn = h('button', { type: 'button', class: 'btn small', onClick: () => setAll(!everyOpen()) }, 'Expand all');
      const areaCards = () => [...grid.querySelectorAll('.rp-card')];
      const everyOpen = () => areaCards().length > 0 && areaCards().every((c) => c.classList.contains('open'));
      const syncAll = () => {
        allBtn.textContent = everyOpen() ? 'Collapse all' : 'Expand all';
        allBtn.disabled = areaCards().length === 0;
      };
      const setAll = (on) => {
        for (const c of areaCards()) {
          const t = c.querySelector('.rp-toggle');
          const g = c.querySelector('.rp-items').id.replace('rp-area-', '');
          view.open.set(g, on);
          c.classList.toggle('open', on);
          c.querySelector('.rp-items').hidden = !on;
          t.setAttribute('aria-expanded', String(on));
        }
        syncAll();
      };

      const drawGrid = () => {
        cards.length = 0;
        const needle = view.q.trim().toLowerCase();
        const keep = (p) => {
          if (view.show === 'granted' && !draft.has(p.code)) return false;
          if (view.show === 'missing' && draft.has(p.code)) return false;
          return !needle || `${p.code} ${p.description ?? ''} ${areaName(p.code.split('.')[0])}`.toLowerCase().includes(needle);
        };
        let shownCount = 0;
        const nodes = [];
        for (const [g, items] of groups) {
          const shown = items.filter(keep);
          if (!shown.length) continue;
          shownCount += shown.length;
          const rows = shown.map((p) => {
            const why = lockedWhy(p);
            const box = h('input', {
              type: 'checkbox',
              class: 'rp-switch',
              checked: draft.has(p.code) ? true : null,
              disabled: why ? true : null,
              'aria-label': `${areaName(g)}: ${permName(p.code)}`,
            });
            box.addEventListener('change', () => (setOne(p, box.checked), refresh()));
            return {
              p,
              box,
              row: h(
                'label',
                { class: `rp-item${why ? ' locked' : ''}`, title: why ?? p.code },
                h(
                  'span',
                  { class: 'rp-item-text' },
                  h('strong', {}, permName(p.code)),
                  h('small', { class: 'muted' }, p.description ? (p.enabled ? p.description : `${p.description} (not enabled for your franchise)`) : p.code),
                ),
                box,
              ),
            };
          });
          const master = h('input', {
            type: 'checkbox',
            class: 'rp-switch',
            'aria-label': `Turn every ${areaName(g)} permission on or off`,
            disabled: role.isSystem || rows.every((r) => r.box.disabled) ? true : null,
          });
          master.addEventListener('change', () => {
            for (const r of rows) {
              if (r.box.disabled) continue;
              r.box.checked = master.checked;
              setOne(r.p, master.checked);
            }
            refresh();
          });
          const count = h('span', { class: 'rp-count' });
          cards.push({ items: rows, count, master });
          // an area is closed until it is clicked; a search or a Granted / Not granted filter opens the areas that match it, and the person can still close or open any of them
          const searching = needle !== '' || view.show !== 'all';
          const isOpen = view.open.has(g) ? view.open.get(g) : searching;
          const bodyId = `rp-area-${g}`;
          const body = h(
            'div',
            { class: 'rp-items', id: bodyId, hidden: isOpen ? null : true },
            rows.map((r) => r.row),
          );
          const toggle = h(
            'button',
            {
              type: 'button',
              class: 'rp-toggle',
              'aria-expanded': String(isOpen),
              'aria-controls': bodyId,
              title: `Show or hide the ${areaName(g)} permissions`,
            },
            h('span', { class: 'rp-chev', 'aria-hidden': 'true' }, ico('chevron-down')),
            h('span', { class: 'rp-title' }, areaName(g)),
            count,
          );
          const card = h(
            'section',
            { class: `rp-card${isOpen ? ' open' : ''}` },
            h('header', { class: 'rp-card-head' }, toggle, role.isSystem ? null : h('span', { class: 'rp-master', title: 'All of this area' }, master)),
            body,
          );
          toggle.addEventListener('click', () => {
            const now = body.hidden; // closed now -> open
            body.hidden = !now;
            card.classList.toggle('open', now);
            toggle.setAttribute('aria-expanded', String(now));
            view.open.set(g, now);
            syncAll();
          });
          nodes.push(card);
        }
        grid.replaceChildren(...(nodes.length ? nodes : [h('p', { class: 'empty' }, 'No permission matches. Clear the search or the filter.')]));
        syncAll();
        summary.textContent = `Showing ${shownCount} of ${total}`;
        refresh();
      };

      const seg = h(
        'div',
        { class: 'rp-seg', role: 'group', 'aria-label': 'Show permissions' },
        [
          ['all', 'All'],
          ['granted', 'Granted'],
          ['missing', 'Not granted'],
        ].map(([k, label]) =>
          h(
            'button',
            {
              type: 'button',
              class: view.show === k ? 'on' : '',
              'aria-pressed': view.show === k ? 'true' : 'false',
              onClick: (e) => {
                view.show = k;
                view.open.clear();
                seg
                  .querySelectorAll('button')
                  .forEach((b) => (b.classList.toggle('on', b === e.currentTarget), b.setAttribute('aria-pressed', b === e.currentTarget ? 'true' : 'false')));
                drawGrid();
              },
            },
            label,
          ),
        ),
      );
      // Grant all / Clear all act on what is shown, so a search first narrows what they touch
      const bulk = (on) => () => {
        const needle = view.q.trim().toLowerCase();
        for (const [, items] of groups)
          for (const p of items) {
            if (lockedWhy(p)) continue;
            const match = !needle || `${p.code} ${p.description ?? ''}`.toLowerCase().includes(needle);
            const filtered = view.show === 'granted' ? draft.has(p.code) : view.show === 'missing' ? !draft.has(p.code) : true;
            if (match && filtered) setOne(p, on);
          }
        drawGrid();
      };
      const tools = h(
        'div',
        { class: 'rp-tools' },
        h('input', {
          type: 'search',
          class: 'rp-search',
          placeholder: 'Search permissions (for example discount, stock, report)…',
          'aria-label': 'Search permissions',
          value: view.q,
          onInput: (e) => ((view.q = e.target.value), view.open.clear(), drawGrid()),
        }),
        seg,
        allBtn,
        role.isSystem
          ? null
          : h(
              'span',
              { class: 'rp-bulk' },
              h('button', { type: 'button', class: 'btn small', onClick: bulk(true) }, 'Grant shown'),
              h('button', { type: 'button', class: 'btn small', onClick: bulk(false) }, 'Clear shown'),
            ),
        summary,
      );
      drawGrid();
      return h('div', {}, tools, grid, bar);
    }

    // ---- the approval limits tab
    function limitsPane() {
      const inputs = {};
      const grid = h(
        'div',
        { class: 'rp-limits' },
        LIMITS.map(([key, label]) => {
          const input = h('input', {
            type: 'text',
            inputmode: 'decimal',
            value: role.limits[key] ?? '',
            disabled: role.isSystem || null,
            placeholder: 'not set',
          });
          inputs[key] = input;
          return h('label', { class: 'field' }, h('span', {}, label), input);
        }),
      );
      return h(
        'div',
        {},
        h(
          'p',
          { class: 'muted' },
          'Above these values a second person with the approval permission must decide. An empty limit means the calling screen decides (open decision M02-OD-15).',
        ),
        grid,
        role.isSystem
          ? null
          : h(
              'div',
              { class: 'actions' },
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn primary',
                  onClick: async (e) => {
                    e.currentTarget.disabled = true;
                    try {
                      const out = {};
                      for (const [k] of LIMITS) if (inputs[k].value.trim() !== '') out[k] = inputs[k].value.trim();
                      // limits are replaced as a set, so the version from the permissions save may have moved on
                      const fresh = (await api('GET', '/roles')).items.find((r) => r.id === role.id);
                      await api('PUT', `/roles/${role.id}/limits`, { version: fresh.version, body: { limits: out } });
                      toast('Limits saved');
                      await load();
                    } catch (err) {
                      toast(err.message, 'err');
                      e.currentTarget.disabled = false;
                    }
                  },
                },
                'Save limits',
              ),
            ),
      );
    }

    function paintPane() {
      pane.replaceChildren(tab === 'permissions' ? permissionsPane() : limitsPane());
    }
    paintHead();
    paintPane();
    return h('div', { class: 'rp-main' }, head, h('section', { class: 'card rp-body' }, tabs, pane));
  }

  ctx.mount(root);
  await load();
}
