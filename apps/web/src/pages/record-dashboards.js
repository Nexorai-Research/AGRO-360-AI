// The dashboard of one supplier, product, employee or warehouse, and the cash dashboard of the tills. Each opens over its screen, so the list stays
// where it was. A card the person's role may not read is left out; one that could not be read says so.
import { api, qs } from '../api.js';
import { h } from '../ui.js';
import { attempt, bars, card, dashboard, failed, rs, tile, todo } from './dashboard-kit.js';
import { cashModel, dayBefore, employeeModel, productModel, supplierModel, warehouseModel } from '../record-models.js';

const DAY_KEY = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const PAGE = 200;
const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A full-screen window with a title and a Close button; `build(close)` gives its content. */
function openWindow(title, subtitle, build) {
  const dlg = h('dialog', { class: 'modal fullscreen' });
  const close = () => {
    dlg.close();
    dlg.remove();
  };
  const body = h('div', { class: 'drill-body' }, h('p', { class: 'muted' }, 'Loading...'));
  dlg.append(
    h(
      'div',
      { class: 'drill-head' },
      h('button', { type: 'button', class: 'btn small', onClick: close }, '← Back'),
      h('div', { class: 'drill-title' }, h('h2', {}, title), subtitle ? h('p', { class: 'muted' }, subtitle) : null),
      h('button', { type: 'button', class: 'btn small', onClick: close }, 'Close'),
    ),
    body,
  );
  dlg.addEventListener('cancel', (e) => {
    e.preventDefault();
    close();
  });
  document.body.append(dlg);
  dlg.showModal();
  build(close).then(
    (node) => body.replaceChildren(node),
    (e) => body.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message)),
  );
}

/** Leaves for another screen, closing the window first. */
const leave = (close, hash) => () => {
  close();
  location.hash = hash;
};
const money = (rows) => rows.map((r) => ({ ...r, shown: rs(r.total) }));
const counts = (rows) => rows.map((r) => ({ ...r, shown: String(r.total) }));
const dash = (v, show = String) => (v === null || v === undefined ? '—' : show(v));
const part = (title, sub, source, body) => (source ? card(title, sub, source.error ? failed(source) : body()) : null);
const count = (source, value) => (source?.data ? value : undefined);

/** Reads a list that answers `{ items, total }` in pages. */
async function allRows(path, params) {
  const items = [];
  let total;
  do {
    const r = await api('GET', `${path}${qs({ ...params, limit: PAGE, offset: items.length || undefined })}`);
    items.push(...r.items);
    total = r.total ?? items.length;
    if (!r.items.length) break;
  } while (items.length < total && items.length < 2000);
  return { items, capped: items.length < total };
}

export function openSupplierDashboard(ctx, s) {
  openWindow(`${s.name}`, `Supplier ${s.code} · dashboard`, async (close) => {
    const can = (p) => ctx.perms.includes(p);
    const [ledger, bills, orders, receipts] = await Promise.all([
      attempt(can('purchase.supplier.ledger.view'), () => api('GET', `/procurement/suppliers/${s.id}/ledger`)),
      attempt(true, () => api('GET', `/procurement/purchase-bills${qs({ supplierId: s.id, limit: PAGE })}`)),
      attempt(true, () => api('GET', `/procurement/purchase-orders${qs({ supplierId: s.id, limit: PAGE })}`)),
      attempt(true, () => api('GET', `/procurement/goods-receipts${qs({ supplierId: s.id, limit: PAGE })}`)),
    ]);
    const m = supplierModel(
      { ledger: ledger?.data, bills: bills.data?.items, orders: orders.data?.items, receipts: receipts.data?.items },
      { today: DAY_KEY() },
    );
    const go = leave(close, '#/purchase');
    const tiles = [
      ledger
        ? tile({
            tone: 'blue',
            icon: 'rupee',
            label: 'Balance we owe',
            value: dash(m.balance, rs),
            note: `Advance not set off ${dash(m.advance, rs)}`,
            open: go,
          })
        : null,
      tile({
        tone: 'orange',
        icon: 'alert-circle',
        label: 'Unpaid bills',
        value: bills.data ? rs(m.unpaidAmount) : '—',
        note: many(m.unpaid, 'bill'),
        open: go,
      }),
      tile({
        tone: m.overdue ? 'red' : 'green',
        icon: 'alert',
        label: 'Overdue',
        value: bills.data ? rs(m.overdueAmount) : '—',
        note: `${many(m.overdue, 'bill')} past due`,
        open: go,
      }),
      tile({ tone: 'green', icon: 'check-circle', label: 'Open orders', value: orders.data ? String(m.openOrders) : '—', note: 'Not yet finished', open: go }),
    ];
    const work = card(
      'Needs attention',
      null,
      todo([
        { icon: 'alert', tone: 'red', label: 'Bills past due', count: count(bills, m.overdue), open: go },
        { icon: 'alert-circle', tone: 'orange', label: 'Bills still in draft', count: count(bills, m.draftBills), open: go },
        { icon: 'alert-circle', tone: 'orange', label: 'Receipts still in draft', count: count(receipts, m.draftReceipts), open: go },
      ]),
    );
    return dashboard(
      tiles,
      [
        work,
        part('Bills to pay', 'Oldest due date first', bills, () =>
          bars(
            money(m.due).map((r) => ({ ...r, note: r.late ? `Due ${r.dueDate} (late)` : `Due ${r.dueDate}` })),
            { warm: true, empty: 'Nothing is unpaid.', open: go },
          ),
        ),
      ],
      [
        part('Purchases by month', 'Posted bills, last 6 months', bills, () =>
          bars(money(m.byMonth), { empty: 'No purchase in the last 6 months.', open: go }),
        ),
        part('Orders by status', null, orders, () => bars(counts(m.orderStatus), { empty: 'No order yet.', open: go })),
      ],
    );
  });
}

