// Small helpers shared by the M10 screens (finance.js and finance-ops.js): figures, status badges, the wide dialog and the lists the forms need.
import { api } from '../api.js';
import { badge, formDialog, h, money as baseMoney } from '../ui.js';

export const money = baseMoney; // the one shared formatter (ui.js), re-exported for the screens that already import it from here
export const amt = (v) => h('span', { class: 'num' }, money(v));
export const localDay = (d = new Date()) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
/** replaceChildren turns a null into the text "null"; leave the holes out. */
export const put = (host, ...kids) => host.replaceChildren(...kids.filter(Boolean));
export const plain = (s) => String(s).replace(/_/g, ' ').toLowerCase();
/** FINALIZED -> "Finalized", PENDING_APPROVAL -> "Pending Approval": Title Case for people. */
export const titleCase = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase());
/** Summary cards: [{ title, value, note?, tone? ('warn' | 'bad' | 'ok') }]. */
export const kpiGrid = (cards) =>
  h(
    'div',
    { class: 'kpi-grid' },
    cards.map((c) =>
      h(
        'div',
        { class: `kpi-card${c.tone ? ` ${c.tone}` : ''}` },
        h('div', { class: 'kpi-title' }, c.title),
        h('div', { class: 'kpi-value' }, c.value),
        c.note ? h('div', { class: 'kpi-note muted small' }, c.note) : null,
      ),
    ),
  );
/** From / To date boxes that can never be in the future, with From never after To. onChange runs after each valid change. */
export function dateRangeInputs({ from, to, onChange }) {
  const a = h('input', { type: 'date', value: from, max: to || localDay(), 'aria-label': 'From date' });
  const b = h('input', { type: 'date', value: to, min: from || null, max: localDay(), 'aria-label': 'To date' });
  a.addEventListener('change', () => {
    b.min = a.value || '';
    onChange?.(a.value, b.value);
  });
  b.addEventListener('change', () => {
    a.max = b.value && b.value < localDay() ? b.value : localDay();
    onChange?.(a.value, b.value);
  });
  return { from: a, to: b };
}
const KIND = {
  POSTED: 'ok',
  APPROVED: 'ok',
  PAID: 'ok',
  MATCHED: 'ok',
  RECONCILED: 'ok',
  RESOLVED: 'ok',
  DRAFT: 'warn',
  SUBMITTED: 'warn',
  PENDING_APPROVAL: 'warn',
  SUGGESTED: 'warn',
  ACKNOWLEDGED: 'warn',
  OPEN: 'bad',
  UNMATCHED: 'bad',
  REJECTED: 'bad',
  REVERSED: 'off',
  CANCELLED: 'off',
  SUPERSEDED: 'off',
  S1: 'bad',
  S2: 'warn',
  S3: 'off',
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

export const loadBase = async () => {
  const [accounts, costCentres, branches] = await Promise.all([
    api('GET', '/finance/accounts?active=true'),
    api('GET', '/finance/cost-centres?active=true'),
    api('GET', '/branches').catch(() => ({ items: [] })),
  ]);
  return { accounts: accounts.items, costCentres: costCentres.items, branches: branches.items };
};
export const acctOptions = (list) => list.map((a) => ({ value: a.id, label: `${a.code} - ${a.name}` }));

/** A dialog that asks for one written reason before it runs `submit`. */
export const ask = (title, fieldLabel, submit, intro) =>
  formDialog({ title, intro, fields: [{ name: 'reason', label: fieldLabel, type: 'textarea', required: true }], submit });
