// M15 AI & Intelligence screen: the inbox of what the scheduled runs found, today's digest, recommendations (ask, review the exact proposal, approve, create the requisition draft), the risk register with
// cases, forecast accuracy and the owner's AI settings. The screen only shows and sends; every rule (who may see a finding, the approval bound to the exact proposal, the kill switch) is the API's.
// Nothing here writes to another module except through the approval flow: the one thing the AI can create is a purchase requisition DRAFT, which a different person still approves in Purchases.
import { actionLabel } from '../admin-labels.js';
import { api, qs } from '../api.js';
import { action, badge, fmtDate, formDialog, h, table, toast } from '../ui.js';
import { barChartModel } from '../chart-model.js';
import { tabbed } from './crm-admin.js';
import { aiDashboard } from './ai-dashboard.js';
import { shelfTab, trainingTab, voiceTab } from './ai-staff.js';
import { ocrTab } from './ai-ocr.js';
import { cropMapTab, expansionTab, villagesTab } from './ai-analytics.js';

const SEV = { HIGH: 'bad', MEDIUM: 'warn', LOW: 'off' };
const ST = {
  OPEN: 'warn',
  ACKNOWLEDGED: 'warn',
  RESOLVED: 'ok',
  DISMISSED: 'off',
  PRESENTED: 'warn',
  ACCEPTED: 'ok',
  OUTCOME_PENDING: 'ok',
  MEASURED: 'ok',
  REJECTED: 'off',
  EXPIRED: 'off',
};
const sev = (s) => badge(s.toLowerCase(), SEV[s] ?? 'off');
const status = (s) => badge(s.toLowerCase().replaceAll('_', ' '), ST[s] ?? 'off');
const facts = (rows) =>
  h('dl', { class: 'facts' }, ...rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v === null || v === undefined || v === '' ? '-' : String(v))]));
const pct = (v) => (v === null || v === undefined ? 'not measurable' : `${Math.round(v * 1000) / 10}%`);
const note = (text) => h('p', { class: 'muted small' }, text);
const branchOpts = async () => (await api('GET', '/branches')).items.map((b) => ({ value: b.id, label: b.name }));
const productOpts = async () => (await api('GET', '/products?limit=200')).items.map((p) => ({ value: p.id, label: `${p.name}` }));

// ---- inbox --------------------------------------------------------------------------------------------------------------------------------------------------
async function inboxTab(ctx, refresh) {
  const d = await api('GET', '/ai/inbox');
  return h(
    'div',
    {},
    h(
      'div',
      { class: 'toolbar' },
      h('span', { class: 'muted' }, `${d.unread} unread`),
      d.unread ? action('Mark all read', () => api('POST', '/ai/inbox/read-all'), { after: refresh }) : null,
      ctx.perms.includes('ai.governance.manage')
        ? action(
            'Run the daily scan now',
            async () => {
              const r = await api('POST', '/ai/jobs/run');
              toast(r.skipped ? `Skipped: ${r.skipped}` : `Done: ${r.ran.filter((x) => x.outcome === 'OK').length} jobs ran`);
            },
            { after: refresh },
          )
        : null,
    ),
    table(
      [
        { title: '', render: (n) => sev(n.severity) },
        { title: 'What was found', render: (n) => h('div', {}, h('strong', {}, n.title), h('div', { class: 'muted small' }, n.body)) },
        { title: 'When', render: (n) => fmtDate(n.createdAt) },
        {
          title: '',
          render: (n) =>
            n.read ? h('span', { class: 'muted small' }, 'read') : action('Mark read', () => api('POST', `/ai/inbox/${n.id}/read`), { after: refresh }),
        },
      ],
      d.items,
      'Nothing yet. The scheduled scan fills this once a day; the owner can run it now.',
      { tools: false },
    ),
    note('Each notice is shown only to people who may see what it is about, in their own branches.'),
  );
}

// ---- digest --------------------------------------------------------------------------------------------------------------------------------------------------
async function digestTab(ctx, refresh) {
  const d = await api('GET', '/ai/digest?branch=all');
  const snooze = async (x) => {
    const v = await formDialog({
      title: 'Snooze this item',
      intro: x.title,
      fields: [
        { name: 'days', label: 'For how many days (1-30)', type: 'number', value: 3, required: true },
        { name: 'reason', label: 'Why', required: true },
      ],
      submit: (val) => api('POST', '/ai/digest/snooze', { body: { dedupeKey: x.dedupeKey, days: Number(val.days), reason: val.reason } }),
    });
    if (v !== null) await refresh();
  };
  return h(
    'div',
    {},
    h('p', {}, d.summary),
    h('div', { class: 'toolbar' }, h('span', { class: 'muted small' }, `${d.branches ?? 1} branch(es) scanned on ${d.date}`)),
    table(
      [
        { title: '', render: (x) => sev(x.severity) },
        { title: 'What needs attention', render: (x) => h('div', {}, h('strong', {}, x.title), h('div', { class: 'muted small' }, x.detail)) },
        { title: 'Type', render: (x) => x.kind.toLowerCase().replaceAll('_', ' ') },
        {
          title: '',
          render: (x) => (ctx.perms.includes('ai.recommendation.decide') ? h('button', { class: 'btn small', onClick: () => snooze(x) }, 'Snooze') : null),
        },
      ],
      d.items,
      'Nothing needs attention in what was scanned.',
      { tools: false },
    ),
    d.notScanned?.length ? note(`Not scanned for you: ${d.notScanned.join('; ')}`) : null,
  );
}

