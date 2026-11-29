// The Dashboard tab of Customers: who the customers are, who buys the most and from where, and the follow-ups that wait.
import { api } from '../api.js';
import { attempt, bars, card, dashboard, failed, rs, tile, todo } from './dashboard-kit.js';
import { categoryModel } from '../area-models.js';

const LIMIT = 500;

/** `showList` returns to the customer list. */
export async function customersDashboard(ctx, showList) {
  const can = (p) => ctx.perms.includes(p);
  const [byCategory, analytics, list, duplicates, tasks, bookings, greetings] = await Promise.all([
    attempt(true, () => api('GET', '/reports/customers/by-category')),
    attempt(can('reports.sales'), () => api('GET', '/reports/customers/analytics')),
    attempt(true, () => api('GET', `/customers?status=ACTIVE&limit=${LIMIT}`)),
    attempt(true, () => api('GET', '/customers/duplicates')),
    attempt(can('customer.interaction'), () => api('GET', '/crm/tasks?status=OPEN')),
    attempt(true, () => api('GET', '/crm/bookings?status=REQUESTED')),
    attempt(can('crm.greeting.manage'), () => api('GET', '/crm/greetings/due')),
  ]);

  const cats = byCategory.data ? categoryModel(byCategory.data) : null;
  const a = analytics?.data;
  const active = list.data?.items.length;
  const onHold = list.data?.items.filter((c) => c.creditHold).length;
  const more = active === LIMIT ? '+' : '';
  const openTools = (tab) => () => {
    sessionStorage.setItem('agro360.tab.ctools', tab);
    location.hash = '#/customer-tools';
  };

  const tiles = [
    tile({
      tone: 'blue',
      icon: 'users',
      label: 'Active customers',
      value: list.data ? `${active}${more}` : '—',
      note: list.data ? (more ? 'More than one page of the list' : 'On the register') : 'Could not load',
      open: showList,
    }),
    analytics
      ? tile({
          tone: 'green',
          icon: 'cart',
          label: 'Bought in 90 days',
          value: a ? String(a.summary.customers) : '—',
          note: a ? `${a.summary.newCustomers} new · ${a.summary.returningCustomers} returning` : 'Could not load',
        })
      : null,
    analytics
      ? tile({
          tone: 'purple',
          icon: 'rupee',
          label: 'Average spend',
          value: a ? rs(a.summary.avgSpendPerCustomer) : '—',
          note: a ? 'A customer in 90 days' : 'Could not load',
        })
      : null,
    tile({
      tone: onHold ? 'red' : 'orange',
      icon: 'lock',
      label: 'On credit hold',
      value: list.data ? `${onHold}${more}` : '—',
      note: list.data ? 'May buy for cash only' : 'Could not load',
      open: showList,
    }),
  ];

  const openCustomer = (id) => () => (location.hash = `#/customers/${id}`);
  const best = analytics
    ? card(
        'Best customers',
        'By spend in 90 days',
        !a
          ? failed(analytics)
          : bars(
              a.top.slice(0, 10).map((c) => ({
                name: c.label,
                total: Number(c.spend),
                shown: rs(c.spend),
                details: [
                  ['Spend', rs(c.spend)],
                  ['Bills', String(c.bills)],
                ],
                open: c.customerId ? openCustomer(c.customerId) : undefined,
              })),
              { warm: true, empty: 'No named customer bought in this period.' },
            ),
      )
    : null;

  const category = card(
    'Customers by category',
    cats ? `${cats.total} with a category` : null,
    !cats
      ? failed(byCategory)
      : bars(
          cats.categories.map((c) => ({
            ...c,
            shown: String(c.total),
            details: [
              ['Customers', String(c.total)],
              ['Spend, 12 months', rs(c.spend)],
            ],
          })),
          { empty: 'No customer has a category.', open: showList },
        ),
  );

  const village = analytics
    ? card(
        'Sales by village',
        'Named customers, 90 days',
        !a
          ? failed(analytics)
          : bars(
              a.villages.slice(0, 8).map((v) => ({
                // customers saved without a village are named as such and lead to the list, where the village can be filled in (AUX-162)
                name: v.label === 'Unknown' ? 'No village recorded' : v.label,
                open: v.label === 'Unknown' ? showList : undefined,
                total: Number(v.netSales),
                shown: rs(v.netSales),
                details: [
                  ['Sales', rs(v.netSales)],
                  ['Customers', String(v.customers)],
                ],
              })),
              { empty: 'No sales to named customers.' },
            ),
      )
    : null;

  const work = card(
    'Needs attention',
    null,
    todo([
      {
        icon: 'replace',
        tone: 'orange',
        label: 'Possible duplicate records',
        count: duplicates.data?.items.length,
        open: openTools('duplicates'),
      },
      ...(tasks
        ? [
            {
              icon: 'clipboard',
              tone: 'blue',
              label: 'Follow-up tasks open',
              count: tasks.data?.items.length,
              open: () => (location.hash = '#/engagement'),
            },
          ]
        : []),
      {
        icon: 'calendar',
        tone: 'purple',
        label: 'Bookings to confirm',
        count: bookings.data?.items.length,
        open: () => (location.hash = '#/engagement'),
      },
      ...(greetings
        ? [
            {
              icon: 'heart',
              tone: 'red',
              label: 'Greetings due today',
              count: greetings.data?.due.length,
              open: () => (location.hash = '#/engagement'),
            },
          ]
        : []),
    ]),
  );

  return dashboard(tiles, [category, village, work], [best]);
}
