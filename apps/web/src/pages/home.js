// Home: the shop's control room. A hero with today's sales goal, six headline numbers, the week's sales and how they were paid, plain-language insights,
// what needs attention, customer dues and who owes most, batches close to expiry, the latest bills and the biggest stock lines, then shortcuts.
// Every widget loads on its own from the same API the screens use, shows only what the user's role may see, and disappears quietly (or shows a dash) when its
// call fails - one slow report never blocks the page. The page refreshes itself every two minutes while it is open.
import { api } from '../api.js';
import { createReadCache, dataVersion } from '../read-cache.js';
import { duesModel } from '../collections-model.js';
import { fmtDate, h, onPlatform, sendHandoff, toast } from '../ui.js';
import { paidWords } from '../invoice-board-model.js';
import { ico } from '../icons.js';
import { asTheyCome, bar, barShare, byRank, isSequence, rankColour, scaleBars } from '../bar-shape.js';
import { getLang } from '../i18n.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs = {}, ...kids) => {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  for (const k of kids) if (k) el.append(k);
  return el;
};
const svgText = (attrs, text) => {
  const el = svg('text', attrs);
  el.textContent = text;
  return el;
};
const num = (v) => Number(v ?? 0) || 0;
const inr = (v) => `₹${num(v).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
/** 1,23,456 -> 1.23 L; 1,23,45,678 -> 1.23 Cr, so a headline never overflows its card. */
const inrShort = (v) => {
  const n = num(v);
  if (Math.abs(n) >= 1e7) return `₹${(n / 1e7).toFixed(2)} Cr`;
  if (Math.abs(n) >= 1e5) return `₹${(n / 1e5).toFixed(2)} L`;
  return inr(n);
};
const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const greetingFor = (who) => {
  const hr = new Date().getHours();
  return fill(hr < 12 ? 'Good morning, {0}' : hr < 17 ? 'Good afternoon, {0}' : 'Good evening, {0}', who);
};
// every figure on this page is read through the cache; Refresh and the two-minute timer empty it first
const reads = createReadCache((path) => api('GET', path));
let readsFor = null; // the signed-in person the answers belong to
const get = (path) => reads.get(path);
const list = async (path) => (await get(path)).items ?? [];
/** Fills {0}, {1} ... into a sentence. Every sentence is written out whole (never glued from pieces) so it can be translated whole. */
const fill = (text, ...v) => text.replace(/\{(\d+)\}/g, (_, i) => String(v[Number(i)] ?? ''));
const sel = (n, one, many) => (n === 1 ? one : many);
/** Dates and times in the language the user chose (falls back to English for a language the browser has no calendar for); digits stay 0-9. */
// Only languages whose month and day names the browser really has; for the others it would print things like "M11 8", so English dates are used there.
const DATE_LANGS = new Set(['hi', 'bn', 'te', 'mr', 'ta', 'ur', 'gu', 'kn', 'ml', 'or', 'pa', 'as', 'ne']);
const locales = () => (DATE_LANGS.has(getLang()) ? [`${getLang()}-IN-u-nu-latn`, 'en-IN'] : ['en-IN']);

const GOAL_KEY = 'agro360.dailyGoal';
const readGoal = () => {
  try {
    const v = Number(localStorage.getItem(GOAL_KEY));
    return v >= 1000 ? v : 25000;
  } catch {
    return 25000; // blocked storage: the default goal
  }
};
const saveGoal = (v) => {
  try {
    localStorage.setItem(GOAL_KEY, String(v));
  } catch {
    /* not remembered */
  }
};

const ACTIONS = [
  { path: 'sales', need: 'sales.view', title: 'New bill', text: 'Open the billing counter', icon: 'receipt' },
  // intent 'new': the screen opens with its new-record form, which is what the button's name promises (a person without the right to add only sees the screen)
  { path: 'purchase', need: 'purchase.view', title: 'Purchase order', text: 'Buy stock from a supplier', icon: 'truck', intent: 'new' },
  { path: 'products', need: 'product.view', title: 'Add product', text: 'Catalogue, price and tax', icon: 'package', intent: 'new' },
  { path: 'customers', need: 'customer.view', title: 'Add customer', text: 'Farmer, village and crops', icon: 'sprout', intent: 'new' },
  { path: 'inventory', need: 'inventory.view', title: 'Stock', text: 'Batches, expiry and alerts', icon: 'building' },
  { path: 'collections', need: null, title: 'Collections', text: 'Dues, cheques and promises', icon: 'wallet' },
];

const SIDE_KEY = 'agro360.quickActions';
const readSide = () => {
  try {
    return localStorage.getItem(SIDE_KEY) === '1';
  } catch {
    return false;
  }
};
const saveSide = (on) => {
  try {
    localStorage.setItem(SIDE_KEY, on ? '1' : '0');
  } catch {
    /* not remembered */
  }
};

/** A card that fills itself: `load()` resolves with what to draw into it. A rejected load removes the card. */
function widget({ cls = '', title, sub, link, load, draw }) {
  const body = h('div', { class: 'pd-body' }, h('div', { class: 'pd-skel' }), h('div', { class: 'pd-skel short' }));
  const card = h(
    'section',
    { class: `pd-card ${cls}` },
    h(
      'header',
      {},
      h('div', {}, h('h2', {}, title), sub ? h('small', {}, sub) : null),
      link ? h('a', { href: `#/${link}`, class: 'pd-more' }, 'View all ›') : null,
    ),
    body,
  );
  load()
    .then((data) => body.replaceChildren(draw(data)))
    .catch(() => card.remove());
  return card;
}

/** Headline number: coloured icon, label, big value, a one-line note, and optionally a tiny trend line. */
function kpi({ tone, icon, label, path, load }) {
  const value = h('strong', {}, '—');
  const note = h('small', {}, ' ');
  const spark = h('span', { class: 'pd-spark' });
  const card = h(
    'a',
    { class: `pd-kpi ${tone}`, href: `#/${path}` },
    h('span', { class: 'pd-kpi-ico', 'aria-hidden': 'true' }, ico(icon)),
    h('div', { class: 'pd-kpi-body' }, h('span', { class: 'pd-kpi-label' }, label), value, note),
    spark,
  );
  load()
    .then((r) => {
      value.textContent = r.value;
      note.textContent = r.note ?? '';
      if (r.series?.some((n) => n > 0)) spark.replaceChildren(sparkline(r.series));
    })
    .catch(() => card.remove());
  return card;
}

function sparkline(series) {
  const w = 84;
  const hgt = 30;
  const max = Math.max(...series, 1);
  const step = w / Math.max(series.length - 1, 1);
  const pts = series.map((v, i) => [i * step, hgt - 3 - (v / max) * (hgt - 8)]);
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  return svg(
    'svg',
    { viewBox: `0 0 ${w} ${hgt}`, class: 'pd-spark-svg', 'aria-hidden': 'true' },
    svg('path', { d: `${line} L${w} ${hgt} L0 ${hgt} Z`, class: 'spark-area' }),
    svg('path', { d: line, class: 'spark-line', fill: 'none', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }),
  );
}

/** A small tooltip that follows the pointer inside `wrap` (which must be position: relative). show(title, [[label, value]], event, element, hint). */
function hoverTip(wrap) {
  const tip = h('div', { class: 'pd-tip', role: 'status', hidden: true });
  wrap.append(tip);
  const onScroll = () => {
    tip.hidden = true;
    document.removeEventListener('scroll', onScroll, true);
  };
  return {
    show(title, rows, e, target, hint) {
      if (onPlatform()) document.addEventListener('scroll', onScroll, { capture: true, passive: true });
      tip.replaceChildren(
        h('strong', {}, title),
        ...rows.map(([k, v]) => h('span', {}, k, ' ', h('b', {}, v))),
        hint ? h('small', { class: 'tip-hint' }, hint) : null,
      );
      tip.hidden = false;
      const box = wrap.getBoundingClientRect();
      const t = target?.getBoundingClientRect();
      const cx = e?.clientX ?? (t ? t.left + t.width / 2 : box.left + box.width / 2);
      const cy = e?.clientY ?? (t ? t.top : box.top);
      const w = tip.offsetWidth;
      tip.style.left = `${Math.max(4, Math.min(box.width - w - 4, cx - box.left - w / 2))}px`;
      tip.style.top = `${Math.max(4, cy - box.top - tip.offsetHeight - 14)}px`;
    },
    hide() {
      tip.hidden = true;
    },
  };
}