// ---- recommendations ------------------------------------------------------------------------------------------------------------------------------------------
async function recsTab(ctx, refresh) {
  const can = (p) => ctx.perms.includes(p);
  const ask = async () => {
    const [products, branches] = await Promise.all([productOpts(), branchOpts()]);
    await formDialog({
      title: 'Ask the AI what to reorder',
      intro:
        'It looks at the sales of the last months, the stock now and what is already on order. If there is not enough data it says so instead of guessing.',
      fields: [
        { name: 'product', label: 'Product', type: 'select', options: products, required: true },
        { name: 'branch', label: 'Branch', type: 'select', options: branches, required: true },
      ],
      submitLabel: 'Look at it',
      submit: async (v) => {
        const f = await api('POST', '/ai/forecast/stockout', { body: { product: v.product, branch: v.branch } });
        if (f.state !== 'RECOMMEND') {
          toast(f.reason ?? `Nothing to order (${f.state.toLowerCase().replaceAll('_', ' ')})`, f.state === 'INSUFFICIENT_DATA' ? 'err' : 'ok');
          return;
        }
        await api('POST', '/ai/recommendations/reorder', { body: { product: v.product, branch: v.branch } });
        toast(`Recommendation made: buy ${f.forecast.quantity}`);
      },
    });
    await refresh();
  };
  const review = async (r) => {
    const dry = await api('POST', `/ai/recommendations/${r.id}/dry-run`);
    const p = r.payload;
    await formDialog({
      title: 'Review before you approve',
      fields: [],
      submitLabel: r.status === 'ACCEPTED' ? 'Create the requisition draft' : 'Approve this proposal',
      intro: h(
        'div',
        {},
        h(
          'p',
          { class: 'muted' },
          'Approval is for exactly this proposal. If you change the quantity afterwards the approval stops working and you approve again.',
        ),
        facts([
          ['Buy', p.quantity],
          ['Daily demand', p.dailyDemand],
          ['Runs out around', p.stockoutDate],
          ['Method', p.method],
          ['Confidence', r.confidence === null ? 'not measurable' : pct(r.confidence)],
          ['Expires', fmtDate(r.expiresAt)],
        ]),
        h('h3', {}, 'What would happen'),
        h('p', {}, dry.wouldExecute),
        h('ul', {}, ...dry.checks.map((c) => h('li', {}, `${c.ok ? 'OK' : 'CHECK'}: ${c.name} - ${c.detail}`))),
        h('p', { class: 'muted small' }, `Proposal fingerprint ${r.payloadHash.slice(0, 12)}`),
      ),
      submit: async () => {
        if (r.status === 'ACCEPTED') {
          const t = JSON.parse(sessionStorage.getItem(`agro360.ai.token.${r.id}`) ?? 'null');
          if (!t) throw new Error('The approval token is gone from this session; approve again.');
          const done = await api('POST', `/ai/recommendations/${r.id}/execute`, { body: { approvalToken: t } });
          sessionStorage.removeItem(`agro360.ai.token.${r.id}`);
          toast(`Requisition draft created (${done.domainRef.slice(0, 8)}). A different person approves it in Purchases.`);
        } else {
          const ap = await api('POST', `/ai/recommendations/${r.id}/approve`, { body: { payloadHash: r.payloadHash } });
          sessionStorage.setItem(`agro360.ai.token.${r.id}`, JSON.stringify(ap.token));
          toast('Approved for this exact proposal. Open it again to create the requisition draft.');
        }
      },
    });
    await refresh();
  };
  const reject = async (r) => {
    const v = await formDialog({
      title: 'Reject this recommendation',
      fields: [{ name: 'reason', label: 'Why', required: true }],
      submit: (val) => api('POST', `/ai/recommendations/${r.id}/reject`, { body: { reason: val.reason } }),
    });
    if (v !== null) await refresh();
  };
  const d = await api('GET', '/ai/recommendations');
  return h(
    'div',
    {},
    h('div', { class: 'toolbar' }, can('ai.assistant.use') ? h('button', { class: 'btn', onClick: ask }, 'Ask: what should I reorder?') : null),
    table(
      [
        { title: 'Status', render: (r) => status(r.status) },
        { title: 'Proposal', render: (r) => `Buy ${r.payload.quantity} (${r.kind.replace('inventory.', '')})` },
        { title: 'Runs out around', render: (r) => r.payload.stockoutDate ?? '-' },
        { title: 'Confidence', render: (r) => (r.confidence === null ? 'not measurable' : pct(r.confidence)) },
        { title: 'Made', render: (r) => fmtDate(r.createdAt) },
        {
          title: '',
          render: (r) =>
            ['PRESENTED', 'ACCEPTED'].includes(r.status) && can('ai.recommendation.decide')
              ? h(
                  'span',
                  {},
                  h('button', { class: 'btn small', onClick: () => review(r) }, r.status === 'ACCEPTED' ? 'Create draft' : 'Review & approve'),
                  ' ',
                  h('button', { class: 'btn small', onClick: () => reject(r) }, 'Reject'),
                )
              : r.domainRef
                ? h('span', { class: 'muted small' }, `requisition ${r.domainRef.slice(0, 8)}`)
                : null,
        },
      ],
      d.items,
      'No recommendations yet. Press "Ask" to make one.',
      { tools: false },
    ),
    note(
      'The AI only proposes. A person approves the exact proposal, and the only thing it can create is a requisition draft that someone else approves in Purchases.',
    ),
  );
}

// ---- risks and cases -------------------------------------------------------------------------------------------------------------------------------------------
async function risksTab(ctx, refresh) {
  const can = (p) => ctx.perms.includes(p);
  const open = async (id) => {
    const [c, ev] = await Promise.all([api('GET', `/ai/risks/${id}`), api('GET', `/ai/risks/${id}/evidence`)]);
    const closed = c.status === 'RESOLVED' || c.status === 'DISMISSED';
    await formDialog({
      title: c.title,
      fields: [],
      submitLabel: 'Close window',
      intro: h(
        'div',
        {},
        facts([
          ['Severity', c.severity],
          ['Status', c.status.toLowerCase()],
          ['Due', c.dueDate],
          ['Closing reason', c.resolutionNote],
        ]),
        h('h3', {}, 'Timeline'),
        c.notes.length ? h('ul', {}, ...c.notes.map((n) => h('li', {}, `${fmtDate(n.createdAt)}: ${n.note}`))) : note('No notes yet.'),
        h('h3', {}, 'Evidence'),
        ev.items.length
          ? h('ul', {}, ...ev.items.map((e) => h('li', {}, `${e.kind.toLowerCase().replaceAll('_', ' ')}: ${e.ref}${e.note ? ` (${e.note})` : ''}`)))
          : note('Nothing attached.'),
        !closed && can('ai.recommendation.decide')
          ? h(
              'div',
              { class: 'toolbar' },
              action('Add a note', async () => {
                const v = await formDialog({
                  title: 'Add a note',
                  fields: [{ name: 'note', label: 'Note', required: true }],
                  submit: (val) => api('POST', `/ai/risks/${id}/notes`, { body: { note: val.note } }),
                });
                if (v !== null) toast('Note added');
              }),
              action('Attach evidence', async () => {
                const kinds = ['INVOICE', 'PURCHASE_BILL', 'STOCK_MOVEMENT', 'RECEIPT', 'CUSTOMER', 'PRODUCT', 'DOCUMENT', 'OTHER'].map((k) => ({
                  value: k,
                  label: k.toLowerCase().replaceAll('_', ' '),
                }));
                const v = await formDialog({
                  title: 'Attach evidence',
                  fields: [
                    { name: 'kind', label: 'What kind', type: 'select', options: kinds, required: true },
                    { name: 'ref', label: 'Number or id', required: true },
                  ],
                  submit: (val) => api('POST', `/ai/risks/${id}/evidence`, { body: { kind: val.kind, ref: val.ref } }),
                });
                if (v !== null) toast('Evidence attached');
              }),
              action('Take it (acknowledge)', () => api('POST', `/ai/risks/${id}/status`, { body: { status: 'ACKNOWLEDGED' } })),
              action('Resolve', async () => {
                const v = await formDialog({
                  title: 'Resolve this case',
                  fields: [{ name: 'note', label: 'What was done', required: true }],
                  submit: (val) => api('POST', `/ai/risks/${id}/status`, { body: { status: 'RESOLVED', note: val.note } }),
                });
                if (v !== null) toast('Case resolved');
              }),
              action('Dismiss', async () => {
                const v = await formDialog({
                  title: 'Dismiss this case',
                  fields: [{ name: 'note', label: 'Why it is not a problem', required: true }],
                  submit: (val) => api('POST', `/ai/risks/${id}/status`, { body: { status: 'DISMISSED', note: val.note } }),
                });
                if (v !== null) toast('Case dismissed');
              }),
            )
          : null,
      ),
      submit: async () => {},
    });
    await refresh();
  };
  const d = await api('GET', '/ai/risks');
  return h(
    'div',
    {},
    h(
      'div',
      { class: 'toolbar' },
      h('span', { class: 'muted' }, `${d.summary.open.HIGH} urgent, ${d.summary.open.MEDIUM} to watch, ${d.summary.open.LOW} for information`),
      can('ai.recommendation.decide')
        ? action(
            'Scan now',
            async () => {
              const r = await api('POST', '/ai/risks/scan', { body: {} });
              toast(`${r.created} new, ${r.refreshed} already known`);
            },
            { after: refresh },
          )
        : null,
    ),
    table(
      [
        { title: '', render: (x) => sev(x.severity) },
        { title: 'Finding', render: (x) => x.title },
        { title: 'Type', render: (x) => x.kind.toLowerCase().replaceAll('_', ' ') },
        { title: 'Status', render: (x) => status(x.status) },
        { title: 'Due', render: (x) => x.dueDate ?? '-' },
        { title: '', render: (x) => h('button', { class: 'btn small', onClick: () => open(x.id) }, 'Open') },
      ],
      d.items,
      'The register is empty.',
      { tools: false },
    ),
    note(
      'You see only the findings you are allowed to see: a collection case needs the receivables permission, a staff pattern needs the financial reports permission.',
    ),
  );
}

