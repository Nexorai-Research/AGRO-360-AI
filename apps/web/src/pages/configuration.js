// Platform configuration (M03): per-franchise field configuration (hide / rename / require / reorder optional form fields) and menu configuration (rename and
// reorder - a menu entry cannot be hidden: access decides what a person sees). Needs org.settings.manage.
import { api } from '../api.js';
import { formLabel } from '../admin-labels.js';
import { forgetFieldConfig } from '../fieldconfig.js';
import { LANGS } from '../i18n.js';
import { action, h, page, section, toast } from '../ui.js';
import { configurationDashboard } from './setup-dashboards.js';
import { viewSwitch } from './view-switch.js';

const MAIN_LANGS = ['en', 'hi', 'mr'];
const num = (v) => (v === '' || v === undefined ? null : Number(v));

function labelInputs(current) {
  const inputs = {};
  for (const [code, name] of LANGS)
    inputs[code] = h('input', { type: 'text', value: current?.[code] ?? '', placeholder: name, maxlength: 80, 'aria-label': `Label in ${name}` });
  // the three languages most used here are shown; the others open on demand, so a row is not a screen high
  const main = LANGS.filter(([code]) => MAIN_LANGS.includes(code));
  const rest = LANGS.filter(([code]) => !MAIN_LANGS.includes(code));
  const box = h(
    'div',
    {},
    h(
      'div',
      { class: 'lang-labels' },
      main.map(([code]) => inputs[code]),
    ),
    h(
      'details',
      { class: 'lang-more', open: rest.some(([code]) => current?.[code]) ? true : null },
      h('summary', {}, `More languages (${rest.length})`),
      h(
        'div',
        { class: 'lang-labels' },
        rest.map(([code]) => inputs[code]),
      ),
    ),
  );
  const read = () =>
    Object.fromEntries(
      Object.entries(inputs)
        .map(([k, el]) => [k, el.value.trim()])
        .filter(([, v]) => v),
    );
  return { box, read };
}

async function fieldsSection() {
  const screens = await api('GET', '/config/fields');
  const body = h('div');
  const pick = h(
    'select',
    { 'aria-label': 'Screen', onChange: () => draw(pick.value) },
    screens.items.map((s) => h('option', { value: s.screen }, formLabel(s.screen))),
  );

  async function draw(screen) {
    const cfg = await api('GET', `/config/fields/${screen}`);
    const rows = cfg.fields.map((f) => {
      const visible = h('input', { type: 'checkbox', checked: f.visible ? true : null, disabled: f.locked || null, 'aria-label': `${f.label} visible` });
      const required = h('input', { type: 'checkbox', checked: f.required ? true : null, disabled: f.locked || null, 'aria-label': `${f.label} required` });
      const order = h('input', { type: 'number', min: 0, max: 999, value: f.sortOrder ?? '', 'aria-label': `${f.label} order` });
      const labels = labelInputs(f.labels);
      return {
        f,
        read: () => ({
          field: f.field,
          ...(f.locked ? {} : { visible: visible.checked ? null : false, required: required.checked ? true : null }),
          labels: labels.read(),
          sortOrder: num(order.value),
        }),
        cells: h(
          'tr',
          {},
          h('td', { class: 'cfg-name' }, h('strong', {}, f.label), f.locked ? h('div', { class: 'muted small' }, 'Always shown and required') : null),
          h('td', {}, visible),
          h('td', {}, required),
          h('td', {}, order),
          h('td', {}, labels.box),
        ),
      };
    });
    body.replaceChildren(
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          {},
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              ['Field', 'Shown', 'Required', 'Order', 'Label per language'].map((t) => h('th', {}, t)),
            ),
          ),
          h(
            'tbody',
            {},
            rows.map((r) => r.cells),
          ),
        ),
      ),
      h(
        'div',
        { class: 'actions' },
        action(
          'Save field configuration',
          async () => {
            await api('PUT', `/config/fields/${screen}`, { body: { fields: rows.map((r) => r.read()) } });
            forgetFieldConfig();
            toast('Field configuration saved');
            await draw(screen);
          },
          { cls: 'btn primary' },
        ),
      ),
    );
  }
  await draw(screens.items[0].screen);
  return section(
    'Form fields',
    h('p', { class: 'muted' }, 'Choose which optional fields a form shows, whether they are required, their order and their name in each language.'),
    pick,
    body,
  );
}

async function menuSection() {
  const cfg = await api('GET', '/config/menu');
  let menuBox;
  const rows = cfg.items.map((m) => {
    const order = h('input', { type: 'number', min: 0, max: 999, value: m.sortOrder, 'aria-label': `${m.label} order` });
    const labels = labelInputs(m.labels);
    return {
      label: m.label,
      read: () => ({ key: m.key, labels: labels.read(), sortOrder: num(order.value) }),
      cells: h('tr', {}, h('td', {}, h('strong', {}, m.label)), h('td', {}, order), h('td', {}, labels.box)),
    };
  });
  return section(
    'Menu',
    h('p', { class: 'muted' }, 'Rename and reorder menu entries. Entries cannot be hidden: what a person sees depends on their access.'),
    // the 20 entries fold away until needed, with a search to find one, so the page is not 3,600 px long (AUX-160)
    h('input', {
      type: 'search',
      class: 'table-search',
      placeholder: 'Find a menu entry…',
      'aria-label': 'Find a menu entry',
      onInput: (e) => {
        const q = e.target.value.trim().toLowerCase();
        if (q) menuBox.open = true;
        for (const r of rows) r.cells.hidden = !!q && !r.label.toLowerCase().includes(q);
      },
    }),
    (menuBox = h(
      'details',
      { class: 'menu-box', open: cfg.items.some((m) => Object.keys(m.labels ?? {}).length) ? true : null },
      h('summary', {}, `Menu entries (${rows.length})`),
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          {},
          h(
            'thead',
            {},
            h(
              'tr',
              {},
              ['Entry', 'Order', 'Name per language'].map((t) => h('th', {}, t)),
            ),
          ),
          h(
            'tbody',
            {},
            rows.map((r) => r.cells),
          ),
        ),
      ),
    )),
    h(
      'div',
      { class: 'actions' },
      action(
        'Save menu',
        async () => {
          await api('PUT', '/config/menu', { body: { items: rows.map((r) => r.read()) } });
          toast('Menu saved - it applies the next time the page is loaded');
        },
        { cls: 'btn primary' },
      ),
    ),
  );
}

export async function configurationPage(ctx) {
  const root = h('div');
  const view = viewSwitch('Forms & menu', () => draw());
  const SUBTITLE = 'Tailor forms and the menu for your franchise.';
  async function draw() {
    const body = view.on ? [view.body(() => configurationDashboard(ctx, view.back))] : [await fieldsSection(), await menuSection()];
    root.replaceChildren(page('Configuration', SUBTITLE, view.tabs(), ...body));
  }
  await draw();
  ctx.mount(root);
}
