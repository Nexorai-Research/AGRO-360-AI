// M15 analytics tabs of the AI screen: Villages (UC-G11), Crop map (UC-G12) and Expansion (UC-G14). The screen only shows what the API computed; the rules (villages under 5 customers left out,
// the simulation labelled as one, no factors = nothing invented) are the API's. The page style rules forbid inline styles, so heat colours are classes (heat-0 to heat-5) and charts are SVG attributes.
import { api, qs } from '../api.js';
import { action, badge, formDialog, h, table, toast } from '../ui.js';

const note = (text) => h('p', { class: 'muted small' }, text);
const money = (v) => (v === null || v === undefined ? '-' : Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 }));
const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const k of kids) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
};
/** 0..1 to one of six classes. */
export const heatClass = (intensity) => `heat heat-${intensity <= 0 ? 0 : Math.min(5, Math.ceil(intensity * 5))}`;

const TREND = { RISING: ['rising', 'ok'], STEADY: ['steady', 'off'], FALLING: ['falling', 'bad'], INSUFFICIENT_DATA: ['not enough history', 'warn'] };

// ---- UC-G11 villages -----------------------------------------------------------------------------------------------------------------------------------------------
export async function villagesTab() {
  const d = await api('GET', '/ai/villages/trends');
  const head = [note(d.method), note(d.rule + (d.suppressedVillages ? ` ${d.suppressedVillages} village(s) left out.` : ''))];
  if (d.state !== 'OK') return h('div', {}, ...head, h('p', { class: 'empty' }, d.reason ?? 'Nothing to show yet.'));
  const latestLabel = d.villages[0].periods[d.villages[0].periods.length - 1].label;
  return h(
    'div',
    {},
    ...head,
    table(
      [
        { title: 'Village', render: (v) => v.village },
        { title: 'Customers', render: (v) => v.customers },
        { title: `Spend per customer (${latestLabel})`, render: (v) => money(v.periods[v.periods.length - 1].perCustomer) },
        { title: 'Credit-adjusted', render: (v) => money(v.adjustedPerCustomer) },
        { title: 'Change', render: (v) => (v.changePct === null ? '-' : `${v.changePct > 0 ? '+' : ''}${v.changePct}%`) },
        { title: 'Trend', render: (v) => badge(...TREND[v.trend]) },
        {
          title: 'Top demand',
          render: (v) =>
            v.demand
              .slice(0, 2)
              .map((x) => `${x.category} (${x.season.toLowerCase()}, ${x.sharePct}%)`)
              .join('; ') || '-',
        },
        {
          title: '',
          render: (v) =>
            action('Why', async () => {
              await formDialog({
                title: v.village,
                intro: v.explanation,
                fields: [],
                submitLabel: 'Close',
                submit: async () => true,
              });
            }),
        },
      ],
      d.villages,
      'Nothing to show yet.',
      { name: 'ai-villages' },
    ),
  );
}