// ---- forecast accuracy -------------------------------------------------------------------------------------------------------------------------------------------
async function accuracyTab() {
  const branches = await branchOpts();
  const sel = h('select', {}, ...branches.map((b) => h('option', { value: b.value }, b.label)));
  const host = h('div');
  const draw = async () => {
    host.replaceChildren(h('p', { class: 'muted' }, 'Measuring...'));
    const d = await api('GET', `/ai/forecast/overview${qs({ branch: sel.value })}`);
    const s = d.summary;
    const sections = [
      facts([
        ['Products measured', `${s.measured} of ${s.products}`],
        ['Forecast error (WAPE)', pct(s.wape)],
        ['"Same as last week" error', pct(s.naiveWape)],
        ['Baseline at least as good as that', s.beatsNaivePct === null ? 'not measurable' : `${s.beatsNaivePct}% of products`],
        ['Could not be measured', s.notMeasured],
      ]),
      s.worst.length
        ? h(
            'div',
            {},
            h('h3', {}, 'Least accurate'),
            table(
              [
                { title: 'Product', render: (x) => x.skuName },
                { title: 'Error', render: (x) => pct(x.wape) },
              ],
              s.worst,
              '',
              { tools: false },
            ),
          )
        : null,
      d.drifted.length
        ? h(
            'div',
            {},
            h('h3', {}, 'Getting worse'),
            table(
              [
                { title: 'Product', render: (x) => x.skuName },
                { title: 'Recent error', render: (x) => pct(x.drift.recentWape) },
                { title: 'Before', render: (x) => pct(x.drift.referenceWape) },
              ],
              d.drifted,
              '',
              { tools: false },
            ),
          )
        : note('No product is clearly getting worse.'),
      h('h3', {}, 'Trend (one point a day)'),
      table(
        [
          { title: 'Day', render: (x) => x.takenOn },
          { title: 'Products', render: (x) => x.products },
          { title: 'Error', render: (x) => pct(x.wape) },
        ],
        d.history,
        'The first snapshot is saved now; the scheduled scan adds one a day.',
        { tools: false },
      ),
    ];
    // replaceChildren writes a null child as the word "null", so a section with nothing to show is taken out first
    host.replaceChildren(...sections.filter(Boolean));
  };
  sel.addEventListener('change', () => draw().catch((e) => toast(e.message, 'err')));
  await draw();
  return h(
    'div',
    {},
    h('div', { class: 'toolbar' }, h('label', {}, 'Branch ', sel)),
    host,
    note('Each week is forecast from the weeks before it only, then compared with what really sold.'),
  );
}

// ---- owner settings ---------------------------------------------------------------------------------------------------------------------------------------------
async function settingsTab(ctx, refresh) {
  const s = await api('GET', '/ai/settings');
  const edit = async () => {
    const v = await formDialog({
      title: 'AI settings',
      fields: [
        {
          name: 'enabled',
          label: 'AI is switched on',
          type: 'select',
          value: String(s.enabled),
          options: [
            { value: 'true', label: 'On' },
            { value: 'false', label: 'Off (the kill switch)' },
          ],
        },
        { name: 'monthlyQuota', label: 'Calls allowed per month', type: 'number', value: s.monthlyQuota },
        { name: 'minMarginPct', label: 'Lowest margin on a sale, in % (blank = not set)', type: 'number', value: s.minMarginPct ?? '' },
        { name: 'minCashBuffer', label: 'Cash to keep, in rupees (blank = not set)', type: 'number', value: s.minCashBuffer ?? '' },
        { name: 'openHour', label: 'Shop opens at hour 0-23 (blank = 7)', type: 'number', value: s.openHour ?? '' },
        { name: 'closeHour', label: 'Shop closes at hour 1-24 (blank = 21)', type: 'number', value: s.closeHour ?? '' },
      ],
      submit: (val) => {
        const n = (x) => (x === '' || x === undefined ? null : Number(x));
        return api('PUT', '/ai/settings', {
          version: s.version,
          body: {
            enabled: val.enabled === 'true',
            monthlyQuota: Number(val.monthlyQuota),
            minMarginPct: n(val.minMarginPct),
            minCashBuffer: n(val.minCashBuffer),
            openHour: n(val.openHour),
            closeHour: n(val.closeHour),
          },
        });
      },
    });
    if (v !== null) await refresh();
  };
  return h(
    'div',
    {},
    facts([
      ['AI', s.enabled ? 'On' : 'OFF - nothing runs and nothing is sent to the model'],
      ['Calls this month', `${s.usage.used} of ${s.usage.quota}`],
      ['Lowest margin', s.minMarginPct === null ? 'not set (cost is the floor)' : `${s.minMarginPct}%`],
      ['Cash to keep', s.minCashBuffer === null ? 'not set' : s.minCashBuffer],
      ['Shop hours', s.openHour === null && s.closeHour === null ? 'not set (7 to 21 is used)' : `${s.openHour ?? 7}:00 to ${s.closeHour ?? 21}:00`],
    ]),
    h('div', { class: 'toolbar' }, h('button', { class: 'btn', onClick: edit }, 'Change settings')),
    h('h3', {}, 'What the AI did this month'),
    table(
      [
        { title: 'Tool', render: (x) => h('div', { title: x.tool }, actionLabel(x.tool)) }, // the code in the hover text (AUX-194)
        { title: 'Calls', render: (x) => x.calls },
      ],
      s.usage.byTool,
      'Nothing yet.',
      { tools: false },
    ),
  );
}

// ---- weather (UC-257) ---------------------------------------------------------------------------------------------------------------------------------------------
const WX_SEV = { HIGH: 'bad', MEDIUM: 'warn', LOW: 'off' };
const wxTime = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '-');

