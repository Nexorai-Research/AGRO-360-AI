// M13 Reports & Analytics screen: dashboards (owner, branch), sales / purchase / inventory / profitability / collection / tax / loss / customer / staff / branch reports, seasonal comparison,
// saved custom reports and the audit trail report. Every report is one GET with filters; the server decides what this person may see (margin, named customers, branches), this file only draws
// what it is given. CSV download uses the same query with format=csv. Every tab shows its figures as grouped cards; a card opens a full-screen chart (report-kit.js). The search box and the
// filters narrow what is on screen without asking the server again.
import { actionLabel } from '../admin-labels.js';
import { api, apiBlob, apiText, qs } from '../api.js';
import { action, badge, confirmDialog, downloadBlob, fmtDate, formDialog, h, sendHandoff, table, toast } from '../ui.js';
import { dateRange, localDay, modal, plain, put, saveText, textOrNull } from './compliance-ui.js';
import { tabbed } from './crm-admin.js';
import { branchOptions } from './hr-ui.js';
import {
  barChart as kitBarChart,
  breakdownTabs as kitBreakdownTabs,
  chip,
  fmt as kitFmt,
  kpiCard,
  kpiSection,
  matchesText,
  num,
  openDrill as kitOpenDrill,
  qty,
  rowMatches,
  emptyState,
} from './report-kit.js';
import { barsChart, highlightRow } from './report-charts.js';
import { ALERT, activeFilters, biggestEntries, lastDays, ratePct, rupee, tileKind, trendPoints } from '../report-model.js';

// Money on every report carries the rupee sign. The chart kit is shared with other screens, so the format is set here and not in the kit.
const money = rupee;
const fmt = { ...kitFmt, money: rupee };
const barChart = (list, o = {}) => kitBarChart(list, { ...o, format: o.format ?? fmt.money });
const breakdownTabs = (tabs, o) =>
  kitBreakdownTabs(
    tabs.map((x) => ({ ...x, format: x.format ?? fmt.money })),
    o,
  );
const openDrill = (cfg) =>
  kitOpenDrill({
    ...cfg,
    ...(cfg.chart ? { chart: { ...cfg.chart, format: cfg.chart.format ?? fmt.money } } : {}),
    ...(cfg.compare ? { compare: { ...cfg.compare, format: cfg.compare.format ?? fmt.money } } : {}),
  });

const BOM = String.fromCharCode(0xfeff); // written as a code so no invisible character sits in the source
const dash = (v) => (v === null || v === undefined || v === '' ? '-' : v);
const m = (v) => (v === null || v === undefined || v === '' ? '-' : money(v));
const pc = (v) => (v === null || v === undefined || v === '' ? '-' : `${v}%`);
const n = (v) => (v === null || v === undefined || v === '' ? '-' : String(v));
const monthStart = () => `${localDay().slice(0, 7)}-01`;
const col = (title, fn) => ({ title, render: fn });
const money$ = (title, key) => col(title, (r) => h('span', { class: Number(r[key]) < 0 ? 'num money-neg' : 'num' }, m(r[key])));
const text$ = (title, key) => col(title, (r) => dash(r[key]));
const pct$ = (title, key) => col(title, (r) => pc(r[key]));
const qty$ = (title, key) => col(title, (r) => h('span', { class: 'num' }, qty(r[key])));
const scroll = (el) => h('div', { class: 'scroll-x' }, el);
const grid = (tableEl) => scroll(tableEl);
const TIME_GROUPS = ['day', 'month'];
const byLabel = (rows) => [...rows].sort((a, b) => String(a.label).localeCompare(String(b.label)));
const items = (rows, labelKey, valueKey) => rows.map((r) => ({ label: r[labelKey], value: r[valueKey] }));
/** A zero figure says so with one small chip instead of a sentence repeated on every card. */
const zeroChip = (value, label = 'No activity') => (value !== null && value !== undefined && value !== '' && Number(value) === 0 ? { badge: label } : {});
/** The notes the server sends, without the module code in brackets (that is for developers). */
const notes = (list) =>
  list?.length ? h('ul', { class: 'muted report-notes' }, ...list.map((x) => h('li', {}, String(x).replace(/\s*\(M\d{2}\)/g, '')))) : null;

/** What is narrowing the report, as chips, with how much is left and one button that clears it all. Empty when nothing is filtered. */
function filterSummary(parts, count, clear, note) {
  if (!parts.length) return [];
  return [
    h('span', { class: 'muted' }, 'Filtered by'),
    ...parts.map((x) => chip(x, 'ok')),
    count ? h('span', { class: 'muted' }, count) : null,
    h('button', { type: 'button', class: 'btn small', onClick: clear }, 'Clear filters'),
    note ? h('span', { class: 'muted' }, note) : null,
  ].filter(Boolean);
}
const chosen = (el, label) => ({ label, value: el.value, text: el.selectedOptions?.[0]?.textContent ?? '' });

/** A graph under a table: one or more views of the same rows, switched by buttons. views: [{ label, series, mode, rows, format }] */
function graphCard(title, help, views, empty) {
  const host = h('div');
  const bar = h('div', { class: 'graph-views', role: 'group', 'aria-label': `${title}: what to compare` });
  const show = (i) => {
    [...bar.children].forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
    const v = views[i];
    put(
      host,
      barsChart({ rows: v.rows, series: v.series, mode: v.mode ?? 'single', title: `${title}: ${v.label}`, format: v.format ?? fmt.money, empty }),
      v.rows.length > 12 ? h('p', { class: 'muted' }, `The graph shows the first 12 of ${v.rows.length} rows; the table has all of them.`) : null,
    );
  };
  if (views.length > 1)
    bar.append(...views.map((v, i) => h('button', { type: 'button', class: 'btn small', 'aria-pressed': 'false', onClick: () => show(i) }, v.label)));
  show(0);
  return h(
    'section',
    { class: 'drill-card report-graph' },
    h('h3', {}, title),
    help ? h('p', { class: 'muted' }, help) : null,
    views.length > 1 ? bar : null,
    host,
  );
}

/** Net sales, margin, discount and bills through the chosen dates. Asked from the server once per loaded report and kept on it, so typing in the search box does not ask again. */
function salesTrend(d, view) {
  const body = h('div', {}, h('p', { class: 'muted' }, 'Loading...'));
  const { from, to } = d;
  const monthly = trendPoints([], from, to, 'netSales')[0]?.label.length === 7;
  d._trend ??= api('GET', `/reports/sales/analysis${qs({ from, to, branchId: view.branchId(), groupBy: monthly ? 'month' : 'day', limit: 2000 })}`);
  d._trend.then(
    (got) => {
      const metrics = [
        ['Net sales', 'netSales', fmt.money],
        ...(d.totals.margin !== null ? [['Margin', 'margin', fmt.money]] : []),
        ['Discount', 'discount', fmt.money],
        ['Bills', 'bills', fmt.count],
      ];
      const host = h('div');
      const bar = h('div', { class: 'graph-views', role: 'group', 'aria-label': 'Trend: what to show' });
      const show = (i) => {
        [...bar.children].forEach((b, k) => b.setAttribute('aria-pressed', String(k === i)));
        const [title, key, format] = metrics[i];
        put(host, barChart(trendPoints(got.rows, from, to, key), { title, format, horizontal: false }));
      };
      bar.append(...metrics.map(([label], i) => h('button', { type: 'button', class: 'btn small', 'aria-pressed': 'false', onClick: () => show(i) }, label)));
      show(0);
      put(body, bar, host);
    },
    (e) => {
      delete d._trend;
      put(body, h('p', { class: 'form-error' }, e.message));
    },
  );
  return h(
    'section',
    { class: 'drill-card report-graph sales-trend' },
    h('h3', {}, monthly ? 'Month by month trend' : 'Day by day trend'),
    h('p', { class: 'muted' }, 'All sales of the chosen dates and branch; the search and filters above do not narrow this.'),
    body,
  );
}

/**
 * A report tab. cfg: path, csv (file name), groups (group-by options), range (default true), branch (default true), extra() (more query values), controls() (more toolbar items),
 * searchPlaceholder, filters [{ key, label, options: [[value, label]] | optionsFrom(data), kind?, test(row, value, data) }], render(data, view) (the content).
 * view.rows(list, kind) keeps the rows that match the search words and every filter of that kind (default 'rows'); view.period() names the dates on screen.
 */
function reportTab(cfg) {
  return async () => {
    const branches = cfg.branch === false ? null : await branchOptions(true);
    const carry = cfg.carry ?? (cfg.tab ? takeCarry(cfg.tab) : null);
    const range = cfg.range === false ? null : dateRange({ from: carry?.from ?? cfg.from ?? monthStart(), to: carry?.to ?? localDay() });
    const from = range?.from;
    const to = range?.to;
    const branch = branches ? h('select', { 'aria-label': 'Branch' }, ...branches.map((o) => h('option', { value: o.value }, o.label))) : null;
    if (branch && carry?.branchId) branch.value = carry.branchId;
    const group = cfg.groups
      ? h(
          'select',
          { 'aria-label': 'Group by' },
          ...cfg.groups.map((o) => h('option', { value: o.value, selected: o.value === cfg.groups[0].value || null }, o.label)),
        )
      : null;
    const search = h('input', {
      type: 'search',
      class: 'report-search',
      placeholder: cfg.searchPlaceholder ?? 'Search this report',
      'aria-label': 'Search this report',
    });
    const filters = (cfg.filters ?? []).map((f) => ({
      def: f,
      el: h('select', { 'aria-label': f.label }, h('option', { value: '' }, f.label), ...(f.options ?? []).map(([v, l]) => h('option', { value: v }, l))),
    }));
    const body = h('div');
    let last = null;
    const view = {
      q: () => search.value,
      from: () => from?.value ?? '',
      to: () => to?.value ?? '',
      branchId: () => branch?.value || undefined,
      branchName: () => (branch && branch.value ? branch.selectedOptions[0]?.textContent : 'All branches'),
      period: () => [from ? `${from.value} to ${to.value}` : null, branch ? view.branchName() : null].filter(Boolean).join(' · '),
      rows: (list, kind = 'rows') =>
        (list ?? []).filter(
          (r) => rowMatches(r, search.value) && filters.every(({ def, el }) => !el.value || (def.kind ?? 'rows') !== kind || def.test(r, el.value, last)),
        ),
      active: (kind = 'rows') => filters.some(({ def, el }) => el.value && (def.kind ?? 'rows') === kind) || search.value.trim() !== '',
      filterValue: (key) => filters.find(({ def }) => def.key === key)?.el.value ?? '',
    };
    const query = () => ({
      ...(cfg.range === false ? {} : { from: from.value, to: to.value }),
      branchId: branch?.value,
      [cfg.groupParam ?? 'groupBy']: group?.value,
      ...(cfg.extra?.() ?? {}),
    });
    const summary = h('div', { class: 'filter-summary', role: 'status' });
    const draw = () => {
      if (!last) return;
      put(body, cfg.render(last, view));
      for (const { el } of filters) el.classList.toggle('chosen', el.value !== '');
      const parts = activeFilters(
        search.value,
        filters.map((f) => chosen(f.el, f.def.label)),
      );
      const count = cfg.count ? cfg.count(last, view) : Array.isArray(last.rows) ? `${view.rows(last.rows).length} of ${last.rows.length} rows` : '';
      put(
        summary,
        ...filterSummary(
          parts,
          count,
          () => {
            search.value = '';
            for (const { el } of filters) el.value = '';
            draw();
          },
          cfg.csv ? 'Downloads hold every row for the dates and branch chosen above.' : '',
        ),
      );
    };
    const fillOptions = () => {
      for (const { def, el } of filters)
        if (def.optionsFrom) {
          const keep = el.value;
          el.replaceChildren(
            h('option', { value: '' }, def.label),
            ...def.optionsFrom(last).map(([v, l]) => h('option', { value: v, selected: v === keep || null }, l)),
          );
        }
    };
    let ticket = 0;
    const load = async () => {
      const mine = ++ticket;
      put(body, h('p', { class: 'muted' }, 'Loading...'));
      try {
        const got = await api('GET', `${cfg.path}${qs(query())}`);
        if (mine !== ticket) return; // a newer Show was pressed while this one was loading
        last = got;
        last._range = { from: from?.value ?? '', to: to?.value ?? '' };
        fillOptions();
        draw();
      } catch (e) {
        if (mine === ticket) put(body, h('p', { class: 'form-error' }, e.message));
      }
    };
    const csv = async () => {
      try {
        const text = await apiText(`${cfg.path}${qs({ ...query(), format: 'csv' })}`);
        saveText(`${cfg.csv}.csv`, 'text/csv;charset=utf-8', text.startsWith(BOM) ? text : `${BOM}${text}`);
      } catch (e) {
        toast(e.message, 'bad');
      }
    };
    const xlsx = async () => {
      try {
        downloadBlob(`${cfg.csv}.xlsx`, await apiBlob(`${cfg.path}${qs({ ...query(), format: 'xlsx' })}`));
      } catch (e) {
        toast(e.message, 'bad');
      }
    };
    search.addEventListener('input', draw);
    for (const { el } of filters) el.addEventListener('change', draw);
    const bar = h(
      'div',
      { class: 'toolbar report-bar' },
      cfg.range === false ? null : h('label', {}, 'From ', from),
      cfg.range === false ? null : h('label', {}, 'To ', to),
      branch ? h('label', {}, 'Branch ', branch) : null,
      group ? h('label', {}, 'Group by ', group) : null,
      ...(cfg.controls?.() ?? []),
      action('Show', load, { cls: 'btn primary small' }),
      cfg.csv ? action('Download CSV', csv, { cls: 'btn small tool' }) : null,
      cfg.csv ? action('Download Excel', xlsx, { cls: 'btn small tool' }) : null,
    );
    const narrow = h('div', { class: 'toolbar report-bar report-filters' }, search, ...filters.map((f) => f.el));
    load();
    // dates, downloads, search and filters share one strip above the figures (AUX-200)
    return h('div', {}, h('div', { class: 'report-controls' }, bar, narrow), summary, body);
  };
}

// What the Owner dashboard hands to the report it opens (the dates, the branch and, for inventory, which report). The tab that opens reads it once and it is gone, so a later visit starts fresh.
const CARRY_KEY = 'agro360.reports.carry';
const handOver = (x) => {
  try {
    sessionStorage.setItem(CARRY_KEY, JSON.stringify(x));
  } catch {
    /* the report still opens, with its own default dates */
  }
};
const takeCarry = (tab) => {
  try {
    const x = JSON.parse(sessionStorage.getItem(CARRY_KEY) ?? 'null');
    if (x && x.tab === tab) {
      sessionStorage.removeItem(CARRY_KEY);
      return x;
    }
  } catch {
    /* nothing handed over */
  }
  return null;
};
const groupOpts = (...pairs) => pairs.map(([value, label]) => ({ value, label }));
const PREV = ['This period', 'Earlier period'];

/** A card that opens the full-screen chart view of one figure of a grouped report. */
const drillOf = (view, d, o) => () =>
  openDrill({
    title: o.title,
    subtitle: view.period(),
    headline: { label: o.title, value: o.headline },
    ...(o.compare ? { compare: o.compare } : {}),
    chart: {
      heading: o.heading ?? `${o.title} by ${plain(d.groupBy ?? 'row')}`,
      title: o.title,
      items: o.items,
      format: o.format ?? fmt.money,
      horizontal: o.horizontal ?? !TIME_GROUPS.includes(d.groupBy),
    },
    columns: o.columns,
    rows: o.rows,
    empty: o.empty,
    ...(o.note ? { note: o.note } : {}),
  });
const dayRows = (d) => (TIME_GROUPS.includes(d.groupBy) ? byLabel(d.rows) : d.rows);