// ---- UC-G12 crop map -----------------------------------------------------------------------------------------------------------------------------------------------
export async function cropMapTab(ctx, refresh) {
  const owner = ctx.perms.includes('ai.governance.manage');
  const hm = await api('GET', '/ai/crops/heatmap');
  const out = [note(hm.rule + (hm.suppressedVillages ? ` ${hm.suppressedVillages} village(s) left out.` : ''))];
  if (hm.state !== 'OK') out.push(h('p', { class: 'empty' }, hm.reason ?? 'Nothing to show yet.'));
  else
    out.push(
      h('h3', {}, 'Crop area by village (acres)'),
      h(
        'div',
        { class: 'heatmap', role: 'table', 'aria-label': 'Crop area by village' },
        h(
          'div',
          { class: 'heat-row heat-head', role: 'row' },
          h('span', { class: 'heat-label' }, 'Village'),
          ...hm.crops.map((c) => h('span', { class: 'heat-col', role: 'columnheader' }, c)),
        ),
        ...hm.rows.map((r) =>
          h(
            'div',
            { class: 'heat-row', role: 'row' },
            h('span', { class: 'heat-label', role: 'rowheader' }, `${r.village} (${r.totalAcres})`),
            ...r.cells.map((c) => h('span', { class: heatClass(c.intensity), role: 'cell', title: `${c.plans} plans` }, c.acres ? String(c.acres) : '')),
          ),
        ),
      ),
    );

  // shortage with what-if
  const sh = h('div', {});
  const state = { horizonDays: 30, leadDays: 7 };
  const loadShortage = async () => {
    const s = await api('GET', `/ai/crops/shortage${qs(state)}`);
    sh.replaceChildren(
      note(s.method),
      s.state !== 'OK'
        ? h('p', { class: 'empty' }, s.reason)
        : table(
            [
              { title: 'Branch', render: (r) => r.branch ?? '-' },
              { title: 'Product', render: (r) => r.product ?? '-' },
              { title: 'Needed', render: (r) => r.demand },
              { title: 'In stock', render: (r) => r.onHand },
              { title: 'On order', render: (r) => r.onOrder },
              { title: 'Shortage', render: (r) => (r.gap > 0 ? badge(String(r.gap), 'bad') : badge('covered', 'ok')) },
              { title: `Short before a new order arrives (${s.leadDays} d)`, render: (r) => r.shortBeforeArrival },
              { title: 'Confidence', render: (r) => r.confidence.toLowerCase() },
              { title: 'Why', render: (r) => r.explanation },
            ],
            s.rows,
            'Nothing to show yet.',
            { name: 'ai-crop-shortage' },
          ),
      s.unassignedPlans
        ? note(`${s.unassignedPlans} crop plan(s) belong to farmers who have never bought, so no branch is known for them and they are not counted.`)
        : null,
    );
  };
  const num = (label, key, min, max) => {
    const input = h('input', { type: 'number', min, max, value: state[key], 'aria-label': label });
    input.addEventListener('change', async () => {
      state[key] = Number(input.value);
      try {
        await loadShortage();
      } catch (e) {
        toast(e.message, 'bad');
      }
    });
    return h('label', {}, `${label} `, input);
  };
  out.push(
    h('h3', {}, 'Predicted shortage'),
    h('div', { class: 'toolbar' }, num('Look ahead (days)', 'horizonDays', 7, 120), num('What if a new order takes (days)', 'leadDays', 0, 60)),
  );
  out.push(sh);
  await loadShortage();

  if (owner) {
    const f = await api('GET', '/ai/crops/factors');
    const products = (await api('GET', '/products?limit=200')).items.map((p) => ({ value: p.id, label: p.name }));
    const edit = async (cur) => {
      const v = await formDialog({
        title: cur ? 'Change factor' : 'New requirement factor',
        intro: 'How much of a product one acre of a crop needs between two ages of the crop (days after sowing). Your own figures; nothing is assumed.',
        fields: [
          { name: 'crop', label: 'Crop (as named in the crop master)', required: true, value: cur?.crop ?? '' },
          { name: 'skuId', label: 'Product', type: 'select', options: products, required: true, value: cur?.skuId },
          { name: 'stage', label: 'Stage', required: true, value: cur?.stage ?? '' },
          { name: 'fromDas', label: 'From day after sowing', type: 'number', required: true, value: cur?.fromDas ?? 0 },
          { name: 'toDas', label: 'To day after sowing', type: 'number', required: true, value: cur?.toDas ?? 30 },
          { name: 'unitsPerAcre', label: 'Units of the product per acre', type: 'number', step: 'any', required: true, value: cur?.unitsPerAcre ?? '' },
        ],
        submit: (val) => {
          const body = {
            crop: val.crop,
            skuId: val.skuId,
            stage: val.stage,
            fromDas: Number(val.fromDas),
            toDas: Number(val.toDas),
            unitsPerAcre: Number(val.unitsPerAcre),
          };
          return cur
            ? api('PUT', `/ai/crops/factors/${cur.id}`, { body: { ...body, expectedVersion: cur.version } })
            : api('POST', '/ai/crops/factors', { body });
        },
      });
      if (v !== null) await refresh();
    };
    out.push(
      h('h3', {}, 'Requirement factors'),
      h(
        'div',
        { class: 'toolbar' },
        action('Add a factor', () => edit(null), { cls: 'btn' }),
      ),
      table(
        [
          { title: 'Crop', render: (x) => x.crop },
          { title: 'Product', render: (x) => x.product ?? '-' },
          { title: 'Stage', render: (x) => x.stage },
          { title: 'Days after sowing', render: (x) => `${x.fromDas} to ${x.toDas}` },
          { title: 'Per acre', render: (x) => x.unitsPerAcre },
          {
            title: '',
            render: (x) =>
              h(
                'span',
                {},
                action('Change', () => edit(x)),
                ' ',
                action(
                  'Remove',
                  async () => {
                    await api('DELETE', `/ai/crops/factors/${x.id}`);
                  },
                  { after: refresh },
                ),
              ),
          },
        ],
        f.items,
        'No factors set yet. Until you add some, the shortage list stays empty.',
        { name: 'ai-crop-factors' },
      ),
    );
  } else out.push(note('Requirement factors are set by the franchise owner.'));
  return h('div', {}, ...out);
}

