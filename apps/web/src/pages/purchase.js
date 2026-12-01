// M06 Procurement & Suppliers screens (UC-091..110): suppliers with bank accounts and ledger, purchase orders, goods receipts, bills with the three-way match, returns and payments,
// payables ageing, purchase register. Hides what the user may not do (the API still authorises every call). Nothing here has been exercised in a real browser yet - see the M06 tracker.
import { orderLinesProblem } from '../purchase-order-rules.js';
import { firstInvalid, invalidMessage } from '../form-check.js';
import { api, qs } from '../api.js';
import {
  actionGroup,
  action,
  actionRow,
  badge,
  confirmDialog,
  filteredTable,
  formDialog,
  h,
  page,
  foldActions,
  rowBtns,
  table,
  toast,
  viewDialog,
} from '../ui.js';
import { money } from '../ui.js';
import { showEntries } from './finance.js';
import { openSupplierDashboard } from './record-dashboards.js';
import { purchaseDashboard } from './purchase-dashboard.js';
import { checkBatchDates, lineTracking } from '../batch-dates.js';

const KIND = {
  ACTIVE: 'ok',
  APPROVED: 'ok',
  RECEIVED: 'ok',
  POSTED: 'ok',
  MATCHED: 'ok',
  PAID: 'ok',
  VERIFIED: 'ok',
  SENT: 'ok',
  DRAFT: 'warn',
  SUBMITTED: 'warn',
  PART_RECEIVED: 'warn',
  PENDING: 'warn',
  VARIANCE: 'warn',
  PART_PAID: 'warn',
  QUEUED: 'warn',
  BLOCKED: 'off',
  CANCELLED: 'off',
  REJECTED: 'off',
  REVERSED: 'off',
  INACTIVE: 'off',
  CLOSED: 'off',
  SUPERSEDED: 'off',
};
const qty = (v) => (v === null || v === undefined ? '-' : String(Number(v)));
// the person's own calendar day (not the UTC day, which is yesterday in India before 5:30 am)
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** PART_RECEIVED -> "Part Received": the values stay in capitals for the API, the screen shows Title Case. */
const titleCase = (s) =>
  String(s ?? '')
    .toLowerCase()
    .replaceAll('_', ' ')
    .replace(/(^|\s)[a-z]/g, (c) => c.toUpperCase());
const st = (s) => badge(titleCase(s), KIND[s]);
const opt = (rows, value, label) => rows.map((r) => ({ value: r[value], label: label(r) }));

let tab = 'dashboard';