/** Makes an element answer to the pointer, the keyboard and a click: a pointer cursor, a lift, a tooltip, and an action. */
function interactive(el, { label, onPick, onShow, onHide }) {
  el.classList.add('pd-hot');
  el.setAttribute('tabindex', '0');
  el.setAttribute('role', 'link');
  el.setAttribute('aria-label', label);
  el.addEventListener('click', onPick);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onPick();
    }
  });
  el.addEventListener('pointerenter', (e) => onShow(e));
  el.addEventListener('pointermove', (e) => onShow(e));
  el.addEventListener('pointerleave', () => onHide());
  el.addEventListener('focus', () => onShow(null));
  el.addEventListener('blur', () => onHide());
  return el;
}

/** Ranked bars (customers who owe, biggest stock lines): each row is a link with a tooltip. rows: { name, shown, total, note? }. */
export function rankList(items, { warm = false, tip, pick, label, rank = true }) {
  const max = Math.max(...items.map((r) => r.total), 1);
  // a list whose colours already mean something (age, severity, stock state) or that runs in time keeps its order and colours
  const ordered = rank && !items.some((r) => r.tone) && !isSequence(items.map((r) => r.name)) ? byRank(items, (r) => r.total) : asTheyCome(items);
  const wrap = h('div', { class: 'pd-chart-wrap' });
  const t = hoverTip(wrap);
  const list = h(
    'ul',
    { class: 'pd-rank' },
    ordered.map(({ row: r, step }) => {
      const li = h(
        'li',
        {},
        h('span', { class: 'rk-name', title: r.name }, r.name),
        h(
          'span',
          { class: 'hb-track' },
          bar(h('span', { class: `pd-bar${warm ? ' warm' : ''}${r.tone ? ` ${r.tone}` : ''}` }, h('i', {})), barShare(r.total, max)), // nothing owed draws no bar
          h('b', {}, r.shown),
        ),
        r.note ? h('small', { class: 'late' }, r.note) : null,
      );
      const [title, rows, hint] = tip(r);
      rankColour(li, step);
      return interactive(li, { label: label(r), onPick: () => pick(r), onShow: (e) => t.show(title, rows, e, li, hint), onHide: t.hide });
    }),
  );
  scaleBars(
    list,
    items.map((r) => r.shown),
  );
  wrap.append(list);
  return wrap;
}

/** A ring from SVG attributes only (the page CSP forbids inline styles): `parts` are [fraction, className]; they are drawn one after another. */
function ring(parts, size, stroke, centre) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const el = svg('svg', { viewBox: `0 0 ${size} ${size}`, class: 'pd-ring', role: 'img' });
  el.append(svg('circle', { cx: size / 2, cy: size / 2, r, class: 'ring-track', fill: 'none', 'stroke-width': stroke }));
  let used = 0;
  for (const [frac, cls] of parts) {
    const f = Math.max(0, Math.min(1 - used, frac));
    if (f <= 0) continue;
    el.append(
      svg('circle', {
        cx: size / 2,
        cy: size / 2,
        r,
        class: `ring-seg ${cls}`,
        fill: 'none',
        'stroke-width': stroke,
        'stroke-linecap': parts.length === 1 ? 'round' : 'butt',
        'stroke-dasharray': `${c * f} ${c}`,
        'stroke-dashoffset': -c * used,
        transform: `rotate(-90 ${size / 2} ${size / 2})`,
      }),
    );
    used += f;
  }
  if (centre) el.append(svgText({ x: size / 2, y: size / 2 + 5, 'text-anchor': 'middle', class: 'ring-centre' }, centre));
  return el;
}

export function barChart(days, summary = 'Sales for the last seven days. Move over a bar for the details.') {
  const W = 560;
  const H = 210;
  const padL = 8;
  const padB = 30;
  const padT = 18;
  const max = Math.max(...days.map((d) => d.total), 1);
  const slot = (W - padL * 2) / days.length;
  const bw = Math.min(46, slot * 0.58);
  const chart = svg('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'pd-chart',
    role: 'img',
    'aria-label': summary,
  });
  for (let g = 0; g <= 3; g++) {
    const y = padT + ((H - padT - padB) * g) / 3;
    chart.append(svg('line', { x1: padL, x2: W - padL, y1: y, y2: y, class: 'grid-line' }));
  }
  const wrap = h('div', { class: 'pd-chart-wrap' }, chart);
  const tip = h('div', { class: 'pd-tip', role: 'status', hidden: true });
  wrap.append(tip);
  const bars = [];
  const show = (i, clientX, clientY) => {
    const d = days[i];
    bars.forEach((b, k) => b.classList.toggle('hot', k === i));
    const when = new Date(`${d.key}T12:00:00`).toLocaleDateString(locales(), { weekday: 'long', day: 'numeric', month: 'short' });
    tip.replaceChildren(
      h('strong', {}, i === days.length - 1 ? fill('{0} (today)', when) : when),
      h('span', {}, h('i', { class: 'tip-dot' }), 'Sales ', h('b', {}, inr(d.total))),
      h('span', {}, 'Bills ', h('b', {}, String(d.count))),
      h('span', {}, 'Average bill ', h('b', {}, d.count ? inr(d.total / d.count) : '—')),
    );
    tip.hidden = false;
    const box = wrap.getBoundingClientRect();
    const x = (clientX ?? box.left + ((padL + slot * (i + 0.5)) / W) * box.width) - box.left;
    const y = (clientY ?? box.top + box.height / 3) - box.top;
    const w = tip.offsetWidth;
    tip.style.left = `${Math.max(4, Math.min(box.width - w - 4, x - w / 2))}px`;
    tip.style.top = `${Math.max(4, y - tip.offsetHeight - 14)}px`;
  };
  const hide = () => {
    tip.hidden = true;
    bars.forEach((b) => b.classList.remove('hot'));
  };
  days.forEach((d, i) => {
    const bh = Math.max(d.total > 0 ? 4 : 0, (d.total / max) * (H - padT - padB));
    const x = padL + slot * i + (slot - bw) / 2;
    const y = H - padB - bh;
    const last = i === days.length - 1;
    const bar = svg('rect', { x, y, width: bw, height: bh, rx: 6, class: last ? 'bar bar-today' : 'bar' });
    bars.push(bar);
    chart.append(bar);
    if (d.total > 0) chart.append(svgText({ x: x + bw / 2, y: y - 6, 'text-anchor': 'middle', class: 'bar-val' }, inrShort(d.total).replace('₹', '')));
    chart.append(svgText({ x: x + bw / 2, y: H - 9, 'text-anchor': 'middle', class: 'bar-lbl' }, d.label));
    // the whole day column is the hover / focus target, so a short or empty bar is just as easy to point at
    const hit = svg('rect', {
      x: padL + slot * i,
      y: 0,
      width: slot,
      height: H,
      class: 'bar-hit',
      tabindex: 0,
      'aria-label': `${d.label}: ${inr(d.total)} from ${d.count} bills`,
    });
    hit.addEventListener('pointerenter', (e) => show(i, e.clientX, e.clientY));
    hit.addEventListener('pointermove', (e) => show(i, e.clientX, e.clientY));
    hit.addEventListener('pointerleave', hide);
    hit.addEventListener('focus', () => show(i));
    hit.addEventListener('blur', hide);
    chart.append(hit);
  });
  return wrap;
}

const AGE_BUCKETS = [
  ['NOT_DUE', 'Not due', 'ok'],
  ['0-30', '0–30 days', 'info'],
  ['31-60', '31–60 days', 'warn'],
  ['61-90', '61–90 days', 'warn2'],
  ['91-180', '91–180 days', 'bad'],
  ['180+', 'Over 180 days', 'bad2'],
];
const DIGITAL = /(upi|card|bank|neft|rtgs|imps|wallet|online|qr|cheque)/i;

