// The first tab of Purchases: what is owed to suppliers and how late, what was bought, and the documents that wait for someone.
import { api } from '../api.js';
import { attempt, bars, card, dashboard, failed, rs, tile, todo } from './dashboard-kit.js';
import { payablesModel } from '../dashboard-models.js';

export async function purchaseDashboard(ctx, go) {
  const can = (p) => ctx.perms.includes(p);
  const [aging, bought, approvals, receipts, bills, sent, part] = await Promise.all([
    attempt(can('purchase.supplier.ledger.view'), () => api('GET', '/procurement/reports/payables-aging')),
    attempt(can('reports.purchase'), () => api('GET', '/reports/purchases/analysis?groupBy=supplier&limit=1000')),
    attempt(can('purchase.order.approve'), () => api('GET', '/procurement/purchase-orders/approvals')),
    attempt(true, () => api('GET', '/procurement/goods-receipts?status=DRAFT&limit=500')),
    attempt(true, () => api('GET', '/procurement/purchase-bills?status=DRAFT&limit=500')),
    attempt(true, () => api('GET', '/procurement/purchase-orders?status=SENT&limit=500')),
    attempt(true, () => api('GET', '/procurement/purchase-orders?status=PART_RECEIVED&limit=500')),
  ]);

  const pay = aging?.data ? payablesModel(aging.data) : null;
  const suppliersBought = bought?.data?.rows ?? [];
  const boughtTotal = suppliersBought.reduce((a, r) => a + Math.round(Number(r.value) * 100), 0) / 100;
  const count = (part_) => part_?.data?.items.length;
  const openOrders = sent.data && part.data ? count(sent) + count(part) : undefined;

  const tiles = [
    aging
      ? tile({
          tone: 'blue',
          icon: 'wallet',
          label: 'To pay suppliers',
          value: pay ? rs(pay.total) : '—',
          note: !pay ? 'Could not load' : pay.advance ? `${pay.supplierCount} suppliers · advance paid ${rs(pay.advance)}` : `${pay.supplierCount} suppliers`,
          open: () => go('payments'),
        })
      : null,
    aging
      ? tile({
          tone: 'red',
          icon: 'alert',
          label: 'Past due date',
          value: pay ? rs(pay.overdue) : '—',
          note: pay ? 'Bills that should already be paid' : 'Could not load',
          open: () => go('payments'),
        })
      : null,
    bought
      ? tile({
          tone: 'green',
          icon: 'truck',
          label: 'Bought (30 days)',
          value: bought.data ? rs(boughtTotal) : '—',
          note: bought.data ? `${suppliersBought.length} suppliers · net of returns` : 'Could not load',
          open: () => go('reports'),
        })
      : null,
    tile({
      tone: 'purple',
      icon: 'clipboard',
      label: 'Orders awaiting goods',
      value: openOrders === undefined ? '—' : String(openOrders),
      note: 'Sent or part received',
      open: () => go('orders'),
    }),
  ];

  const ageing = aging
    ? card(
        'How late the payments are',
        'By days past the due date',
        !pay
          ? failed(aging)
          : bars(
              pay.buckets.map((b) => ({ name: b.name, tone: b.tone, total: b.amount, shown: rs(b.amount) })),
              { empty: 'Nothing is owed to suppliers.', open: () => go('payments') },
            ),
      )
    : null;

  const work = card(
    "Today's work",
    null,
    todo([
      ...(approvals ? [{ icon: 'check-circle', tone: 'purple', label: 'Orders waiting for approval', count: count(approvals), open: () => go('orders') }] : []),
      { icon: 'package', tone: 'blue', label: 'Goods receipts still in draft', count: count(receipts), open: () => go('receipts') },
      { icon: 'receipt', tone: 'orange', label: 'Bills still in draft', count: count(bills), open: () => go('bills') },
    ]),
  );

  const owed = aging
    ? card(
        'Whom to pay',
        'Suppliers owed the most',
        !pay
          ? failed(aging)
          : bars(
              pay.suppliers.map((r) => ({ ...r, shown: rs(r.total) })),
              { warm: true, empty: 'Nothing is owed to suppliers.', open: () => go('payments') },
            ),
        { open: () => go('suppliers') },
      )
    : null;

  const from = bought
    ? card(
        'Bought from',
        'Last 30 days',
        !bought.data
          ? failed(bought)
          : bars(
              suppliersBought
                .map((r) => ({
                  name: r.label,
                  total: Number(r.value),
                  shown: rs(r.value),
                  details: [
                    ['Value', rs(r.value)],
                    ['Bills', String(r.bills)],
                  ],
                }))
                .sort((a, b) => b.total - a.total)
                .slice(0, 8),
              { empty: 'Nothing was bought in the last 30 days.', open: () => go('reports') },
            ),
      )
    : null;

  return dashboard(tiles, [ageing, work, from], [owed]);
}