export function openProductDashboard(ctx, p) {
  openWindow(p.name, `Product ${p.code} · dashboard`, async (close) => {
    const today = DAY_KEY();
    const since = dayBefore(today, 29);
    const [stock, batches, moves, sales] = await Promise.all([
      attempt(true, () => allRows('/inventory/stock', { product: p.id })),
      attempt(true, () => allRows('/inventory/batches', { product: p.id, withStockOnly: 'true' })),
      attempt(true, () => allRows(`/inventory/products/${p.id}/movements`, { from: since, to: today })),
      attempt(ctx.perms.includes('reports.sales'), () =>
        api('GET', `/reports/sales/analysis${qs({ from: since, to: today, groupBy: 'product', limit: 5000 })}`),
      ),
    ]);
    const m = productModel({ stock: stock.data?.items, batches: batches.data?.items, movements: moves.data?.items }, { today });
    const row = sales?.data?.rows.find((r) => r.key === p.id);
    const unit = p.baseUomCode ?? '';
    const qty = (n) => `${Math.round(n * 1000) / 1000} ${unit}`.trim();
    const go = leave(close, '#/inventory');
    const tiles = [
      tile({
        tone: 'blue',
        icon: 'check-circle',
        label: 'In stock',
        value: stock.data ? qty(m.onHand) : '—',
        note: `${qty(m.available)} free to sell`,
        open: go,
      }),
      tile({
        tone: 'green',
        icon: 'rupee',
        label: 'Stock value',
        value: stock.data?.items.some((x) => x.value !== null && x.value !== undefined) ? rs(m.value) : '—',
        note: 'At cost',
        open: go,
      }),
      tile({
        tone: 'blue',
        icon: 'alert-circle',
        label: 'Sold in 30 days',
        value: moves.data ? qty(m.sold) : '—',
        note: row ? `${rs(row.netSales)} · margin ${row.marginPct ?? '—'}%` : `${qty(m.received)} received`,
        open: go,
      }),
      tile({
        tone: m.daysOfStock !== null && m.daysOfStock < 15 ? 'orange' : 'green',
        icon: 'alert',
        label: 'Stock lasts',
        value: m.daysOfStock === null ? '—' : `${m.daysOfStock} days`,
        note: m.daysOfStock === null ? 'No sale to judge by' : 'At the last 30 days’ pace',
        open: go,
      }),
    ];
    const work = card(
      'Needs attention',
      null,
      todo([
        { icon: 'ban', tone: 'red', label: 'Expired batches in stock', count: count(batches, m.expired), open: go },
        { icon: 'alert', tone: 'orange', label: 'Batches expiring in 90 days', count: count(batches, m.expiring), open: go },
      ]),
    );
    return dashboard(
      tiles,
      [
        work,
        part('Sold by week', 'Last 30 days', moves, () =>
          bars(
            m.weeks.map((r) => ({ ...r, shown: qty(r.total) })),
            { empty: 'Nothing was sold in the last 30 days.', open: go },
          ),
        ),
      ],
      [
        part('Where the stock is', null, stock, () =>
          bars(
            m.byWarehouse.map((r) => ({ ...r, shown: qty(r.total) })),
            { empty: 'No stock.', open: go },
          ),
        ),
        part('Batches by expiry', 'Soonest first', batches, () =>
          bars(
            m.soonest.map((r) => ({
              ...r,
              name: `${r.name} · ${r.daysToExpiry < 0 ? 'expired' : 'expires'} ${r.expiryDate}`,
              shown: qty(r.total),
              note: r.daysToExpiry < 0 ? 'Expired' : undefined,
              tone: r.daysToExpiry < 0 ? 'age-bad2' : r.daysToExpiry <= 90 ? 'age-warn' : 'age-ok',
            })),
            { empty: 'No batch with an expiry date is in stock.', open: go },
          ),
        ),
      ],
    );
  });
}

