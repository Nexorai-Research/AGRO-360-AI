// The first tab of Inventory: what the stock is worth, what is running out, what is about to expire and what waits for someone.
import { api } from '../api.js';
import { fmtDate } from '../ui.js';
import { attempt, bars, card, dashboard, failed, nothing, rs, tile, todo } from './dashboard-kit.js';
import { expiryModel, stockValueModel } from '../dashboard-models.js';

const batches = (n) => `${n} ${n === 1 ? 'batch' : 'batches'}`;

export async function inventoryDashboard(ctx, go) {
  const can = (p) => ctx.perms.includes(p);
  const value = can('inventory.value.view');
  const [valuation, soon, expired, low, near, adjustments] = await Promise.all([
    attempt(value, () => api('GET', '/inventory/valuation')),
    attempt(true, () => api('GET', '/inventory/batches?expiringWithinDays=90&withStockOnly=true&limit=200')),
    attempt(true, () => api('GET', '/inventory/batches?expired=true&limit=200')),
    attempt(true, () => api('GET', '/alerts?type=LOW_STOCK&limit=1')),
    attempt(true, () => api('GET', '/alerts?type=NEAR_EXPIRY&limit=1')),
    attempt(true, () => api('GET', '/inventory/adjustments?status=SUBMITTED&limit=200')),
  ]);

  const expiry = soon.data ? expiryModel(soon.data) : null;
  const gone = expired.data ? expiryModel(expired.data) : null;
  // without the right to see values, batches are counted instead of priced
  const worth = (m) => (value ? rs(m.value) : String(m.count));

  const tiles = [
    value
      ? tile({
          tone: 'blue',
          icon: 'package',
          label: 'Stock value',
          value: valuation.data ? rs(valuation.data.totalValue) : '—',
          note: valuation.data ? 'At weighted average cost' : 'Could not load',
          open: () => go('valuation'),
        })
      : null,
    tile({
      tone: 'orange',
      icon: 'alert',
      label: 'Low stock alerts',
      value: low.data ? String(low.data.total) : '—',
      note: 'Products at or below their reorder level',
      open: () => go('reorder'),
    }),
    tile({
      tone: 'purple',
      icon: 'calendar',
      label: 'Expiring in 90 days',
      value: expiry ? worth(expiry) : '—',
      note: !expiry ? 'Could not load' : expiry.count === 1 ? '1 batch with stock' : `${expiry.count} batches with stock`,
      open: () => go('expiry'),
    }),
    tile({
      tone: 'red',
      icon: 'alert-circle',
      label: 'Expired, still in stock',
      value: gone ? worth(gone) : '—',
      note: gone ? batches(gone.count) : 'Could not load',
      open: () => go('expiry'),
    }),
  ];

  const windows = card(
    'Stock by days left',
    expiry?.partial ? 'First 200 batches only' : 'Next 90 days, in windows',
    !expiry
      ? failed(soon)
      : bars(
          expiry.windows.map((w) => ({
            name: w.name,
            tone: w.tone,
            total: value ? w.value : w.count,
            shown: value ? rs(w.value) : `${w.count} batches`,
            details: [['Batches', String(w.count)]],
          })),
          { empty: 'No stock expires in the next 90 days.', open: () => go('expiry') },
        ),
    { open: () => go('expiry') },
  );

  const work = card(
    "Today's work",
    null,
    todo([
      { icon: 'clipboard', tone: 'blue', label: 'Adjustments waiting for approval', count: adjustments.data?.total, open: () => go('adjust') },
      { icon: 'alert', tone: 'orange', label: 'Low stock alerts open', count: low.data?.total, open: () => go('reorder') },
      { icon: 'calendar', tone: 'purple', label: 'Near-expiry alerts open', count: near.data?.total, open: () => go('reorder') },
    ]),
  );

  const first = card(
    'Batches to sell first',
    'Sell or return these before they lapse · the bar is the time left',
    !expiry
      ? failed(soon)
      : expiry.soonest.length
        ? bars(
            expiry.soonest.map((b) => ({
              name: `${b.skuName} · ${b.batchNo}`,
              shown: `${b.daysToExpiry} days`,
              total: Math.max(1, b.daysToExpiry),
              details: [['Expires', fmtDate(b.expiryDate)], ['In stock', String(Number(b.onHand))], ...(value ? [['Value', rs(b.valueAtRisk)]] : [])],
            })),
            { warm: true, empty: '', open: () => go('expiry') },
          )
        : nothing('No stock expires in the next 90 days.'),
  );

  const top = value
    ? card(
        'Where the money sits',
        'Products with the most stock value',
        !valuation.data
          ? failed(valuation)
          : bars(
              stockValueModel(valuation.data).map((r) => ({ ...r, shown: rs(r.total) })),
              { empty: 'No stock.', open: () => go('valuation') },
            ),
        { open: () => go('valuation') },
      )
    : null;

  return dashboard(tiles, [windows, work, top], [first]);
}