function weatherCard(v) {
  const e = v.evaluation;
  return h(
    'div',
    { class: 'card' },
    h('h3', {}, v.location.name),
    e?.summary
      ? facts([
          ['Rain, next 24 hours', `${e.summary.rainMm} mm`],
          ['Temperature', `${e.summary.minTempC} to ${e.summary.maxTempC} °C`],
          ['Strongest wind', `${e.summary.maxWindKmh} km/h`],
        ])
      : note(v.unavailable ?? 'No forecast.'),
    ...(e?.alerts ?? []).map((a) =>
      h(
        'div',
        { class: 'wx-alert' },
        badge(a.severity.toLowerCase(), WX_SEV[a.severity]),
        ' ',
        h('strong', {}, a.title),
        h('p', {}, a.detail),
        h('p', { class: 'muted small' }, a.advisory),
      ),
    ),
    e && e.covered && e.alerts.length === 0 ? note('No rule is triggered by this forecast.') : null,
    note(
      v.source
        ? `Source: ${v.source}. Forecast fetched ${wxTime(v.fetchedAt)}${v.stale ? ' (out of date: no alert is made from it)' : ''}.`
        : 'No forecast has been fetched.',
    ),
  );
}

async function weatherTab(ctx, refresh) {
  const o = await api('GET', '/ai/weather/overview');
  const owner = ctx.perms.includes('ai.governance.manage');
  const host = [
    o.providerConfigured ? null : note('No weather provider is set up on the server, so no forecast is fetched and there are no alerts.'),
    o.items.length ? h('div', { class: 'pd-grid' }, ...o.items.map(weatherCard)) : note('No branch has a weather location yet.'),
  ];
  if (!owner) return h('div', {}, ...host);
  const branches = (await api('GET', '/branches')).items;
  const locs = (await api('GET', '/ai/weather/locations')).items;
  const rules = (await api('GET', '/ai/weather/rules')).items;
  const setLocation = async (b) => {
    const cur = locs.find((l) => l.branchId === b.id);
    const unset = branches.filter((x) => !locs.some((l) => l.branchId === x.id));
    const v = await formDialog({
      title: `Weather location of ${b.name}`,
      intro: 'The forecast is taken for this point. Only the latitude and longitude are sent to the weather service.',
      fields: [
        { name: 'name', label: 'Place name', required: true, value: cur?.name ?? b.name },
        { name: 'latitude', label: 'Latitude', type: 'number', step: 'any', required: true, value: cur?.latitude ?? '' },
        { name: 'longitude', label: 'Longitude', type: 'number', step: 'any', required: true, value: cur?.longitude ?? '' },
        // branches in one area share the forecast: one entry can fill every branch that has no location yet (AUX-192)
        ...(unset.length > 1 || (unset.length === 1 && unset[0].id !== b.id)
          ? [
              {
                name: 'everyBranch',
                label: `Also use it for the other ${unset.filter((x) => x.id !== b.id).length} branches with no location`,
                type: 'checkbox',
                value: false,
              },
            ]
          : []),
      ],
      submit: async (val) => {
        const body = { name: val.name, latitude: Number(val.latitude), longitude: Number(val.longitude) };
        await api('PUT', `/ai/weather/locations/${b.id}`, { body: { ...body, ...(cur ? { expectedVersion: cur.version } : {}) } });
        if (val.everyBranch === true || val.everyBranch === 'true')
          for (const x of unset) if (x.id !== b.id) await api('PUT', `/ai/weather/locations/${x.id}`, { body });
      },
    });
    if (v !== null) await refresh();
  };
  const setRule = async (r) => {
    const v = await formDialog({
      title: r.label,
      intro: `Default: ${r.defaultThreshold} ${r.unit}. ${r.basis}.`,
      fields: [
        {
          name: 'threshold',
          label: `Alert ${r.direction === 'ABOVE' ? 'at or above' : 'at or below'} (${r.unit})`,
          type: 'number',
          step: 'any',
          required: true,
          value: r.threshold,
        },
        { name: 'enabled', label: 'Rule is on', type: 'checkbox', value: r.enabled },
      ],
      submit: (val) =>
        api('PUT', `/ai/weather/rules/${r.code}`, {
          body: { threshold: Number(val.threshold), enabled: val.enabled === 'true' || val.enabled === true, expectedVersion: r.version },
        }),
    });
    if (v !== null) await refresh();
  };
  return h(
    'div',
    {},
    ...host,
    h('h3', {}, 'Branches'),
    table(
      [
        { title: 'Branch', render: (b) => b.name },
        {
          title: 'Weather location',
          render: (b) => {
            const l = locs.find((x) => x.branchId === b.id);
            return l ? `${l.name} (${l.latitude}, ${l.longitude})` : 'not set';
          },
        },
        {
          title: '',
          render: (b) =>
            h(
              'span',
              {},
              h('button', { class: 'btn small', onClick: () => setLocation(b) }, 'Set location'),
              ' ',
              locs.some((l) => l.branchId === b.id) && o.providerConfigured
                ? action('Fetch now', () => api('POST', '/ai/weather/refresh', { body: { branch: b.id } }), { after: refresh })
                : null,
            ),
        },
      ],
      branches,
      'No branches.',
      { tools: false },
    ),
    h('h3', {}, 'Alert rules'),
    table(
      [
        { title: 'Rule', render: (r) => r.label },
        { title: 'Threshold', render: (r) => `${r.direction === 'ABOVE' ? '>=' : '<='} ${r.threshold} ${r.unit}${r.isDefault ? ' (default)' : ''}` },
        { title: 'On', render: (r) => (r.enabled ? 'yes' : 'no') },
        { title: '', render: (r) => h('button', { class: 'btn small', onClick: () => setRule(r) }, 'Change') },
      ],
      rules,
      'No rules.',
      { tools: false },
    ),
  );
}

// ---- reports in plain words (UC-250) -----------------------------------------------------------------------------------------------------------------------------
const num = (v) => Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });

/** A horizontal bar chart of the report rows. The table under it carries the same figures, so the chart is an aid and never the only way to read them. */
export function reportChart(rows, groupBy) {
  const m = barChartModel(rows);
  if (!m.drawable) return note(m.reason);
  const zero = m.domain.min < 0 ? (-m.domain.min / (m.domain.max - m.domain.min)) * 100 : 0;
  const summary = m.bars.map((b) => `${b.fullLabel || b.label}: ${num(b.value)}`).join('; ');
  return h(
    'figure',
    { class: 'rpt-chart' },
    h('figcaption', { class: 'muted small' }, `By ${groupBy}${m.omitted ? ` (the first ${m.bars.length} of ${m.bars.length + m.omitted})` : ''}`),
    h(
      'div',
      { class: 'rpt-bars', role: 'img', 'aria-label': `Bar chart by ${groupBy}. ${summary}` },
      ...m.bars.map((b) =>
        h(
          'div',
          { class: 'rpt-row', title: `${b.fullLabel}: ${num(b.value)}` },
          h('span', { class: 'rpt-label' }, b.label),
          h(
            'span',
            { class: 'rpt-track' },
            m.hasNegative ? h('i', { class: 'rpt-zero', style: `left:${zero}%` }) : null,
            h('i', {
              class: `rpt-bar${b.negative ? ' neg' : ''}`,
              style: `left:${(b.start * 100).toFixed(2)}%;width:${Math.max(b.length * 100, 0.6).toFixed(2)}%`,
            }),
          ),
          h('span', { class: 'rpt-value' }, num(b.value)),
        ),
      ),
    ),
  );
}