// ---- reports ------------------------------------------------------------------------------------------------------------------------------------------------------------
const salesTab = reportTab({
  tab: 'sales',
  path: '/reports/sales/analysis',
  csv: 'sales-analysis',
  searchPlaceholder: 'Search products, groups or figures',
  groups: groupOpts(
    ['product', 'Product'],
    ['brand', 'Brand'],
    ['category', 'Category'],
    ['village', 'Village'],
    ['cashier', 'Cashier'],
    ['customer', 'Customer'],
    ['crop', 'Crop'],
    ['branch', 'Branch'],
    ['month', 'Month'],
    ['day', 'Day'],
  ),
  filters: [
    {
      key: 'minSales',
      label: 'Net sales',
      options: [
        ['100', '100 or more'],
        ['1000', '1,000 or more'],
        ['10000', '10,000 or more'],
      ],
      test: (r, v) => num(r.netSales) >= Number(v),
    },
    {
      key: 'margin',
      label: 'Margin',
      options: [
        ['loss', 'Selling at a loss'],
        ['low', 'Under 10%'],
        ['high', '10% or more'],
      ],
      test: (r, v) =>
        r.marginPct === undefined || r.marginPct === null || (v === 'loss' ? num(r.margin) < 0 : v === 'low' ? num(r.marginPct) < 10 : num(r.marginPct) >= 10),
    },
  ],
  render: (d, v) => {
    const margin = d.totals.margin !== null;
    const rows = v.rows(d.rows);
    const base = (k) => dayRows(d).map((r) => ({ label: r.label, value: r[k] }));
    const cols = (k, title, f) => [col(plain(d.groupBy), (r) => r.label), col(title, (r) => h('span', { class: 'num' }, f(r[k]))), pct$('Share', 'sharePct')];
    const card = (label, k, value, f, extra = {}) =>
      kpiCard({
        label,
        value: f === fmt.money ? m(value) : String(value),
        ...zeroChip(value),
        ...extra,
        drill: drillOf(v, d, {
          title: label,
          headline: f === fmt.money ? m(value) : String(value),
          items: base(k),
          format: f,
          columns: cols(k, label, f),
          rows: dayRows(d),
          ...(k === 'netSales' ? { compare: { labels: PREV, values: [d.totals.netSales, d.previous.netSales] } } : {}),
        }),
      });
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, `${v.period()} · grouped by ${plain(d.groupBy)}`),
      kpiSection('Sales', 'What was sold in this period.', [
        card('Net sales', 'netSales', d.totals.netSales, fmt.money),
        card('Bills', 'bills', d.totals.bills, fmt.count),
        card('Average bill', 'avgBill', d.totals.avgBill, fmt.money),
      ]),
      kpiSection('Discount and margin', 'What was given away and what was kept.', [
        card('Discount', 'discount', d.totals.discount, fmt.money, { hint: `${pc(d.totals.discountPct)} of sales` }),
        ...(margin ? [card('Margin', 'margin', d.totals.margin, fmt.money, { hint: `${pc(d.totals.marginPct)} of sales` })] : []),
      ]),
      kpiSection('Against the earlier period', `${d.previous.from} to ${d.previous.to}`, [
        kpiCard({
          label: 'Previous period',
          value: m(d.previous.netSales),
          delta: d.previous.changePct,
          hint: 'Net sales then',
          ...(num(d.previous.netSales) === 0 ? { badge: 'No activity' } : {}),
          drill: drillOf(v, d, {
            title: 'Net sales, earlier period',
            headline: m(d.previous.netSales),
            compare: { labels: PREV, values: [d.totals.netSales, d.previous.netSales] },
            items: base('netSales'),
            columns: cols('netSales', 'Net sales', fmt.money),
            rows: dayRows(d),
          }),
        }),
      ]),
      h('h3', {}, `Sales by ${plain(d.groupBy)}`),
      barChart(
        (TIME_GROUPS.includes(d.groupBy) ? byLabel(rows) : rows).map((r) => ({ label: r.label, value: r.netSales })),
        { horizontal: !TIME_GROUPS.includes(d.groupBy), title: 'Net sales', max: 15 },
      ),
      grid(
        table(
          [
            col(plain(d.groupBy), (r) => r.label),
            qty$('Quantity', 'quantity'),
            money$('Net sales', 'netSales'),
            money$('Discount', 'discount'),
            text$('Bills', 'bills'),
            money$('Average bill', 'avgBill'),
            pct$('Share', 'sharePct'),
            ...(margin ? [money$('Cost', 'cost'), money$('Margin', 'margin'), pct$('Margin %', 'marginPct')] : []),
          ],
          rows,
          v.active() ? 'Nothing matches your search or filters.' : 'No sales in this period.',
          { tools: false },
        ),
      ),
      d.truncated ? h('p', { class: 'muted' }, 'Showing the biggest rows only; narrow the period or the branch to see the rest.') : null,
      graphCard(
        `Sales graph by ${plain(d.groupBy)}`,
        'The same rows as the table above, after your search and filters. Point at a row for the exact figures.',
        [
          {
            label: margin ? 'Net sales, margin and discount' : 'Net sales and discount',
            mode: 'group',
            series: [{ key: 'netSales', label: 'Net sales' }, ...(margin ? [{ key: 'margin', label: 'Margin' }] : []), { key: 'discount', label: 'Discount' }],
            rows: (TIME_GROUPS.includes(d.groupBy) ? byLabel(rows) : rows).map((r) => ({
              label: r.label,
              values: r,
              lines: [
                `Net sales ${m(r.netSales)}`,
                `Discount ${m(r.discount)}`,
                `Quantity ${qty(r.quantity)}`,
                `Bills ${n(r.bills)}`,
                `Share ${pc(r.sharePct)}`,
                ...(margin ? [`Margin ${m(r.margin)} (${pc(r.marginPct)})`] : []),
              ],
            })),
          },
        ],
        ['Nothing to chart', v.active() ? 'Nothing matches your search or filters.' : 'No sales in this period.', 'Change the dates or the filters.'],
      ),
      graphCard(
        'This period against the earlier period',
        `All sales of the branch chosen; the search and filters above do not narrow this. Earlier period: ${d.previous.from} to ${d.previous.to}.`,
        [
          ['Net sales', 'netSales', fmt.money],
          ...(margin ? [['Margin', 'margin', fmt.money]] : []),
          ['Discount', 'discount', fmt.money],
          ['Bills', 'bills', fmt.count],
        ].map(([label, key, format]) => ({
          label,
          format,
          series: [{ key: 'value', label }],
          rows: [
            { label: 'This period', values: { value: d.totals[key] }, lines: [format(d.totals[key])] },
            { label: 'Earlier period', values: { value: d.previous[key] }, lines: [format(d.previous[key])] },
          ],
        })),
        ['Nothing to compare', 'This period and the one before it are both zero for this figure.', 'Pick a wider period.'],
      ),
      salesTrend(d, v),
    );
  },
});

const purchaseTab = reportTab({
  tab: 'purchases',
  path: '/reports/purchases/analysis',
  csv: 'purchase-analysis',
  searchPlaceholder: 'Search suppliers, products or groups',
  groups: groupOpts(
    ['supplier', 'Supplier'],
    ['brand', 'Brand'],
    ['product', 'Product'],
    ['category', 'Category'],
    ['branch', 'Branch'],
    ['month', 'Month'],
    ['day', 'Day'],
  ),
  filters: [
    {
      key: 'minValue',
      label: 'Value',
      options: [
        ['1000', '1,000 or more'],
        ['10000', '10,000 or more'],
        ['100000', '1,00,000 or more'],
      ],
      test: (r, v) => num(r.value) >= Number(v),
    },
  ],
  render: (d, v) => {
    const rows = v.rows(d.rows);
    const cols = [col(plain(d.groupBy), (r) => r.label), money$('Value', 'value'), pct$('Share', 'sharePct')];
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, `${v.period()} · grouped by ${plain(d.groupBy)}`),
      kpiSection('Purchases', 'What was bought in this period.', [
        kpiCard({
          label: 'Purchases',
          icon: 'cart',
          value: m(d.totals.value),
          delta: d.previous.changePct,
          ...zeroChip(d.totals.value),
          drill: drillOf(v, d, {
            title: 'Purchases',
            headline: m(d.totals.value),
            items: dayRows(d).map((r) => ({ label: r.label, value: r.value })),
            columns: cols,
            rows: dayRows(d),
            compare: { labels: PREV, values: [d.totals.value, d.previous.value] },
          }),
        }),
        kpiCard({
          label: 'Bills',
          icon: 'receipt',
          value: n(d.totals.bills),
          ...zeroChip(d.totals.bills),
          drill: drillOf(v, d, {
            title: 'Bills',
            headline: n(d.totals.bills),
            items: dayRows(d).map((r) => ({ label: r.label, value: r.bills })),
            format: fmt.count,
            columns: [col(plain(d.groupBy), (r) => r.label), text$('Bills', 'bills'), money$('Value', 'value')],
            rows: dayRows(d),
          }),
        }),
        kpiCard({
          label: 'Previous period',
          icon: 'calendar',
          value: m(d.previous.value),
          hint: 'Purchases then',
          drill: async () => {
            const then = await api(
              'GET',
              `/reports/purchases/analysis${qs({ from: d.previous.from, to: d.previous.to, branchId: v.branchId(), groupBy: d.groupBy })}`,
            );
            openDrill({
              title: 'Previous period',
              subtitle: `${d.previous.from} to ${d.previous.to} · ${v.branchName()}`,
              headline: { label: 'Purchases then', value: m(d.previous.value) },
              compare: { labels: PREV, values: [d.totals.value, d.previous.value] },
              chart: { heading: `Purchases then by ${plain(d.groupBy)}`, title: 'Purchases', items: items(then.rows, 'label', 'value'), horizontal: true },
              columns: [col(plain(d.groupBy), (r) => r.label), text$('Bills', 'bills'), money$('Value', 'value')],
              rows: then.rows,
              empty: 'Nothing was bought in the earlier period.',
            });
          },
        }),
      ]),
      h(
        'section',
        { class: 'drill-card purchase-chart' },
        h('h3', {}, `Purchases by ${plain(d.groupBy)}`),
        h('p', { class: 'muted' }, 'Each bar is one group; the percentage is its share of all purchases in the period.'),
        barChart(
          (TIME_GROUPS.includes(d.groupBy) ? byLabel(rows) : rows).map((r) => ({
            label: TIME_GROUPS.includes(d.groupBy) || r.sharePct === undefined || r.sharePct === null ? r.label : `${r.label} (${r.sharePct}%)`,
            value: r.value,
          })),
          { horizontal: !TIME_GROUPS.includes(d.groupBy), title: 'Purchases', max: 15 },
        ),
      ),
      grid(
        table(
          [
            col(plain(d.groupBy), (r) => r.label),
            qty$('Quantity', 'quantity'),
            money$('Value', 'value'),
            money$('Tax', 'tax'),
            text$('Bills', 'bills'),
            money$('Average rate', 'avgRate'),
            pct$('Share', 'sharePct'),
          ],
          rows,
          v.active() ? 'Nothing matches your search or filters.' : 'No purchases in this period.',
          { tools: false },
        ),
      ),
      d.priceVariance.length
        ? h(
            'div',
            {},
            h('h3', {}, 'Price movement'),
            h('p', { class: 'muted' }, 'Products bought at different prices in this period, or billed above or below the order rate.'),
            grid(
              table(
                [
                  col('Product', (r) => r.label),
                  money$('Lowest rate', 'minRate'),
                  money$('Highest rate', 'maxRate'),
                  money$('Average rate', 'avgRate'),
                  money$('Order rate', 'avgOrderRate'),
                  pct$('Spread', 'spreadPct'),
                  money$('Billed variance', 'billedVariance'),
                ],
                v.rows(d.priceVariance, 'price'),
                '',
                { tools: false },
              ),
            ),
          )
        : null,
    );
  },
});

// ---- inventory: six reports behind one selector, every one drawn with the same cards ------------------------------------------------------------------------------
const INVENTORY_TYPES = groupOpts(
  ['stock', 'Stock on hand'],
  ['expiry', 'Expiry'],
  ['ageing', 'Stock ageing'],
  ['movement', 'Opening / in / out / closing'],
  ['slow', 'Slow moving'],
  ['lowstock', 'Low stock'],
);
/** Days to expiry in words, coloured: a negative count is an expired batch, not a number to decode. */
const expiryChip = (days) => {
  const d = Number(days);
  if (!Number.isFinite(d)) return '-';
  if (d < 0) return chip(`Expired ${-d} day${-d === 1 ? '' : 's'} ago`, 'bad');
  if (d === 0) return chip('Expires today', 'bad');
  return chip(`In ${d} day${d === 1 ? '' : 's'}`, d <= 30 ? 'warn' : d <= 60 ? 'off' : 'ok');
};
const sumOf = (rows, k) => rows.reduce((t, r) => t + num(r[k]), 0);
/** A titled card around a chart. */
const chartCard = (title, help, chart) => h('section', { class: 'drill-card' }, h('h3', {}, title), help ? h('p', { class: 'muted' }, help) : null, chart);
const share = (v, total) => (total > 0 ? `${Math.round((v / total) * 1000) / 10}%` : '-');
const plural = (n, word) => `${n} ${Number(n) === 1 ? word : /(ch|s|x)$/.test(word) ? `${word}es` : `${word}s`}`;

/**
 * The chart(s) under the Inventory table, chosen by the report and the grouping on screen and drawn from the very rows the table shows (so the search and the filters apply to both).
 * onPick(label) highlights the matching table row.
 */
function inventoryCharts(t, d, rows, onPick) {
  const byDesc = (list, key) => [...list].sort((a, b) => num(b[key]) - num(a[key]));
  const pick = (r) => onPick(r.label);
  if (t === 'stock') {
    const total = sumOf(rows, 'value');
    return [
      chartCard(
        `Stock value by ${plain(d.groupBy)}`,
        'Ranked from the most valuable. Hover a bar for the figures, click it to find its row in the table.',
        barsChart({
          title: `Stock value by ${plain(d.groupBy)}`,
          series: [{ key: 'value', label: 'Value' }],
          format: (v) => m(String(v)),
          rows: byDesc(rows, 'value').map((r) => ({
            label: r.label,
            values: { value: num(r.value) },
            lines: [
              `Value ${m(r.value)}`,
              `On hand ${qty(r.quantity)} units`,
              plural(num(r.batches), 'batch'),
              `${share(num(r.value), total)} of the stock value shown`,
            ],
          })),
          onPick: pick,
          empty: ['No stock to chart', 'There is no stock value for the choices made above.', 'Change the branch, the grouping or the search.'],
        }),
      ),
      chartCard(
        'On hand: reserved and available',
        'Each bar is the stock on hand, split into what is promised to orders (reserved) and what can still be sold (available).',
        barsChart({
          title: 'On hand: reserved and available',
          mode: 'stack',
          series: [
            { key: 'reserved', label: 'Reserved' },
            { key: 'available', label: 'Available' },
          ],
          format: (v) => qty(v),
          rows: byDesc(rows, 'quantity').map((r) => ({
            label: r.label,
            values: { reserved: num(r.reserved), available: num(r.available) },
            lines: [`On hand ${qty(r.quantity)} units`, `Reserved ${qty(r.reserved)}`, `Available ${qty(r.available)}`, plural(num(r.batches), 'batch')],
          })),
          onPick: pick,
          empty: ['No stock to chart', 'There is no stock on hand for the choices made above.', 'Change the branch, the grouping or the search.'],
        }),
      ),
    ];
  }
  if (t === 'expiry') {
    const windows = [
      ['Already expired', (x) => x < 0],
      ['Within 30 days', (x) => x >= 0 && x <= 30],
      ['31 to 60 days', (x) => x > 30 && x <= 60],
      ['61 to 90 days', (x) => x > 60 && x <= 90],
    ];
    const total = sumOf(rows, 'value');
    const bars = windows.map(([label, test]) => {
      const inside = rows.filter((r) => test(num(r.daysLeft)));
      return { label, value: sumOf(inside, 'value'), batches: inside.length, units: sumOf(inside, 'quantity') };
    });
    return [
      chartCard(
        'Stock value by expiry window',
        'How much stock value runs out of time in each window, the most urgent first.',
        barsChart({
          title: 'Stock value by expiry window',
          series: [{ key: 'value', label: 'Value' }],
          format: (v) => m(String(v)),
          rows: bars.map((b) => ({
            label: b.label,
            values: { value: b.value },
            lines: [`Value ${m(String(b.value))}`, plural(b.batches, 'batch'), `${qty(b.units)} units`, `${share(b.value, total)} of the value shown`],
          })),
          onPick: (r) => onPick(r.label),
          empty: ['No batch close to expiry', 'Nothing in the choices above expires in the next 90 days.', 'Good news: there is nothing to act on.'],
        }),
      ),
    ];
  }
  if (t === 'ageing') {
    const ages = [
      ['Up to 30 days', 'upTo30'],
      ['31 to 60 days', 'd31to60'],
      ['61 to 90 days', 'd61to90'],
      ['91 to 180 days', 'd91to180'],
      ['Over 180 days', 'over180'],
    ];
    const total = ages.reduce((s, [, k]) => s + sumOf(rows, k), 0);
    return [
      chartCard(
        'Stock value by age',
        'How long the stock on the shelves has been held. The older it is, the more money is locked up.',
        barsChart({
          title: 'Stock value by age',
          series: [{ key: 'value', label: 'Value' }],
          format: (v) => m(String(v)),
          rows: ages.map(([label, k]) => ({
            label,
            values: { value: sumOf(rows, k) },
            lines: [`Value ${m(String(sumOf(rows, k)))}`, `${share(sumOf(rows, k), total)} of the value shown`],
          })),
          empty: ['No stock to age', 'There is no stock value for the choices made above.', 'Change the branch or the search.'],
        }),
      ),
    ];
  }
  if (t === 'movement') {
    return [
      chartCard(
        'Stock in and out',
        'Received (in) against sold or issued (out) for the dates chosen, the busiest items first.',
        barsChart({
          title: 'Stock in and out',
          mode: 'group',
          series: [
            { key: 'in', label: 'In' },
            { key: 'out', label: 'Out' },
          ],
          format: (v) => qty(v),
          rows: [...rows]
            .sort((a, b) => num(b.in) + num(b.out) - (num(a.in) + num(a.out)))
            .map((r) => ({
              label: r.label,
              values: { in: num(r.in), out: Math.abs(num(r.out)) },
              lines: [`Opening ${qty(r.opening)}`, `In ${qty(r.in)}`, `Out ${qty(r.out)}`, `Closing ${qty(r.closing)} (${m(r.closingValue)})`],
            })),
          onPick: pick,
          empty: ['No stock movement', 'Nothing came in or went out in the dates chosen.', 'Pick a wider period.'],
        }),
      ),
    ];
  }
  if (t === 'slow') {
    const total = sumOf(rows, 'value');
    return [
      chartCard(
        'Money tied up in slow-moving stock',
        'Products that have not sold for a long time, the most valuable first.',
        barsChart({
          title: 'Money tied up in slow-moving stock',
          series: [{ key: 'value', label: 'Value' }],
          format: (v) => m(String(v)),
          rows: byDesc(rows, 'value').map((r) => ({
            label: r.label,
            values: { value: num(r.value) },
            lines: [`Value ${m(r.value)}`, `${qty(r.quantity)} units`, `Last sold ${dash(r.lastSale)}`, `${share(num(r.value), total)} of the value shown`],
          })),
          onPick: pick,
          empty: ['No slow-moving stock', 'Every product has sold recently.', 'Nothing is tied up.'],
        }),
      ),
    ];
  }
  return [
    chartCard(
      'On hand against the reorder level',
      'Products below their reorder level, the furthest below first. A bar that is shorter than the one under it is the shortfall.',
      barsChart({
        title: 'On hand against the reorder level',
        mode: 'group',
        series: [
          { key: 'onHand', label: 'On hand' },
          { key: 'level', label: 'Reorder level' },
        ],
        format: (v) => qty(v),
        rows: byDesc(rows, 'shortfall').map((r) => ({
          label: r.label,
          values: { onHand: num(r.quantity), level: num(r.reorderLevel) },
          lines: [`On hand ${qty(r.quantity)}`, `Reorder level ${qty(r.reorderLevel)}`, `Short by ${qty(r.shortfall)}`],
        })),
        onPick: pick,
        empty: ['No product below its reorder level', 'Every product has enough stock.', 'Nothing to reorder.'],
      }),
    ),
  ];
}

