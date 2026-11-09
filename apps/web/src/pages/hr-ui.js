// Small helpers shared by the M12 screens (hr.js and hr-payroll.js): status badges, option lists, a month's first and last day.
import { api } from '../api.js';
import { badge } from '../ui.js';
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
  const r = await api('GET', `/hr/employees${query}`);
  return (r.items ?? []).map((e) => ({ value: e.id, label: `${e.code ?? ''} ${e.name}`.trim() }));
}
export const emptyToNull = (v) => (v === undefined || v === null || String(v).trim() === '' ? null : v);