function answerView(a, ask) {
  if (a.state !== 'ANSWERED') {
    return h(
      'div',
      { class: 'card' },
      h('p', {}, a.message ?? 'I could not read that question.'),
      ...(a.ask ?? []).map((q) =>
        h(
          'div',
          { class: 'toolbar' },
          h('span', { class: 'muted' }, `Which ${q.kind}?`),
          ...q.candidates.map((c) =>
            h('button', { class: 'btn small', onClick: () => ask(null, { [`${q.kind}Id`]: c.id }, a) }, c.hint ? `${c.label} (${c.hint})` : c.label),
          ),
        ),
      ),
      a.options?.length ? note(`You can ask about: ${a.options.join(', ')}.`) : null,
    );
  }
  const t = a.table;
  return h(
    'div',
    { class: 'card' },
    h('h3', {}, a.summary.title),
    ...a.summary.paragraphs.map((p) => h('p', {}, p)),
    t ? reportChart(t.rows, t.groupBy) : null,
    t
      ? table(
          [
            { title: t.groupBy, render: (r) => r.label },
            { title: 'Value', render: (r) => num(r.value) },
            { title: 'Share', render: (r) => (r.sharePct === null || r.sharePct === undefined ? '-' : `${r.sharePct}%`) },
          ],
          t.rows,
          'No rows.',
          { tools: false },
        )
      : null,
    t?.truncated ? note('Only the first rows are shown here.') : null,
    note(a.summary.note ?? 'Written from the report figures only.'),
  );
}

async function reportsTab() {
  const host = h('div');
  let memory = null;
  const input = h('input', { type: 'text', placeholder: 'e.g. sales by product last month', maxlength: 300, 'aria-label': 'Your question', class: 'rpt-q' });
  const ask = async (question, filters, prior) => {
    host.replaceChildren(h('p', { class: 'muted' }, 'Reading the report...'));
    try {
      // choosing between two matches repeats the same question with the chosen id; it is not a follow-up
      const body = { question: question ?? prior?.question ?? input.value, ...(filters ? { filters } : memory ? { previous: memory } : {}) };
      const a = await api('POST', '/ai/reports/run', { body });
      a.question = body.question;
      memory = a.memory ?? memory;
      host.replaceChildren(answerView(a, ask));
    } catch (e) {
      host.replaceChildren(h('p', { class: 'form-error' }, e.message));
    }
  };
  const go = () => (input.value.trim() ? ask(input.value.trim()) : toast('Type a question first', 'err'));
  input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  return h(
    'div',
    {},
    note(
      'Ask about sales, purchases, stock, expiry, collections, profit or tax. The report runs with your own access, and the figures come from it, not from the model.',
    ),
    h(
      'div',
      { class: 'toolbar' },
      input,
      h('button', { class: 'btn', onClick: go }, 'Ask'),
      h('button', { class: 'btn small', onClick: () => ((memory = null), (input.value = ''), host.replaceChildren()) }, 'New question'),
    ),
    host,
  );
}

// ---- product search (UC-264) -------------------------------------------------------------------------------------------------------------------------------
const HOW = { EXACT: 'exact word', SOUND: 'same sound', PREFIX: 'start of the word', ALIAS: 'alias', TYPO: 'spelling' };
const why = (b) =>
  b.how === 'ALIAS'
    ? `"${b.via.typed}" means "${b.via.means}" (${b.field}: ${b.matched})`
    : `"${b.query}" ~ "${b.matched}" in ${b.field} (${HOW[b.how] ?? b.how}${b.distance ? `, ${b.distance} letter off` : ''})`;

async function searchTab(ctx, refresh) {
  const owner = ctx.perms.includes('ai.governance.manage');
  const host = h('div');
  const input = h('input', {
    type: 'search',
    placeholder: 'e.g. makka beej, कपास, urea, mancozev',
    maxlength: 80,
    'aria-label': 'Product name in English, Hindi, Marathi or Hinglish',
    class: 'rpt-q',
  });
  const go = async () => {
    const q = input.value.trim();
    if (!q) return toast('Type a product, crop or pest name first', 'err');
    host.replaceChildren(h('p', { class: 'muted' }, 'Searching...'));
    try {
      const r = await api('GET', `/ai/search/products${qs({ q })}`);
      host.replaceChildren(
        table(
          [
            { title: 'Product', render: (p) => h('div', {}, h('strong', {}, p.name), p.localName ? h('div', { class: 'muted small' }, p.localName) : null) },
            { title: 'Code', render: (p) => p.code },
            { title: 'Category / brand', render: (p) => [p.category, p.brand].filter(Boolean).join(' / ') || '-' },
            { title: 'Match', render: (p) => `${p.score}%` },
            { title: 'Why it matched', render: (p) => h('ul', { class: 'small' }, ...p.because.map((b) => h('li', {}, why(b)))) },
          ],
          r.items,
          'No product matches. Try another spelling, or ask the franchise admin to add an alias.',
          { tools: false },
        ),
        note(`Ranking: ${r.method}. It looks at names, local names, codes, brands, categories and crops; no model guesses.`),
      );
    } catch (e) {
      host.replaceChildren(h('p', { class: 'form-error' }, e.message));
    }
  };
  input.addEventListener('keydown', (e) => e.key === 'Enter' && go());
  const aliases = await api('GET', '/ai/search/aliases');
  const own = aliases.items.filter((a) => a.source === 'FRANCHISE');
  const defaults = aliases.items.filter((a) => a.source === 'DEFAULT');
  const addAlias = async () => {
    const v = await formDialog({
      title: 'Add a search alias',
      intro: 'A word farmers use for a product, crop or pest, and the word your catalogue uses for it. Both find the same products.',
      fields: [
        { name: 'term', label: 'Word farmers use (any script)', required: true },
        { name: 'canonical', label: 'Word in your catalogue', required: true },
        {
          name: 'kind',
          label: 'Kind',
          type: 'select',
          options: ['CROP', 'PEST', 'PRODUCT_TYPE', 'NUTRIENT', 'OTHER'].map((k) => ({ value: k, label: k.toLowerCase().replace('_', ' ') })),
          value: 'OTHER',
        },
      ],
      submit: (val) => api('POST', '/ai/search/aliases', { body: { term: val.term, canonical: val.canonical, kind: val.kind } }),
    });
    if (v !== null) await refresh();
  };
  return h(
    'div',
    {},
    note(
      'Find a product by the name a farmer says it: English, Hindi, Marathi or Hinglish, with spelling slips allowed. You see only what your own access allows.',
    ),
    h('div', { class: 'toolbar' }, input, h('button', { class: 'btn', onClick: go }, 'Search')),
    host,
    h('h3', {}, 'Aliases'),
    note(`${defaults.length} common farm words are built in. ${own.length} added by your franchise.`),
    owner ? h('div', { class: 'toolbar' }, h('button', { class: 'btn small', onClick: addAlias }, 'Add an alias')) : null,
    table(
      [
        { title: 'Word', render: (a) => a.term },
        { title: 'Means', render: (a) => a.canonical },
        { title: 'Kind', render: (a) => a.kind.toLowerCase().replace('_', ' ') },
        { title: 'State', render: (a) => (a.active ? badge('on', 'ok') : badge('off', 'off')) },
        {
          title: '',
          render: (a) =>
            owner
              ? action(
                  a.active ? 'Switch off' : 'Switch on',
                  () => api('POST', `/ai/search/aliases/${a.id}/active`, { body: { active: !a.active, expectedVersion: a.version } }),
                  {
                    after: refresh,
                  },
                )
              : null,
        },
      ],
      own,
      'Your franchise has not added any alias yet.',
      { tools: false },
    ),
  );
}

