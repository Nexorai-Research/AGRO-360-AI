// The first tab of Collections: how much is owed, how old it is, who owes it, where, and what needs doing today. It reads the same reports as the
// other tabs (nothing is calculated here that the API does not already say) and every card opens the tab or customer behind it.
import { api, qs } from '../api.js';
import { rankList } from './home.js';
import { attempt, card, dashboard, nothing, rs, tile, todo } from './dashboard-kit.js';
import { duesModel, promiseModel, villageModel } from '../collections-model.js';

export async function collectionsDashboard(ctx, show) {
  const can = (p) => ctx.perms.includes(p);
  // the ageing report carries the franchise's business date, so "today" below is the same day as the dues (not the browser's UTC date)
  const aging = await api('GET', '/reports/receivables/aging');
  const asOn = aging.asOn;
  const [efficiency, villages, tasks, promises, cheques] = await Promise.all([
    attempt(true, () => api('GET', '/reports/collections/efficiency')),
    attempt(true, () => api('GET', `/reports/collections/efficiency${qs({ groupBy: 'village', limit: 1000 })}`)),
    attempt(can('credit.followup'), () => api('GET', '/credit/tasks?status=OPEN&limit=500')),
    attempt(can('credit.promise'), () => api('GET', `/credit/promises${qs({ status: 'PENDING', dueBy: asOn, limit: 500 })}`)),
    attempt(can('customer.ledger.view'), () => api('GET', '/cheques?status=RECEIVED&limit=500')),
  ]);

  const dues = duesModel(aging);
  const eff = efficiency.data;
  const kept = eff?.promises;

  const tiles = [
    tile({
      tone: 'blue',
      icon: 'wallet',
      label: 'Total dues',
      value: rs(dues.total),
      note: dues.advance ? `${dues.debtorCount} customers owe · advance held ${rs(dues.advance)}` : `${dues.debtorCount} customers owe`,
      open: () => show('aging'),
    }),
    tile({
      tone: 'red',
      icon: 'alert',
      label: 'Overdue',
      value: rs(dues.overdue),
      note: `${dues.overduePct}% of dues · ${dues.overdueCount} customers`,
      open: () => show('aging'),
    }),
    tile({
      tone: 'green',
      icon: 'rupee',
      label: 'Recovered (30 days)',
      value: eff ? rs(eff.totals.collected) : '—',
      note: !eff ? 'Could not load' : eff.totals.efficiencyPct === null ? 'Nothing was due' : `${eff.totals.efficiencyPct}% of ${rs(eff.totals.due)} due`,
    }),
    tile({
      tone: 'purple',
      icon: 'check-circle',
      label: 'Promises kept (30 days)',
      value: kept ? `${kept.kept} / ${kept.made}` : '—',
      note: !eff ? 'Could not load' : !kept ? 'Not shown for a branch login' : `${kept.pending} pending · ${kept.broken} broken`,
      open: can('credit.promise') ? () => show('promises') : null,
    }),
  ];

  const ageing = card(
    'How old the dues are',
    'By days past the due date',
    dues.total
      ? rankList(
          dues.buckets.map((b) => ({ name: b.label, shown: rs(b.amount), total: b.amount, tone: b.tone, customers: b.customers })),
          {
            tip: (r) => [
              r.name,
              [
                ['Amount', r.shown],
                ['Customers', String(r.customers)],
              ],
              'Click to open Ageing',
            ],
            pick: () => show('aging'),
            label: (r) => `${r.name}: ${r.shown}, ${r.customers} customers`,
          },
        )
      : nothing('Nothing is owed.'),
    { open: () => show('aging'), openLabel: 'View all ›' },
  );

  const openCustomer = can('customer.view') ? (r) => (location.hash = `#/customers/${r.customerId}`) : () => show('aging');
  const debtors = card(
    'Who owes the most',
    `Top ${dues.debtors.length} of ${dues.debtorCount}`,
    dues.debtors.length
      ? rankList(
          dues.debtors.map((d) => ({ ...d, shown: rs(d.total), note: d.overdue ? `${rs(d.overdue)} overdue · oldest ${d.oldest}` : null })),
          {
            warm: true,
            tip: (r) => [
              r.name,
              [
                ['Total', r.shown],
                ['Overdue', rs(r.overdue)],
              ],
              can('customer.view') ? 'Click to open the customer' : '',
            ],
            pick: openCustomer,
            label: (r) => `${r.name} owes ${r.shown}`,
          },
        )
      : nothing('No customer has dues.'),
  );

  const work = [];
  if (tasks) work.push({ icon: 'clipboard', tone: 'blue', label: 'Open follow-ups', count: tasks.data?.items.length, open: () => show('tasks') });
  if (promises) {
    const p = promises.data ? promiseModel(promises.data.items, asOn) : {};
    work.push({ icon: 'calendar', tone: 'purple', label: 'Promises due today', count: p.today, open: () => show('promises') });
    work.push({ icon: 'alert', tone: 'red', label: 'Promises past their date', count: p.late, open: () => show('promises') });
  }
  if (cheques)
    work.push({
      icon: 'receipt',
      tone: 'orange',
      label: 'Cheques ready to deposit',
      count: cheques.data?.items.filter((c) => c.readyToDeposit).length,
      open: () => show('cheques'),
    });

  const byVillage = villages.data ? villageModel(villages.data) : null;
  const village = card(
    'Village-wise dues',
    byVillage?.omitted ? `Due by today · ${byVillage.omitted} more villages not shown` : 'Due by today',
    !byVillage
      ? nothing(`Could not load: ${villages.error.message}`)
      : byVillage.villages.length
        ? rankList(
            byVillage.villages.map((v) => ({ ...v, shown: rs(v.total) })),
            {
              tip: (r) => [
                r.name,
                [
                  ['Open', r.shown],
                  ['Recovered %', r.efficiencyPct === null ? '—' : `${r.efficiencyPct}%`],
                ],
                'Click to open Ageing',
              ],
              pick: () => show('aging'),
              label: (r) => `${r.name}: ${r.shown} open`,
            },
          )
        : nothing('Nothing is past its due date yet.'),
  );

  return dashboard(tiles, [ageing, work.length ? card("Today's work", null, todo(work)) : null, village], [debtors]);
}