const inventoryTab = async () => {
  const type = h('select', { 'aria-label': 'Report' }, ...INVENTORY_TYPES.map((o) => h('option', { value: o.value }, o.label)));
  // opened from the Owner dashboard: the report that matches the figure, and the same branch
  let carry = takeCarry('inventory');
  if (carry?.report && INVENTORY_TYPES.some((o) => o.value === carry.report)) type.value = carry.report;
  const holder = h('div');
  const draw = async () => {
    const t = type.value;
    const urgent = (rows) => rows.filter((r) => num(r.daysLeft) <= 30).length;
    const cols = {
      stock: (d) => [
        col(plain(d.groupBy), (r) => r.label),
        qty$('On hand', 'quantity'),
        qty$('Reserved', 'reserved'),
        qty$('Available', 'available'),
        qty$('Batches', 'batches'),
        money$('Value', 'value'),
      ],
      expiry: () => [
        col('Product', (r) => r.product),
        text$('Batch', 'batchNo'),
        text$('Branch', 'branch'),
        text$('Expiry', 'expiry'),
        col('Status', (r) => expiryChip(r.daysLeft)),
        qty$('Quantity', 'quantity'),
        money$('Value', 'value'),
      ],
      ageing: () => [
        col('Product', (r) => r.label),
        qty$('Quantity', 'quantity'),
        money$('Up to 30 days', 'upTo30'),
        money$('31-60', 'd31to60'),
        money$('61-90', 'd61to90'),
        money$('91-180', 'd91to180'),
        money$('Over 180', 'over180'),
        money$('Total', 'total'),
      ],
      movement: () => [
        col('Item', (r) => r.label),
        qty$('Opening', 'opening'),
        qty$('In', 'in'),
        qty$('Out', 'out'),
        qty$('Closing', 'closing'),
        money$('Closing value', 'closingValue'),
      ],
      slow: () => [col('Product', (r) => r.label), qty$('Quantity', 'quantity'), money$('Value', 'value'), text$('Last sold', 'lastSale')],
      lowstock: () => [col('Product', (r) => r.label), qty$('On hand', 'quantity'), qty$('Reorder level', 'reorderLevel'), qty$('Short by', 'shortfall')],
    };
    const bucketKeys = [
      ['expired', 'Already expired', 'bad'],
      ['within30', 'Within 30 days', 'warn'],
      ['within60', '31 to 60 days', 'off'],
      ['within90', '61 to 90 days', 'ok'],
    ];
    const cards = (d, v) => {
      const rows = d.rows ?? [];
      if (t === 'expiry') {
        const chart = bucketKeys.map(([k, label]) => ({ label, value: d.buckets[k].value }));
        const bucketCols = [col('Period', (r) => r.label), col('Batches', (r) => String(r.batches)), money$('Value', 'value')];
        const bucketRows = bucketKeys.map(([k, label]) => ({ label, batches: d.buckets[k].batches, value: d.buckets[k].value }));
        return kpiSection(
          'Expiry at a glance',
          'Batches grouped by how soon they expire. Expired and near-expiry batches come first.',
          bucketKeys.map(([k, label, tone]) =>
            kpiCard({
              label,
              value: m(d.buckets[k].value),
              hint: `${d.buckets[k].batches} batch${d.buckets[k].batches === 1 ? '' : 'es'}`,
              tone: d.buckets[k].batches > 0 && (tone === 'bad' || tone === 'warn') ? tone : undefined,
              ...(d.buckets[k].batches === 0 ? { badge: 'None' } : { badge: k === 'expired' ? 'Expired' : 'Upcoming', badgeTone: tone }),
              drill: () =>
                openDrill({
                  title: label,
                  subtitle: v.period(),
                  headline: { label: 'Value at risk', value: m(d.buckets[k].value) },
                  chart: { heading: 'Stock value by expiry window', title: label, items: chart, horizontal: true },
                  columns: bucketCols,
                  rows: bucketRows,
                  note: 'Batches that are already expired cannot be sold; the rest can still be sold or returned to the supplier.',
                }),
            }),
          ),
        );
      }
      const stockDrill =
        (title, value, itemsList, colsList, rowList, f = fmt.money) =>
        () =>
          openDrill({
            title,
            subtitle: v.period(),
            headline: { label: title, value: f === fmt.money ? m(value) : String(value) },
            chart: { heading: title, title, items: itemsList, format: f, horizontal: true },
            columns: colsList,
            rows: rowList,
          });
      if (t === 'stock')
        return kpiSection('Stock on hand', 'What is on the shelves and what it is worth.', [
          kpiCard({
            label: 'Stock value',
            value: m(d.totals.value),
            ...zeroChip(d.totals.value, 'No stock'),
            drill: stockDrill('Stock value', d.totals.value, items(rows, 'label', 'value'), cols.stock(d), rows),
          }),
          kpiCard({
            label: plain(d.groupBy).replace(/^./, (c) => c.toUpperCase()),
            value: String(rows.length),
            hint: 'in this view',
            drill: () =>
              openDrill({
                title: `${plain(d.groupBy)} in this view`,
                subtitle: v.period(),
                headline: { label: 'In this view', value: String(rows.length) },
                chart: { heading: 'Stock value of each', title: 'Stock value', items: items(rows, 'label', 'value'), format: fmt.money, horizontal: true },
                columns: cols.stock(d),
                rows,
                empty: 'Nothing is in this view.',
              }),
          }),
          kpiCard({
            label: 'Batches',
            value: String(sumOf(rows, 'batches')),
            drill: stockDrill('Batches', sumOf(rows, 'batches'), items(rows, 'label', 'batches'), cols.stock(d), rows, fmt.count),
          }),
        ]);
      if (t === 'ageing' && d.buckets)
        return kpiSection('How old is the stock', 'Value of stock by how long it has been held.', [
          kpiCard({
            label: 'Total stock value',
            value: m(d.buckets.total),
            drill: stockDrill('Total stock value', d.buckets.total, items(rows, 'label', 'total'), cols.ageing(), rows),
          }),
          kpiCard({
            label: 'Over 180 days old',
            value: m(d.buckets.over180),
            tone: num(d.buckets.over180) > 0 ? 'warn' : undefined,
            ...(num(d.buckets.over180) === 0 ? { badge: 'None' } : { badge: 'Old stock', badgeTone: 'warn' }),
            drill: stockDrill('Over 180 days old', d.buckets.over180, items(rows, 'label', 'over180'), cols.ageing(), rows),
          }),
        ]);
      if (t === 'movement')
        return kpiSection('Stock movement', 'Opening, received, sold and closing stock for the dates chosen.', [
          kpiCard({
            label: 'Closing value',
            value: m(sumOf(rows, 'closingValue')),
            drill: stockDrill('Closing value', sumOf(rows, 'closingValue'), items(rows, 'label', 'closingValue'), cols.movement(), rows),
          }),
          kpiCard({ label: 'Items moved', value: String(rows.length) }),
        ]);
      if (t === 'slow')
        return kpiSection('Slow moving stock', 'Products that have not sold for a long time.', [
          kpiCard({
            label: 'Value tied up',
            value: m(sumOf(rows, 'value')),
            ...zeroChip(sumOf(rows, 'value'), 'None'),
            drill: stockDrill('Value tied up', sumOf(rows, 'value'), items(rows, 'label', 'value'), cols.slow(), rows),
          }),
          kpiCard({ label: 'Products', value: String(rows.length), ...zeroChip(rows.length) }),
        ]);
      return kpiSection('Low stock', 'Products below their reorder level.', [
        kpiCard({
          label: 'Products to reorder',
          value: String(rows.length),
          tone: rows.length ? 'warn' : undefined,
          ...zeroChip(rows.length),
          drill: stockDrill('Short by', sumOf(rows, 'shortfall'), items(rows, 'label', 'shortfall'), cols.lowstock(), rows, fmt.count),
        }),
        kpiCard({ label: 'Units short', value: qty(sumOf(rows, 'shortfall')) }),
      ]);
    };
    const handed = carry;
    carry = null; // only the first draw uses what the dashboard handed over
    const tab = reportTab({
      ...(handed ? { carry: handed } : {}),
      path: `/reports/inventory/${t}`,
      csv: `inventory-${t}`,
      range: t === 'movement',
      from: `${localDay().slice(0, 4)}-01-01`,
      searchPlaceholder: 'Search products, batches or branches',
      groups:
        t === 'stock'
          ? groupOpts(['product', 'Product'], ['category', 'Category'], ['brand', 'Brand'], ['branch', 'Branch'], ['warehouse', 'Warehouse'])
          : t === 'movement'
            ? groupOpts(['product', 'Product'], ['category', 'Category'], ['brand', 'Brand'], ['branch', 'Branch'])
            : null,
      filters:
        t === 'expiry'
          ? [
              {
                key: 'when',
                label: 'Expiry window',
                options: [
                  ['expired', 'Already expired'],
                  ['30', 'Within 30 days'],
                  ['60', '31 to 60 days'],
                  ['90', '61 to 90 days'],
                ],
                test: (r, val) => {
                  const dl = num(r.daysLeft);
                  return val === 'expired' ? dl < 0 : val === '30' ? dl >= 0 && dl <= 30 : val === '60' ? dl > 30 && dl <= 60 : dl > 60 && dl <= 90;
                },
              },
            ]
          : t === 'stock'
            ? [
                {
                  key: 'stocked',
                  label: 'Stock',
                  options: [
                    ['reserved', 'With reserved stock'],
                    ['value', 'Worth 10,000 or more'],
                  ],
                  test: (r, val) => (val === 'reserved' ? num(r.reserved) > 0 : num(r.value) >= 10000),
                },
              ]
            : [],
      extra: () => ({ days: t === 'expiry' ? '90' : t === 'slow' ? '90' : undefined }),
      render: (d, v) => {
        const rows = v.rows(d.rows ?? []);
        const tableEl = grid(table(cols[t](d), rows, v.active() ? 'Nothing matches your search or filters.' : 'Nothing to show.', { tools: false }));
        return h(
          'div',
          {},
          h('p', { class: 'muted' }, `${plain(INVENTORY_TYPES.find((o) => o.value === t).label).replace(/^./, (c) => c.toUpperCase())} · ${v.period()}`),
          cards(d, v),
          t === 'expiry' && urgent(d.rows ?? []) > 0
            ? h(
                'p',
                { class: 'urgent-note' },
                chip('Needs action', 'bad'),
                urgent(d.rows) === 1 ? '1 batch is expired or expires within 30 days.' : `${urgent(d.rows)} batches are expired or expire within 30 days.`,
              )
            : null,
          tableEl,
          // the chart sits under the table and is drawn from the same rows, so the search, the filters and the branch apply to both
          ...inventoryCharts(t, d, rows, (label) => highlightRow(tableEl, label)),
        );
      },
    });
    put(holder, await tab());
  };
  type.addEventListener('change', draw);
  await draw();
  return h('div', {}, h('div', { class: 'toolbar report-bar' }, h('label', {}, 'Report ', type)), holder);
};

const profitTab = reportTab({
  tab: 'profit',
  path: '/reports/profitability',
  csv: 'profitability',
  searchPlaceholder: 'Search products or groups',
  groups: groupOpts(['product', 'Product'], ['brand', 'Brand'], ['category', 'Category'], ['batch', 'Batch']),
  filters: [
    {
      key: 'margin',
      label: 'Margin',
      options: [
        ['loss', 'Losing money'],
        ['low', 'Under 10%'],
        ['good', '10% or more'],
      ],
      test: (r, v) => (v === 'loss' ? num(r.margin) < 0 : v === 'low' ? num(r.marginPct) < 10 : num(r.marginPct) >= 10),
    },
    {
      key: 'disc',
      label: 'Discount',
      options: [
        ['none', 'No discount'],
        ['given', 'Discount given'],
        ['heavy', 'Heavy discount (15% or more)'],
        ['below', 'Sold below cost'],
      ],
      test: (r, val, data) =>
        val === 'none'
          ? num(r.discount) === 0
          : val === 'given'
            ? num(r.discount) > 0
            : val === 'heavy'
              ? num(r.discountPct) >= (data?.leakage?.discountThresholdPct ?? 15)
              : num(r.margin) < 0,
    },
  ],
  render: (d, v) => {
    const rows = v.rows(d.rows);
    const cols = (k, title, f = fmt.money) => [
      col(plain(d.groupBy), (r) => r.label),
      col(title, (r) => h('span', { class: 'num' }, f(r[k]))),
      pct$('Margin %', 'marginPct'),
    ];
    const card = (label, k, value, extra = {}) =>
      kpiCard({
        label,
        value: m(value),
        ...zeroChip(value),
        ...extra,
        drill: drillOf(v, d, { title: label, headline: m(value), items: items(d.rows, 'label', k), columns: cols(k, label), rows: d.rows }),
      });
    const lk = d.leakage;
    const leak = (title, help, count, content) =>
      h(
        'section',
        { class: 'leak-card' },
        h('div', { class: 'leak-head' }, h('h4', {}, title), chip(count ? `${count} to look at` : 'All clear', count ? 'warn' : 'ok')),
        h('p', { class: 'muted' }, help),
        content,
      );
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, `${v.period()} · grouped by ${plain(d.groupBy)}`),
      kpiSection('Profit', 'What was sold, what it cost and what was kept.', [
        card('Net sales', 'netSales', d.totals.netSales),
        card('Cost of goods sold', 'cost', d.totals.cost),
        card('Margin', 'margin', d.totals.margin, { hint: `${pc(d.totals.marginPct)} of sales` }),
        kpiCard({
          label: 'Returned',
          value: m(lk.returns.returnedValue),
          hint: `Margin lost ${m(lk.returns.marginLost)}`,
          ...zeroChip(lk.returns.returnedValue, 'No returns'),
          drill: () =>
            openDrill({
              title: 'Returned',
              subtitle: v.period(),
              headline: { label: 'Returned value', value: m(lk.returns.returnedValue) },
              chart: {
                heading: 'Returned value and the margin it took away',
                title: 'Returned',
                items: [
                  { label: 'Returned value', value: lk.returns.returnedValue },
                  { label: 'Margin lost', value: lk.returns.marginLost },
                ],
                horizontal: true,
              },
            }),
        }),
      ]),
      h('h3', {}, `Margin by ${plain(d.groupBy)}`),
      barChart(
        rows.map((r) => ({ label: r.label, value: r.margin })),
        { horizontal: true, title: 'Margin', max: 15 },
      ),
      grid(
        table(
          [
            col(plain(d.groupBy), (r) => r.label),
            qty$('Quantity', 'quantity'),
            money$('Net sales', 'netSales'),
            money$('Cost', 'cost'),
            money$('Margin', 'margin'),
            pct$('Margin %', 'marginPct'),
            money$('Discount', 'discount'),
            pct$('Discount %', 'discountPct'),
          ],
          rows,
          v.active() ? 'Nothing matches your search or filters.' : 'No sales in this period.',
          { tools: false },
        ),
      ),
      chartCard(
        `Net sales, discount and margin by ${plain(d.groupBy)}`,
        'Where the discounts eat into profit: for each row, what it sold for, the discount given and the margin kept (a red bar is a loss). Hover for the figures.',
        barsChart({
          title: `Net sales, discount and margin by ${plain(d.groupBy)}`,
          mode: 'group',
          max: 10,
          series: [
            { key: 'net', label: 'Net sales' },
            { key: 'discount', label: 'Discount given' },
            { key: 'margin', label: 'Margin' },
          ],
          format: (x) => m(String(x)),
          rows: [...rows]
            .sort((a, b) => num(b.netSales) - num(a.netSales))
            .map((r) => ({
              label: r.label,
              values: { net: num(r.netSales), discount: num(r.discount), margin: num(r.margin) },
              lines: [
                `Net sales ${m(r.netSales)}`,
                `Cost ${m(r.cost)}`,
                `Margin ${m(r.margin)} (${pc(r.marginPct)})`,
                `Discount ${m(r.discount)} (${pc(r.discountPct)})`,
              ],
            })),
          empty: ['No sales to chart', 'Nothing was sold for the choices made above.', 'Change the dates, the branch or the search.'],
        }),
      ),
      chartCard(
        'Where discounts fall',
        'Every billed line sits in one discount band; lines sold below cost are counted on their own, so a line can be in a band and below cost too. Each bar is the number of lines.',
        barsChart({
          title: 'Billed lines by discount band',
          series: [{ key: 'lines', label: 'Lines' }],
          format: (x) => String(x),
          rows: (lk.discountBands ?? []).map((b) => ({
            label: b.label,
            values: { lines: b.lines },
            lines: [plural(b.lines, 'line'), `Sold for ${m(b.netSales)} (gross ${m(b.gross)})`, `Discount given ${m(b.discount)}`, `Margin ${m(b.margin)}`],
          })),
          empty: ['No billed lines', 'Nothing was billed in this period, so there are no discounts to group.', 'Change the dates or the branch.'],
        }),
      ),
      h('h3', {}, 'Where profit leaks'),
      h(
        'div',
        { class: 'leak-grid' },
        leak(
          'Sold below cost',
          'Products that were billed for less than they cost.',
          lk.belowCost.length,
          grid(
            table(
              [
                col('Product', (r) => r.label),
                text$('Bills', 'bills'),
                qty$('Quantity', 'quantity'),
                money$('Price per unit', 'unitPrice'),
                money$('Cost per unit', 'unitCost'),
                money$('Sold for', 'netSales'),
                money$('Cost', 'cost'),
                money$('Discount given', 'discount'),
                money$('Loss', 'loss'),
              ],
              v.rows(lk.belowCost, 'leak'),
              'Nothing was sold below cost.',
              { tools: false },
            ),
          ),
        ),
        leak(
          `Heavy discounts (${lk.discountThresholdPct}% or more on a line)`,
          'Products where a large discount was given.',
          lk.heavyDiscount.length,
          grid(
            table(
              [
                col('Product', (r) => r.label),
                text$('Bills', 'bills'),
                text$('Lines', 'lines'),
                money$('Billed before discount', 'gross'),
                money$('Discount given', 'discount'),
                pct$('Average discount', 'discountPct'),
                pct$('Highest', 'maxPct'),
                money$('Sold for', 'netSales'),
                money$('Margin', 'margin'),
              ],
              v.rows(lk.heavyDiscount, 'leak'),
              'No heavy discounts.',
              { tools: false },
            ),
          ),
        ),
      ),
    );
  },
});

