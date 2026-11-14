// M06 Procurement & Suppliers screens (UC-091..110): suppliers with bank accounts and ledger, purchase orders, goods receipts, bills with the three-way match, returns and payments,
// payables ageing, purchase register. Hides what the user may not do (the API still authorises every call). Nothing here has been exercised in a real browser yet - see the M06 tracker.
import { api, qs } from '../api.js';
import { action, badge, confirmDialog, formDialog, h, page, table, toast } from '../ui.js';
import { money } from '../ui.js';
import { showEntries } from './finance.js';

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
const today = () => new Date().toISOString().slice(0, 10);
const st = (s) => badge(s.replaceAll('_', ' '), KIND[s]);
const opt = (rows, value, label) => rows.map((r) => ({ value: r[value], label: label(r) }));

let tab = 'orders';

export async function purchasePage(ctx) {
  const root = h('div');
  const can = (p) => ctx.perms.includes(p);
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
  function linesDialog({ title, header, line, rows = [{}], submitLabel, submit, intro }) {
    return new Promise((resolve) => {
      const dlg = h('dialog', { class: 'modal wide' });
      const err = h('p', { class: 'form-error', role: 'alert' });
      const hv = {};
      const mk = (f, store) => {
        let input;
        if (f.type === 'select')
          input = h('select', { name: f.name, required: f.required }, [
            h('option', { value: '' }, '-'),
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
          });
        store[f.name] = input;
        return input;
      };
      const headFields = header.map((f) => h('label', { class: 'field' }, h('span', {}, f.label, f.required ? ' *' : ''), mk(f, hv)));
      const body = h('tbody');
      const addRow = (init = {}) => {
        const store = {};
        const tr = h(
          'tr',
          {},
          line.map((f) => h('td', { 'data-label': f.label }, mk({ ...f, value: init[f.name] ?? f.value }, store))),
          h('td', {}, h('button', { type: 'button', class: 'btn small', onClick: () => (tr.remove(), lineStores.splice(lineStores.indexOf(store), 1)) }, 'x')),
        );
        lineStores.push(store);
        body.append(tr);
      };
      const lineStores = [];
      const read = () => {
        const v = Object.fromEntries(Object.entries(hv).map(([k, el]) => [k, el.value.trim()]));
        v.lines = lineStores.map((s) => Object.fromEntries(Object.entries(s).map(([k, el]) => [k, el.value.trim()])));
        return v;
      };
      const close = (val) => (dlg.close(), dlg.remove(), resolve(val));
      const save = h('button', { type: 'submit', class: 'btn primary' }, submitLabel ?? 'Save');
      const form = h(
        'form',
        {
          method: 'dialog',
          onSubmit: async (e) => {
            e.preventDefault();
            save.disabled = true;
            err.textContent = '';
            try {
              const v = read();
              await submit(v);
              close(v);
            } catch (x) {
              err.textContent = x.message;
              save.disabled = false;
            }
          },
        },
        h('h2', {}, title),
        intro ? h('p', { class: 'muted' }, intro) : null,
        headFields,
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
                line.map((f) => h('th', {}, f.label)),
                h('th'),
              ),
            ),
            body,
          ),
        ),
        h('button', { type: 'button', class: 'btn small', onClick: () => addRow() }, 'Add line'),
        err,
        h('div', { class: 'actions' }, h('button', { type: 'button', class: 'btn', onClick: () => close(null) }, 'Cancel'), save),
      );
      dlg.append(form);
      dlg.addEventListener('cancel', () => close(null));
      document.body.append(dlg);
      rows.forEach(addRow);
      dlg.showModal();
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
  async function suppliersTab() {
    const f = { q: '' };
    const out = h('div');
    async function load() {
      const r = await api('GET', `/procurement/suppliers${qs({ q: f.q, limit: 200 })}`);
      out.replaceChildren(
        table(
          [
            { title: 'Code', render: (s) => s.code },
            { title: 'Supplier', render: (s) => h('div', {}, h('strong', {}, s.name), h('div', { class: 'muted small' }, s.gstin ?? 'Unregistered')) },
            { title: 'Credit', render: (s) => `${s.creditDays} days` },
            { title: 'Status', render: (s) => st(s.status) },
            { title: '', render: (s) => supplierActions(s) },
          ],
          r.items,
          'No suppliers yet.',
        ),
      );
    }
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
    const ledger = async (s) => {
      const l = await api('GET', `/procurement/suppliers/${s.id}/ledger`);
      await formDialog({
        title: `${s.name} - ledger`,
        intro: `Closing balance ${money(l.closing)} (positive = we owe the supplier). Open bills ${money(l.outstandingBills)}, unallocated advance ${money(l.unallocatedAdvance)}.`,
        fields: [],
        submitLabel: 'Close',
        submit: async () => {},
      });
    };
    const banks = async (s) => {
      const b = await api('GET', `/procurement/suppliers/${s.id}/banks`);
      const rows = b.items.map((x) => `${x.accountName} ${x.accountNo} ${x.ifsc} - ${x.status}`).join('\n') || 'No bank accounts yet.';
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
    const supplierActions = (s) =>
      h(
        'div',
        { class: 'row-actions' },
        can('purchase.supplier.ledger.view') ? action('Ledger', () => ledger(s)) : null,
        action('Bank', () => banks(s)),
        can('purchase.supplier.manage') ? action('Edit', () => create(s)) : null,
        can('purchase.supplier.manage') && s.status !== 'BLOCKED' ? action('Block', () => setStatus(s, 'BLOCKED')) : null,
        can('purchase.supplier.manage') && s.status !== 'ACTIVE' ? action('Activate', () => setStatus(s, 'ACTIVE')) : null,
      );
    await load();
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        h('input', { type: 'search', placeholder: 'Search name, code, GSTIN', onChange: (e) => ((f.q = e.target.value.trim()), load()) }),
        can('purchase.supplier.manage') ? h('button', { class: 'btn primary', onClick: () => create(null) }, 'Add supplier') : null,
      ),
      out,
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
        { name: 'orderDate', label: 'Order date', type: 'date', required: true, value: po?.orderDate ?? today() },
        { name: 'expectedDate', label: 'Expected by', type: 'date', value: po?.expectedDate ?? '' },
      ],
      line: [
        { name: 'skuId', label: 'Product', type: 'select', options: productOptions() },
        { name: 'qty', label: 'Quantity', type: 'number' },
        { name: 'rate', label: 'Rate', type: 'number' },
        { name: 'discountPct', label: 'Disc %', type: 'number' },
      ],
      rows: po ? po.lines.map((l) => ({ skuId: l.skuId, qty: qty(l.qty), rate: qty(l.rate), discountPct: qty(l.discountPct) })) : [{}],
      submit: async (val) => {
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
    if (v) await refresh();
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
          label: 'Line',
          type: 'select',
          options: pending.map((l) => ({ value: l.id, label: `${l.skuCode} (pending ${qty(l.pendingQty)})` })),
        },
        { name: 'receivedQty', label: 'Received', type: 'number' },
        { name: 'rejectedQty', label: 'Rejected', type: 'number' },
        {
          name: 'rejectReason',
          label: 'Reason',
          type: 'select',
          options: ['DAMAGED', 'SHORT_EXPIRY', 'WRONG_ITEM', 'QUALITY', 'OTHER'].map((x) => ({ value: x, label: x })),
        },
        { name: 'batchNo', label: 'Batch' },
        { name: 'mfgDate', label: 'Mfg', type: 'date' },
        { name: 'expiryDate', label: 'Expiry', type: 'date' },
      ],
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
  async function ordersTab() {
    const f = { status: '' };
    const out = h('div');
    const reason = async (title) => formDialog({ title, fields: [{ name: 'reason', label: 'Reason', required: true }], submit: async () => {} });
    const act = (label, fn) => action(label, async () => (await fn(), await refresh()));
    const rowActions = (p) =>
      h(
        'div',
        { class: 'row-actions' },
        p.status === 'DRAFT' && can('purchase.order.create')
          ? [
              action('Edit', async () => orderDialog(await api('GET', `/procurement/purchase-orders/${p.id}`))),
              act('Submit', () => api('POST', `/procurement/purchase-orders/${p.id}/submit`, { body: {} })),
            ]
          : null,
        p.status === 'SUBMITTED' && can('purchase.order.approve')
          ? [
              // maker-checker: the person who raised the order cannot approve it, so do not offer a button that can only answer 403
              p.createdBy && p.createdBy === ctx.userSub
                ? h('span', { class: 'muted small' }, 'Another approver must approve this order')
                : act('Approve', () => api('POST', `/procurement/purchase-orders/${p.id}/approve`, { body: {} })),
              act('Reject', async () => {
                const r = await reason('Reject order');
                if (r) await api('POST', `/procurement/purchase-orders/${p.id}/reject`, { body: { reason: r.reason } });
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
        ['PART_RECEIVED', 'RECEIVED'].includes(p.status) && can('purchase.order.create')
          ? act('Close', async () => {
              const r = await reason('Close the remaining quantity');
              if (r) await api('POST', `/procurement/purchase-orders/${p.id}/close`, { body: { reason: r.reason } });
            })
          : null,
        ['DRAFT', 'SUBMITTED', 'REJECTED', 'APPROVED', 'SENT'].includes(p.status) && can('purchase.order.create')
          ? act('Cancel', async () => {
              const r = await reason('Cancel order');
              if (r) await api('POST', `/procurement/purchase-orders/${p.id}/cancel`, { body: { reason: r.reason } });
            })
          : null,
      );
    async function load() {
      const r = await api('GET', `/procurement/purchase-orders${qs({ status: f.status, limit: 200 })}`);
      out.replaceChildren(
        table(
          [
            {
              title: 'Order',
              render: (p) => h('div', {}, h('strong', {}, p.number ?? 'Draft'), h('div', { class: 'muted small' }, `rev ${p.revision} - ${p.orderDate}`)),
            },
            { title: 'Supplier', render: (p) => p.supplierName },
            { title: 'Total', render: (p) => money(p.total) },
            { title: 'GST', render: (p) => (p.intraState ? 'CGST+SGST' : 'IGST') },
            { title: 'Status', render: (p) => st(p.status) },
            { title: '', render: rowActions },
          ],
          r.items,
          'No purchase orders yet.',
        ),
      );
    }
    await load();
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        h(
          'select',
          { onChange: (e) => ((f.status = e.target.value), load()) },
          ['', 'DRAFT', 'SUBMITTED', 'APPROVED', 'SENT', 'PART_RECEIVED', 'RECEIVED', 'CLOSED', 'CANCELLED'].map((v) =>
            h('option', { value: v }, v || 'All statuses'),
          ),
        ),
        can('purchase.order.create') ? h('button', { class: 'btn primary', onClick: () => orderDialog(null) }, 'New order') : null,
      ),
      out,
    );
  }

  // ---- goods receipts ----------------------------------------------------------------------------------------------------------------------
  async function receiptsTab() {
    const r = await api('GET', '/procurement/goods-receipts?limit=200');
    const act = (label, fn) => action(label, async () => (await fn(), await refresh()));
    const ask = async (title, label) => formDialog({ title, fields: [{ name: 'reason', label, required: true }], submit: async () => {} });
    return table(
      [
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
        { title: 'Value', render: (g) => money(g.value) },
        { title: 'Status', render: (g) => st(g.status) },
        {
          title: '',
          render: (g) =>
            h(
              'div',
              { class: 'row-actions' },
              g.status === 'RECEIVED' && can('finance.account.view')
                ? action('Entries', () => showEntries({ sourceType: 'procurement.grn', sourceId: g.id }))
                : null,
              g.status === 'DRAFT' && can('purchase.grn.create')
                ? [
                    act('Post', () => api('POST', `/procurement/goods-receipts/${g.id}/receive`)),
                    act('Discard', () => api('POST', `/procurement/goods-receipts/${g.id}/cancel`)),
                  ]
                : null,
              g.status === 'DRAFT' && can('purchase.grn.approve_exception')
                ? act('Approve over-receipt', async () => {
                    const x = await ask('Approve over-receipt', 'Reason');
                    if (x) await api('POST', `/procurement/goods-receipts/${g.id}/approve-exception`, { body: { reason: x.reason } });
                  })
                : null,
              g.status === 'RECEIVED' && can('purchase.grn.reverse')
                ? act('Reverse', async () => {
                    const x = await ask('Reverse receipt', 'Reason');
                    if (x) await api('POST', `/procurement/goods-receipts/${g.id}/reverse`, { body: { reason: x.reason } });
                  })
                : null,
            ),
        },
      ],
      r.items,
      'No goods receipts yet.',
    );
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
        { name: 'grnLineId', label: 'Receipt line', type: 'select', options },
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
        { name: 'skuId', label: 'Product', type: 'select', options: productOptions() },
        { name: 'qty', label: 'Quantity', type: 'number' },
        { name: 'rate', label: 'Rate', type: 'number' },
        { name: 'batchNo', label: 'Batch' },
        { name: 'mfgDate', label: 'Mfg', type: 'date' },
        { name: 'expiryDate', label: 'Expiry', type: 'date' },
      ],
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
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        can('purchase.bill.create') ? h('button', { class: 'btn primary', onClick: billDialog }, 'Enter bill') : null,
        can('purchase.bill.direct') ? h('button', { class: 'btn', onClick: directDialog }, 'Direct purchase') : null,
      ),
      table(
        [
          {
            title: 'Bill',
            render: (b) => h('div', {}, h('strong', {}, b.number ?? 'Draft'), h('div', { class: 'muted small' }, `${b.supplierInvoiceNo} - ${b.invoiceDate}`)),
          },
          { title: 'Supplier', render: (b) => b.supplierName },
          { title: 'Total', render: (b) => money(b.total) },
          { title: 'Outstanding', render: (b) => (b.status === 'POSTED' ? money(b.outstanding) : '-') },
          { title: 'Match', render: (b) => st(b.matchStatus) },
          { title: 'Status', render: (b) => (b.status === 'POSTED' ? st(b.paymentStatus) : st(b.status)) },
          {
            title: '',
            render: (b) =>
              h(
                'div',
                { class: 'row-actions' },
                b.status === 'POSTED' && can('finance.account.view')
                  ? action('Entries', () => showEntries({ sourceType: 'procurement.bill', sourceId: b.id }))
                  : null,
                b.status === 'DRAFT' && can('purchase.bill.create')
                  ? [
                      act('Post', () => api('POST', `/procurement/purchase-bills/${b.id}/post`)),
                      act('Discard', () => api('DELETE', `/procurement/purchase-bills/${b.id}`)),
                    ]
                  : null,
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
          },
        ],
        r.items,
        'No purchase bills yet.',
      ),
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
    return h(
      'div',
      {},
      h('div', { class: 'toolbar' }, can('purchase.payment.create') ? h('button', { class: 'btn primary', onClick: payDialog }, 'Pay supplier') : null),
      table(
        [
          { title: 'Payment', render: (p) => h('div', {}, h('strong', {}, p.number), h('div', { class: 'muted small' }, `${p.paymentDate} - ${p.modeCode}`)) },
          { title: 'Supplier', render: (p) => p.supplierName },
          { title: 'Amount', render: (p) => money(p.amount) },
          { title: 'Allocated', render: (p) => money(p.allocated) },
          { title: 'Advance', render: (p) => (Number(p.advance) > 0 ? badge(money(p.advance), 'warn') : '-') },
        ],
        r.items,
        'No payments yet.',
      ),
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
    return h(
      'div',
      {},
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
          ],
          aging.rows,
          'Nothing is owed.',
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
            { title: 'Due', render: (x) => (x.overdue ? badge(`overdue ${x.expectedDate}`, 'off') : (x.expectedDate ?? '-')) },
          ],
          pend.items,
          'No open orders.',
        ),
      ),
      h(
        'section',
        { class: 'card' },
        h('h2', {}, 'Purchase register'),
        table(
          [
            { title: 'Date', render: (x) => x.date },
            { title: 'Document', render: (x) => `${x.type.replace('_', ' ')} ${x.number ?? ''}` },
            { title: 'Supplier', render: (x) => x.supplierName },
            { title: 'GSTIN', render: (x) => x.gstin ?? 'Unregistered' },
            { title: 'Taxable', render: (x) => money(x.taxable) },
            { title: 'CGST', render: (x) => money(x.cgst) },
            { title: 'SGST', render: (x) => money(x.sgst) },
            { title: 'IGST', render: (x) => money(x.igst) },
            { title: 'Total', render: (x) => money(x.total) },
          ],
          reg.rows,
          'No purchases in this period.',
        ),
        reg.rows.length
          ? h(
              'p',
              { class: 'muted' },
              `Totals: taxable ${money(reg.totals.taxable)}, GST ${money(Number(reg.totals.cgst) + Number(reg.totals.sgst) + Number(reg.totals.igst))}, total ${money(reg.totals.total)}`,
            )
          : null,
      ),
    );
  }

  const TABS = [
    ['orders', 'Orders', ordersTab],
    ['receipts', 'Receipts', receiptsTab],
    ['bills', 'Bills & returns', billsTab],
    ['payments', 'Payments', paymentsTab],
    ['adjustments', 'Credit & debit notes', adjustmentsTab],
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
                class: k === cur[0] ? 'btn primary' : 'btn',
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
}
