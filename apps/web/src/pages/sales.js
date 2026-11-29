// M07 Sales, POS & Billing screens (UC-111..139) with the M08 customer and M09 receipt screens they need: the counter (cart, customer, split payment, live totals from the server),
// invoices (print, share, return, cancel), customers, receipts and ageing, shifts and day-end. The API authorises every call; this only hides what the user may not do.
// These screens have not been exercised in a real browser yet - see the M07 tracker (CR-48); API behaviour is covered by tests.
import { dateLocales } from '../i18n.js';
import { branchWarehouses, chooseWarehouse, moveLines } from '../counter-stock.js';
import { billSummary, lineFigures } from '../counter-bill.js';
import { api, qs } from '../api.js';
import { accessToken } from '../auth.js';
import { config } from '../config.js';
import {
  actionGroup,
  action,
  badge,
  confirmDialog,
  filteredTable,
  fmtDate,
  formDialog,
  h,
  page,
  peekHandoff,
  rowBtns,
  searchableSelect,
  stepperInput,
  table,
  toast,
  viewDialog,
} from '../ui.js';
import { money } from '../ui.js';
import { showEntries } from './finance.js';
import { openCashDashboard } from './record-dashboards.js';
import { salesDashboard } from './sales-dashboard.js';
import { invoiceBoard } from './invoice-board.js';

// the person's own calendar day (not the UTC day, which is yesterday in India before 5:30 am)
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const KIND = { FINALIZED: 'ok', CANCELLED: 'off', OPEN: 'warn', CLOSED: 'off', POSTED: 'ok', ACTIVE: 'ok', INACTIVE: 'bad' };
/** FINALIZED / CREDIT_NOTE -> "Finalized" / "Credit note": the values stay in capitals for the API, the screen shows Title Case. */
const titleCase = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase());
const st = (s) => badge(titleCase(s), KIND[s]);
const opt = (rows, value, label) => rows.map((r) => ({ value: r[value], label: label(r) }));

let tab = null;

/** "Rs 1,050.00 is overdue, the oldest for 30 days." from the error details; the server's own sentence only when the details are missing. */
const overdueText = (e) => {
  const a = e.body?.amount;
  const d = e.body?.days;
  return a !== undefined && d !== undefined
    ? `This customer has Rs ${money(a)} overdue, the oldest for ${d} day${Number(d) === 1 ? '' : 's'}.`
    : `${e.message}.`;
};

/** The print page needs the bearer token, which a plain link cannot send: fetch it and open the HTML as a blob. */
async function openPrint(invoiceId) {
  const r = await fetch(`${config.apiBase}/sales/invoices/${invoiceId}/print`, { headers: { Authorization: `Bearer ${await accessToken()}` } });
  if (!r.ok) throw new Error(`could not load the invoice (${r.status})`);
  const url = URL.createObjectURL(new Blob([await r.text()], { type: 'text/html' }));
  window.open(url, '_blank', 'noopener');
}

