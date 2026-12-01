// User Application Observability: how each franchise and each user really uses the application (web screens, API calls, background jobs, mobile devices), where it is slow or failing,
// the path a user took through the system and a performance profile to prepare a conversation with a specific user. Franchise administrators see their own franchise; the platform
// operator sees every franchise. The API decides who may read what; this file only draws it. Data is kept 90 days.
import { dateLocales } from '../i18n.js';
import { api, qs } from '../api.js';
import { axisLabelAt } from '../chart-model.js';
import { action, badge, confirmDialog, fmtDate, formDialog, h, iconAction, liveSearch, onPlatform, page, table, toast, viewDialog } from '../ui.js';
import { ico } from '../icons.js';
import { asTheyCome, bar, barShare, byRank, isSequence, rankColour, scaleBars } from '../bar-shape.js';

const nf = new Intl.NumberFormat();
const num = (v) => (v === null || v === undefined ? '-' : nf.format(v));
const ms = (v) => (v === null || v === undefined ? '-' : `${nf.format(v)} ms`);
const when = (iso) => (onPlatform() ? fmtDate(iso) : iso ? new Date(iso).toLocaleString(dateLocales(), { dateStyle: 'medium', timeStyle: 'short' }) : '-');
const dayOf = (iso) => new Date(iso).toLocaleDateString(dateLocales(), { weekday: 'short', day: 'numeric', month: 'short' });
const hm = (iso) => new Date(iso).toLocaleTimeString(dateLocales(), { hour: '2-digit', minute: '2-digit' });
function ago(iso) {
  if (!iso) return 'never';
  const d = Math.floor((Date.now() - Date.parse(iso)) / 86_400_000);
  if (d <= 0) {
    const hrs = Math.floor((Date.now() - Date.parse(iso)) / 3_600_000);
    return hrs <= 0 ? 'just now' : `${hrs} h ago`;
  }
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export const OBSERVABILITY_NAME = 'User Application Observability';
const DAY_CHOICES = [7, 14, 30, 60, 90];
// the screen a request belongs to, by the first part of its address; the address itself stays in the hover text (AUX-124)
const SCREEN = {
  auth: 'Sign-in',
  me: 'My account',
  users: 'Users',
  roles: 'Roles & permissions',
  audit: 'Audit trail',
  documents: 'Documents',
  settings: 'Settings',
  branches: 'Settings > Branches',
  warehouses: 'Settings > Warehouses',
  products: 'Products',
  'price-lists': 'Products > Price lists',
  labels: 'Products > Labels',
  inventory: 'Inventory',
  procurement: 'Purchases',
  sales: 'Sales',
  customers: 'Customers',
  credit: 'Collections',
  complaints: 'Complaints',
  villages: 'Villages',
  finance: 'Accounting',
  gst: 'Compliance & tax',
  compliance: 'Compliance & tax',
  ai: 'AI & intelligence',
  assistant: 'AI assistant',
  reports: 'Reports',
  hr: 'Staff & payroll',
  integration: 'Integrations',
  reporting: 'Reports',
};
export const screenOf = (route) => {
  const first = String(route ?? '')
    .replace(/^\/?(api\/v1\/)?/, '')
    .replace(/^#\//, '')
    .split('/')[0];
  return SCREEN[first] ?? route;
};
const ADOPTION_KIND = { ACTIVE: 'ok', LIGHT: 'warn', AT_RISK: 'warn', DORMANT: 'bad', NEVER: 'off', NEW: 'off' }; // an account never used is grey, not an alarm (AUX-125)
const ADOPTION_LABEL = { ACTIVE: 'Active', LIGHT: 'Light use', AT_RISK: 'At risk', DORMANT: 'Dormant', NEVER: 'Never used', NEW: 'New account' };
const SURFACE = {
  WEB: { label: 'Website', note: 'Screens opened in the browser' },
  API: { label: 'APIs', note: 'Calls the application made to the server' },
  WORKER: { label: 'Workers', note: 'Background jobs run for the franchise' },
  MOBILE: { label: 'Mobile', note: 'Phones, tablets and the installed app' },
};
const adoptionBadge = (a) => badge(ADOPTION_LABEL[a] ?? a, ADOPTION_KIND[a] ?? 'off');
const sevKind = { info: 'off', warn: 'warn', bad: 'bad' };

// the period on screen: the last N days, or a chosen range (from / to, inclusive calendar days)
let remembered = { days: 30, from: null, to: null };
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const isCustom = () => Boolean(remembered.from && remembered.to);
/** The query the API takes for the period on screen. */
const windowQs = () => (isCustom() ? { from: remembered.from, to: remembered.to } : { days: remembered.days });
const shortDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(dateLocales(), { month: 'short', day: '2-digit' });
const longDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString(dateLocales(), { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

function tile(label, value, note, kind, { onClick, hint, active } = {}) {
  const kids = [
    h('span', { class: 'tile-label' }, label, onClick ? h('span', { class: 'tile-go', 'aria-hidden': 'true' }, ' \u203a') : null),
    h('span', { class: 'tile-value num' }, String(value)),
    note ? h('span', { class: 'muted small' }, note) : null,
  ];
  if (!onClick) return h('div', { class: `tile obs-tile${kind ? ` ${kind}` : ''}` }, ...kids);
  // a card that does something is a button: it can be reached with the keyboard and says what it will do
  return h(
    'button',
    {
      type: 'button',
      class: `tile obs-tile interactive${kind ? ` ${kind}` : ''}${active ? ' selected' : ''}`,
      title: hint ?? null,
      'aria-pressed': active ? 'true' : 'false',
      onClick,
    },
    ...kids,
  );
}

/** Horizontal bars from one common zero. `rows` = [{ label, value, note }]. */
/**
 * A small floating tooltip kept inside `wrap` (which must be positioned). show(lines, event, target) fills and places it near the pointer, or above the target for the keyboard; hide() removes it.
 * Positioned with the style properties (allowed by the page's style policy), never with inline style markup.
 */
function floatTip(wrap) {
  const tip = h('div', { class: 'obs-tip', role: 'status', hidden: true });
  wrap.append(tip);
  return {
    show(lines, e, target) {
      tip.replaceChildren(...lines.map((l, i) => (i === 0 ? h('strong', {}, l) : h('span', {}, l))));
      tip.hidden = false;
      const box = wrap.getBoundingClientRect();
      const t = target?.getBoundingClientRect();
      const x = e?.clientX ?? (t ? t.left + t.width / 2 : box.left + box.width / 2);
      const y = e?.clientY ?? (t ? t.top : box.top);
      tip.style.left = `${Math.max(4, Math.min(box.width - tip.offsetWidth - 4, x - box.left - tip.offsetWidth / 2))}px`;
      tip.style.top = `${Math.max(0, y - box.top - tip.offsetHeight - 12)}px`;
    },
    hide() {
      tip.hidden = true;
    },
  };
}

function bars(rows, { empty = 'Nothing yet.', onPick, hint, tip } = {}) {
  if (!rows.length) return h('p', { class: 'empty' }, empty);
  const max = Math.max(1, ...rows.map((r) => r.value));
  const ordered = isSequence(rows.map((r) => r.label)) ? asTheyCome(rows) : byRank(rows, (r) => r.value);
  const wrap = h('div', { class: 'bars obs-hover-wrap' });
  const t = floatTip(wrap);
  scaleBars(
    wrap,
    rows.map((r) => r.note ?? num(r.value)),
  );
  wrap.prepend(
    ...ordered.map(({ row: r, step }) => {
      const row = h(
        'div',
        {
          class: `bar-row obs-hot${onPick ? ' clickable' : ''}`,
          ...(onPick
            ? {
                role: 'button',
                tabindex: 0,
                title: hint ? hint(r) : null,
                onClick: () => onPick(r),
                onKeydown: (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onPick(r)),
              }
            : { tabindex: 0 }),
        },
        h('span', { class: 'bar-label', title: r.label }, r.label),
        h(
          'span',
          { class: 'hb-track', role: 'img', 'aria-label': `${r.label}: ${r.value}` },
          bar(h('span', { class: 'hb-fill' }), barShare(r.value, max)),
          h('span', { class: 'bar-val num' }, r.note ?? num(r.value)),
        ),
      );
      // the exact figures on hover and on keyboard focus; the native title of a clickable row would show a second, plain tooltip on top, so the custom one replaces it
      const lines = tip ? tip(r) : [r.label, r.note ?? num(r.value)];
      row.addEventListener('pointermove', (e) => t.show(lines, e, row));
      row.addEventListener('pointerleave', () => t.hide());
      row.addEventListener('focus', () => t.show(lines, null, row));
      row.addEventListener('blur', () => t.hide());
      row.removeAttribute('title');
      return rankColour(row, step);
    }),
  );
  return wrap;
}

const monthStart = (iso) => `${iso.slice(0, 8)}01`;
const addDays = (iso, n) => localDay(new Date(new Date(`${iso}T00:00:00`).getTime() + n * 86_400_000));
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** What the period button says: "Last 30 days", or the chosen dates. */
const periodLabel = () =>
  isCustom()
    ? remembered.from === remembered.to
      ? longDay(remembered.from)
      : `${shortDay(remembered.from)} – ${longDay(remembered.to)}`
    : `Last ${remembered.days} days`;

/**
 * The period chooser: a button that opens a panel with quick choices (today, last 7 / 30 / 90 days, this month, last month), a calendar to click a start and an end day on, and two date
 * boxes to type them. Only the days the activity is kept for (90 days up to today) can be chosen. onChange({ days, from, to }): from / to are set for a chosen range and null for
 * "the last N days".
 */
function rangePicker(onChange) {
  const today = localDay();
  const earliest = addDays(today, -89);
  let start = isCustom() ? remembered.from : null;
  let end = isCustom() ? remembered.to : null;
  let hover = null;
  let shown = new Date(`${monthStart(end ?? today)}T00:00:00`);
  const btn = h(
    'button',
    { type: 'button', class: 'btn obs-picker-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' },
    ico('calendar'),
    h('span', {}, periodLabel()),
    h('span', { 'aria-hidden': 'true' }, '\u25be'),
  );
  const panel = h('div', { class: 'obs-picker-panel', role: 'dialog', 'aria-label': 'Choose a period', hidden: true });
  const box = h('div', { class: 'obs-picker' }, btn, panel);

  const lastMonthEnd = addDays(monthStart(today), -1);
  const PRESETS = [
    ['Today', { from: today, to: today }],
    ['Last 7 days', { days: 7 }],
    ['Last 30 days', { days: 30 }],
    ['Last 90 days', { days: 90 }],
    ['This month', { from: monthStart(today), to: today }],
    ['Last month', { from: monthStart(lastMonthEnd) < earliest ? earliest : monthStart(lastMonthEnd), to: lastMonthEnd }],
  ].filter(([, w]) => !w.to || w.to >= earliest);
  const isPreset = ([, w]) => (w.days ? !isCustom() && remembered.days === w.days : isCustom() && remembered.from === w.from && remembered.to === w.to);
  const choose = (w) => {
    close();
    onChange({ days: w.days ?? remembered.days, from: w.from ?? null, to: w.to ?? null });
  };
  const inRange = (d) => {
    const hi = end ?? hover;
    return start && hi ? (d >= start && d <= hi) || (d >= hi && d <= start) : d === start;
  };
  const pickDay = (d) => {
    if (!start || end) [start, end] = [d, null];
    else if (d < start) [start, end] = [d, start];
    else end = d;
    paint();
  };
  function paint() {
    const y = shown.getFullYear();
    const m = shown.getMonth();
    const lead = new Date(y, m, 1).getDay();
    const count = new Date(y, m + 1, 0).getDate();
    const cells = [
      ...Array.from({ length: lead }, () => h('span', { class: 'cal-blank' })),
      ...Array.from({ length: count }, (_, i) => {
        const d = localDay(new Date(y, m, i + 1));
        const off = d < earliest || d > today;
        return h(
          'button',
          {
            type: 'button',
            class: `cal-day${inRange(d) ? ' in' : ''}${d === start || d === end ? ' edge' : ''}${d === today ? ' today' : ''}`,
            disabled: off ? true : null,
            'aria-pressed': d === start || d === end ? 'true' : 'false',
            'aria-label': longDay(d),
            onClick: () => pickDay(d),
            onPointerenter: () => start && !end && !off && ((hover = d), paintRange()),
          },
          String(i + 1),
        );
      }),
    ];
    const first = h('input', {
      type: 'date',
      value: start ?? '',
      min: earliest,
      max: today,
      'aria-label': 'From date',
      onChange: (e) => (
        (start = e.target.value || null),
        end && start && start > end && (end = start),
        (shown = start ? new Date(`${monthStart(start)}T00:00:00`) : shown),
        paint()
      ),
    });
    const last = h('input', {
      type: 'date',
      value: end ?? '',
      min: earliest,
      max: today,
      'aria-label': 'To date',
      onChange: (e) => ((end = e.target.value || null), start && end && end < start && (start = end), paint()),
    });
    panel.replaceChildren(
      h(
        'div',
        { class: 'obs-picker-body' },
        h(
          'ul',
          { class: 'obs-presets' },
          PRESETS.map((pr) => h('li', {}, h('button', { type: 'button', class: isPreset(pr) ? 'on' : '', onClick: () => choose(pr[1]) }, pr[0]))),
        ),
        h(
          'div',
          { class: 'cal' },
          h(
            'div',
            { class: 'cal-head' },
            h(
              'button',
              {
                type: 'button',
                class: 'btn small',
                'aria-label': 'Previous month',
                disabled: new Date(y, m, 1) <= new Date(`${monthStart(earliest)}T00:00:00`) ? true : null,
                onClick: () => ((shown = new Date(y, m - 1, 1)), paint()),
              },
              '\u2039',
            ),
            h('strong', {}, `${MONTH_NAMES[m]} ${y}`),
            h(
              'button',
              {
                type: 'button',
                class: 'btn small',
                'aria-label': 'Next month',
                disabled: new Date(y, m + 1, 1) > new Date(`${monthStart(today)}T00:00:00`) ? true : null,
                onClick: () => ((shown = new Date(y, m + 1, 1)), paint()),
              },
              '\u203a',
            ),
          ),
          h(
            'div',
            { class: 'cal-week' },
            ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map((d) => h('span', {}, d)),
          ),
          h('div', { class: 'cal-grid' }, cells),
        ),
      ),
      h(
        'div',
        { class: 'obs-picker-foot' },
        h('label', {}, 'From ', first),
        h('label', {}, 'To ', last),
        h(
          'span',
          { class: 'obs-picker-actions' },
          h('button', { type: 'button', class: 'btn small', onClick: close }, 'Cancel'),
          h(
            'button',
            {
              type: 'button',
              class: 'btn small primary',
              onClick: () => {
                if (!start) return toast('Pick a start day on the calendar, or choose one of the quick choices', 'err');
                choose({ from: start, to: end ?? start });
              },
            },
            'Apply',
          ),
        ),
      ),
    );
  }
  // the highlight follows the pointer between two clicks without redrawing the whole panel (which would drop the hover)
  function paintRange() {
    panel.querySelectorAll('.cal-day').forEach((b) => {
      const d = localDay(new Date(shown.getFullYear(), shown.getMonth(), Number(b.textContent)));
      b.classList.toggle('in', Boolean(inRange(d)));
    });
  }
  const away = (e) => !box.contains(e.target) && close();
  const key = (e) => e.key === 'Escape' && (close(), btn.focus());
  function close() {
    panel.hidden = true;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', away);
    document.removeEventListener('keydown', key);
  }
  btn.addEventListener('click', () => {
    if (!panel.hidden) return close();
    [start, end, hover] = [isCustom() ? remembered.from : null, isCustom() ? remembered.to : null, null];
    shown = new Date(`${monthStart(end ?? today)}T00:00:00`);
    paint();
    panel.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
  });
  return box;
}

/** onChange({ days, from, to }): from / to are set for a chosen range and null for "the last N days". `custom: false` keeps the plain "last N days" list (one person's page only knows days). */
function rangeBar(onChange, extra, { custom: allowCustom = true } = {}) {
  if (allowCustom) return h('div', { class: 'toolbar obs-toolbar' }, rangePicker(onChange), extra);
  const custom = false;
  const today = localDay();
  const earliest = localDay(new Date(Date.now() - 89 * 86_400_000));
  const from = h('input', { type: 'date', value: remembered.from ?? earliest, min: earliest, max: today, 'aria-label': 'From date' });
  const to = h('input', { type: 'date', value: remembered.to ?? today, min: earliest, max: today, 'aria-label': 'To date' });
  const apply = h('button', { type: 'button', class: 'btn small primary' }, 'Apply');
  const box = h('span', { class: 'obs-custom', hidden: !custom || null }, h('label', {}, 'From ', from), h('label', {}, 'To ', to), apply);
  // From never after To, neither in the future
  from.addEventListener('change', () => (to.min = from.value || earliest));
  to.addEventListener('change', () => (from.max = to.value || today));
  apply.addEventListener('click', () => {
    if (!from.value || !to.value) return toast('Choose both dates', 'err');
    if (from.value > to.value) return toast('The start date cannot be after the end date', 'err');
    onChange({ days: remembered.days, from: from.value, to: to.value });
  });
  return h(
    'div',
    { class: 'toolbar obs-toolbar' },
    h(
      'label',
      { class: 'obs-range' },
      h('span', { class: 'muted small' }, 'Period'),
      h(
        'select',
        {
          'aria-label': 'Period',
          onChange: (e) => {
            if (e.target.value === 'custom') return (box.hidden = false);
            box.hidden = true;
            onChange({ days: Number(e.target.value), from: null, to: null });
          },
        },
        DAY_CHOICES.map((d) => h('option', { value: d, selected: (!custom && d === remembered.days) || null }, `Last ${d} days`)),
        allowCustom ? h('option', { value: 'custom', selected: custom || null }, 'Custom range...') : null,
      ),
    ),
    box,
    extra,
  );
}

function surfaceCards(surfaces, onPick) {
  const by = new Map(surfaces.map((s) => [s.surface, s]));
  return h(
    'div',
    { class: 'obs-surfaces' },
    ['WEB', 'API', 'WORKER', 'MOBILE'].map((k) => {
      const s = by.get(k);
      return h(
        onPick ? 'button' : 'div',
        {
          class: `obs-surface${s ? '' : ' idle'}${onPick ? ' interactive' : ''}`,
          ...(onPick ? { type: 'button', title: `Show the people who use ${SURFACE[k].label}`, onClick: () => onPick(k) } : {}),
        },
        h('strong', {}, SURFACE[k].label),
        h('span', { class: 'num obs-big' }, s ? num(s.events) : '0'),
        h(
          'span',
          { class: 'muted small' },
          s ? `${num(s.users)} user${s.users === 1 ? '' : 's'} · ${num(s.errors)} errors · ${num(s.warnings)} warnings` : 'No activity',
        ),
        h('span', { class: 'muted small' }, SURFACE[k].note),
      );
    }),
  );
}

function dailyTable(daily, onDay) {
  return h(
    'details',
    { class: 'obs-details' },
    h('summary', {}, 'Show the daily figures as a table'),
    onDay ? h('p', { class: 'muted small' }, 'Click a day for its breakdown.') : null,
    table(
      [
        { title: 'Day', render: (d) => (onPlatform() ? fmtDate(d.day) : d.day) },
        { title: 'Events', render: (d) => num(d.events) },
        { title: 'Active users', render: (d) => num(d.users) },
        { title: 'Errors', render: (d) => num(d.errors) },
        { title: 'Warnings', render: (d) => num(d.warnings) },
      ],
      [...daily].reverse(),
      'No activity yet.',
      { tools: false, pager: true, pageSize: 10, ...(onDay ? { onRow: (d) => onDay(d) } : {}) },
    ),
  );
}

const SCREEN_NAMES = {
  home: 'Home',
  account: 'My account',
  sales: 'Sales',
  module: 'Modules',
  products: 'Products',
  customers: 'Customers',
  inventory: 'Inventory',
  collections: 'Collections',
  documents: 'Documents',
  'audit-log': 'Audit trail',
  audit: 'Audit trail',
  purchase: 'Purchase',
  users: 'Users',
  roles: 'Roles & permissions',
  settings: 'Settings',
  security: 'Security centre',
  reports: 'Reports & analytics',
  observability: 'User application observability',
  complaints: 'Complaints',
  'customer-tools': 'Customer tools',
  finance: 'Finance',
  compliance: 'Compliance',
  hr: 'Staff & payroll',
  ai: 'AI & intelligence',
};
/** "/audit-log" -> "Audit trail": a screen is named the way the menu names it; an API route (/sales/invoices) keeps its path. */
const screenName = (route) => {
  const slug = String(route ?? '').replace(/^\//, '');
  if (SCREEN_NAMES[slug]) return SCREEN_NAMES[slug];
  if (!onPlatform())
    return slug.includes('/') || slug.includes(':') ? String(route) : slug.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase()) || String(route);
  if (slug.includes(':')) return String(route);
  if (slug === 'me') return 'My profile';
  const WORDS = { ai: 'AI', me: 'My profile' };
  const plain = (part) => WORDS[part] ?? part.replace(/[-_]/g, ' ').replace(/^./, (c) => c.toUpperCase());
  return slug.split('/').filter(Boolean).map(plain).join(' › ') || String(route);
};
const HTTP_MEANING = {
  400: ['Bad request', 'The request had missing or invalid details.', 'Check the values entered on that screen, or the file that was imported.'],
  401: ['Not signed in', 'The sign-in had expired or was missing.', 'Sign in again.'],
  403: ['Forbidden', 'The person did not have permission for this action.', 'Check the role, or ask an approver to do it.'],
  404: ['Not found', 'The record or page asked for does not exist.', 'Check the link or the record.'],
  409: [
    'Conflict',
    'The action clashed with the current state (a duplicate, or the record changed meanwhile).',
    'Refresh and try again; check for a duplicate record.',
  ],
  422: [
    'Rejected by the rules',
    'The request arrived but the data or a business rule was refused.',
    'Read the message shown to the user and correct the entry.',
  ],
  429: ['Too many requests', 'Too many calls were made in a short time.', 'Wait a moment and try again.'],
  500: ['Server error', 'Something unexpected failed on the server while handling the request.', 'Report it to support with the time and screen.'],
  503: [
    'Service unavailable',
    'The server or a service behind it (for example the AI assistant) could not answer just then.',
    'Try again shortly; if it repeats, report it to support.',
  ],
};
const statusMeaning = (status) => (status === 403 && onPlatform() ? ['No permission', ...HTTP_MEANING[403].slice(1)] : HTTP_MEANING[status]);
const meaningOf = (i) =>
  (i.status ? statusMeaning(i.status) : null) ??
  (i.slow ? ['Slow to appear', 'The screen or call took longer than 2 seconds to answer.', 'Check the connection; report it if it is slow every time.'] : null);

/** Each segment of a ring with its count and share, so a small count (1) next to a big one (58) is still easy to see. rows = [{ key, label, value }] */
function donut(rows, { onPick, hint }) {
  const total = rows.reduce((a, r) => a + r.value, 0);
  if (!total) return h('p', { class: 'empty' }, 'No accounts yet.');
  const R = 52;
  const C = 2 * Math.PI * R;
  const COLORS = { ACTIVE: '#1b7a44', LIGHT: '#e0a100', AT_RISK: '#d9822b', DORMANT: '#c0392b', NEVER: '#8a8f98', NEW: '#2f6fd0' };
  let acc = 0;
  const segs = new Map(); // key -> its ring segment, so the legend row and the segment highlight together
  const g = svg('svg', {
    viewBox: '0 0 140 140',
    class: 'obs-donut',
    role: 'img',
    'aria-label': `How people are doing: ${rows.map((r) => `${r.value} ${r.label}`).join(', ')}`,
  });
  g.append(svg('circle', { cx: 70, cy: 70, r: R, fill: 'none', stroke: 'currentColor', 'stroke-opacity': 0.08, 'stroke-width': 18 }));
  for (const r of rows) {
    const len = Math.max(2, (r.value / total) * C);
    g.append(
      svg(
        'circle',
        {
          cx: 70,
          cy: 70,
          r: R,
          fill: 'none',
          stroke: COLORS[r.key] ?? '#888',
          'stroke-width': 18,
          'stroke-dasharray': `${len} ${C - len}`,
          'stroke-dashoffset': -acc,
          transform: 'rotate(-90 70 70)',
        },
        svg('title', {}, document.createTextNode(`${r.label}: ${r.value} of ${total}`)),
      ),
    );
    segs.set(r.key, g.lastChild);
    g.lastChild.classList.add('obs-seg');
    acc += (r.value / total) * C;
  }
  g.append(
    svg('text', { x: 70, y: 68, 'text-anchor': 'middle', class: 'obs-donut-n' }, document.createTextNode(String(total))),
    svg('text', { x: 70, y: 84, 'text-anchor': 'middle', class: 'obs-donut-l' }, document.createTextNode(total === 1 ? 'account' : 'accounts')),
  );
  const wrap = h('div', { class: 'obs-donut-wrap obs-hover-wrap' });
  const t = floatTip(wrap);
  const buttons = new Map();
  const light = (key, on) => {
    segs.get(key)?.classList.toggle('on', on);
    buttons.get(key)?.classList.toggle('on', on);
    g.classList.toggle('has-on', on);
  };
  const tipOf = (r) => [r.label, `${r.value} of ${total} account${total === 1 ? '' : 's'}`, `${Math.round((r.value / total) * 100)}%`];
  const bind = (el, r) => {
    el.addEventListener('pointerenter', (e) => (light(r.key, true), t.show(tipOf(r), e, el)));
    el.addEventListener('pointermove', (e) => t.show(tipOf(r), e, el));
    el.addEventListener('pointerleave', () => (light(r.key, false), t.hide()));
  };
  for (const r of rows) bind(segs.get(r.key), r);
  wrap.prepend(
    g,
    h(
      'ul',
      { class: 'obs-legend' },
      ...rows.map((r) => {
        const btn = h(
          'button',
          { type: 'button', class: 'obs-legend-btn', title: hint?.(r) ?? null, onClick: () => onPick?.(r) },
          h('i', { class: 'obs-dot', 'data-k': r.key }),
          h('span', { class: 'obs-legend-label' }, r.label),
          h('b', { class: 'num' }, String(r.value)),
          h('span', { class: 'muted small num' }, `${Math.round((r.value / total) * 100)}%`),
        );
        buttons.set(r.key, btn);
        bind(btn, r);
        btn.addEventListener('focus', () => (light(r.key, true), t.show(tipOf(r), null, btn)));
        btn.addEventListener('blur', () => (light(r.key, false), t.hide()));
        return h('li', {}, btn);
      }),
    ),
  );
  return wrap;
}

function issueDetail(i) {
  const m = meaningOf(i);
  return viewDialog(`${screenName(i.route)} - what happened`, [
    ['Where', `${i.route} (${SURFACE[i.surface]?.label ?? i.surface})`],
    ['Errors', num(i.errors)],
    ['Warnings', num(i.warnings)],
    ['Slow answers', num(i.slow)],
    ['People hit', num(i.users)],
    ['Last seen', when(i.lastAt)],
    [
      'What it said',
      i.status ? `HTTP ${i.status}${m ? ` - ${m[0]}` : ''}${i.sample && !/^HTTP \d+$/.test(i.sample) ? `: ${i.sample}` : ''}` : (i.sample ?? '-'),
    ],
    ['What it means', m ? m[1] : 'No further explanation is recorded for this one.'],
    ['What to do', m ? m[2] : '-'],
  ]);
}

const STATE_LABEL = { ACKNOWLEDGED: 'Acknowledged', RESOLVED: 'Resolved', DISMISSED: 'Dismissed' };
const STATE_KIND = { ACKNOWLEDGED: 'warn', RESOLVED: 'ok', DISMISSED: 'off' };
const STATE_ICON = { ACKNOWLEDGED: 'eye', RESOLVED: 'check-circle', DISMISSED: 'ban' };
/** A status chip with a symbol beside the word, so the meaning is clear from the shape as well as the colour (the word stays for people who rely on it). */
const stateBadge = (text, kind, icon) => h('span', { class: `badge ${kind}`, title: text }, ico(icon), ` ${text}`);

/** Edit what is known about one trouble spot (open / acknowledged / resolved, with a note); Delete hides it from the list (it can be shown and restored). */
async function editIssue(i, reload) {
  const v = await formDialog({
    title: `${screenName(i.route)}: update this issue`,
    intro: 'This only records your own decision. The errors themselves are a log and are never changed.',
    fields: [
      {
        name: 'status',
        label: 'Status',
        type: 'select',
        value: i.state?.status && i.state.status !== 'DISMISSED' ? i.state.status : '',
        options: [
          { value: '', label: 'Open (no decision yet)' },
          { value: 'ACKNOWLEDGED', label: 'Acknowledged (someone is looking)' },
          { value: 'RESOLVED', label: 'Resolved (fixed)' },
        ],
      },
      { name: 'note', label: 'Note (optional)', type: 'textarea', value: i.state?.note ?? '', attrs: { maxlength: 500 } },
    ],
    submit: async (x) => {
      if (!x.status) await api('POST', '/observability/issues/state:clear', { body: { surface: i.surface, route: i.route } });
      else await api('POST', '/observability/issues/state', { body: { surface: i.surface, route: i.route, status: x.status, note: x.note || null } });
      toast('Issue updated');
    },
  });
  if (v !== null) reload();
}
async function dismissIssue(i, reload) {
  if (
    !(await confirmDialog(
      'Delete this issue from the list?',
      `${screenName(i.route)} (${i.route}) will be hidden from Where people hit trouble. The recorded events are kept, and you can show hidden issues and restore it later.`,
      'Delete',
    ))
  )
    return;
  await api('POST', '/observability/issues/state', { body: { surface: i.surface, route: i.route, status: 'DISMISSED', note: i.state?.note ?? null } });
  toast('Issue removed from the list');
  reload();
}
async function restoreIssue(i, reload) {
  await api('POST', '/observability/issues/state:clear', { body: { surface: i.surface, route: i.route } });
  toast('Issue restored');
  reload();
}

function issuesTable(issues, manage = null) {
  return table(
    [
      {
        title: 'Where',
        render: (i) =>
          h(
            'div',
            { title: i.route },
            h('strong', {}, onPlatform() ? screenName(i.route) : screenOf(i.route)),
            h('div', { class: 'muted small' }, SURFACE[i.surface]?.label ?? i.surface),
          ),
      },
      { title: 'Errors', render: (i) => (i.errors ? badge(num(i.errors), 'bad') : '0') },
      { title: 'Warnings', render: (i) => (i.warnings ? badge(num(i.warnings), 'warn') : '0') },
      { title: 'Slow', render: (i) => (i.slow ? badge(num(i.slow), 'warn') : '0') },
      { title: 'Users hit', render: (i) => num(i.users) },
      { title: 'Last seen', render: (i) => when(i.lastAt) },
      {
        title: 'What it said',
        render: (i) => {
          const m = meaningOf(i);
          const text = (i.status ? `HTTP ${i.status}` : '') + (i.sample && !/^HTTP \d+$/.test(i.sample) ? ` ${i.sample}` : '') || '-';
          if (!onPlatform())
            return h('div', { title: m ? `${m[0]}: ${m[1]}` : null }, h('strong', {}, text), m ? h('div', { class: 'muted small' }, m[0]) : null);
          // the plain meaning is what is read; the technical text stays on hover and in the "View" box
          const short = m ? m[0] : i.sample?.startsWith('script:') ? 'The screen had a program error' : text;
          return h('div', { title: m ? `${text} - ${m[1]}` : text }, h('strong', {}, short));
        },
      },
      ...(manage
        ? [
            {
              title: 'Status',
              render: (i) =>
                i.state
                  ? h(
                      'div',
                      { title: i.state.note ?? null },
                      stateBadge(STATE_LABEL[i.state.status] ?? i.state.status, STATE_KIND[i.state.status] ?? 'off', STATE_ICON[i.state.status] ?? 'circle'),
                      i.state.note ? h('div', { class: 'muted small cell-note' }, i.state.note) : null,
                    )
                  : stateBadge('Open', 'bad', 'alert-circle'),
            },
          ]
        : []),
      {
        title: '',
        heading: 'Actions',
        render: (i) =>
          h(
            'div',
            { class: 'row-actions icon-row' },
            iconAction('eye', 'View', () => issueDetail(i)),
            manage && i.state?.status === 'DISMISSED' ? iconAction('restore', 'Restore', () => restoreIssue(i, manage.reload)) : null,
            manage && i.state?.status !== 'DISMISSED' ? iconAction('edit', 'Edit', () => editIssue(i, manage.reload)) : null,
            manage && i.state?.status !== 'DISMISSED' ? iconAction('trash', 'Delete', () => dismissIssue(i, manage.reload), { cls: 'danger' }) : null,
          ),
      },
    ],
    issues,
    'No errors, warnings or slow answers in this period.',
    { name: 'observability-issues', tools: false },
  );
}

const SVGNS = 'http://www.w3.org/2000/svg';
function svg(tag, attrs = {}, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined && v !== false) el.setAttribute(k, String(v));
  for (const c of kids.flat()) if (c) el.append(c);
  return el;
}
const niceMax = (v) => {
  const p = 10 ** Math.floor(Math.log10(Math.max(1, v)));
  const m = v / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
};
/**
 * One column per day: its height is everything done that day, a red cap on top is that day's errors (and an amber cap its warnings). A date under the columns, a scale on the left,
 * a tooltip with the day's figures on hover or focus, and a click on a column shows only that day. `daily` = [{ day, events, users, errors, warnings }].
 */
function activityChart(daily, { onPick, picked }) {
  if (!daily.length) return h('p', { class: 'empty' }, 'No activity yet.');
  const W = 760;
  const H = 250;
  const L = 46;
  const T = 14;
  const B = 34;
  const max = niceMax(Math.max(1, ...daily.map((d) => d.events)));
  const plotW = W - L - 10;
  const plotH = H - T - B;
  const bw = plotW / daily.length;
  const bar = Math.max(4, Math.min(48, bw * 0.7));
  const y = (v) => T + plotH - (v / max) * plotH;
  const every = Math.max(1, Math.ceil(daily.length / 8));
  const tip = h('div', { class: 'obs-tip', hidden: true, role: 'tooltip' });
  const wrap = h('div', { class: 'obs-chart-wrap' });
  const show = (d, x) => {
    tip.replaceChildren(
      h('strong', {}, longDay(d.day)),
      h('div', {}, `Total events: ${num(d.events)}`),
      h('div', {}, `Active users: ${num(d.users)}`),
      h('div', { class: d.errors ? 'obs-tip-bad' : '' }, `Errors: ${num(d.errors)}`),
      h('div', { class: d.warnings ? 'obs-tip-warn' : '' }, `Warnings: ${num(d.warnings)}`),
      h('div', { class: 'muted small' }, picked === d.day ? 'Click to show the whole period again' : 'Click to show only this day'),
    );
    tip.hidden = false;
    const left = (x / W) * wrap.clientWidth;
    tip.style.left = `${Math.min(Math.max(8, left - tip.offsetWidth / 2), Math.max(8, wrap.clientWidth - tip.offsetWidth - 8))}px`;
  };
  const chart = svg(
    'svg',
    { viewBox: `0 0 ${W} ${H}`, class: 'obs-chart', role: 'group', 'aria-label': 'Activity per day' },
    // scale: three lines and their values
    [0, 0.5, 1].map((f) => {
      const v = Math.round(max * f);
      return svg(
        'g',
        { class: 'obs-grid' },
        svg('line', { x1: L, x2: W - 10, y1: y(v), y2: y(v) }),
        svg('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, nf.format(v)),
      );
    }),
    daily.map((d, i) => {
      const cx = L + bw * i + bw / 2;
      const bx = cx - bar / 2;
      const top = y(d.events);
      const base = y(0);
      const errH = d.errors ? Math.max(6, Math.min(plotH * 0.5, (d.errors / max) * plotH)) : 0;
      const warnH = d.warnings ? Math.max(4, Math.min(plotH * 0.3, (d.warnings / max) * plotH)) : 0;
      const g = svg(
        'g',
        {
          class: `obs-day${picked === d.day ? ' picked' : ''}`,
          tabindex: 0,
          role: 'button',
          'aria-pressed': picked === d.day ? 'true' : 'false',
          'aria-label': `${longDay(d.day)}: ${num(d.events)} events, ${num(d.users)} users, ${num(d.errors)} errors, ${num(d.warnings)} warnings. Press to ${picked === d.day ? 'show the whole period' : 'show only this day'}`,
        },
        svg('rect', { class: 'obs-hit', x: L + bw * i, y: T, width: bw, height: plotH + B - 6 }),
        svg('rect', { class: 'obs-bar', x: bx, y: Math.min(top, base - 2), width: bar, height: Math.max(2, base - top), rx: 2 }),
        warnH ? svg('rect', { class: 'obs-cap-warn', x: bx, y: Math.min(top, base - 2) - warnH - (errH ? errH : 0), width: bar, height: warnH, rx: 2 }) : null,
        errH ? svg('rect', { class: 'obs-cap-err', x: bx, y: Math.min(top, base - 2) - errH, width: bar, height: errH, rx: 2 }) : null,
        axisLabelAt(i, daily.length, every) ? svg('text', { class: 'obs-xlabel', x: cx, y: H - 12, 'text-anchor': 'middle' }, shortDay(d.day)) : null,
      );
      g.addEventListener('pointerenter', () => show(d, cx));
      g.addEventListener('focus', () => show(d, cx));
      g.addEventListener('pointerleave', () => (tip.hidden = true));
      g.addEventListener('blur', () => (tip.hidden = true));
      g.addEventListener('click', () => onPick?.(picked === d.day ? null : d.day));
      g.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onPick?.(picked === d.day ? null : d.day)));
      return g;
    }),
  );
  wrap.append(chart, tip);
  return wrap;
}

/** One day's breakdown: its figures against the whole period, and a way to look at the whole page for that day. */
function dayDialog(daily, d, onPick) {
  const total = daily.reduce((a, x) => a + x.events, 0) || 1;
  const share = Math.round((d.events / total) * 100);
  const busiest = daily.every((x) => x.events <= d.events) && d.events > 0;
  const pairs = [
    ['Things done', num(d.events)],
    ['Share of the period', `${share}%${busiest ? ' (the busiest day)' : ''}`],
    ['People active', num(d.users)],
    ['Errors', d.errors ? badge(num(d.errors), 'bad') : '0'],
    ['Warnings', d.warnings ? badge(num(d.warnings), 'warn') : '0'],
    ['Average per active person', d.users ? num(Math.round(d.events / d.users)) : '-'],
  ];
  return formDialog({
    title: longDay(d.day),
    submitLabel: 'Close',
    intro: h(
      'dl',
      { class: 'kv' },
      pairs.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
    ),
    // look at everything on the page for just this day
    secondary: { label: 'Show only this day', submit: async () => onPick?.(d.day) },
  });
}

/** The activity card. `onPick(day | null)`: a click on a day shows only that day (the period becomes that one day); the same day again goes back. */
function drawSkyline(daily, onPick) {
  const picked = isCustom() && remembered.from === remembered.to ? remembered.from : null;
  return h(
    'section',
    { class: 'card obs-hero' },
    h('h2', { id: 'obs-skyline' }, 'Activity skyline'),
    h(
      'p',
      { class: 'muted small' },
      'One column per day: its height is the number of things people did that day. A red cap on top is that day’s errors, an amber cap its warnings.',
    ),
    h(
      'div',
      { class: 'obs-legend small' },
      h('span', {}, h('i', { class: 'sw sw-bar' }), ' Activity'),
      h('span', {}, h('i', { class: 'sw sw-warn' }), ' Warnings'),
      h('span', {}, h('i', { class: 'sw sw-err' }), ' Errors'),
      h('span', { class: 'muted' }, 'Hover a day for its figures; click it to show only that day.'),
    ),
    picked
      ? h(
          'div',
          { class: 'obs-chip' },
          `Showing only ${longDay(picked)}`,
          h('button', { type: 'button', class: 'btn small', onClick: () => onPick?.(null) }, 'Show the whole period'),
        )
      : null,
    activityChart(daily, { onPick, picked }),
    dailyTable(daily, (d) => dayDialog(daily, d, onPick)),
  );
}
/** A click on a day: that single day becomes the period; the same day again returns to the last 30 days. */
const pickDay = (reload) => (day) => {
  if (day) Object.assign(remembered, { from: day, to: day });
  else Object.assign(remembered, { from: null, to: null });
  reload();
};

// ---- a franchise's own view ---------------------------------------------------------------------------------------------------------------------------------

export async function observabilityPage(ctx) {
  if (ctx.sub?.[0]) return userPage(ctx, ctx.sub[0]);
  const root = h('div');
  const state = { tab: 'overview', adoption: '', q: '', usage: '', training: false, surface: '', issue: '', dismissed: false };
  /** A card, bar or surface that sends the person to a filtered list: set the filters (the rest are cleared), switch the tab, and look at the top of the list. */
  const go =
    (tab, patch = {}) =>
    () => {
      Object.assign(state, { adoption: '', q: '', usage: '', training: false, surface: '', issue: '' }, patch, { tab });
      load()
        .catch(fail)
        .then(() => document.getElementById('obs-list')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
    };
  const filtersOn = () =>
    [
      state.usage ? 'people who used the application' : '',
      state.training ? 'people who need training' : '',
      state.adoption ? `people who are "${ADOPTION_LABEL[state.adoption]}"` : '',
      state.surface ? `${SURFACE[state.surface].label} only` : '',
      state.issue ? { errors: 'places with errors', warnings: 'places with warnings', slow: 'places with slow answers' }[state.issue] : '',
    ].filter(Boolean);
  const chip = () => {
    const on = filtersOn();
    return on.length
      ? h('div', { class: 'obs-chip' }, `Showing: ${on.join(', ')}`, h('button', { type: 'button', class: 'btn small', onClick: go(state.tab) }, 'Show all'))
      : null;
  };

  async function load() {
    root.replaceChildren(h('p', { class: 'muted' }, 'Loading'));
    const o = await api('GET', `/observability/overview${qs({ ...windowQs(), dismissed: state.dismissed ? 'true' : undefined })}`);
    const tabs = [
      ['overview', 'Overview'],
      ['users', `Users (${o.users.length})`],
      ['issues', `Issues (${o.issues.length})`],
    ];
    const needAttention = o.users.filter((u) => u.profile.adoption !== 'ACTIVE' && u.profile.adoption !== 'NEW').slice(0, 6);
    const body =
      state.tab === 'users'
        ? usersTab(o)
        : state.tab === 'issues'
          ? h(
              'section',
              { class: 'card', id: 'obs-list' },
              h('h2', {}, 'Where people hit trouble'),
              h('p', { class: 'muted small' }, 'Errors, warnings and slow answers, grouped by screen or API route.'),
              chip(),
              h(
                'div',
                { class: 'obs-signals' },
                ...[
                  ['Errors', num(o.totals.errors), 'errors', o.totals.errors ? 'bad' : ''],
                  ['Warnings', num(o.totals.warnings), 'warnings', o.totals.warnings ? 'warn' : ''],
                  ['Slow answers', num(o.totals.slow), 'slow', o.totals.slow ? 'warn' : ''],
                ].map(([label, v, key, kind]) =>
                  h(
                    'button',
                    {
                      type: 'button',
                      class: `obs-signal${state.issue === key ? ' selected' : ''}`,
                      onClick: () => ((state.issue = state.issue === key ? null : key), load().catch(fail)),
                    },
                    h('span', { class: 'muted small' }, label),
                    h('b', { class: kind }, v),
                  ),
                ),
                h(
                  'div',
                  { class: 'obs-signal static' },
                  h('span', { class: 'muted small' }, 'Typical speed'),
                  h('b', {}, ms(o.totals.p95Ms)),
                  h('span', { class: 'muted small' }, '9 in 10 calls are faster'),
                ),
                h(
                  'button',
                  { type: 'button', class: 'obs-signal', onClick: go('users', { training: true }) },
                  h('span', { class: 'muted small' }, 'Need training'),
                  h('b', { class: o.totals.trainingNeeded ? 'warn' : '' }, num(o.totals.trainingNeeded)),
                  h('span', { class: 'muted small' }, 'people - open the list'),
                ),
              ),
              h(
                'label',
                { class: 'check obs-dismissed' },
                h('input', {
                  type: 'checkbox',
                  checked: state.dismissed ? true : null,
                  onChange: (e) => ((state.dismissed = e.target.checked), load().catch(fail)),
                }),
                h('span', {}, 'Show issues I deleted'),
              ),
              issuesTable(
                o.issues
                  .filter((i) => (!state.surface || i.surface === state.surface) && (!state.issue || i[state.issue] > 0))
                  .sort((a, b) => (state.issue ? b[state.issue] - a[state.issue] : 0)),
                { reload: () => load().catch(fail) },
              ),
            )
          : overviewTab(o, needAttention);
    root.replaceChildren(
      page(
        OBSERVABILITY_NAME,
        `How your people use the application: website, APIs, background jobs and mobile. Activity is kept for ${o.retentionDays} days.`,
        rangeBar(
          (w) => (Object.assign(remembered, w), load().catch(fail)),
          h('button', { type: 'button', class: 'btn', onClick: () => load().catch(fail) }, ico('refresh'), ' Refresh'),
        ),
        h(
          'div',
          { class: 'tabs', role: 'tablist' },
          tabs.map(([k, label]) =>
            h(
              'button',
              {
                type: 'button',
                role: 'tab',
                'aria-selected': String(state.tab === k),
                class: `tab${state.tab === k ? ' on' : ''}`,
                onClick: go(k),
              },
              label,
            ),
          ),
        ),
        body,
      ),
    );
  }
  const fail = (e) => root.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));

  function overviewTab(o, attention) {
    const t = o.totals;
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'tiles' },
        tile('Active users', `${num(t.activeUsers)} / ${num(t.accounts)}`, 'who used the application, of all accounts', '', {
          onClick: go('users', { usage: 'active' }),
          hint: 'Open the list of people who used the application in this period',
        }),
        tile('Activity', num(t.events), o.from ? `things done from ${o.from} to ${o.to}` : `things done in ${o.days} days`, '', {
          onClick: () => {
            document.querySelector('.obs-details')?.setAttribute('open', '');
            document.getElementById('obs-skyline')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          },
          hint: 'Go to the activity chart and the figures for each day',
        }),
        tile(
          'Issues',
          num(t.errors + t.warnings + t.slow),
          `${num(t.errors)} errors, ${num(t.warnings)} warnings, ${num(t.slow)} slow`,
          t.errors ? 'bad' : t.warnings || t.slow ? 'warn' : '',
          {
            onClick: go('issues', { issue: null }),
            hint: 'Open Issues: the errors, warnings and slow answers, with the speed and training signals',
          },
        ),
      ),
      drawSkyline(
        o.daily,
        pickDay(() => load().catch(fail)),
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Where the activity comes from'),
        surfaceCards(o.surfaces, (k) => go('users', { surface: k })()),
      ),
      h(
        'div',
        { class: 'obs-cols' },
        h(
          'section',
          { class: 'card' },
          h('h2', {}, 'How people are doing'),
          donut(
            ['ACTIVE', 'LIGHT', 'AT_RISK', 'DORMANT', 'NEVER', 'NEW']
              .filter((k) => o.adoption[k])
              .map((k) => ({ key: k, label: ADOPTION_LABEL[k], value: o.adoption[k] })),
            {
              onPick: (r) => go('users', { adoption: r.key })(),
              hint: (r) => `Show the ${r.value} ${r.label.toLowerCase()} account${r.value === 1 ? '' : 's'}`,
            },
          ),
        ),
        h(
          'section',
          { class: 'card' },
          h('h2', {}, 'Busiest screens'),
          bars(
            o.pages.map((p) => ({
              page: p,
              label: screenName(p.route),
              value: p.views,
              note: `${num(p.views)} · ${num(p.users)} user${p.users === 1 ? '' : 's'}`,
            })),
            {
              empty: 'No screen views yet.',
              onPick: (r) => screenDialog(o, r.page),
              hint: (r) => `Open the figures for ${r.label} (${r.page.route})`,
              tip: (r) => [
                r.label,
                `${num(r.page.views)} view${r.page.views === 1 ? '' : 's'}`,
                `${num(r.page.users)} active user${r.page.users === 1 ? '' : 's'}`,
                'Click for the details',
              ],
            },
          ),
        ),
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Who to talk to first'),
        h('p', { class: 'muted small' }, 'People who are slipping away or struggling, the weakest first. Open one to see why and to prepare the conversation.'),
        table(
          [
            { title: 'User', render: (u) => h('strong', {}, u.userName ?? u.username ?? 'Unknown user') },
            { title: 'How they are doing', render: (u) => adoptionBadge(u.profile.adoption) },
            { title: 'Last seen', render: (u) => ago(u.usage?.lastSeen) },
            { title: 'Why', render: (u) => u.profile.signals[0]?.text ?? '-' },
            { title: '', render: (u) => h('a', { class: 'btn small', href: `#/observability/${u.userId}` }, 'Open') },
          ],
          attention,
          'Everyone is using the application well in this period.',
          { tools: false },
        ),
      ),
    );
  }

  /** What one screen's row stands for: how often it was opened, by how many people, and any trouble recorded there. */
  function screenDialog(o, pg) {
    const trouble = o.issues.filter((i) => i.route === pg.route);
    return viewDialog(`${screenName(pg.route)} (${pg.route})`, [
      ['Times opened', num(pg.views)],
      ['People who opened it', num(pg.users)],
      ['Errors here', num(trouble.reduce((a, i) => a + i.errors, 0))],
      ['Warnings here', num(trouble.reduce((a, i) => a + i.warnings, 0))],
      ['Slow answers here', num(trouble.reduce((a, i) => a + i.slow, 0))],
      [
        'Last trouble seen',
        trouble.length
          ? when(
              trouble
                .map((i) => i.lastAt)
                .sort()
                .at(-1),
            )
          : 'None in this period',
      ],
    ]);
  }

  function usersTab(o) {
    const list = o.users.filter(
      (u) =>
        (!state.adoption || u.profile.adoption === state.adoption) &&
        (!state.usage || Boolean(u.usage)) &&
        (!state.training || u.profile.trainingNeeded) &&
        (!state.surface || (u.usage?.surfaces ?? []).includes(state.surface)) &&
        (!state.q || `${u.userName ?? ''} ${u.username ?? ''}`.toLowerCase().includes(state.q.toLowerCase())),
    );
    return h(
      'section',
      { class: 'card', id: 'obs-list' },
      h('h2', {}, 'Usage by user'),
      chip(),
      h(
        'div',
        { class: 'toolbar' },
        liveSearch({ id: 'obs-user-q', placeholder: 'Search a user', value: state.q, onSearch: async (v) => ((state.q = v), await load()) }),
        h(
          'select',
          { 'aria-label': 'Filter by how they are doing', onChange: (e) => ((state.adoption = e.target.value), load().catch(fail)) },
          [['', 'Everyone'], ...Object.entries(ADOPTION_LABEL)].map(([k, v]) => h('option', { value: k, selected: k === state.adoption || null }, v)),
        ),
      ),
      table(
        [
          {
            title: 'User',
            render: (u) => h('div', {}, h('strong', {}, u.userName ?? u.username ?? 'Unknown user'), h('div', { class: 'muted small' }, u.username ?? '')),
          },
          {
            title: 'How they are doing',
            render: (u) => h('span', {}, adoptionBadge(u.profile.adoption), ' ', h('span', { class: 'muted small num' }, `${u.profile.score}/100`)),
          },
          { title: 'Last seen', render: (u) => ago(u.usage?.lastSeen) },
          { title: 'Days active', render: (u) => num(u.usage?.activeDays ?? 0) },
          { title: 'Screens opened', render: (u) => num(u.usage?.pageViews ?? 0) },
          { title: 'Errors', render: (u) => (u.usage?.errors ? badge(num(u.usage.errors), 'bad') : '0') },
          { title: 'Slow', render: (u) => (u.usage?.slow ? badge(num(u.usage.slow), 'warn') : '0') },
          { title: 'Where', render: (u) => (u.usage?.surfaces ?? []).map((s) => SURFACE[s]?.label ?? s).join(', ') || '-' },
          { title: '', render: (u) => h('a', { class: 'btn small', href: `#/observability/${u.userId}` }, 'Open') },
        ],
        list,
        'No users match.',
        { name: 'observability-users' },
      ),
    );
  }

  await load().catch(fail);
  ctx.mount(root);
}

