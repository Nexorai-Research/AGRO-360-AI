// M15 AI & Intelligence screen: the inbox of what the scheduled runs found, today's digest, recommendations (ask, review the exact proposal, approve, create the requisition draft), the risk register with
// cases, forecast accuracy and the owner's AI settings. The screen only shows and sends; every rule (who may see a finding, the approval bound to the exact proposal, the kill switch) is the API's.
// Nothing here writes to another module except through the approval flow: the one thing the AI can create is a purchase requisition DRAFT, which a different person still approves in Purchases.
import { api, qs } from '../api.js';
import { action, badge, fmtDate, formDialog, h, table, toast } from '../ui.js';
import { tabbed } from './crm-admin.js';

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
    host.replaceChildren(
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
    );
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
        { title: 'Tool', render: (x) => x.tool },
        { title: 'Calls', render: (x) => x.calls },
      ],
      s.usage.byTool,
      'Nothing yet.',
      { tools: false },
    ),
  );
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
      ['digest', 'Today', can('ai.assistant.use'), (s) => digestTab(ctx, s)],
      ['recs', 'Recommendations', can('ai.recommendation.view'), (s) => recsTab(ctx, s)],
      ['risks', 'Risks & cases', can('ai.recommendation.view'), (s) => risksTab(ctx, s)],
      ['accuracy', 'Forecast accuracy', can('ai.assistant.use') && can('inventory.view'), () => accuracyTab()],
      ['settings', 'Settings', can('ai.governance.manage'), (s) => settingsTab(ctx, s)],
    ],
  );
}