// ---- marketing message text (UC-267) -----------------------------------------------------------------------------------------------------------------------
async function messagesTab() {
  const [info, branches, products, camps] = await Promise.all([
    api('GET', '/ai/marketing/templates'),
    branchOpts(),
    productOpts(),
    api('GET', '/ai/campaigns/drafts?status=APPROVED').catch(() => ({ items: [] })),
  ]);
  const approved = camps.items ?? [];
  const out = h('div');
  const sel = (name, opts) => h('select', { name, 'aria-label': name }, ...opts.map((o) => h('option', { value: o.value }, o.label)));
  const branch = sel('branch', branches);
  const template = sel(
    'template',
    info.templates.map((t) => ({ value: t.code, label: t.label })),
  );
  const language = sel('language', [
    { value: 'en', label: 'English' },
    { value: 'hi', label: 'Hindi' },
    { value: 'mr', label: 'Marathi' },
  ]);
  const channel = sel(
    'channel',
    info.channels.map((c) => ({ value: c.channel, label: `${c.channel} (${c.limit} characters)` })),
  );
  const product = sel('product', [{ value: '', label: '(no product)' }, ...products]);
  const polish = h('input', { type: 'checkbox', id: 'mkt-polish' });
  const campaign = sel(
    'campaign',
    approved.length ? approved.map((c) => ({ value: c.id, label: `${c.name} (${c.channel})` })) : [{ value: '', label: 'No approved campaign yet' }],
  );
  let last = null;
  const preview = async () => {
    out.replaceChildren(h('p', { class: 'muted' }, 'Preparing the text...'));
    try {
      const body = { branch: branch.value, template: template.value, language: language.value, channel: channel.value };
      if (product.value) body.product = product.value;
      if (polish.checked) body.polish = true;
      last = await api('POST', '/ai/marketing/preview', { body });
      out.replaceChildren(
        h('blockquote', { class: 'mkt-text' }, last.text),
        facts([
          ['Length', `${last.length} of ${last.limit} characters (${last.variant} wording)`],
          ['Shop', last.shop],
          ['Product', last.product?.name],
          ['Price from the price list', last.price ? `Rs ${last.price}` : null],
          ['Model wording', last.polish.message],
        ]),
        last.problems.length ? h('ul', { class: 'form-error' }, ...last.problems.map((p) => h('li', {}, p.message))) : null,
        ...last.notes.map(note),
      );
    } catch (e) {
      last = null;
      out.replaceChildren(h('p', { class: 'form-error' }, e.message));
    }
  };
  const draft = async () => {
    if (!last) return toast('Prepare the text first', 'err');
    if (!campaign.value) return toast('Approve a campaign first (Recommendations tab)', 'err');
    try {
      const r = await api('POST', '/ai/recommendations/campaign-message', { body: { campaignDraft: campaign.value, branch: branch.value, body: last.text } });
      toast(`Saved as a proposal for ${r.payload.customerIds.length} people. A person approves it in Recommendations; nothing is sent.`);
    } catch (e) {
      toast(e.message, 'err');
    }
  };
  return h(
    'div',
    {},
    note(
      `The text comes from fixed, reviewed templates; only the shop, the product and its price-list price are filled in. No offers, claims or prices are invented, and every message ends with the opt-out line. ${info.sending}`,
    ),
    h(
      'div',
      { class: 'toolbar' },
      branch,
      template,
      language,
      channel,
      product,
      h('label', { for: 'mkt-polish', class: 'small' }, polish, ' Let the assistant reword it'),
      h('button', { class: 'btn', onClick: preview }, 'Prepare text'),
    ),
    out,
    h('h3', {}, 'Save as a draft'),
    note(
      'The text is saved as a proposal for the people of an approved campaign. A different person approves it, and a different person queues it in Communications, where consent and quiet hours are checked.',
    ),
    h('div', { class: 'toolbar' }, campaign, h('button', { class: 'btn', onClick: draft }, 'Save as message proposal')),
  );
}

// ---- crop doctor, product list and crop advisory (UC-254/255/256) -------------------------------------------------------------------------------------------------
// Everything shown here is the text of an APPROVED knowledge entry with its source; the screen adds nothing. Owners (ai.governance.manage) also review the entries and answer expert cases.
const AGRO_KS = { DRAFT: 'off', SUBMITTED: 'warn', APPROVED: 'ok', REJECTED: 'bad', RETIRED: 'off' };
const AGRO_KINDS = ['PEST', 'DISEASE', 'DEFICIENCY', 'WEED', 'SOWING', 'NUTRIENT', 'IRRIGATION'];
const AGRO_SEASONS = ['KHARIF', 'RABI', 'ZAID'];
const lines = (t) =>
  String(t ?? '')
    .split('\n')
    .map((x) => x.trim())
    .filter(Boolean);
const readPhoto = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1] ?? '');
    r.onerror = () => reject(new Error('The photo could not be read'));
    r.readAsDataURL(file);
  });

function entryCard(c, extra) {
  const ctl = c.control ?? {};
  return h(
    'div',
    { class: 'card' },
    h('h3', {}, c.names.en, c.names.hi ? ` / ${c.names.hi}` : '', c.names.mr ? ` / ${c.names.mr}` : ''),
    c.confidence !== undefined ? h('p', {}, badge(`${c.level} confidence`, c.level === 'high' ? 'ok' : 'warn'), ` ${pct(c.confidence)} - ${c.basis}`) : null,
    facts([
      ['Kind', c.kind],
      ['Symptoms', (c.symptoms ?? []).join('; ')],
      ['Cultural control', ctl.cultural],
      ['Biological control', ctl.biological],
      ['Chemical control', ctl.chemical],
      ['Recommended ingredients', (ctl.ingredients ?? []).join(', ')],
      [
        'Dose (as the source states it)',
        ctl.dose ? `${ctl.dose.text} [${ctl.dose.source}: ${ctl.dose.sourceRef}]` : 'not stated - see the product label and your KVK',
      ],
      ['Source', c.source ? `${c.source.name}: ${c.source.ref}` : null],
    ]),
    extra ?? null,
  );
}