const AGEING = [
  ['notDue', 'Not yet due', 'ok'],
  ['days1to30', '1-30 days late', 'off'],
  ['days31to60', '31-60 days late', 'warn'],
  ['days61to90', '61-90 days late', 'warn'],
  ['over90', 'Over 90 days late', 'bad'],
];
const collectionTab = reportTab({
  tab: 'collections',
  path: '/reports/collections/efficiency',
  csv: 'collection-efficiency',
  searchPlaceholder: 'Search branches, villages or customers',
  groups: groupOpts(['branch', 'Branch'], ['village', 'Village'], ['customer', 'Customer']),
  filters: [
    {
      key: 'eff',
      label: 'Efficiency',
      options: [
        ['low', 'Under 50%'],
        ['mid', '50% to 80%'],
        ['high', '80% or more'],
        ['owed', 'Still owed only'],
      ],
      test: (r, val) =>
        val === 'owed'
          ? num(r.outstanding) > 0
          : val === 'low'
            ? num(r.efficiencyPct) < 50
            : val === 'mid'
              ? num(r.efficiencyPct) >= 50 && num(r.efficiencyPct) < 80
              : num(r.efficiencyPct) >= 80,
    },
    { key: 'bucket', label: 'Ageing bucket', kind: 'ageing', options: AGEING.map(([k, l]) => [k, l]), test: (b, val) => b.key === val },
  ],
  render: (d, v) => {
    const rows = v.rows(d.rows);
    const owed = sumOf(d.rows, 'outstanding');
    const cols = (k, title, f = fmt.money) => [
      col(plain(d.groupBy), (r) => r.label),
      col(title, (r) => h('span', { class: 'num' }, f(r[k]))),
      money$('Still owed', 'outstanding'),
    ];
    const card = (label, k, value, f = fmt.money, extra = {}) =>
      kpiCard({
        label,
        value: f(value),
        ...zeroChip(value),
        ...extra,
        drill: drillOf(v, d, { title: label, headline: f(value), items: items(d.rows, 'label', k), format: f, columns: cols(k, label, f), rows: d.rows }),
      });
    const buckets = AGEING.map(([k, label, tone]) => ({ key: k, label, tone, value: d.ageing[k] }));
    const ageingChart = buckets.map((b) => ({ label: b.label, value: b.value }));
    const shownBuckets = v.rows(buckets, 'ageing');
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, `${v.period()} · grouped by ${plain(d.groupBy)}`),
      kpiSection('Collection health', 'How much was due, how much came in, and how much is still owed.', [
        card('Due', 'due', d.totals.due),
        card('Collected', 'collected', d.totals.collected),
        card('Efficiency', 'efficiencyPct', d.totals.efficiencyPct, fmt.percent, { hint: 'Collected out of due' }),
        card('Still owed', 'outstanding', owed, fmt.money, { tone: owed > 0 ? 'warn' : undefined, ...(owed > 0 ? { hint: 'Money to follow up' } : {}) }),
        card('Written off / settled / credited', 'adjusted', d.totals.adjusted),
      ]),
      kpiSection(
        'How late is it',
        'Money still owed, by how many days it is overdue.',
        shownBuckets.map((b) =>
          kpiCard({
            label: b.label,
            value: m(b.value),
            tone: num(b.value) > 0 && (b.tone === 'bad' || b.tone === 'warn') ? b.tone : undefined,
            ...(num(b.value) === 0 ? { badge: 'No activity' } : {}),
            drill: () =>
              openDrill({
                title: b.label,
                subtitle: v.period(),
                headline: { label: b.label, value: m(b.value) },
                chart: { heading: 'Money owed by how late it is', title: 'Ageing', items: ageingChart, horizontal: true },
                columns: [col('Bucket', (r) => r.label), money$('Amount', 'value')],
                rows: buckets,
              }),
          }),
        ),
      ),
      d.promises
        ? kpiSection('Promises to pay', 'Customers who promised a payment date.', [
            kpiCard({
              label: 'Promises kept',
              value: `${d.promises.kept} of ${d.promises.kept + d.promises.partial + d.promises.broken}`,
              hint: `${d.promises.keptRatePct === null || d.promises.keptRatePct === undefined ? 'Nothing judged yet' : `${pc(d.promises.keptRatePct)} kept`} · ${d.promises.pending} still pending`,
              ...(d.promises.kept + d.promises.partial + d.promises.broken === 0 ? { badge: 'No activity' } : {}),
              drill: () =>
                openDrill({
                  title: 'Promises to pay',
                  subtitle: v.period(),
                  headline: { label: 'Kept', value: `${d.promises.kept} of ${d.promises.kept + d.promises.partial + d.promises.broken} judged` },
                  chart: {
                    heading: 'How the promises ended',
                    title: 'Promises',
                    items: [
                      { label: 'Kept', value: d.promises.kept },
                      { label: 'Partly kept', value: d.promises.partial },
                      { label: 'Broken', value: d.promises.broken },
                      { label: 'Pending', value: d.promises.pending },
                    ],
                    format: fmt.count,
                    horizontal: true,
                  },
                }),
            }),
          ])
        : null,
      h('h3', {}, `Collections by ${plain(d.groupBy)}`),
      grid(
        table(
          [
            col(plain(d.groupBy), (r) => r.label),
            money$('Due', 'due'),
            money$('Collected', 'collected'),
            money$('Adjusted', 'adjusted'),
            pct$('Efficiency', 'efficiencyPct'),
            money$('Still owed', 'outstanding'),
            text$('Documents', 'documents'),
          ],
          rows,
          v.active() ? 'Nothing matches your search or filters.' : 'Nothing was due in this period.',
          { tools: false },
        ),
      ),
      graphCard(
        `Due, collected and still owed by ${plain(d.groupBy)}`,
        'The same rows as the table above, after your search and filters.',
        [
          {
            label: 'Due, collected, still owed',
            mode: 'group',
            series: [
              { key: 'due', label: 'Due' },
              { key: 'collected', label: 'Collected' },
              { key: 'outstanding', label: 'Still owed' },
            ],
            rows: rows.map((r) => ({
              label: r.label,
              values: r,
              lines: [`Due ${m(r.due)}`, `Collected ${m(r.collected)}`, `Still owed ${m(r.outstanding)}`, `Efficiency ${pc(r.efficiencyPct)}`],
            })),
          },
        ],
        ['Nothing to chart', v.active() ? 'Nothing matches your search or filters.' : 'Nothing was due in this period.', 'Change the dates or the filters.'],
      ),
      graphCard(
        'How late the money is',
        'Money still owed by how many days it is overdue; the Ageing bucket filter narrows it.',
        [
          {
            label: 'Amount',
            series: [{ key: 'value', label: 'Still owed' }],
            rows: shownBuckets.map((b) => ({ label: b.label, values: b, lines: [m(b.value)] })),
          },
        ],
        ['Nothing is owed', 'No money is outstanding in these ageing buckets.', 'Choose another bucket or period.'],
      ),
      notes(d.notes),
    );
  },
});

const RATES = [
  ['0', '0%'],
  ['5', '5%'],
  ['12', '12%'],
  ['18', '18%'],
  ['28', '28%'],
];
const taxTab = reportTab({
  path: '/reports/tax/summary',
  csv: 'tax-summary',
  searchPlaceholder: 'Search a tax rate or month',
  count: (d, v) =>
    `${v.rows(d.output, 'rate').length + v.rows(d.input, 'rate').length} of ${d.output.length + d.input.length} rate rows, ${v.rows(d.months, 'month').length} of ${d.months.length} months`,
  filters: [
    { key: 'rate', label: 'Tax rate', kind: 'rate', options: RATES, test: (r, val) => Number(r.ratePct) === Number(val) },
    {
      key: 'net',
      label: 'Net payable',
      kind: 'month',
      options: [
        ['pay', 'Payable (above zero)'],
        ['credit', 'Credit (below zero)'],
      ],
      test: (r, val) => (val === 'pay' ? num(r.netPayable) > 0 : num(r.netPayable) < 0),
    },
  ],
  render: (d, v) => {
    const monthChart = (k) => byLabel(d.months.map((r) => ({ label: r.month, value: r[k] })));
    const rateCols = (title, key) => [col('Rate', (r) => ratePct(r.ratePct)), money$('Taxable value', 'taxable'), money$(title, key)];
    const mCols = [text$('Month', 'month'), money$('Output tax', 'outputTax'), money$('Input tax', 'inputTax'), money$('Net payable', 'netPayable')];
    const card = (label, value, k, rateRows, extra = {}) =>
      kpiCard({
        label,
        value: m(value),
        ...extra,
        drill: () =>
          openDrill({
            title: label,
            subtitle: v.period(),
            headline: { label, value: m(value) },
            chart: { heading: `${label}, month by month`, title: label, items: monthChart(k), horizontal: false },
            columns: mCols,
            rows: d.months,
            note: rateRows?.length ? `By rate: ${rateRows.map((r) => `${ratePct(r.ratePct)} = ${m(r.tax)}`).join(', ')}` : undefined,
          }),
      });
    const credit = num(d.totals.netPayable) < 0;
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, v.period()),
      kpiSection('Tax at a glance', 'Tax charged on sales, tax paid on purchases, and the difference.', [
        card('Output tax (sales)', d.totals.outputTax, 'outputTax', d.output, zeroChip(d.totals.outputTax)),
        card('Input tax (purchases)', d.totals.inputTax, 'inputTax', d.input, zeroChip(d.totals.inputTax)),
        card('Net payable (indicative)', d.totals.netPayable, 'netPayable', null, {
          hint: credit ? 'More tax paid than collected: a credit to carry forward' : 'Collected on sales less paid on purchases',
          tone: credit ? 'ok' : undefined,
        }),
      ]),
      h(
        'div',
        { class: 'cards-stack' },
        h(
          'section',
          { class: 'drill-card' },
          h('h3', {}, 'Sales by tax rate'),
          grid(
            table(
              [...rateCols('Tax', 'tax').slice(0, 2), money$('CGST', 'cgst'), money$('SGST', 'sgst'), money$('IGST', 'igst'), money$('Tax', 'tax')],
              v.rows(d.output, 'rate'),
              'No sales in this period.',
              { tools: false },
            ),
          ),
        ),
        h(
          'section',
          { class: 'drill-card' },
          h('h3', {}, 'Purchases by tax rate'),
          grid(table(rateCols('Tax', 'tax'), v.rows(d.input, 'rate'), 'No purchases in this period.', { tools: false })),
        ),
      ),
      h(
        'section',
        { class: 'drill-card' },
        h('h3', {}, 'Month by month'),
        grid(
          table(mCols, v.rows(d.months, 'month'), v.active('month') ? 'Nothing matches your search or filters.' : 'No tax in this period.', { tools: false }),
        ),
      ),
      notes(d.notes),
    );
  },
});

const lossTab = reportTab({
  path: '/reports/losses',
  csv: 'loss-report',
  searchPlaceholder: 'Search products, reasons or groups',
  groups: groupOpts(['product', 'Product'], ['brand', 'Brand'], ['category', 'Category'], ['branch', 'Branch'], ['reason', 'Reason'], ['month', 'Month']),
  filters: [
    {
      key: 'loss',
      label: 'Loss',
      options: [
        ['with', 'With a loss only'],
        ['big', '1,000 or more'],
      ],
      test: (r, val) => (val === 'with' ? num(r.value) > 0 : num(r.value) >= 1000),
    },
  ],
  render: (d, v) => {
    const rows = v.rows(d.rows);
    const cols = (k, title, f = fmt.money) => [
      col(plain(d.groupBy), (r) => r.label),
      col(title, (r) => h('span', { class: 'num' }, f(r[k]))),
      pct$('Share', 'sharePct'),
    ];
    const t = d.totals;
    const card = (label, value, k, f = fmt.money, extra = {}) =>
      kpiCard({
        label,
        value: f(value),
        ...zeroChip(value),
        ...extra,
        drill: drillOf(v, d, {
          title: label,
          headline: f(value),
          items: dayRows(d).map((r) => ({ label: r.label, value: r[k] })),
          format: f,
          columns: cols(k, label, f),
          rows: dayRows(d),
          empty: 'No expiry or damage losses in this period.',
        }),
      });
    const none = num(t.lossValue) === 0 && !d.rows.length;
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, `${v.period()} · grouped by ${plain(d.groupBy)}`),
      kpiSection('Losses', 'Stock that expired or was damaged, and what came back from suppliers.', [
        card('Loss value', t.lossValue, 'value'),
        card('Quantity lost', t.lossQuantity, 'quantity', (x) => qty(x)),
        card('Returned to suppliers', t.returnedToSuppliers, 'value', fmt.money, zeroChip(t.returnedToSuppliers)),
        card('Net loss', t.netLoss, 'value'),
        card('Loss as % of cost sold', t.lossPctOfCostSold, 'value', fmt.percent, { hint: 'Loss compared with the cost of goods sold' }),
      ]),
      none
        ? h('div', { class: 'empty-card' }, chip('All clear', 'ok'), h('p', {}, 'No expiry or damage losses in this period.'))
        : [
            h('h3', {}, `Losses by ${plain(d.groupBy)}`),
            barChart(
              rows.map((r) => ({ label: r.label, value: r.value })),
              { horizontal: !TIME_GROUPS.includes(d.groupBy), title: 'Loss value', max: 15 },
            ),
            grid(
              table(
                [
                  col(plain(d.groupBy), (r) => r.label),
                  qty$('Quantity', 'quantity'),
                  money$('Loss value', 'value'),
                  text$('Movements', 'movements'),
                  pct$('Share', 'sharePct'),
                ],
                rows,
                v.active() ? 'Nothing matches your search or filters.' : 'No expiry or damage losses in this period.',
                { tools: false },
              ),
            ),
            graphCard(
              `Loss graph by ${plain(d.groupBy)}`,
              'The same rows as the table above, after your search and filters.',
              [
                ['Loss value', 'value', fmt.money],
                ['Quantity', 'quantity', qty],
                ['Movements', 'movements', fmt.count],
                ['Share %', 'sharePct', fmt.percent],
              ].map(([label, key, format]) => ({
                label,
                format,
                series: [{ key, label }],
                rows: rows.map((r) => ({
                  label: r.label,
                  values: r,
                  lines: [`Loss value ${m(r.value)}`, `Quantity ${qty(r.quantity)}`, `Movements ${n(r.movements)}`, `Share ${pc(r.sharePct)}`],
                })),
              })),
              ['Nothing to chart', 'No loss matches your choices.', 'Change the dates or the filters.'],
            ),
            graphCard(
              'Loss value against returns to suppliers',
              'Totals for the dates and branch above; the search and filters do not narrow this.',
              [
                {
                  label: 'Amount',
                  series: [{ key: 'value', label: 'Amount' }],
                  rows: [
                    { label: 'Loss value', values: { value: t.lossValue }, lines: [m(t.lossValue)] },
                    { label: 'Returned to suppliers', values: { value: t.returnedToSuppliers }, lines: [m(t.returnedToSuppliers)] },
                  ],
                },
              ],
              ['Nothing to compare', 'There is no loss and no return in this period.', 'Pick a wider period.'],
            ),
          ],
      d.notes?.length ? h('details', { class: 'report-note-box' }, h('summary', {}, 'How a loss is counted'), notes(d.notes)) : null,
    );
  },
});