// ---- UC-G14 expansion ----------------------------------------------------------------------------------------------------------------------------------------------
/** Cumulative cash over 24 months as a line, with the zero line. The table under it has the same numbers. */
export function cashLine(months) {
  const W = 600;
  const H = 160;
  const lo = Math.min(0, ...months.map((m) => m.cumulativeCash));
  const hi = Math.max(0, ...months.map((m) => m.cumulativeCash));
  const span = hi - lo || 1;
  const x = (i) => 10 + (i * (W - 20)) / (months.length - 1);
  const y = (v) => 10 + ((hi - v) * (H - 20)) / span;
  return svg(
    'svg',
    { viewBox: `0 0 ${W} ${H}`, class: 'exp-chart', role: 'img', 'aria-label': 'Cumulative cash over 24 months' },
    svg('line', { x1: 10, x2: W - 10, y1: y(0), y2: y(0), class: 'exp-zero' }),
    svg('polyline', { points: months.map((m, i) => `${x(i)},${y(m.cumulativeCash)}`).join(' '), class: 'exp-line', fill: 'none' }),
  );
}
function showResult(host, r, saveFn) {
  const b = r.base;
  host.replaceChildren(
    h('p', { class: 'exp-banner' }, r.label),
    h(
      'dl',
      { class: 'facts' },
      ...[
        ['Break-even month (monthly operating profit)', b.breakEvenMonth ?? 'not within 24 months'],
        ['Payback month (cumulative cash)', b.paybackMonth ?? 'not within 24 months'],
        ['Cumulative cash at month 24', money(b.cumulativeCash24)],
        ['Most cash needed at once', money(b.peakFunding)],
        ['Gross margin used', `${r.inputs.grossMarginPct}% (${r.marginSource === 'FRANCHISE_HISTORY' ? 'your own last 12 months' : 'entered by you'})`],
      ].flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, String(v))]),
    ),
    cashLine(b.months),
    h('h4', {}, 'What if each assumption is 20% off'),
    table(
      [
        { title: 'Change', render: (s) => s.label },
        { title: 'Break-even', render: (s) => s.breakEvenMonth ?? '-' },
        { title: 'Payback', render: (s) => s.paybackMonth ?? '-' },
        { title: 'Cash at month 24', render: (s) => money(s.cumulativeCash24) },
        { title: 'Most cash needed', render: (s) => money(s.peakFunding) },
      ],
      r.sensitivity,
      '',
      { tools: false },
    ),
    h('h4', {}, 'Month by month'),
    table(
      [
        { title: 'Month', render: (m) => m.month },
        { title: 'Sales', render: (m) => money(m.sales) },
        { title: 'Gross profit', render: (m) => money(m.grossProfit) },
        { title: 'Operating profit', render: (m) => money(m.operatingProfit) },
        { title: 'Working capital', render: (m) => money(m.workingCapital) },
        { title: 'Cash flow', render: (m) => money(m.cashFlow) },
        { title: 'Cumulative cash', render: (m) => money(m.cumulativeCash) },
      ],
      b.months,
      '',
      { name: 'ai-expansion-months' },
    ),
    ...r.notes.map(note),
    saveFn ? action('Save this scenario', saveFn, { cls: 'btn' }) : null,
  );
}
export async function expansionTab(ctx, refresh) {
  const saved = await api('GET', '/ai/expansion/scenarios');
  const host = h('div', {});
  let lastInputs = null;
  const ask = async (cur) => {
    const i = cur ?? {
      investment: '',
      monthlyFixedCost: '',
      matureMonthlySales: '',
      rampPct: [20, 40, 60, 80, 100],
      grossMarginPct: '',
      workingCapitalDays: 30,
    };
    await formDialog({
      title: 'Expansion scenario',
      intro:
        'Your assumptions for a new branch or product line. Leave the margin empty to use your own margin of the last 12 months (needs financial report access).',
      fields: [
        { name: 'investment', label: 'Investment (one-time)', type: 'number', step: 'any', required: true, value: i.investment },
        { name: 'monthlyFixedCost', label: 'Fixed cost per month', type: 'number', step: 'any', required: true, value: i.monthlyFixedCost },
        { name: 'matureMonthlySales', label: 'Sales per month at maturity', type: 'number', step: 'any', required: true, value: i.matureMonthlySales },
        { name: 'rampPct', label: 'Sales ramp, % of mature sales in month 1, 2, 3 ... (last value repeats)', required: true, value: i.rampPct.join(', ') },
        { name: 'grossMarginPct', label: 'Gross margin % (empty = your own history)', type: 'number', step: 'any', value: i.grossMarginPct },
        {
          name: 'workingCapitalDays',
          label: 'Working capital days (stock and credit)',
          type: 'number',
          step: 'any',
          required: true,
          value: i.workingCapitalDays,
        },
      ],
      submitLabel: 'Simulate',
      submit: async (v) => {
        const body = {
          investment: Number(v.investment),
          monthlyFixedCost: Number(v.monthlyFixedCost),
          matureMonthlySales: Number(v.matureMonthlySales),
          rampPct: String(v.rampPct)
            .split(/[,\s]+/)
            .filter(Boolean)
            .map(Number),
          workingCapitalDays: Number(v.workingCapitalDays),
          ...(v.grossMarginPct === '' || v.grossMarginPct === undefined ? {} : { grossMarginPct: Number(v.grossMarginPct) }),
        };
        const r = await api('POST', '/ai/expansion/simulate', { body });
        lastInputs = body;
        showResult(host, r, async () => {
          const f = await formDialog({
            title: 'Save scenario',
            fields: [{ name: 'name', label: 'Name', required: true }],
            submit: (val) => api('POST', '/ai/expansion/scenarios', { body: { name: val.name, inputs: lastInputs } }),
          });
          if (f !== null) await refresh();
        });
        return r;
      },
    });
  };
  const open = async (id) => {
    const s = await api('GET', `/ai/expansion/scenarios/${id}`);
    lastInputs = s.inputs;
    showResult(host, s.result, null);
  };
  return h(
    'div',
    {},
    note('A simulation from your own assumptions. It does not know the future and is not a forecast.'),
    h(
      'div',
      { class: 'toolbar' },
      action('New scenario', () => ask(null), { cls: 'btn' }),
    ),
    table(
      [
        { title: 'Saved scenario', render: (s) => s.name },
        { title: 'Saved', render: (s) => new Date(s.createdAt).toLocaleDateString() },
        {
          title: '',
          render: (s) =>
            h(
              'span',
              {},
              action('Open', () => open(s.id)),
              ' ',
              action(
                'Delete',
                async () => {
                  await api('DELETE', `/ai/expansion/scenarios/${s.id}`);
                },
                { after: refresh },
              ),
            ),
        },
      ],
      saved.items,
      'No saved scenarios yet.',
      { tools: false },
    ),
    host,
  );
}
