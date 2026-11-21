// User Application Observability: how each franchise and each user really uses the application (web screens, API calls, background jobs, mobile devices), where it is slow or failing,
// the path a user took through the system and a performance profile to prepare a conversation with a specific user. Franchise administrators see their own franchise; the platform
// operator sees every franchise. The API decides who may read what; this file only draws it. Data is kept 90 days.
import { dateLocales } from '../i18n.js';
import { api, qs } from '../api.js';
import { action, badge, h, liveSearch, page, table, toast } from '../ui.js';
import { ico } from '../icons.js';

const nf = new Intl.NumberFormat();
const num = (v) => (v === null || v === undefined ? '-' : nf.format(v));
const ms = (v) => (v === null || v === undefined ? '-' : `${nf.format(v)} ms`);
const when = (iso) => (iso ? new Date(iso).toLocaleString(dateLocales(), { dateStyle: 'medium', timeStyle: 'short' }) : '-');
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
const ADOPTION_KIND = { ACTIVE: 'ok', LIGHT: 'warn', AT_RISK: 'warn', DORMANT: 'bad', NEVER: 'bad', NEW: 'off' };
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

/** Horizontal bars from one common zero. `rows` = [{ label, value, note }]. Built from <progress> so no inline style is needed (strict CSP). */
function bars(rows, { empty = 'Nothing yet.' } = {}) {
  if (!rows.length) return h('p', { class: 'empty' }, empty);
  const max = Math.max(1, ...rows.map((r) => r.value));
  return h(
    'div',
    { class: 'bars' },
    rows.map((r) =>
      h(
        'div',
        { class: 'bar-row' },
        h('span', { class: 'bar-label', title: r.label }, r.label),
        h('progress', { max, value: r.value, 'aria-label': `${r.label}: ${r.value}` }),
        h('span', { class: 'bar-val num' }, r.note ?? num(r.value)),
      ),
    ),
  );
}