/** Who bought, what they spend, how concentrated: one graph for each group of cards. `top` is the biggest customers left after the filters. */
function customerGraphs(summary, concentration, top) {
  const one = (title, help, rows, format, empty, rank) =>
    h(
      'section',
      { class: 'drill-card' },
      h('h3', {}, title),
      h('p', { class: 'muted' }, help),
      barsChart({ rows, series: [{ key: 'v', label: title }], title, format, rank, empty: [empty, 'Change the dates or the filters.', ''] }),
    );
  const row = (label, value, text) => ({ label, values: { v: value }, lines: [text] });
  const top5 = num(concentration.top5SharePct);
  const top10 = num(concentration.top10SharePct);
  const shares$ = summary.customers
    ? [
        ['Top 5 customers', top5],
        ['Customers 6 to 10', Math.max(0, Math.round((top10 - top5) * 10) / 10)],
        ['Everyone else', Math.max(0, Math.round((100 - top10) * 10) / 10)],
      ]
    : [];
  return h(
    'div',
    { class: 'customer-graphs' },
    one(
      'New against returning customers',
      'Who bought in this period.',
      [
        row('New', summary.newCustomers, `${n(summary.newCustomers)} customers`),
        row('Returning', summary.returningCustomers, `${n(summary.returningCustomers)} customers`),
      ],
      fmt.count,
      'No customer bought',
      false,
    ),
    one(
      'Spend of the biggest customers',
      'What they spend; point at a bar for the figure.',
      top.slice(0, 10).map((r) => row(r.label, r.spend, `${m(r.spend)} in ${n(r.bills)} bills`)),
      fmt.money,
      'No spending to show',
      true,
    ),
    one(
      'Where the spending comes from',
      'How concentrated it is, as shares of all customer spending.',
      shares$.map(([label, value]) => row(label, value, `${value}% of spending`)),
      fmt.percent,
      'No spending to share out',
      false,
    ),
  );
}

const customerTab = reportTab({
  path: '/reports/customers/analytics',
  csv: 'customer-analytics',
  from: new Date(Date.now() - 89 * 86400000).toISOString().slice(0, 10),
  searchPlaceholder: 'Search customers, villages or crops',
  filters: [
    {
      key: 'kind',
      label: 'Customer type',
      kind: 'cust',
      options: [
        ['new', 'New in this period'],
        ['returning', 'Returning'],
      ],
      test: (r, val, data) => (val === 'new' ? String(r.firstPurchase ?? '') >= data._range.from : String(r.firstPurchase ?? '') < data._range.from),
    },
    {
      key: 'min',
      label: 'Spend',
      kind: 'cust',
      options: [
        ['1000', '1,000 or more'],
        ['10000', '10,000 or more'],
      ],
      test: (r, val) => num(r.spend) >= Number(val),
    },
  ],
  render: (d, v) => {
    const s = d.summary;
    const top = d.top ?? [];
    const topChart = (k) => top.map((r) => ({ label: r.label, value: r[k] }));
    const custCols = (k, title, f = fmt.money) => [
      text$('Customer', 'label'),
      col(title, (r) => h('span', { class: 'num' }, f(r[k]))),
      text$('Village', 'village'),
    ];
    const card = (label, value, k, f, extra = {}) =>
      kpiCard({
        label,
        value: f(value),
        ...zeroChip(value),
        ...extra,
        drill: () =>
          openDrill({
            title: label,
            subtitle: v.period(),
            headline: { label, value: f(value) },
            chart: { heading: `${label}, biggest customers`, title: label, items: topChart(k), format: f, horizontal: true },
            columns: custCols(k, label, f),
            rows: top,
            empty: 'No customer purchases in this period.',
          }),
      });
    const split = (label, value, extra = {}) =>
      kpiCard({
        label,
        value: n(value),
        ...zeroChip(value),
        ...extra,
        drill: () =>
          openDrill({
            title: label,
            subtitle: v.period(),
            headline: { label, value: n(value) },
            chart: {
              heading: 'New against returning customers',
              title: label,
              items: [
                { label: 'New customers', value: s.newCustomers },
                { label: 'Returning customers', value: s.returningCustomers },
              ],
              format: fmt.count,
              horizontal: true,
            },
            columns: custCols('spend', 'Spend'),
            rows: top,
          }),
      });
    const conc = (label, value) =>
      kpiCard({
        label: `${label} take`,
        value: pc(value),
        hint: 'of all spending',
        drill: () =>
          openDrill({
            title: `${label} take`,
            subtitle: v.period(),
            headline: { label, value: pc(value) },
            chart: {
              heading: 'Share of spending',
              title: 'Concentration',
              items: [
                { label: 'Top 5 customers', value: d.concentration.top5SharePct },
                { label: 'Top 10 customers', value: d.concentration.top10SharePct },
              ],
              format: fmt.percent,
              horizontal: true,
            },
            columns: custCols('spend', 'Spend'),
            rows: top,
          }),
      });
    return h(
      'div',
      {},
      d.masked ? h('p', { class: 'muted' }, 'Customer names are hidden for your role.') : null,
      h('p', { class: 'muted' }, v.period()),
      kpiSection('Who bought', 'How many customers and how many of them are new.', [
        card('Customers who bought', s.customers, 'spend', fmt.count),
        split('New customers', s.newCustomers, { hint: `${pc(s.newSharePct)} of buyers` }),
        split('Returning customers', s.returningCustomers),
      ]),
      kpiSection('What they spend', 'Per customer and per bill.', [
        card('Bills per customer', s.avgBillsPerCustomer, 'bills', fmt.count),
        card('Spend per customer', s.avgSpendPerCustomer, 'spend', fmt.money),
        card('Average bill', s.avgBillValue, 'avgBill', fmt.money),
        kpiCard({
          label: 'Walk-in sales (no customer)',
          value: m(s.walkInSales),
          ...zeroChip(s.walkInSales),
          hint: 'Sold without a customer record',
          drill: async () => {
            const r = await api('GET', `/reports/sales/analysis${qs({ from: d.from, to: d.to, branchId: v.branchId(), groupBy: 'customer', limit: 2000 })}`);
            const walkIn = r.rows.filter((x) => x.key === 'walk-in');
            const known = r.rows.filter((x) => x.key !== 'walk-in');
            openDrill({
              title: 'Walk-in sales (no customer)',
              subtitle: v.period(),
              headline: { label: 'Walk-in sales', value: m(s.walkInSales) },
              chart: {
                heading: 'Walk-in against recorded customers',
                title: 'Net sales',
                items: [
                  { label: 'Walk-in', value: sumOf(walkIn, 'netSales') },
                  { label: 'Recorded customers', value: sumOf(known, 'netSales') },
                ],
                horizontal: true,
              },
              columns: [text$('Customer', 'label'), text$('Bills', 'bills'), money$('Net sales', 'netSales')],
              rows: [...walkIn, ...known],
              empty: 'No sales in this period.',
            });
          },
        }),
      ]),
      kpiSection('How concentrated', 'How much of the spending comes from the biggest customers.', [
        conc('Top 5 customers', d.concentration.top5SharePct),
        conc('Top 10 customers', d.concentration.top10SharePct),
      ]),
      customerGraphs(s, d.concentration, v.rows(top, 'cust')),
      h('h3', {}, 'Biggest customers'),
      grid(
        table(
          [
            text$('Customer', 'label'),
            text$('Village', 'village'),
            money$('Spend', 'spend'),
            text$('Bills', 'bills'),
            money$('Average bill', 'avgBill'),
            money$('Lifetime spend', 'lifetimeSpend'),
            text$('First bought', 'firstPurchase'),
            text$('Last bought', 'lastPurchase'),
            col('Buys mostly', (r) => (r.topCategories ?? []).join(', ')),
          ],
          v.rows(top, 'cust'),
          v.active('cust') ? 'Nothing matches your search or filters.' : 'No customer purchases in this period.',
          { tools: false },
        ),
      ),
      h(
        'div',
        { class: 'cards-stack' },
        h(
          'section',
          { class: 'drill-card' },
          h('h3', {}, 'By village'),
          grid(
            table(
              [text$('Village', 'label'), text$('Customers', 'customers'), money$('Net sales', 'netSales'), pct$('Share', 'sharePct')],
              v.rows(d.villages, 'village'),
              v.active() ? 'Nothing matches your search.' : '',
              { tools: false },
            ),
          ),
        ),
        h(
          'section',
          { class: 'drill-card' },
          h('h3', {}, 'By crop'),
          grid(
            table(
              [text$('Crop', 'label'), money$('Net sales', 'netSales')],
              // a breakdown with only "Unspecified" tells nothing: it says no crop was recorded instead (AUX-201)
              ((c) => (c.some((x) => x.label && x.label !== 'Unspecified') ? c : []))(v.rows(d.crops, 'crop')),
              v.active() ? 'Nothing matches your search.' : 'No crop was recorded on the bills.',
              { tools: false },
            ),
          ),
        ),
      ),
    );
  },
});

const staffTab = reportTab({
  tab: 'staff',
  path: '/reports/staff/productivity',
  csv: 'staff-productivity',
  searchPlaceholder: 'Search staff',
  filters: [
    {
      key: 'act',
      label: 'Activity',
      options: [
        ['returns', 'Has returns'],
        ['voids', 'Has voided bills'],
        ['disc', 'Gave a discount'],
      ],
      test: (r, val) => (val === 'returns' ? num(r.returns) > 0 : val === 'voids' ? num(r.voids) > 0 : num(r.discount) > 0),
    },
    {
      key: 'min',
      label: 'Bills',
      options: [
        ['5', '5 or more'],
        ['20', '20 or more'],
        ['50', '50 or more'],
      ],
      test: (r, val) => num(r.bills) >= Number(val),
    },
  ],
  render: (d, v) => {
    const rows = d.rows;
    const shown = v.rows(rows);
    const notTracked = (x) =>
      x === null || x === undefined || x === ''
        ? h(
            'span',
            { class: 'chip off', title: 'Hours come from POS shifts. This person had no shift in these dates, so nothing can be measured.' },
            'Not tracked yet',
          )
        : String(x);
    const card = (label, value, k, f, extra = {}) =>
      kpiCard({
        label,
        value: f(value),
        ...zeroChip(value),
        ...extra,
        drill: () =>
          openDrill({
            title: label,
            subtitle: v.period(),
            headline: { label, value: f(value) },
            chart: { heading: `${label} by staff member`, title: label, items: items(rows, 'name', k), format: f, horizontal: true },
            columns: [text$('Staff', 'name'), col(label, (r) => h('span', { class: 'num' }, f(r[k]))), text$('Bills', 'bills')],
            rows,
            empty: 'No bills in this period.',
          }),
      });
    const total = (k) => sumOf(rows, k);
    const bills = total('bills');
    const sales = total('netSales');
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, v.period()),
      kpiSection('Sales by the team', 'What the staff billed in this period.', [
        kpiCard({
          label: 'Staff',
          value: String(rows.length),
          ...zeroChip(rows.length),
          drill: () =>
            openDrill({
              title: 'Staff',
              subtitle: v.period(),
              headline: { label: 'Staff who billed or returned', value: String(rows.length) },
              chart: { heading: 'Net sales by staff member', title: 'Net sales', items: items(rows, 'name', 'netSales'), horizontal: true },
              columns: [text$('Staff', 'name'), text$('Bills', 'bills'), money$('Net sales', 'netSales'), text$('Returns', 'returns')],
              rows,
              empty: 'No bills in this period.',
            }),
        }),
        card('Bills', bills, 'bills', fmt.count),
        card('Net sales', sales, 'netSales', fmt.money),
        kpiCard({
          label: 'Average bill',
          value: m(bills ? sales / bills : 0),
          ...zeroChip(bills),
          drill: () =>
            openDrill({
              title: 'Average bill',
              subtitle: v.period(),
              headline: { label: 'Average bill', value: m(bills ? sales / bills : 0) },
              chart: { heading: 'Average bill by staff member', title: 'Average bill', items: items(rows, 'name', 'avgBill'), horizontal: true },
              columns: [text$('Staff', 'name'), money$('Average bill', 'avgBill'), text$('Bills', 'bills')],
              rows,
            }),
        }),
      ]),
      kpiSection('Discounts, returns and voids', 'Things worth a second look.', [
        card('Discount', total('discount'), 'discount', fmt.money),
        card('Returns', total('returns'), 'returns', fmt.count, total('returns') > 0 ? { badge: 'Check', badgeTone: 'warn' } : {}),
        card('Voided bills', total('voids'), 'voids', fmt.count, total('voids') > 0 ? { badge: 'Check', badgeTone: 'warn' } : {}),
      ]),
      grid(
        table(
          [
            text$('Staff', 'name'),
            text$('Bills', 'bills'),
            money$('Net sales', 'netSales'),
            money$('Average bill', 'avgBill'),
            money$('Discount', 'discount'),
            pct$('Discount %', 'discountPct'),
            text$('Returns', 'returns'),
            text$('Voided bills', 'voids'),
            col('Shift hours', (r) => notTracked(r.shiftHours)),
            col('Bills per hour', (r) => notTracked(r.billsPerHour)),
          ],
          shown,
          v.active() ? 'Nothing matches your search or filters.' : 'No bills in this period.',
          { tools: false },
        ),
      ),
      rows.some((r) => notTracked(r.shiftHours) !== String(r.shiftHours))
        ? h(
            'p',
            { class: 'muted' },
            '"Not tracked yet": hours come from POS shifts, so a person without a shift in these dates has no hours or bills per hour.',
          )
        : null,
      rows.some((r) => r.name === 'Unknown')
        ? h('p', { class: 'muted' }, '"Unknown": the bill was made by a sign-in that is not in your user directory.')
        : null,
      graphCard(
        'Discounts, returns and voids by staff',
        'The same people as the table above, after your search and filters. Counts and rupees are shown separately because they cannot share one scale.',
        [
          {
            label: 'Returns and voided bills',
            mode: 'group',
            format: fmt.count,
            series: [
              { key: 'returns', label: 'Returns' },
              { key: 'voids', label: 'Voided bills' },
            ],
          },
          { label: 'Discount given', series: [{ key: 'discount', label: 'Discount' }] },
          { label: 'Net sales', series: [{ key: 'netSales', label: 'Net sales' }] },
        ].map((view) => ({
          ...view,
          rows: shown.map((r) => ({
            label: r.name,
            values: r,
            lines: [`Discount ${m(r.discount)}`, `Returns ${n(r.returns)}`, `Voided bills ${n(r.voids)}`, `Net sales ${m(r.netSales)}`, `Bills ${n(r.bills)}`],
          })),
        })),
        ['Nothing to chart', 'No figure of this kind for these people in this period.', 'Change the dates or the filters.'],
      ),
      notes(d.notes),
    );
  },
});

const branchTab = reportTab({
  tab: 'branches',
  path: '/reports/branches/comparison',
  csv: 'branch-comparison',
  branch: false,
  searchPlaceholder: 'Search a branch',
  filters: [
    {
      key: 'show',
      label: 'Show',
      options: [
        ['active', 'Branches with sales'],
        ['overdue', 'With overdue receivables'],
        ['quiet', 'No sales'],
      ],
      test: (r, val) => (r.branchId === null ? false : val === 'active' ? num(r.netSales) > 0 : val === 'overdue' ? num(r.overdue) > 0 : num(r.netSales) === 0),
    },
  ],
  render: (d, v) => {
    const rows = v.rows(d.rows);
    const card = (label, value, k, extra = {}) =>
      kpiCard({
        label,
        value: m(value),
        ...zeroChip(value),
        ...extra,
        drill: () =>
          openDrill({
            title: label,
            subtitle: v.period(),
            headline: { label, value: m(value) },
            chart: { heading: `${label}, branch by branch`, title: label, items: items(d.rows, 'branch', k), horizontal: true },
            columns: [text$('Branch', 'branch'), money$(label, k), money$('Net sales', 'netSales'), money$('Overdue', 'overdue')],
            rows: d.rows,
          }),
      });
    const busy = (r) => ['netSales', 'bills', 'purchases', 'stockValue', 'receivables', 'collections', 'expenses'].some((k) => num(r[k]) !== 0);
    // with a search or filter chosen, the table shows exactly what was asked for
    const activeRows = v.active() ? rows : rows.filter(busy);
    const quietRows = v.active() ? [] : rows.filter((r) => !busy(r));
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, v.period()),
      kpiSection('Across all branches', 'Totals for every branch you may see.', [
        card('Net sales, all branches', d.totals.netSales, 'netSales'),
        card('Purchases', d.totals.purchases, 'purchases'),
        card('Receivables', d.totals.receivables, 'receivables'),
        card('Collections', d.totals.collections, 'collections'),
        card('Expenses', d.totals.expenses, 'expenses'),
      ]),
      h('h3', {}, 'Net sales by branch'),
      barChart(
        rows.filter((r) => r.branchId !== null && num(r.netSales) !== 0).map((r) => ({ label: r.branch, value: r.netSales })), // a branch with no sales adds only an empty bar
        { horizontal: true, title: 'Net sales by branch' },
      ),
      h('h3', {}, 'Expenses by branch'),
      barChart(
        rows.filter((r) => num(r.expenses) !== 0).map((r) => ({ label: r.branch, value: r.expenses })),
        { horizontal: true, title: 'Expenses by branch' },
      ),
      grid(
        table(
          [
            col('#', (r) => (r.rank === null || r.rank === undefined ? '-' : String(r.rank))),
            text$('Branch', 'branch'),
            money$('Net sales', 'netSales'),
            text$('Bills', 'bills'),
            pct$('Margin %', 'marginPct'),
            pct$('Discount %', 'discountPct'),
            pct$('Returns %', 'returnPct'),
            money$('Purchases', 'purchases'),
            money$('Stock value', 'stockValue'),
            text$('Stock turns', 'stockTurns'),
            money$('Receivables', 'receivables'),
            money$('Overdue', 'overdue'),
            text$('Receivable days', 'receivableDays'),
            money$('Collections', 'collections'),
            money$('Expenses', 'expenses'),
          ],
          activeRows,
          v.active() ? 'Nothing matches your search or filters.' : 'No branch had any activity in this period.',
          { tools: false },
        ),
      ),
      // branches with nothing in the period are named once below instead of as rows of zeros (AUX-198)
      quietRows.length
        ? h(
            'details',
            { class: 'quiet-branches' },
            h('summary', {}, `${quietRows.length} branch${quietRows.length === 1 ? '' : 'es'} with no activity in this period`),
            h('p', { class: 'muted' }, quietRows.map((r) => r.branch).join(', ')),
          )
        : null,
      notes(d.notes),
    );
  },
});

