// Reports & analytics building blocks shared by every tab: grouped KPI cards (each opens a full-screen chart view), a bar chart drawn as SVG (no inline styles: the page runs under a strict
// style policy), tabbed breakdown cards with a share of the whole, status badges for empty and missing figures, and the row search used by the toolbar.
import { h, table } from '../ui.js';
import { ico } from '../icons.js';
import { money, plain, put } from './compliance-ui.js';
import { asTheyCome, bar, barShare, byRank, isSequence, rankColour, scaleBars } from '../bar-shape.js';
import { figureSize, niceScale, num, qty, rowMatches, shares } from '../report-model.js';

export { num, qty, rowMatches };

const SVG = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== null && v !== undefined) el.setAttribute(k, String(v));
  for (const k of kids) if (k) el.append(k);
  return el;
};
const text = (s) => document.createTextNode(String(s));

export const fmt = {
  money: (v) => (v === null || v === undefined || v === '' ? '-' : money(v)),
  count: (v) => (v === null || v === undefined || v === '' ? '-' : String(Number(v))),
  percent: (v) => (v === null || v === undefined || v === '' ? '-' : `${v}%`),
};
const short = (v) => {
  const x = Number(v);
  if (!Number.isFinite(x)) return '';
  return Math.abs(x) >= 1000 ? new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 }).format(x) : String(Math.round(x * 100) / 100);
};
const clip = (s, n) => {
  const t = String(s ?? '').trim() || '(blank)';
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

/** A compact empty state: an icon, what is missing, why, and what to do next. Used instead of a bare sentence wherever a chart or card has nothing to draw. */
export function emptyState(icon, title, message, next) {
  return h(
    'div',
    { class: 'empty-state' },
    h('span', { class: 'empty-ico' }, ico(icon)),
    h('strong', {}, title),
    h('p', { class: 'muted' }, message),
    next ? h('p', { class: 'empty-next' }, next) : null,
  );
}

/** A small status chip: "No activity", "Not tracked yet", "Expired". tone: ok | warn | bad | off */
export const chip = (label, tone = 'off') => h('span', { class: `chip ${tone}` }, label);

/**
 * A bar chart. items: [{ label, value }]. Vertical bars with a value axis suit dates and short names; horizontal bars suit long names.
 * Negative values hang below the zero line. Returns an element, or a short sentence when there is nothing to compare.
 */
export function barChart(items, { format = fmt.money, horizontal = false, title = 'Chart', max = 31, frame = false, rank = true } = {}) {
  const rows = (items ?? []).filter((r) => Number.isFinite(Number(r.value))).slice(0, max);
  if (!rows.length)
    return emptyState(
      'activity',
      'Nothing to chart yet',
      'There are no figures for this period.',
      'Pick a wider period, or record some activity, and the chart appears here.',
    );
  // `frame` keeps the axes and a zero baseline even when there is nothing to draw, so a quiet period still reads as a chart
  const flat = rows.every((r) => Number(r.value) === 0);
  if (flat && !(frame && !horizontal))
    return emptyState('activity', 'Nothing to compare yet', 'Every figure is zero for this period.', 'Once there is activity, the bars are drawn here.');
  if (horizontal) {
    const top = Math.max(...rows.map((r) => Math.abs(Number(r.value))), 0) || 1;
    const ordered = rank && !isSequence(rows.map((r) => r.label)) ? byRank(rows, (r) => r.value) : asTheyCome(rows);
    const chart = h(
      'div',
      { class: 'bars chart-h', role: 'img', 'aria-label': title },
      ...ordered.map(({ row: r, step }) =>
        rankColour(
          h(
            'div',
            { class: 'bar-row' },
            h('span', { class: 'bar-label', title: String(r.label) }, String(r.label)),
            h(
              'span',
              { class: 'hb-track' },
              bar(h('span', { class: `hb-fill${Number(r.value) < 0 ? ' neg' : ''}` }), barShare(r.value, top)),
              h('span', { class: 'bar-val num' }, format(r.value)),
            ),
          ),
          step,
        ),
      ),
    );
    return scaleBars(
      chart,
      rows.map((r) => format(r.value)),
    );
  }
  const vals = rows.map((r) => Number(r.value));
  // room is left beyond the tallest and the lowest bar for their value labels, so a label never sits on the axis labels; the axis then runs in clean steps
  const hi0 = Math.max(0, ...vals);
  const lo0 = Math.min(0, ...vals);
  const pad = (hi0 - lo0 || 1) * 0.16;
  const scale = niceScale(lo0 < 0 ? lo0 - pad : 0, flat ? 100 : hi0 > 0 ? hi0 + pad : 0);
  const hi = scale.hi;
  const lo = scale.lo;
  const span = hi - lo || 1;
  const W = Math.max(560, rows.length * 58 + 80);
  const L = 56;
  const T = 22;
  // slanted labels only when they would overlap; the chart is only as tall as it needs to be, so no blank band is left under it
  const rotate = Math.max(...rows.map((r) => Math.min(String(r.label).length, 14))) * 6.4 > (W - L - 16) / rows.length - 6;
  const H = rotate ? 250 : 224;
  const B = rotate ? 58 : 30;
  const plotW = W - L - 16;
  const plotH = H - T - B;
  const y = (v) => T + ((hi - v) / span) * plotH;
  const zero = y(0);
  const step = plotW / rows.length;
  const bw = Math.min(40, step * 0.62);
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart-svg', role: 'img', 'aria-label': title, preserveAspectRatio: 'xMidYMid meet' });
  g.append(svg('title', {}, text(title)));
  for (const v of scale.ticks) {
    g.append(
      svg('line', { x1: L, x2: W - 8, y1: y(v), y2: y(v), class: 'chart-grid' }),
      svg('text', { x: L - 8, y: y(v) + 4, class: 'chart-axis', 'text-anchor': 'end' }, text(short(v))),
    );
  }
  g.append(svg('line', { x1: L, x2: W - 8, y1: zero, y2: zero, class: 'chart-zero' }));
  rows.forEach((r, i) => {
    const v = Number(r.value);
    const cx = L + step * i + step / 2;
    const top = Math.min(y(v), zero);
    const hgt = Math.max(1, Math.abs(y(v) - zero));
    g.append(
      svg(
        'rect',
        { x: cx - bw / 2, y: top, width: bw, height: hgt, rx: 3, class: v < 0 ? 'chart-bar neg' : 'chart-bar' },
        svg('title', {}, text(`${r.label}: ${format(v)}`)),
      ),
      v === 0 && rows.length > 6
        ? null
        : svg('text', { x: cx, y: v < 0 ? top + hgt + 12 : top - 5, class: 'chart-val', 'text-anchor': 'middle' }, text(short(v))),
    );
    const lab = svg(
      'text',
      rotate
        ? { x: cx, y: H - B + 14, class: 'chart-axis', 'text-anchor': 'end', transform: `rotate(-38 ${cx} ${H - B + 14})` }
        : { x: cx, y: H - B + 16, class: 'chart-axis', 'text-anchor': 'middle' },
      text(clip(r.label, rotate ? 14 : 12)),
    );
    g.append(lab);
  });
  return h('div', { class: 'chart-wrap' }, g);
}

/** Two bars side by side: this period and the one before it. */
export function compareChart(labels, values, format = fmt.money) {
  const [a, b] = values.map(num);
  if (a === 0 && b === 0) return emptyState('refresh', 'No figures to compare', 'This period and the one before it are both zero.');
  const change = b !== 0 ? Math.round(((a - b) / Math.abs(b)) * 1000) / 10 : null;
  return h(
    'div',
    { class: 'compare' },
    barChart(
      labels.map((l, i) => ({ label: l, value: values[i] })),
      { format, horizontal: true, title: labels.join(' against '), rank: false }, // this period and the one before: not a contest
    ),
    change === null
      ? h('p', { class: 'muted' }, 'There is nothing from the earlier period to compare with.')
      : h('p', { class: change >= 0 ? 'tile-up' : 'tile-down' }, `${change >= 0 ? '+' : ''}${change}% against the earlier period`),
  );
}

/**
 * The full-screen view a KPI card opens. cfg: title, subtitle, headline {label, value}, compare {labels, values, format}, chart {title, items, format, horizontal},
 * columns + rows (the breakdown table), note, link {label, run}.
 */
export function openDrill(cfg) {
  const dlg = h('dialog', { class: 'modal fullscreen' });
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const body = h('div', { class: 'drill-body' });
  dlg.append(
    h(
      'div',
      { class: 'drill-head' },
      h('button', { type: 'button', class: 'btn small', onClick: close, 'aria-label': 'Back to the report' }, '← Back'),
      h('div', { class: 'drill-title' }, h('h2', {}, cfg.title), cfg.subtitle ? h('p', { class: 'muted' }, cfg.subtitle) : null),
      h('button', { type: 'button', class: 'btn small', onClick: close, 'aria-label': 'Close' }, 'Close'),
    ),
    body,
  );
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  const fill = (parts) => put(body, ...parts);
  const parts = [];
  if (cfg.headline) {
    const cmp = cfg.compare
      ? (() => {
          const [a, b] = cfg.compare.values.map(num);
          return b !== 0 ? Math.round(((a - b) / Math.abs(b)) * 1000) / 10 : null;
        })()
      : null;
    parts.push(
      h(
        'div',
        { class: 'drill-kpis' },
        h(
          'div',
          { class: 'drill-kpi main' },
          h('span', { class: 'kpi-ico' }, ico(cfg.icon ?? 'rupee')),
          h('span', { class: 'muted' }, cfg.headline.label),
          h('strong', { class: 'num' }, cfg.headline.value),
          cmp === null
            ? chip('No earlier figure', 'off')
            : h('span', { class: cmp >= 0 ? 'tile-up' : 'tile-down' }, `${cmp >= 0 ? '▲ +' : '▼ '}${cmp}% against the earlier period`),
        ),
        ...(cfg.kpis ?? []).map((k) => h('div', { class: 'drill-kpi' }, h('span', { class: 'muted' }, k.label), h('strong', { class: 'num' }, k.value))),
      ),
    );
  }
  if (cfg.compare)
    parts.push(
      h(
        'section',
        { class: 'drill-card' },
        h('h3', {}, 'Against the earlier period'),
        compareChart(cfg.compare.labels, cfg.compare.values, cfg.compare.format),
      ),
    );
  if (cfg.chart) parts.push(h('section', { class: 'drill-card' }, h('h3', {}, cfg.chart.heading ?? 'Chart'), barChart(cfg.chart.items, cfg.chart)));
  if (cfg.columns && cfg.rows && !cfg.rows.length)
    parts.push(
      h(
        'section',
        { class: 'drill-card' },
        h('h3', {}, 'Breakdown'),
        emptyState(
          'file',
          cfg.empty ?? 'Nothing to show',
          'There are no rows for this period yet.',
          'Change the period or branch, or come back after the first bill.',
        ),
      ),
    );
  else if (cfg.columns && cfg.rows)
    parts.push(
      h(
        'section',
        { class: 'drill-card' },
        h('h3', {}, 'Breakdown'),
        h('div', { class: 'scroll-x' }, table(cfg.columns, cfg.rows, cfg.empty ?? 'Nothing to show.', { tools: false })),
      ),
    );
  if (cfg.note) parts.push(h('p', { class: 'muted' }, cfg.note));
  if (cfg.link)
    parts.push(
      h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn primary small', onClick: () => (close(), cfg.link.run()) }, cfg.link.label)),
    );
  fill(parts);
  document.body.append(dlg);
  dlg.showModal();
  return { dlg, close, body, fill };
}

/** One KPI card. cfg: label, value (text), hint, badge, delta (percent number), tone (ok | warn | bad), drill (function) */
export function kpiCard(cfg) {
  const kids = [
    cfg.icon ? h('span', { class: 'rcard-ico' }, ico(cfg.icon)) : null,
    h('span', { class: 'rcard-label' }, cfg.label),
    h(
      'span',
      { class: ['rcard-value num', String(cfg.value).startsWith('-₹') ? 'money-neg' : '', figureSize(cfg.value)].filter(Boolean).join(' ') },
      cfg.value,
    ),
    cfg.badge ? chip(cfg.badge, cfg.badgeTone ?? 'off') : null,
    cfg.delta !== null && cfg.delta !== undefined && cfg.delta !== ''
      ? h('span', { class: Number(cfg.delta) >= 0 ? 'tile-up' : 'tile-down' }, `${Number(cfg.delta) >= 0 ? '+' : ''}${cfg.delta}% vs before`)
      : null,
    cfg.hint ? h('span', { class: 'rcard-hint muted' }, cfg.hint) : null,
  ];
  const cls = `rcard${cfg.tone ? ` tone-${cfg.tone}` : ''}`;
  // every card opens a full-screen view; one with no breakdown behind it shows its figure and what it means
  const drill =
    cfg.drill ??
    (() =>
      openDrill({
        title: cfg.label,
        headline: { label: cfg.label, value: cfg.value },
        ...(cfg.delta !== null && cfg.delta !== undefined && cfg.delta !== ''
          ? { note: `${Number(cfg.delta) >= 0 ? '+' : ''}${cfg.delta}% against the earlier period. ${cfg.hint ?? ''}`.trim() }
          : cfg.hint
            ? { note: cfg.hint }
            : { note: 'This figure has no further breakdown; the number above is the whole story.' }),
      }));
  return h(
    'button',
    {
      type: 'button',
      class: `${cls} clickable`,
      'data-kpi': cfg.label,
      title: 'Click for the chart and the figures behind it',
      onClick: async () => {
        try {
          await drill();
        } catch (e) {
          const { toast } = await import('../ui.js');
          toast(e.message, 'err');
        }
      },
    },
    ...kids,
  );
}

/** A labelled group of KPI cards with one line saying what the group is. */
export const kpiSection = (title, help, cards) =>
  cards.length
    ? h(
        'section',
        { class: 'rsection' },
        h('div', { class: 'rsection-head' }, h('h3', {}, title), help ? h('p', { class: 'muted' }, help) : null),
        h('div', { class: 'rcards' }, ...cards),
      )
    : null;

/**
 * Tabbed breakdown cards: [{ key, title, rows: [{ label, value, sharePct? }], format }]. Each row shows the figure aligned right and its share of the whole as a small bar.
 */
export function breakdownTabs(tabs, { empty = 'Nothing to show for this period.' } = {}) {
  const live = tabs.filter((t) => t.rows?.length);
  if (!live.length) return h('p', { class: 'muted' }, empty);
  const host = h('div', { class: 'breakdown-body' });
  const bar = h('div', { class: 'breakdown-tabs', role: 'tablist' });
  const show = (t) => {
    for (const b of bar.children) b.setAttribute('aria-selected', String(b.dataset.key === t.key));
    const auto = shares(t.rows.map((r) => r.value));
    const fmtV = t.format ?? fmt.money;
    put(
      host,
      h(
        'ol',
        { class: 'breakdown-list' },
        // the column names: the leading number is the rank, the percentage is the share of the rows listed here
        h(
          'li',
          { class: 'bl-head' },
          h('span', { class: 'rank' }, 'Rank'),
          h('span', { class: 'bl-label' }, 'Name'),
          h('span', {}),
          h('span', { class: 'bl-share' }, 'Share'),
          h('span', { class: 'bl-val' }, String(fmtV(t.rows[0].value)).includes('₹') ? 'Amount' : 'Value'),
        ),
        ...t.rows.map((r, i) => {
          const share = r.sharePct !== undefined && r.sharePct !== null ? num(r.sharePct) : auto[i];
          return h(
            'li',
            {},
            h('span', { class: 'rank' }, String(i + 1)),
            h('span', { class: 'bl-label', title: String(r.label) }, String(r.label)),
            h('progress', { max: 100, value: Math.min(100, share), 'aria-label': `${share}% of the total` }),
            h('span', { class: 'bl-share num' }, `${share}%`),
            h('span', { class: 'bl-val num' }, fmtV(r.value)),
          );
        }),
      ),
    );
  };
  for (const t of live)
    bar.append(
      h(
        'button',
        { type: 'button', role: 'tab', class: 'btn small', 'data-key': t.key, 'aria-selected': 'false', onClick: () => show(t) },
        `${t.title} (${t.rows.length})`,
      ),
    );
  show(live[0]);
  return h('section', { class: 'breakdown' }, bar, host);
}

/** Shows only the cards or rows that match the search words; used by the dashboards. */
export const matchesText = (label, q) => rowMatches({ label }, q);

export const titleOf = (s) => plain(s).replace(/^./, (c) => c.toUpperCase());
