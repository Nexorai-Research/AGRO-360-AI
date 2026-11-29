// Staff & payroll graphs: grouped bars whose series can be switched off and on. The bars, tooltips and keyboard focus come from report-charts.js; the figures are the rows the screen already has.
import { h } from '../ui.js';
import { barsChart } from './report-charts.js';

/**
 * @param {{ title: string, help?: string, series: { key: string, label: string }[], rows: { label: string, values: object, lines?: string[] }[], format: (v: number) => string, empty?: string[] }} o
 */
export function toggleGraph({ title, help, series, rows, format, empty }) {
  const off = new Set();
  const host = h('div');
  const draw = () => {
    const picked = series.filter((s) => !off.has(s.key));
    // a series that is zero for everyone adds only stray "0" labels, so it is left out (AUX-203)
    const busy = picked.filter((s) => rows.some((r) => Number(r.values?.[s.key]) !== 0));
    const shown = busy.length ? busy : picked;
    host.replaceChildren(
      shown.length
        ? barsChart({ rows, series: shown, mode: 'group', title, format, empty, max: 30 })
        : h('p', { class: 'muted' }, 'Every series is switched off. Press one above to show it.'),
    );
  };
  const buttons = series.map((s) => {
    const button = h('button', { type: 'button', class: 'btn small', 'aria-pressed': 'true' }, s.label);
    button.addEventListener('click', () => {
      if (off.has(s.key)) off.delete(s.key);
      else off.add(s.key);
      button.setAttribute('aria-pressed', String(!off.has(s.key)));
      draw();
    });
    return button;
  });
  draw();
  return h(
    'section',
    { class: 'drill-card report-graph' },
    h('h3', {}, title),
    help ? h('p', { class: 'muted' }, help) : null,
    h('div', { class: 'graph-views', role: 'group', 'aria-label': `${title}: series to show` }, ...buttons),
    host,
  );
}