async function showProducts(entryId, branches) {
  const r = await formDialog({
    title: 'Products in stock',
    intro: 'Stock is counted at one branch.',
    fields: [{ name: 'branch', label: 'Branch', type: 'select', required: true, options: branches }],
    submit: (v) => api('GET', `/ai/agro/knowledge/${entryId}/products?branch=${v.branch}`),
  });
  const host = document.querySelector('#agro-products');
  if (!r || !host) return;
  host.replaceChildren(
    h('h3', {}, `Products for ${r.problem.names.en}`),
    note(r.staffOnly),
    table(
      [
        { title: 'Code', render: (p) => p.code },
        { title: 'Product', render: (p) => p.name },
        { title: 'Matching ingredient', render: (p) => p.matchedIngredients.join(', ') },
        { title: 'In stock', render: (p) => p.stockQty },
      ],
      r.products,
      r.note ?? 'Nothing to list.',
      { tools: false },
    ),
    r.excluded.length
      ? h('details', {}, h('summary', {}, `${r.excluded.length} left out`), ...r.excluded.map((x) => note(`${x.code} ${x.name}: ${x.reason}`)))
      : null,
    note(r.disclaimer),
  );
}

async function advisoryTab(ctx, refresh) {
  const owner = ctx.perms.includes('ai.governance.manage');
  const st = await api('GET', '/ai/agro/status');
  const branches = await branchOpts();
  const out = h('div', { id: 'agro-result' });
  // every box names itself for screen readers and on hover, not only by its placeholder (AUX-193)
  const crop = h('input', { name: 'crop', 'aria-label': 'Crop', title: 'Crop', placeholder: 'Crop, e.g. Tomato', required: true, maxlength: 80 });
  const stage = h('input', { name: 'stage', 'aria-label': 'Crop stage', title: 'Crop stage', placeholder: 'Stage (optional)', maxlength: 60 });
  const symptoms = h('textarea', {
    name: 'symptoms',
    class: 'paste-box',
    'aria-label': 'Symptoms',
    rows: 3,
    maxlength: 1000,
    placeholder: 'What do you see on the plant?',
  });
  const file = h('input', { type: 'file', 'aria-label': 'Photo of the plant', accept: 'image/jpeg,image/png,image/webp', capture: 'environment' });
  const branchSel = h(
    'select',
    { 'aria-label': 'Branch' },
    h('option', { value: '' }, 'Branch (optional)'),
    ...branches.map((b) => h('option', { value: b.value }, b.label)),
  );
  const season = h(
    'select',
    { 'aria-label': 'Season' },
    h('option', { value: '' }, 'Any season'),
    ...AGRO_SEASONS.map((s) => h('option', { value: s }, s.charAt(0) + s.slice(1).toLowerCase())),
  );

  const renderDiagnosis = (r) =>
    out.replaceChildren(
      h('p', { class: r.outcome === 'MATCHED' ? '' : 'warn' }, r.message),
      ...r.candidates.map((c) =>
        entryCard(
          c,
          action('Products in stock', () => showProducts(c.knowledgeId, branches)),
        ),
      ),
      r.case.escalation === 'REQUESTED'
        ? note('This question is with an expert.')
        : action('Ask an expert', async () => {
            await api('POST', `/ai/agro/cases/${r.case.id}/escalate`, { body: {} });
            toast('Sent to an expert');
            await refresh();
          }),
      r.candidates.length ? note(r.verify) : null,
      note(r.disclaimer),
      h('div', { id: 'agro-products' }),
    );
  const ask = async () => {
    const body = {
      crop: crop.value,
      ...(stage.value ? { stage: stage.value } : {}),
      ...(symptoms.value ? { symptoms: symptoms.value } : {}),
      ...(branchSel.value ? { branch: branchSel.value } : {}),
    };
    if (file.files?.[0]) body.image = { mediaType: file.files[0].type, data: await readPhoto(file.files[0]) };
    renderDiagnosis(await api('POST', '/ai/agro/diagnose', { body }));
  };
  const advice = h('div');
  const getAdvice = async () => {
    const r = await api(
      'GET',
      `/ai/agro/advisory${qs({ crop: crop.value, stage: stage.value || undefined, season: season.value || undefined, branch: branchSel.value || undefined })}`,
    );
    advice.replaceChildren(
      r.message ? note(r.message) : null,
      r.weatherNote ? h('p', {}, r.weatherNote) : null,
      ...r.sections.map((s) =>
        h(
          'div',
          { class: 'card' },
          h('h3', {}, s.title),
          h('ul', {}, ...s.items.map((i) => h('li', {}, i.text, h('span', { class: 'muted small' }, ` [${i.source}: ${i.sourceRef}, v${i.version}]`)))),
        ),
      ),
      note(r.disclaimer),
    );
  };
  const answer = async (c) => {
    const v = await formDialog({
      title: `Answer: ${c.crop}`,
      intro: `${c.symptomsText ?? 'Photo only'}. Your answer is kept with your name.`,
      fields: [{ name: 'answer', label: 'Answer', type: 'textarea', required: true }],
      submit: (val) => api('POST', `/ai/agro/cases/${c.id}/answer`, { body: { answer: val.answer } }),
    });
    if (v !== null) await refresh();
  };

  const cases = (await api('GET', '/ai/agro/cases')).items;
  const parts = [
    h('p', { class: 'banner warn' }, st.disclaimer),
    st.message ? note(st.message) : null,
    st.photoConfigured ? null : note('Photo identification is not set up on the server; describe the symptoms instead.'),
    h('h3', {}, 'Crop doctor'),
    h('div', { class: 'toolbar' }, crop, stage, branchSel),
    symptoms,
    h('div', { class: 'toolbar' }, file, action('Ask', ask, { cls: 'btn' }), season, action('Crop advisory', getAdvice)),
    out,
    advice,
    h('h3', {}, 'Questions'),
    table(
      [
        { title: 'Asked', render: (c) => fmtDate(c.createdAt) },
        { title: 'Crop', render: (c) => c.crop },
        { title: 'Result', render: (c) => c.outcome.toLowerCase().replaceAll('_', ' ') },
        { title: 'Expert', render: (c) => (c.escalation === 'NONE' ? '-' : c.escalation === 'REQUESTED' ? 'waiting' : c.expertAnswer) },
        { title: '', render: (c) => (owner && c.escalation === 'REQUESTED' ? h('button', { class: 'btn small', onClick: () => answer(c) }, 'Answer') : null) },
      ],
      cases,
      'No questions yet.',
      { tools: false },
    ),
  ];
  if (owner) {
    const entries = (await api('GET', '/ai/agro/knowledge')).items;
    /** Bulk entry: pick the filled template (CSV), see what is wrong line by line (nothing is saved), then import it as DRAFTS. */
    const importEntries = async () => {
      const picker = h('input', { type: 'file', accept: '.csv,text/csv' });
      picker.addEventListener('change', async () => {
        const f = picker.files?.[0];
        if (!f) return;
        try {
          const csv = await f.text();
          const check = await api('POST', '/ai/agro/knowledge/import', { body: { csv, dryRun: true } });
          if (check.invalid > 0) {
            const lines = check.rows
              .filter((r) => !r.ok)
              .slice(0, 20)
              .map((r) => `line ${r.line} (${r.name || 'no name'}): ${r.errors.map((e) => `${e.field} ${e.message}`).join('; ')}`);
            return void (await formDialog({
              title: `${check.invalid} of ${check.rows.length} rows are wrong`,
              intro: `Nothing was imported. Fix the file and try again.\n${lines.join('\n')}`,
              submitLabel: 'Close',
              fields: [],
            }));
          }
          const ok = await formDialog({
            title: `Import ${check.valid} entries?`,
            intro: 'They are saved as DRAFTS under your name. A different person has to approve each one before staff can see it.',
            submitLabel: 'Import as drafts',
            fields: [],
          });
          if (ok === null) return;
          const r = await api('POST', '/ai/agro/knowledge/import', { body: { csv } });
          toast(`${r.created.length} drafts imported`);
          await refresh();
        } catch (e) {
          toast(e.message, 'err');
        }
      });
      picker.click();
    };
    const newEntry = async () => {
      const v = await formDialog({
        title: 'New knowledge entry',
        intro: 'Copy from a published source (ICAR, state agricultural university, KVK, CIB&RC label). A different person approves it.',
        fields: [
          { name: 'kind', label: 'Kind', type: 'select', required: true, options: AGRO_KINDS.map((k) => ({ value: k, label: k.toLowerCase() })) },
          { name: 'crop', label: 'Crop', required: true },
          { name: 'nameEn', label: 'Name (English)', required: true },
          { name: 'nameHi', label: 'Name (Hindi)' },
          { name: 'nameMr', label: 'Name (Marathi)' },
          { name: 'stage', label: 'Stage' },
          {
            name: 'season',
            label: 'Season',
            type: 'select',
            options: [{ value: '', label: 'any' }, ...AGRO_SEASONS.map((s) => ({ value: s, label: s.toLowerCase() }))],
          },
          { name: 'symptoms', label: 'Symptoms (one per line; problems only)', type: 'textarea' },
          { name: 'summary', label: 'Text (sowing window, nutrient schedule, irrigation)', type: 'textarea' },
          { name: 'cultural', label: 'Cultural control', type: 'textarea' },
          { name: 'biological', label: 'Biological control', type: 'textarea' },
          { name: 'chemical', label: 'Chemical control', type: 'textarea' },
          { name: 'ingredients', label: 'Recommended active ingredients (one per line)', type: 'textarea' },
          { name: 'doseText', label: 'Dose text - ONLY if the source states it', type: 'textarea' },
          {
            name: 'source',
            label: 'Source',
            type: 'select',
            required: true,
            options: ['ICAR', 'SAU', 'KVK', 'CIBRC_LABEL'].map((s) => ({ value: s, label: s })),
          },
          { name: 'sourceRef', label: 'Source reference (title, edition, page)', required: true },
        ],
        submit: (val) =>
          api('POST', '/ai/agro/knowledge', {
            body: Object.fromEntries(
              Object.entries({ ...val, symptoms: lines(val.symptoms), ingredients: lines(val.ingredients) }).filter(
                ([, x]) => x !== '' && !(Array.isArray(x) && x.length === 0),
              ),
            ),
          }),
      });
      if (v !== null) await refresh();
    };
    const step = (label, e, verb, needNote) =>
      action(label, async () => {
        const path = `/ai/agro/knowledge/${e.id}/${verb}`;
        if (needNote) {
          const v = await formDialog({
            title: `${label}: ${e.nameEn}`,
            fields: [{ name: 'note', label: 'Reason', required: true }],
            submit: (val) => api('POST', path, { body: { note: val.note } }),
          });
          if (v === null) return;
        } else await api('POST', path, { body: {} });
        await refresh();
      });
    parts.push(
      h('h3', {}, 'Knowledge review'),
      note('An entry is approved by someone other than its author. Only approved entries are ever shown to staff.'),
      h(
        'div',
        { class: 'toolbar' },
        h('button', { class: 'btn', onClick: newEntry }, 'New entry'),
        h('button', { class: 'btn', onClick: importEntries }, 'Import from CSV'),
      ),
      table(
        [
          { title: 'Crop', render: (e) => e.crop },
          { title: 'Entry', render: (e) => `${e.nameEn} (${e.kind.toLowerCase()})` },
          { title: 'Source', render: (e) => `${e.source}: ${e.sourceRef}` },
          { title: 'Status', render: (e) => badge(e.status.toLowerCase(), AGRO_KS[e.status] ?? 'off') },
          {
            title: '',
            render: (e) =>
              h(
                'span',
                {},
                e.status === 'DRAFT' || e.status === 'REJECTED' ? step('Submit', e, 'submit', false) : null,
                e.status === 'SUBMITTED' ? step('Approve', e, 'approve', false) : null,
                e.status === 'SUBMITTED' ? step('Reject', e, 'reject', true) : null,
                e.status === 'APPROVED' ? step('Retire', e, 'retire', true) : null,
              ),
          },
        ],
        entries,
        'No entries yet. Production starts empty.',
        { tools: false },
      ),
    );
  }
  return h('div', {}, ...parts);
}