export async function salesPage(ctx) {
  const root = h('div');
  const can = (p) => ctx.perms.includes(p);
  const lookups = {};
  const lookup = async () => {
    const [branches, warehouses, products, modes] = await Promise.all([
      api('GET', '/branches'),
      api('GET', '/warehouses'),
      can('product.view') ? api('GET', '/products?limit=500') : { items: [] },
      api('GET', '/settings/payment-modes').catch(() => null), // null: could not be read, which is not the same as none being on
    ]);
    Object.assign(lookups, {
      branches: branches.items.filter((b) => b.status === 'ACTIVE'),
      warehouses: warehouses.items.filter((w) => w.status === 'ACTIVE' && w.sellable),
      products: products.items ?? [],
      modes: (modes?.items ?? []).filter((m) => m.enabled && m.code !== 'CREDIT'),
      noPaymentMode: Boolean(modes) && !(modes.items ?? []).some((m) => m.enabled && m.code !== 'CREDIT'),
    });
  };
  const tabs = [
    ['dashboard', 'Dashboard', can('reports.sales')],
    ['counter', 'Counter', can('sales.pos.use')],
    ['invoices', 'Invoices', can('sales.view')],
    ['customers', 'Customers', can('customer.view')],
    ['receipts', 'Receipts & dues', can('customer.ledger.view')],
    ['shifts', 'Shifts & day-end', can('pos.shift')],
    ['reports', 'Reports', can('reports.sales')],
  ].filter((t) => t[2]);
  const handed = peekHandoff();
  if (handed?.tab && tabs.some((t) => t[0] === handed.tab)) tab = handed.tab;
  // a person who bills opens on the counter, not on the figures
  if (!tabs.some((t) => t[0] === tab)) tab = (tabs.find((t) => t[0] === 'counter') ?? tabs[0])?.[0] ?? 'invoices';

  const view = h('div');
  // ---- automatic day-end reminder: a countdown with Postpone, shown above every tab to people who can close the day ----------------------------------
  const banner = h('div', { class: 'dayend-banner-host', 'aria-live': 'polite' });
  let schedules = [];
  let chimed = new Set();
  const chime = () => {
    try {
      const A = window.AudioContext ?? window.webkitAudioContext;
      const c = new A();
      const o = c.createOscillator();
      o.frequency.value = 880;
      o.connect(c.destination);
      o.start();
      o.stop(c.currentTime + 0.25);
    } catch {
      /* no audio available: the banner is enough */
    }
  };
  const drawBanner = () => {
    if (!root.isConnected) return;
    const now = Date.now();
    const due = schedules.filter((s) => {
      if (!s.enabled || s.closedToday) return false;
      const minutes = Math.ceil((Date.parse(s.closeAt) - now) / 60000);
      return minutes <= s.reminderMinutes;
    });
    for (const s of due) {
      if (!chimed.has(s.branchId + s.businessDate)) {
        chimed.add(s.branchId + s.businessDate);
        chime();
      }
    }
    banner.replaceChildren(
      ...due.map((s) => {
        const minutes = Math.ceil((Date.parse(s.closeAt) - now) / 60000);
        const held = s.postponedUntil && Date.parse(s.postponedUntil) > now;
        const text = held
          ? `Day-end for ${s.branchName} is postponed until ${new Date(s.postponedUntil).toLocaleTimeString(dateLocales(), { hour: '2-digit', minute: '2-digit' })}.`
          : minutes > 0
            ? `Day-end for ${s.branchName} at ${s.closeTime} - ${minutes} minute${minutes === 1 ? '' : 's'} left. Finish the bills on the counter.`
            : s.autoClose
              ? `It is past the closing time for ${s.branchName}. The day closes automatically once every shift is closed.`
              : `It is past the closing time for ${s.branchName}. Please close the day.`;
        return h(
          'div',
          { class: 'dayend-banner', role: 'status' },
          h('strong', {}, text),
          h(
            'span',
            { class: 'row-actions' },
            action('Postpone 30 min', async () => {
              await api('POST', `/pos/day-end-schedules/${s.branchId}/postpone`, { body: { minutes: 30 } });
              toast('Day-end postponed by 30 minutes.');
              await loadBanner();
            }),
            can('pos.shift') ? h('button', { type: 'button', class: 'btn small', onClick: () => ((tab = 'shifts'), show()) }, 'Open day-end') : null,
          ),
        );
      }),
    );
  };
  const loadBanner = async () => {
    if (!can('pos.dayend') || !root.isConnected) return;
    try {
      schedules = (await api('GET', '/pos/day-end-schedules')).items;
      drawBanner();
    } catch {
      /* the banner is a convenience; the Shifts tab shows any problem */
    }
  };
  let bannerTimers = null;
  const startBanner = () => {
    if (bannerTimers || !can('pos.dayend')) return;
    const tick = setInterval(() => (root.isConnected ? drawBanner() : (clearInterval(tick), clearInterval(poll), (bannerTimers = null))), 15000);
    const poll = setInterval(() => loadBanner(), 120000);
    bannerTimers = [tick, poll];
  };
  const show = async () => {
    nav.replaceChildren(
      ...tabs.map(([k, label]) =>
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: `tab${k === tab ? ' on' : ''}`,
            'aria-selected': k === tab ? 'true' : 'false',
            onClick: () => ((tab = k), show()),
          },
          label,
        ),
      ),
    );
    view.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
    try {
      view.replaceChildren(await TABS[tab]());
    } catch (e) {
      view.replaceChildren(h('p', { class: 'form-error' }, e.message));
    }
    loadBanner();
  };
  const nav = h('div', { class: 'tabs', role: 'tablist' });

  // ---- counter (UC-111 / 112 / 114 / 116 / 117 / 121) ----------------------------------------------------------------------------------------
  const cart = { branchId: '', warehouseId: '', customer: null, lines: [], tenders: [], key: null, billDiscountPct: '', reservation: null }; // reservation: stock held for this customer that this bill takes (UC-082)
  const counter = async () => {
    if (!lookups.products) await lookup();
    cart.branchId ||= lookups.branches[0]?.id ?? '';
    // the counter sells from one warehouse of the branch; the cashier picks it when the branch has more than one
    const whPick = h('select', { 'aria-label': 'Sell from' });
    const drawWarehouses = () => {
      const list = branchWarehouses(lookups.warehouses, cart.branchId);
      cart.warehouseId = chooseWarehouse(list, cart.warehouseId);
      whPick.replaceChildren(...list.map((w) => h('option', { value: w.id, selected: w.id === cart.warehouseId || null }, w.name)));
    };
    drawWarehouses();
    const sellFrom = () => {
      cart.lines = moveLines(cart.lines, cart.warehouseId, cart.reservation);
      for (const l of cart.lines) l.stockText = undefined; // the other warehouse holds other stock
      cart.key = null;
      drawLines();
      preview();
    };
    whPick.addEventListener('change', () => ((cart.warehouseId = whPick.value), sellFrom()));
    const totals = h('div', { class: 'card counter-bill' });
    let pay = async () => {}; // set below; the button is drawn first so the cart can switch it off while it is empty
    const payBtn = action('Pay & finalize (F10)', () => pay(), { cls: 'btn primary' });
    const linesHost = h('div');
    let previewSeq = 0; // only the newest answer may draw the total: a slow older reply must not overwrite it
    const preview = async () => {
      const mine = ++previewSeq;
      if (!cart.lines.length) return totals.replaceChildren(h('p', { class: 'muted' }, 'Add products to see the bill.'));
      // say so at once if a quantity is not usable, instead of leaving the previous totals on screen until the server answers
      const badLine = cart.lines.findIndex((l) => !(Number(l.qty) > 0));
      if (badLine >= 0) return totals.replaceChildren(h('p', { class: 'form-error' }, `Line ${badLine + 1}: quantity must be greater than 0`));
      totals.classList.add('stale'); // the numbers shown are the last answer until the new one arrives
      totals.setAttribute('aria-busy', 'true');
      try {
        const p = await api('POST', '/sales/invoices/preview', { body: command(false) });
        if (mine !== previewSeq) return;
        // the bill in words with the rupee sign (AUX-146), and each line's rate and amount next to it (AUX-147)
        const b = billSummary(p);
        totals.replaceChildren(
          h('div', { class: 'bill-type muted' }, b.heading),
          h(
            'dl',
            { class: 'bill-rows' },
            b.rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
          ),
          h('div', { class: 'bill-total' }, h('span', {}, 'Total'), h('strong', {}, b.total)),
        );
        p.lines.forEach((pl, i) => cart.lines[i]?.figures?.(lineFigures(pl)));
        cart.total = p.totals.total;
      } catch (e) {
        if (mine === previewSeq) totals.replaceChildren(h('p', { class: 'form-error' }, e.message));
      } finally {
        if (mine === previewSeq) {
          totals.classList.remove('stale');
          totals.removeAttribute('aria-busy');
        }
      }
    };
    const command = (withKey) => {
      const body = {
        branchId: cart.branchId,
        invoiceDate: today(),
        ...(cart.customer ? { customerId: cart.customer.id } : {}),
        ...(cart.billDiscountPct ? { billDiscountPct: cart.billDiscountPct } : {}),
        lines: cart.lines.map((l) => ({
          skuId: l.skuId,
          warehouseId: l.warehouseId,
          qty: l.qty,
          ...(l.unitPrice ? { unitPrice: l.unitPrice } : {}),
          ...(l.discountPct ? { discountPct: l.discountPct } : {}),
          ...(l.crop ? { crop: l.crop, targetPest: l.targetPest, dose: l.dose } : {}),
        })),
      };
      if (withKey) body.tenders = cart.tenders.map((t) => ({ mode: t.mode, amount: t.amount, ...(t.reference ? { reference: t.reference } : {}) }));
      if (withKey && cart.reservation) body.reservationId = cart.reservation.id; // the server checks that it is active, unexpired and for a product and warehouse on this bill
      return body;
    };
    // a line's rate and amount come from the server's preview; the cells are filled in place so typing in a box is never interrupted
    const lineCell = (l, key) => {
      const cell = h('span', { class: 'num' }, l.shown?.[key] ?? '…');
      const prev = l.figures;
      l.figures = (f) => {
        prev?.(f);
        l.shown = f;
        cell.textContent = f[key];
      };
      return cell;
    };
    const loadStock = async (l) => {
      l.stockText = '';
      if (!can('inventory.view')) return;
      try {
        const r = await api('GET', `/inventory/stock${qs({ product: l.skuId, warehouse: l.warehouseId, limit: 50 })}`);
        const rows = (r.items ?? []).filter((x) => x.warehouseId === l.warehouseId);
        const total = rows.reduce((t, x) => t + Number(x.available ?? 0), 0);
        const first = rows.find((x) => Number(x.available) > 0 && x.batchNo);
        l.stockText = `In stock ${total.toLocaleString('en-IN')}${first ? ` · batch ${first.batchNo}${first.expiryDate ? `, expires ${fmtDate(first.expiryDate)}` : ''}` : ''}`;
      } catch {
        l.stockText = '';
      }
      if (l.stockCell) l.stockCell.textContent = l.stockText;
    };
    const drawLines = () => {
      for (const l of cart.lines) l.figures = null;
      payBtn.disabled = !cart.lines.length; // nothing to pay for yet (AUX-148)
      payBtn.title = cart.lines.length ? '' : 'Add a product first';
      linesHost.replaceChildren(
        table(
          [
            // what is in stock in the chosen warehouse, and the batch that goes first (AUX-147)
            {
              title: 'Product',
              render: (l) => {
                const note = h('div', { class: 'muted small' }, l.stockText ?? '');
                l.stockCell = note;
                if (l.stockText === undefined) loadStock(l);
                return h('span', {}, l.name, note);
              },
            },
            {
              title: 'Qty',
              // − and + beside the quantity (AUX-147)
              render: (l) =>
                stepperInput(
                  h('input', {
                    type: 'number',
                    step: 'any',
                    min: '0',
                    name: 'quantity',
                    value: l.qty,
                    style: 'width:5rem',
                    onChange: (e) => ((l.qty = e.target.value), (cart.key = null), preview()),
                  }),
                ).box,
            },
            { title: 'Rate', render: (l) => lineCell(l, 'rate') },
            {
              title: 'Price override',
              render: (l) =>
                h('input', {
                  type: 'number',
                  step: 'any',
                  min: '0',
                  value: l.unitPrice ?? '',
                  style: 'width:6rem',
                  onChange: (e) => ((l.unitPrice = e.target.value), preview()),
                }),
            },
            {
              title: 'Disc %',
              render: (l) =>
                h('input', {
                  type: 'number',
                  step: 'any',
                  min: '0',
                  max: '100',
                  value: l.discountPct ?? '',
                  style: 'width:5rem',
                  onChange: (e) => ((l.discountPct = e.target.value), preview()),
                }),
            },
            { title: 'Amount', render: (l) => lineCell(l, 'amount') },
            {
              title: '',
              render: (l) =>
                h(
                  'button',
                  { class: 'btn small', onClick: () => ((cart.lines = cart.lines.filter((x) => x !== l)), dropReservationIfGone(), drawLines(), preview()) },
                  'Remove',
                ),
            },
          ],
          cart.lines,
          'The cart is empty.',
        ),
      );
    };
    // type a name or code (or scan a barcode that types the code) and press Enter, instead of scrolling one long list (AUX-145)
    const productPick = h('select', { 'aria-label': 'Add a product' }, [
      h('option', { value: '' }, 'Search or scan a product (name or code)…'),
      ...lookups.products.map((p) => h('option', { value: p.id }, `${p.code} - ${p.name}`)),
    ]);
    const productSearch = searchableSelect(productPick, { placeholder: 'Search or scan a product (name or code)…' });
    productSearch.box.classList.add('counter-search');
    productPick.addEventListener('change', () => {
      const p = lookups.products.find((x) => x.id === productPick.value);
      if (!p) return;
      cart.lines.push({ skuId: p.id, name: `${p.code} ${p.name}`, warehouseId: cart.warehouseId, qty: '1' });
      productPick.value = '';
      productPick.dispatchEvent(new Event('change'));
      drawLines();
      preview();
      productSearch.text.focus();
    });
    const custLabel = h('span');
    // UC-082: sell from stock reserved for this customer. The held product goes on the bill with the reserved quantity; the reservation is given back and consumed in the same transaction as the invoice.
    const resLabel = h('span');
    const showReservation = () =>
      resLabel.replaceChildren(
        cart.reservation
          ? h(
              'span',
              {},
              badge(`Using reservation ${cart.reservation.number}`, 'ok'),
              ' ',
              h('button', { class: 'btn small', onClick: () => ((cart.reservation = null), (cart.key = null), showReservation()) }, 'Do not use it'),
            )
          : '',
      );
    const dropReservationIfGone = () => {
      const r = cart.reservation;
      if (r && !cart.lines.some((l) => l.skuId === r.skuId && l.warehouseId === r.warehouseId)) {
        cart.reservation = null; // the bill no longer has the held product, so the reservation can not be used for it
        showReservation();
      }
    };
    const useReservation = async () => {
      const r = await api('GET', `/inventory/reservations${qs({ status: 'ACTIVE', limit: 200 })}`);
      const mine = (Array.isArray(r) ? r : (r.items ?? [])).filter((x) => x.branchId === cart.branchId && new Date(x.expiresAt).getTime() > Date.now());
      if (!mine.length) throw new Error('No active reservation for this branch.');
      const label = (x) => {
        const p = lookups.products.find((q) => q.id === x.skuId);
        return `${x.number} - ${p ? p.name : (x.skuCode ?? 'product')} x ${Number(x.qty)} - until ${new Date(x.expiresAt).toLocaleString()}${x.note ? ` - ${x.note}` : ''}`;
      };
      const v = await formDialog({
        title: 'Sell from reserved stock',
        intro:
          'The reserved product and quantity are put on the bill (you can change the quantity). The reservation is used up when the bill is finalized, and the rest of the stock it held goes back to available.',
        fields: [{ name: 'id', label: 'Reservation', type: 'select', required: true, options: mine.map((x) => ({ value: x.id, label: label(x) })) }],
        submitLabel: 'Use this reservation',
        submit: async () => {},
      });
      if (v === null) return;
      const x = mine.find((q) => q.id === v.id);
      const p = lookups.products.find((q) => q.id === x.skuId);
      cart.reservation = { id: x.id, number: x.number, skuId: x.skuId, warehouseId: x.warehouseId };
      if (!cart.lines.some((l) => l.skuId === x.skuId && l.warehouseId === x.warehouseId))
        cart.lines.push({ skuId: x.skuId, name: p ? `${p.code} ${p.name}` : (x.skuCode ?? x.skuId), warehouseId: x.warehouseId, qty: String(Number(x.qty)) });
      cart.key = null;
      showReservation();
      drawLines();
      preview();
    };
    // UC-172: the hold badge in the counter - credit sales are refused for this customer, cash sales are not
    const showCustomer = () =>
      custLabel.replaceChildren(
        cart.customer ? `${cart.customer.name} (${cart.customer.mobile ?? '-'}) ` : 'Walk-in customer',
        cart.customer?.creditHold ? badge('CREDIT HOLD - cash only', 'bad') : '',
      );
    showCustomer();
    showReservation();
    const pickCustomer = async () => {
      const v = await formDialog({
        title: 'Customer',
        intro: 'Search by mobile, name or village. Leave empty for a walk-in sale.',
        fields: [{ name: 'q', label: 'Search' }],
        submitLabel: 'Search',
        submit: async () => {},
      });
      if (v === null) return;
      if (!v.q) {
        cart.customer = null;
        showCustomer();
        return preview();
      }
      const r = await api('GET', `/customers${qs({ q: v.q, status: 'ACTIVE', limit: 8 })}`);
      const pick = await formDialog({
        title: r.items.length ? 'Choose a customer' : 'Not found - add a quick customer',
        fields: r.items.length
          ? [{ name: 'id', label: 'Customer', type: 'select', options: opt(r.items, 'id', (c) => `${c.name} - ${c.mobile ?? ''} - ${c.village ?? ''}`) }]
          : [
              { name: 'name', label: 'Name', required: true },
              { name: 'mobile', label: 'Mobile (10 digits, starts 6-9)', required: true },
              { name: 'village', label: 'Village', required: true },
            ],
        submit: async (x) => {
          if (r.items.length) cart.customer = r.items.find((c) => c.id === x.id);
          else cart.customer = await api('POST', '/customers/quick', { body: x });
        },
      });
      if (pick !== null) {
        showCustomer();
        preview();
      }
    };
    pay = async () => {
      if (!cart.lines.length) throw new Error('The cart is empty.');
      await preview();
      const modeFields = lookups.modes.map((m) => ({ name: m.code, label: `${m.code} amount`, type: 'number' }));
      // UC-135: a registered customer may pay part of the bill with loyalty points. The server checks that redemption is switched on, the balance and the cap, and never trusts this screen.
      const loyalty = cart.customer ? await api('GET', `/customers/${cart.customer.id}/loyalty`).catch(() => null) : null;
      const pointFields =
        loyalty && loyalty.points > 0
          ? [
              {
                name: 'redeemPoints',
                label: 'Redeem loyalty points',
                type: 'number',
                step: '1',
                attrs: { min: '0', max: String(loyalty.points) },
                hint: `Balance ${loyalty.points} points. Points are worth what the franchise has set, and pay at most the franchise's share of the bill.`,
              },
            ]
          : [];
      const v = await formDialog({
        title: `Payment - total ${money(cart.total)}`,
        intro: cart.customer
          ? 'Anything not paid goes to the customer on credit (within the limit).'
          : 'A walk-in sale must be paid in full. Cash above the total is returned as change.',
        fields: [...pointFields, ...modeFields, { name: 'ref', label: 'UPI / card reference' }],
        submitLabel: 'Finalize bill',
        submit: async (x) => {
          cart.tenders = lookups.modes
            .filter((m) => x[m.code])
            .map((m) => ({ mode: m.code, amount: x[m.code], ...(m.code !== 'CASH' && x.ref ? { reference: x.ref } : {}) }));
          cart.key ||= crypto.randomUUID(); // a retry of this bill reuses the key: never two invoices
          const body = command(true);
          const points = Math.trunc(Number(x.redeemPoints));
          if (x.redeemPoints) {
            if (!Number.isInteger(Number(x.redeemPoints)) || points < 1) throw new Error('Points must be a whole number, at least 1.');
            body.redeemPoints = points;
          }
          const send = () => api('POST', '/sales/invoices', { body, headers: { 'Idempotency-Key': cart.key } });
          let r;
          try {
            r = await send();
          } catch (e) {
            // UC-117: new credit for a customer with an overdue item needs the override right, a reason, and one explicit confirmation. The same key is reused, so nothing posts twice.
            const code = e.body?.code ?? e.body?.title;
            if (code === 'CREDIT_OVERDUE' && can('sales.credit.override')) {
              const why = await formDialog({
                title: 'Customer has overdue dues',
                intro: `${overdueText(e)} Selling more on credit needs the credit override right and a reason.`,
                fields: [{ name: 'reason', label: 'Reason', required: true, attrs: { minlength: '3', maxlength: '500' } }],
                submitLabel: 'Continue',
                submit: async () => {},
              });
              if (why === null) throw e;
              body.creditOverrideReason = why.reason;
              try {
                r = await send();
              } catch (e2) {
                if ((e2.body?.code ?? e2.body?.title) !== 'CREDIT_OVERDUE_CONFIRM_REQUIRED') throw e2;
                if (
                  !(await confirmDialog(
                    'Sell on credit to an overdue customer?',
                    `${overdueText(e2)} Confirm to sell on credit anyway. This is recorded with your reason.`,
                    'Yes, sell on credit',
                  ))
                )
                  throw e2;
                body.confirmOverdue = true;
                r = await send();
              }
            } else throw e;
          }
          toast(
            `Invoice ${r.number} - total ${money(r.total)}${body.redeemPoints ? `, ${body.redeemPoints} points redeemed` : ''}${Number(r.changeDue) ? `, change ${money(r.changeDue)}` : ''}${Number(r.creditAmount) ? `, on credit ${money(r.creditAmount)}` : ''}`,
          );
          if (can('sales.invoice.print')) await openPrint(r.invoiceId).catch((e) => toast(e.message, 'err'));
          Object.assign(cart, { customer: null, lines: [], tenders: [], key: null, billDiscountPct: '', reservation: null });
        },
      });
      if (v !== null) await show();
    };
    const hold = async () => {
      const v = await formDialog({
        title: 'Hold this bill',
        fields: [{ name: 'label', label: 'Label (e.g. customer name)', required: true }],
        submit: async (x) => api('POST', '/sales/held', { body: { branchId: cart.branchId, label: x.label, cart: command(false) } }),
      });
      if (v !== null) {
        Object.assign(cart, { customer: null, lines: [], key: null, billDiscountPct: '', reservation: null }); // the next sale must not inherit this bill's discount
        await show();
      }
    };
    const held = await api('GET', `/sales/held${qs({ branchId: cart.branchId })}`);
    drawLines();
    setTimeout(() => productSearch.text.isConnected && productSearch.text.focus(), 0);
    preview();
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'actions' },
        h(
          'select',
          { onChange: (e) => ((cart.branchId = e.target.value), (cart.reservation = null), showReservation(), drawWarehouses(), sellFrom()) },
          opt(lookups.branches, 'id', (b) => b.name).map((o) => h('option', { value: o.value, selected: o.value === cart.branchId || null }, o.label)),
        ),
        h('label', { class: 'counter-from' }, h('span', {}, 'Sell from'), ' ', whPick),
        custLabel,
        h('button', { class: 'btn small', onClick: pickCustomer }, 'Customer (F4)'),
        can('inventory.view') ? action('Reserved stock', useReservation) : null,
        resLabel,
      ),
      lookups.noPaymentMode
        ? h(
            'div',
            { class: 'notice-bar', role: 'note' },
            h('span', {}, 'No payment mode is enabled, so money cannot be taken for a bill.'),
            can('org.payment_mode.manage')
              ? h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn primary small',
                    onClick: () => {
                      sessionStorage.setItem('agro360.settingsTab', 'payments');
                      location.hash = '#/settings';
                    },
                  },
                  'Open payment settings',
                )
              : h('span', {}, 'Ask your administrator to enable one.'),
          )
        : null,
      productSearch.box,
      linesHost,
      h(
        'label',
        { class: 'field counter-discount' },
        h('span', {}, 'Bill discount %'),
        h('input', {
          type: 'number',
          step: 'any',
          min: '0',
          max: '100',
          value: cart.billDiscountPct,
          onChange: (e) => ((cart.billDiscountPct = e.target.value), preview()),
        }),
      ),
      totals,
      h('div', { class: 'actions' }, payBtn, action('Hold', hold)),
      held.items.length
        ? h(
            'div',
            {},
            h('h3', {}, 'Held bills'),
            table(
              [
                { title: 'Label', render: (x) => x.label },
                { title: 'Held', render: (x) => new Date(x.created_at).toLocaleTimeString() },
                {
                  title: '',
                  render: (x) =>
                    action(
                      'Resume',
                      async () => {
                        const r = await api('GET', `/sales/held/${x.id}`);
                        cart.lines = (r.cart.lines ?? []).map((l) => ({ ...l, name: lookups.products.find((p) => p.id === l.skuId)?.name ?? l.skuId }));
                        cart.warehouseId = cart.lines[0]?.warehouseId ?? cart.warehouseId; // a resumed bill shows the warehouse it was held with
                        // the customer and the bill discount belong to the held bill: a credit sale must not turn into a walk-in sale
                        cart.billDiscountPct = r.cart.billDiscountPct ?? '';
                        cart.customer = null;
                        if (r.cart.customerId) {
                          const c = await api('GET', `/customers/${r.cart.customerId}`).catch(() => null);
                          cart.customer = { id: r.cart.customerId, name: c?.name ?? 'Customer', mobile: c?.mobile ?? '' };
                        }
                        await api('DELETE', `/sales/held/${x.id}`);
                        if (r.problem) toast(r.problem, 'err');
                      },
                      { after: show },
                    ),
                },
              ],
              held.items,
            ),
          )
        : null,
    );
  };

  // ---- invoices (UC-120 / 127 / 128) ---------------------------------------------------------------------------------------------------------
  /** The Cancel flow of an invoice (reason asked, number kept as CANCELLED, stock and accounts reversed). Also what "Delete" does: a finalized invoice is never erased. */
  const cancelInvoiceFlow = async (i) => {
    const v = await formDialog({
      title: `Delete ${i.number}`,
      intro:
        'A finalized invoice cannot be erased (GST). Deleting it cancels it: the number is kept with status Cancelled, and stock and accounts are reversed.',
      fields: [{ name: 'reason', label: 'Reason', required: true }],
      submitLabel: 'Delete invoice',
      submit: async (x) => api('POST', `/sales/invoices/${i.id}/cancel`, { body: x }),
    });
    if (v !== null) toast('Invoice deleted (cancelled).');
    return v !== null;
  };
  const viewInvoice = async (i) => {
    const inv = await api('GET', `/sales/invoices/${i.id}`);
    const lines = h(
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
            ['Product', 'Qty', 'Price', 'Discount', 'Total'].map((t) => h('th', {}, t)),
          ),
        ),
        h(
          'tbody',
          {},
          inv.lines.map((l) =>
            h(
              'tr',
              {},
              h('td', {}, `${l.skuCode} ${l.skuName}`),
              h('td', {}, String(Number(l.qty))),
              h('td', {}, money(l.unitPrice)),
              h('td', {}, money(l.discountAmount)),
              h('td', {}, money(l.lineTotal ?? l.grossAmount)),
            ),
          ),
        ),
      ),
    );
    await viewDialog(`${inv.number}`, [
      ['Status', titleCase(inv.status)],
      ['Date', inv.invoiceDate],
      ['Customer', inv.customerName ?? 'Walk-in'],
      ['Payment', inv.tenderMode],
      ['Subtotal', money(inv.subtotal)],
      ['Discount', money(inv.discountTotal)],
      ['Tax', money(inv.taxTotal)],
      ['Total', money(inv.total)],
      ['On credit', Number(inv.creditAmount) ? money(inv.creditAmount) : null],
      ['Cancel reason', inv.cancelReason],
      ['Items', lines],
    ]);
  };
  const returnFlow = async (i) => {
    const inv = await api('GET', `/sales/invoices/${i.id}`);
    const v = await formDialog({
      title: `Return against ${inv.number}`,
      fields: [
        {
          name: 'line',
          label: 'Line',
          type: 'select',
          options: opt(inv.lines, 'id', (l) => `${l.skuCode} x ${Number(l.qty)} (returned ${Number(l.returned)})`),
        },
        { name: 'qty', label: 'Quantity (base unit)', type: 'number', required: true },
        { name: 'reason', label: 'Reason', required: true },
        {
          name: 'mode',
          label: 'Refund',
          type: 'select',
          options: [
            ...lookups.modes.map((m) => ({ value: m.code, label: m.code })),
            ...(inv.customerId ? [{ value: 'CREDIT_TO_ACCOUNT', label: 'Credit to account' }] : []),
          ],
        },
        {
          name: 'damaged',
          label: 'Goods are damaged',
          type: 'select',
          options: [
            { value: 'no', label: 'No - back to stock' },
            { value: 'yes', label: 'Yes - damaged warehouse' },
          ],
        },
      ],
      submit: async (x) =>
        api('POST', '/sales/returns', {
          body: {
            invoiceId: inv.id,
            returnDate: today(),
            reason: x.reason,
            refundMode: x.mode,
            lines: [{ invoiceLineId: x.line, qty: x.qty, toDamaged: x.damaged === 'yes' }],
          },
        }),
    });
    if (v !== null) toast('Credit note issued.');
  };
  // how a bill was paid, the same split the Home dashboard's "How customers paid" uses: any credit part, any UPI / card / bank part, and what is left is cash
  const paidKinds = (i) => {
    const total = Number(i.total) || 0;
    const credit = Math.min(Number(i.creditAmount) || 0, total);
    const digital = /(upi|card|bank|neft|rtgs|imps|wallet|online|qr|cheque)/i.test(String(i.tenderMode ?? ''));
    const kinds = [];
    if (credit > 0) kinds.push('CREDIT');
    if (digital && total - credit > 0) kinds.push('DIGITAL');
    if (!digital && total - credit > 0) kinds.push('CASH');
    return kinds;
  };
  let autoOpen = handed?.openNumber ?? null; // a click on a bill number on the Home dashboard opens that bill once
  // Two ways to see the same invoices, chosen by the person and remembered on this device: the plain list, or the board with cards and filters
  const LAYOUT_KEY = 'agro360.sales.invoiceLayout';
  let layout = 'list';
  try {
    if (localStorage.getItem(LAYOUT_KEY) === 'board') layout = 'board';
  } catch {
    /* blocked storage: the list */
  }
  const chooseLayout = (key) => {
    layout = key;
    try {
      localStorage.setItem(LAYOUT_KEY, key);
    } catch {
      /* not remembered */
    }
    return show();
  };
  // one button switches the view, so there is no second row of tabs under the page tabs (AUX-149)
  const layoutSwitch = (shown) =>
    h(
      'div',
      { class: 'view-toggle' },
      h(
        'button',
        { type: 'button', class: 'btn small', onClick: () => chooseLayout(shown === 'list' ? 'board' : 'list') },
        shown === 'list' ? 'Show as dashboard' : 'Show as list',
      ),
    );
  const invoices = async () => {
    // arriving from a link that carries a search or a bill to open uses the list, which understands it
    const arrived = autoOpen || peekHandoff();
    const shown = arrived ? 'list' : layout;
    const body = shown === 'board' ? await invoiceBoardView() : await invoiceList();
    return h('div', {}, layoutSwitch(shown), body);
  };
  const invoiceBoardView = async () => {
    if (!lookups.modes) await lookup();
    return invoiceBoard({
      today: today(),
      view: viewInvoice,
      branchName: (id) => lookups.branches.find((b) => b.id === id)?.name,
      create: can('sales.pos.use') ? () => ((tab = 'counter'), show()) : null,
      menu: (i) =>
        [
          can('sales.invoice.print') ? { label: 'Print', run: () => openPrint(i.id) } : null,
          can('finance.account.view') && i.status !== 'DRAFT'
            ? { label: 'Entries', run: () => showEntries({ sourceType: 'sales.invoice', sourceId: i.id }) }
            : null,
          can('sales.return') && i.status === 'FINALIZED' ? { label: 'Return', run: async () => (await returnFlow(i), await show()) } : null,
          can('sales.invoice.cancel') && i.status === 'FINALIZED'
            ? { label: 'Delete', danger: true, run: async () => (await cancelInvoiceFlow(i)) && (await show()) }
            : null,
        ].filter(Boolean),
    });
  };
  const invoiceList = async () => {
    if (!lookups.modes) await lookup();
    const r = await api('GET', `/sales/invoices${qs({ limit: 100 })}`);
    const want = autoOpen && r.items.find((x) => x.number === autoOpen);
    autoOpen = null;
    if (want) setTimeout(() => viewInvoice(want).catch((e) => toast(e.message, 'err')), 0);
    return filteredTable({
      name: 'sales-invoices',
      rows: r.items,
      empty: 'No invoices yet.',
      searchPlaceholder: 'Search by number, customer, amount...',
      filters: [
        { label: 'All statuses', options: [...new Set(r.items.map((i) => i.status))].map((s) => [s, titleCase(s)]), test: (i, v) => i.status === v },
        {
          key: 'paidBy',
          label: 'Paid by (all)',
          options: [
            ['CASH', 'Cash'],
            ['DIGITAL', 'UPI / card / bank'],
            ['CREDIT', 'On credit'],
          ],
          test: (i, v) => paidKinds(i).includes(v),
        },
      ],
      columns: [
        { title: 'Number', render: (i) => i.number },
        { title: 'Date', render: (i) => i.invoiceDate },
        { title: 'Customer', render: (i) => i.customerName ?? 'Walk-in' },
        { title: 'Total', render: (i) => money(i.total) },
        {
          title: 'Paid by',
          render: (i) =>
            paidKinds(i)
              .map((k) => ({ CASH: 'Cash', DIGITAL: 'UPI / card / bank', CREDIT: 'Credit' })[k] ?? k)
              .join(', ') || '-',
        },
        { title: 'Credit', render: (i) => (Number(i.creditAmount) ? money(i.creditAmount) : '') },
        { title: 'Status', render: (i) => st(i.status) },
        {
          heading: 'Actions',
          render: (i) =>
            actionGroup(
              rowBtns([
                { label: 'View', run: () => viewInvoice(i) },
                { label: 'Edit', disabled: true, why: 'A finalized invoice cannot be edited. Use Return for a correction, or Delete to cancel it.' },
                {
                  label: 'Delete',
                  danger: true,
                  disabled: !can('sales.invoice.cancel') || i.status !== 'FINALIZED',
                  why: i.status !== 'FINALIZED' ? 'Only a finalized invoice can be deleted (cancelled)' : 'You need the sales.invoice.cancel permission',
                  run: async () => {
                    if (await cancelInvoiceFlow(i)) await show();
                  },
                },
              ]),
              h(
                'span',
                { class: 'row-actions' },
                can('sales.invoice.print') ? action('Print', () => openPrint(i.id)) : null,
                can('finance.account.view') && i.status !== 'DRAFT'
                  ? action('Entries', () => showEntries({ sourceType: 'sales.invoice', sourceId: i.id }))
                  : null,
                can('sales.return') && i.status === 'FINALIZED' ? action('Return', () => returnFlow(i), { after: show }) : null,
              ),
            ),
        },
      ],
    });
  };

  // ---- customers (UC-141 / 144 / 161) ---------------------------------------------------------------------------------------------------------
  const customers = async () => {
    const r = await api('GET', '/customers?limit=200');
    const form = (c) => ({
      title: c ? `Edit ${c.name}` : 'New customer',
      fields: [
        { name: 'name', label: 'Name', required: true, value: c?.name },
        { name: 'mobile', label: 'Mobile (10 digits, starts 6-9)', required: true, value: c?.mobile },
        { name: 'village', label: 'Village', value: c?.village },
        { name: 'gstin', label: 'GSTIN (business customers)', value: c?.gstin },
      ],
      submit: async (x) => {
        const body = Object.fromEntries(Object.entries(x).filter(([, v]) => v !== ''));
        if (c) await api('PATCH', `/customers/${c.id}`, { body, version: c.version });
        else await api('POST', '/customers', { body });
      },
    });
    const credit = async (c) => {
      const d = await api('GET', `/customers/${c.id}/credit`);
      const a = d.account;
      await formDialog({
        title: `Credit - ${c.name}`,
        intro: `Limit ${money(a.creditLimit)}, outstanding ${money(a.outstanding)}, available ${money(a.available)}${a.hold ? ` - ON HOLD: ${a.holdReason}` : ''}`,
        fields: can('credit.limit.manage') ? [{ name: 'creditLimit', label: 'New credit limit (0 = cash only)', type: 'number', value: a.creditLimit }] : [],
        submitLabel: 'Set limit',
        submit: async (x) =>
          can('credit.limit.manage') && api('PUT', `/customers/${c.id}/credit-limit`, { body: { creditLimit: x.creditLimit }, version: a.version }),
      });
    };
    return h(
      'div',
      {},
      can('customer.create') ? action('New customer', async () => void (await formDialog(form())), { cls: 'btn primary', after: show }) : null,
      filteredTable({
        name: 'sales-customers',
        rows: r.items,
        empty: 'No customers yet.',
        searchPlaceholder: 'Search by name, mobile, village...',
        filters: [
          {
            label: 'All statuses',
            options: [
              ['ACTIVE', 'Active'],
              ['INACTIVE', 'Inactive'],
            ],
            test: (c, v) => c.status === v,
          },
        ],
        columns: [
          { title: 'Code', render: (c) => c.code },
          { title: 'Name', render: (c) => c.name },
          { title: 'Mobile', render: (c) => c.mobile ?? '' },
          { title: 'Village', render: (c) => c.village ?? '' },
          { title: 'Category', render: (c) => c.categoryName ?? '' },
          { title: 'Status', render: (c) => st(c.status) },
          {
            heading: 'Actions',
            render: (c) =>
              rowBtns([
                { label: 'View', run: () => (location.hash = `#/customers/${c.id}`) },
                can('customer.update')
                  ? {
                      label: 'Edit',
                      run: async () => {
                        if (await formDialog(form(c))) await show();
                      },
                    }
                  : null,
                can('customer.ledger.view') ? { label: 'Credit', run: () => credit(c) } : null,
                {
                  label: 'Delete',
                  danger: true,
                  disabled: !can('customer.update') || c.status !== 'ACTIVE',
                  why: c.status !== 'ACTIVE' ? 'Already inactive' : 'You need the customer.update permission',
                  run: async () => {
                    if (
                      !(await confirmDialog(
                        'Delete customer?',
                        `${c.name} will be made inactive: they can no longer be billed, but their invoices, dues and history stay on record. Switch them on again from the customer page.`,
                        'Delete',
                      ))
                    )
                      return;
                    await api('POST', `/customers/${c.id}/status`, { body: { status: 'INACTIVE' } });
                    toast('Customer made inactive.');
                    await show();
                  },
                },
              ]),
          },
        ],
      }),
    );
  };

  // ---- receipts and ageing (UC-164 / 165 / 167) -----------------------------------------------------------------------------------------------
  const receipts = async () => {
    if (!lookups.modes) await lookup();
    const [r, aging] = await Promise.all([api('GET', '/receipts?limit=200'), can('reports.receivables') ? api('GET', '/reports/receivables/aging') : null]);
    const record = async () => {
      const cs = await api('GET', '/customers?status=ACTIVE&limit=500');
      const v = await formDialog({
        title: 'Receive payment',
        intro: 'Allocated to the oldest dues first; the rest stays on account.',
        fields: [
          { name: 'customerId', label: 'Customer', type: 'select', required: true, options: opt(cs.items, 'id', (c) => `${c.name} - ${c.mobile ?? ''}`) },
          { name: 'branchId', label: 'Branch', type: 'select', required: true, options: opt(lookups.branches, 'id', (b) => b.name) },
          { name: 'modeCode', label: 'Mode', type: 'select', required: true, options: lookups.modes.map((m) => ({ value: m.code, label: m.code })) },
          { name: 'amount', label: 'Amount', type: 'number', required: true },
          { name: 'reference', label: 'Reference (UPI / card / transfer)' },
          { name: 'chequeNo', label: 'Cheque number', hint: 'Only for a cheque payment' },
          { name: 'chequeBank', label: 'Cheque bank', hint: 'Only for a cheque payment' },
          { name: 'chequeDate', label: 'Cheque date', type: 'date', hint: 'Only for a cheque payment' },
        ],
        // blank optional boxes are left out, so a cash receipt never carries an empty cheque date
        submit: async (x) => {
          if (x.modeCode === 'CHEQUE' && (!x.chequeNo || !x.chequeBank || !x.chequeDate))
            throw new Error('For a cheque payment, enter the cheque number, the bank and the cheque date. It then appears under Collections > Cheques.');
          return api('POST', '/receipts', { body: { ...Object.fromEntries(Object.entries(x).filter(([, y]) => y !== '')), receiptDate: today() } });
        },
      });
      if (v !== null) toast('Receipt recorded.');
    };
    const viewReceipt = async (x) => {
      const d = await api('GET', `/receipts/${x.id}`);
      const alloc = (d.allocations ?? []).length
        ? h(
            'ul',
            {},
            d.allocations.map((a) => h('li', {}, `${a.docNumber ?? a.number ?? ''} - ${money(a.amount)}`)),
          )
        : null;
      await viewDialog(d.number, [
        ['Date', d.receiptDate],
        ['Customer', x.customerName],
        ['Mode', d.modeCode],
        ['Reference', d.reference],
        ['Amount', money(d.amount)],
        ['Paid against dues', money(d.allocated)],
        ['On account (advance)', Number(d.onAccount) ? money(d.onAccount) : null],
        ['Cheque', d.cheque ? `${d.cheque.chequeNo} ${d.cheque.bank ?? ''} ${d.cheque.chequeDate ?? ''} - ${titleCase(d.cheque.status)}` : null],
        ['State', d.status === 'VOID' ? 'Cheque bounced' : 'Active'],
        ['Allocations', alloc],
      ]);
    };
    const allocateFlow = async (x) => {
      if (
        !(await confirmDialog(
          'Allocate advance',
          `The ${money(x.onAccount)} on account from ${x.number} will be set against this customer's oldest dues.`,
          'Allocate',
        ))
      )
        return;
      await api('POST', `/receipts/${x.id}/allocate`, { body: {} });
      toast('Allocated to the oldest dues.');
      await show();
    };
    return h(
      'div',
      {},
      can('receipt.create') ? action('Receive payment', record, { cls: 'btn primary', after: show }) : null,
      aging
        ? h(
            'div',
            {},
            h('h3', {}, 'Receivables ageing'),
            filteredTable({
              name: 'sales-ageing',
              rows: aging.rows,
              empty: 'No dues.',
              searchPlaceholder: 'Search by customer...',
              columns: [
                { title: 'Customer', render: (x) => x.customerName },
                ...['NOT_DUE', '0-30', '31-60', '61-90', '91-180', '180+'].map((b) => ({ title: b.replace('_', ' '), render: (x) => money(x.buckets[b]) })),
                { title: 'Total', render: (x) => money(x.total) },
              ],
            }),
          )
        : null,
      h('h3', {}, 'Recent receipts'),
      filteredTable({
        name: 'sales-receipts',
        rows: r.items,
        empty: 'No receipts yet.',
        searchPlaceholder: 'Search by receipt number, customer, mode...',
        filters: [
          { label: 'All modes', options: [...new Set(r.items.map((x) => x.modeCode))].map((m) => [m, m]), test: (x, v) => x.modeCode === v },
          {
            label: 'Any state',
            options: [
              ['ACTIVE', 'Active'],
              ['VOID', 'Cheque bounced'],
            ],
            test: (x, v) => (x.status === 'VOID' ? 'VOID' : 'ACTIVE') === v,
          },
        ],
        columns: [
          { title: 'Number', render: (x) => x.number },
          { title: 'Date', render: (x) => x.receiptDate },
          { title: 'Customer', render: (x) => x.customerName ?? '' },
          { title: 'Mode', render: (x) => x.modeCode },
          { title: 'Amount', render: (x) => money(x.amount) },
          { title: 'On account', render: (x) => (Number(x.onAccount) ? money(x.onAccount) : '') },
          { title: 'State', render: (x) => (x.status === 'VOID' ? badge('Cheque bounced', 'bad') : badge('Active', 'ok')) },
          {
            heading: 'Actions',
            render: (x) =>
              actionGroup(
                rowBtns([
                  { label: 'View', run: () => viewReceipt(x) },
                  {
                    label: 'Edit',
                    disabled: !can('receipt.allocate') || x.status === 'VOID' || !(Number(x.onAccount) > 0),
                    why: 'A receipt cannot be changed. The only correction is to set its advance (on account) against dues, and this receipt has none.',
                    run: () => allocateFlow(x),
                  },
                  {
                    label: 'Delete',
                    danger: true,
                    disabled: true,
                    why: 'A receipt is a financial record and is never erased. Use Take back allocation, or mark a cheque as bounced.',
                  },
                ]),
                can('receipt.allocate') && x.status !== 'VOID' && Number(x.allocated) > 0
                  ? action(
                      'Take back allocation',
                      async () => {
                        if (
                          !(await confirmDialog(
                            'Take back the allocation',
                            `The ${money(x.allocated)} paid against ${x.number} becomes an advance on account again. You can allocate it afresh.`,
                            'Take back',
                          ))
                        )
                          return;
                        await api('POST', `/receipts/${x.id}/unallocate`, { body: {} });
                        toast('Allocation taken back.');
                      },
                      { after: show },
                    )
                  : null,
              ),
          },
        ],
      }),
    );
  };

  // ---- shifts and day-end (UC-131 / 132) -------------------------------------------------------------------------------------------------------
  const shifts = async () => {
    if (!lookups.branches) await lookup();
    const r = await api('GET', '/pos/shifts');
    const open = async () => {
      const v = await formDialog({
        title: 'Open shift',
        fields: [
          { name: 'branchId', label: 'Branch', type: 'select', required: true, options: opt(lookups.branches, 'id', (b) => b.name) },
          { name: 'openingCash', label: 'Opening cash', type: 'number', required: true, value: '0' },
        ],
        submit: async (x) => api('POST', '/pos/shifts/open', { body: x }),
      });
      if (v !== null) toast('Shift opened.');
    };
    /** The day's figures as lines, so the person sees what they are about to close. */
    const summaryView = (p) =>
      h(
        'div',
        {},
        ...[
          `Invoices: ${p.invoices} for ${money(p.sales)} (discounts ${money(p.discounts)}, credit sales ${money(p.creditSales)})`,
          `Cancelled: ${p.cancelled} for ${money(p.cancelledValue)}; returns: ${p.returns} for ${money(p.returnsValue)}`,
          `By payment mode: ${
            Object.entries(p.byTender ?? {})
              .map(([m, v]) => `${m} ${money(v)}`)
              .join(', ') || '-'
          }`,
          `Shifts: ${p.closedShifts} closed, ${p.openShifts} open; cash difference ${money(p.cashDifference)}`,
          `Cash deposited to the bank: ${money(p.cashDeposited)} (${p.cashDeposits} voucher(s))`,
        ].map((line) => h('p', { class: 'muted' }, line)),
        h('p', { class: 'muted' }, 'All shifts of the branch must be closed. After this, invoices dated that day need the day-end override right.'),
      );
    const dayEnd = async () => {
      // Step 1: which branch and day. Step 2: the figures of that day, then the close.
      let preview = null;
      let chosen = null;
      const pick = await formDialog({
        title: 'Day-end',
        intro: 'Choose the branch and the day to see its figures before closing it.',
        fields: [
          { name: 'branchId', label: 'Branch', type: 'select', required: true, options: opt(lookups.branches, 'id', (b) => b.name) },
          { name: 'businessDate', label: 'Business date', type: 'date', value: today(), required: true },
        ],
        submitLabel: 'Show the day',
        submit: async (x) => {
          preview = (await api('GET', `/pos/day-end${qs({ branchId: x.branchId, businessDate: x.businessDate })}`)).preview;
          chosen = x;
        },
      });
      if (pick === null || !preview) return;
      const v = await formDialog({
        title: `Close ${chosen.businessDate}`,
        intro: summaryView(preview),
        fields: [{ name: 'note', label: 'Note' }],
        submitLabel: 'Close the day',
        submit: async (x) => api('POST', '/pos/day-end', { body: { ...chosen, ...(x.note ? { note: x.note } : {}) } }),
      });
      if (v !== null) toast('Day closed.');
    };
    const closedDays = can('pos.dayend') ? (await api('GET', '/pos/day-end')).items : [];
    const schedules = can('pos.dayend') ? (await api('GET', '/pos/day-end-schedules')).items : [];
    const editSchedule = async (s) => {
      const v = await formDialog({
        title: `Automatic day-end - ${s.branchName}`,
        intro:
          'At the closing time the day is closed by itself (all shifts must be closed). Before it, the counter shows a countdown to everyone on this screen.',
        fields: [
          { name: 'enabled', label: 'Automatic day-end is on', type: 'checkbox', value: s.enabled },
          { name: 'closeTime', label: 'Closing time (India time)', type: 'time', required: true, value: s.closeTime },
          {
            name: 'reminderMinutes',
            label: 'Start the reminder this many minutes before',
            type: 'number',
            value: String(s.reminderMinutes),
            attrs: { min: 0, max: 240 },
          },
          {
            name: 'mode',
            label: 'At the closing time',
            type: 'select',
            value: s.autoClose ? 'auto' : 'remind',
            options: [
              { value: 'auto', label: 'Close the day automatically' },
              { value: 'remind', label: 'Only remind (a manager closes it)' },
            ],
          },
        ],
        submit: async (x) =>
          api('PUT', `/pos/day-end-schedules/${s.branchId}`, {
            body: { enabled: x.enabled, closeTime: x.closeTime, reminderMinutes: Number(x.reminderMinutes || 0), autoClose: x.mode === 'auto' },
          }),
      });
      if (v !== null) toast('Day-end schedule saved.');
    };
    const postpone = async (s) => {
      const v = await formDialog({
        title: `Postpone day-end - ${s.branchName}`,
        intro: 'The automatic close and the alarm wait this long after the closing time. Use it when customers are still being billed.',
        fields: [{ name: 'minutes', label: 'Postpone by (minutes)', type: 'number', required: true, value: '30', attrs: { min: 5, max: 240 } }],
        submitLabel: 'Postpone',
        submit: async (x) => api('POST', `/pos/day-end-schedules/${s.branchId}/postpone`, { body: { minutes: Number(x.minutes) } }),
      });
      if (v !== null) toast('Day-end postponed.');
    };
    const viewDay = (d) =>
      viewDialog(`Closed day ${d.businessDate}`, [
        ['Branch', lookups.branches.find((b) => b.id === d.branchId)?.name],
        ['Closed', d.source === 'AUTO' ? 'Automatically at the scheduled time' : 'Manually'],
        ['Closed at', fmtDate(d.closedAt)],
        ['Invoices', d.summary?.invoices],
        ['Sales', money(d.summary?.sales)],
        ['Discounts', money(d.summary?.discounts)],
        ['Credit sales', money(d.summary?.creditSales)],
        ['Cancelled', `${d.summary?.cancelled ?? 0} for ${money(d.summary?.cancelledValue)}`],
        ['Returns', `${d.summary?.returns ?? 0} for ${money(d.summary?.returnsValue)}`],
        ['Cash difference', money(d.summary?.cashDifference)],
        ['Note', d.note],
      ]);
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'actions' },
        action('Open shift', open, { cls: 'btn primary', after: show }),
        action('Cash dashboard', () => openCashDashboard(ctx, new Map(schedules.map((s) => [s.branchId, s.branchName])))),
        can('pos.dayend') ? action('Day-end', dayEnd, { after: show }) : null,
      ),
      filteredTable({
        name: 'sales-shifts',
        rows: r.items,
        empty: 'No shifts yet.',
        searchPlaceholder: 'Search shifts...',
        filters: [{ label: 'All statuses', options: [...new Set(r.items.map((s) => s.status))].map((s) => [s, titleCase(s)]), test: (s, v) => s.status === v }],
        columns: [
          { title: 'Date', render: (s) => s.businessDate },
          { title: 'Terminal', render: (s) => s.terminal },
          { title: 'Opening', render: (s) => money(s.openingCash) },
          { title: 'Expected', render: (s) => money(s.expectedCash) },
          { title: 'Counted', render: (s) => (s.countedCash === null ? '' : money(s.countedCash)) },
          { title: 'Difference', render: (s) => (s.difference === null ? '' : money(s.difference)) },
          { title: 'Status', render: (s) => st(s.status) },
          {
            heading: 'Actions',
            render: (s) =>
              s.status === 'OPEN'
                ? action(
                    'Close',
                    async () => {
                      const v = await formDialog({
                        title: `Close shift - expected ${money(s.expectedCash)}`,
                        fields: [
                          { name: 'countedCash', label: 'Counted cash', type: 'number', required: true },
                          { name: 'note', label: 'Note (needed when there is a difference)' },
                        ],
                        submitLabel: 'Close shift',
                        submit: async (x) =>
                          api('POST', `/pos/shifts/${s.id}/close`, { body: { countedCash: x.countedCash, ...(x.note ? { note: x.note } : {}) } }),
                      });
                      if (v !== null) toast('Shift closed.');
                    },
                    { after: show },
                  )
                : '',
          },
        ],
      }),
      can('pos.dayend')
        ? h(
            'details',
            { class: 'fold' },
            h('summary', {}, 'Automatic day-end settings and closed days'),
            h('h3', {}, 'Automatic day-end'),
            h(
              'p',
              { class: 'muted' },
              'Per branch: the closing time, the reminder before it, and whether the day closes by itself. A manager can postpone it.',
            ),
            filteredTable({
              name: 'sales-dayend-schedule',
              rows: schedules,
              empty: 'No branches.',
              searchPlaceholder: 'Search branches...',
              columns: [
                { title: 'Branch', render: (s) => s.branchName },
                { title: 'Automatic day-end', render: (s) => badge(s.enabled ? 'On' : 'Off', s.enabled ? 'ok' : 'off') },
                { title: 'Closing time', render: (s) => s.closeTime },
                { title: 'Reminder', render: (s) => (s.enabled ? `${s.reminderMinutes} min before` : '') },
                { title: 'At closing time', render: (s) => (s.enabled ? (s.autoClose ? 'Closes automatically' : 'Only reminds') : '') },
                {
                  title: 'Today',
                  render: (s) =>
                    s.closedToday
                      ? 'Closed'
                      : [
                          s.postponedUntil
                            ? `Postponed to ${new Date(s.postponedUntil).toLocaleTimeString(dateLocales(), { hour: '2-digit', minute: '2-digit' })}`
                            : null,
                          s.lastResult,
                        ]
                          .filter(Boolean)
                          .join('. ') || '-',
                },
                {
                  heading: 'Actions',
                  render: (s) =>
                    rowBtns([
                      { label: 'Edit', run: async () => (await editSchedule(s), show()) },
                      {
                        label: 'Postpone',
                        disabled: !s.enabled || s.closedToday,
                        why: s.closedToday ? 'The day is already closed' : 'Switch automatic day-end on first',
                        run: async () => (await postpone(s), show()),
                      },
                    ]),
                },
              ],
            }),
            h('h3', {}, 'Closed days'),
            filteredTable({
              name: 'sales-closed-days',
              rows: closedDays,
              empty: 'No day has been closed yet.',
              searchPlaceholder: 'Search closed days...',
              filters: [
                {
                  label: 'Closed by',
                  options: [
                    ['AUTO', 'Automatically'],
                    ['MANUAL', 'Manually'],
                  ],
                  test: (d, v) => d.source === v,
                },
              ],
              columns: [
                { title: 'Date', render: (d) => d.businessDate },
                { title: 'Branch', render: (d) => lookups.branches.find((b) => b.id === d.branchId)?.name ?? '' },
                { title: 'Invoices', render: (d) => d.summary?.invoices ?? '' },
                { title: 'Sales', render: (d) => money(d.summary?.sales) },
                { title: 'Closed by', render: (d) => (d.source === 'AUTO' ? badge('Automatic', 'warn') : badge('Manual', 'ok')) },
                { title: 'Note', render: (d) => d.note ?? '' },
                {
                  heading: 'Actions',
                  render: (d) =>
                    rowBtns([
                      { label: 'View', run: () => viewDay(d) },
                      { label: 'Edit', disabled: true, why: 'A closed day is a record and cannot be edited' },
                    ]),
                },
              ],
            }),
          )
        : null,
    );
  };

  // ---- reports (UC-139) --------------------------------------------------------------------------------------------------------------------
  const reports = async () => {
    const from = today().slice(0, 8) + '01';
    const r = await api('GET', `/reports/sales-register${qs({ from, to: today() })}`);
    const tax = (x) => Number(x.cgst) + Number(x.sgst) + Number(x.igst);
    const viewRow = (x) =>
      viewDialog(`${titleCase(x.kind)} ${x.number}`, [
        ['Date', x.date],
        ['Customer', x.customerName ?? 'Walk-in'],
        ['Status', titleCase(x.status)],
        ['Taxable amount', money(x.taxable)],
        ['CGST', money(x.cgst)],
        ['SGST', money(x.sgst)],
        ['IGST', money(x.igst)],
        ['Total tax', money(tax(x))],
        ['Total', money(x.total)],
      ]);
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, `Sales register ${from} to ${today()} - cancelled documents are listed but not totalled; credit notes reduce the totals.`),
      filteredTable({
        name: 'sales-register',
        rows: r.rows,
        empty: 'No documents in this period.',
        searchPlaceholder: 'Search by type, number, customer...',
        filters: [
          { label: 'All types', options: [...new Set(r.rows.map((x) => x.kind))].map((k) => [k, titleCase(k)]), test: (x, v) => x.kind === v },
          { label: 'All statuses', options: [...new Set(r.rows.map((x) => x.status))].map((k) => [k, titleCase(k)]), test: (x, v) => x.status === v },
        ],
        columns: [
          { title: 'Type', render: (x) => titleCase(x.kind) },
          { title: 'Number', render: (x) => x.number },
          { title: 'Date', render: (x) => x.date },
          { title: 'Customer', render: (x) => x.customerName ?? 'Walk-in' },
          { title: 'Taxable', render: (x) => money(x.taxable) },
          { title: 'Tax', render: (x) => money(tax(x)) },
          { title: 'Total', render: (x) => money(x.total) },
          { title: 'Status', render: (x) => st(x.status) },
          {
            heading: 'Actions',
            render: (x) => {
              const inv = x.kind === 'INVOICE';
              return rowBtns([
                { label: 'View', run: () => viewRow(x) },
                { label: 'Edit', disabled: true, why: 'A posted document cannot be edited. Use Return for a correction.' },
                {
                  label: 'Delete',
                  danger: true,
                  disabled: !inv || !can('sales.invoice.cancel') || x.status !== 'FINALIZED',
                  why: !inv
                    ? 'A credit note cannot be deleted'
                    : x.status !== 'FINALIZED'
                      ? 'Only a finalized invoice can be deleted (cancelled)'
                      : 'You need the sales.invoice.cancel permission',
                  run: async () => {
                    if (await cancelInvoiceFlow({ id: x.id, number: x.number })) await show();
                  },
                },
              ]);
            },
          },
        ],
      }),
      h('div', { class: 'totals-line' }, [
        h('span', {}, ['Taxable ', h('strong', {}, money(r.totals.taxable))]),
        h('span', {}, ['Tax ', h('strong', {}, money(tax(r.totals)))]),
        h('span', {}, ['Total ', h('strong', {}, money(r.totals.total))]),
      ]),
    );
  };

  const TABS = {
    dashboard: () => salesDashboard(ctx, (k) => tabs.some((t) => t[0] === k) && ((tab = k), show())),
    counter,
    invoices,
    customers,
    receipts,
    shifts,
    reports,
  };
  const refresh = async () => {
    await lookup();
    await show();
    await loadBanner();
    startBanner();
  };
  root.append(page('Sales & billing', 'Counter billing with GST, split payment and credit; invoices, customers, dues and cash shifts.', banner, nav, view));
  ctx.mount(root); // the shell shows whatever the page mounts (this screen used to return it, so it never appeared)
  await refresh();
}
