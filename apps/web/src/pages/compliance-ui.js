// Small helpers shared by the M11 screens (compliance.js and compliance-agri.js): figures, status badges, a period picker, file download and a generic list tab.
import { api, qs } from '../api.js';
import { actionGroup, actionRow, action, badge, downloadBlob, filteredTable, formDialog, h, rowBtns, toast, money as baseMoney } from '../ui.js';

export const money = baseMoney; // the one shared formatter (ui.js), re-exported for the screens that already import it from here
export const amt = (v) => h('span', { class: 'num' }, money(v));
export const localDay = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
export const thisMonth = () => localDay().slice(0, 7);
/** FROZEN_RETURN / receipt -> "Frozen Return" / "Receipt": Title Case for people. */
export const titleCase = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase());
/** A quantity without trailing zeros (2.000000 -> 2). */
export const qtyText = (v) => (v === null || v === undefined || v === '' ? '' : String(Number(v)));
/** From / To date boxes: neither can be in the future and From can never be after To. `onChange` runs after each valid change. */
export function dateRange({ from, to, onChange }) {
  const a = h('input', { type: 'date', value: from, max: localDay(), 'aria-label': 'From date' });
  const b = h('input', { type: 'date', value: to, max: localDay(), 'aria-label': 'To date' });
  const link = () => {
    b.min = a.value || '';
    a.max = b.value && b.value < localDay() ? b.value : localDay();
  };
  link();
  const changed = () => {
    link();
    if (a.value && b.value && a.value > b.value) return; // an impossible range is not sent
    onChange?.();
  };
  a.addEventListener('change', changed);
  b.addEventListener('change', changed);
  return { from: a, to: b };
}
/** replaceChildren turns a null into the text "null"; leave the holes out. */
export const put = (host, ...kids) => host.replaceChildren(...kids.filter(Boolean));
export const plain = (s) =>
  String(s ?? '')
    .replace(/_/g, ' ')
    .toLowerCase();
const KIND = {
  ACTIVE: 'ok',
  APPROVED: 'ok',
  VERIFIED: 'ok',
  PASS: 'ok',
  MATCHED: 'ok',
  CLOSED: 'ok',
  DONE: 'ok',
  RELEASED: 'ok',
  ALLOW: 'ok',
  DRAFT: 'warn',
  SUBMITTED: 'warn',
  EXPIRING: 'warn',
  OPEN: 'warn',
  TRIAGED: 'warn',
  IN_PROGRESS: 'warn',
  REQUIRE_APPROVAL: 'warn',
  REQUIRE_DOCUMENT: 'warn',
  MEDIUM: 'warn',
  UNVERIFIABLE: 'warn',
  INCONCLUSIVE: 'warn',
  QUARANTINED: 'bad',
  EXPIRED: 'bad',
  SUSPENDED: 'bad',
  BLOCK: 'bad',
  FAILED: 'bad',
  FAIL: 'bad',
  MISMATCH: 'bad',
  MISSING_IN_2B: 'bad',
  MISSING_IN_BOOKS: 'bad',
  HIGH: 'bad',
  CRITICAL: 'bad',
  ESCALATED: 'bad',
  RETIRED: 'off',
  REVOKED: 'off',
  WITHDRAWN: 'off',
  ARCHIVED: 'off',
  REVERSED: 'off',
  LOW: 'off',
};
export const st = (v) => badge(plain(v), KIND[v] ?? 'off');

export function modal(title, ...body) {
  const dlg = h('dialog', { class: 'modal wide' });
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  dlg.append(h('h2', {}, title), ...body, h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onClick: close }, 'Close')));
  dlg.addEventListener('cancel', close);
  document.body.append(dlg);
  dlg.showModal();
  return { dlg, close };
}

/** A dialog that asks for one written reason before it runs `submit`. */
export const ask = (title, fieldLabel, submit, intro) =>
  formDialog({ title, intro, fields: [{ name: 'reason', label: fieldLabel, type: 'textarea', required: true }], submit });