export async function purchasePage(ctx) {
  const root = h('div');
  const can = (p) => ctx.perms.includes(p);
  const startNew = ctx.intent === 'new' && can('purchase.order.create'); // opened by the "Purchase order" quick action
  if (startNew) tab = 'orders';
  const lookups = {};
  const lookup = async () => {
    const [suppliers, branches, warehouses, products, modes] = await Promise.all([
      api('GET', '/procurement/suppliers?limit=500'),
      api('GET', '/branches'),
      api('GET', '/warehouses'),
      can('product.view') ? api('GET', '/products?limit=500') : { items: [] },
      api('GET', '/settings/payment-modes').catch(() => ({ items: [] })),
    ]);
    Object.assign(lookups, {
      suppliers: suppliers.items,
      branches: branches.items.filter((b) => b.status === 'ACTIVE'),
      warehouses: warehouses.items.filter((w) => w.status === 'ACTIVE'),
      products: products.items ?? [],
      modes: (modes.items ?? []).filter((m) => m.enabled && m.code !== 'CREDIT'),
    });
  };
  const refresh = async () => {
    await lookup();
    await show();
  };

  // ---- a dialog with a header form and an editable list of lines ----------------------------------------------------------------------------
  // Each line is a card whose boxes wrap onto as many rows as the screen needs, so nothing has to be scrolled sideways. Line fields marked group: 'batch'
  // (batch number, manufacturing and expiry date) sit together under "Batch and dates": `productOf(line)` names the product of a line, so that part asks only
  // for what the product needs, is left out for a product with no batch, and says at once what is wrong with the dates. `dateField` is the header date the
  // goods arrive on (an expiry before it is refused).
  function linesDialog({ title, header, line, rows = [{}], submitLabel, submit, intro, productOf, dateField }) {
    return new Promise((resolve) => {
      const dlg = h('dialog', { class: 'modal wide' });
      const err = h('p', { class: 'form-error', role: 'alert' });
      const hv = {};
      const mk = (f, store) => {
        let input;
        if (f.type === 'select')
          input = h('select', { name: f.name, required: f.required }, [
            h('option', { value: '' }, f.placeholder ?? '-'),
            ...f.options.map((o) => h('option', { value: o.value, selected: o.value === f.value || null }, o.label)),
          ]);
        else
          input = h('input', {
            type: f.type ?? 'text',
            name: f.name,
            value: f.value ?? '',
            required: f.required,
            step: f.type === 'number' ? 'any' : null,
            'aria-label': f.label,
            ...f.attrs, // a field can lift the name-based limit (an order may be dated ahead)
          });
        store[f.name] = input;
        return input;
      };
      const headFields = header.map((f) => h('label', { class: 'field' }, h('span', {}, f.label, f.required ? ' *' : ''), mk(f, hv)));
      const mainFields = line.filter((f) => f.group !== 'batch');
      const batchFields = line.filter((f) => f.group === 'batch');
      const list = h('div', { class: 'line-cards' });
      const lineStores = [];
      const checks = []; // one per line with batch fields: () => '' or what is wrong
      const renumber = () => [...list.children].forEach((c, i) => (c.querySelector('.line-no').textContent = `Line ${i + 1}`));
      const field = (f, init, store) =>
        h(
          'label',
          { class: `line-field${f.wide ? ' wide' : ''}`, 'data-field': f.name },
          h('span', { class: 'line-label' }, f.label),
          mk({ ...f, value: init[f.name] ?? f.value }, store),
        );
      const receivedOn = () => (dateField && hv[dateField]?.value) || today();
      const wireBatch = (store, box, note, mark) => {
        const known = () => {
          const p = productOf ? productOf(store) : null;
          return p && 'batchTracked' in p ? p : null; // a product whose tracking is not known keeps the boxes, and the server decides
        };
        const check = () => {
          const p = known();
          const tr = lineTracking(p);
          const none = Boolean(p) && !tr.any;
          box.hidden = none;
          if (none) for (const f of batchFields) store[f.name].value = '';
          if (store.mfgDate) store.mfgDate.max = today();
          if (store.expiryDate) store.expiryDate.min = store.mfgDate?.value || '';
          mark.batchNo?.replaceChildren(tr.batch ? ' *' : '');
          mark.expiryDate?.replaceChildren(tr.expiry && !tr.shelfLifeMonths ? ' *' : '');
          const r = checkBatchDates(
            { batchNo: store.batchNo?.value ?? '', mfgDate: store.mfgDate?.value ?? '', expiryDate: store.expiryDate?.value ?? '' },
            { today: today(), receivedOn: receivedOn(), tracking: tr },
          );
          note.textContent =
            r.problem ||
            r.note ||
            (p && tr.shelfLifeMonths ? `Shelf life ${tr.shelfLifeMonths} months: the expiry can be worked out from the manufacturing date.` : '');
          note.className = r.problem ? 'live-hint bad' : 'live-hint';
          return r.problem;
        };
        for (const el of Object.values(store)) {
          el.addEventListener('input', check);
          el.addEventListener('change', check);
        }
        check();
        return check;
      };
      const addRow = (init = {}) => {
        const store = {};
        const card = h('div', { class: 'line-card' });
        const remove = h(
          'button',
          {
            type: 'button',
            class: 'btn small',
            onClick: () => {
              card.remove();
              const i = lineStores.indexOf(store);
              lineStores.splice(i, 1);
              checks.splice(i, 1);
              renumber();
            },
          },
          'Remove',
        );
        card.append(
          h('div', { class: 'line-card-head' }, h('strong', { class: 'line-no' }), remove),
          h(
            'div',
            { class: 'line-grid' },
            mainFields.map((f) => field(f, init, store)),
          ),
        );
        let check = () => '';
        if (batchFields.length) {
          const mark = {};
          const cells = batchFields.map((f) => {
            const cell = field(f, init, store);
            mark[f.name] = h('span', { class: 'req-mark', 'aria-hidden': 'true' });
            cell.firstChild.append(mark[f.name]);
            return cell;
          });
          const note = h('p', { class: 'live-hint', 'aria-live': 'polite' });
          const box = h('fieldset', { class: 'line-batch' }, h('legend', {}, 'Batch and dates'), h('div', { class: 'line-grid' }, cells), note);
          card.append(box);
          check = wireBatch(store, box, note, mark);
        }
        lineStores.push(store);
        checks.push(check);
        list.append(card);
        renumber();
      };
      if (dateField) {
        // the receiving date moves: every line's expiry is checked against the new date
        const recheck = () => checks.forEach((c) => c());
        queueMicrotask(() => {
          hv[dateField]?.addEventListener('input', recheck);
          hv[dateField]?.addEventListener('change', recheck);
        });
      }
      const read = () => {
        const v = Object.fromEntries(Object.entries(hv).map(([k, el]) => [k, el.value.trim()]));
        v.lines = lineStores.map((s) => Object.fromEntries(Object.entries(s).map(([k, el]) => [k, el.value.trim()])));
        return v;
      };
      const close = (val) => (dlg.close(), dlg.remove(), resolve(val));
      const save = h('button', { type: 'submit', class: 'btn primary' }, submitLabel ?? 'Save');
      const addLine = h('button', { type: 'button', class: 'btn small', onClick: () => addRow() }, 'Add line');
      const form = h(
        'form',
        {
          method: 'dialog',
          class: 'modal-form',
          novalidate: true,
          onSubmit: async (e) => {
            e.preventDefault();
            save.disabled = true;
            err.textContent = '';
            addLine.after(err); // its usual place, until a header box claims it
            try {
              const wrong = firstInvalid(form);
              if (wrong) {
                const label = wrong
                  .closest('label')
                  ?.querySelector('span')
                  ?.textContent.replace(/\s*\*\s*$/, '');
                const message = invalidMessage(label || wrong.getAttribute('aria-label') || 'This box', wrong);
                // as in every other form, the message goes under its box (a line's box keeps the grid, so that message stays below the lines)
                if (headFields.includes(wrong.closest('label'))) wrong.closest('label').after(err);
                throw new Error(message);
              }
              // the batch and dates of every line are right before anything is sent
              const bad = checks.map((c, i) => [i, c()]).find(([, p]) => p);
              if (bad) throw new Error(`Line ${bad[0] + 1}: ${bad[1]}`);
              const v = read();
              await submit(v);
              close(v);
            } catch (x) {
              err.textContent = x.message;
              save.disabled = false;
              requestAnimationFrame(() => err.scrollIntoView({ block: 'nearest' }));
            }
          },
        },
        h('h2', {}, title),
        h('div', { class: 'form-body' }, intro ? h('p', { class: 'muted' }, intro) : null, headFields, list, addLine, err),
        h('div', { class: 'actions sticky' }, h('button', { type: 'button', class: 'btn', onClick: () => close(null) }, 'Cancel'), save),
      );
      dlg.append(form);
      dlg.addEventListener('cancel', () => close(null));
      document.body.append(dlg);
      rows.forEach(addRow);
      dlg.showModal();
      headFields[0]?.querySelector('input, select')?.focus(); // otherwise the browser rings the whole scrolling part
    });
  }
  const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== '' && v !== undefined));

  // ---- suppliers ---------------------------------------------------------------------------------------------------------------------------
  const supplierForm = (s) => ({
    title: s ? `Edit ${s.name}` : 'New supplier',
    fields: [
      { name: 'name', label: 'Name', required: true, value: s?.name },
      {
        name: 'type',
        label: 'Type',
        type: 'select',
        value: s?.type ?? 'COMPANY',
        options: ['COMPANY', 'DISTRIBUTOR', 'WHOLESALER', 'LOCAL', 'OTHER'].map((v) => ({ value: v, label: v })),
      },
      { name: 'gstin', label: 'GSTIN', value: s?.gstin ?? '', hint: 'Leave empty for an unregistered supplier.' },
      { name: 'stateCode', label: 'GST state code', required: true, value: s?.stateCode ?? '', hint: 'Two digits, e.g. 27. Must match the GSTIN.' },
      { name: 'creditDays', label: 'Credit days', type: 'number', value: s?.creditDays ?? 0 },
      { name: 'creditLimit', label: 'Credit limit', type: 'number', value: s?.creditLimit ?? 0 },
      ...(s
        ? []
        : [
            { name: 'openingBalance', label: 'Opening balance (we owe)', type: 'number' },
            { name: 'openingBranchId', label: 'Branch for the opening balance', type: 'select', options: opt(lookups.branches, 'id', (b) => b.name) },
            { name: 'openingBalanceDate', label: 'Opening balance date', type: 'date', value: today() },
          ]),
    ],
  });
  const body = (v) => {
    const o = clean(v);
    for (const k of ['creditDays', 'creditLimit']) if (o[k] !== undefined) o[k] = Number(o[k]);
    if (!o.gstin && v.gstin === '') delete o.gstin;
    return o;
  };
  /** The supplier's ledger summary, used by the Suppliers tab and by the ageing report. */
  const supplierLedger = async (s) => {
    const l = await api('GET', `/procurement/suppliers/${s.id}/ledger`);
    await viewDialog(`${s.name} - ledger`, [
      ['Closing balance', `${money(l.closing)} (positive = we owe the supplier)`],
      ['Open bills', money(l.outstandingBills)],
      ['Unallocated advance', money(l.unallocatedAdvance)],
    ]);
  };
  async function suppliersTab() {
    const r = await api('GET', `/procurement/suppliers${qs({ limit: 500 })}`);
    const create = async (s, confirm = false) => {
      const v = await formDialog({
        ...supplierForm(s),
        submitLabel: 'Save',
        submit: async (val) => {
          try {
            if (s)
              await api('PATCH', `/procurement/suppliers/${s.id}`, {
                body: { ...body(val), ...(confirm ? { confirmDuplicate: true } : {}) },
                version: s.version,
              });
            else await api('POST', '/procurement/suppliers', { body: { ...body(val), ...(confirm ? { confirmDuplicate: true } : {}) } });
          } catch (e) {
            if (e.body?.title === 'DUPLICATE_WARNING') {
              const names = (e.body.matches ?? []).map((m) => `${m.name} (${m.reason})`).join(', ');
              if (await confirmDialog('Possible duplicate', `${names}. Save anyway?`, 'Save anyway')) {
                if (s) await api('PATCH', `/procurement/suppliers/${s.id}`, { body: { ...body(val), confirmDuplicate: true }, version: s.version });
                else await api('POST', '/procurement/suppliers', { body: { ...body(val), confirmDuplicate: true } });
                return;
              }
              throw new Error('Not saved.', { cause: e });
            }
            throw e;
          }
        },
      });
      if (v) await refresh();
    };
    const banks = async (s) => {
      const b = await api('GET', `/procurement/suppliers/${s.id}/banks`);
      const rows = b.items.map((x) => `${x.accountName} ${x.accountNo} ${x.ifsc} - ${titleCase(x.status)}`).join('\n') || 'No bank accounts yet.';
      const v = await formDialog({
        title: `${s.name} - bank accounts`,
        intro: rows,
        fields: can('purchase.supplier.bank.manage')
          ? [
              { name: 'accountName', label: 'Account holder' },
              { name: 'accountNo', label: 'Account number' },
              { name: 'ifsc', label: 'IFSC' },
            ]
          : [],
        submitLabel: 'Add account',
        submit: async (val) => {
          if (val.accountNo) await api('POST', `/procurement/suppliers/${s.id}/banks`, { body: clean(val) });
        },
      });
      if (v && can('purchase.supplier.bank.verify')) {
        const pending = (await api('GET', `/procurement/suppliers/${s.id}/banks`)).items.filter((x) => x.status === 'PENDING');
        for (const p of pending)
          if (await confirmDialog('Verify bank account', `${p.accountName} ${p.accountNo} ${p.ifsc} was added by someone else. Verify it?`, 'Verify'))
            await api('POST', `/procurement/suppliers/${s.id}/banks/${p.id}/verify`);
      }
    };
    const setStatus = async (s, status) => {
      const reason =
        status === 'ACTIVE'
          ? {}
          : await formDialog({
              title: `${status === 'BLOCKED' ? 'Block' : 'Deactivate'} ${s.name}`,
              fields: [{ name: 'reason', label: 'Reason', required: true }],
              submit: async () => {},
            });
      if (reason === null) return;
      await api('POST', `/procurement/suppliers/${s.id}/status`, { body: { status, ...(reason.reason ? { reason: reason.reason } : {}) } });
      await refresh();
    };
    const viewSupplier = (s) =>
      viewDialog(s.name, [
        ['Code', s.code],
        ['Type', titleCase(s.type)],
        ['Status', `${titleCase(s.status)}${s.statusReason ? ` - ${s.statusReason}` : ''}`],
        ['GSTIN', s.gstin ?? 'Unregistered'],
        ['PAN', s.pan],
        ['GST state code', s.stateCode],
        ['Address', s.address],
        ['Credit days', s.creditDays],
        ['Credit limit', money(s.creditLimit)],
        ['Payment terms', s.paymentTerms],
        ['Lead time', s.leadTimeDays === null || s.leadTimeDays === undefined ? null : `${s.leadTimeDays} days`],
        ['TDS / TCS', `${s.tdsApplicable ? 'TDS' : 'No TDS'} / ${s.tcsApplicable ? 'TCS' : 'No TCS'}`],
      ]);
    const supplierActions = (s) => foldActions(supplierButtons(s));
    const supplierButtons = (s) =>
      h(
        'div',
        { class: 'row-actions' },
        action('View', () => viewSupplier(s)),
        can('purchase.supplier.ledger.view') ? action('Ledger', () => supplierLedger(s)) : null,
        // the supplier dashboard sits with the less used actions under More (AUX-144)
        action('Dashboard', () => openSupplierDashboard(ctx, s)),
        action('Bank', () => banks(s)),
        can('purchase.supplier.manage') ? action('Edit', () => create(s)) : null,
        can('purchase.supplier.manage') && s.status !== 'BLOCKED' ? action('Block', () => setStatus(s, 'BLOCKED')) : null,
        can('purchase.supplier.manage') && s.status !== 'ACTIVE' ? action('Activate', () => setStatus(s, 'ACTIVE')) : null,
      );
    return h(
      'div',
      {},
      can('purchase.supplier.manage')
        ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: () => create(null) }, 'Add supplier'))
        : null,
      filteredTable({
        name: 'purchase-suppliers',
        rows: r.items,
        empty: 'No suppliers yet.',
        searchPlaceholder: 'Search name, code, GSTIN',
        filters: [
          { label: 'All statuses', options: [...new Set(r.items.map((s) => s.status))].map((s) => [s, titleCase(s)]), test: (s, v) => s.status === v },
          { label: 'All types', options: [...new Set(r.items.map((s) => s.type))].map((s) => [s, titleCase(s)]), test: (s, v) => s.type === v },
        ],
        columns: [
          { title: 'Code', render: (s) => s.code },
          { title: 'Supplier', render: (s) => h('div', {}, h('strong', {}, s.name), h('div', { class: 'muted small' }, s.gstin ?? 'Unregistered')) },
          { title: 'Credit', render: (s) => `${s.creditDays} days` },
          { title: 'Status', render: (s) => st(s.status) },
          { heading: 'Actions', render: supplierActions },
        ],
      }),
    );
  }

  // ---- purchase orders ---------------------------------------------------------------------------------------------------------------------
  const productOptions = () => opt(lookups.products, 'id', (p) => `${p.code} ${p.name}`);
  async function orderDialog(po) {
    const v = await linesDialog({
      title: po ? `Edit order ${po.number ?? '(draft)'}` : 'New purchase order',
      intro: 'Rates are per base unit. Totals and GST are worked out by the server when you save.',
      header: [
        {
          name: 'supplierId',
          label: 'Supplier',
          type: 'select',
          required: true,
          placeholder: 'Choose the supplier',
          value: po?.supplierId,
          options: opt(
            lookups.suppliers.filter((s) => s.status === 'ACTIVE'),
            'id',
            (s) => s.name,
          ),
        },
        {
          name: 'branchId',
          label: 'Branch',
          type: 'select',
          required: true,
          value: po?.branchId ?? lookups.branches[0]?.id,
          options: opt(lookups.branches, 'id', (b) => b.name),
        },
        {
          name: 'warehouseId',
          label: 'Receive into',
          type: 'select',
          required: true,
          value: po?.warehouseId ?? lookups.warehouses.find((w) => w.sellable)?.id,
          options: opt(
            lookups.warehouses.filter((w) => w.sellable),
            'id',
            (w) => w.name,
          ),
        },
        {
          name: 'orderDate',
          label: 'Order date',
          type: 'date',
          required: true,
          value: po?.orderDate ?? today(),
          attrs: { max: '' },
          hint: 'An order can be dated ahead',
        },
        { name: 'expectedDate', label: 'Expected by', type: 'date', value: po?.expectedDate ?? '' },
      ],
      line: [
        { name: 'skuId', label: 'Product', type: 'select', wide: true, placeholder: 'Choose the product', options: productOptions() },
        { name: 'qty', label: 'Quantity', type: 'number' },
        { name: 'rate', label: 'Rate', type: 'number' },
        { name: 'discountPct', label: 'Disc %', type: 'number' },
      ],
      rows: po ? po.lines.map((l) => ({ skuId: l.skuId, qty: qty(l.qty), rate: qty(l.rate), discountPct: qty(l.discountPct) })) : [{}],
      submit: async (val) => {
        const problem = orderLinesProblem(val.lines);
        if (problem) throw new Error(problem);
        const lines = val.lines.filter((l) => l.skuId).map((l) => clean({ skuId: l.skuId, qty: l.qty, rate: l.rate, discountPct: l.discountPct }));
        const b = clean({
          supplierId: val.supplierId,
          branchId: val.branchId,
          warehouseId: val.warehouseId,
          orderDate: val.orderDate,
          expectedDate: val.expectedDate,
          lines,
        });
        if (po) await api('PATCH', `/procurement/purchase-orders/${po.id}`, { body: b, version: po.version });
        else await api('POST', '/procurement/purchase-orders', { body: b });
      },
    });
    if (v) {
      toast(po ? 'Purchase order saved.' : 'Purchase order saved as a draft. Press Submit to send it for approval.');
      await refresh();
    }
  }
  async function receiveDialog(po) {
    const full = await api('GET', `/procurement/purchase-orders/${po.id}`);
    const pending = full.lines.filter((l) => Number(l.pendingQty) > 0);
    const v = await linesDialog({
      title: `Receive goods against ${full.number}`,
      intro: 'Accepted quantity is received minus rejected. Rejected goods go to the warehouse you pick; batch and expiry are required for tracked products.',
      header: [
        { name: 'receiptDate', label: 'Receipt date', type: 'date', required: true, value: today() },
        {
          name: 'rejectWarehouseId',
          label: 'Rejected goods to',
          type: 'select',
          options: opt(
            lookups.warehouses.filter((w) => !w.sellable),
            'id',
            (w) => w.name,
          ),
        },
        { name: 'challanNo', label: 'Delivery note no.' },
      ],
      line: [
        {
          name: 'poLineId',
          label: 'Product',
          type: 'select',
          wide: true,
          options: pending.map((l) => ({ value: l.id, label: `${l.skuCode} ${l.skuName ?? ''} (pending ${qty(l.pendingQty)})` })),
        },
        { name: 'receivedQty', label: 'Received qty', type: 'number' },
        { name: 'rejectedQty', label: 'Rejected qty', type: 'number' },
        {
          name: 'rejectReason',
          label: 'Reject reason',
          type: 'select',
          options: ['DAMAGED', 'SHORT_EXPIRY', 'WRONG_ITEM', 'QUALITY', 'OTHER'].map((x) => ({ value: x, label: titleCase(x) })),
        },
        { name: 'batchNo', label: 'Batch no.', group: 'batch' },
        { name: 'mfgDate', label: 'Manufacturing date', type: 'date', group: 'batch' },
        { name: 'expiryDate', label: 'Expiry date', type: 'date', group: 'batch' },
      ],
      productOf: (s) => {
        const l = pending.find((x) => x.id === s.poLineId?.value);
        return l ? (lookups.products.find((p) => p.id === l.skuId) ?? null) : null;
      },
      dateField: 'receiptDate',
      rows: pending.map((l) => ({ poLineId: l.id, receivedQty: qty(l.pendingQty) })),
      submitLabel: 'Receive',
      submit: async (val) => {
        const lines = val.lines.filter((l) => l.poLineId && l.receivedQty).map((l) => clean(l));
        const g = await api('POST', '/procurement/goods-receipts', {
          body: clean({ poId: po.id, receiptDate: val.receiptDate, rejectWarehouseId: val.rejectWarehouseId, challanNo: val.challanNo, lines }),
        });
        try {
          await api('POST', `/procurement/goods-receipts/${g.id}/receive`);
        } catch (e) {
          if (e.body?.title === 'GRN_OVER_RECEIPT')
            throw new Error(`${e.message}. The receipt is saved as a draft under Receipts; another user can approve the exception.`, { cause: e });
          throw e;
        }
      },
    });
    if (v) await refresh();
  }
  /** A read-only list inside a dialog. */
  const vTable = (heads, rows) =>
    h(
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
            heads.map((t) => h('th', {}, t)),
          ),
        ),
        h(
          'tbody',
          {},
          rows.map((r) =>
            h(
              'tr',
              {},
              r.map((c) => h('td', {}, c ?? '')),
            ),
          ),
        ),
      ),
    );
  const dateRange = (field) => [
    { label: 'From date', type: 'date', test: (r, v) => String(r[field] ?? '') >= v },
    { label: 'To date', type: 'date', test: (r, v) => String(r[field] ?? '') <= v },
  ];
  /** An order gets its number when it is approved (orders.ts). Before that the list says where the order stands, so a submitted order never reads "Draft" (N6). */
  const UNNUMBERED = { DRAFT: 'Draft', SUBMITTED: 'Awaiting approval', REJECTED: 'Rejected', CANCELLED: 'Cancelled' };
  const orderName = (p) => p.number ?? UNNUMBERED[p.status] ?? 'Not numbered yet';
  async function ordersTab() {
    const r = await api('GET', `/procurement/purchase-orders${qs({ limit: 200 })}`);
    const reason = async (title) => formDialog({ title, fields: [{ name: 'reason', label: 'Reason', required: true }], submit: async () => {} });
    const act = (label, fn) => action(label, async () => (await fn(), await refresh()));
    const viewOrder = async (p) => {
      const o = await api('GET', `/procurement/purchase-orders/${p.id}`);
      await viewDialog(o.number ? `Order ${o.number}` : `Order (${orderName(o)})`, [
        ['Status', titleCase(o.status)],
        ['Supplier', o.supplierName],
        ['Order date', o.orderDate],
        ['Expected by', o.expectedDate],
        ['Revision', o.revision],
        ['Subtotal', money(o.subtotal)],
        ['GST', `${money(o.taxTotal)} (${o.intraState ? 'CGST + SGST' : 'IGST'})`],
        ['Total', money(o.total)],
        ['Reason', o.reason],
        [
          'Items',
          vTable(
            ['Product', 'Qty', 'Rate', 'Disc %', 'Pending'],
            o.lines.map((l) => [`${l.skuCode} ${l.skuName ?? ''}`, qty(l.qty), money(l.rate), qty(l.discountPct), qty(l.pendingQty)]),
          ),
        ],
      ]);
    };
    const canDelete = (p) => ['DRAFT', 'SUBMITTED', 'REJECTED', 'APPROVED', 'SENT'].includes(p.status) && can('purchase.order.create');
    const workflow = (p) => [
      p.status === 'DRAFT' && can('purchase.order.create')
        ? act('Submit', () => api('POST', `/procurement/purchase-orders/${p.id}/submit`, { body: {} }))
        : null,
      p.status === 'SUBMITTED' && can('purchase.order.approve')
        ? [
            // maker-checker: the person who raised the order cannot approve it, so do not offer a button that can only answer 403
            p.createdBy && p.createdBy === ctx.userSub
              ? h('span', { class: 'muted small' }, 'Another approver must approve this order')
              : act('Approve', () => api('POST', `/procurement/purchase-orders/${p.id}/approve`, { body: {} })),
            act('Reject', async () => {
              const x = await reason('Reject order');
              if (x) await api('POST', `/procurement/purchase-orders/${p.id}/reject`, { body: { reason: x.reason } });
            }),
          ]
        : null,
      ['APPROVED', 'SENT'].includes(p.status) && can('purchase.order.send')
        ? act('Send', () => api('POST', `/procurement/purchase-orders/${p.id}/send`, { body: { channel: 'DOWNLOAD' } }))
        : null,
      ['APPROVED', 'SENT', 'PART_RECEIVED'].includes(p.status) && can('purchase.grn.create') ? action('Receive', () => receiveDialog(p)) : null,
      ['APPROVED', 'SENT', 'PART_RECEIVED'].includes(p.status) && can('purchase.order.create')
        ? act('Revise', () => api('POST', `/procurement/purchase-orders/${p.id}/revise`))
        : null,
      // only a partly received order has a remaining quantity to close (AUX-140)
      p.status === 'PART_RECEIVED' && can('purchase.order.create')
        ? act('Close', async () => {
            const x = await reason('Close the remaining quantity');
            if (x) await api('POST', `/procurement/purchase-orders/${p.id}/close`, { body: { reason: x.reason } });
          })
        : null,
    ];
    const rowActions = (p) =>
      actionGroup(
        rowBtns([
          { label: 'View', run: () => viewOrder(p) },
          {
            label: 'Edit',
            disabled: !(p.status === 'DRAFT' && can('purchase.order.create')),
            why: 'Only a draft order can be edited. An approved order is changed with Revise.',
            run: async () => orderDialog(await api('GET', `/procurement/purchase-orders/${p.id}`)),
          },
          {
            label: 'Delete',
            danger: true,
            disabled: !canDelete(p),
            why: 'This order can no longer be deleted (it has stock received, or is closed or already cancelled).',
            run: async () => {
              const x = await formDialog({
                title: p.number ? `Delete order ${p.number}` : `Delete order (${orderName(p)})`,
                intro: 'The order is cancelled: it stays on record with status Cancelled and can no longer be received against.',
                fields: [{ name: 'reason', label: 'Reason', required: true }],
                submitLabel: 'Delete order',
                submit: async (v) => api('POST', `/procurement/purchase-orders/${p.id}/cancel`, { body: { reason: v.reason } }),
              });
              if (x) await refresh();
            },
          },
        ]),
        actionRow(workflow(p)),
      );
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        can('purchase.order.create') ? h('button', { class: 'btn primary', onClick: () => orderDialog(null) }, 'New order') : null,
      ),
      filteredTable({
        name: 'purchase-orders',
        rows: r.items,
        empty: 'No purchase orders yet.',
        searchPlaceholder: 'Search by order number, supplier, amount...',
        filters: [
          {
            label: 'All statuses',
            options: ['DRAFT', 'SUBMITTED', 'APPROVED', 'SENT', 'PART_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'].map((v) => [v, titleCase(v)]),
            test: (p, v) => p.status === v,
          },
          ...dateRange('orderDate'),
        ],
        columns: [
          {
            title: 'Order',
            render: (p) =>
              h(
                'div',
                {},
                h('strong', {}, p.number ?? 'No number yet'),
                h(
                  'div',
                  { class: 'muted small' },
                  `${p.status === 'SUBMITTED' && !p.number ? 'Number given on approval - ' : ''}rev ${p.revision} - ${p.orderDate}`,
                ),
              ),
          },
          { title: 'Supplier', render: (p) => p.supplierName },
          { title: 'Total', render: (p) => money(p.total) },
          { title: 'GST', render: (p) => (p.intraState ? 'CGST+SGST' : 'IGST') },
          { title: 'Status', render: (p) => st(p.status) },
          { heading: 'Actions', render: rowActions },
        ],
      }),
    );
  }

  // ---- goods receipts ----------------------------------------------------------------------------------------------------------------------
  async function receiptsTab() {
    const [r, orders] = await Promise.all([
      api('GET', '/procurement/goods-receipts?limit=200'),
      api('GET', `/procurement/purchase-orders${qs({ limit: 200 })}`).catch(() => null),
    ]);
    // N3: goods are received from an order, not from this tab, so say which orders can be received and where the button is
    const receiptHint = () => {
      if (!orders) return null;
      const items = orders.items ?? [];
      const ready = items.filter((p) => ['APPROVED', 'SENT', 'PART_RECEIVED'].includes(p.status)).length;
      const waiting = items.filter((p) => p.status === 'SUBMITTED').length;
      const text = ready
        ? `${ready} order${ready === 1 ? ' is' : 's are'} ready to receive. Open Orders and press Receive on the order when the goods arrive.`
        : waiting
          ? `No order is ready to receive yet: ${waiting} order${waiting === 1 ? ' is' : 's are'} waiting for approval. Goods are received against an approved order.`
          : 'Goods are received against an approved purchase order. Create the order under Orders first.';
      return h(
        'div',
        { class: 'notice-bar', role: 'note' },
        h('span', {}, text),
        h('button', { type: 'button', class: 'btn small', onClick: () => ((tab = 'orders'), show()) }, 'Open orders'),
      );
    };
    const act = (label, fn) => action(label, async () => (await fn(), await refresh()));
    const ask = async (title, label) => formDialog({ title, fields: [{ name: 'reason', label, required: true }], submit: async () => {} });
    const viewGrn = async (g) => {
      const x = await api('GET', `/procurement/goods-receipts/${g.id}`);
      await viewDialog(`Receipt ${x.number ?? '(draft)'}`, [
        ['Status', titleCase(x.status)],
        ['Supplier', x.supplierName],
        ['Date', x.receiptDate],
        ['Order', x.poNumber ?? 'No order (direct)'],
        ['Delivery note no.', x.challanNo],
        ['Value', money(x.value)],
        ['Notes', x.notes],
        [
          'Items',
          vTable(
            ['Product', 'Received', 'Accepted', 'Rejected', 'Batch no.', 'Manufactured', 'Expiry'],
            x.lines.map((l) => [
              `${l.skuCode} ${l.skuName ?? ''}`,
              qty(l.receivedQty),
              qty(l.acceptedQty),
              qty(l.rejectedQty),
              l.batchNo,
              l.mfgDate,
              l.expiryDate,
            ]),
          ),
        ],
      ]);
    };
    const canDelete = (g) => (g.status === 'DRAFT' && can('purchase.grn.create')) || (g.status === 'RECEIVED' && can('purchase.grn.reverse'));
    const rowActions = (g) =>
      actionGroup(
        rowBtns([
          { label: 'View', run: () => viewGrn(g) },
          { label: 'Edit', disabled: true, why: 'A goods receipt cannot be edited. Delete a draft, or reverse a posted receipt, and receive again.' },
          {
            label: 'Delete',
            danger: true,
            disabled: !canDelete(g),
            why: g.status === 'RECEIVED' ? 'You need the purchase.grn.reverse permission' : 'Only a draft or a posted receipt can be deleted',
            run: async () => {
              if (g.status === 'DRAFT') {
                if (!(await confirmDialog('Delete draft receipt?', 'The draft is discarded. Nothing was posted to stock.', 'Delete'))) return;
                await api('POST', `/procurement/goods-receipts/${g.id}/cancel`);
              } else {
                const x = await ask(`Delete receipt ${g.number}`, 'Reason');
                if (!x) return;
                await api('POST', `/procurement/goods-receipts/${g.id}/reverse`, { body: { reason: x.reason } });
              }
              toast('Receipt deleted.');
              await refresh();
            },
          },
        ]),
        actionRow(
          g.status === 'RECEIVED' && can('finance.account.view')
            ? action('Entries', () => showEntries({ sourceType: 'procurement.grn', sourceId: g.id }))
            : null,
          g.status === 'DRAFT' && can('purchase.grn.create') ? act('Post', () => api('POST', `/procurement/goods-receipts/${g.id}/receive`)) : null,
          g.status === 'DRAFT' && can('purchase.grn.approve_exception')
            ? act('Approve over-receipt', async () => {
                const x = await ask('Approve over-receipt', 'Reason');
                if (x) await api('POST', `/procurement/goods-receipts/${g.id}/approve-exception`, { body: { reason: x.reason } });
              })
            : null,
        ),
      );
    const list = filteredTable({
      name: 'purchase-receipts',
      rows: r.items,
      empty: 'No goods receipts yet.',
      searchPlaceholder: 'Search by receipt number, supplier, delivery note...',
      filters: [
        { label: 'All statuses', options: [...new Set(r.items.map((g) => g.status))].map((s) => [s, titleCase(s)]), test: (g, v) => g.status === v },
        ...dateRange('receiptDate'),
      ],
      columns: [
        {
          title: 'Receipt',
          render: (g) =>
            h(
              'div',
              {},
              h('strong', {}, g.number ?? 'Draft'),
              h('div', { class: 'muted small' }, `${g.receiptDate}${g.poNumber ? ` - ${g.poNumber}` : ' - no order'}`),
            ),
        },
        { title: 'Supplier', render: (g) => g.supplierName },
        { title: 'Delivery note', render: (g) => g.challanNo ?? '' },
        { title: 'Value', render: (g) => money(g.value) },
        { title: 'Status', render: (g) => st(g.status) },
        { heading: 'Actions', render: rowActions },
      ],
    });
    return h('div', {}, receiptHint(), list);
  }

  // ---- bills, returns ----------------------------------------------------------------------------------------------------------------------
  async function billDialog() {
    const grns = (await api('GET', '/procurement/goods-receipts?status=RECEIVED&limit=200')).items;
    const options = [];
    // the receipts are fetched together, not one after the other
    const fulls = await Promise.all(grns.slice(0, 40).map((g) => api('GET', `/procurement/goods-receipts/${g.id}`)));
    for (const [gi, g] of grns.slice(0, 40).entries()) {
      const full = fulls[gi];
      for (const l of full.lines) {
        const open = Number(l.acceptedQty) - Number(l.billedQty);
        if (open > 0)
          options.push({
            value: l.id,
            label: `${g.number} ${l.skuCode} (to bill ${qty(open)})`,
            supplierId: g.supplierId,
            branchId: g.branchId,
            open,
            rate: l.unitCost,
          });
      }
    }
    const v = await linesDialog({
      title: 'Enter supplier bill',
      intro: 'Pick the receipt lines the supplier billed. The server matches quantity to the receipt and rate to the order.',
      header: [
        { name: 'supplierId', label: 'Supplier', type: 'select', required: true, options: opt(lookups.suppliers, 'id', (s) => s.name) },
        {
          name: 'branchId',
          label: 'Branch',
          type: 'select',
          required: true,
          value: lookups.branches[0]?.id,
          options: opt(lookups.branches, 'id', (b) => b.name),
        },
        { name: 'supplierInvoiceNo', label: 'Supplier invoice no.', required: true },
        { name: 'invoiceDate', label: 'Invoice date', type: 'date', required: true, value: today() },
      ],
      line: [
        { name: 'grnLineId', label: 'Receipt line', type: 'select', wide: true, options },
        { name: 'qty', label: 'Quantity', type: 'number' },
        { name: 'rate', label: 'Rate on bill', type: 'number' },
        { name: 'discountPct', label: 'Disc %', type: 'number' },
      ],
      submit: async (val) => {
        const lines = val.lines.filter((l) => l.grnLineId).map((l) => clean(l));
        await api('POST', '/procurement/purchase-bills', {
          body: { supplierId: val.supplierId, branchId: val.branchId, supplierInvoiceNo: val.supplierInvoiceNo, invoiceDate: val.invoiceDate, lines },
        });
      },
    });
    if (v) await refresh();
  }
  async function directDialog() {
    const v = await linesDialog({
      title: 'Direct purchase (no order)',
      intro: 'Books the stock receipt and the bill together.',
      header: [
        {
          name: 'supplierId',
          label: 'Supplier',
          type: 'select',
          required: true,
          options: opt(
            lookups.suppliers.filter((s) => s.status === 'ACTIVE'),
            'id',
            (s) => s.name,
          ),
        },
        {
          name: 'branchId',
          label: 'Branch',
          type: 'select',
          required: true,
          value: lookups.branches[0]?.id,
          options: opt(lookups.branches, 'id', (b) => b.name),
        },
        {
          name: 'warehouseId',
          label: 'Receive into',
          type: 'select',
          required: true,
          value: lookups.warehouses.find((w) => w.sellable)?.id,
          options: opt(
            lookups.warehouses.filter((w) => w.sellable),
            'id',
            (w) => w.name,
          ),
        },
        { name: 'supplierInvoiceNo', label: 'Supplier invoice no.', required: true },
        { name: 'invoiceDate', label: 'Invoice date', type: 'date', required: true, value: today() },
      ],
      line: [
        { name: 'skuId', label: 'Product', type: 'select', wide: true, options: productOptions() },
        { name: 'qty', label: 'Quantity', type: 'number' },
        { name: 'rate', label: 'Rate', type: 'number' },
        { name: 'batchNo', label: 'Batch no.', group: 'batch' },
        { name: 'mfgDate', label: 'Manufacturing date', type: 'date', group: 'batch' },
        { name: 'expiryDate', label: 'Expiry date', type: 'date', group: 'batch' },
      ],
      productOf: (s) => lookups.products.find((p) => p.id === s.skuId?.value) ?? null,
      dateField: 'invoiceDate',
      submit: async (val) => {
        const lines = val.lines.filter((l) => l.skuId).map((l) => clean(l));
        await api('POST', '/procurement/purchase-bills/direct', {
          body: {
            supplierId: val.supplierId,
            branchId: val.branchId,
            warehouseId: val.warehouseId,
            supplierInvoiceNo: val.supplierInvoiceNo,
            invoiceDate: val.invoiceDate,
            lines,
          },
        });
      },
    });
    if (v) await refresh();
  }
  async function returnDialog(b) {
    const full = await api('GET', `/procurement/purchase-bills/${b.id}`);
    const v = await linesDialog({
      title: `Return goods - ${full.number}`,
      intro: 'Stock leaves at cost and a debit note reduces what you owe the supplier.',
      header: [
        { name: 'returnDate', label: 'Date', type: 'date', required: true, value: today() },
        {
          name: 'reason',
          label: 'Reason',
          type: 'select',
          required: true,
          options: ['DEFECTIVE', 'EXPIRED', 'NEAR_EXPIRY_AGREEMENT', 'WRONG_ITEM', 'EXCESS', 'RECALL', 'PRICE_DISPUTE'].map((x) => ({ value: x, label: x })),
        },
      ],
      line: [
        {
          name: 'billLineId',
          label: 'Bill line',
          wide: true,
          type: 'select',
          options: full.lines.map((l) => ({ value: l.id, label: `${l.skuCode} (billed ${qty(l.qty)}, returned ${qty(l.returnedQty)})` })),
        },
        { name: 'qty', label: 'Return qty', type: 'number' },
      ],
      submitLabel: 'Post debit note',
      submit: async (val) => {
        await api('POST', '/procurement/purchase-returns', {
          body: { billId: b.id, returnDate: val.returnDate, reason: val.reason, lines: val.lines.filter((l) => l.billLineId).map((l) => clean(l)) },
        });
      },
    });
    if (v) await refresh();
  }
  async function billsTab() {
    const r = await api('GET', '/procurement/purchase-bills?limit=200');
    const act = (label, fn) => action(label, async () => (await fn(), await refresh()));
    const payState = (b) => (b.status === 'POSTED' ? b.paymentStatus : b.status);
    const overdue = (b) => b.status === 'POSTED' && Number(b.outstanding) > 0 && (b.dueDate ?? '9999') < today();
    const viewBill = async (b) => {
      const x = await api('GET', `/procurement/purchase-bills/${b.id}`);
      await viewDialog(`Bill ${x.number ?? '(draft)'}`, [
        ['Status', titleCase(payState(x))],
        ['Match', titleCase(x.matchStatus)],
        ['Supplier', x.supplierName],
        ['Supplier invoice', `${x.supplierInvoiceNo} (${x.invoiceDate})`],
        ['Due date', x.dueDate],
        ['Subtotal', money(x.subtotal)],
        ['GST', `CGST ${money(x.cgst)}, SGST ${money(x.sgst)}, IGST ${money(x.igst)}`],
        ['Total', money(x.total)],
        ['Paid', money(x.paid)],
        ['Returned', money(x.returned)],
        ['Outstanding', x.status === 'POSTED' ? money(x.outstanding) : null],
        ['Variance accepted', x.overrideReason],
        [
          'Items',
          vTable(
            ['Product', 'Qty', 'Rate', 'Tax', 'Total', 'Match'],
            x.lines.map((l) => [
              `${l.skuCode} ${l.skuName ?? ''}`,
              qty(l.qty),
              money(l.rate),
              money(l.taxAmount),
              money(l.lineTotal),
              titleCase(l.matchStatus),
            ]),
          ),
        ],
      ]);
    };
    const rowActions = (b) =>
      actionGroup(
        rowBtns([
          { label: 'View', run: () => viewBill(b) },
          {
            label: 'Edit',
            disabled: true,
            why: 'A bill cannot be edited. Delete a draft and enter it again, or use Return / a credit note for a posted bill.',
          },
          {
            label: 'Delete',
            danger: true,
            disabled: !(b.status === 'DRAFT' && can('purchase.bill.create')),
            why:
              b.status === 'DRAFT'
                ? 'You need the purchase.bill.create permission'
                : 'A posted bill is a record. Use Return, or a credit note under Credit & debit notes.',
            run: async () => {
              if (!(await confirmDialog('Delete draft bill?', 'The draft is discarded. Nothing was posted to the books.', 'Delete'))) return;
              await api('DELETE', `/procurement/purchase-bills/${b.id}`);
              toast('Bill deleted.');
              await refresh();
            },
          },
        ]),
        actionRow(
          b.status === 'POSTED' && can('finance.account.view')
            ? action('Entries', () => showEntries({ sourceType: 'procurement.bill', sourceId: b.id }))
            : null,
          b.status === 'DRAFT' && can('purchase.bill.create') ? act('Post', () => api('POST', `/procurement/purchase-bills/${b.id}/post`)) : null,
          b.status === 'DRAFT' && b.matchStatus === 'VARIANCE' && !b.overrideBy && can('purchase.bill.override')
            ? act('Accept variance', async () => {
                const x = await formDialog({
                  title: 'Accept price variance',
                  fields: [{ name: 'reason', label: 'Reason', required: true }],
                  submit: async () => {},
                });
                if (x) await api('POST', `/procurement/purchase-bills/${b.id}/override`, { body: { reason: x.reason } });
              })
            : null,
          b.status === 'POSTED' && b.kind !== 'OPENING' && can('purchase.return.create') ? action('Return', () => returnDialog(b)) : null,
        ),
      );
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        can('purchase.bill.create') ? h('button', { class: 'btn primary', onClick: billDialog }, 'Enter bill') : null,
        can('purchase.bill.direct') ? h('button', { class: 'btn', onClick: directDialog }, 'Direct purchase') : null,
      ),
      filteredTable({
        name: 'purchase-bills',
        rows: r.items,
        empty: 'No purchase bills yet.',
        searchPlaceholder: 'Search by bill number, supplier, invoice...',
        filters: [
          {
            label: 'All statuses',
            options: [...new Set(r.items.map(payState)), 'OVERDUE'].map((s) => [s, titleCase(s)]),
            test: (b, v) => (v === 'OVERDUE' ? overdue(b) : payState(b) === v),
          },
          { label: 'Any match', options: [...new Set(r.items.map((b) => b.matchStatus))].map((s) => [s, titleCase(s)]), test: (b, v) => b.matchStatus === v },
          ...dateRange('invoiceDate'),
        ],
        columns: [
          {
            title: 'Bill',
            render: (b) => h('div', {}, h('strong', {}, b.number ?? 'Draft'), h('div', { class: 'muted small' }, `${b.supplierInvoiceNo} - ${b.invoiceDate}`)),
          },
          { title: 'Supplier', render: (b) => b.supplierName },
          { title: 'Total', render: (b) => money(b.total) },
          { title: 'Outstanding', render: (b) => (b.status === 'POSTED' ? money(b.outstanding) : '-') },
          { title: 'Match', render: (b) => st(b.matchStatus) },
          { title: 'Status', render: (b) => (overdue(b) ? badge('Overdue', 'bad') : st(payState(b))) },
          { heading: 'Actions', render: rowActions },
        ],
      }),
    );
  }

  // ---- payments ----------------------------------------------------------------------------------------------------------------------------
  async function payDialog() {
    const v = await formDialog({
      title: 'Pay supplier',
      intro: 'Without allocations the payment settles the oldest due bills first; anything left over stays as an advance.',
      fields: [
        { name: 'supplierId', label: 'Supplier', type: 'select', required: true, options: opt(lookups.suppliers, 'id', (s) => s.name) },
        {
          name: 'branchId',
          label: 'Branch',
          type: 'select',
          required: true,
          value: lookups.branches[0]?.id,
          options: opt(lookups.branches, 'id', (b) => b.name),
        },
        { name: 'paymentDate', label: 'Date', type: 'date', required: true, value: today() },
        { name: 'modeCode', label: 'Mode', type: 'select', required: true, options: opt(lookups.modes, 'code', (m) => m.code) },
        { name: 'amount', label: 'Amount', type: 'number', required: true },
        { name: 'reference', label: 'Reference' },
      ],
      // a payment far above what is owed is allowed (it becomes an advance) but is usually a typing slip
      warn: async (val) => {
        if (!val.supplierId || !val.amount) return null;
        const l = await api('GET', `/procurement/suppliers/${val.supplierId}/ledger`).catch(() => null);
        const due = Number(l?.outstandingBills ?? 0);
        const amt = Number(val.amount);
        return l && amt > due
          ? `You are paying ${money(amt)} but only ${money(due)} is due on open bills. The extra ${money(amt - due)} will be kept as an advance to this supplier.`
          : null;
      },
      submit: async (val) => {
        await api('POST', '/procurement/supplier-payments', { body: clean(val) });
      },
    });
    if (v) await refresh();
  }
  async function paymentsTab() {
    const r = await api('GET', '/procurement/supplier-payments?limit=200');
    const viewPayment = async (p) => {
      const x = await api('GET', `/procurement/supplier-payments/${p.id}`);
      await viewDialog(`Payment ${x.number}`, [
        ['Supplier', x.supplierName],
        ['Date', x.paymentDate],
        ['Mode', x.modeCode],
        ['Reference', x.reference],
        ['Amount', money(x.amount)],
        ['TDS withheld', Number(x.tdsWithheld) ? money(x.tdsWithheld) : null],
        ['Allocated to bills', money(x.allocated)],
        ['Advance (unallocated)', Number(x.advance) > 0 ? money(x.advance) : null],
        [
          'Allocations',
          (x.allocations ?? []).length
            ? vTable(
                ['Bill', 'Supplier invoice', 'Amount'],
                x.allocations.map((a) => [a.billNumber ?? '', a.invoiceNo, money(a.amount)]),
              )
            : null,
        ],
      ]);
    };
    const rowActions = (p) =>
      rowBtns([
        { label: 'View', run: () => viewPayment(p) },
        {
          // a posted payment is never edited; the one change is setting its advance against open bills, so the button says that (AUX-141)
          label: 'Allocate advance',
          disabled: !(Number(p.advance) > 0 && can('purchase.payment.create')),
          why: 'A payment cannot be changed. The only correction is to set an advance against open bills, and this payment has none.',
          run: async () => {
            if (
              !(await confirmDialog(
                'Allocate advance',
                `The ${money(p.advance)} advance from ${p.number} will be set against ${p.supplierName}'s oldest open bills.`,
                'Allocate',
              ))
            )
              return;
            await api('POST', `/procurement/supplier-payments/${p.id}/allocate`, { body: {} });
            toast('Advance allocated.');
            await refresh();
          },
        },
        { label: 'Delete', danger: true, disabled: true, why: 'A payment is a financial record and is never erased.' },
      ]);
    return h(
      'div',
      {},
      h('div', { class: 'toolbar' }, can('purchase.payment.create') ? h('button', { class: 'btn primary', onClick: payDialog }, 'Pay supplier') : null),
      filteredTable({
        name: 'purchase-payments',
        rows: r.items,
        empty: 'No payments yet.',
        searchPlaceholder: 'Search by payment number, supplier, reference...',
        filters: [
          { label: 'All modes', options: [...new Set(r.items.map((p) => p.modeCode))].map((m) => [m, m]), test: (p, v) => p.modeCode === v },
          {
            label: 'Any allocation',
            options: [
              ['ADVANCE', 'Has an advance'],
              ['SETTLED', 'Fully allocated'],
            ],
            test: (p, v) => (Number(p.advance) > 0 ? 'ADVANCE' : 'SETTLED') === v,
          },
          ...dateRange('paymentDate'),
        ],
        columns: [
          {
            title: 'Payment',
            render: (p) =>
              h(
                'div',
                {},
                h('strong', {}, p.number),
                h('div', { class: 'muted small' }, `${p.paymentDate} - ${p.modeCode}${p.reference ? ` - ${p.reference}` : ''}`),
              ),
          },
          { title: 'Supplier', render: (p) => p.supplierName },
          { title: 'Amount', render: (p) => money(p.amount) },
          { title: 'Allocated', render: (p) => money(p.allocated) },
          { title: 'Advance', render: (p) => (Number(p.advance) > 0 ? badge(money(p.advance), 'warn') : '-') },
          { heading: 'Actions', render: rowActions },
        ],
      }),
    );
  }

  // ---- UC-356 supplier credit / debit notes ----------------------------------------------------------------------------------------------------------
  // REDUCTION = the supplier's credit note: we owe less on ONE posted bill. INCREASE = the supplier's debit note: we owe more (it becomes a bill of its own).
  // Tax moves only when the supplier's own GST document number and date are entered with the tax amounts printed on it; the system never works the tax out itself.
  async function adjustmentsTab() {
    const r = await api('GET', '/procurement/supplier-adjustments');
    const rows = Array.isArray(r) ? r : (r.items ?? []);
    const supplierName = new Map(lookups.suppliers.map((s) => [s.id, s.name]));
    const add = async () => {
      const open = await api('GET', '/procurement/purchase-bills?open=true&limit=200');
      const bills = (open.items ?? []).filter((b) => b.status === 'POSTED' && b.kind !== 'ADJUSTMENT');
      const key = crypto.randomUUID(); // one key per dialog: a double click or a retry never posts two notes
      await formDialog({
        title: 'Supplier credit or debit note',
        intro:
          'Credit note: pick the bill it lowers. Debit note: leave the bill empty. Tick "GST document" only if the supplier issued one, and key the number, date and tax exactly as printed on it.',
        fields: [
          { name: 'supplierId', label: 'Supplier', type: 'select', required: true, options: opt(lookups.suppliers, 'id', (s) => s.name) },
          { name: 'branchId', label: 'Branch', type: 'select', required: true, options: opt(lookups.branches, 'id', (b) => b.name) },
          {
            name: 'kind',
            label: 'Type',
            type: 'select',
            required: true,
            options: [
              { value: 'REDUCTION', label: 'Credit note - we owe less' },
              { value: 'INCREASE', label: 'Debit note - we owe more' },
            ],
          },
          {
            name: 'billId',
            label: 'Bill lowered (credit note only)',
            type: 'select',
            options: [
              { value: '', label: '-' },
              ...bills.map((b) => ({ value: b.id, label: `${b.number} - ${b.supplierName} - due ${money(b.outstanding)}` })),
            ],
          },
          { name: 'taxable', label: 'Amount before tax', type: 'number', required: true, attrs: { min: '0.01' } },
          {
            name: 'accountCode',
            label: 'Account',
            type: 'select',
            options: [
              { value: '', label: 'Default' },
              { value: '5040', label: '5040 - Purchase variance' },
              { value: '6030', label: '6030 - Expense (debit note)' },
            ],
          },
          { name: 'gstDocument', label: 'Backed by the supplier GST document', type: 'checkbox' },
          { name: 'supplierDocNo', label: 'Supplier document number' },
          { name: 'supplierDocDate', label: 'Supplier document date', type: 'date' },
          { name: 'cgst', label: 'CGST (as printed)', type: 'number', attrs: { min: '0' } },
          { name: 'sgst', label: 'SGST (as printed)', type: 'number', attrs: { min: '0' } },
          { name: 'igst', label: 'IGST (as printed)', type: 'number', attrs: { min: '0' } },
          { name: 'adjustmentDate', label: 'Date', type: 'date', value: new Date().toISOString().slice(0, 10) },
          { name: 'reason', label: 'Reason', type: 'textarea', required: true, attrs: { minlength: '3', maxlength: '500' } },
        ],
        submitLabel: 'Post note',
        submit: async (x) => {
          if (x.kind === 'REDUCTION' && !x.billId) throw new Error('A credit note must name the bill it lowers.');
          if (x.kind === 'INCREASE' && x.billId) throw new Error('A debit note creates its own bill; leave the bill empty.');
          const tax = ['cgst', 'sgst', 'igst'].some((k) => Number(x[k]) > 0);
          if (tax && !x.gstDocument) throw new Error('Tax can be entered only with the supplier GST document.');
          if (x.gstDocument && (!x.supplierDocNo || !x.supplierDocDate)) throw new Error('Enter the supplier document number and date.');
          const res = await api('POST', '/procurement/supplier-adjustments', {
            headers: { 'Idempotency-Key': key },
            body: {
              supplierId: x.supplierId,
              branchId: x.branchId,
              kind: x.kind,
              ...(x.billId ? { billId: x.billId } : {}),
              taxable: x.taxable,
              ...(x.accountCode ? { accountCode: x.accountCode } : {}),
              gstDocument: x.gstDocument,
              ...(x.gstDocument ? { supplierDocNo: x.supplierDocNo, supplierDocDate: x.supplierDocDate } : {}),
              ...(tax ? { cgst: x.cgst || '0', sgst: x.sgst || '0', igst: x.igst || '0' } : {}),
              ...(x.adjustmentDate ? { adjustmentDate: x.adjustmentDate } : {}),
              reason: x.reason,
            },
          });
          toast(`Note ${res.number} posted for ${money(res.total)}.`);
        },
      });
    };
    return h(
      'div',
      {},
      can('purchase.supplier.adjustment')
        ? h(
            'div',
            { class: 'toolbar' },
            action('New supplier note', async () => void (await add()), { cls: 'btn primary', after: show }),
          )
        : null,
      table(
        [
          { title: 'Number', render: (x) => h('div', {}, h('strong', {}, x.number), h('div', { class: 'muted small' }, x.adjustmentDate)) },
          { title: 'Supplier', render: (x) => supplierName.get(x.supplierId) ?? x.supplierId.slice(0, 8) },
          { title: 'Type', render: (x) => badge(x.kind === 'REDUCTION' ? 'Credit note' : 'Debit note', x.kind === 'REDUCTION' ? 'ok' : 'warn') },
          { title: 'Tax', render: (x) => (Number(x.taxTotal) > 0 ? money(x.taxTotal) : '-') },
          { title: 'Total', render: (x) => money(x.total) },
          { title: 'Supplier document', render: (x) => (x.gstDocument ? `${x.supplierDocNo} (${x.supplierDocDate})` : 'none') },
          { title: 'Reason', render: (x) => x.reason },
        ],
        rows,
        'No supplier notes yet.',
      ),
    );
  }

  // ---- reports -----------------------------------------------------------------------------------------------------------------------------
  async function reportsTab() {
    const [aging, reg, pend] = await Promise.all([
      can('purchase.supplier.ledger.view') ? api('GET', '/procurement/reports/payables-aging') : { rows: [], totals: {}, total: '0' },
      can('reports.purchase') ? api('GET', '/procurement/reports/purchase-register') : { rows: [], totals: {} },
      api('GET', '/procurement/reports/pending-orders'),
    ]);
    // one search box above the three reports; each report keeps its own pages
    const setters = [];
    const bind = (set) => setters.push(set);
    const globalSearch = h('input', {
      type: 'search',
      class: 'table-search',
      placeholder: 'Search all reports: supplier, document number, product...',
      'aria-label': 'Search all reports',
      autocomplete: 'off',
      maxlength: 80,
      onInput: (e) => setters.forEach((set) => set(e.target.value)),
    });
    const tax = (x) => Number(x.cgst) + Number(x.sgst) + Number(x.igst);
    const viewRegister = (x) =>
      viewDialog(`${titleCase(x.type)} ${x.number ?? ''}`, [
        ['Date', x.date],
        ['Supplier', x.supplierName],
        ['GSTIN', x.gstin ?? 'Unregistered'],
        ['Taxable amount', money(x.taxable)],
        ['CGST', money(x.cgst)],
        ['SGST', money(x.sgst)],
        ['IGST', money(x.igst)],
        ['Total tax', money(tax(x))],
        ['Total', money(x.total)],
      ]);
    // one report at a time, picked from the list; a search still looks through all of them (AUX-143)
    const picker = h(
      'select',
      { 'aria-label': 'Report', onChange: () => showReport() },
      h('option', { value: '0' }, 'Payables ageing'),
      h('option', { value: '1' }, 'Pending order quantities'),
      h('option', { value: '2' }, 'Purchase register'),
      h('option', { value: 'all' }, 'All reports'),
    );
    let body;
    const showReport = () => {
      const searching = !!body.querySelector('input[type=search]')?.value.trim();
      [...body.querySelectorAll(':scope > section')].forEach((s, i) => (s.hidden = !searching && picker.value !== 'all' && picker.value !== String(i)));
    };
    globalSearch.addEventListener('input', () => showReport());
    body = h(
      'div',
      {},
      h('div', { class: 'toolbar' }, picker, globalSearch),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, `Payables ageing as of ${aging.asOf ?? today()}`),
        table(
          [
            { title: 'Supplier', render: (x) => x.supplierName },
            ...['NOT_DUE', '1-30', '31-60', '61-90', '90+'].map((b) => ({ title: b.replace('_', ' '), render: (x) => money(x.buckets[b]) })),
            { title: 'Total', render: (x) => money(x.total) },
            { title: 'Advance', render: (x) => money(x.unallocatedAdvance) },
            {
              heading: 'Actions',
              render: (x) => rowBtns([{ label: 'View', run: () => supplierLedger({ id: x.supplierId, name: x.supplierName }) }]),
            },
          ],
          aging.rows,
          'Nothing is owed.',
          { name: 'purchase-ageing', search: false, pager: true, bindSearch: bind },
        ),
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Pending order quantities'),
        table(
          [
            { title: 'Order', render: (x) => x.number },
            { title: 'Supplier', render: (x) => x.supplierName },
            { title: 'Product', render: (x) => x.skuCode },
            { title: 'Ordered', render: (x) => qty(x.ordered) },
            { title: 'Received', render: (x) => qty(x.received) },
            { title: 'Pending', render: (x) => qty(x.pending) },
            { title: 'Due', render: (x) => (x.overdue ? badge(`Overdue ${x.expectedDate}`, 'off') : (x.expectedDate ?? '-')) },
            {
              heading: 'Actions',
              render: (x) =>
                rowBtns([
                  {
                    label: 'View',
                    run: () =>
                      viewDialog(`Order ${x.number}`, [
                        ['Supplier', x.supplierName],
                        ['Product', x.skuCode],
                        ['Ordered', qty(x.ordered)],
                        ['Received', qty(x.received)],
                        ['Pending', qty(x.pending)],
                        ['Expected by', x.expectedDate],
                        ['Overdue', x.overdue ? 'Yes' : 'No'],
                      ]),
                  },
                ]),
            },
          ],
          pend.items,
          'No open orders.',
          { name: 'purchase-pending', search: false, pager: true, bindSearch: bind },
        ),
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Purchase register'),
        table(
          [
            { title: 'Date', render: (x) => x.date },
            { title: 'Document', render: (x) => `${titleCase(x.type)} ${x.number ?? ''}` },
            { title: 'Supplier', render: (x) => x.supplierName },
            { title: 'GSTIN', render: (x) => x.gstin ?? 'Unregistered' },
            { title: 'Taxable', render: (x) => money(x.taxable) },
            { title: 'CGST', render: (x) => money(x.cgst) },
            { title: 'SGST', render: (x) => money(x.sgst) },
            { title: 'IGST', render: (x) => money(x.igst) },
            { title: 'Total', render: (x) => money(x.total) },
            { heading: 'Actions', render: (x) => rowBtns([{ label: 'View', run: () => viewRegister(x) }]) },
          ],
          reg.rows,
          'No purchases in this period.',
          { name: 'purchase-register', search: false, pager: true, bindSearch: bind },
        ),
        reg.rows.length
          ? h('div', { class: 'totals-line' }, [
              h('span', {}, ['Taxable ', h('strong', {}, money(reg.totals.taxable))]),
              h('span', {}, ['GST ', h('strong', {}, money(tax(reg.totals)))]),
              h('span', {}, ['Total ', h('strong', {}, money(reg.totals.total))]),
            ])
          : null,
      ),
    );
    showReport();
    return body;
  }

  const TABS = [
    ['dashboard', 'Dashboard', () => purchaseDashboard(ctx, (k) => ((tab = k), show()))],
    ['orders', 'Orders', ordersTab],
    ['receipts', 'Receipts', receiptsTab],
    ['bills', 'Bills & returns', billsTab],
    ['payments', 'Payments', paymentsTab],
    // the API lets only a person with the supplier ledger right read these, so only that person gets the tab
    ...(can('purchase.supplier.ledger.view') ? [['adjustments', 'Credit & debit notes', adjustmentsTab]] : []),
    ['suppliers', 'Suppliers', suppliersTab],
    ['reports', 'Reports', reportsTab],
  ];
  async function show() {
    const cur = TABS.find((t) => t[0] === tab) ?? TABS[0];
    const content = h('div', {}, h('p', { class: 'muted' }, 'Loading...'));
    root.replaceChildren(
      page(
        'Purchases',
        'Suppliers, orders, goods receipts, bills, returns and payments.',
        h(
          'div',
          { class: 'tabs', role: 'tablist' },
          TABS.map(([k, label]) =>
            h(
              'button',
              {
                type: 'button',
                class: `tab${k === cur[0] ? ' on' : ''}`,
                role: 'tab',
                'aria-selected': k === cur[0] ? 'true' : 'false',
                onClick: () => ((tab = k), show()),
              },
              label,
            ),
          ),
        ),
        content,
      ),
    );
    try {
      content.replaceChildren(await cur[2]());
    } catch (e) {
      content.replaceChildren(h('p', { class: 'form-error', role: 'alert' }, e.message));
      toast(e.message, 'err');
    }
  }
  await lookup();
  ctx.mount(root);
  await show();
  if (startNew && root.isConnected) await orderDialog(null); // not when the person closed the window while it was loading
}