/** Pages through a list that is already in memory: the range on screen, a page size, previous and next. A short list shows no controls. */
function pager(items, render, { sizes = [5, 10, 20], size = 5 } = {}) {
  const host = h('div', { class: 'pd-paged' });
  let page = 0;
  let per = size;
  const draw = () => {
    const pages = Math.max(1, Math.ceil(items.length / per));
    page = Math.min(page, pages - 1);
    const from = page * per;
    const slice = items.slice(from, from + per);
    const nav =
      items.length > sizes[0]
        ? h(
            'div',
            { class: 'pd-pager' },
            h('small', {}, fill('{0}–{1} of {2}', from + 1, from + slice.length, items.length)),
            h(
              'span',
              { class: 'pd-pager-ctl' },
              h(
                'select',
                {
                  'aria-label': 'Rows per page',
                  onChange: (e) => {
                    per = Number(e.target.value);
                    page = 0;
                    draw();
                  },
                },
                sizes.map((n) => h('option', { value: n, selected: n === per || null }, fill('{0} per page', n))),
              ),
              h(
                'button',
                { type: 'button', class: 'btn small', disabled: page === 0 || null, 'aria-label': 'Previous page', onClick: () => ((page -= 1), draw()) },
                '‹',
              ),
              h('small', {}, fill('Page {0} of {1}', page + 1, pages)),
              h(
                'button',
                { type: 'button', class: 'btn small', disabled: page >= pages - 1 || null, 'aria-label': 'Next page', onClick: () => ((page += 1), draw()) },
                '›',
              ),
            ),
          )
        : null;
    // `nav` is null when everything fits on one page; replaceChildren would print a null as the word "null", so leave it out
    host.replaceChildren(...[render(slice), nav].filter(Boolean));
  };
  draw();
  return host;
}

const pad2 = (n) => String(n).padStart(2, '0');

/** Wires the pointer and keyboard of one chart hit area to a tooltip. */
function tipOn(hit, t, show) {
  hit.addEventListener('pointerenter', show);
  hit.addEventListener('pointermove', show);
  hit.addEventListener('pointerleave', t.hide);
  hit.addEventListener('focus', () => show(null));
  hit.addEventListener('blur', t.hide);
}

/** Today's sales by hour: one column per hour, the busiest hour highlighted, a tooltip with the time, the bills and the total. */
function hourChart(hours) {
  const nowH = new Date().getHours();
  const active = hours.filter((x) => x.total > 0 || x.bills > 0).map((x) => x.hour);
  const lo = Math.max(0, Math.min(8, ...(active.length ? active : [8])));
  const hi = Math.min(23, Math.max(19, nowH, ...(active.length ? active : [0])));
  const rows = hours.filter((x) => x.hour >= lo && x.hour <= hi);
  const W = 560;
  const H = 200;
  const padB = 26;
  const padT = 18;
  const max = Math.max(...rows.map((r) => r.total), 1);
  const peak = rows.reduce((a, r) => (r.total > a.total ? r : a), rows[0]);
  const slot = (W - 16) / rows.length;
  const bw = Math.min(30, slot * 0.66);
  const chart = svg('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'pd-chart',
    role: 'img',
    'aria-label': "Today's sales by hour. Move over a column for the details.",
  });
  for (let g = 0; g <= 3; g++) {
    const y = padT + ((H - padT - padB) * g) / 3;
    chart.append(svg('line', { x1: 8, x2: W - 8, y1: y, y2: y, class: 'grid-line' }));
  }
  const wrap = h('div', { class: 'pd-chart-wrap' }, chart);
  const t = hoverTip(wrap);
  rows.forEach((r, i) => {
    const bh = Math.max(r.total > 0 ? 3 : 0, (r.total / max) * (H - padT - padB));
    const x = 8 + slot * i + (slot - bw) / 2;
    const isPeak = r.total > 0 && r === peak;
    chart.append(svg('rect', { x, y: H - padB - bh, width: bw, height: bh, rx: 4, class: isPeak ? 'bar bar-today' : 'bar' }));
    chart.append(svgText({ x: x + bw / 2, y: H - 8, 'text-anchor': 'middle', class: 'bar-lbl' }, pad2(r.hour)));
    const hit = svg('rect', {
      x: 8 + slot * i,
      y: 0,
      width: slot,
      height: H,
      class: 'bar-hit',
      tabindex: 0,
      'aria-label': `${pad2(r.hour)}:00: ${inr(r.total)} from ${r.bills} bills`,
    });
    tipOn(hit, t, (e) =>
      t.show(
        `${pad2(r.hour)}:00 – ${pad2((r.hour + 1) % 24)}:00`,
        [
          ['Sales', inr(r.total)],
          ['Bills', String(r.bills)],
        ],
        e,
        hit,
        isPeak ? 'Busiest hour today' : undefined,
      ),
    );
    chart.append(hit);
  });
  return h(
    'div',
    {},
    peak && peak.total > 0 ? h('p', { class: 'pd-trend' }, fill('Busiest hour: {0}:00 with {1}', pad2(peak.hour), inr(peak.total))) : null,
    wrap,
  );
}