export async function aiPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return tabbed(
    ctx,
    'ai',
    'AI & intelligence',
    'Advice from your own data. It never changes anything by itself: a person approves, and nothing is sent without a person.',
    [
      ['inbox', 'Inbox', can('ai.assistant.use'), (s) => inboxTab(ctx, s)],
      ['dashboard', 'Dashboard', can('ai.assistant.use'), (s) => aiDashboard(ctx, s)],
      ['digest', 'Today', can('ai.assistant.use'), (s) => digestTab(ctx, s)],
      ['recs', 'Recommendations', can('ai.recommendation.view'), (s) => recsTab(ctx, s)],
      ['reports', 'Reports', can('ai.assistant.use'), () => reportsTab()],
      ['search', 'Search', can('product.view'), (s) => searchTab(ctx, s)],
      ['messages', 'Messages', can('ai.assistant.use') && can('customer.view') && can('crm.greeting.manage'), () => messagesTab()],
      ['weather', 'Weather', can('ai.assistant.use'), (s) => weatherTab(ctx, s)],
      ['advisory', 'Advisory', can('ai.assistant.use'), (s) => advisoryTab(ctx, s)],
      ['villages', 'Villages', can('ai.assistant.use') && can('reports.sales'), () => villagesTab()],
      ['cropmap', 'Crop map', can('ai.assistant.use') && can('customer.view'), (s) => cropMapTab(ctx, s)],
      ['expansion', 'Expansion', can('ai.assistant.use'), (s) => expansionTab(ctx, s)],
      ['voice', 'Voice', can('ai.assistant.use'), () => voiceTab()],
      ['training', 'Training', can('ai.assistant.use'), (s) => trainingTab(ctx, s)],
      ['shelf', 'Shelf check', can('ai.assistant.use') && can('inventory.view'), (s) => shelfTab(ctx, s)],
      ['documents', 'Documents', can('ai.assistant.use'), () => ocrTab()],
      ['risks', 'Risks & cases', can('ai.recommendation.view'), (s) => risksTab(ctx, s)],
      ['accuracy', 'Forecast accuracy', can('ai.assistant.use') && can('inventory.view'), () => accuracyTab()],
      ['settings', 'Settings', can('ai.governance.manage'), (s) => settingsTab(ctx, s)],
    ],
  );
}
