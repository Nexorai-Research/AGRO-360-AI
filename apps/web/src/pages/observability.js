// User Application Observability: how each franchise and each user really uses the application (web screens, API calls, background jobs, mobile devices), where it is slow or failing,
// the path a user took through the system and a performance profile to prepare a conversation with a specific user. Franchise administrators see their own franchise; the platform
// operator sees every franchise. The API decides who may read what; this file only draws it. Data is kept 90 days.
import { api, qs } from '../api.js';
import { skyline } from '../scene.js';
import { action, badge, h, liveSearch, page, table, toast } from '../ui.js';
import { ico } from '../icons.js';

const nf = new Intl.NumberFormat();
const num = (v) => (v === null || v === undefined ? '-' : nf.format(v));
const ms = (v) => (v === null || v === undefined ? '-' : `${nf.format(v)} ms`);
const when = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '-');
const dayOf = (iso) => new Date(iso).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
const hm = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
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

let remembered = { days: 30 };

function tile(label, value, note, kind) {
  return h(
    'div',
    { class: `tile obs-tile${kind ? ` ${kind}` : ''}` },
    h('span', { class: 'tile-label' }, label),
    h('span', { class: 'tile-value num' }, String(value)),
    note ? h('span', { class: 'muted small' }, note) : null,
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

function rangeBar(onChange, extra) {
  return h(
    'div',
    { class: 'toolbar obs-toolbar' },
    h(
      'label',
      { class: 'obs-range' },
      h('span', { class: 'muted small' }, 'Period'),
      h(
        'select',
        { 'aria-label': 'Period', onChange: (e) => onChange(Number(e.target.value)) },
        DAY_CHOICES.map((d) => h('option', { value: d, selected: d === remembered.days || null }, `Last ${d} days`)),
      ),
    ),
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

let live = null; // the skyline on screen, so its graphics are released when the screen is replaced
function drawSkyline(daily) {
  live?.cleanup?.();
  live = skyline(daily);
  return h(
    'section',
    { class: 'card obs-hero' },
    h('h2', {}, 'Activity skyline'),
    h('p', { class: 'muted small' }, 'One block per day: its height is the number of things people did that day; a red cap shows that day’s errors.'),
    live,
    dailyTable(daily),
  );
}

// ---- a franchise's own view ---------------------------------------------------------------------------------------------------------------------------------

export async function observabilityPage(ctx) {
  if (ctx.sub?.[0]) return userPage(ctx, ctx.sub[0]);
  const root = h('div');
  const state = { tab: 'overview', adoption: '', q: '' };

  async function load() {
    root.replaceChildren(h('p', { class: 'muted' }, 'Loading'));
    const o = await api('GET', `/observability/overview${qs({ days: remembered.days })}`);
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
          (d) => ((remembered.days = d), load().catch(fail)),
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
        tile('Activity', num(t.events), `things done in ${o.days} days`),
        tile('Errors', num(t.errors), 'something broke', t.errors ? 'bad' : ''),
        tile('Warnings', num(t.warnings), 'refused or rejected', t.warnings ? 'warn' : ''),
        tile('Slow answers', num(t.slow), 'took over 2 seconds', t.slow ? 'warn' : ''),
        tile('Typical speed', ms(t.p95Ms), '9 in 10 calls are faster'),
        tile('Need training', num(t.trainingNeeded), 'people the signals point to', t.trainingNeeded ? 'warn' : ''),
      ),
      drawSkyline(o.daily),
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
        rangeBar((d) => ((remembered.days = d), ctx.sub && observabilityPage(ctx).catch((e) => toast(e.message, 'err')))),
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
  const state = { q: '' };
  const fail = (e) => root.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));

  async function load() {
    root.replaceChildren(h('p', { class: 'muted' }, 'Loading'));
    const o = await api('GET', `/platform/observability/overview${qs({ days: remembered.days })}`);
    const t = o.totals;
    const list = o.franchises.filter((f) => !state.q || `${f.name} ${f.code}`.toLowerCase().includes(state.q.toLowerCase()));
    root.replaceChildren(
      page(
        OBSERVABILITY_NAME,
        `Usage of the product, franchise by franchise. Activity is kept for ${o.retentionDays} days.`,
        rangeBar(
          (d) => ((remembered.days = d), load().catch(fail)),
          h('button', { type: 'button', class: 'btn', onClick: () => load().catch(fail) }, ico('refresh'), ' Refresh'),
        ),
        h(
          'div',
          { class: 'tiles' },
          tile('Franchises', num(t.franchises), 'on the platform'),
          tile('Gone quiet', num(t.quietFranchises), `active franchises with no activity in ${o.days} days`, t.quietFranchises ? 'warn' : ''),
          tile('Active users', num(t.activeUsers), 'across all franchises'),
          tile('Activity', num(t.events), `things done in ${o.days} days`),
          tile('Errors', num(t.errors), 'something broke', t.errors ? 'bad' : ''),
          tile('Slow answers', num(t.slow), 'took over 2 seconds', t.slow ? 'warn' : ''),
          tile('Typical speed', ms(t.p95Ms), '9 in 10 calls are faster'),
        ),
        drawSkyline(o.daily),
        h('section', { class: 'card' }, h('h2', {}, 'Where the activity comes from'), surfaceCards(o.surfaces)),
        h(
          'section',
          { class: 'card' },
          h('h2', {}, 'Franchise-wise usage'),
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
  const o = await api('GET', `/platform/observability/franchises/${encodeURIComponent(id)}${qs({ days: remembered.days })}`);
  const t = o.totals;
  root.append(
    page(
      o.franchise.name,
      `${o.franchise.code} · ${o.franchise.status} · last ${o.days} days`,
      h('div', { class: 'toolbar' }, h('a', { class: 'btn', href: '#/observability' }, '← All franchises')),
      h(
        'div',
        { class: 'tiles' },
        tile('Active users', num(t.activeUsers), 'who used the application'),
        tile('Activity', num(t.events), `things done in ${o.days} days`),
        tile('Errors', num(t.errors), 'something broke', t.errors ? 'bad' : ''),
        tile('Warnings', num(t.warnings), 'refused or rejected', t.warnings ? 'warn' : ''),
        tile('Slow answers', num(t.slow), 'took over 2 seconds', t.slow ? 'warn' : ''),
        tile('Typical speed', ms(t.p95Ms), '9 in 10 calls are faster'),
      ),
      drawSkyline(o.daily),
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
