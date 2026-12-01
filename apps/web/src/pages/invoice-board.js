// The board view of Sales > Invoices: five cards, one filter bar and a roomy table. The plain list stays as the other choice.
import { api, qs } from '../api.js';
import { downloadBlob, fmtDate, h, toCsv, toast } from '../ui.js';
import { ico } from '../icons.js';
import { rs, tile } from './dashboard-kit.js';
import { change, figures, initials, matching, modeLabel, monthWindows, ordered, pageNumbers, paidWords, payState } from '../invoice-board-model.js';

const PAY = { PAID: ['Paid', 'ok'], PART: ['Part credit', 'warn'], CREDIT: ['On credit', 'warn'] };
const STATUS = { FINALIZED: ['Finalized', 'ok'], CANCELLED: ['Cancelled', 'bad'], DRAFT: ['Draft', 'off'] };
const pill = ([text, kind]) => h('span', { class: `badge ${kind}` }, text);
const CAP = 5000;

/** Every invoice of a period, in pages of 500 up to CAP. */
async function fetchAll(range) {
  const items = [];
  for (let offset = 0; offset < CAP; offset += 500) {
    const r = await api('GET', `/sales/invoices${qs({ ...range, limit: 500, offset })}`);
    items.push(...r.items);
    if (r.items.length < 500) return { items, capped: false };
  }
  return { items, capped: true };
}

/**
 * `menu(invoice)` gives the buttons of a row's menu, `view(invoice)` opens a bill, `create()` goes to the counter (null when not allowed).
 * `branchName(id)` names the branch.
 */
