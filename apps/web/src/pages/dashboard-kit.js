// The pieces every area dashboard is built from (Collections, Inventory, Purchases, Sales, Staff): headline tiles, cards, ranked bars and the to-do list.
// They draw with the Home dashboard's styles; a tile or row that leads somewhere is a button, because it switches a tab on the same screen.
import { h, money, onPlatform } from '../ui.js';
import { ico } from '../icons.js';
import { rankList } from './home.js';

export const rs = (v) => `₹${money(v)}`;

export function tile({ tone, icon, label, value, note, open }) {
  // the figure's length goes to the stylesheet, which sets a long amount smaller so that it stays inside its card
  const body = h('span', { class: 'pd-kpi-body fit' }, h('span', { class: 'pd-kpi-label' }, label), h('strong', {}, value), h('small', {}, note));
  body.style.setProperty('--figure-chars', String(String(value).length));
  return h(
    open ? 'button' : 'div',
    { class: `pd-kpi ${tone}`, ...(open ? { type: 'button', onClick: open } : {}) },
    h('span', { class: 'pd-kpi-ico', 'aria-hidden': 'true' }, ico(icon)),
    body,
  );
}

export function card(title, sub, body, { open, openLabel = 'View all ›' } = {}) {
  return h(
    'section',
    { class: 'pd-card' },
    h(
      'header',
      {},
      h('div', {}, h('h2', {}, title), sub ? h('small', {}, sub) : null),
      open ? h('button', { type: 'button', class: 'pd-more', onClick: open }, openLabel) : null,
    ),
    body,
  );
}

export const nothing = (text) => h('p', { class: 'muted' }, text);

/** Ranked bars. rows: { name, shown, total, details?: [label, value][], note?, tone?, open? }. An empty list says `empty`. */
export function bars(rows, { empty, open, warm = false, rank = true }) {
  if (!rows.some((r) => r.total > 0)) return nothing(empty);
  return rankList(rows, {
    warm,
    rank,
    tip: (r) => [r.name, r.details ?? [[onPlatform() ? 'Count' : 'Value', r.shown]], r.open || open ? 'Click to open' : ''],
    pick: (r) => (r.open ?? open)?.(),
    label: (r) => `${r.name}: ${r.shown}`,
  });
}

/** A part that could not be read says so; the rest of the dashboard still shows. `null` = the person may not read it, so it is not asked for. */
export const attempt = (allowed, load) =>
  allowed
    ? load().then(
        (data) => ({ data }),
        (error) => ({ error }),
      )
    : Promise.resolve(null);

export const failed = (part) => nothing(`Could not load: ${part.error.message}`);

/** To-do rows with a count each. A count of 0 shows green; a count that could not be read shows "?". */
export function todo(items) {
  return h(
    'ul',
    { class: 'pd-todo' },
    items.map(({ icon, tone, label, count, open }) =>
      h(
        'li',
        {},
        h(
          'button',
          { type: 'button', class: count === 0 ? 'done' : '', onClick: open },
          h('span', { class: `pd-chip ${tone}`, 'aria-hidden': 'true' }, ico(icon)),
          h('span', { class: 'lbl' }, label),
          h('b', {}, String(count ?? '?')),
        ),
      ),
    ),
  );
}

/** Four tiles over two columns of cards. Empty places (a card the role may not see) are left out. */
export function dashboard(tiles, left, right) {
  return h(
    'div',
    { class: 'pd' },
    h('div', { class: 'pd-kpis pd-four' }, tiles.filter(Boolean)),
    h(
      'div',
      { class: 'pd-grid pd-halves' },
      h('div', { class: 'pd-stackcol' }, left.filter(Boolean)),
      h('div', { class: 'pd-stackcol' }, right.filter(Boolean)),
    ),
  );
}
