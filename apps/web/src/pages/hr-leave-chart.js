// M12 Leave: a column chart of the leave days taken or applied for, by Week, Month or Year, stacked by leave type. The figures come from the leave requests the server returns for the period on screen
// (approved and waiting requests count; rejected and cancelled ones are left out). Weekly-off days inside a request are not leave days, the same rule the server uses for the balance.
// The page runs under a strict style policy, so every colour is a CSS class (lc-s0...), never an inline style.
import { api, qs } from '../api.js';
import { h } from '../ui.js';
import { plain } from './compliance-ui.js';
import { emptyState } from './report-kit.js';

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  for (const k of kids) if (k) el.append(typeof k === 'string' ? document.createTextNode(k) : k);
  return el;
};

const DAY = 86_400_000;
const DAY_NAMES = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const SERIES = 6; // colours lc-s0 ... lc-s5; more leave types than that share the last one

const utc = (d) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)));
const iso = (ms) => new Date(ms).toISOString().slice(0, 10);
const todayLocal = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const trim = (n) => String(Math.round(n * 100) / 100);

/** Pure: the columns of a view and the dates they cover. view: week | month | year; anchor: any date inside the period. */
export function leaveBuckets(view, anchor) {
  if (view === 'week') {
    const start = utc(anchor) - ((new Date(utc(anchor)).getUTCDay() + 6) % 7) * DAY; // the Monday
    const cols = Array.from({ length: 7 }, (_, i) => {
      const d = iso(start + i * DAY);
      return {
        key: d,
        label: `${DAY_NAMES[new Date(start + i * DAY).getUTCDay()].slice(0, 1)}${DAY_NAMES[new Date(start + i * DAY).getUTCDay()].slice(1).toLowerCase()} ${d.slice(8)}`,
        from: d,
        to: d,
      };
    });
    const first = cols[0].from;
    const last = cols[6].to;
    return {
      cols,
      from: first,
      to: last,
      title: `${first.slice(8)} ${MONTHS[Number(first.slice(5, 7)) - 1]} to ${last.slice(8)} ${MONTHS[Number(last.slice(5, 7)) - 1]} ${last.slice(0, 4)}`,
    };
  }
  if (view === 'month') {
    const y = Number(anchor.slice(0, 4));
    const m = Number(anchor.slice(5, 7));
    const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const cols = Array.from({ length: n }, (_, i) => {
      const d = `${anchor.slice(0, 7)}-${String(i + 1).padStart(2, '0')}`;
      return { key: d, label: String(i + 1), from: d, to: d };
    });
    return { cols, from: cols[0].from, to: cols[n - 1].to, title: `${MONTHS[m - 1]} ${y}` };
  }
  const y = anchor.slice(0, 4);
  const cols = MONTHS.map((name, i) => {
    const mm = String(i + 1).padStart(2, '0');
    const last = new Date(Date.UTC(Number(y), i + 1, 0)).getUTCDate();
    return { key: `${y}-${mm}`, label: name, from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, '0')}` };
  });
  return { cols, from: `${y}-01-01`, to: `${y}-12-31`, title: y };
}

/** Pure: moves the anchor one period back (-1) or forward (+1). */
export function shiftAnchor(view, anchor, step) {
  if (view === 'week') return iso(utc(anchor) + step * 7 * DAY);
  const y = Number(anchor.slice(0, 4));
  const m = Number(anchor.slice(5, 7));
  if (view === 'month') {
    const t = new Date(Date.UTC(y, m - 1 + step, 1));
    return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-01`;
  }
  return `${y + step}-01-01`;
}

/**
 * Pure: leave days per column and leave type. requests: [{ fromDate, toDate, halfDay, days, status, leaveTypeId, leaveType }]. Only APPROVED and SUBMITTED requests count.
 * Returns { rows: [{ ...col, total, byType: { typeId: { name, approved, pending } } }], types: [{ id, name }], total }.
 */