/** A month picker row with a refresh; `render(period)` returns the content. */
export function periodView(render, { label = 'Month', initial = thisMonth(), extra = [], max = thisMonth() } = {}) {
  const host = h('div');
  // a month that has not started cannot be picked (pass max: '' for a screen that plans ahead)
  const input = h('input', { type: 'month', value: initial, max: max || null, 'aria-label': label });
  const go = async () => {
    host.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
    try {
      put(host, await render(input.value));
    } catch (e) {
      put(host, h('p', { class: 'form-error' }, e.message));
    }
  };
  input.addEventListener('change', go);
  const wrap = h('div', {}, h('div', { class: 'toolbar' }, h('label', {}, `${label} `, input), ...extra), host);
  go();
  return { el: wrap, reload: go, value: () => input.value };
}

export const saveText = (name, mime, text) => downloadBlob(name, new Blob([text], { type: mime }));

export const printButton = (label = 'Print') => action(label, () => window.print());

/** Keys of one row object as a two-column list. */
export const facts = (rows) =>
  h(
    'dl',
    { class: 'facts' },
    ...rows.filter(([, v]) => v !== null && v !== undefined && v !== '').flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v instanceof Node ? v : String(v))]),
  );

/**
 * A generic list tab: GET `path` (answers { items }), a table of `cols` with search, filters and pages, an optional "New" form and per-row actions.
 * filters: [{ label, options: [[value, label]], test(row, value) }]. rowButtons(row, reload): the View / Edit / Delete buttons of a row (see rowBtns in ui.js).
 * header(rows): a node drawn above the toolbar (summary cards). create.guard(): runs before the form opens; return false to stop.
 * row actions (the workflow buttons): [{ label, show?: (row) => bool, run: (row, reload) => Promise }]
 */
export async function listTab(
  {
    path,
    query = {},
    cols,
    empty,
    create,
    rowActions = [],
    rowButtons,
    filters = [],
    searchPlaceholder,
    intro,
    header,
    headerFollows = false,
    itemsKey = 'items',
    name,
  },
  show,
) {
  const r = await api('GET', `${path}${qs(query)}`);
  const rows = Array.isArray(r) ? r : (r[itemsKey] ?? []);
  const workflow = (row) =>
    rowActions.length
      ? actionRow(
          ...rowActions
            .filter((a) => !a.show || a.show(row))
            .map((a) => {
              // the step that moves a record forward stands out from the others (AUX-202)
              const button = action(a.label, () => a.run(row, show), { cls: /^(Approve|Resolve|Pay|Post)$/.test(a.label) ? 'btn small primary' : 'btn small' });
              const why = a.blocked?.(row);
              if (why) {
                button.disabled = true;
                button.title = why;
              }
              return button;
            }),
        )
      : null;
  const columns = [
    ...cols,
    ...(rowActions.length || rowButtons
      ? [
          {
            heading: 'Actions',
            render: (row) => (rowButtons ? actionGroup(rowBtns(rowButtons(row, show)), workflow(row)) : workflow(row)),
          },
        ]
      : []),
  ];
  const following = header && headerFollows ? h('div') : null;
  return h(
    'div',
    {},
    intro ? h('p', { class: 'muted' }, intro) : null,
    following ?? (header ? header(rows) : null),
    create
      ? h(
          'div',
          { class: 'toolbar' },
          action(create.label, async () => {
            if (create.guard && !(await create.guard())) return;
            const x = await formDialog({ ...create.form, submit: (v) => create.form.submit(v) });
            if (x) show();
          }),
        )
      : null,
    filteredTable({
      columns,
      rows,
      empty: empty ?? 'Nothing to show yet.',
      name: name ?? `compliance-${path}`,
      filters,
      ...(searchPlaceholder ? { searchPlaceholder } : {}),
      ...(following ? { onShown: (shown) => put(following, header(shown)) } : {}),
    }),
  );
}

/** POST helper that toasts and refreshes. */
export const post = (path, body, ok = 'Saved') => api('POST', path, { body: body ?? {} }).then((r) => (toast(ok), r));
export const textOrNull = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