/** onChange({ days, from, to }): from / to are set for a chosen range and null for "the last N days". */
function rangeBar(onChange, extra, { custom: allowCustom = true } = {}) {
  const custom = allowCustom && isCustom();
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

function surfaceCards(surfaces) {
  const by = new Map(surfaces.map((s) => [s.surface, s]));
  return h(
    'div',
    { class: 'obs-surfaces' },
    ['WEB', 'API', 'WORKER', 'MOBILE'].map((k) => {
      const s = by.get(k);
      return h(
        'div',
        { class: `obs-surface${s ? '' : ' idle'}` },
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

function dailyTable(daily) {
  return h(
    'details',
    { class: 'obs-details' },
    h('summary', {}, 'Show the daily figures as a table'),
    table(
      [
        { title: 'Day', render: (d) => d.day },
        { title: 'Events', render: (d) => num(d.events) },
        { title: 'Active users', render: (d) => num(d.users) },
        { title: 'Errors', render: (d) => num(d.errors) },
        { title: 'Warnings', render: (d) => num(d.warnings) },
      ],
      [...daily].reverse(),
      'No activity yet.',
      { tools: false },
    ),
  );
}

function issuesTable(issues) {
  return table(
    [
      { title: 'Where', render: (i) => h('div', {}, h('strong', {}, i.route), h('div', { class: 'muted small' }, SURFACE[i.surface]?.label ?? i.surface)) },
      { title: 'Errors', render: (i) => (i.errors ? badge(num(i.errors), 'bad') : '0') },
      { title: 'Warnings', render: (i) => (i.warnings ? badge(num(i.warnings), 'warn') : '0') },
      { title: 'Slow', render: (i) => (i.slow ? badge(num(i.slow), 'warn') : '0') },
      { title: 'Users hit', render: (i) => num(i.users) },
      { title: 'Last seen', render: (i) => when(i.lastAt) },
      { title: 'What it said', render: (i) => (i.status ? `HTTP ${i.status}` : '') + (i.sample && !/^HTTP \d+$/.test(i.sample) ? ` ${i.sample}` : '') || '-' },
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
        i % every === 0 || i === daily.length - 1 ? svg('text', { class: 'obs-xlabel', x: cx, y: H - 12, 'text-anchor': 'middle' }, shortDay(d.day)) : null,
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

/** The activity card. `onPick(day | null)`: a click on a day shows only that day (the period becomes that one day); the same day again goes back. */
function drawSkyline(daily, onPick) {
  const picked = isCustom() && remembered.from === remembered.to ? remembered.from : null;
  return h(
    'section',
    { class: 'card obs-hero' },
    h('h2', {}, 'Activity skyline'),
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
    dailyTable(daily),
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
  const state = { tab: 'overview', adoption: '', q: '' };

  async function load() {
    root.replaceChildren(h('p', { class: 'muted' }, 'Loading'));
    const o = await api('GET', `/observability/overview${qs(windowQs())}`);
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
              { class: 'card' },
              h('h2', {}, 'Where people hit trouble'),
              h('p', { class: 'muted small' }, 'Errors, warnings and slow answers, grouped by screen or API route.'),
              issuesTable(o.issues),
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
                onClick: () => ((state.tab = k), load().catch(fail)),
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
        tile('Active users', `${num(t.activeUsers)} / ${num(t.accounts)}`, 'who used the application, of all accounts'),
        tile('Activity', num(t.events), o.from ? `things done from ${o.from} to ${o.to}` : `things done in ${o.days} days`),
        tile('Errors', num(t.errors), 'something broke', t.errors ? 'bad' : ''),
        tile('Warnings', num(t.warnings), 'refused or rejected', t.warnings ? 'warn' : ''),
        tile('Slow answers', num(t.slow), 'took over 2 seconds', t.slow ? 'warn' : ''),
        tile('Typical speed', ms(t.p95Ms), '9 in 10 calls are faster'),
        tile('Need training', num(t.trainingNeeded), 'people the signals point to', t.trainingNeeded ? 'warn' : ''),
      ),
      drawSkyline(
        o.daily,
        pickDay(() => load().catch(fail)),
      ),
      h('section', { class: 'card' }, h('h2', {}, 'Where the activity comes from'), surfaceCards(o.surfaces)),
      h(
        'div',
        { class: 'obs-cols' },
        h(
          'section',
          { class: 'card' },
          h('h2', {}, 'How people are doing'),
          bars(
            ['ACTIVE', 'LIGHT', 'AT_RISK', 'DORMANT', 'NEVER', 'NEW']
              .filter((k) => o.adoption[k])
              .map((k) => ({ label: ADOPTION_LABEL[k], value: o.adoption[k] })),
            { empty: 'No accounts yet.' },
          ),
        ),
        h(
          'section',
          { class: 'card' },
          h('h2', {}, 'Busiest screens'),
          bars(
            o.pages.map((p) => ({ label: p.route, value: p.views, note: `${num(p.views)} · ${num(p.users)} user${p.users === 1 ? '' : 's'}` })),
            { empty: 'No screen views yet.' },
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

  function usersTab(o) {
    const list = o.users.filter(
      (u) =>
        (!state.adoption || u.profile.adoption === state.adoption) &&
        (!state.q || `${u.userName ?? ''} ${u.username ?? ''}`.toLowerCase().includes(state.q.toLowerCase())),
    );
    return h(
      'section',
      { class: 'card' },
      h('h2', {}, 'Usage by user'),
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
          tile('Typical speed', ms(t.p95Ms), '9 in 10 calls are faster', '', {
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
              o.pages.map((p) => ({ label: p.route, value: p.views, note: `${num(p.views)} · ${num(p.users)} user${p.users === 1 ? '' : 's'}` })),
              { empty: 'No screen views yet.' },
            ),
          ),
          h('section', { class: 'card' }, h('h2', {}, 'Where people hit trouble'), issuesTable(o.issues.slice(0, 10))),
        ),
      ),
    );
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
        tile('Typical speed', ms(t.p95Ms), '9 in 10 calls are faster'),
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
            o.pages.map((p) => ({ label: p.route, value: p.views })),
            { empty: 'No screen views yet.' },
          ),
        ),
        h('section', { class: 'card' }, h('h2', {}, 'Where people hit trouble'), issuesTable(o.issues)),
      ),
    ),
  );
  ctx.mount(root);
}