const auditTab = reportTab({
  path: '/reports/audit',
  csv: 'audit-trail',
  branch: false,
  from: localDay(),
  searchPlaceholder: 'Search who, what or which record',
  extra: () => ({ limit: '500' }),
  filters: [
    {
      key: 'outcome',
      label: 'Outcome',
      options: [
        ['SUCCESS', 'Success'],
        ['FAILED', 'Failed'],
      ],
      test: (r, val) => String(r.outcome).toUpperCase() === val,
    },
    {
      key: 'area',
      label: 'Area',
      options: [],
      optionsFrom: (d) => (d?.summary ?? []).map((s) => [s.area, s.area]),
      test: (r, val) => String(r.action).startsWith(val),
    },
    {
      key: 'type',
      label: 'Record type',
      options: [],
      optionsFrom: (d) => [...new Set((d?.items ?? []).map((r) => r.targetType).filter(Boolean))].sort().map((t) => [t, actionLabel(t)]),
      test: (r, val) => r.targetType === val,
    },
  ],
  render: (d, v) => {
    const items$ = d.items ?? [];
    const failed = items$.filter((r) => String(r.outcome).toUpperCase() !== 'SUCCESS').length;
    const area = (k) => (d.summary ?? []).map((s) => ({ label: s.area, value: s[k] }));
    const areaCols = [text$('Area', 'area'), text$('Events', 'events'), text$('Failed', 'failed')];
    const card = (label, value, k, extra = {}) =>
      kpiCard({
        label,
        value: String(value),
        ...zeroChip(value),
        ...extra,
        drill: () =>
          openDrill({
            title: label,
            subtitle: v.period(),
            headline: { label, value: String(value) },
            chart: { heading: `${label} by area`, title: label, items: area(k), format: fmt.count, horizontal: true },
            columns: areaCols,
            rows: d.summary ?? [],
            empty: 'No events in this period.',
          }),
      });
    const outcome = (r) => chip(String(r.outcome ?? '-'), String(r.outcome).toUpperCase() === 'SUCCESS' ? 'ok' : 'bad');
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, v.period()),
      kpiSection('Activity', 'What happened in the system in this period.', [
        card('Events', (d.summary ?? []).reduce((t, s) => t + num(s.events), 0) || items$.length, 'events'),
        card('Failed', (d.summary ?? []).reduce((t, s) => t + num(s.failed), 0) || failed, 'failed', { tone: failed > 0 ? 'bad' : undefined }),
        kpiCard({
          label: 'Areas',
          value: String((d.summary ?? []).length),
          ...zeroChip((d.summary ?? []).length, 'None'),
          drill: () =>
            openDrill({
              title: 'Areas',
              subtitle: v.period(),
              headline: { label: 'Areas with activity', value: String((d.summary ?? []).length) },
              chart: { heading: 'Events by area', title: 'Events', items: area('events'), format: fmt.count, horizontal: true },
              columns: areaCols,
              rows: d.summary ?? [],
              empty: 'No events in this period.',
            }),
        }),
      ]),
      d.summary?.length
        ? h(
            'section',
            { class: 'drill-card' },
            h('h3', {}, 'Events by area'),
            breakdownTabs([
              { key: 'events', title: 'Events', rows: area('events'), format: fmt.count },
              { key: 'failed', title: 'Failed', rows: area('failed').filter((r) => num(r.value) > 0), format: fmt.count },
            ]),
          )
        : null,
      grid(
        table(
          [
            col('When', (r) => new Date(r.at).toLocaleString()),
            text$('Who', 'actorName'),
            col('Action', (r) => actionLabel(r.action)),
            col('Record type', (r) => (r.targetType ? actionLabel(r.targetType) : '-')),
            col('Outcome', outcome),
          ],
          v.rows(items$),
          v.active() ? 'Nothing matches your search or filters.' : 'No events in this period.',
          { tools: false },
        ),
      ),
      d.truncated ? h('p', { class: 'muted' }, 'Showing the latest 500 events; narrow the dates to see others.') : null,
      h('p', { class: 'muted report-note-line' }, 'The audit trail is append-only: entries can be read and downloaded, never changed or deleted.'),
    );
  },
});

// ---- seasonal comparison and seasons ------------------------------------------------------------------------------------------------------------------------
const seasonsText = (list) => list.map((s) => `${s.code}, ${s.name}, ${s.startMonth}, ${s.endMonth}`).join('\n');
const parseSeasons = (t) =>
  String(t)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [code, name, a, b] = l.split(',').map((x) => x.trim());
      return { code: (code ?? '').toUpperCase(), name, startMonth: Number(a), endMonth: Number(b) };
    });

const MONTH = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const seasonalTab = async (ctx) => {
  const settings = await api('GET', '/reports/seasons');
  const tab = reportTab({
    path: '/reports/seasonal',
    groupParam: 'by', // this report names its grouping `by`
    csv: 'seasonal-comparison',
    range: false,
    searchPlaceholder: 'Search items or seasons',
    groups: groupOpts(['category', 'Category'], ['product', 'Product'], ['brand', 'Brand'], ['crop', 'Crop']),
    controls: () => [],
    extra: () => ({ years: '3' }),
    filters: [
      {
        key: 'season',
        label: 'Season',
        kind: 'season',
        options: [],
        optionsFrom: (d) => (d?.seasons ?? []).map((s) => [s.name, s.name]),
        test: (r, val) => r.name === val,
      },
      {
        key: 'only',
        label: 'Show',
        kind: 'season',
        options: [
          ['current', 'Current season only'],
          ['sales', 'Seasons with sales'],
        ],
        test: (r, val) => (val === 'current' ? r.isCurrent : r.hasSales),
      },
    ],
    render: (d, v) => {
      const months = (s) => {
        const c = d.seasonSettings.seasons.find((x) => x.name === s.name);
        return c ? `${MONTH[c.startMonth] ?? ''} to ${MONTH[c.endMonth] ?? ''}` : '';
      };
      const seasons = v.rows(
        d.seasons.map((s) => ({ ...s, hasSales: s.rows.length > 0 || s.totals.some((t) => num(t.value) > 0) })),
        'season',
      );
      const flat = seasons.flatMap((s) => s.rows.map((r) => ({ season: s.name, item: r.key, years: r.years, changePct: r.changePct })));
      const rows = v.rows(flat.map((r) => ({ ...r, yearsText: r.years.map((y) => `${y.year}: ${y.value}`).join(' ') })));
      const open = (s) =>
        openDrill({
          title: `${s.name}${s.isCurrent ? ' (now)' : ''}`,
          subtitle: `${months(s)} · ${v.branchName()}`,
          headline: { label: 'Latest year', value: m(s.totals[0]?.value) },
          chart: {
            heading: 'Sales in this season, year by year',
            title: s.name,
            items: [...s.totals].reverse().map((t) => ({ label: String(t.year), value: t.value })),
            horizontal: false,
          },
          columns: [text$('Item', 'key'), col('By year', (r) => r.years.map((y) => `${y.year}: ${m(y.value)}`).join('   ')), pct$('Change', 'changePct')],
          rows: s.rows,
          empty: 'No sales in this season yet.',
        });
      return h(
        'div',
        {},
        d.seasonSettings.assumption
          ? h('p', { class: 'muted' }, 'These season months are the standard default (Kharif Jun-Oct, Rabi Nov-Mar, Zaid Apr-May). Set your own below.')
          : null,
        h(
          'div',
          { class: 'season-cards' },
          ...seasons.map((s) => {
            const has = s.rows.length > 0 || s.totals.some((t) => num(t.value) > 0);
            return h(
              'button',
              { type: 'button', class: `season-card${s.isCurrent ? ' current' : ''}`, onClick: () => open(s), title: 'Click for the chart and the items' },
              h(
                'div',
                { class: 'season-head' },
                h('strong', {}, s.name),
                s.isCurrent ? chip('Now', 'ok') : null,
                chip(has ? 'Has sales' : 'No sales yet', has ? 'ok' : 'off'),
              ),
              h('span', { class: 'muted' }, months(s)),
              ...s.totals.map((t) => h('div', { class: 'season-year' }, h('span', {}, String(t.year)), h('span', { class: 'num' }, m(t.value)))),
              s.changePct !== null
                ? h(
                    'span',
                    { class: Number(s.changePct) >= 0 ? 'tile-up' : 'tile-down' },
                    `${Number(s.changePct) >= 0 ? '+' : ''}${s.changePct}% on the year before`,
                  )
                : null,
            );
          }),
        ),
        h('h3', {}, 'Items by season'),
        grid(
          table(
            [
              text$('Season', 'season'),
              text$('Item', 'item'),
              col('By year', (r) => r.years.map((y) => `${y.year}: ${m(y.value)}`).join('   ')),
              pct$('Change', 'changePct'),
            ],
            rows,
            v.active() || v.filterValue('season') || v.filterValue('only') ? 'Nothing matches your search or filters.' : 'No sales in any season yet.',
            { tools: false },
          ),
        ),
      );
    },
  });
  const edit = () =>
    formDialog({
      title: 'Season months',
      intro: 'One season per line: code, name, first month (1-12), last month (1-12). A season may run over the year end, for example Rabi: 11 to 3.',
      fields: [{ name: 'text', label: 'Seasons', type: 'textarea', required: true, value: seasonsText(settings.seasons) }],
      submit: async (v) => {
        await api('PUT', '/reports/seasons', { body: { seasons: parseSeasons(v.text) }, version: settings.version });
        toast('Seasons saved');
      },
    }).then((x) => x && ctx.refresh?.());
  return h('div', {}, ctx.perms.includes('reports.financial') ? h('div', { class: 'toolbar' }, action('Change season months', edit)) : null, await tab());
};

// ---- custom reports (saved views) ----------------------------------------------------------------------------------------------------------------------------
const OPS = groupOpts(
  ['eq', 'equals'],
  ['ne', 'is not'],
  ['gt', 'more than'],
  ['gte', 'at least'],
  ['lt', 'less than'],
  ['lte', 'at most'],
  ['contains', 'contains'],
);

function showResult(title, r, csvUrl) {
  const cols = r.columns.map((c) => text$(c.label, c.key));
  const body = h(
    'div',
    {},
    table(cols, r.rows, 'No rows.', { tools: false }),
    r.truncated ? h('p', { class: 'muted' }, 'Showing the first rows only.') : null,
    csvUrl
      ? action(
          'Download CSV',
          async () => {
            const text = await apiText(csvUrl);
            saveText('custom-report.csv', 'text/csv;charset=utf-8', text.startsWith(BOM) ? text : `${BOM}${text}`);
          },
          { cls: 'btn small tool' },
        )
      : null,
  );
  modal(title, body);
}

