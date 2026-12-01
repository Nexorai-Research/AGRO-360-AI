// M07 Sales, POS & Billing screens (UC-111..139) with the M08 customer and M09 receipt screens they need: the counter (cart, customer, split payment, live totals from the server),
// invoices (print, share, return, cancel), customers, receipts and ageing, shifts and day-end. The API authorises every call; this only hides what the user may not do.
// These screens have not been exercised in a real browser yet - see the M07 tracker (CR-48); API behaviour is covered by tests.
import { dateLocales } from '../i18n.js';
import { branchWarehouses, chooseWarehouse, moveLines } from '../counter-stock.js';
import { billSummary, lineFigures } from '../counter-bill.js';
import { availableBySku, productChoiceText } from '../counter-choices.js';
import { counterCustomer } from './counter-customer.js';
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
import { money, pctText } from '../ui.js';
import { showEntries } from './finance.js';
import { openCashDashboard } from './record-dashboards.js';
import { salesDashboard } from './sales-dashboard.js';
import { invoiceBoard } from './invoice-board.js';
import { paidWords } from '../invoice-board-model.js';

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
const CART_KEY = 'agro360.counterCart';

/** "Rs 1,050.00 is overdue, the oldest for 30 days." from the error details; the server's own sentence only when the details are missing. */
const overdueText = (e) => {
  const a = e.body?.amount;
  const d = e.body?.days;
  return a !== undefined && d !== undefined
    ? `This customer has Rs ${money(a)} overdue, the oldest for ${d} day${Number(d) === 1 ? '' : 's'}.`
    : `${e.message}.`;
};