// ---- one user: profile, conversation preparation and the path they took --------------------------------------------------------------------------------------

async function userPage(ctx, userId) {
  const root = h('div');
  const days = remembered.days;
  const v = await api('GET', `/observability/users/${encodeURIComponent(userId)}${qs({ days })}`);
  const p = v.profile;
  const u = v.usage;
  const name = v.user.userName ?? v.user.username ?? 'Unknown user';

  const briefing = h('div', { class: 'obs-brief', 'aria-live': 'polite' });
  const talk = h(
    'ul',
    { class: 'obs-list' },
    p.talkingPoints.map((x) => h('li', {}, x)),
  );
  const askAi = action(
    'Write a briefing with AI',
    async () => {
      briefing.replaceChildren(h('p', { class: 'muted' }, 'Writing the briefing...'));
      const r = await api('GET', `/observability/users/${encodeURIComponent(userId)}/coaching${qs({ days })}`);
      briefing.replaceChildren(
        r.summary
          ? h(
              'div',
              {},
              h('p', { class: 'obs-ai' }, ico('sparkle'), ' AI-written from the figures on this page. Check it before you use it.'),
              ...r.summary.split(/\n{2,}/).map((para) => h('p', { class: 'obs-para' }, para)),
            )
          : h('p', { class: 'muted' }, r.reason ?? 'No briefing was written.'),
      );
    },
    { cls: 'btn primary' },
  );

  const visits = v.journey.map((vis, idx) =>
    h(
      'details',
      { class: 'obs-visit', open: idx === 0 || null },
      h(
        'summary',
        {},
        h('strong', {}, `${dayOf(vis.start)}, ${hm(vis.start)}`),
        h(
          'span',
          { class: 'muted small' },
          ` · ${vis.minutes} min · ${num(vis.events)} events · ${vis.surfaces.map((s) => SURFACE[s]?.label ?? s).join(', ')}`,
        ),
        vis.errors ? badge(`${vis.errors} error${vis.errors === 1 ? '' : 's'}`, 'bad') : null,
        vis.slow ? badge(`${vis.slow} slow`, 'warn') : null,
        vis.warnings ? badge(`${vis.warnings} warning${vis.warnings === 1 ? '' : 's'}`, 'warn') : null,
      ),
      h(
        'ol',
        { class: 'obs-steps' },
        vis.steps.map((s) => {
          const kind = s.type === 'ERROR' ? 'bad' : s.type === 'WARNING' || s.type === 'SLOW' ? 'warn' : s.type === 'ACTION' ? 'ok' : 'off';
          const label = { PAGE_VIEW: 'Opened', REQUEST: 'Worked', ACTION: 'Did', ERROR: 'Error', WARNING: 'Warning', SLOW: 'Slow' }[s.type] ?? s.type;
          return h(
            'li',
            { class: `obs-step ${kind}` },
            h('span', { class: 'obs-time num' }, hm(s.at)),
            h('span', { class: 'obs-dot', 'aria-hidden': 'true' }),
            h(
              'span',
              { class: 'obs-what' },
              h('b', {}, `${label} `),
              s.route ?? '',
              s.calls ? h('span', { class: 'muted small' }, ` · ${s.calls} call${s.calls === 1 ? '' : 's'} to the server`) : null,
              s.status && s.type !== 'REQUEST' ? h('span', { class: 'muted small' }, ` · HTTP ${s.status}`) : null,
              s.durationMs ? h('span', { class: 'muted small' }, ` · ${num(s.durationMs)} ms`) : null,
              s.message && !/^HTTP \d+$/.test(s.message) ? h('span', { class: 'muted small' }, ` · ${s.message}`) : null,
            ),
          );
        }),
      ),
    ),
  );

  root.append(
    page(
      name,
      `${v.user.username ? `${v.user.username} · ` : ''}${p.label} · last ${days} days`,
      h(
        'div',
        { class: 'toolbar' },
        h('a', { class: 'btn', href: '#/observability' }, '← All users'),
        rangeBar((w) => (Object.assign(remembered, w), ctx.sub && observabilityPage(ctx).catch((e) => toast(e.message, 'err'))), null, { custom: false }),
      ),
      h(
        'div',
        { class: 'tiles' },
        tile('How they are doing', p.label, `${p.score} out of 100`, p.adoption === 'ACTIVE' ? '' : p.adoption === 'NEW' ? '' : 'warn'),
        tile('Last seen', ago(u?.lastSeen), u?.lastSeen ? when(u.lastSeen) : 'No activity in this period'),
        tile('Days active', u ? `${u.activeDays} of ${days}` : '0', u ? `${u.sessions} visit${u.sessions === 1 ? '' : 's'}` : ''),
        tile('Screens opened', u ? num(u.pageViews) : '0', u ? `${u.distinctAreas} area${u.distinctAreas === 1 ? '' : 's'} of the application` : ''),
        tile('Errors', u ? num(u.errors) : '0', 'something broke', u?.errors ? 'bad' : ''),
        tile(
          'Refused or denied',
          u ? num(u.validation + u.denied) : '0',
          `${u ? u.validation : 0} bad data · ${u ? u.denied : 0} no access`,
          u && u.validation + u.denied ? 'warn' : '',
        ),
        tile('Slow answers', u ? num(u.slow) : '0', u?.p95Ms ? `9 in 10 calls within ${ms(u.p95Ms)}` : '', u?.slow ? 'warn' : ''),
      ),
      h(
        'div',
        { class: 'obs-cols' },
        h(
          'section',
          { class: 'card' },
          h('h2', {}, 'What the signals say'),
          p.signals.length
            ? h(
                'ul',
                { class: 'obs-list' },
                p.signals.map((s) =>
                  h('li', {}, badge(s.severity === 'bad' ? 'Needs attention' : s.severity === 'warn' ? 'Watch' : 'Note', sevKind[s.severity]), ' ', s.text),
                ),
              )
            : h('p', { class: 'muted' }, 'Nothing stands out.'),
          h('p', {}, p.trainingNeeded ? badge('Training would help', 'warn') : badge('No training needed', 'ok')),
        ),
        h(
          'section',
          { class: 'card' },
          h('h2', {}, 'Prepare the conversation'),
          h('p', { class: 'muted small' }, 'Questions to ask, based on this person’s own figures. Start by listening.'),
          talk,
          h('div', { class: 'actions' }, askAi),
          briefing,
        ),
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'The path they took'),
        h('p', { class: 'muted small' }, 'Each visit is one stretch of work (a pause over 30 minutes starts a new one); the newest is first.'),
        visits.length ? visits : h('p', { class: 'empty' }, 'No activity in this period.'),
        v.journeyTruncated ? h('p', { class: 'muted small' }, 'Older visits are not shown.') : null,
      ),
      h(
        'div',
        { class: 'obs-cols' },
        h(
          'section',
          { class: 'card' },
          h('h2', {}, 'Screens they use'),
          bars(
            v.pages.map((x) => ({ label: x.route, value: x.views })),
            { empty: 'No screen views in this period.' },
          ),
        ),
        h('section', { class: 'card' }, h('h2', {}, 'Where they hit trouble'), issuesTable(v.issues)),
      ),
    ),
  );
  ctx.mount(root);
}

