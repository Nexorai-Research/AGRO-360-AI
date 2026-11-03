// Home: where a signed-in user lands. A greeting, live numbers the user is allowed to see (each loads on its own and fails quietly) and shortcuts to the screens their role has.
import { api } from '../api.js';
import { h, page } from '../ui.js';

const money = (v) => Number(v).toLocaleString('en-IN', { maximumFractionDigits: 0 });
const greeting = () => {
  const hr = new Date().getHours();
  return hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
};

const SHORTCUTS = [
  { path: 'purchase', need: 'purchase.view', title: 'Purchases', text: 'Orders, receipts, bills, returns and payments', icon: '\u{1F69A}' },
  { path: 'inventory', need: 'inventory.view', title: 'Inventory', text: 'Stock by batch, transfers, adjustments, alerts', icon: '\u{1F4E6}' },
  { path: 'products', need: 'product.view', title: 'Products', text: 'Catalogue, prices, tax and barcodes', icon: '\u{1F331}' },
  { path: 'users', need: 'identity.user.manage', title: 'Users', text: 'People, roles and branch access', icon: '\u{1F465}' },
  { path: 'settings', need: 'org.config.view', title: 'Settings', text: 'Company, branches, GST, numbering, payment modes', icon: '\u2699\uFE0F' },
  { path: 'account', need: null, title: 'My account', text: 'Preferences, sessions and devices', icon: '\u{1F464}' },
];

export async function homePage(ctx, who = 'there') {
  const can = (p) => p === null || ctx.perms.includes(p);
  const stats = h('div', { class: 'home-stats' });
  const stat = (label, valueP, hint, path) => {
    const value = h('strong', {}, '\u2026');
    const box = h('a', { class: 'home-stat', href: `#/${path}` }, h('span', {}, label), value, h('small', {}, hint));
    stats.append(box);
    valueP.then((v) => (value.textContent = v)).catch(() => box.remove());
  };

  if (can('purchase.order.approve'))
    stat(
      'Orders waiting for approval',
      api('GET', '/procurement/purchase-orders/approvals').then((r) => String(r.items.length)),
      'Purchase orders',
      'purchase',
    );
  if (can('purchase.supplier.ledger.view'))
    stat(
      'Payable to suppliers',
      api('GET', '/procurement/reports/payables-aging').then((r) => `\u20B9 ${money(r.total)}`),
      'Outstanding bills',
      'purchase',
    );
  if (can('inventory.view'))
    stat(
      'Open stock alerts',
      api('GET', '/alerts?status=OPEN&limit=100').then((r) => String((r.items ?? []).length)),
      'Low stock and near expiry',
      'inventory',
    );

  const cards = SHORTCUTS.filter((s) => can(s.need)).map((s) =>
    h(
      'a',
      { class: 'home-card', href: `#/${s.path}` },
      h('span', { class: 'home-ico', 'aria-hidden': 'true' }, s.icon),
      h('div', {}, h('strong', {}, s.title), h('small', {}, s.text)),
    ),
  );

  ctx.mount(
    page(
      `${greeting()}, ${who}`,
      'Here is what needs your attention today.',
      stats,
      h('h2', { class: 'home-h' }, 'Go to'),
      h('div', { class: 'home-grid' }, cards),
    ),
  );
}