async function builder(datasets, existing) {
  const first = existing?.definition?.dataset ?? datasets[0].id;
  let dlgInputs = {};
  return formDialog({
    onOpen: ({ inputs }) => {
      dlgInputs = inputs;
      // a date field gets a real calendar: the value box becomes a date picker (yyyy-mm-dd) while a date field is chosen, and a plain box otherwise
      const typeOf = (key) => datasets.flatMap((d) => d.fields.map((f) => [`${d.id}:${f.key}`, f.type])).find(([k]) => k === key)?.[1];
      const sync = () => {
        const v = inputs.filterValue;
        if (!v) return;
        const date = typeOf(String(inputs.filterField?.value)) === 'date';
        if (date && v.type !== 'date') {
          v.value = '';
          v.type = 'date';
        } else if (!date && v.type === 'date') {
          v.type = 'text';
          v.value = '';
        }
      };
      inputs.filterField?.addEventListener('change', sync);
      sync();
    },
    title: existing ? 'Change custom report' : 'New custom report',
    intro: 'Pick what to see. Nothing here is typed as a query; the server only accepts the listed fields.',
    fields: [
      { name: 'name', label: 'Name', required: true, value: existing?.name },
      { name: 'dataset', label: 'Data', type: 'select', required: true, value: first, options: datasets.map((d) => ({ value: d.id, label: d.label })) },
      {
        name: 'columns',
        label: 'Columns * (pick at least 1; they apply to the data chosen above)',
        type: 'select',
        multiple: true,
        value: (existing?.definition?.columns ?? []).map((c) => `${first}:${c}`),
        options: datasets.flatMap((d) => d.fields.map((f) => ({ value: `${d.id}:${f.key}`, label: `${d.label} - ${f.label}` }))),
      },
      {
        name: 'groupBy',
        label: 'Add up by (optional)',
        type: 'select',
        multiple: true,
        value: (existing?.definition?.groupBy ?? []).map((c) => `${first}:${c}`),
        options: datasets.flatMap((d) =>
          d.fields.filter((f) => !d.measures.includes(f.key)).map((f) => ({ value: `${d.id}:${f.key}`, label: `${d.label} - ${f.label}` })),
        ),
      },
      {
        name: 'filterField',
        label: 'Only rows where (field)',
        type: 'select',
        options: [
          { value: '', label: '(no filter)' },
          ...datasets.flatMap((d) => d.fields.map((f) => ({ value: `${d.id}:${f.key}`, label: `${d.label} - ${f.label}` }))),
        ],
      },
      { name: 'filterOp', label: 'Condition', type: 'select', value: 'eq', options: OPS },
      { name: 'filterValue', label: 'Value (for a date field, pick the date from the calendar)' },
      { name: 'limit', label: 'Most rows', type: 'number', value: existing?.definition?.limit ?? 500 },
      { name: 'shared', label: 'Share with roles (role keys, comma separated, optional)', value: (existing?.sharedRoles ?? []).join(', ') },
    ],
    submit: async (v) => {
      const dsId = String(v.dataset);
      const pick = (list) =>
        (Array.isArray(list) ? list : list ? [list] : []).filter((x) => String(x).startsWith(`${dsId}:`)).map((x) => String(x).split(':')[1]);
      const nCols = pick(v.columns).length;
      dlgInputs.columns?.removeAttribute('aria-invalid');
      dlgInputs.columns?.closest('label,.field')?.classList.remove('field-bad');
      if (nCols < 1 || nCols > 30) {
        dlgInputs.columns?.setAttribute('aria-invalid', 'true');
        dlgInputs.columns?.closest('label,.field')?.classList.add('field-bad');
        setTimeout(() => document.querySelector('dialog .form-error')?.scrollIntoView?.({ block: 'nearest' }), 50);
        const label = datasets.find((d) => d.id === dsId)?.label ?? 'the chosen data';
        throw new Error(
          nCols < 1
            ? `The report has no columns yet. In "Columns", pick at least 1 column (up to 30) from ${label}; columns that belong to other data are not counted.`
            : 'Too many columns. Pick no more than 30 columns before saving.',
        );
      }
      const filter =
        textOrNull(v.filterValue) && String(v.filterField).startsWith(`${dsId}:`)
          ? [
              {
                field: String(v.filterField).split(':')[1],
                op: v.filterOp,
                value: isNaN(Number(v.filterValue)) || v.filterOp === 'contains' ? v.filterValue : Number(v.filterValue),
              },
            ]
          : [];
      const definition = {
        dataset: dsId,
        columns: pick(v.columns),
        ...(pick(v.groupBy).length ? { groupBy: pick(v.groupBy) } : {}),
        ...(filter.length ? { filters: filter } : {}),
        limit: Number(v.limit) || 500,
      };
      const sharedRoles = String(v.shared ?? '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      if (existing) await api('PATCH', `/reports/views/${existing.id}`, { body: { name: v.name, definition, sharedRoles }, version: existing.version });
      else await api('POST', '/reports/views', { body: { name: v.name, definition, sharedRoles } });
      toast('Saved');
    },
  });
}

const customTab = async (ctx, show) => {
  const [{ datasets }, { items }] = await Promise.all([api('GET', '/reports/custom/datasets'), api('GET', '/reports/views')]);
  const run = async (v) => showResult(v.name, await api('POST', `/reports/views/${v.id}/run`), `/reports/views/${v.id}/run`);
  return h(
    'div',
    {},
    h(
      'p',
      { class: 'muted' },
      'Build your own report from sales, purchases, stock or receivables. It always runs with your own permissions and branches, even when someone shares it with you.',
    ),
    h(
      'div',
      { class: 'custom-actions' },
      action('New custom report', () => builder(datasets).then((x) => x && show()), { cls: 'btn primary small' }),
    ),
    !items.length
      ? emptyState(
          'clipboard',
          'No custom reports yet.',
          'Choose sales, purchases, stock or receivables, pick the columns, and save it to run again.',
          'Press "New custom report" to build the first one.',
        )
      : table(
          [
            text$('Name', 'name'),
            col('Data', (r) => plain(r.dataset)),
            col('Owner', (r) => (r.mine ? chip('Yours', 'ok') : chip('Shared with you', 'off'))),
            col('', (r) =>
              h(
                'span',
                { class: 'row-actions' },
                action('Run', () => run(r)),
                r.mine ? action('Change', () => builder(datasets, r).then((x) => x && show())) : null,
                r.mine
                  ? action('Delete', async () => {
                      if (await confirmDialog('Delete this report?', `"${r.name}" will no longer be available.`, 'Delete')) {
                        await api('DELETE', `/reports/views/${r.id}`);
                        toast('Deleted');
                        show();
                      }
                    })
                  : null,
              ),
            ),
          ],
          items,
          'No custom reports yet.',
          { tools: false },
        ),
  );
};

// ---- dashboards ---------------------------------------------------------------------------------------------------------------------------------------------------------
const TAB_OF = [
  ['sales/analysis', 'sales'],
  ['purchases/analysis', 'purchases'],
  ['inventory/', 'inventory'],
  ['profitability', 'profit'],
  ['collections/', 'collections'],
  ['branches/', 'branches'],
  ['staff/', 'staff'],
];
const PERIODS = groupOpts(['today', 'Today'], ['week', 'This week'], ['month', 'This month'], ['quarter', 'This quarter'], ['year', 'This year']);
const PERIOD_HELP = {
  today: 'Today only',
  week: 'This week so far (Monday to today)',
  month: 'This month so far',
  quarter: 'This quarter so far',
  year: 'This year so far',
};
const OWNER_GROUPS = [
  ['sales', 'Sales & margin', 'How much was sold and what was kept.', ['net_sales', 'bills', 'gross_margin', 'margin_pct', 'discount_rate']],
  ['cash', 'Purchases & cash', 'What was bought and the cash on hand.', ['purchases', 'cash_position']],
  ['recv', 'Receivables', 'Money customers owe and how well it is collected.', ['receivables_outstanding', 'receivables_overdue', 'collection_efficiency']],
  ['inv', 'Inventory & expiry', 'What is in stock and what needs attention.', ['stock_value', 'low_stock_count', 'expiry_exposure', 'expired_stock']],
];
const BRANCH_GROUPS = [
  ['sales', "Today's sales & POS", 'What was billed today and the till shifts open.', ['net_sales', 'bills', 'open_shifts']],
  [
    'alerts',
    'Pending actions & alerts',
    'Things waiting for someone to act.',
    ['pending_approvals', 'promises_due', 'low_stock_alerts', 'near_expiry_alerts', 'deliveries_pending'],
  ],
  ['stock', 'Stock & receivables', 'What is on the shelves and what customers owe.', ['stock_value', 'receivables_overdue']],
];
function tileText(t) {
  if (t.state === 'INSUFFICIENT_DATA') return '-';
  if (t.unit === 'percent') return pc(t.value);
  if (t.unit === 'count') return n(t.value);
  return m(t.value);
}
const tileFmt = (t) => (t.unit === 'percent' ? fmt.percent : t.unit === 'count' ? fmt.count : fmt.money);
function tileCard(t, drill) {
  const negative = t.state === 'OK' && t.unit !== 'percent' && num(t.value) < 0;
  const tone = negative ? 'bad' : t.state === 'OK' && ALERT[t.id] ? ALERT[t.id] : undefined;
  return kpiCard({
    label: t.label,
    value: tileText(t),
    tone,
    // every card that is counted in the summary badges says which one it belongs to
    ...(t.state === 'INSUFFICIENT_DATA'
      ? { badge: 'Not enough data' }
      : t.state === 'NO_ACTIVITY'
        ? { badge: 'No activity' }
        : tileKind(t) === 'attention'
          ? { badge: 'Needs attention', badgeTone: tone ?? 'warn' }
          : {}),
    delta: t.changePct,
    ...(negative ? { hint: 'Below zero. Open the card and check the entries behind it.' } : {}),
    drill,
  });
}
/** A summary badge that shows only those cards when pressed, and all of them when pressed again. */
const badgeButton = (label, tone, value, status, redraw) =>
  h(
    'button',
    {
      type: 'button',
      class: `chip ${tone} badge-filter`,
      'aria-pressed': String(status.value === value),
      title: 'Show only these cards',
      onClick: () => ((status.value = status.value === value ? '' : value), redraw()),
    },
    label,
  );
/** Marks the section that was jumped to, so it is clear where the page moved. */
function jumpTo(button, target) {
  for (const b of button.parentElement.querySelectorAll('button')) b.removeAttribute('aria-current');
  button.setAttribute('aria-current', 'true');
  target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  target.classList.remove('jumped');
  void target.offsetWidth; // restarts the highlight when the same section is chosen again
  target.classList.add('jumped');
}
/** Links that scroll to each section on screen. */
const jumpLinks = (sections) =>
  sections.length > 1
    ? h(
        'nav',
        { class: 'jump-links', 'aria-label': 'Jump to a section' },
        h('span', { class: 'muted' }, 'Jump to'),
        ...sections.map(([title, el]) =>
          h('button', { type: 'button', class: 'btn small', title: 'Scroll to this section', onClick: (e) => jumpTo(e.currentTarget, el) }, title),
        ),
      )
    : null;
/** The dashboard's cards with the filter feedback and the jump links above them. extra: [title, element] sections below the cards. */
function dashboardBody(list, groups, search, section, status, drillOf$, redraw, extra) {
  const cards = groupedTiles(list, groups, search.value, section.value, status.value, drillOf$);
  const shown = cards.reduce((sum, el) => sum + el.querySelectorAll('.rcard').length, 0);
  const parts = activeFilters(search.value, [chosen(section, 'Section'), chosen(status, 'Show')]);
  for (const el of [section, status]) el.classList.toggle('chosen', el.value !== '');
  const clear = () => {
    search.value = section.value = status.value = '';
    redraw();
  };
  const jumps = [...cards.filter((el) => el.querySelector('h3')).map((el) => [el.querySelector('h3').textContent, el]), ...extra.filter(([, el]) => el)];
  return [
    h('div', { class: 'filter-summary', role: 'status' }, ...filterSummary(parts, `${shown} of ${list.length} figures`, clear)),
    jumpLinks(jumps),
    ...cards,
  ];
}
/** Groups the tiles, drops the ones the search and the filters leave out, and says how many are quiet. */
function groupedTiles(list, groups, q, section, show, drillOf$) {
  const known = new Set(groups.flatMap((g) => g[3]));
  const all = [...groups, ['other', 'Other figures', '', list.filter((t) => !known.has(t.id)).map((t) => t.id)]];
  const out = [];
  for (const [key, title, help, ids] of all) {
    if (section && section !== key) continue;
    const cards = ids
      .map((id) => list.find((t) => t.id === id))
      .filter((t) => t && matchesText(t.label, q) && (!show || tileKind(t) === show || (show === 'activity' && tileKind(t) === 'attention')))
      .map((t) => tileCard(t, drillOf$(t)));
    const sec = kpiSection(title, help, cards);
    if (sec) out.push(sec);
  }
  return out.length ? out : [h('p', { class: 'muted' }, 'No figure matches your search or filters.')];
}
const summaryLine = (list, status, redraw) => {
  const quiet = list.filter((t) => t.state !== 'OK').length;
  const need = list.filter((t) => tileKind(t) === 'attention').length;
  return h(
    'div',
    { class: 'dash-status' },
    need ? badgeButton(`${need} need${need === 1 ? 's' : ''} attention`, 'warn', 'attention', status, redraw) : chip('Nothing needs attention', 'ok'),
    quiet ? badgeButton(`${quiet} with no activity`, 'off', 'quiet', status, redraw) : null,
  );
};
const searchBar = (placeholder) => h('input', { type: 'search', class: 'report-search', placeholder, 'aria-label': placeholder });
const pick = (label, all, options) =>
  h('select', { 'aria-label': label }, h('option', { value: '' }, all), ...options.map(([v, l]) => h('option', { value: v }, l)));
const filterBar = (search, section, status) =>
  h('div', { class: 'toolbar report-bar report-filters' }, search, h('label', {}, 'Section ', section), h('label', {}, 'Show ', status));
/** Refresh says that it happened: the figures may well be the same as before. */
const refresh = (load) =>
  action('Refresh', async () => {
    if (await load()) toast(`Figures refreshed at ${new Date().toLocaleTimeString()}`);
  });

const ownerTab = (ctx, show) => async () => {
  const branches = await branchOptions(true);
  const period = h(
    'select',
    { 'aria-label': 'Period' },
    ...PERIODS.map((o) => h('option', { value: o.value, selected: o.value === 'month' || null }, o.label)),
  );
  const branch = h('select', { 'aria-label': 'Branch' }, ...branches.map((o) => h('option', { value: o.value }, o.label)));
  const search = searchBar('Search a figure, such as sales or stock');
  const section = pick(
    'Section',
    'All sections',
    OWNER_GROUPS.map(([k, t]) => [k, t]),
  );
  const status = pick('Show', 'All figures', [
    ['attention', 'Needs attention'],
    ['activity', 'With activity'],
    ['quiet', 'No activity'],
  ]);
  const body = h('div', { class: 'dash-body' });
  let last = null;
  // opens the full report that belongs to a figure: the same dates and branch the dashboard is showing, and (for inventory) the matching report
  const open = (link, carry) => {
    const k = TAB_OF.find(([p]) => String(link).includes(p))?.[1];
    if (!k) return;
    handOver({ tab: k, ...carry });
    show(k);
  };
  const drillFor = (t) => async () => {
    const d = last;
    const q = { from: d.from, to: d.to, branchId: branch.value || undefined };
    const sub = `${PERIOD_HELP[period.value]} · ${d.from} to ${d.to} · ${branch.value ? branch.selectedOptions[0].textContent : 'All branches'}`;
    const f = tileFmt(t);
    const head = { label: t.label, value: tileText(t) };
    const link = TAB_OF.some(([p]) => String(t.link).includes(p))
      ? {
          label: 'Open the full report',
          run: () =>
            open(t.link, {
              from: d.from,
              to: d.to,
              branchId: branch.value || '',
              report: ['stock', 'expiry', 'lowstock'].find((r) => String(t.link).includes(`inventory/${r}`)),
            }),
        }
      : undefined;
    const compare =
      t.previous !== null && t.previous !== undefined && Number.isFinite(Number(t.previous)) && t.state !== 'INSUFFICIENT_DATA'
        ? { labels: PREV, values: [t.value, t.previous], format: f }
        : undefined;
    const base = { title: t.label, subtitle: sub, headline: head, ...(compare ? { compare } : {}), ...(link ? { link } : {}) };
    const day = async (path, key, title, ff) => {
      const r = await api('GET', `${path}${qs({ ...q, groupBy: 'day' })}`);
      const rows = byLabel(r.rows);
      openDrill({
        ...base,
        chart: { heading: `${title}, day by day`, title, items: rows.map((x) => ({ label: x.label.slice(5), value: x[key] })), format: ff, horizontal: false },
        columns: [text$('Day', 'label'), col(title, (x) => h('span', { class: 'num' }, ff(x[key])))],
        rows,
        empty: 'No activity in this period.',
      });
    };
    const id = t.id;
    if (['net_sales', 'bills', 'discount_rate'].includes(id))
      return day(
        '/reports/sales/analysis',
        id === 'net_sales' ? 'netSales' : id === 'bills' ? 'bills' : 'discount',
        id === 'discount_rate' ? 'Discount given' : t.label,
        id === 'bills' ? fmt.count : fmt.money,
      );
    if (['gross_margin', 'margin_pct'].includes(id))
      return day(
        '/reports/sales/analysis',
        id === 'gross_margin' ? 'margin' : 'marginPct',
        id === 'gross_margin' ? 'Margin' : 'Margin %',
        id === 'margin_pct' ? fmt.percent : fmt.money,
      );
    if (id === 'purchases') return day('/reports/purchases/analysis', 'value', 'Purchases', fmt.money);
    if (['receivables_outstanding', 'receivables_overdue', 'collection_efficiency'].includes(id)) {
      const r = await api('GET', `/reports/collections/efficiency${qs({ ...q, groupBy: 'branch' })}`);
      const ageing = AGEING.map(([k, label]) => ({ label, value: r.ageing[k] }));
      if (id === 'collection_efficiency')
        return openDrill({
          ...base,
          chart: {
            heading: 'Collection efficiency by branch',
            title: 'Efficiency',
            items: r.rows.map((x) => ({ label: x.label, value: x.efficiencyPct })),
            format: fmt.percent,
            horizontal: true,
          },
          columns: [text$('Branch', 'label'), money$('Due', 'due'), money$('Collected', 'collected'), pct$('Efficiency', 'efficiencyPct')],
          rows: r.rows,
        });
      return openDrill({
        ...base,
        chart: { heading: 'Money owed by how late it is', title: 'Ageing', items: ageing, horizontal: true },
        columns: [text$('Branch', 'label'), money$('Due', 'due'), money$('Still owed', 'outstanding')],
        rows: r.rows,
      });
    }
    if (id === 'stock_value') {
      const r = await api('GET', `/reports/inventory/stock${qs({ branchId: q.branchId, groupBy: 'category' })}`);
      return openDrill({
        ...base,
        chart: { heading: 'Stock value by category', title: 'Stock value', items: r.rows.map((x) => ({ label: x.label, value: x.value })), horizontal: true },
        columns: [text$('Category', 'label'), qty$('On hand', 'quantity'), money$('Value', 'value')],
        rows: r.rows,
      });
    }
    if (id === 'low_stock_count') {
      const r = await api('GET', `/reports/inventory/lowstock${qs({ branchId: q.branchId })}`);
      return openDrill({
        ...base,
        chart: {
          heading: 'How far below the reorder level',
          title: 'Short by',
          items: r.rows.map((x) => ({ label: x.label, value: x.shortfall })),
          format: fmt.count,
          horizontal: true,
        },
        columns: [text$('Product', 'label'), qty$('On hand', 'quantity'), qty$('Reorder level', 'reorderLevel'), qty$('Short by', 'shortfall')],
        rows: r.rows,
        empty: 'No product is below its reorder level.',
      });
    }
    if (['expiry_exposure', 'expired_stock'].includes(id)) {
      const r = await api('GET', `/reports/inventory/expiry${qs({ branchId: q.branchId, days: '90' })}`);
      return openDrill({
        ...base,
        chart: {
          heading: 'Stock value by expiry window',
          title: 'Expiry',
          items: [
            ['expired', 'Already expired'],
            ['within30', 'Within 30 days'],
            ['within60', '31 to 60 days'],
            ['within90', '61 to 90 days'],
          ].map(([k, l]) => ({ label: l, value: r.buckets[k].value })),
          horizontal: true,
        },
        columns: [col('Product', (x) => x.product), text$('Batch', 'batchNo'), col('Status', (x) => expiryChip(x.daysLeft)), money$('Value', 'value')],
        rows: r.rows,
        empty: 'No batch expires in the next 90 days.',
      });
    }
    if (id === 'cash_position' && ctx.perms.includes('finance.account.view')) return cashDrill(base, d, q);
    return openDrill({ ...base, note: t.hint ?? 'This figure has no further breakdown; the number above is the whole story.' });
  };
  /** The accounts that make up Cash and bank, and the largest entries of the period behind them. */
  const cashDrill = async (base, d, q) => {
    const accounts = (await api('GET', '/finance/accounts?cashBank=true&active=true')).items;
    const ledgers = await Promise.all(
      accounts.map((a) => api('GET', `/reports/general-ledger${qs({ accountId: a.id, from: d.from, to: d.to, branchId: q.branchId, limit: 5000 })}`)),
    );
    const view = openDrill({
      ...base,
      chart: { heading: 'Balance by account', title: 'Balance', items: ledgers.map((l) => ({ label: l.name, value: l.closing })), horizontal: true },
      columns: [
        text$('Account', 'name'),
        money$('At the start', 'opening'),
        money$('Money in', 'debit'),
        money$('Money out', 'credit'),
        money$('Balance', 'closing'),
      ],
      rows: ledgers,
      empty: 'No cash or bank account is set up.',
      note: 'The figure is the balance as it stands: choosing another period does not change it.',
      link: { label: 'Open Accounting', run: () => (location.hash = '#/finance') },
    });
    const rows = biggestEntries(ledgers);
    // placed under the account table, above the note and the button
    if (rows.length)
      [...view.body.querySelectorAll('.drill-card')].at(-1).after(
        h(
          'section',
          { class: 'drill-card' },
          h('h3', {}, `Largest entries, ${d.from} to ${d.to}`),
          ledgers.some((l) => l.truncated)
            ? h('p', { class: 'muted' }, 'This period has more entries than can be read at once; shorten it to see them all.')
            : null,
          scroll(
            table([text$('Date', 'date'), text$('Account', 'account'), text$('What', 'what'), money$('Money in', 'in'), money$('Money out', 'out')], rows, '', {
              tools: false,
            }),
          ),
        ),
      );
  };
  const draw = () => {
    if (!last) return;
    const d = last;
    const days = lastDays(d.to, 14);
    const byDay = new Map(d.trend.map((r) => [r.day, num(r.netSales)]));
    const trend = days.map((x) => ({ label: x.slice(5), value: byDay.get(x) ?? 0 }));
    const best = trend.reduce((a, b) => (b.value > a.value ? b : a), trend[0]);
    const trendCard = h(
      'section',
      { class: 'drill-card' },
      h('h3', {}, 'Net sales, last 14 days'),
      h(
        'p',
        { class: 'muted' },
        trend.some((x) => x.value > 0)
          ? `One bar for every day up to ${d.to}; a day with no bills is zero. Best day: ${best.label} at ${m(best.value)}.`
          : 'No bills in the last 14 days.',
      ),
      barChart(trend, { title: 'Net sales, last 14 days', horizontal: false, frame: true }),
    );
    const sourceHead = h('h3', { class: 'jump-target' }, 'Where the sales came from');
    put(
      body,
      h(
        'p',
        { class: 'muted dash-context' },
        h('strong', {}, PERIODS.find((o) => o.value === period.value).label),
        ` · ${PERIOD_HELP[period.value]} · ${d.from} to ${d.to} · ${branch.value ? branch.selectedOptions[0].textContent : 'All branches'} · Updated ${new Date(d.asOf).toLocaleTimeString()}`,
      ),
      summaryLine(d.tiles, status, draw),
      ...dashboardBody(d.tiles, OWNER_GROUPS, search, section, status, drillFor, draw, [
        ['Last 14 days', trendCard],
        ['Where the sales came from', sourceHead],
      ]),
      d.seasonToDate
        ? h(
            'p',
            { class: 'season-line' },
            `${d.seasonToDate.name} so far: ${m(d.seasonToDate.netSales)} against ${m(d.seasonToDate.sameStretchLastYear)} at the same point last year (${pc(d.seasonToDate.changePct)})${d.seasonToDate.assumption ? '. Standard season months are used.' : '.'}`,
          )
        : null,
      trendCard,
      sourceHead,
      breakdownTabs([
        { key: 'products', title: 'Top products', rows: d.topProducts.map((r) => ({ label: r.label, value: r.netSales })) },
        { key: 'customers', title: 'Top customers', rows: d.topCustomers.map((r) => ({ label: r.label, value: r.netSales })) },
        { key: 'branches', title: 'Branches', rows: d.branches.map((r) => ({ label: r.label, value: r.netSales })) },
      ]),
    );
  };
  let ticket = 0;
  const load = async () => {
    const mine = ++ticket;
    put(body, h('p', { class: 'muted' }, 'Loading...'));
    try {
      const got = await api('GET', `/reports/dashboard/owner${qs({ period: period.value, branchId: branch.value || undefined })}`);
      if (mine !== ticket) return; // a newer choice was made while this one loaded
      last = got;
      draw();
      return true;
    } catch (e) {
      if (mine === ticket) put(body, h('p', { class: 'form-error' }, e.message));
    }
  };
  period.addEventListener('change', load);
  branch.addEventListener('change', load);
  for (const el of [search, section, status]) el.addEventListener(el === search ? 'input' : 'change', draw);
  load();
  return h(
    'div',
    {},
    h('div', { class: 'toolbar report-bar' }, h('label', {}, 'Period ', period), h('label', {}, 'Branch ', branch), refresh(load)),
    filterBar(search, section, status),
    body,
  );
};

const branchDashTab = (ctx, show) => async () => {
  const branches = await branchOptions();
  const sel = h('select', { 'aria-label': 'Branch' }, ...branches.map((o) => h('option', { value: o.value }, o.label)));
  const search = searchBar('Search a figure, such as stock or approvals');
  const section = pick(
    'Section',
    'All sections',
    BRANCH_GROUPS.map(([k, t]) => [k, t]),
  );
  const status = pick('Show', 'All figures', [
    ['attention', 'Needs attention'],
    ['activity', 'With activity'],
    ['quiet', 'No activity'],
  ]);
  const body = h('div', { class: 'dash-body' });
  let last = null;
  const drillFor = (t) => async () => {
    const d = last;
    const f = tileFmt(t);
    const sub = `${d.branch.name} · ${d.date}`;
    // where the whole story of a figure lives: [tab, permission it needs, inventory report]
    const FULL = {
      net_sales: ['sales', 'reports.sales'],
      bills: ['sales', 'reports.sales'],
      stock_value: ['inventory', 'inventory.view', 'stock'],
      low_stock_alerts: ['inventory', 'inventory.view', 'lowstock'],
      near_expiry_alerts: ['inventory', 'inventory.view', 'expiry'],
      receivables_overdue: ['collections', 'reports.receivables'],
    }[t.id];
    const full =
      FULL && ctx.perms.includes(FULL[1])
        ? {
            label: 'Open the full report',
            run: () => {
              handOver({ tab: FULL[0], branchId: sel.value, report: FULL[2], ...(FULL[0] === 'sales' ? { from: d.date, to: d.date } : {}) });
              show(FULL[0]);
            },
          }
        : null;
    const base = {
      title: t.label,
      subtitle: sub,
      headline: { label: t.label, value: tileText(t) },
      ...(full ? { link: full } : {}),
      ...(Number.isFinite(Number(t.previous)) && t.previous !== null && t.previous !== undefined
        ? { compare: { labels: ['Today', 'Before'], values: [t.value, t.previous], format: f } }
        : {}),
    };
    const id = t.id;
    if (['net_sales', 'bills'].includes(id)) {
      const rows = d.salesByHour.filter((x) => x.bills > 0);
      const k = id === 'net_sales' ? 'total' : 'bills';
      const billsN = rows.reduce((a, x) => a + Number(x.bills), 0);
      const totalN = rows.reduce((a, x) => a + Number(x.total), 0);
      const peak = rows.reduce((p, x) => (!p || Number(x.total) > Number(p.total) ? x : p), null);
      return openDrill({
        ...base,
        icon: id === 'net_sales' ? 'rupee' : 'receipt',
        kpis: [
          { label: 'Bills today', value: String(billsN) },
          { label: 'Average bill', value: billsN ? m((totalN / billsN).toFixed(2)) : '-' },
          { label: 'Busiest hour', value: peak ? `${String(peak.hour).padStart(2, '0')}:00` : '-' },
        ],
        chart: {
          heading: `${t.label} by hour`,
          title: t.label,
          items: rows.map((x) => ({ label: `${String(x.hour).padStart(2, '0')}:00`, value: x[k] })),
          format: f,
          horizontal: false,
        },
        columns: [col('Hour', (x) => `${String(x.hour).padStart(2, '0')}:00`), text$('Bills', 'bills'), money$('Net sales', 'total')],
        rows,
        empty: 'Nothing was billed today.',
      });
    }
    if (id === 'stock_value') {
      const r = await api('GET', `/reports/inventory/stock${qs({ branchId: sel.value, groupBy: 'category' })}`);
      return openDrill({
        ...base,
        chart: { heading: 'Stock value by category', title: 'Stock value', items: r.rows.map((x) => ({ label: x.label, value: x.value })), horizontal: true },
        columns: [text$('Category', 'label'), qty$('On hand', 'quantity'), money$('Value', 'value')],
        rows: r.rows,
      });
    }
    if (id === 'low_stock_alerts') {
      const r = await api('GET', `/reports/inventory/lowstock${qs({ branchId: sel.value })}`);
      return openDrill({
        ...base,
        chart: {
          heading: 'How far below the reorder level',
          title: 'Short by',
          items: r.rows.map((x) => ({ label: x.label, value: x.shortfall })),
          format: fmt.count,
          horizontal: true,
        },
        columns: [text$('Product', 'label'), qty$('On hand', 'quantity'), qty$('Reorder level', 'reorderLevel'), qty$('Short by', 'shortfall')],
        rows: r.rows,
        empty: 'No product is below its reorder level.',
      });
    }
    if (id === 'near_expiry_alerts') {
      const r = await api('GET', `/reports/inventory/expiry${qs({ branchId: sel.value, days: '30' })}`);
      return openDrill({
        ...base,
        chart: {
          heading: 'Stock value by expiry window',
          title: 'Expiry',
          items: [
            ['expired', 'Already expired'],
            ['within30', 'Within 30 days'],
          ].map(([k, l]) => ({ label: l, value: r.buckets[k].value })),
          horizontal: true,
        },
        columns: [col('Product', (x) => x.product), text$('Batch', 'batchNo'), col('Status', (x) => expiryChip(x.daysLeft)), money$('Value', 'value')],
        rows: r.rows,
        empty: 'No batch is close to expiry.',
      });
    }
    if (id === 'receivables_overdue') {
      const r = await api('GET', `/reports/collections/efficiency${qs({ branchId: sel.value, groupBy: 'customer' })}`);
      const rows = r.rows.filter((x) => num(x.outstanding) > 0);
      return openDrill({
        ...base,
        chart: { heading: 'Who owes the most', title: 'Still owed', items: rows.map((x) => ({ label: x.label, value: x.outstanding })), horizontal: true },
        columns: [text$('Customer', 'label'), money$('Still owed', 'outstanding')],
        rows,
        empty: 'Nobody owes anything.',
      });
    }
    // pending items live on their own screens: say how many are waiting at this branch and offer to open that screen (never a vague "no activity" note)
    const WAITING = {
      open_shifts: { what: 'POS shifts still open', screen: 'Shifts & day-end', go: () => sendHandoff({ route: 'sales', tab: 'shifts' }) },
      pending_approvals: { what: 'approvals waiting for a decision', screen: 'Home (Needs your attention)', go: () => (location.hash = '#/home') },
      promises_due: { what: 'payment promises due', screen: 'Collections', go: () => (location.hash = '#/collections') },
      deliveries_pending: { what: 'deliveries on the road', screen: 'Sales', go: () => sendHandoff({ route: 'sales', tab: 'invoices' }) },
    };
    if (WAITING[id]) {
      const w = WAITING[id];
      const count = Number(t.value);
      return openDrill({
        ...base,
        icon: 'clipboard',
        note:
          count > 0
            ? `${count} ${w.what} at ${d.branch.name}. Open ${w.screen} to deal with ${count === 1 ? 'it' : 'them'}.`
            : `Nothing is waiting: no ${w.what} at ${d.branch.name} right now.`,
        ...(count > 0 ? { link: { label: `Open ${w.screen}`, run: w.go } } : {}),
      });
    }
    return openDrill({ ...base, note: t.hint ?? 'This figure has no further breakdown; the number above is the whole story.' });
  };
  const draw = () => {
    if (!last) return;
    const d = last;
    const hours = d.salesByHour.filter((x) => x.bills > 0);
    put(
      body,
      h('p', { class: 'muted dash-context' }, h('strong', {}, d.branch.name), ` · ${d.date} · Updated ${new Date(d.asOf).toLocaleTimeString()}`),
      summaryLine(d.tiles, status, draw),
      ...dashboardBody(d.tiles, BRANCH_GROUPS, search, section, status, drillFor, draw, []),
      hours.length
        ? h(
            'section',
            { class: 'drill-card' },
            h('h3', {}, 'Sales by hour'),
            barChart(
              hours.map((x) => ({ label: `${String(x.hour).padStart(2, '0')}:00`, value: x.total })),
              { title: 'Sales by hour', horizontal: false },
            ),
          )
        : null,
      d.topProducts.length
        ? h(
            'section',
            { class: 'drill-card' },
            h('h3', {}, "Today's top products"),
            breakdownTabs([{ key: 'p', title: 'By sales', rows: d.topProducts.map((r) => ({ label: r.label, value: r.netSales })) }]),
          )
        : null,
      notes(d.notes),
    );
  };
  let ticket = 0;
  const load = async () => {
    const mine = ++ticket;
    put(body, h('p', { class: 'muted' }, 'Loading...'));
    try {
      const got = await api('GET', `/reports/dashboard/branch${qs({ branchId: sel.value })}`);
      if (mine !== ticket) return; // the branch was changed again while this one loaded
      last = got;
      draw();
      return true;
    } catch (e) {
      if (mine === ticket) put(body, h('p', { class: 'form-error' }, e.message));
    }
  };
  sel.addEventListener('change', load);
  for (const el of [search, section, status]) el.addEventListener(el === search ? 'input' : 'change', draw);
  load();
  return h('div', {}, h('div', { class: 'toolbar report-bar' }, h('label', {}, 'Branch ', sel), refresh(load)), filterBar(search, section, status), body);
};

export async function reportsPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  const sales = can('reports.sales');
  const fin = can('reports.financial');
  const scoped = Object.create(ctx);
  scoped.mount = (node) => {
    node.classList.add('reports-screen');
    ctx.mount(node);
  };
  return tabbed(
    scoped,
    'reports',
    'Reports & analytics',
    'Dashboards and reports from the same governed figures. Every report can be downloaded as CSV or Excel.',
    [
      ['owner', 'Owner dashboard', sales, (s) => ownerTab(ctx, s)()],
      ['branchdash', 'Branch dashboard', sales, (s) => branchDashTab(ctx, s)()],
      ['sales', 'Sales', sales, () => salesTab()],
      ['purchases', 'Purchases', can('reports.purchase'), () => purchaseTab()],
      ['inventory', 'Inventory', can('inventory.view'), () => inventoryTab()],
      ['profit', 'Profitability', fin, () => profitTab()],
      ['collections', 'Collections', can('reports.receivables'), () => collectionTab()],
      ['tax', 'Tax summary', fin, () => taxTab()],
      ['losses', 'Expiry & damage', fin, () => lossTab()],
      ['customers', 'Customers', sales, () => customerTab()],
      ['staff', 'Staff', sales, () => staffTab()],
      ['branches', 'Branches', fin, () => branchTab()],
      ['seasonal', 'Seasons', sales, (s) => seasonalTab({ ...ctx, refresh: s })],
      ['custom', 'Custom reports', sales, (s) => customTab(ctx, s)],
      ['audit', 'Audit trail', can('identity.security.manage'), () => auditTab()],
    ],
  );
}

