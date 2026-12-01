// The Dashboard tab of Sales: today and the last 30 days, the daily trend, how bills were paid, what and who sells most.
import { api, qs } from '../api.js';
import { h } from '../ui.js';
import { attempt, bars, card, dashboard, failed, rs, tile, todo } from './dashboard-kit.js';
import { barChart } from './home.js';
import { salesModel, tenderModel } from '../dashboard-models.js';

export async function salesDashboard(ctx, go) {
  const can = (p) => ctx.perms.includes(p);
  // the report says which day is "today" for the franchise (its `to`), so every figure below speaks of the same day
  const byDay = await api('GET', '/reports/sales/analysis?groupBy=day');
  const sales = salesModel(byDay, { days: 7 });
  const [products, customers, invoices, shifts, held] = await Promise.all([
    attempt(true, () => api('GET', '/reports/sales/analysis?groupBy=product&limit=2000')),
    attempt(true, () => api('GET', '/reports/sales/analysis?groupBy=customer&limit=2000')),
    attempt(can('sales.view'), () => api('GET', `/sales/invoices${qs({ from: byDay.from, to: byDay.to, limit: 500 })}`)),
    attempt(can('pos.shift'), () => api('GET', '/pos/shifts?status=OPEN')),
    attempt(can('sales.pos.use'), () => api('GET', '/sales/held')),
  ]);

  const toReports = can('reports.sales') ? () => go('reports') : undefined;
  const toInvoices = can('sales.view') ? () => go('invoices') : undefined;

  const tiles = [
    tile({ tone: 'green', icon: 'rupee', label: 'Sales today', value: rs(sales.today), note: `${sales.todayBills} bills · net of returns`, open: toInvoices }),
    tile({ tone: 'blue', icon: 'cart', label: 'Sales (30 days)', value: rs(sales.total), note: 'Net of returns', open: toReports }),
    tile({ tone: 'purple', icon: 'receipt', label: 'Bills (30 days)', value: String(sales.bills), note: 'Sales bills made', open: toInvoices }),
    tile({
      tone: 'orange',
      icon: 'activity',
      label: 'Average bill',
      value: sales.avgBill === null ? '—' : rs(sales.avgBill),
      note: sales.avgBill === null ? 'No bills yet' : 'Over the last 30 days',
      open: toReports,
    }),
  ];

  const trend = card('Last 7 days', 'Net sales a day', barChart(sales.series, 'Sales for the last seven days. Move over a bar for the details.'));

  const paid = invoices
    ? (() => {
        const m = invoices.data ? tenderModel(invoices.data.items) : null;
        const capped = invoices.data?.items.length === 500;
        return card(
          'How customers paid',
          m ? `${capped ? 'Latest ' : ''}${m.bills} bills, last 30 days` : null,
          !m
            ? failed(invoices)
            : bars(
                m.modes.map((r) => ({ ...r, shown: rs(r.total) })),
                { empty: 'No bills in the last 30 days.', open: toInvoices },
              ),
        );
      })()
    : null;

  const work =
    shifts || held
      ? card(
          'At the counter',
          null,
          todo([
            ...(shifts ? [{ icon: 'wallet', tone: 'blue', label: 'Cash shifts open', count: shifts.data?.items.length, open: () => go('shifts') }] : []),
            ...(held ? [{ icon: 'clipboard', tone: 'orange', label: 'Bills on hold', count: held.data?.items.length, open: () => go('counter') }] : []),
          ]),
        )
      : null;

  const ranking = (title, part, empty) =>
    card(
      title,
      'By net sales, last 30 days',
      !part.data
        ? failed(part)
        : bars(
            [...part.data.rows]
              .sort((a, b) => Number(b.netSales) - Number(a.netSales))
              .slice(0, 8)
              .map((r) => ({
                name: r.label,
                total: Number(r.netSales),
                shown: rs(r.netSales),
                details: [
                  ['Net sales', rs(r.netSales)],
                  ['Bills', String(r.bills)],
                ],
              })),
            { empty, open: toReports },
          ),
      { open: toReports },
    );

  return h(
    'div',
    { class: 'pd-below-tabs' }, // this screen's tabs leave no space of their own
    dashboard(tiles, [trend, paid, work], [ranking('Top products', products, 'Nothing was sold.'), ranking('Top customers', customers, 'Nothing was sold.')]),
  );
}