/** Sales for the last seven days as a line with points; the trend compares the last three days with the three before. */
function lineChart(days) {
  const W = 560;
  const H = 200;
  const padL = 14;
  const padB = 26;
  const padT = 20;
  const max = Math.max(...days.map((d) => d.total), 1);
  const step = (W - padL * 2) / Math.max(days.length - 1, 1);
  const pts = days.map((d, i) => [padL + step * i, H - padB - (d.total / max) * (H - padT - padB)]);
  const chart = svg('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'pd-chart',
    role: 'img',
    'aria-label': 'Sales for the last seven days as a line. Move over a point for the details.',
  });
  for (let g = 0; g <= 3; g++) {
    const y = padT + ((H - padT - padB) * g) / 3;
    chart.append(svg('line', { x1: padL, x2: W - padL, y1: y, y2: y, class: 'grid-line' }));
  }
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join(' ');
  chart.append(svg('path', { d: `${line} L${pts[pts.length - 1][0]} ${H - padB} L${pts[0][0]} ${H - padB} Z`, class: 'spark-area' }));
  chart.append(svg('path', { d: line, class: 'spark-line', fill: 'none', 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  const wrap = h('div', { class: 'pd-chart-wrap' }, chart);
  const t = hoverTip(wrap);
  days.forEach((d, i) => {
    const [x, y] = pts[i];
    chart.append(svg('circle', { cx: x, cy: y, r: i === days.length - 1 ? 5 : 4, class: 'pd-dot' }));
    chart.append(svgText({ x, y: H - 8, 'text-anchor': 'middle', class: 'bar-lbl' }, d.label));
    const hit = svg('rect', {
      x: x - step / 2,
      y: 0,
      width: step,
      height: H,
      class: 'bar-hit',
      tabindex: 0,
      'aria-label': `${d.label}: ${inr(d.total)} from ${d.count} bills`,
    });
    const when = new Date(`${d.key}T12:00:00`).toLocaleDateString(locales(), { weekday: 'long', day: 'numeric', month: 'short' });
    tipOn(hit, t, (e) =>
      t.show(
        when,
        [
          ['Sales', inr(d.total)],
          ['Bills', String(d.count)],
        ],
        e,
        hit,
      ),
    );
    chart.append(hit);
  });
  // today is not over yet, so the comparison uses the last 3 full days against the 3 before them (AUX-102)
  const full = days.slice(0, -1);
  const last3 = full.slice(-3).reduce((a, d) => a + d.total, 0);
  const prev3 = full.slice(-6, -3).reduce((a, d) => a + d.total, 0);
  const trend = prev3 > 0 ? Math.round((last3 / prev3 - 1) * 100) : null;
  return h(
    'div',
    {},
    trend === null
      ? h('p', { class: 'pd-trend' }, last3 > 0 ? 'Sales picked up in the last 3 days.' : 'No earlier days to compare with yet.')
      : h(
          'p',
          { class: `pd-trend ${trend >= 0 ? 'up' : 'down'}` },
          fill(trend >= 0 ? '▲ {0}% in the last 3 full days against the 3 before' : '▼ {0}% in the last 3 full days against the 3 before', Math.abs(trend)),
        ),
    // the chart's scale in words (AUX-103)
    h('p', { class: 'muted small' }, fill('Highest day: {0}', inr(Math.max(...days.map((d) => d.total), 0)))),
    wrap,
  );
}

/** Customer dues by how overdue they are: one column per age group, a tooltip with the amount, a click that opens Collections. */
function dueChart(totals) {
  const W = 560;
  const H = 190;
  const padB = 26;
  const padT = 20;
  const max = Math.max(...AGE_BUCKETS.map(([k]) => num(totals[k])), 1);
  const slot = (W - 16) / AGE_BUCKETS.length;
  const bw = Math.min(56, slot * 0.6);
  const total = AGE_BUCKETS.reduce((a, [k]) => a + num(totals[k]), 0);
  const chart = svg('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'pd-chart',
    role: 'img',
    'aria-label': 'Customer dues by age. Click a column to open Collections.',
  });
  for (let g = 0; g <= 2; g++) {
    const y = padT + ((H - padT - padB) * g) / 2;
    chart.append(svg('line', { x1: 8, x2: W - 8, y1: y, y2: y, class: 'grid-line' }));
  }
  const wrap = h('div', { class: 'pd-chart-wrap' }, chart);
  const t = hoverTip(wrap);
  const open = () => (location.hash = '#/collections');
  AGE_BUCKETS.forEach(([k, label, tone], i) => {
    const v = num(totals[k]);
    const bh = Math.max(v > 0 ? 4 : 0, (v / max) * (H - padT - padB));
    const x = 8 + slot * i + (slot - bw) / 2;
    chart.append(svg('rect', { x, y: H - padB - bh, width: bw, height: bh, rx: 5, class: `due-bar ${tone}` }));
    if (v > 0) chart.append(svgText({ x: x + bw / 2, y: H - padB - bh - 5, 'text-anchor': 'middle', class: 'bar-val' }, inrShort(v)));
    chart.append(svgText({ x: x + bw / 2, y: H - 8, 'text-anchor': 'middle', class: 'bar-lbl' }, label.replace(' days', 'd').replace('Over ', '>')));
    const hit = svg('rect', {
      x: 8 + slot * i,
      y: 0,
      width: slot,
      height: H,
      class: 'bar-hit',
      tabindex: 0,
      role: 'link',
      'aria-label': `${label}: ${inr(v)} due. Open Collections`,
    });
    tipOn(hit, t, (e) =>
      t.show(
        label,
        [
          ['Due', inr(v)],
          ['Share', total ? `${Math.round((v / total) * 100)}%` : '0%'],
        ],
        e,
        hit,
        'Click to open Collections',
      ),
    );
    hit.addEventListener('click', open);
    hit.addEventListener('keydown', (e) => (e.key === 'Enter' ? open() : null));
    chart.append(hit);
  });
  return wrap;
}

/** A search window on the dashboard: customers, products and batches, and bills, with results that open the matching record. */
function searchWindow(can) {
  const input = h('input', {
    type: 'search',
    class: 'pd-search-input',
    placeholder: 'Find a customer, product, batch or bill (records)', // the header box finds screens; this one finds records (AUX-104)
    'aria-label': 'Search customers, products, batches and bills',
    autocomplete: 'off',
  });
  const out = h('div', { class: 'pd-search-out', 'aria-live': 'polite' });
  let timer = null;
  let seq = 0;
  const group = (title, rows) =>
    rows.length
      ? h(
          'section',
          {},
          h('h3', {}, fill('{0} ({1})', title, rows.length)),
          h(
            'ul',
            {},
            rows.map((r) =>
              h('li', {}, h('button', { type: 'button', class: 'pd-hit', onClick: r.open }, h('strong', {}, r.title), h('small', {}, r.sub ?? ''))),
            ),
          ),
        )
      : null;
  const run = async () => {
    const q = input.value.trim();
    const mine = ++seq;
    if (q.length < 2) return out.replaceChildren();
    out.replaceChildren(h('p', { class: 'muted' }, 'Searching...'));
    const ask = (ok, path) =>
      ok
        ? api('GET', path)
            .then((r) => r.items ?? r.rows ?? [])
            .catch(() => [])
        : Promise.resolve([]);
    const e = encodeURIComponent(q);
    const [cust, stock, bills] = await Promise.all([
      ask(can('customer.view'), `/customers?q=${e}&limit=6`),
      ask(can('inventory.view'), `/inventory/stock?q=${e}&limit=8`),
      ask(can('sales.view'), `/sales/invoices?q=${e}&limit=6`),
    ]);
    if (mine !== seq) return; // a newer search is on its way
    const customers = cust.slice(0, 6).map((c) => ({
      title: c.name ?? c.customerName ?? '—',
      sub: [c.village ?? c.villageName, c.mobile].filter(Boolean).join(' · '),
      open: () => (location.hash = `#/customers/${c.id}`),
    }));
    const seen = new Set();
    const products = stock
      .filter((r) => {
        const k = `${r.skuName ?? r.name}|${r.batchNo ?? ''}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .slice(0, 8)
      .map((r) => ({
        title: r.skuName ?? r.name ?? '—',
        sub: r.batchNo ? fill('Batch {0}', r.batchNo) : (r.skuCode ?? ''),
        open: () => sendHandoff({ route: 'inventory', tab: 'stock', q: r.batchNo || r.skuName || r.name }),
      }));
    const invoices = bills.slice(0, 6).map((r) => ({
      title: r.number,
      sub: [r.customerName ?? 'Walk-in', r.invoiceDate, inr(r.total)].join(' · '),
      open: () => sendHandoff({ route: 'sales', tab: 'invoices', q: r.number, openNumber: r.number }),
    }));
    const blocks = [group('Customers', customers), group('Products and batches', products), group('Bills', invoices)].filter(Boolean);
    out.replaceChildren(
      ...(blocks.length ? blocks : [h('p', { class: 'empty' }, fill('Nothing matches “{0}”. Check the spelling or try a shorter word.', q))]),
    );
  };
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(run, 300);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      input.value = '';
      out.replaceChildren();
    }
  });
  return h('section', { class: 'pd-search' }, h('div', { class: 'pd-search-box' }, ico('search'), input), out);
}

export async function homePage(ctx, who = 'there') {
  const can = (p) => p === null || ctx.perms.includes(p);
  const root = h('div', { class: 'pd' });
  let timer = null;
  if (readsFor !== ctx.userSub) reads.clear();
  readsFor = ctx.userSub;

  const paint = (now) => {
    // seven days of sales (and how they were paid), shared by the headline cards, the chart, the goal ring and the insights
    const weekly = (async () => {
      const days = [];
      for (let i = 6; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 864e5);
        days.push({ key: localDay(d), label: d.toLocaleDateString(locales(), { weekday: 'short' }), total: 0, count: 0 });
      }
      const mix = { cash: 0, digital: 0, credit: 0 };
      if (!can('reports.sales')) throw new Error('not allowed'); // no request: the API would refuse it
      const r = await get(`/reports/sales-register?from=${days[0].key}&to=${days[6].key}`);
      for (const row of r.rows ?? []) {
        if (row.status && row.status !== 'FINALIZED') continue;
        const d = days.find((x) => x.key === String(row.date).slice(0, 10));
        if (!d) continue;
        d.total += num(row.total);
        d.count += 1;
        const credit = Math.min(num(row.creditAmount), num(row.total));
        mix.credit += credit;
        mix[DIGITAL.test(String(row.paymentModes ?? '')) ? 'digital' : 'cash'] += num(row.total) - credit;
      }
      days.mix = mix;
      return days;
    })();
    weekly.catch(() => {});
    // sales by hour for today: the hours of every branch the person may see, added together (one call per branch, at most eight)
    const hourly = (async () => {
      if (!can('reports.sales')) throw new Error('not allowed');
      const branches = (await list('/branches')).slice(0, 8);
      const days = await Promise.all(branches.map((b) => get(`/reports/dashboard/branch?branchId=${b.id}`).catch(() => null)));
      const hours = Array.from({ length: 24 }, (_, i) => ({ hour: i, total: 0, bills: 0 }));
      for (const d of days)
        for (const x of d?.salesByHour ?? [])
          if (hours[x.hour]) {
            hours[x.hour].total += num(x.total);
            hours[x.hour].bills += num(x.bills);
          }
      return hours;
    })();
    hourly.catch(() => {});
    // each of these is asked for only when the role may read it; otherwise it is a rejected promise the cards already handle (no request, no 403 in the console)
    const denied = () => Promise.reject(new Error('not allowed'));
    const valuation = can('inventory.value.view') ? get('/inventory/valuation') : denied();
    valuation.catch(() => {});
    const aging = can('reports.receivables') ? get(`/reports/receivables/aging?asOn=${localDay(now)}`) : denied();
    aging.catch(() => {});
    const approvalList = can('purchase.order.approve') ? list('/procurement/purchase-orders/approvals') : denied();
    approvalList.catch(() => {});
    // maker-checker: an order the signed-in person raised waits for someone else, so it is not "waiting for your approval" (the order screen says the same)
    const ownOrder = (p) => Boolean(p.createdBy) && p.createdBy === ctx.userSub;
    const approvals = approvalList.then((items) => items.filter((p) => !ownOrder(p)));
    approvals.catch(() => {});
    const othersToApprove = approvalList.then((items) => items.filter(ownOrder));
    othersToApprove.catch(() => {});
    const expiring = can('inventory.view') ? list('/inventory/batches?expiringWithinDays=60&limit=200') : denied();
    expiring.catch(() => {});
    // one list of open alerts and one of recent bills, each shared by every card that needs it
    const openAlerts = () => get('/alerts?status=OPEN&limit=500');
    const recentBills = () => list('/sales/invoices?limit=100');

    const kpis = [];
    if (can('sales.view')) {
      kpis.push(
        kpi({
          tone: 'green',
          icon: 'rupee',
          label: "Today's sales",
          path: 'sales',
          load: async () => {
            const d = await weekly;
            const t = d[6];
            return {
              value: inrShort(t.total),
              note: sel(t.count, '1 bill today · before returns', fill('{0} bills today · before returns', t.count)),
              series: d.map((x) => x.total),
            };
          },
        }),
        kpi({
          tone: 'blue',
          icon: 'receipt',
          label: 'Last 7 days',
          path: 'sales',
          load: async () => {
            const d = await weekly;
            const total = d.reduce((a, x) => a + x.total, 0);
            const bills = d.reduce((a, x) => a + x.count, 0);
            return { value: inrShort(total), note: `${bills} bills · avg ${inrShort(bills ? total / bills : 0)}` };
          },
        }),
      );
    }
    if (can('inventory.view')) {
      kpis.push(
        kpi({
          tone: 'purple',
          icon: 'package',
          label: 'Stock value',
          path: 'inventory',
          load: async () => {
            const v = await valuation;
            return { value: inrShort(v.totalValue), note: fill('{0} units on hand', num(v.totalQty).toLocaleString('en-IN', { maximumFractionDigits: 0 })) };
          },
        }),
        kpi({
          tone: 'red',
          icon: 'alert',
          label: 'Stock alerts',
          path: 'inventory',
          load: async () => {
            const r = await openAlerts();
            const n = r.total ?? (r.items ?? []).length;
            if (n) return { value: String(n), note: 'Low stock or near expiry' };
            // N4: no open alert yet is not "all clear" while a batch in stock expires within 60 days (Insights and Expiring soon say so on the same page)
            const soon = (await expiring.catch(() => [])).filter((b) => num(b.onHand) > 0).length;
            return { value: '0', note: soon ? sel(soon, '1 batch expires within 60 days', fill('{0} batches expire within 60 days', soon)) : 'All clear' };
          },
        }),
      );
    }
    if (can('sales.view') || can('customer.view')) {
      kpis.push(
        kpi({
          tone: 'orange',
          icon: 'wallet',
          label: 'To collect',
          path: 'collections',
          load: async () => {
            const r = await aging;
            const total = Object.values(r.totals ?? {}).reduce((a, v) => a + num(v), 0);
            // a row with only an advance on account owes nothing: counted by the same rule as "customers owe" on Collections
            const owing = duesModel(r).debtorCount;
            return { value: inrShort(total), note: sel(owing, 'From 1 customer', fill('From {0} customers', owing)) };
          },
        }),
      );
    }
    if (can('purchase.supplier.ledger.view')) {
      kpis.push(
        kpi({
          tone: 'brown',
          icon: 'truck',
          label: 'To pay',
          path: 'purchase',
          load: async () => ({ value: inrShort((await get('/procurement/reports/payables-aging')).total), note: 'Owed to suppliers' }),
        }),
      );
    }

    // ---- widgets, in the order they appear on the page ----
    const W = {};
    if (can('sales.view')) {
      // the week's sales are the "Last 7 days" chart at the top; no second chart of the same days here
      W.mix = widget({
        title: 'How customers paid',
        sub: 'Last 7 days',
        link: 'sales',
        load: async () => (await weekly).mix,
        draw: (m) => {
          const total = m.cash + m.digital + m.credit;
          if (!total) return h('p', { class: 'empty' }, 'No sales to split yet.');
          const rows = [
            { key: 'CASH', label: 'Cash', v: m.cash, cls: 'ok' },
            { key: 'DIGITAL', label: 'UPI / card / bank', v: m.digital, cls: 'info' },
            { key: 'CREDIT', label: 'On credit', v: m.credit, cls: 'warn2' },
          ].map((x) => ({ ...x, pct: Math.round((x.v / total) * 100) }));
          const wrap = h('div', { class: 'pd-mix pd-chart-wrap' });
          const t = hoverTip(wrap);
          const donut = ring(
            rows.map((x) => [x.v / total, x.cls]),
            132,
            16,
            inrShort(total).replace('₹', '₹ '),
          );
          const segs = [...donut.querySelectorAll('.ring-seg')]; // the ring leaves out an empty share, so these line up with the shares that have money
          const live = rows.filter((x) => x.v > 0);
          const lis = rows.map((x) =>
            h('li', {}, h('i', { class: `dot ${x.cls}` }), h('span', {}, x.label), h('b', {}, `${x.pct}%`), h('small', {}, inrShort(x.v))),
          );
          // the slice (and its row in the list) the pointer is on lifts; everything else fades
          const light = (key) => {
            wrap.classList.toggle('dim', key !== null);
            segs.forEach((el, i) => el.classList.toggle('hot', live[i]?.key === key));
            lis.forEach((el, i) => el.classList.toggle('hot', rows[i].key === key));
          };
          const wire = (el, x) =>
            interactive(el, {
              label: `${x.label}: ${inr(x.v)} (${x.pct}%). Open these bills`,
              onPick: () => sendHandoff({ route: 'sales', tab: 'invoices', filters: { paidBy: x.key } }),
              onShow: (e) => {
                light(x.key);
                t.show(x.label, [['Amount', `${inr(x.v)} (${x.pct}%)`]], e, el, 'Click to see these bills');
              },
              onHide: () => {
                light(null);
                t.hide();
              },
            });
          segs.forEach((el, i) => wire(el, live[i]));
          lis.forEach((el, i) => rows[i].v > 0 && wire(el, rows[i]));
          wrap.append(donut, h('ul', {}, lis));
          return wrap;
        },
      });
      W.bills = widget({
        cls: 'span-2',
        title: 'Latest bills',
        link: 'sales',
        load: async () => {
          const bills = (await recentBills()).slice(0, 30);
          const book = await aging.catch(() => null);
          return { bills, due: new Map((book?.rows ?? []).map((r) => [r.customerId, num(r.total)])), known: !!book };
        },
        draw: ({ bills, due, known }) =>
          bills.length
            ? pager(bills, (rows) =>
                h(
                  'table',
                  { class: 'pd-table' },
                  h(
                    'thead',
                    {},
                    h(
                      'tr',
                      {},
                      ['Bill', 'Date', 'Customer', 'Customer dues', 'Paid by', 'Amount'].map((c, i) => h('th', { class: i === 3 || i === 5 ? 'r' : '' }, c)),
                    ),
                  ),
                  h(
                    'tbody',
                    {},
                    rows.map((r) =>
                      h(
                        'tr',
                        {},
                        h(
                          'td',
                          {},
                          h(
                            'a',
                            {
                              href: '#/sales',
                              title: `Open bill ${r.number}`,
                              onClick: (e) => {
                                e.preventDefault();
                                sendHandoff({ route: 'sales', tab: 'invoices', q: r.number, openNumber: r.number });
                              },
                            },
                            r.number,
                          ),
                        ),
                        h('td', {}, fmtDate(r.invoiceDate)),
                        h('td', {}, r.customerName ?? 'Walk-in'),
                        h(
                          'td',
                          { class: 'r' },
                          !r.customerId || !known ? '—' : due.get(r.customerId) ? h('span', { class: 'pd-due' }, inr(due.get(r.customerId))) : inr(0),
                        ),
                        h('td', {}, h('span', { class: 'pd-tag' }, ...(paidWords(r).length ? paidWords(r).flatMap((w, k) => (k ? [' + ', w] : [w])) : ['—']))),
                        h('td', { class: 'r' }, inr(r.total)),
                      ),
                    ),
                  ),
                ),
              )
            : h('p', { class: 'empty' }, 'No bills yet. Open the billing counter to make the first one.'),
      });
      W.dues = widget({
        title: 'Customer dues',
        sub: 'By how long they are overdue',
        link: 'collections',
        load: async () => (await aging).totals ?? {},
        draw: (totals) => {
          const sum = Object.values(totals).reduce((a, v) => a + num(v), 0);
          if (!sum) return h('p', { class: 'empty' }, 'Nothing is outstanding. Every customer is paid up.');
          return h('div', { class: 'pd-aging' }, dueChart(totals));
        },
      });
      // who owes the most is the "To collect" card at the top; no second list of the same customers here
    }
    if (can('inventory.view')) {
      W.expiring = widget({
        title: 'Expiring soon',
        sub: 'Batches that expire within 60 days',
        link: 'inventory',
        load: async () => [...(await expiring)].filter((b) => num(b.onHand) > 0).sort((a, b) => num(a.daysToExpiry) - num(b.daysToExpiry)),
        draw: (rows) => {
          if (!rows.length) return h('p', { class: 'empty' }, 'Nothing expires in the next 60 days.');
          const wrap = h('div', { class: 'pd-chart-wrap' });
          const t = hoverTip(wrap);
          wrap.append(
            pager(rows, (page) =>
              h(
                'ul',
                { class: 'pd-expiry' },
                page.map((b) => {
                  const qty = num(b.onHand).toLocaleString('en-IN', { maximumFractionDigits: 0 });
                  const li = h(
                    'li',
                    {},
                    h('div', {}, h('strong', {}, b.skuName), h('small', {}, fill('Batch {0} · {1} in stock', b.batchNo, qty))),
                    h('span', { class: `pd-days ${num(b.daysToExpiry) <= 15 ? 'hot' : num(b.daysToExpiry) <= 30 ? 'warm' : ''}` }, `${b.daysToExpiry}d`),
                  );
                  return interactive(li, {
                    label: `${b.skuName}, batch ${b.batchNo}, expires in ${b.daysToExpiry} days. Open this stock`,
                    onPick: () => sendHandoff({ route: 'inventory', tab: 'stock', q: b.batchNo || b.skuName }),
                    onShow: (e) =>
                      t.show(
                        b.skuName,
                        [
                          ['Batch', String(b.batchNo ?? '—')],
                          ['In stock', qty],
                          ['Expires in', `${b.daysToExpiry} days`],
                        ],
                        e,
                        li,
                        'Click to open this batch in Stock',
                      ),
                    onHide: t.hide,
                  });
                }),
              ),
            ),
          );
          return wrap;
        },
      });
      W.stock = widget({
        cls: 'span-2 fit',
        title: 'Biggest stock lines',
        sub: 'By value on hand',
        link: 'inventory',
        load: async () => {
          const v = await valuation;
          const by = new Map();
          for (const r of v.rows ?? []) {
            const x = by.get(r.skuName) ?? { name: r.skuName, code: r.skuCode, total: 0, qty: 0 };
            x.total += num(r.value);
            x.qty += num(r.qty);
            by.set(r.skuName, x);
          }
          return [...by.values()].sort((a, b) => b.total - a.total).slice(0, 5);
        },
        draw: (rows) =>
          rows.length
            ? rankList(
                rows.map((r) => ({ ...r, shown: inrShort(r.total) })),
                {
                  label: (r) => `${r.name}: ${inr(r.total)} of stock. Open this product in Stock`,
                  tip: (r) => [
                    r.name,
                    [
                      ['On hand', r.qty.toLocaleString('en-IN', { maximumFractionDigits: 2 })],
                      ['Stock value', inr(r.total)],
                    ],
                    'Click to open this product in Stock',
                  ],
                  pick: (r) => sendHandoff({ route: 'inventory', tab: 'stock', q: r.code || r.name }),
                },
              )
            : h('p', { class: 'empty' }, 'No stock on hand yet.'),
      });
    }

    // plain-language insights, worked out from the same numbers
    const insights = [];
    if (can('sales.view'))
      insights.push(async () => {
        const d = await weekly;
        const total = d.reduce((a, x) => a + x.total, 0);
        if (!total) return null;
        const best = [...d].sort((a, b) => b.total - a.total)[0];
        const out = [
          {
            icon: 'rupee',
            tone: 'green',
            text: fill(
              sel(best.count, 'Best day this week was {0}: {1} from 1 bill.', 'Best day this week was {0}: {1} from {2} bills.'),
              best.label,
              inr(best.total),
              best.count,
            ),
          },
        ];
        const creditShare = Math.round((d.mix.credit / total) * 100);
        if (creditShare >= 1)
          out.push({
            icon: 'wallet',
            tone: creditShare > 40 ? 'red' : 'orange',
            text: `${creditShare}% of this week's sales (${inr(d.mix.credit)}) went on credit${creditShare > 40 ? ' — follow up on dues' : ''}.`,
          });
        const today = d[6];
        const others = d.slice(0, 6).filter((x) => x.count);
        if (today.count && others.length) {
          const avgToday = today.total / today.count;
          const avgWeek = others.reduce((a, x) => a + x.total, 0) / others.reduce((a, x) => a + x.count, 0);
          const diff = Math.round((avgToday / avgWeek - 1) * 100);
          if (Math.abs(diff) >= 5)
            out.push({
              icon: 'receipt',
              tone: diff > 0 ? 'green' : 'orange',
              text: `Today's average bill is ${inr(avgToday)}, ${Math.abs(diff)}% ${diff > 0 ? 'above' : 'below'} the rest of the week.`,
            });
        }
        return out;
      });
    if (can('inventory.view'))
      insights.push(async () => {
        const rows = (await expiring).filter((b) => num(b.onHand) > 0);
        if (!rows.length) return [{ icon: 'package', tone: 'green', text: 'No stock expires in the next 60 days.' }];
        const risk = rows.reduce((a, b) => a + num(b.valueAtRisk), 0);
        // a role without the stock-value permission gets no value; say how many units are in those batches instead of a misleading zero
        if (!risk) {
          const units = rows.reduce((a, b) => a + num(b.onHand), 0).toLocaleString('en-IN', { maximumFractionDigits: 0 });
          return [
            {
              icon: 'alert',
              tone: 'red',
              text: fill(
                sel(
                  rows.length,
                  '1 batch expires within 60 days, {1} units still in stock. Sell or return it first.',
                  '{0} batches expire within 60 days, {1} units still in stock. Sell or return them first.',
                ),
                rows.length,
                units,
              ),
            },
          ];
        }
        return [
          {
            icon: 'alert',
            tone: 'red',
            text: fill(
              sel(
                rows.length,
                '1 batch expires within 60 days, {1} of stock at risk. Sell or return it first.',
                '{0} batches expire within 60 days, {1} of stock at risk. Sell or return them first.',
              ),
              rows.length,
              inr(risk),
            ),
          },
        ];
      });
    if (can('purchase.order.approve'))
      insights.push(async () => {
        const n = (await approvals).length;
        const mine = (await othersToApprove).length;
        const out = [];
        if (n)
          out.push({
            icon: 'file',
            tone: 'purple',
            text: fill(sel(n, '1 purchase order is waiting for your approval.', '{0} purchase orders are waiting for your approval.'), n),
          });
        if (mine)
          out.push({
            icon: 'file',
            tone: 'orange',
            text: fill(
              sel(mine, '1 purchase order you raised is waiting for another approver.', '{0} purchase orders you raised are waiting for another approver.'),
              mine,
            ),
          });
        return out.length ? out : null;
      });
    if (insights.length)
      W.insights = widget({
        title: 'Insights',
        sub: 'What the numbers are saying',
        load: async () => (await Promise.all(insights.map((f) => f().catch(() => null)))).flat().filter(Boolean),
        draw: (rows) =>
          rows.length
            ? h(
                'ul',
                { class: 'pd-insights' },
                rows.map((r) => h('li', {}, h('span', { class: `pd-chip ${r.tone}` }, ico(r.icon)), h('p', {}, r.text))),
              )
            : h('p', { class: 'empty' }, 'Nothing unusual. Business as usual.'),
      });

    const attention = [];
    if (can('purchase.order.approve'))
      attention.push({ icon: 'file', tone: 'purple', label: 'Purchase orders to approve', path: 'purchase', load: async () => (await approvals).length });
    if (can('customer.view'))
      attention.push({
        icon: 'message',
        tone: 'orange',
        label: 'Open customer complaints',
        path: 'complaints',
        load: async () => (await list('/complaints?status=OPEN&limit=200')).length,
      });
    if (can('inventory.view'))
      attention.push({
        icon: 'alert',
        tone: 'red',
        label: 'Stock alerts to review',
        path: 'inventory',
        load: async () => (await openAlerts()).total ?? 0,
      });
    if (can('sales.view'))
      attention.push({
        icon: 'wallet',
        tone: 'blue',
        label: 'Recent bills sold on credit',
        path: 'sales',
        load: async () => (await recentBills()).filter((i) => num(i.creditAmount) > 0).length,
      });
    if (attention.length)
      W.attention = widget({
        title: 'Needs your attention',
        sub: 'Quick wins for today',
        load: () => Promise.all(attention.map(async (a) => ({ ...a, n: await a.load().catch(() => null) }))),
        draw: (rows) =>
          h(
            'ul',
            { class: 'pd-todo' },
            rows.map((r) =>
              h(
                'li',
                {},
                h(
                  'a',
                  { href: `#/${r.path}`, class: r.n ? '' : 'done' },
                  h('span', { class: `pd-chip ${r.tone}` }, ico(r.icon)),
                  h('span', { class: 'lbl' }, r.label),
                  h('b', {}, r.n === null ? '—' : r.n),
                ),
              ),
            ),
          ),
      });

    // UC-257: the weather of each branch with a location, with where the forecast comes from and when it was fetched. No location or no provider: the card is not shown.
    if (can('ai.assistant.use'))
      W.weather = widget({
        title: 'Weather',
        sub: 'Forecast for the next 24 hours',
        link: 'ai',
        load: async () => {
          const r = await get('/ai/weather/overview');
          if (!r.items.length) throw new Error('no weather location');
          return r.items;
        },
        draw: (items) =>
          h(
            'div',
            { class: 'pd-weather' },
            ...items.map((v) => {
              const e = v.evaluation;
              const when = v.fetchedAt
                ? new Date(v.fetchedAt).toLocaleString(locales(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
                : null;
              return h(
                'div',
                { class: 'pd-wx' },
                h('strong', {}, v.location.name),
                e?.summary
                  ? h(
                      'span',
                      { class: 'pd-wx-sum' },
                      `Rain ${e.summary.rainMm} mm · ${e.summary.minTempC}–${e.summary.maxTempC} °C · wind up to ${e.summary.maxWindKmh} km/h`,
                    )
                  : h('span', { class: 'muted' }, v.unavailable ?? 'No forecast'),
                ...(e?.alerts ?? []).map((a) =>
                  h('span', { class: `badge ${a.severity === 'HIGH' ? 'bad' : a.severity === 'MEDIUM' ? 'warn' : 'off'}`, title: a.detail }, a.title),
                ),
                v.source ? h('small', { class: 'muted' }, `Source: ${v.source}${when ? ` · fetched ${when}` : ''}${v.stale ? ' · out of date' : ''}`) : null,
              );
            }),
          ),
      });

    // ---- four analytics charts under the headline numbers ----
    const C = [];
    if (can('sales.view') && can('reports.sales')) {
      C.push(
        widget({
          cls: 'pd-chartcard',
          title: "Today's sales by hour",
          sub: 'Every branch you may see',
          link: 'sales',
          load: () => hourly,
          draw: (hours) => (hours.some((x) => x.total > 0) ? hourChart(hours) : h('p', { class: 'empty' }, 'No sales data available for today yet.')),
        }),
        widget({
          cls: 'pd-chartcard',
          title: 'Last 7 days',
          sub: 'Daily sales, today included',
          link: 'sales',
          load: () => weekly,
          draw: (days) => (days.some((d) => d.total > 0) ? lineChart(days) : h('p', { class: 'empty' }, 'No sales data available for the last 7 days.')),
        }),
      );
    }
    if (can('inventory.view')) {
      C.push(
        widget({
          cls: 'pd-chartcard',
          title: 'Stock alerts',
          sub: 'Open alerts by kind',
          link: 'inventory',
          load: async () => ({
            items: (await openAlerts()).items ?? [],
            soon: (await expiring.catch(() => [])).filter((b) => num(b.onHand) > 0).length,
          }),
          draw: ({ items, soon }) => {
            const out = items.filter((a) => a.type === 'LOW_STOCK' && num(a.qty) <= 0).length;
            const low = items.filter((a) => a.type === 'LOW_STOCK' && num(a.qty) > 0).length;
            const near = items.filter((a) => a.type === 'NEAR_EXPIRY').length;
            if (!out && !low && !near)
              return h(
                'p',
                { class: 'empty' },
                soon
                  ? sel(
                      soon,
                      'No open stock alerts, but 1 batch expires within 60 days. See Expiring soon.',
                      fill('No open stock alerts, but {0} batches expire within 60 days. See Expiring soon.', soon),
                    )
                  : 'No stock alerts. All clear.',
              );
            const rows = [
              { name: 'Out of stock', total: out, shown: String(out), tone: 'tone-red', hint: 'Nothing left to sell' },
              { name: 'Low stock', total: low, shown: String(low), tone: 'tone-orange', hint: 'At or below the reorder level' },
              { name: 'Near expiry', total: near, shown: String(near), tone: 'tone-purple', hint: 'Expires soon' },
            ];
            return rankList(rows, {
              label: (r) => `${r.name}: ${r.total} products. Open Stock`,
              tip: (r) => [
                r.name,
                [
                  ['Products', String(r.total)],
                  ['Meaning', r.hint],
                ],
                'Click to open Stock',
              ],
              pick: () => (location.hash = '#/inventory'),
            });
          },
        }),
      );
    }
    if (can('sales.view') || can('customer.view')) {
      C.push(
        widget({
          cls: 'pd-chartcard',
          title: 'To collect',
          sub: 'Customers who owe the most',
          link: 'collections',
          load: async () =>
            [...((await aging).rows ?? [])]
              .map((r) => ({ id: r.customerId, name: r.customerName, total: num(r.total), late: num(r.total) - num(r.buckets?.NOT_DUE) }))
              .filter((r) => r.total > 0)
              .sort((a, b) => b.total - a.total)
              .slice(0, 8),
          draw: (rows) => {
            if (!rows.length) return h('p', { class: 'empty' }, 'No one owes you anything right now.');
            return rankList(
              rows.map((r) => ({ ...r, shown: inr(r.total), note: r.late > 0 ? `${inr(r.late)} overdue` : null })), // overdue is said in the note; the colour shows the place
              {
                warm: true,
                label: (r) => `${r.name}: ${inr(r.total)} due${r.late > 0 ? `, ${inr(r.late)} overdue` : ''}. Open this customer`,
                tip: (r) => [
                  r.name,
                  [['Outstanding', inr(r.total)], r.late > 0 ? ['Overdue', inr(r.late)] : ['Status', 'Not yet due']],
                  'Click to open the customer',
                ],
                pick: (r) => r.id && (location.hash = `#/customers/${r.id}`),
              },
            );
          },
        }),
      );
    }

    // two columns that stack their own cards: no gap under a short card next to a tall one
    const wide = [[W.bills, W.dues, W.stock].filter(Boolean), [W.mix, W.attention, W.insights, W.expiring, W.weather].filter(Boolean)];
    const actions = ACTIONS.filter((a) => can(a.need)).map((a) =>
      h(
        'a',
        {
          class: 'pd-action',
          href: `#/${a.path}`,
          // opens in the side window; a modified click (new tab) or a screen the window cannot open falls back to the normal link
          onClick: (e) => {
            if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
            if (ctx.openRoute?.(a.path, { onClose: redrawIfSaved, intent: a.intent })) e.preventDefault();
          },
        },
        h('span', { class: 'pd-chip green' }, ico(a.icon)),
        h('div', {}, h('strong', {}, a.title), h('small', {}, a.text)),
      ),
    );
    return { kpis, charts: C, wide, actions, weekly };
  };

  /** Today's sales against a goal the owner sets (kept on this device). */
  const goalCard = (weekly) => {
    const box = h('div', { class: 'pd-goal' });
    const edit = () => {
      const input = h('input', { type: 'number', min: 1000, max: 100000000, step: 500, value: readGoal(), 'aria-label': 'Daily sales goal in rupees' });
      const save = () => {
        const v = Math.round(num(input.value));
        if (v >= 1000 && v <= 100000000) saveGoal(v);
        else if (input.value.trim() !== '') toast('The goal must be between ₹1,000 and ₹10,00,00,000. The earlier goal is kept.', 'err');
        render();
      };
      input.addEventListener('keydown', (e) => (e.key === 'Enter' ? save() : e.key === 'Escape' && render()));
      input.addEventListener('blur', save);
      label.replaceChildren(h('span', {}, 'Goal ₹'), input);
      input.focus();
    };
    const label = h('div', { class: 'pd-goal-label' });
    const ringHost = h('div', { class: 'pd-goal-ring' });
    const render = () => {
      const goal = readGoal();
      weekly
        .then((d) => {
          const today = d[6].total;
          const pct = today / goal;
          ringHost.replaceChildren(ring([[Math.min(pct, 1), 'goal']], 92, 10, `${Math.round(pct * 100)}%`));
          label.replaceChildren(
            h('strong', {}, `${inrShort(today)} of ${inrShort(goal)}`),
            h('small', {}, pct >= 1 ? 'Goal reached today — well done!' : `${inrShort(goal - today)} to go`),
            h('button', { type: 'button', class: 'pd-goal-edit', onClick: edit }, 'Change goal'),
          );
        })
        .catch(() => box.remove());
    };
    box.append(ringHost, label);
    render();
    return box;
  };

  // A new franchise cannot bill or buy until its GST state is set; say so here, plainly, instead of letting the first bill fail.
  const setupHost = h('div');
  const checkSetup = async () => {
    // only a person who may change the company profile is told to set it up (and only they may read it)
    if (!can('org.config.view') || !can('org.company.manage')) return;
    const company = await get('/settings/company').catch(() => null);
    const branches = await get('/branches').catch(() => null);
    const todo = [];
    if (!company?.stateCode && !(branches?.items ?? []).some((b) => b.stateCode))
      todo.push('Set the GST state of your company (Settings > Company), or of each branch (Settings > Branches).');
    if (!todo.length) return setupHost.replaceChildren();
    setupHost.replaceChildren(
      h(
        'div',
        { class: 'card setup-banner', role: 'status' },
        h('strong', {}, 'Finish setting up before you start billing'),
        h('ul', {}, ...todo.map((t) => h('li', {}, t))),
        h('a', { class: 'btn small', href: '#/settings' }, 'Open Settings'),
      ),
    );
  };

  let drawnAt = dataVersion();
  const reload = () => {
    reads.clear();
    draw();
  };
  // something was saved in the side window (a bill, a customer ...): the figures behind it are old now
  const redrawIfSaved = () => {
    if (root.isConnected && dataVersion() !== drawnAt) draw();
  };

  const draw = () => {
    const now = new Date();
    drawnAt = dataVersion();
    // answers kept from a moment ago keep their own time: the line says when the figures were read, not when they were painted
    const readAt = new Date(reads.oldest() ?? now);
    const { kpis, charts, wide, actions, weekly } = paint(now);
    const stamp = h('span', { class: 'pd-updated' }, fill('Updated {0}', readAt.toLocaleTimeString(locales(), { hour: '2-digit', minute: '2-digit' })));
    const banner = h(
      'div',
      { class: 'pd-hero' },
      h(
        'div',
        { class: 'pd-hero-main' },
        h('span', { class: 'pd-eyebrow' }, now.toLocaleDateString(locales(), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })),
        h('h1', {}, greetingFor(who)),
        h('p', {}, 'Here is how the shop is doing. Everything below is live from your own data.'),
        h(
          'div',
          { class: 'pd-hero-tools' },
          h('button', { type: 'button', class: 'pd-refresh', 'aria-label': 'Refresh the dashboard', onClick: reload }, ico('refresh'), 'Refresh'),
          stamp,
        ),
      ),
      can('sales.view') ? goalCard(weekly) : null,
    );
    const collapsed = readSide();
    const side = actions.length
      ? h(
          'aside',
          { class: `pd-side${collapsed ? ' collapsed' : ''}`, 'aria-label': 'Quick actions' },
          h(
            'div',
            { class: 'pd-side-head' },
            h('h2', { class: 'pd-h' }, 'Quick actions'),
            h(
              'button',
              {
                type: 'button',
                class: 'btn small pd-side-toggle',
                'aria-expanded': String(!collapsed),
                'aria-label': collapsed ? 'Show quick actions' : 'Hide quick actions',
                onClick: () => (saveSide(!collapsed), draw()),
              },
              collapsed ? '\u203A' : '\u2039', // the panel is on the left: it folds towards the left edge
            ),
          ),
          collapsed ? null : h('div', { class: 'pd-actions' }, actions),
        )
      : null;
    root.replaceChildren(
      searchWindow(can),
      h(
        'div',
        { class: `pd-layout${side ? '' : ' no-side'}${collapsed ? ' side-collapsed' : ''}` },
        side,
        h(
          'div',
          { class: 'pd-main' },
          banner,
          setupHost,
          kpis.length ? h('div', { class: 'pd-kpis' }, kpis) : null,
          charts.length ? h('div', { class: 'pd-charts' }, charts) : null,
          wide.some((c) => c.length)
            ? h(
                'div',
                { class: 'pd-grid pd-home-cols' },
                wide.filter((c) => c.length).map((c) => h('div', { class: 'pd-stackcol' }, c)),
              )
            : null,
        ),
      ),
    );
  };

  draw();
  checkSetup().catch(() => {});
  ctx.mount(root);
  // keep the numbers fresh while the dashboard is open; the timer stops by itself once another screen replaces this one
  timer = setInterval(() => (root.isConnected ? reload() : clearInterval(timer)), 120_000);
}