export async function invoiceBoard({ today, view, menu, create, branchName }) {
  const windows = monthWindows(today);
  const [month, before] = await Promise.all([fetchAll(windows.now), fetchAll(windows.before)]);
  const now = figures(month.items);
  const then = figures(before.items);

  const state = { q: '', status: '', pay: '', mode: '', from: windows.now.from, to: today, key: '', dir: 1, page: 0, size: 10 };
  let loaded = month;
  const cards = h('div', { class: 'pd-kpis ib-cards' });
  const listHost = h('div');

  const trend = (a, b) => {
    const c = change(a, b);
    if (month.capped || before.capped || c === null) return 'This month';
    if (c === 0) return 'Same as last month';
    return `${c > 0 ? '↑' : '↓'} ${Math.abs(c)}% vs last month`;
  };
  // a card shows this month and narrows the list below to what it counts
  const pick = (filters) => async () => {
    Object.assign(state, { status: '', pay: '', mode: '', q: '' }, filters);
    syncInputs();
    await period(windows.now.from, today);
  };
  cards.append(
    tile({ tone: 'blue', icon: 'receipt', label: 'Bills', value: String(now.bills), note: trend(now.bills, then.bills), open: pick({ status: 'FINALIZED' }) }),
    tile({
      tone: 'green',
      icon: 'rupee',
      label: 'Sales amount',
      value: rs(now.amount),
      note: trend(now.amount, then.amount),
      open: pick({ status: 'FINALIZED' }),
    }),
    tile({ tone: 'purple', icon: 'wallet', label: 'Paid at billing', value: String(now.paid), note: trend(now.paid, then.paid), open: pick({ pay: 'PAID' }) }),
    tile({
      tone: 'orange',
      icon: 'history',
      label: 'On credit',
      value: String(now.credit),
      note: trend(now.credit, then.credit),
      open: pick({ pay: 'CREDIT_ANY' }),
    }),
    tile({
      tone: 'red',
      icon: 'ban',
      label: 'Cancelled',
      value: String(now.cancelled),
      note: trend(now.cancelled, then.cancelled),
      open: pick({ status: 'CANCELLED' }),
    }),
  );

  const period = async (from, to) => {
    state.from = from;
    state.to = to;
    state.page = 0;
    syncInputs();
    listHost.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
    try {
      loaded = from === windows.now.from && to === today ? month : await fetchAll({ from, to });
      draw();
    } catch (e) {
      listHost.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
    }
  };

  const rows = () => {
    const f = { q: state.q, status: state.status, mode: state.mode, pay: state.pay === 'CREDIT_ANY' ? '' : state.pay };
    const found = matching(loaded.items, f);
    const narrowed = state.pay === 'CREDIT_ANY' ? found.filter((i) => i.status !== 'CANCELLED' && payState(i) !== 'PAID') : found;
    return ordered(narrowed, state.key, state.dir);
  };

  // ---- filter bar ------------------------------------------------------------------------------------------------------------------------
  const search = h('input', {
    type: 'search',
    placeholder: 'Search by bill number or customer...',
    'aria-label': 'Search by bill number or customer',
    maxlength: 80,
    onInput: (e) => ((state.q = e.target.value), (state.page = 0), draw()),
  });
  const choose = (key, options) =>
    h(
      'select',
      { onChange: (e) => ((state[key] = e.target.value), (state.page = 0), draw()) },
      options.map(([value, label]) => h('option', { value }, label)),
    );
  const status = choose('status', [['', 'All status'], ...Object.entries(STATUS).map(([v, [l]]) => [v, l])]);
  const pay = choose('pay', [
    ['', 'All'],
    ['PAID', 'Paid'],
    ['CREDIT_ANY', 'Any credit'],
    ['PART', 'Part credit'],
    ['CREDIT', 'On credit'],
  ]);
  const mode = choose('mode', [['', 'All methods'], ...['CASH', 'UPI_MANUAL', 'CARD_SLIP', 'CREDIT', 'MIXED'].map((m) => [m, modeLabel(m)])]);
  const from = h('input', { type: 'date', max: today, onChange: (e) => e.target.value && period(e.target.value, state.to) });
  const to = h('input', { type: 'date', max: today, onChange: (e) => e.target.value && period(state.from, e.target.value) });
  function syncInputs() {
    search.value = state.q;
    status.value = state.status;
    pay.value = state.pay;
    mode.value = state.mode;
    from.value = state.from;
    to.value = state.to;
  }
  const field = (label, control, cls = '') => h('label', { class: `ib-field ${cls}`.trim() }, h('span', {}, label), control);
  const reset = () => {
    Object.assign(state, { q: '', status: '', pay: '', mode: '', key: '', dir: 1 });
    return period(windows.now.from, today);
  };
  const filters = h(
    'div',
    { class: 'card ib-filters' },
    field('Search', search, 'ib-wide'),
    field('Status', status),
    field('Payment', pay),
    field('Method', mode),
    field('From date', from),
    field('To date', to),
    h('button', { type: 'button', class: 'btn ib-reset', onClick: reset }, ico('refresh'), ' Reset'),
  );

  // ---- table -----------------------------------------------------------------------------------------------------------------------------
  const head = (label, key, cls = '') =>
    h(
      'th',
      { class: cls || null, 'aria-sort': state.key === key ? (state.dir > 0 ? 'ascending' : 'descending') : null },
      key
        ? h(
            'button',
            {
              type: 'button',
              class: 'ib-sort',
              onClick: () => {
                state.dir = state.key === key ? -state.dir : 1;
                state.key = key;
                draw();
              },
            },
            label,
            h('span', { 'aria-hidden': 'true' }, state.key === key ? (state.dir > 0 ? ' ▲' : ' ▼') : ' ↕'),
          )
        : label,
    );
  const run = (button) =>
    h(
      'button',
      {
        type: 'button',
        class: `btn small${button.danger ? ' danger' : ''}`,
        onClick: async () => {
          try {
            await button.run();
          } catch (e) {
            toast(e.message, 'err');
          }
        },
      },
      button.label,
    );
  const line = (i) => {
    const name = i.customerName ?? 'Walk-in';
    const items = menu(i);
    const cell = (label, ...kids) => h('td', { 'data-label': label }, ...kids);
    return h(
      'tr',
      {},
      cell('Bill', h('button', { type: 'button', class: 'ib-number', onClick: () => view(i).catch((e) => toast(e.message, 'err')) }, i.number)),
      cell(
        'Customer',
        h(
          'span',
          { class: 'ib-person' },
          h('span', { class: 'ib-avatar', 'aria-hidden': 'true' }, i.customerName ? initials(name) : ico('user')),
          h('span', {}, h('strong', {}, name), h('small', {}, branchName(i.branchId) ?? '')),
        ),
      ),
      cell('Date', fmtDate(i.invoiceDate)),
      h(
        'td',
        { 'data-label': 'Amount', class: 'num-col' },
        h('strong', {}, rs(i.total)),
        Number(i.creditAmount) ? h('small', { class: 'ib-sub' }, `${rs(i.creditAmount)} credit`) : null,
      ),
      cell(
        'Payment',
        i.status === 'CANCELLED' ? h('span', { class: 'muted' }, '—') : pill(PAY[payState(i)]),
        h('small', { class: 'ib-sub' }, ...paidWords(i).flatMap((w, k) => (k ? [' + ', w] : [w]))),
      ),
      cell('Status', pill(STATUS[i.status] ?? [i.status, 'off'])),
      cell(
        'Actions',
        h(
          'span',
          { class: 'row-actions' },
          h(
            'button',
            {
              type: 'button',
              class: 'btn small icon-btn',
              title: 'View',
              'aria-label': `View ${i.number}`,
              onClick: () => view(i).catch((e) => toast(e.message, 'err')),
            },
            ico('eye'),
          ),
          items.length
            ? h(
                'details',
                { class: 'more-actions' },
                h('summary', { class: 'btn small', 'aria-label': `More actions for ${i.number}` }, '⋮'),
                h('div', { class: 'ra-menu' }, items.map(run)),
              )
            : null,
        ),
      ),
    );
  };

  const exportCsv = () =>
    downloadBlob(
      'invoices.csv',
      new Blob(
        [
          toCsv(
            ['Number', 'Date', 'Customer', 'Branch', 'Total', 'Credit', 'Method', 'Status'],
            rows().map((i) => [
              i.number,
              i.invoiceDate,
              i.customerName ?? 'Walk-in',
              branchName(i.branchId) ?? '',
              i.total,
              i.creditAmount,
              paidWords(i).join(' + '),
              i.status,
            ]),
          ),
        ],
        { type: 'text/csv' },
      ),
    );

  function draw() {
    const all = rows();
    const pages = Math.max(1, Math.ceil(all.length / state.size));
    state.page = Math.max(0, Math.min(state.page, pages - 1));
    const first = state.page * state.size;
    const shown = all.slice(first, first + state.size);
    const go = (n) => ((state.page = n), draw());
    const step = (label, text, n, off) =>
      h('button', { type: 'button', class: 'btn small', 'aria-label': label, disabled: off || null, onClick: () => go(n) }, text);
    listHost.replaceChildren(
      h(
        'section',
        { class: 'card ib-list' },
        h(
          'header',
          {},
          h('h2', {}, 'Invoices'),
          h('button', { type: 'button', class: 'btn small', disabled: all.length ? null : true, onClick: exportCsv }, ico('download'), ' Export'),
        ),
        loaded.capped ? h('p', { class: 'muted' }, `Only the latest ${CAP} bills of this period are listed. Choose a shorter period to see the rest.`) : null,
        shown.length
          ? h(
              'div',
              { class: 'table-wrap' },
              h(
                'table',
                {},
                h(
                  'thead',
                  {},
                  h(
                    'tr',
                    {},
                    head('Bill', 'number'),
                    head('Customer', 'customer'),
                    head('Date', 'date'),
                    head('Amount', 'total', 'num-col'),
                    head('Payment'),
                    head('Status'),
                    head('Actions'),
                  ),
                ),
                h('tbody', {}, shown.map(line)),
              ),
            )
          : h('p', { class: 'empty' }, loaded.items.length ? 'Nothing matches the chosen filters.' : 'No invoices in this period.'),
        h(
          'div',
          { class: 'pager' },
          h(
            'span',
            { class: 'pager-info', 'aria-live': 'polite' },
            all.length ? `Showing ${first + 1} to ${first + shown.length} of ${all.length}` : '0 invoices',
          ),
          h('span', { class: 'pager-gap' }),
          h(
            'span',
            { class: 'ib-pages' },
            step('Previous page', '‹', state.page - 1, state.page === 0),
            pageNumbers(state.page, pages).map((n) =>
              n === null
                ? h('span', { class: 'muted' }, '…')
                : h(
                    'button',
                    {
                      type: 'button',
                      class: `btn small${n === state.page ? ' primary' : ''}`,
                      'aria-current': n === state.page ? 'page' : null,
                      onClick: () => go(n),
                    },
                    String(n + 1),
                  ),
            ),
            step('Next page', '›', state.page + 1, state.page >= pages - 1),
          ),
          h(
            'select',
            { class: 'tool-select', 'aria-label': 'Rows per page', onChange: (e) => ((state.size = Number(e.target.value)), go(0)) },
            [10, 25, 50, 100].map((n) => h('option', { value: n, selected: n === state.size || null }, `${n} / page`)),
          ),
        ),
      ),
    );
  }

  syncInputs();
  draw();
  return h(
    'div',
    { class: 'pd ib' },
    create ? h('div', { class: 'ib-top' }, h('button', { type: 'button', class: 'btn primary', onClick: create }, '+ New bill')) : null,
    cards,
    filters,
    listHost,
  );
}