// ---- the platform operator's view ---------------------------------------------------------------------------------------------------------------------------

/** Links to the sections of a long screen, kept in sight while scrolling. */
function addJumps(root) {
  root.querySelector('.jump-bar')?.remove();
  const heads = [...root.querySelectorAll('section.card > h2')];
  if (heads.length < 3) return;
  const jumps = heads.map((head) => {
    head.parentElement.setAttribute('data-jump', '');
    return h(
      'button',
      { type: 'button', class: 'btn small', onClick: () => head.parentElement.scrollIntoView({ behavior: 'smooth', block: 'start' }) },
      head.textContent,
    );
  });
  heads[0].parentElement.before(h('nav', { class: 'jump-bar', 'aria-label': 'Sections of this page' }, jumps));
}

export async function platformObservabilityPage(ctx) {
  if (ctx.sub?.[0]) return franchisePage(ctx, ctx.sub[0]);
  const root = h('div');
  const state = { q: '', focus: '' };
  const fail = (e) => root.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
  // what a card shows when it is clicked: the franchises it is about
  const FOCUS = {
    quiet: ['Franchises that have gone quiet', (f) => f.status === 'ACTIVE' && f.events === 0],
    active: ['Franchises with active users', (f) => f.activeUsers > 0],
    activity: ['Franchises with activity', (f) => f.events > 0],
    errors: ['Franchises with errors', (f) => f.errors > 0],
    slow: ['Franchises with slow answers', (f) => f.slow > 0],
  };
  const focusOn = (k) => () => {
    state.focus = state.focus === k ? '' : k;
    load()
      .then(() => document.getElementById('obs-franchise-table')?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
      .catch(fail);
  };

  async function load() {
    root.replaceChildren(h('p', { class: 'muted' }, 'Loading'));
    const o = await api('GET', `/platform/observability/overview${qs(windowQs())}`);
    const t = o.totals;
    const list = o.franchises.filter(
      (f) => (!state.q || `${f.name} ${f.code}`.toLowerCase().includes(state.q.toLowerCase())) && (!state.focus || FOCUS[state.focus][1](f)),
    );
    root.replaceChildren(
      page(
        OBSERVABILITY_NAME,
        `Usage of the product, franchise by franchise. Activity is kept for ${o.retentionDays} days.`,
        rangeBar(
          (w) => (Object.assign(remembered, w), load().catch(fail)),
          h('button', { type: 'button', class: 'btn', onClick: () => load().catch(fail) }, ico('refresh'), ' Refresh'),
        ),
        h(
          'div',
          { class: 'tiles' },
          tile('Franchises', num(t.franchises), 'on the platform', '', {
            onClick: focusOn(''),
            hint: 'Show every franchise in the table below',
            active: !state.focus,
          }),
          tile(
            'Gone quiet',
            num(t.quietFranchises),
            o.from ? `active franchises with no activity from ${o.from} to ${o.to}` : `active franchises with no activity in ${o.days} days`,
            t.quietFranchises ? 'warn' : '',
            {
              onClick: focusOn('quiet'),
              hint: 'Show only the franchises that have gone quiet',
              active: state.focus === 'quiet',
            },
          ),
          tile('Active users', num(t.activeUsers), 'across all franchises', '', {
            onClick: focusOn('active'),
            hint: 'Show only the franchises with active users',
            active: state.focus === 'active',
          }),
          tile('Activity', num(t.events), o.from ? `things done from ${o.from} to ${o.to}` : `things done in ${o.days} days`, '', {
            onClick: focusOn('activity'),
            hint: 'Show only the franchises that did something',
            active: state.focus === 'activity',
          }),
          tile('Errors', num(t.errors), 'something broke', t.errors ? 'bad' : '', {
            onClick: focusOn('errors'),
            hint: 'Show only the franchises that had errors',
            active: state.focus === 'errors',
          }),
          tile('Slow answers', num(t.slow), 'took over 2 seconds', t.slow ? 'warn' : '', {
            onClick: focusOn('slow'),
            hint: 'Show only the franchises with slow answers',
            active: state.focus === 'slow',
          }),
          tile('Response time', ms(t.p95Ms), '95 in 100 calls are faster', '', {
            onClick: focusOn('slow'),
            hint: 'Show the franchises with slow answers',
            active: state.focus === 'slow',
          }),
        ),
        drawSkyline(
          o.daily,
          pickDay(() => load().catch(fail)),
        ),
        h('section', { class: 'card' }, h('h2', {}, 'Where the activity comes from'), surfaceCards(o.surfaces)),
        h(
          'section',
          { class: 'card', id: 'obs-franchise-table' },
          h('h2', {}, 'Franchise-wise usage'),
          state.focus
            ? h(
                'div',
                { class: 'obs-chip' },
                `Showing: ${FOCUS[state.focus][0]} (${list.length})`,
                h('button', { type: 'button', class: 'btn small', onClick: focusOn(state.focus) }, 'Show all'),
              )
            : null,
          h(
            'div',
            { class: 'toolbar' },
            liveSearch({ id: 'obs-fr-q', placeholder: 'Search a franchise', value: state.q, onSearch: async (v) => ((state.q = v), await load()) }),
          ),
          table(
            [
              { title: 'Franchise', render: (f) => h('div', {}, h('strong', {}, f.name), h('div', { class: 'muted small' }, f.code)) },
              {
                title: 'Usage',
                render: (f) =>
                  f.status !== 'ACTIVE'
                    ? badge(f.status, 'off')
                    : f.events === 0
                      ? badge('Gone quiet', 'bad')
                      : f.errors > 20 || (f.p95Ms ?? 0) > 2500
                        ? badge('Struggling', 'warn')
                        : badge('Healthy', 'ok'),
              },
              { title: 'Active users', render: (f) => num(f.activeUsers) },
              { title: 'Activity', render: (f) => num(f.events) },
              { title: 'Website', render: (f) => num(f.surfaces.WEB) },
              { title: 'APIs', render: (f) => num(f.surfaces.API) },
              { title: 'Workers', render: (f) => num(f.surfaces.WORKER) },
              { title: 'Mobile', render: (f) => num(f.surfaces.MOBILE) },
              { title: 'Errors', render: (f) => (f.errors ? badge(num(f.errors), 'bad') : '0') },
              { title: 'Slow', render: (f) => (f.slow ? badge(num(f.slow), 'warn') : '0') },
              { title: 'Last seen', render: (f) => ago(f.lastSeen) },
              { title: '', render: (f) => h('a', { class: 'btn small', href: `#/observability/${f.tenantId}` }, 'Open') },
            ],
            list,
            'No franchises yet.',
            { name: 'observability-franchises' },
          ),
        ),
        h(
          'div',
          { class: 'obs-cols' },
          h(
            'section',
            { class: 'card' },
            h('h2', {}, 'Busiest screens'),
            bars(
              o.pages.map((p) => ({ label: screenName(p.route), value: p.views, note: `${num(p.views)} · ${num(p.users)} user${p.users === 1 ? '' : 's'}` })),
              { empty: 'No screen views yet.' },
            ),
          ),
          h('section', { class: 'card' }, h('h2', {}, 'Where people hit trouble'), issuesTable(o.issues.slice(0, 10))),
        ),
      ),
    );
    addJumps(root);
  }
  await load().catch(fail);
  ctx.mount(root);
}

async function franchisePage(ctx, id) {
  const root = h('div');
  const o = await api('GET', `/platform/observability/franchises/${encodeURIComponent(id)}${qs(windowQs())}`);
  const t = o.totals;
  root.append(
    page(
      o.franchise.name,
      `${o.franchise.code} · ${o.franchise.status} · ${o.from ? `${o.from} to ${o.to}` : `last ${o.days} days`}`,
      h('div', { class: 'toolbar' }, h('a', { class: 'btn', href: '#/observability' }, '← All franchises')),
      h(
        'div',
        { class: 'tiles' },
        tile('Active users', num(t.activeUsers), 'who used the application'),
        tile('Activity', num(t.events), o.from ? `things done from ${o.from} to ${o.to}` : `things done in ${o.days} days`),
        tile('Errors', num(t.errors), 'something broke', t.errors ? 'bad' : ''),
        tile('Warnings', num(t.warnings), 'refused or rejected', t.warnings ? 'warn' : ''),
        tile('Slow answers', num(t.slow), 'took over 2 seconds', t.slow ? 'warn' : ''),
        tile('Response time', ms(t.p95Ms), '95 in 100 calls are faster'),
      ),
      drawSkyline(
        o.daily,
        pickDay(() => franchisePage(ctx, id)),
      ),
      h('section', { class: 'card' }, h('h2', {}, 'Where the activity comes from'), surfaceCards(o.surfaces)),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Usage by user'),
        h(
          'p',
          { class: 'muted small' },
          'The people who appear in this franchise’s activity. Accounts that never signed in are visible to the franchise’s own administrators.',
        ),
        h(
          'p',
          { class: 'muted small' },
          'The score is out of 100: higher means the person comes often and meets few errors, refusals and slow answers. "Unknown user" is activity that matches no account in the franchise directory.',
        ),
        table(
          [
            { title: 'User', render: (u) => h('strong', {}, u.userName ?? 'Unknown user') },
            {
              title: 'How they are doing',
              render: (u) => h('span', {}, adoptionBadge(u.profile.adoption), ' ', h('span', { class: 'muted small num' }, `${u.profile.score}/100`)),
            },
            { title: 'Last seen', render: (u) => ago(u.usage.lastSeen) },
            { title: 'Days active', render: (u) => num(u.usage.activeDays) },
            { title: 'Screens opened', render: (u) => num(u.usage.pageViews) },
            { title: 'Errors', render: (u) => (u.usage.errors ? badge(num(u.usage.errors), 'bad') : '0') },
            { title: 'Slow', render: (u) => (u.usage.slow ? badge(num(u.usage.slow), 'warn') : '0') },
            { title: 'Why', render: (u) => u.profile.signals[0]?.text ?? '-' },
          ],
          o.users,
          'Nobody has used the application in this period.',
          { name: 'observability-franchise-users' },
        ),
      ),
      h(
        'div',
        { class: 'obs-cols' },
        h(
          'section',
          { class: 'card' },
          h('h2', {}, 'Busiest screens'),
          bars(
            o.pages.map((p) => ({ label: screenName(p.route), value: p.views })),
            { empty: 'No screen views yet.' },
          ),
        ),
        h('section', { class: 'card' }, h('h2', {}, 'Where people hit trouble'), issuesTable(o.issues)),
      ),
    ),
  );
  addJumps(root);
  ctx.mount(root);
}
