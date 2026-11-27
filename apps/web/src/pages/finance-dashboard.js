// The first tab of Accounting: cash in hand, the year's profit, where cash came from and went, and the entries that wait for someone.
import { api } from '../api.js';
import { attempt, bars, card, dashboard, failed, rs, tile, todo } from './dashboard-kit.js';

export async function financeDashboard(ctx, show) {
  const can = (p) => ctx.perms.includes(p);
  const reports = can('reports.financial');
  const [cash, pl, flow, capital, submitted, approved, vouchers, exceptions] = await Promise.all([
    attempt(reports, () => api('GET', '/reports/cash-by-branch')),
    attempt(reports, () => api('GET', '/reports/profit-loss')),
    attempt(reports, () => api('GET', '/reports/cash-flow')),
    attempt(reports, () => api('GET', '/reports/working-capital')),
    attempt(true, () => api('GET', '/finance/expenses?status=SUBMITTED&limit=500')),
    attempt(true, () => api('GET', '/finance/expenses?status=APPROVED&limit=500')),
    attempt(true, () => api('GET', '/finance/vouchers?status=PENDING_APPROVAL&limit=500')),
    attempt(true, () => api('GET', '/finance/exceptions?status=OPEN')),
  ]);

  const year = pl?.data;
  const now = year?.current;
  const wc = capital?.data;
  const toReports = reports ? () => show('reports') : undefined;
  const count = (part) => part.data?.items.length;

  const tiles = reports
    ? [
        tile({
          tone: cash.data?.branches.some((b) => b.negative) ? 'red' : 'green',
          icon: 'wallet',
          label: 'Cash in hand',
          value: cash.data ? rs(cash.data.total) : '—',
          note: !cash.data ? 'Could not load' : cash.data.branches.some((b) => b.negative) ? 'A branch shows less than zero' : 'All branches',
          open: toReports,
        }),
        tile({
          tone: 'blue',
          icon: 'cart',
          label: 'Sales this year',
          value: now ? rs(now.netSales) : '—',
          note: year ? `${year.from} to ${year.to}` : 'Could not load',
          open: toReports,
        }),
        tile({
          tone: now && Number(now.netProfit) < 0 ? 'red' : 'purple',
          icon: 'activity',
          label: now && Number(now.netProfit) < 0 ? 'Net loss this year' : 'Net profit this year',
          value: now ? rs(now.netProfit) : '—',
          note: now ? `Gross profit ${rs(now.grossProfit)}` : 'Could not load',
          open: toReports,
        }),
        tile({
          tone: 'orange',
          icon: 'rupee',
          label: 'Working capital',
          value: wc ? rs(wc.workingCapital) : '—',
          note: wc ? `Current ratio ${wc.currentRatio ?? '—'}` : 'Could not load',
          open: () => show('analysis'),
        }),
      ]
    : [];

  const statement = reports
    ? card(
        'Profit this year',
        'From the posted books',
        !now
          ? failed(pl)
          : bars(
              [
                ['Sales', now.netSales],
                ['Cost of sales', now.costOfSales],
                ['Gross profit', now.grossProfit],
                ['Operating expenses', now.operatingExpenses],
                ['Other income', now.otherIncome],
                ['Net profit', now.netProfit],
              ].map(([name, v]) => ({ name, total: Math.max(0, Number(v)), shown: rs(v) })),
              { empty: 'Nothing is posted this year.', open: toReports },
            ),
        { open: toReports },
      )
    : null;

  const side = (title, key) =>
    card(
      title,
      flow.data ? `${flow.data.from} to ${flow.data.to} · total ${rs(flow.data[key])}` : null,
      !flow.data
        ? failed(flow)
        : bars(
            flow.data.categories
              .map((c) => ({ name: c.label, total: Number(c[key]), shown: rs(c[key]) }))
              .filter((r) => r.total > 0)
              .sort((a, b) => b.total - a.total),
            { empty: 'No movement of cash in this period.', warm: key === 'outflow', open: () => show('analysis') },
          ),
    );
  const cameIn = reports ? side('Money that came in', 'inflow') : null;
  const wentOut = reports ? side('Money that went out', 'outflow') : null;

  const work = card(
    'Waiting for action',
    null,
    todo([
      { icon: 'check-circle', tone: 'purple', label: 'Vouchers waiting for approval', count: count(vouchers), open: () => show('vouchers') },
      { icon: 'clipboard', tone: 'blue', label: 'Expenses waiting for approval', count: count(submitted), open: () => show('expenses') },
      { icon: 'rupee', tone: 'orange', label: 'Approved expenses to pay', count: count(approved), open: () => show('expenses') },
      { icon: 'alert', tone: 'red', label: 'Book exceptions open', count: count(exceptions), open: () => show('exceptions') },
    ]),
  );

  return dashboard(tiles, [statement, work], [cameIn, wentOut]);
}
