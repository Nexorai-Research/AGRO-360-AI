// M07 Sales, POS & Billing screens (UC-111..139) with the M08 customer and M09 receipt screens they need: the counter (cart, customer, split payment, live totals from the server),
// invoices (print, share, return, cancel), customers, receipts and ageing, shifts and day-end. The API authorises every call; this only hides what the user may not do.
// These screens have not been exercised in a real browser yet - see the M07 tracker (CR-48); API behaviour is covered by tests.
import { api, qs } from '../api.js';
import { accessToken } from '../auth.js';
import { config } from '../config.js';
import { action, badge, confirmDialog, formDialog, h, page, table, toast } from '../ui.js';
import { money } from '../ui.js';
import { showEntries } from './finance.js';

const today = () => new Date().toISOString().slice(0, 10);
const KIND = { FINALIZED: 'ok', CANCELLED: 'off', OPEN: 'warn', CLOSED: 'off', POSTED: 'ok', ACTIVE: 'ok', INACTIVE: 'off' };
const st = (s) => badge(String(s).replaceAll('_', ' '), KIND[s]);
const opt = (rows, value, label) => rows.map((r) => ({ value: r[value], label: label(r) }));

let tab = 'counter';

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
      api('GET', '/settings/payment-modes').catch(() => ({ items: [] })),
    ]);
    Object.assign(lookups, {
      branches: branches.items.filter((b) => b.status === 'ACTIVE'),
      warehouses: warehouses.items.filter((w) => w.status === 'ACTIVE' && w.sellable),
      products: products.items ?? [],
      modes: (modes.items ?? []).filter((m) => m.enabled && m.code !== 'CREDIT'),
    });
  };
  const tabs = [
    ['counter', 'Counter', can('sales.pos.use')],
    ['invoices', 'Invoices', can('sales.view')],
    ['customers', 'Customers', can('customer.view')],
    ['receipts', 'Receipts & dues', can('customer.ledger.view')],
    ['shifts', 'Shifts & day-end', can('pos.shift')],
    ['reports', 'Reports', can('reports.sales')],
  ].filter((t) => t[2]);
  if (!tabs.some((t) => t[0] === tab)) tab = tabs[0]?.[0] ?? 'invoices';

  const view = h('div');
  const show = async () => {
    nav.replaceChildren(
      ...tabs.map(([k, label]) => h('button', { class: `btn small${k === tab ? ' primary' : ''}`, onClick: () => ((tab = k), show()) }, label)),
    );
    view.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
    try {
      view.replaceChildren(await TABS[tab]());
    } catch (e) {
      view.replaceChildren(h('p', { class: 'form-error' }, e.message));
    }
  };
  const nav = h('div', { class: 'actions' });

  // ---- counter (UC-111 / 112 / 114 / 116 / 117 / 121) ----------------------------------------------------------------------------------------
  const cart = { branchId: '', customer: null, lines: [], tenders: [], key: null, billDiscountPct: '', reservation: null }; // reservation: stock held for this customer that this bill takes (UC-082)
  const counter = async () => {
    if (!lookups.products) await lookup();
    cart.branchId ||= lookups.branches[0]?.id ?? '';
    const whOf = (b) => lookups.warehouses.find((w) => w.branchId === b)?.id;
    const totals = h('div', { class: 'card' });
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
        totals.replaceChildren(
          h('div', {}, `${p.docType.replace('_', ' ')} - place of supply ${p.placeOfSupply}`),
          ...['gross', 'discount', 'taxable', 'cgst', 'sgst', 'igst', 'roundOff']
            .filter((k) => Number(p.totals[k]) !== 0)
            .map((k) => h('div', {}, `${k}: ${money(p.totals[k])}`)),
          h('h2', {}, `Total ${money(p.totals.total)}`),
        );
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
    const drawLines = () => {
      linesHost.replaceChildren(
        table(
          [
            { title: 'Product', render: (l) => l.name },
            {
              title: 'Qty',
              render: (l) =>
                h('input', {
                  type: 'number',
                  step: 'any',
                  min: '0',
                  value: l.qty,
                  style: 'width:6rem',
                  onChange: (e) => ((l.qty = e.target.value), (cart.key = null), preview()),
                }),
            },
            {
              title: 'Price (blank = list)',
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
    const productPick = h('select', {}, [
      h('option', { value: '' }, 'Add a product...'),
      ...lookups.products.map((p) => h('option', { value: p.id }, `${p.code} - ${p.name}`)),
    ]);
    productPick.addEventListener('change', () => {
      const p = lookups.products.find((x) => x.id === productPick.value);
      if (!p) return;
      cart.lines.push({ skuId: p.id, name: `${p.code} ${p.name}`, warehouseId: whOf(cart.branchId), qty: '1' });
      productPick.value = '';
      drawLines();
      preview();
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
    const pay = async () => {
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
    preview();
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'actions' },
        h(
          'select',
          { onChange: (e) => ((cart.branchId = e.target.value), (cart.reservation = null), showReservation()) },
          opt(lookups.branches, 'id', (b) => b.name).map((o) => h('option', { value: o.value, selected: o.value === cart.branchId || null }, o.label)),
        ),
        custLabel,
        h('button', { class: 'btn small', onClick: pickCustomer }, 'Customer (F4)'),
        can('inventory.view') ? action('Reserved stock', useReservation) : null,
        resLabel,
      ),
      productPick,
      linesHost,
      h(
        'label',
        { class: 'field' },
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
      h('div', { class: 'actions' }, action('Pay & finalize (F10)', pay, { cls: 'btn primary' }), action('Hold', hold)),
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
  const invoices = async () => {
    const r = await api('GET', `/sales/invoices${qs({ limit: 100 })}`);
    return table(
      [
        { title: 'Number', render: (i) => i.number },
        { title: 'Date', render: (i) => i.invoiceDate },
        { title: 'Customer', render: (i) => i.customerName ?? 'Walk-in' },
        { title: 'Total', render: (i) => money(i.total) },
        { title: 'Credit', render: (i) => (Number(i.creditAmount) ? money(i.creditAmount) : '') },
        { title: 'Status', render: (i) => st(i.status) },
        {
          title: '',
          render: (i) =>
            h(
              'span',
              { class: 'actions' },
              can('sales.invoice.print') ? action('Print', () => openPrint(i.id)) : null,
              can('finance.account.view') && i.status !== 'DRAFT'
                ? action('Entries', () => showEntries({ sourceType: 'sales.invoice', sourceId: i.id }))
                : null,
              can('sales.return') && i.status === 'FINALIZED'
                ? action(
                    'Return',
                    async () => {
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
                    },
                    { after: show },
                  )
                : null,
              can('sales.invoice.cancel') && i.status === 'FINALIZED'
                ? action(
                    'Cancel',
                    async () => {
                      const v = await formDialog({
                        title: `Cancel ${i.number}`,
                        intro: 'The number is kept with status CANCELLED; stock and accounts are reversed.',
                        fields: [{ name: 'reason', label: 'Reason', required: true }],
                        submitLabel: 'Cancel invoice',
                        submit: async (x) => api('POST', `/sales/invoices/${i.id}/cancel`, { body: x }),
                      });
                      if (v !== null) toast('Invoice cancelled.');
                    },
                    { after: show },
                  )
                : null,
            ),
        },
      ],
      r.items,
    );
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
    return h(
      'div',
      {},
      can('customer.create') ? action('New customer', async () => void (await formDialog(form())), { cls: 'btn primary', after: show }) : null,
      table(
        [
          { title: 'Code', render: (c) => c.code },
          { title: 'Name', render: (c) => c.name },
          { title: 'Mobile', render: (c) => c.mobile ?? '' },
          { title: 'Village', render: (c) => c.village ?? '' },
          { title: 'Category', render: (c) => c.categoryName ?? '' },
          { title: 'Status', render: (c) => st(c.status) },
          {
            title: '',
            render: (c) =>
              h(
                'span',
                { class: 'actions' },
                can('customer.update') ? action('Edit', async () => void (await formDialog(form(c))), { after: show }) : null,
                can('customer.ledger.view')
                  ? action('Credit', async () => {
                      const d = await api('GET', `/customers/${c.id}/credit`);
                      const a = d.account;
                      const v = await formDialog({
                        title: `Credit - ${c.name}`,
                        intro: `Limit ${money(a.creditLimit)}, outstanding ${money(a.outstanding)}, available ${money(a.available)}${a.hold ? ` - ON HOLD: ${a.holdReason}` : ''}`,
                        fields: can('credit.limit.manage')
                          ? [{ name: 'creditLimit', label: 'New credit limit (0 = cash only)', type: 'number', value: a.creditLimit }]
                          : [],
                        submitLabel: 'Set limit',
                        submit: async (x) =>
                          can('credit.limit.manage') &&
                          api('PUT', `/customers/${c.id}/credit-limit`, { body: { creditLimit: x.creditLimit }, version: a.version }),
                      });
                      void v;
                    })
                  : null,
              ),
          },
        ],
        r.items,
      ),
    );
  };

  // ---- receipts and ageing (UC-164 / 165 / 167) -----------------------------------------------------------------------------------------------
  const receipts = async () => {
    if (!lookups.modes) await lookup();
    const [r, aging] = await Promise.all([api('GET', '/receipts?limit=50'), can('reports.receivables') ? api('GET', '/reports/receivables/aging') : null]);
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
        submit: async (x) => api('POST', '/receipts', { body: { ...Object.fromEntries(Object.entries(x).filter(([, y]) => y !== '')), receiptDate: today() } }),
      });
      if (v !== null) toast('Receipt recorded.');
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
            table(
              [
                { title: 'Customer', render: (x) => x.customerName },
                ...['NOT_DUE', '0-30', '31-60', '61-90', '91-180', '180+'].map((b) => ({ title: b.replace('_', ' '), render: (x) => money(x.buckets[b]) })),
                { title: 'Total', render: (x) => money(x.total) },
              ],
              aging.rows,
              'No dues.',
            ),
          )
        : null,
      h('h3', {}, 'Recent receipts'),
      table(
        [
          { title: 'Number', render: (x) => x.number },
          { title: 'Date', render: (x) => x.receiptDate },
          { title: 'Mode', render: (x) => x.modeCode },
          { title: 'Amount', render: (x) => money(x.amount) },
          { title: 'On account', render: (x) => (Number(x.onAccount) ? money(x.onAccount) : '') },
          { title: 'State', render: (x) => (x.status === 'VOID' ? badge('cheque bounced', 'bad') : '') },
          {
            title: '',
            render: (x) =>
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
                : '',
          },
        ],
        r.items,
        'No receipts yet.',
      ),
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
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'actions' },
        action('Open shift', open, { cls: 'btn primary', after: show }),
        can('pos.dayend') ? action('Day-end', dayEnd, { after: show }) : null,
      ),
      table(
        [
          { title: 'Date', render: (s) => s.businessDate },
          { title: 'Terminal', render: (s) => s.terminal },
          { title: 'Opening', render: (s) => money(s.openingCash) },
          { title: 'Expected', render: (s) => money(s.expectedCash) },
          { title: 'Counted', render: (s) => (s.countedCash === null ? '' : money(s.countedCash)) },
          { title: 'Difference', render: (s) => (s.difference === null ? '' : money(s.difference)) },
          { title: 'Status', render: (s) => st(s.status) },
          {
            title: '',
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
        r.items,
        'No shifts yet.',
      ),
      can('pos.dayend')
        ? h(
            'div',
            {},
            h('h3', {}, 'Closed days'),
            table(
              [
                { title: 'Date', render: (d) => d.businessDate },
                { title: 'Branch', render: (d) => lookups.branches.find((b) => b.id === d.branchId)?.name ?? '' },
                { title: 'Invoices', render: (d) => d.summary?.invoices ?? '' },
                { title: 'Sales', render: (d) => money(d.summary?.sales) },
                { title: 'Note', render: (d) => d.note ?? '' },
              ],
              closedDays,
              'No day has been closed yet.',
            ),
          )
        : null,
    );
  };

  // ---- reports (UC-139) --------------------------------------------------------------------------------------------------------------------
  const reports = async () => {
    const from = today().slice(0, 8) + '01';
    const r = await api('GET', `/reports/sales-register${qs({ from, to: today() })}`);
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, `Sales register ${from} to ${today()} - cancelled documents are listed but not totalled; credit notes reduce the totals.`),
      table(
        [
          { title: 'Type', render: (x) => x.kind.replace('_', ' ') },
          { title: 'Number', render: (x) => x.number },
          { title: 'Date', render: (x) => x.date },
          { title: 'Customer', render: (x) => x.customerName ?? 'Walk-in' },
          { title: 'Taxable', render: (x) => money(x.taxable) },
          { title: 'Tax', render: (x) => money(Number(x.cgst) + Number(x.sgst) + Number(x.igst)) },
          { title: 'Total', render: (x) => money(x.total) },
          { title: 'Status', render: (x) => st(x.status) },
        ],
        r.rows,
        'No documents in this period.',
      ),
      h(
        'h3',
        {},
        `Totals: taxable ${money(r.totals.taxable)}, tax ${money(Number(r.totals.cgst) + Number(r.totals.sgst) + Number(r.totals.igst))}, total ${money(r.totals.total)}`,
      ),
    );
  };

  const TABS = { counter, invoices, customers, receipts, shifts, reports };
  const refresh = async () => {
    await lookup();
    await show();
  };
  root.append(page('Sales & billing', 'Counter billing with GST, split payment and credit; invoices, customers, dues and cash shifts.', nav, view));
  ctx.mount(root); // the shell shows whatever the page mounts (this screen used to return it, so it never appeared)
  await refresh();
}
