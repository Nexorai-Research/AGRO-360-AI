// Small helpers shared by the M12 screens (hr.js and hr-payroll.js): status badges, option lists, a month's first and last day.
import { api } from '../api.js';
import { badge, h } from '../ui.js';
import { plain } from './compliance-ui.js';

const KIND = {
  ACTIVE: 'ok',
  PRESENT: 'ok',
  APPROVED: 'ok',
  PAID: 'ok',
  PUBLISHED: 'ok',
  COMPLETED: 'ok',
  CLOSED: 'ok',
  ACTIVE_RULE: 'ok',
  DRAFT: 'warn',
  SUBMITTED: 'warn',
  CALCULATED: 'warn',
  HALF_DAY: 'warn',
  ON_LEAVE: 'warn',
  LEAVE: 'warn',
  OPEN: 'warn',
  RECOVERING: 'warn',
  PLANNED: 'warn',
  PARTLY_PAID: 'warn',
  GENERATED: 'warn',
  ABSENT: 'bad',
  REJECTED: 'bad',
  EXITED: 'off',
  CANCELLED: 'off',
  REVERSED: 'off',
  RETIRED: 'off',
};
export const hrst = (v) => badge(plain(v), KIND[v] ?? 'off');

/** First and last day of a YYYY-MM month. */
export function monthRange(period) {
  const [y, m] = period.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${period}-01`, to: `${period}-${String(last).padStart(2, '0')}` };
}

export async function branchOptions(blank = false) {
  const r = await api('GET', '/branches');
  const opts = (r.items ?? []).map((b) => ({ value: b.id, label: b.name }));
  return blank ? [{ value: '', label: 'All branches' }, ...opts] : opts;
}
export async function employeeOptions(query = '') {
  // only HR may list employees: for someone who approves leave or advances without that right the list is empty, and the screen still opens
  const r = await api('GET', `/hr/employees${query}`).catch((e) => {
    if (e.status === 403) return { items: [] };
    throw e;
  });
  return (r.items ?? []).map((e) => ({ value: e.id, label: `${e.code ?? ''} ${e.name}`.trim() }));
}
export const emptyToNull = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : v);

/** Today as YYYY-MM-DD in the browser's own calendar (what the person sees on the wall). */
const todayLocal = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const monthOf = (d) => d.slice(0, 7);

/**
 * A "Month-wise / Day-wise" switch for the HR reports. Month-wise shows a month picker, day-wise a date picker (never a future day).
 * `render({ mode, from, to, month, date })` draws the content for the chosen period; `extra` are further controls placed on the same row.
 * Returns { el, reload, value() } where value() is the period now chosen.
 */
export function rangeView(render, { extra = [], initialMode = 'month' } = {}) {
  const host = h('div');
  const today = todayLocal();
  const mode = h(
    'select',
    { 'aria-label': 'View' },
    h('option', { value: 'month', selected: initialMode === 'month' || null }, 'Month-wise'),
    h('option', { value: 'day', selected: initialMode === 'day' || null }, 'Day-wise'),
  );
  const month = h('input', { type: 'month', value: monthOf(today), max: monthOf(today), 'aria-label': 'Month', required: true });
  const date = h('input', { type: 'date', value: today, max: today, 'aria-label': 'Date', required: true });
  const monthLabel = h('label', {}, 'Month ', month);
  const dateLabel = h('label', {}, 'Date ', date);
  const value = () => {
    if (mode.value === 'day') return { mode: 'day', from: date.value, to: date.value, month: monthOf(date.value), date: date.value };
    return { mode: 'month', ...monthRange(month.value), month: month.value, date: null };
  };
  const sync = () => {
    monthLabel.hidden = mode.value === 'day';
    dateLabel.hidden = mode.value !== 'day';
  };
  const go = async () => {
    sync();
    // a cleared picker has nothing to look up: say what to do instead of asking the server about an empty date
    const v = value();
    if (!v.from || !v.to || (v.mode === 'month' && !month.value)) {
      host.replaceChildren(h('p', { class: 'muted' }, v.mode === 'day' ? 'Pick a date to see that day.' : 'Pick a month to see it.'));
      return;
    }
    host.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
    try {
      host.replaceChildren(...[await render(v)].filter(Boolean));
    } catch (e) {
      host.replaceChildren(h('p', { class: 'form-error' }, e.message));
    }
  };
  for (const el of [mode, month, date]) el.addEventListener('change', go);
  const el = h('div', {}, h('div', { class: 'toolbar' }, h('label', {}, 'View ', mode), monthLabel, dateLabel, ...extra.filter(Boolean)), host);
  go();
  return { el, reload: go, value };
}