export function openEmployeeDashboard(ctx, e) {
  openWindow(e.name, `Employee ${e.code} · last 30 days`, async (close) => {
    const can = (p) => ctx.perms.includes(p);
    const today = DAY_KEY();
    const from = dayBefore(today, 29);
    const [attendance, leaves, advances] = await Promise.all([
      attempt(can('hr.attendance.view'), () => api('GET', `/hr/attendance${qs({ from, to: today, employeeId: e.id })}`)),
      attempt(can('hr.leave.approve'), () => api('GET', `/hr/leaves${qs({ employeeId: e.id })}`)),
      attempt(can('hr.advance.manage'), () => api('GET', `/hr/advances${qs({ employeeId: e.id })}`)),
    ]);
    const m = employeeModel({ attendance: attendance?.data?.items, leaves: leaves?.data?.items, advances: advances?.data?.items });
    const go = leave(close, '#/hr');
    const tiles = [
      attendance
        ? tile({
            tone: 'green',
            icon: 'check-circle',
            label: 'Days present',
            value: dash(m.marked === null ? null : m.present),
            note: many(m.half, 'half day'),
            open: go,
          })
        : null,
      attendance
        ? tile({
            tone: 'blue',
            icon: 'alert-circle',
            label: 'Hours worked',
            value: m.marked === null ? '—' : String(m.hours),
            note: `${many(m.marked ?? 0, 'day')} marked`,
            open: go,
          })
        : null,
      leaves
        ? tile({
            tone: m.leavePending ? 'orange' : 'green',
            icon: 'user',
            label: 'Leave requests',
            value: dash(m.leaves),
            note: `${m.leavePending} waiting`,
            open: go,
          })
        : null,
      advances
        ? tile({
            tone: 'blue',
            icon: 'rupee',
            label: 'Advance to recover',
            value: dash(m.advanceBalance, rs),
            note: `${m.advancePending} waiting for approval`,
            open: go,
          })
        : null,
    ];
    const work = card(
      'Needs attention',
      null,
      todo([
        ...(attendance ? [{ icon: 'alert', tone: 'orange', label: 'Attendance marks to check', count: count(attendance, m.flagged), open: go }] : []),
        ...(leaves ? [{ icon: 'user', tone: 'orange', label: 'Leave waiting for approval', count: count(leaves, m.leavePending), open: go }] : []),
        ...(advances
          ? [{ icon: 'alert-circle', tone: 'orange', label: 'Advances waiting for approval', count: count(advances, m.advancePending), open: go }]
          : []),
      ]),
    );
    return dashboard(
      tiles,
      [work],
      [
        part('Attendance', 'Last 30 days', attendance, () => bars(counts(m.byStatus), { empty: 'No attendance was marked.', open: go })),
        part('Leave by status', null, leaves, () => bars(counts(m.leaveStatus), { empty: 'No leave was asked for.', open: go })),
      ],
    );
  });
}