// ---- platform dashboard (UC-225) -----------------------------------------------------------------------------------------------------------------------------
export async function platformDashboardPage(ctx) {
  const body = h('div', {}, h('p', { class: 'muted' }, 'Loading...'));
  ctx.mount(
    h(
      'div',
      { class: 'page' },
      h('header', { class: 'page-head' }, h('h1', {}, 'Platform dashboard'), h('p', { class: 'muted' }, 'Franchises and usage across the platform.')),
      body,
    ),
  );
  try {
    const d = await api('GET', '/platform/dashboard');
    put(
      body,
      h(
        'div',
        { class: 'tiles' },
        ...[
          ['Franchises', d.franchises.total],
          ['Active', d.franchises.active],
          ['Suspended', d.franchises.suspended],
          ['Being set up', d.franchises.draft],
          ['New this month', d.growth.newThisMonth],
          ['New last month', d.growth.newLastMonth],
        ].map(([label, v]) =>
          h(
            'a',
            { class: 'tile tile-link', href: '#/franchises' },
            h('span', { class: 'tile-label' }, label),
            h('span', { class: 'tile-value num' }, String(v)),
          ),
        ),
      ),
      h(
        'section',
        { class: 'card start-here' },
        h('h3', {}, 'Start here'),
        h(
          'ol',
          {},
          h('li', {}, h('a', { href: '#/franchises' }, 'Create a franchise'), ' (New franchise on the Franchises screen).'),
          h('li', {}, h('a', { href: '#/franchise-access' }, 'Choose what it can use'), ' (Access control).'),
          h('li', {}, h('a', { href: '#/franchises' }, 'Share the login'), ' ID and one-time password with the owner.'),
        ),
      ),
      h('h3', {}, 'Usage this month'),
      table(
        [col('Measure', (r) => plain(String(r.metric).replace('limit.', ''))), text$('Total', 'total'), text$('Franchises', 'franchises')],
        d.usageThisMonth,
        'No usage recorded yet.',
        { tools: false },
      ),
      h('h3', {}, 'Set-up problems'),
      table(
        [text$('Franchise', 'name'), text$('Code', 'code'), text$('Failed steps', 'failedSteps'), text$('Last error', 'lastError')],
        d.provisioningFailures,
        'No franchise has a set-up problem.',
        { tools: false },
      ),
      h('h3', {}, 'Newest franchises'),
      table(
        [
          text$('Code', 'code'),
          text$('Name', 'name'),
          col('Status', (r) => badge(r.status, { ACTIVE: 'ok', DRAFT: 'warn', SUSPENDED: 'bad', TERMINATED: 'off' }[r.status])),
          col('Created', (r) => fmtDate(r.createdAt.slice(0, 10))),
        ],
        d.recentFranchises,
        '',
        { tools: false },
      ),
      ...d.unavailable.map((u) => h('p', { class: 'muted' }, `${u.label}: not available yet.`)),
    );
  } catch (e) {
    put(body, h('p', { class: 'form-error' }, e.message));
  }
}