export function leaveSeries(requests, cols, weeklyOff = []) {
  const live = (requests ?? []).filter((r) => r.status === 'APPROVED' || r.status === 'SUBMITTED');
  const perDay = new Map(); // date -> typeId -> { approved, pending }
  const names = new Map();
  for (const r of live) {
    names.set(r.leaveTypeId, r.leaveType ?? r.typeName ?? 'Leave');
    const from = utc(r.fromDate);
    const to = utc(r.toDate);
    for (let t = from; t <= to; t += DAY) {
      const d = iso(t);
      const off = weeklyOff.includes(DAY_NAMES[new Date(t).getUTCDay()]);
      const amount = r.halfDay ? (off ? 0 : 0.5) : off ? 0 : 1;
      if (!amount) continue;
      const byType = perDay.get(d) ?? new Map();
      const cell = byType.get(r.leaveTypeId) ?? { approved: 0, pending: 0 };
      if (r.status === 'APPROVED') cell.approved += amount;
      else cell.pending += amount;
      byType.set(r.leaveTypeId, cell);
      perDay.set(d, byType);
    }
  }
  let total = 0;
  const used = new Set();
  const rows = cols.map((c) => {
    const byType = {};
    let sum = 0;
    for (let t = utc(c.from); t <= utc(c.to); t += DAY) {
      for (const [id, cell] of perDay.get(iso(t)) ?? []) {
        const x = (byType[id] ??= { name: names.get(id), approved: 0, pending: 0 });
        x.approved += cell.approved;
        x.pending += cell.pending;
        sum += cell.approved + cell.pending;
        used.add(id);
      }
    }
    total += sum;
    return { ...c, total: sum, byType };
  });
  return { rows, types: [...used].map((id) => ({ id, name: names.get(id) })).sort((a, b) => a.name.localeCompare(b.name)), total };
}

/** The tooltip / screen-reader text of one column. */
export function columnText(row, view) {
  const head = view === 'month' ? `${row.from}` : row.label;
  if (!row.total) return `${head}: no leave`;
  const parts = Object.values(row.byType).map((x) => {
    const state = [x.approved ? `${trim(x.approved)} approved` : '', x.pending ? `${trim(x.pending)} waiting` : ''].filter(Boolean).join(', ');
    return `${x.name} ${trim(x.approved + x.pending)} (${state})`;
  });
  return `${head}: ${trim(row.total)} leave day${row.total === 1 ? '' : 's'}. ${parts.join('; ')}`;
}

function drawChart(series, view) {
  const rows = series.rows;
  const max = Math.max(1, ...rows.map((r) => r.total));
  const step = Math.max(1, Math.ceil(max / 4));
  const top = step * Math.ceil(max / step);
  const W = 640;
  const H = 250;
  const L = 40;
  const T = 14;
  const B = 34;
  const plotW = W - L - 10;
  const plotH = H - T - B;
  const slot = plotW / rows.length;
  const bw = Math.min(34, slot * 0.64);
  const y = (v) => T + (1 - v / top) * plotH;
  const colour = new Map(series.types.map((t, i) => [t.id, `lc-s${Math.min(i, SERIES - 1)}`]));
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg lc-svg', role: 'img', 'aria-label': 'Leave days taken or applied for' });
  for (let v = 0; v <= top; v += step)
    g.append(
      svg('line', { x1: L, x2: W - 8, y1: y(v), y2: y(v), class: 'chart-grid' }),
      svg('text', { x: L - 8, y: y(v) + 4, class: 'chart-axis', 'text-anchor': 'end' }, String(v)),
    );
  const every = rows.length > 20 ? 5 : rows.length > 12 ? 2 : 1; // dense month labels: 1, 5, 10 ...
  rows.forEach((r, i) => {
    const cx = L + slot * i + slot / 2;
    let base = 0;
    const col = svg('g', { class: 'lc-col', tabindex: '0', role: 'img', 'aria-label': columnText(r, view) }, svg('title', {}, columnText(r, view)));
    col.append(svg('rect', { x: cx - slot / 2, y: T, width: slot, height: plotH, class: 'lc-hit' }));
    for (const t of series.types) {
      const c = r.byType[t.id];
      const v = c ? c.approved + c.pending : 0;
      if (!v) continue;
      col.append(
        svg('rect', { x: cx - bw / 2, y: y(base + v), width: bw, height: Math.max(1, y(base) - y(base + v)), rx: 2, class: `lc-bar ${colour.get(t.id)}` }),
      );
      base += v;
    }
    if (r.total) col.append(svg('text', { x: cx, y: y(r.total) - 4, class: 'chart-val', 'text-anchor': 'middle' }, trim(r.total)));
    g.append(col);
    if (view !== 'month' || i === 0 || (i + 1) % every === 0)
      g.append(svg('text', { x: cx, y: H - B + 16, class: 'chart-axis', 'text-anchor': 'middle' }, r.label));
  });
  g.append(svg('line', { x1: L, x2: W - 8, y1: y(0), y2: y(0), class: 'chart-zero' }));
  return { g, colour };
}

