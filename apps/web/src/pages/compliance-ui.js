// Small helpers shared by the M11 screens (compliance.js and compliance-agri.js): figures, status badges, a period picker, file download and a generic list tab.
import { api, qs } from '../api.js';
import { action, badge, downloadBlob, formDialog, h, table, toast } from '../ui.js';

export const money = (v) =>
  v === null || v === undefined || v === '' ? '-' : Number(v).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const amt = (v) => h('span', { class: 'num' }, money(v));
export const localDay = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
export const thisMonth = () => localDay().slice(0, 7);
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
export function periodView(render, { label = 'Month', initial = thisMonth(), extra = [] } = {}) {
  const host = h('div');
  const input = h('input', { type: 'month', value: initial, 'aria-label': label });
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
 * A generic list tab: GET `path` (answers { items }), a table of `cols`, optional "New" form and per-row actions.
 * row actions: [{ label, show?: (row) => bool, run: (row, reload) => Promise }]
 */
export async function listTab({ path, query = {}, cols, empty, create, rowActions = [], intro, itemsKey = 'items' }, show) {
  const r = await api('GET', `${path}${qs(query)}`);
  const rows = Array.isArray(r) ? r : (r[itemsKey] ?? []);
  const columns = [
    ...cols,
    ...(rowActions.length
      ? [
          {
            title: '',
            render: (row) =>
              h('span', { class: 'row-actions' }, ...rowActions.filter((a) => !a.show || a.show(row)).map((a) => action(a.label, () => a.run(row, show)))),
          },
        ]
      : []),
  ];
  return h(
    'div',
    {},
    intro ? h('p', { class: 'muted' }, intro) : null,
    create
      ? h(
          'div',
          { class: 'toolbar' },
          action(create.label, () => formDialog({ ...create.form, submit: (v) => create.form.submit(v) }).then((x) => x && show())),
        )
      : null,
    table(columns, rows, empty ?? 'Nothing to show yet.', { tools: false }),
  );
}

/** POST helper that toasts and refreshes. */
export const post = (path, body, ok = 'Saved') => api('POST', path, { body: body ?? {} }).then((r) => (toast(ok), r));
export const textOrNull = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : String(v).trim());