/** The API's field names in a counter error said in words (N7): "billDiscountPct: must be from 0 to 100" -> "Bill discount %: must be from 0 to 100". */
const counterError = (msg) =>
  String(msg ?? '')
    .replace(/\bbillDiscountPct\b/g, 'Bill discount %')
    .replace(
      /\blines\[(\d+)\]\.(\w+)/g,
      (_, i, k) => `Line ${Number(i) + 1} ${{ qty: 'quantity', unitPrice: 'price', discountPct: 'discount %', warehouseId: 'warehouse' }[k] ?? k}`,
    )
    .replace(/allows at most 0 decimal places/g, 'must be a whole number')
    // amounts the server writes with four decimals ("needs 1835.0000 more") read as money
    .replace(/\b(\d+)\.(\d{2})00\b/g, (_, a, b) => Number(`${a}.${b}`).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

/** A refused bill in words: the credit-limit refusal with its figures as money (it used to read "this sale needs 1835.0000 more"), anything else with field names in words. */
const payError = (e) => {
  const code = e.body?.code ?? e.body?.title;
  const b = e.body ?? {};
  if ((code === 'CREDIT_LIMIT_EXCEEDED' || code === 'SEASON_LIMIT_EXCEEDED') && b.requested !== undefined) {
    const kind = code === 'SEASON_LIMIT_EXCEEDED' ? 'season credit limit' : 'credit limit';
    return new Error(
      `This bill puts ₹${money(b.requested)} on credit, but the ${kind} is ₹${money(b.limit)} and ₹${money(b.outstanding)} is already owed. Take more payment now, or raise the customer's credit limit.`,
      { cause: e },
    );
  }
  return new Error(counterError(e.message), { cause: e });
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
  // C5 / G2: the bill on the counter is kept while the person goes to another screen or closes the side window, and comes back when the counter opens again.
  // It is kept in this browser tab only, for the same signed-in person, and cleared when the bill is finalized or held.
  let counterRoot = null; // the counter on screen; marked while it holds a bill, so the side window asks before closing it (G2)
  function saveCart() {
    counterRoot?.setAttribute('data-unsaved', cart.lines.length ? 'true' : 'false');
    try {
      if (!cart.lines.length && !cart.customer && !cart.billDiscountPct) return sessionStorage.removeItem(CART_KEY);
      sessionStorage.setItem(
        CART_KEY,
        JSON.stringify({
          who: ctx.userSub ?? null,
          branchId: cart.branchId,
          warehouseId: cart.warehouseId,
          billDiscountPct: cart.billDiscountPct,
          customer: cart.customer
            ? {
                id: cart.customer.id,
                name: cart.customer.name,
                mobile: cart.customer.mobile ?? '',
                village: cart.customer.village,
                code: cart.customer.code,
                creditHold: cart.customer.creditHold,
              }
            : null,
          lines: cart.lines.map((l) => ({
            skuId: l.skuId,
            name: l.name,
            warehouseId: l.warehouseId,
            qty: l.qty,
            ...(l.unitPrice ? { unitPrice: l.unitPrice } : {}),
            ...(l.discountPct ? { discountPct: l.discountPct } : {}),
            ...(l.crop ? { crop: l.crop, targetPest: l.targetPest, dose: l.dose } : {}),
          })),
        }),
      );
    } catch {
      /* blocked storage: the bill is kept only while the screen is open */
    }
  }
  try {
    const kept = JSON.parse(sessionStorage.getItem(CART_KEY) ?? 'null');
    if (kept && kept.who === (ctx.userSub ?? null) && Array.isArray(kept.lines))
      Object.assign(cart, {
        branchId: kept.branchId ?? '',
        warehouseId: kept.warehouseId ?? '',
        billDiscountPct: kept.billDiscountPct ?? '',
        customer: kept.customer ?? null,
        lines: kept.lines,
      });
  } catch {
    /* nothing kept */
  }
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
      // the other warehouse holds other stock
      for (const l of cart.lines) {
        l.stockText = undefined;
        l.available = undefined;
      }
      cart.key = null;
      loadChoices();
      drawLines();
      preview();
    };
    whPick.addEventListener('change', () => ((cart.warehouseId = whPick.value), sellFrom()));
    const totals = h('div', { class: 'counter-bill' });
    let pay = async () => {}; // set below; the button is drawn first so the cart can switch it off while it is empty
    // ---- the payment panel on the right: the total, what is paid in cash and online, one press for all cash / all online / all on credit,
    // what goes on credit or comes back as change, and the button that saves the bill. It replaces the payment pop-up: nothing hides the bill while paying.
    const cashMode = lookups.modes.find((m) => m.code === 'CASH');
    const onlineModes = lookups.modes.filter((m) => m.code !== 'CASH');
    const amountBox = (label) => h('input', { type: 'number', min: '0', step: 'any', inputmode: 'decimal', placeholder: '0', 'aria-label': label });
    const cashBox = amountBox('Cash');
    const onlineBox = amountBox('Online');
    const creditBox = amountBox('Credit'); // what is not paid now; it follows cash and online, and may be typed too
    const onlineMode = h(
      'select',
      { 'aria-label': 'Online by', hidden: onlineModes.length > 1 ? null : true },
      onlineModes.map((m) =>
        h('option', { value: m.code }, { UPI: 'UPI', BANK_TRANSFER: 'Bank transfer', NEFT: 'NEFT', RTGS: 'RTGS', IMPS: 'IMPS' }[m.code] ?? titleCase(m.code)),
      ),
    );
    const refBox = h('input', { type: 'text', placeholder: 'UPI / card reference', 'aria-label': 'UPI / card reference', maxlength: '60' });
    const refRow = h('label', { class: 'pay-field pay-ref', hidden: true }, h('span', {}, 'Reference (optional)'), refBox);
    const pointsBox = h('input', { type: 'number', min: '0', step: '1', placeholder: '0', 'aria-label': 'Redeem loyalty points' });
    const pointsRow = h('label', { class: 'pay-field', hidden: true }, h('span', {}, 'Redeem loyalty points'), pointsBox, h('small', { class: 'muted' }));
    const owedRow = h('div', { class: 'pay-row' });
    const payHint = h('p', { class: 'pay-hint', 'aria-live': 'polite' });
    // not action(): that switches the button back on when it finishes, and the button must stay off while the bill has a problem (G1)
    const payBtn = h('button', { type: 'button', class: 'btn primary pay-save' }, 'Save bill');
    const num2 = (v) => (Number(v) > 0 ? Math.round(Number(v) * 100) / 100 : 0);
    const billTotal = () => (cart.total === null || cart.total === undefined ? 0 : Number(cart.total));
    const drawPay = () => {
      const ready = Boolean(cart.lines.length) && !cart.problem && cart.total !== null && cart.total !== undefined;
      const total = billTotal();
      const cash = num2(cashBox.value);
      const online = num2(onlineBox.value);
      // with no usable total yet nothing is owed or given back: the amounts typed wait for the bill
      const left = ready ? Math.round((total - cash - online) * 100) / 100 : 0;
      const change = left < 0 ? Math.min(-left, cash) : 0;
      refRow.hidden = !(online > 0);
      const walkInShort = !cart.customer && left > 0;
      // credit has its own box: it shows what is left, except while the cashier is typing in it. A walk-in sale has none.
      creditBox.disabled = !cart.customer;
      creditBox.title = cart.customer ? '' : 'Choose the customer (F4) first: credit is given only to a registered customer';
      if (!cart.customer) creditBox.value = '';
      else if (document.activeElement !== creditBox) creditBox.value = left > 0 ? String(left) : '';
      // below the boxes only what needs the cashier's eye: change to give back, or what a walk-in customer still has to pay
      owedRow.hidden = !change && !walkInShort;
      owedRow.className = `pay-row${walkInShort ? ' bad' : ' pay-change'}`;
      owedRow.replaceChildren(
        ...(change
          ? [h('span', {}, 'Change to give back'), h('strong', {}, `₹${money(change)}`)]
          : walkInShort
            ? [h('span', {}, 'Still to pay'), h('strong', {}, `₹${money(left)}`)]
            : []),
      );
      payBtn.disabled = !ready || walkInShort;
      payBtn.replaceChildren(h('span', {}, '✓ '), `Save bill · ₹${money(total)}`, h('small', { class: 'pay-key' }, 'F10'));
      payHint.className = `pay-hint${cart.problem || walkInShort ? ' bad' : ''}`;
      // a problem with the bill is already written in the bill box above; it is not written a second time here
      payHint.textContent = !cart.lines.length
        ? 'Add an item first (type its name above and press Enter).'
        : cart.problem
          ? 'Correct the problem shown above to save the bill.'
          : walkInShort
            ? 'A walk-in sale must be paid in full. Choose the customer (F4) to give the rest on credit.'
            : '';
    };
    const fill = (cash, online) => {
      cashBox.value = cash ? String(cash) : '';
      onlineBox.value = online ? String(online) : '';
      drawPay();
    };
    // typing the credit amount works the other way round: the rest of the bill is what is paid now (the online part is kept as far as it fits, cash takes the rest)
    const typedCredit = () => {
      const now = Math.max(Math.round((billTotal() - num2(creditBox.value)) * 100) / 100, 0);
      const online = cashMode ? Math.min(num2(onlineBox.value), now) : now;
      fill(cashMode ? Math.round((now - online) * 100) / 100 : 0, online);
    };
    creditBox.addEventListener('input', typedCredit);
    creditBox.addEventListener('blur', drawPay);
    // the picture and the words are separate, so the words are translated
    const ico = (c) => h('span', { class: 'pay-ico', 'aria-hidden': 'true' }, c);
    const quick = (icon, text, onClick) => h('button', { type: 'button', class: 'pay-quick', onClick }, ico(icon), h('span', {}, text));
    const allCash = quick('\u{1F4B5}', 'All cash', () => fill(billTotal(), 0));
    const allOnline = quick('\u{1F4F1}', 'All online', () => fill(0, billTotal()));
    const allCredit = quick('\u{1F45B}', 'All credit', () => fill(0, 0));
    for (const b of [cashBox, onlineBox]) {
      b.addEventListener('input', drawPay);
      b.addEventListener('change', drawPay);
    }
    // the points of the chosen customer, when they have any (UC-135: the server checks the balance and the cap)
    const loadPoints = async () => {
      pointsRow.hidden = true;
      pointsBox.value = '';
      if (!cart.customer) return;
      const l = await api('GET', `/customers/${cart.customer.id}/loyalty`).catch(() => null);
      if (!l || !(l.points > 0)) return;
      pointsBox.max = String(l.points);
      pointsRow.lastChild.textContent = `Balance ${l.points} points`;
      pointsRow.hidden = false;
    };
    const payPanel = h(
      'aside',
      { class: 'card pay-panel', 'aria-label': 'Payment' },
      totals,
      h(
        'div',
        { class: 'pay-boxes' },
        cashMode ? h('label', { class: 'pay-field' }, h('span', {}, 'Cash'), cashBox) : null,
        onlineModes.length ? h('label', { class: 'pay-field' }, h('span', {}, 'Online'), onlineBox) : null,
        h('label', { class: 'pay-field pay-credit' }, h('span', {}, 'Credit'), creditBox),
      ),
      // how the online part was paid, on its own row so the Cash and Online boxes stay the same size
      onlineModes.length > 1 ? h('label', { class: 'pay-field pay-by' }, h('span', {}, 'Online by'), onlineMode) : null,
      refRow,
      h('div', { class: 'pay-quicks' }, cashMode ? allCash : null, onlineModes.length ? allOnline : null, allCredit),
      pointsRow,
      owedRow,
      payBtn,
      payHint,
    );
    // all on credit needs a customer; a walk-in sale cannot be given on credit
    const drawCreditChoice = () => {
      allCredit.disabled = !cart.customer;
      allCredit.title = cart.customer ? '' : 'Choose the customer (F4) first: credit is given only to a registered customer';
    };
    payBtn.addEventListener('click', async () => {
      payBtn.disabled = true;
      try {
        await pay();
      } catch (e) {
        toast(e.message, 'err');
      } finally {
        drawPay();
      }
    });
    const linesHost = h('div');
    let previewSeq = 0; // only the newest answer may draw the total: a slow older reply must not overwrite it
    // G1: a bill whose newest preview failed has NO total. The old total (and the old line amounts) must not stay on screen or reach the payment box,
    // and Pay stays off until the bill is right again.
    const billProblem = (text) => {
      cart.total = null;
      cart.problem = text;
      for (const l of cart.lines) l.figures?.({ rate: '—', amount: '—' });
      totals.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, text));
      drawPay();
      saveCart();
    };
    // J1: more than the warehouse has is said on the line at once, not only when the bill is finalized
    const overStock = () =>
      cart.lines.findIndex((l) => l.available !== undefined && Number(l.qty) > l.available && !(cart.reservation && cart.reservation.skuId === l.skuId));
    const preview = async () => {
      const mine = ++previewSeq;
      saveCart();
      if (!cart.lines.length) {
        cart.total = null;
        cart.problem = null;
        drawPay();
        return totals.replaceChildren(h('p', { class: 'muted' }, 'Add products to see the bill.'));
      }
      // say so at once if a quantity or the bill discount is not usable, instead of leaving the previous totals on screen until the server answers
      const badLine = cart.lines.findIndex((l) => !(Number(l.qty) > 0));
      if (badLine >= 0) return billProblem(`Line ${badLine + 1}: quantity must be greater than 0`);
      if (cart.billDiscountPct !== '' && !(Number(cart.billDiscountPct) >= 0 && Number(cart.billDiscountPct) <= 100))
        return billProblem('Bill discount % must be from 0 to 100');
      const over = overStock();
      if (over >= 0) {
        const l = cart.lines[over];
        return billProblem(
          `Line ${over + 1}: only ${l.available.toLocaleString('en-IN')} in stock in this warehouse, ${Number(l.qty).toLocaleString('en-IN')} asked`,
        );
      }
      totals.classList.add('stale'); // the numbers shown are the last answer until the new one arrives
      totals.setAttribute('aria-busy', 'true');
      try {
        const p = await api('POST', '/sales/invoices/preview', { body: command(false) });
        if (mine !== previewSeq) return;
        // the bill in words with the rupee sign (AUX-146), and each line's rate and amount next to it (AUX-147)
        const b = billSummary(p);
        // the total first and large, so it is in view without scrolling; how it is made up (with the GST) under it
        totals.replaceChildren(
          h('div', { class: 'bill-total' }, h('span', {}, 'Total'), h('strong', {}, b.total)),
          h('div', { class: 'bill-type muted' }, b.heading),
          h(
            'dl',
            { class: 'bill-rows' },
            b.rows.flatMap(([k, v]) => [h('dt', {}, k), h('dd', {}, v)]),
          ),
        );
        p.lines.forEach((pl, i) => cart.lines[i]?.figures?.(lineFigures(pl)));
        cart.total = p.totals.total;
        cart.problem = null;
        drawPay();
      } catch (e) {
        if (mine === previewSeq) billProblem(counterError(e.message));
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
        cell.textContent = f[key] ?? '';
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
        l.available = total;
        l.stockText = `In stock ${total.toLocaleString('en-IN')}${first ? ` · batch ${first.batchNo}${first.expiryDate ? `, expires ${fmtDate(first.expiryDate)}` : ''}` : ''}`;
      } catch {
        l.stockText = '';
        l.available = undefined; // not known: the server still checks at Finalize
      }
      if (l.stockCell) l.stockCell.textContent = l.stockText;
      if (l.available !== undefined && Number(l.qty) > l.available) preview(); // J1: the line now known to be short is said at once
    };
    const drawLines = () => {
      for (const l of cart.lines) l.figures = null;
      drawPay(); // nothing to pay for yet while the cart is empty (AUX-148)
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
            { title: 'Amount', render: (l) => h('span', {}, lineCell(l, 'amount'), h('div', { class: 'muted small line-gst' }, lineCell(l, 'gst'))) },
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
    // the cursor waits in the box for a scan or typing; the list opens on a click or a key, so it does not cover the bill
    const productSearch = searchableSelect(productPick, { placeholder: 'Search or scan a product (name or code)…', openOnFocus: false });
    productSearch.box.classList.add('counter-search');
    // each choice shows its price and what the chosen warehouse holds, so a product with nothing to sell is seen before it is picked
    let stockBySku = null; // null while not known (still loading, or no right to see stock): then nothing is refused here
    const labelChoices = () => {
      for (const o of productPick.options) {
        const p = o.value && lookups.products.find((x) => x.id === o.value);
        if (p) o.textContent = productChoiceText(p, stockBySku ? (stockBySku.get(p.id) ?? 0) : null, (v) => `₹${money(v)}`);
      }
    };
    let stockRead = 0;
    async function loadChoices() {
      const mine = ++stockRead;
      const warehouse = cart.warehouseId;
      stockBySku = null;
      labelChoices();
      if (!can('inventory.view') || !warehouse) return;
      try {
        const rows = [];
        let total = 0;
        do {
          const r = await api('GET', `/inventory/stock${qs({ warehouse, limit: 200, offset: rows.length })}`);
          total = Number(r.total ?? 0);
          rows.push(...(r.items ?? []));
          if (!r.items?.length) break;
        } while (rows.length < Math.min(total, 2000));
        if (mine !== stockRead || rows.length < total) return; // another warehouse was chosen meanwhile, or too many rows to know every product
        stockBySku = availableBySku(rows);
        labelChoices();
      } catch {
        /* not known: the line itself and the server still check */
      }
    }
    loadChoices();
    productPick.addEventListener('change', () => {
      const p = lookups.products.find((x) => x.id === productPick.value);
      if (!p) return;
      const held = cart.reservation?.skuId === p.id; // reserved stock is not "available", but this bill may sell it
      if (stockBySku && !held && !((stockBySku.get(p.id) ?? 0) > 0)) {
        productPick.value = '';
        productPick.dispatchEvent(new Event('change'));
        toast(`${p.name} is out of stock in this warehouse, so it was not added.`, 'err');
        productSearch.text.focus();
        return;
      }
      cart.lines.push({ skuId: p.id, name: p.name, warehouseId: cart.warehouseId, qty: '1' }); // the name only, as on a line read back from the bill
      productPick.value = '';
      productPick.dispatchEvent(new Event('change'));
      drawLines();
      preview();
      productSearch.text.focus();
    });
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
        cart.lines.push({ skuId: x.skuId, name: p ? p.name : (x.skuCode ?? x.skuId), warehouseId: x.warehouseId, qty: String(Number(x.qty)) });
      cart.key = null;
      showReservation();
      drawLines();
      preview();
    };
    // UC-172: the hold badge in the counter - credit sales are refused for this customer, cash sales are not
    const showCustomer = () => {
      // credit and points belong to a registered customer
      drawCreditChoice();
      drawPay();
      loadPoints();
    };
    const customer = counterCustomer({
      can,
      get: () => cart.customer,
      choose: (c) => {
        cart.customer = c;
        showCustomer();
        preview(); // the place of supply and the saved cart follow the customer
      },
      friendly: counterError,
    });
    showCustomer();
    showReservation();
    pay = async () => {
      if (!cart.lines.length) throw new Error('The cart is empty.');
      await preview();
      // G1: never ask for a total that belongs to an older version of the bill
      if (cart.problem || cart.total === null || cart.total === undefined)
        throw new Error(cart.problem || 'The bill total could not be worked out. Check the lines and try again.');
      const total = billTotal();
      const cash = num2(cashBox.value);
      const online = num2(onlineBox.value);
      // a walk-in sale is paid in full; what a registered customer does not pay now goes on credit (within the limit, the server checks)
      if (!cart.customer && cash + online < total - 0.005)
        throw new Error('A walk-in sale must be paid in full. Choose the customer (F4) to give the rest on credit.');
      let done;
      // the payment comes from the panel; the steps that may need a person's answer (overdue credit) still ask in a dialog.
      // Its own block, so the names used while sending do not clash with the result shown below.
      {
        cart.tenders = [
          ...(cash > 0 && cashMode ? [{ mode: 'CASH', amount: String(cash) }] : []),
          ...(online > 0 && onlineModes.length
            ? [{ mode: onlineMode.value || onlineModes[0].code, amount: String(online), ...(refBox.value.trim() ? { reference: refBox.value.trim() } : {}) }]
            : []),
        ];
        cart.key ||= crypto.randomUUID(); // a retry of this bill reuses the key: never two invoices
        const body = command(true);
        const points = Math.trunc(Number(pointsBox.value));
        if (!pointsRow.hidden && pointsBox.value) {
          if (!Number.isInteger(Number(pointsBox.value)) || points < 1) throw new Error('Points must be a whole number, at least 1.');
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
            if (why === null) throw payError(e);
            body.creditOverrideReason = why.reason;
            try {
              r = await send();
            } catch (e2) {
              if ((e2.body?.code ?? e2.body?.title) !== 'CREDIT_OVERDUE_CONFIRM_REQUIRED') throw payError(e2);
              if (
                !(await confirmDialog(
                  'Sell on credit to an overdue customer?',
                  `${overdueText(e2)} Confirm to sell on credit anyway. This is recorded with your reason.`,
                  'Yes, sell on credit',
                ))
              )
                throw payError(e2);
              body.confirmOverdue = true;
              try {
                r = await send();
              } catch (e3) {
                throw payError(e3);
              }
            }
          } else throw payError(e);
        }
        done = { r, points: body.redeemPoints };
        Object.assign(cart, { customer: null, lines: [], tenders: [], key: null, billDiscountPct: '', reservation: null });
        saveCart();
      }
      // J3: the result stays on screen until the cashier closes it - the bill number, and the change to give back in large type - instead of a toast
      // that a print tab opening at the same moment used to hide. Printing is one press from here.
      const { r, points } = done;
      const change = Number(r.changeDue) || 0;
      const credit = Number(r.creditAmount) || 0;
      await formDialog({
        title: `Bill ${r.number} saved`,
        intro: h(
          'div',
          { class: 'bill-done' },
          h('dl', { class: 'kv' }, [
            h('dt', {}, 'Total'),
            h('dd', {}, `₹${money(r.total)}`),
            ...(points ? [h('dt', {}, 'Points redeemed'), h('dd', {}, String(points))] : []),
            ...(credit ? [h('dt', {}, 'On credit'), h('dd', {}, `₹${money(credit)}`)] : []),
          ]),
          h('p', { class: 'pay-change big' }, change ? `Give back change: ₹${money(change)}` : 'No change to give back.'),
        ),
        submitLabel: 'Next bill',
        cancel: false, // the bill is saved: there is nothing to cancel (Esc still closes)
        secondary: can('sales.invoice.print') ? { label: 'Print bill', submit: () => openPrint(r.invoiceId) } : undefined,
      });
      await show();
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
    counterRoot = h(
      'div',
      { class: 'counter-screen' },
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
      h(
        'div',
        { class: 'counter-layout' },
        h(
          'div',
          { class: 'counter-main' },
          h(
            'div',
            { class: 'counter-top' },
            productSearch.box,
            h(
              'label',
              { class: 'counter-pick' },
              h('span', {}, 'Branch'),
              h(
                'select',
                {
                  'aria-label': 'Branch',
                  onChange: (e) => ((cart.branchId = e.target.value), (cart.reservation = null), showReservation(), drawWarehouses(), sellFrom()),
                },
                opt(lookups.branches, 'id', (b) => b.name).map((o) => h('option', { value: o.value, selected: o.value === cart.branchId || null }, o.label)),
              ),
            ),
            h('label', { class: 'counter-pick' }, h('span', {}, 'Sell from'), whPick),
            can('inventory.view') ? action('Reserved stock', useReservation) : null,
          ),
          resLabel,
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
                              cart.customer = {
                                id: r.cart.customerId,
                                name: c?.name ?? 'Customer',
                                mobile: c?.mobile ?? '',
                                village: c?.village,
                                code: c?.code,
                              };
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
        ),
        // who the bill is for, the bill and how it is paid stay on the right, next to the lines
        h('div', { class: 'counter-side' }, customer.box, payPanel, h('div', { class: 'actions' }, action('Hold', hold))),
      ),
    );
    preview(); // after counterRoot is set, so the screen is marked while it holds a bill
    // the keys the buttons name: F10 pays, F4 picks the customer. Only while this counter is on screen and no dialog is open; the listener goes with the screen.
    const mine = counterRoot;
    const onKey = (e) => {
      if (!mine.isConnected) return document.removeEventListener('keydown', onKey);
      if ((e.key !== 'F10' && e.key !== 'F4') || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      if (e.key === 'F10') {
        if (!payBtn.disabled) payBtn.click();
      } else customer.focus();
    };
    document.addEventListener('keydown', onKey);
    return counterRoot;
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
    // J7: figures never wrap or get cut (the table scrolls inside the dialog), the line total is the line's own total with tax, and the GST rate is shown
    const num = (text) => h('td', { class: 'num' }, text);
    const lines = h(
      'div',
      { class: 'table-wrap bill-lines' },
      h(
        'table',
        {},
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            ['Product', 'Qty', 'Rate', 'Discount', 'GST %', 'Total'].map((t, k) => h('th', { class: k ? 'num' : null }, t)),
          ),
        ),
        h(
          'tbody',
          {},
          inv.lines.map((l) =>
            h(
              'tr',
              {},
              h(
                'td',
                {},
                l.skuName,
                h(
                  'div',
                  { class: 'muted small' },
                  [l.skuCode, l.batchNo ? `batch ${l.batchNo}` : null, l.expiryDate ? `expires ${fmtDate(l.expiryDate)}` : null].filter(Boolean).join(' · '),
                ),
              ),
              num(String(Number(l.qty))),
              num(`₹${money(l.unitPrice)}`),
              num(`₹${money(l.discountAmount)}`),
              num(pctText(l.ratePct)),
              num(`₹${money(l.total ?? l.grossAmount)}`),
            ),
          ),
        ),
      ),
    );
    // N7: how the bill was paid in words ("Cash ₹1,000.00, UPI ₹500.00"), not the stored summary "MIXED"
    const paidText =
      [
        ...(inv.payments ?? []).filter((p) => Number(p.amount) > 0).map((p) => `${titleCase(p.mode)} ₹${money(p.amount)}`),
        ...(Number(inv.creditAmount) ? [`Credit ₹${money(inv.creditAmount)}`] : []),
      ].join(', ') ||
      ({ MIXED: 'Split payment', CREDIT: 'Credit' }[inv.tenderMode] ?? titleCase(inv.tenderMode));
    const buttons = h(
      'div',
      { class: 'actions' },
      can('sales.invoice.print') ? action('Print', () => openPrint(inv.id)) : null,
      can('sales.return') && inv.status === 'FINALIZED' ? action('Return', () => returnFlow(i), { after: show }) : null,
    );
    await viewDialog(`${inv.number}`, [
      ['Status', titleCase(inv.status)],
      ['Date', fmtDate(inv.invoiceDate)],
      ['Customer', inv.customerName ?? 'Walk-in'],
      ['Payment', paidText],
      ['Subtotal', `₹${money(inv.subtotal)}`],
      ['Discount', `₹${money(inv.discountTotal)}`],
      ['Tax', `₹${money(inv.taxTotal)}`],
      ['Total', `₹${money(inv.total)}`],
      ['On credit', Number(inv.creditAmount) ? `₹${money(inv.creditAmount)}` : null],
      ['Cancel reason', inv.cancelReason],
      ['Items', lines],
      ...(buttons.children.length ? [['Actions', buttons]] : []),
    ]);
  };
  const returnFlow = async (i) => {
    const inv = await api('GET', `/sales/invoices/${i.id}`);
    // J8: what goes back to the customer is shown while the quantity is typed: the line's own total (with tax) for each unit returned
    const refundNote = h('p', { class: 'pay-state', 'aria-live': 'polite' });
    let made = null;
    const v = await formDialog({
      title: `Return against ${inv.number}`,
      onOpen: ({ inputs }) => {
        const draw = () => {
          const l = inv.lines.find((x) => x.id === inputs.line.value);
          const q = Number(inputs.qty.value);
          const left = l ? Number(l.qty) - Number(l.returned ?? 0) : 0;
          if (!l || !(q > 0)) return refundNote.replaceChildren(l ? `Up to ${left} can be returned on this line.` : '');
          if (q > left) return refundNote.replaceChildren(h('span', { class: 'form-error' }, `Only ${left} can still be returned on this line.`));
          const each = Number(l.total) / Number(l.qty);
          refundNote.replaceChildren(
            h('span', {}, 'Refund about '),
            h('strong', {}, `₹${money(Math.round(each * q * 100) / 100)}`),
            h('span', { class: 'muted' }, ' (with tax; the credit note shows the exact figure)'),
          );
        };
        for (const k of ['line', 'qty']) {
          inputs[k].addEventListener('input', draw);
          inputs[k].addEventListener('change', draw);
        }
        inputs.qty.closest('.field')?.append(refundNote);
        draw();
      },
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
      submit: async (x) => {
        made = await api('POST', '/sales/returns', {
          body: {
            invoiceId: inv.id,
            returnDate: today(),
            reason: x.reason,
            refundMode: x.mode,
            lines: [{ invoiceLineId: x.line, qty: x.qty, toDamaged: x.damaged === 'yes' }],
          },
        });
      },
    });
    if (v !== null)
      toast(made?.number && made?.total !== undefined ? `Credit note ${made.number} issued - refund ₹${money(made.total)}.` : 'Credit note issued.');
  };
  // how a bill was paid, the same split the Home dashboard's "How customers paid" uses: any credit part, any UPI / card / bank part, and what is left is cash
  const paidKinds = (i) => {
    const total = Number(i.total) || 0;
    const credit = Math.min(Number(i.creditAmount) || 0, total);
    // the list says each way the bill was paid (payModes); an older answer only has the summary mode
    const modes = Array.isArray(i.payModes) ? i.payModes : null;
    const digital = modes ? modes.some((m) => m !== 'CASH') : /(upi|card|bank|neft|rtgs|imps|wallet|online|qr|cheque)/i.test(String(i.tenderMode ?? ''));
    const cash = modes ? modes.includes('CASH') : !digital;
    const kinds = [];
    if (credit > 0) kinds.push('CREDIT');
    if (digital && total - credit > 0) kinds.push('DIGITAL');
    if (cash && total - credit > 0) kinds.push('CASH');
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
          // the same words as Home: "Cash + Credit", "Cash + UPI"
          render: (i) => {
            const words = paidWords(i);
            return words.length ? h('span', {}, ...words.flatMap((w, k) => (k ? [' + ', w] : [w]))) : '-';
          },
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
    // G4: nobody is chosen for the cashier (the first name on the list used to be), customers who owe come first with what they owe, and the chosen one's dues are shown
    const record = async (preset = '') => {
      const cs = await api('GET', '/customers?status=ACTIVE&limit=500');
      const owes = new Map((aging?.rows ?? []).map((x) => [x.customerId, Number(x.total) || 0]));
      const people = [...cs.items].sort((a, b) => (owes.get(b.id) ?? 0) - (owes.get(a.id) ?? 0) || String(a.name).localeCompare(String(b.name)));
      const dueNote = h('small', { class: 'live-hint', 'aria-live': 'polite' });
      const v = await formDialog({
        title: 'Receive payment',
        intro: 'Allocated to the oldest dues first; the rest stays on account.',
        onOpen: ({ inputs, rows }) => {
          rows.customerId.append(dueNote);
          const showDues = async () => {
            const id = inputs.customerId.value;
            dueNote.replaceChildren();
            if (!id) return;
            dueNote.textContent = 'Checking dues...';
            try {
              const d = await api('GET', `/customers/${id}/credit`);
              if (inputs.customerId.value !== id) return;
              const out = Number(d.account?.outstanding ?? 0);
              dueNote.replaceChildren(
                out > 0 ? `Outstanding ${money(out)}. ` : 'This customer owes nothing now; the payment stays on account as an advance. ',
                out > 0
                  ? h(
                      'button',
                      {
                        type: 'button',
                        class: 'btn small',
                        onClick: () => {
                          inputs.amount.value = String(out);
                          inputs.amount.dispatchEvent(new Event('input', { bubbles: true }));
                        },
                      },
                      'Use the full dues',
                    )
                  : '',
              );
            } catch {
              dueNote.textContent = '';
            }
          };
          inputs.customerId.addEventListener('change', showDues);
          showDues();
        },
        fields: [
          {
            name: 'customerId',
            label: 'Customer',
            type: 'select',
            required: true,
            value: preset,
            options: [
              { value: '', label: '- choose a customer -' },
              ...people.map((c) => ({ value: c.id, label: `${c.name} - ${c.mobile ?? ''}${owes.get(c.id) ? ` - owes ${money(owes.get(c.id))}` : ''}` })),
            ],
          },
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
          if (!x.customerId) throw new Error('Choose the customer who is paying.');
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
                // N8: the name opens the customer's page (dues, bills, promises)
                {
                  title: 'Customer',
                  render: (x) =>
                    x.customerId ? h('a', { href: `#/customers/${x.customerId}`, title: `Open ${x.customerName}` }, x.customerName) : x.customerName,
                },
                ...['NOT_DUE', '0-30', '31-60', '61-90', '91-180', '180+'].map((b) => ({ title: b.replace('_', ' '), render: (x) => money(x.buckets[b]) })),
                { title: 'Total', render: (x) => money(x.total) },
                ...(can('receipt.create')
                  ? [{ heading: 'Actions', render: (x) => (x.customerId ? action('Receive', () => record(x.customerId), { after: show }) : '') }]
                  : []),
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