/**
 * The chart card for the Leave tab. `types` are the configured leave types (for the yearly quota note). It fetches the requests of the period on screen each time the view or the period changes.
 * `weeklyOff` is the franchise's weekly-off days (MON...SUN); empty when the person may not read the setting.
 */
export function leaveChart({ types = [], weeklyOff = [], onData } = {}) {
  let view = 'month';
  let anchor = todayLocal();
  const body = h('div', { class: 'lc-body' });
  const title = h('strong', { class: 'lc-title' });
  const viewSel = h(
    'select',
    { 'aria-label': 'Chart period' },
    h('option', { value: 'week' }, 'Week'),
    h('option', { value: 'month', selected: true }, 'Month'),
    h('option', { value: 'year' }, 'Year'),
  );
  const move = (step) => {
    anchor = shiftAnchor(view, anchor, step);
    load();
  };
  const prev = h('button', { type: 'button', class: 'btn small', 'aria-label': 'Previous period', onClick: () => move(-1) }, '‹');
  const next = h('button', { type: 'button', class: 'btn small', 'aria-label': 'Next period', onClick: () => move(1) }, '›');
  const thisBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn small',
      onClick: () => {
        anchor = todayLocal();
        load();
      },
    },
    'Today',
  );
  viewSel.addEventListener('change', () => {
    view = viewSel.value;
    load();
  });
  let token = 0;
  async function load() {
    const mine = ++token;
    const b = leaveBuckets(view, anchor);
    title.textContent = b.title;
    body.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
    onData?.(null, b);
    try {
      const r = await api('GET', `/hr/leaves${qs({ from: b.from, to: b.to })}`);
      if (mine !== token) return; // a newer choice was made while this one loaded
      const series = leaveSeries(r.items ?? [], b.cols, weeklyOff);
      onData?.(series, b);
      if (!series.total) {
        body.replaceChildren(
          emptyState(
            'activity',
            `No leave in ${b.title}`,
            'Nobody has taken or applied for leave in this period, so there is nothing to draw.',
            'Use Apply for leave below, or pick another week, month or year.',
          ),
        );
        return;
      }
      const { g, colour } = drawChart(series, view);
      const legend = h(
        'ul',
        { class: 'lc-legend' },
        series.types.map((t) => h('li', {}, h('span', { class: `lc-sw ${colour.get(t.id)}`, 'aria-hidden': 'true' }), t.name)),
      );
      const quota =
        view === 'year'
          ? h(
              'p',
              { class: 'muted' },
              'Days taken in the year (approved and waiting): ',
              series.types
                .map((t) => {
                  const days = series.rows.reduce((s, r) => s + ((r.byType[t.id]?.approved ?? 0) + (r.byType[t.id]?.pending ?? 0)), 0);
                  const q = types.find((x) => x.id === t.id)?.yearlyQuota;
                  return `${t.name} ${trim(days)}${q ? ` (quota ${trim(Number(q))} per person)` : ''}`;
                })
                .join(' · '),
            )
          : null;
      // quota is null outside the Year view; replaceChildren would print a null as the word "null", so it is left out
      body.replaceChildren(
        ...[
          h('div', { class: 'chart-wrap' }, g),
          legend,
          h('p', { class: 'muted' }, 'Approved and waiting requests are counted; rejected and cancelled ones are not. Weekly-off days are not leave.'),
          quota,
        ].filter(Boolean),
      );
    } catch (e) {
      if (mine !== token) return;
      body.replaceChildren(h('p', { class: 'form-error' }, e.message));
      onData?.({ error: e.message }, b);
    }
  }
  const el = h(
    'section',
    { class: 'card lc-card' },
    h('h3', {}, 'Leave taken and applied for'),
    h('div', { class: 'toolbar' }, h('label', {}, 'Show ', viewSel), prev, title, next, thisBtn),
    body,
  );
  load();
  return { el, reload: load };
}

export const leaveTypeLabel = (l) => l.leaveType ?? l.typeName ?? plain(l.leaveTypeId);