export function openWarehouseDashboard(ctx, w, branchName) {
  openWindow(w.name, `Warehouse ${w.code}${branchName ? ` · ${branchName}` : ''} · dashboard`, async (close) => {
    const stock = await allRows('/inventory/stock', { warehouse: w.id });
    const m = warehouseModel(stock.items);
    const valued = stock.items.some((x) => x.value !== null && x.value !== undefined);
    const worth = (v) => (valued ? rs(v) : '—');
    const note = stock.capped ? `Counted from the first ${stock.items.length} stock lines` : 'In stock now';
    const go = leave(close, '#/inventory');
    const tiles = [
      tile({ tone: 'blue', icon: 'check-circle', label: 'Products', value: String(m.products), note: many(m.batches, 'stock line'), open: go }),
      tile({ tone: 'green', icon: 'rupee', label: 'Stock value', value: worth(m.value), note, open: go }),
      tile({
        tone: m.expiring ? 'orange' : 'green',
        icon: 'alert',
        label: 'Expiring in 90 days',
        value: String(m.expiring),
        note: worth(m.expiringValue),
        open: go,
      }),
      tile({ tone: m.expired ? 'red' : 'green', icon: 'ban', label: 'Expired', value: String(m.expired), note: worth(m.expiredValue), open: go }),
    ];
    return dashboard(
      tiles,
      [
        card(
          'Products holding the most value',
          null,
          valued ? bars(money(m.topByValue), { empty: 'No stock.', open: go }) : bars([], { empty: 'Your role does not see stock value.' }),
        ),
      ],
      [
        card(
          'Expired or expiring soon',
          null,
          bars(
            m.soonest.map((r) => ({
              ...r,
              total: Math.max(r.total, 1),
              shown: worth(r.total),
              note: r.daysToExpiry < 0 ? 'Expired' : `${r.daysToExpiry} days left`,
              tone: r.daysToExpiry < 0 ? 'age-bad2' : 'age-warn',
            })),
            { warm: true, empty: 'Nothing expires in the next 90 days.', open: go },
          ),
        ),
      ],
    );
  });
}

export function openCashDashboard(ctx, branchNames) {
  openWindow('Cash dashboard', 'Tills and shifts of the last 30 days', async (close) => {
    const today = DAY_KEY();
    const [shifts, dayEnds] = await Promise.all([api('GET', '/pos/shifts'), attempt(ctx.perms.includes('pos.dayend'), () => api('GET', '/pos/day-end'))]);
    const m = cashModel(shifts.items, { today });
    // the API gives the newest 200 shifts: when all of them fall inside the window, the figures are a floor
    const capped = shifts.items.length >= 200 && m.shifts === shifts.items.length;
    const go = close;
    const tiles = [
      tile({
        tone: 'green',
        icon: 'rupee',
        label: 'Cash sales',
        value: rs(m.cashSales),
        note: capped ? 'From the newest 200 shifts' : many(m.shifts, 'shift'),
        open: go,
      }),
      tile({ tone: m.open ? 'orange' : 'green', icon: 'alert-circle', label: 'Shifts open', value: String(m.open), note: 'Not yet counted', open: go }),
      tile({ tone: m.short ? 'red' : 'green', icon: 'alert', label: 'Cash short', value: rs(m.shortAmount), note: many(m.short, 'shift'), open: go }),
      tile({ tone: m.over ? 'orange' : 'green', icon: 'check-circle', label: 'Cash extra', value: rs(m.overAmount), note: many(m.over, 'shift'), open: go }),
    ];
    const names = branchNames ?? new Map();
    const closedDays = dayEnds
      ? part('Last days closed', null, dayEnds, () =>
          bars(
            dayEnds.data.items
              .slice(0, 8)
              .map((d) => ({ name: `${d.businessDate}${names.get(d.branchId) ? ` · ${names.get(d.branchId)}` : ''}`, total: 1, shown: 'Closed' })),
            { empty: 'No day has been closed yet.', open: go },
          ),
        )
      : null;
    return dashboard(
      tiles,
      [
        card('Cash sales, last 7 days', null, bars(money(m.week), { empty: 'No cash sale in the last 7 days.', open: go })),
        card(
          'Shifts that did not tally',
          'Largest first',
          bars(
            money(m.differences).map((r) => ({ ...r, note: r.short ? 'Short' : 'Extra', tone: r.short ? 'age-bad2' : 'age-warn' })),
            { warm: true, empty: 'Every counted shift tallied.', open: go },
          ),
        ),
      ],
      [
        card('How customers paid', null, bars(money(m.byTender), { empty: 'No payment recorded.', open: go })),
        card('Cash sales by terminal', null, bars(money(m.byTerminal), { empty: 'No cash sale.', open: go })),
        closedDays,
      ],
    );
  });
}
