// Reports & analytics: horizontal bar charts with one or several series (side by side, or stacked), a legend, a hover / keyboard tooltip with the exact figures, and an optional click that the screen
// uses to highlight the matching table row. Drawn with HTML and CSS classes only (the page runs under a strict style policy: widths are set through the style property, never inline markup).
// The figures come from the rows the caller passes in, so a chart always shows what the table below it shows; with nothing to draw it says so (no sample data).
import { h } from '../ui.js';
import { emptyState } from './report-kit.js';

const COLOURS = 6; // classes rc-s0 ... rc-s5; more series than that share the last colour

/**
 * @param {{ rows: { label: string, values: Record<string, number|string|null>, lines?: string[], pick?: unknown }[],
 *   series: { key: string, label: string, tone?: string }[], mode?: 'single' | 'group' | 'stack', title: string, format?: (v: number) => string,
 *   onPick?: (row: object) => void, empty?: [string, string, string], max?: number }} o
 * single: one bar per row (the first series); group: one thin bar per series in each row; stack: the series add up in one bar.
 */
export function barsChart({ rows, series, mode = 'single', title, format = (v) => String(v), onPick, empty, max = 12 }) {
  const shown = (rows ?? []).slice(0, max);
  const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? 0 : Number(v));
  const total = (r) =>
    mode === 'stack' ? series.reduce((s, x) => s + Math.max(0, num(r.values[x.key])), 0) : Math.max(...series.map((x) => Math.abs(num(r.values[x.key]))), 0);
  const top = Math.max(...shown.map(total), 0);
  if (!shown.length || top === 0)
    return emptyState(
      'activity',
      empty?.[0] ?? 'Nothing to chart',
      empty?.[1] ?? 'There are no figures for the choices made above.',
      empty?.[2] ?? 'Change the filters, or come back once there is activity.',
    );
  const wrap = h('div', { class: 'rc obs-hover-wrap', role: 'group', 'aria-label': title });
  const tip = h('div', { class: 'rc-tip', role: 'status', hidden: true });
  const place = (e, target) => {
    const box = wrap.getBoundingClientRect();
    const t = target.getBoundingClientRect();
    const x = e?.clientX ?? t.left + t.width / 2;
    const y = e?.clientY ?? t.top;
    tip.style.left = `${Math.max(4, Math.min(box.width - tip.offsetWidth - 4, x - box.left - tip.offsetWidth / 2))}px`;
    tip.style.top = `${Math.max(0, y - box.top - tip.offsetHeight - 12)}px`;
  };
  const showTip = (r, e, el) => {
    tip.replaceChildren(h('strong', {}, r.label), ...(r.lines ?? []).map((l) => h('span', {}, l)));
    tip.hidden = false;
    place(e, el);
  };
  const legend =
    series.length > 1
      ? h(
          'ul',
          { class: 'rc-legend' },
          series.map((s, i) => h('li', {}, h('span', { class: `rc-sw rc-s${Math.min(i, COLOURS - 1)}`, 'aria-hidden': 'true' }, ''), s.label)),
        )
      : null;
  const picked = { el: null };
  const list = h(
    'div',
    { class: 'rc-rows' },
    shown.map((r) => {
      const label = h('span', { class: 'rc-label', title: r.label }, r.label);
      const bars = series
        .map((s, i) => ({ s, i, v: num(r.values[s.key]) }))
        .filter((x) => mode !== 'single' || x.i === 0)
        .map(({ s, i, v }) => {
          const seg = h('span', { class: `rc-seg rc-s${Math.min(i, COLOURS - 1)}${v < 0 ? ' neg' : ''}`, title: null });
          seg.style.width = `${Math.max(v === 0 ? 0 : 1.5, (Math.abs(v) / top) * 100)}%`;
          return { s, v, seg };
        });
      const track =
        mode === 'group'
          ? h('div', { class: 'rc-track group' }, ...bars.map((b) => h('div', { class: 'rc-line' }, b.seg)))
          : h('div', { class: 'rc-track' }, ...bars.map((b) => b.seg));
      const valueText = mode === 'single' ? format(bars[0].v) : mode === 'stack' ? format(total(r)) : bars.map((b) => format(b.v)).join(' · ');
      const row = h(
        'div',
        {
          class: `rc-row${onPick ? ' clickable' : ''}`,
          tabindex: 0,
          role: onPick ? 'button' : 'img',
          'aria-label': `${r.label}: ${(r.lines ?? [valueText]).join(', ')}`,
        },
        label,
        track,
        h('span', { class: 'rc-val num' }, valueText),
      );
      row.addEventListener('pointermove', (e) => showTip(r, e, row));
      row.addEventListener('pointerleave', () => (tip.hidden = true));
      row.addEventListener('focus', () => showTip(r, null, row));
      row.addEventListener('blur', () => (tip.hidden = true));
      if (onPick) {
        const pick = () => {
          picked.el?.classList.remove('picked');
          picked.el = row;
          row.classList.add('picked');
          onPick(r);
        };
        row.addEventListener('click', pick);
        row.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), pick()));
      }
      return row;
    }),
  );
  wrap.append(...[legend, list, tip].filter(Boolean)); // a missing legend must not print as the word "null"
  return wrap;
}

/** Highlights (and scrolls to) the first table row whose text contains `text`; clears the earlier highlight. Used when a bar is clicked. */
export function highlightRow(container, text) {
  container.querySelectorAll('tr.row-hl').forEach((tr) => tr.classList.remove('row-hl'));
  const want = String(text).trim().toLowerCase();
  const tr = [...container.querySelectorAll('tbody tr')].find((x) => x.textContent.toLowerCase().includes(want));
  if (tr) {
    tr.classList.add('row-hl');
    tr.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  return !!tr;
}
