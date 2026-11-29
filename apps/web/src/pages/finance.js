// M10 Accounting & Finance screens: chart of accounts, vouchers (journal, payment, receipt, contra), opening balances, bank accounts, periods, cost centres, settings and the financial
// reports with the control-account reconciliation. Each tab shows only when the signed-in role holds its permission (the API checks again); every figure comes from the API.
import { financeDashboard } from './finance-dashboard.js';
import { api, apiText, qs } from '../api.js';
import { action, badge, confirmDialog, downloadBlob, filteredTable, formDialog, h, rowBtns, section, table, toast, viewDialog } from '../ui.js';
import { tabbed } from './crm-admin.js';
import { analysisTab, bankRecTab, budgetsTab, exceptionsTab, expensesTab, exportTab, pettyTab, yearEndTab } from './finance-ops.js';
import { barChart, compareChart } from './report-kit.js';
import { amt, ask, acctOptions, dateRangeInputs, kpiGrid, loadBase, localDay, modal, money, plain, put, st, titleCase } from './finance-ui.js';

const VOUCHER_LABEL = { JOURNAL: 'Journal', PAYMENT: 'Payment', RECEIPT: 'Receipt', CONTRA: 'Contra', OPENING: 'Opening balances' };
const SOURCE = {
  'sales.invoice': 'Sales invoice',
  'sales.return': 'Sales return',
  'procurement.grn': 'Goods receipt',
  'procurement.bill': 'Purchase bill',
  'procurement.payment': 'Supplier payment',
  'procurement.return': 'Purchase return',
  'credit.receipt': 'Customer receipt',
  'finance.voucher': 'Voucher',
  stock_adjustment: 'Stock adjustment',
};
const sourceName = (t) => SOURCE[t] ?? t;

// ---- "View accounting entries" of any document (UC-178..181, also used by the other screens) ----------------------------------------------------------------------
export async function showEntries({ sourceType, sourceId, journalId }) {
  const list = journalId
    ? [await api('GET', `/finance/journals/${journalId}`)]
    : await Promise.all((await api('GET', `/finance/journals${qs({ sourceType, sourceId })}`)).items.map((j) => api('GET', `/finance/journals/${j.id}`)));
  const body = list.length
    ? list.map((j) =>
        section(
          `${j.date} - ${j.voucherNo ?? sourceName(j.sourceType)} - ${plain(j.purpose)}`,
          j.narration ? h('p', { class: 'muted' }, j.narration) : null,
          j.reversesId ? h('p', {}, badge('reversal of another journal', 'warn')) : null,
          j.reversedById ? h('p', {}, badge('reversed', 'off')) : null,
          table(
            [
              { title: 'Account', render: (l) => `${l.accountCode} - ${l.accountName}` },
              { title: 'Debit', render: (l) => (Number(l.debit) ? amt(l.debit) : '') },
              { title: 'Credit', render: (l) => (Number(l.credit) ? amt(l.credit) : '') },
              { title: 'Note', render: (l) => l.narration ?? '' },
            ],
            j.lines,
            'No lines.',
            { tools: false },
          ),
          h('p', { class: 'muted' }, `Total debit ${money(j.debit)} = total credit ${money(j.credit)}`),
        ),
      )
    : [h('p', { class: 'empty' }, 'This document has no accounting entries.')];
  modal('Accounting entries', ...body);
}

// ---- general ledger of one account (used from the chart and the reports) -------------------------------------------------------------------------------------------
async function ledgerDialog(account, from, to) {
  const r = await api('GET', `/reports/general-ledger${qs({ accountId: account.id, from, to })}`);
  modal(
    `${account.code} - ${account.name}`,
    h('p', { class: 'muted' }, `${r.from ?? 'Beginning'} to ${r.to}. Opening ${money(r.opening)}, closing ${money(r.closing)}.`),
    table(
      [
        { title: 'Date', render: (e) => e.date },
        { title: 'Voucher / source', render: (e) => e.voucherNo ?? sourceName(e.sourceType) },
        { title: 'Narration', render: (e) => e.narration ?? plain(e.purpose) },
        { title: 'Debit', render: (e) => (Number(e.debit) ? amt(e.debit) : '') },
        { title: 'Credit', render: (e) => (Number(e.credit) ? amt(e.credit) : '') },
        { title: 'Balance', render: (e) => amt(e.running) },
        { title: '', render: (e) => action('Entries', () => showEntries({ journalId: e.journalId })) },
      ],
      r.entries,
      'No postings in this period.',
      { tools: false },
    ),
    r.truncated ? h('p', { class: 'muted' }, 'Only the first entries are shown; narrow the dates.') : null,
  );
}

// ---- voucher editor ------------------------------------------------------------------------------------------------------------------------------------------------------
function voucherEditor({ kind, existing, base, perms }) {
  const cashBank = base.accounts.filter((a) => a.cashBank);
  const others = base.accounts.filter((a) => !a.cashBank && !(a.isControl && !perms.includes('finance.voucher.restricted')));
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'modal wide' });
    const err = h('p', { class: 'form-error', role: 'alert' });
    const sel = (name, options, value, blank) =>
      h(
        'select',
        { name },
        blank ? h('option', { value: '' }, blank) : null,
        options.map((o) => h('option', { value: o.value, selected: o.value === value || null }, o.label)),
      );
    const date = h('input', { type: 'date', name: 'voucherDate', value: existing?.voucherDate ?? localDay(), max: localDay(), required: true });
    const narration = h('input', {
      type: 'text',
      name: 'narration',
      value: existing?.narration ?? '',
      maxlength: 500,
      required: true,
      placeholder: 'What is this entry for?',
    });
    const branch = sel(
      'branchId',
      base.branches.map((b) => ({ value: b.id, label: b.name })),
      existing?.branchId ?? (base.branches.length === 1 ? base.branches[0].id : ''),
      '(whole franchise)',
    );
    const attach = h('input', {
      type: 'text',
      name: 'attachmentRef',
      value: existing?.attachmentRef ?? '',
      maxlength: 300,
      placeholder: 'Bill or slip number',
    });
    const head = [
      h('label', { class: 'field' }, h('span', {}, 'Date *'), date),
      h('label', { class: 'field' }, h('span', {}, 'Narration *'), narration),
      h('label', { class: 'field' }, h('span', {}, 'Branch'), branch),
      h('label', { class: 'field' }, h('span', {}, 'Bill / slip reference'), attach),
    ];
    const rows = [];
    const grid = h('tbody');
    const diff = h('p', { class: 'muted' });
    let fromSel, toSel, bankSel, amount, shift;
    const ccOptions = base.costCentres.map((c) => ({ value: c.id, label: `${c.code} - ${c.name}` }));
    const recompute = () => {
      if (kind === 'CONTRA') return;
      if (kind === 'JOURNAL') {
        const d = rows.reduce((s, r) => s + Number(r.debit.value || 0), 0);
        const c = rows.reduce((s, r) => s + Number(r.credit.value || 0), 0);
        diff.textContent = `Debit ${money(d)} | Credit ${money(c)} | ${Math.abs(d - c) < 0.005 ? 'Balanced' : `Difference ${money(d - c)}`}`;
      } else {
        diff.textContent = `Total ${money(rows.reduce((s, r) => s + Number(r.amount.value || 0), 0))}`;
      }
    };
    const addRow = (p = {}) => {
      const r = {};
      r.account = sel(
        'accountId',
        acctOptions(kind === 'JOURNAL' ? base.accounts.filter((a) => !(a.isControl && !perms.includes('finance.voucher.restricted'))) : others),
        p.accountId,
        'Choose account',
      );
      r.cc = sel('costCentreId', ccOptions, p.costCentreId ?? '', '(none)');
      r.note = h('input', { type: 'text', name: 'narration', maxlength: 300, value: p.narration ?? '' });
      const cells = [h('td', { 'data-label': 'Account' }, r.account)];
      if (kind === 'JOURNAL') {
        r.debit = h('input', { type: 'number', name: 'debit', min: '0', step: '0.01', value: Number(p.debit) ? p.debit : '' });
        r.credit = h('input', { type: 'number', name: 'credit', min: '0', step: '0.01', value: Number(p.credit) ? p.credit : '' });
        cells.push(h('td', { 'data-label': 'Debit' }, r.debit), h('td', { 'data-label': 'Credit' }, r.credit));
      } else {
        r.amount = h('input', { type: 'number', name: 'amount', min: '0', step: '0.01', value: p.amount ?? '' });
        cells.push(h('td', { 'data-label': 'Amount' }, r.amount));
      }
      cells.push(h('td', { 'data-label': 'Cost centre' }, r.cc), h('td', { 'data-label': 'Note' }, r.note));
      const tr = h(
        'tr',
        {},
        cells,
        h('td', {}, h('button', { type: 'button', class: 'btn small', onClick: () => (rows.splice(rows.indexOf(r), 1), tr.remove(), recompute()) }, 'Remove')),
      );
      tr.addEventListener('input', recompute);
      r.tr = tr;
      rows.push(r);
      grid.append(tr);
      recompute();
    };
    let kindFields = [];
    if (kind === 'PAYMENT' || kind === 'RECEIPT') {
      const prior = existing?.lines?.[existing.lines.length - 1]?.accountId;
      bankSel = sel(kind === 'PAYMENT' ? 'paidFromAccountId' : 'receivedIntoAccountId', acctOptions(cashBank), prior, 'Choose cash or bank ledger');
      kindFields = [h('label', { class: 'field' }, h('span', {}, kind === 'PAYMENT' ? 'Paid from (cash / bank) *' : 'Received into (cash / bank) *'), bankSel)];
      const items = existing?.lines?.slice(0, -1) ?? [{}];
      for (const l of items)
        addRow({ accountId: l.accountId, amount: Number(l.debit) || Number(l.credit) || '', narration: l.narration, costCentreId: l.costCentreId });
    } else if (kind === 'CONTRA') {
      const dr = existing?.lines?.find((l) => Number(l.debit));
      const cr = existing?.lines?.find((l) => Number(l.credit));
      fromSel = sel('fromAccountId', acctOptions(cashBank), cr?.accountId, 'Money leaves');
      toSel = sel('toAccountId', acctOptions(cashBank), dr?.accountId, 'Money arrives');
      amount = h('input', { type: 'number', name: 'amount', min: '0', step: '0.01', value: dr?.debit && Number(dr.debit) ? dr.debit : '', required: true });
      shift = h('input', { type: 'text', name: 'sourceId', placeholder: 'Shift id of the cash being deposited (optional)', value: existing?.sourceId ?? '' });
      kindFields = [
        h('label', { class: 'field' }, h('span', {}, 'From (cash or bank) *'), fromSel),
        h('label', { class: 'field' }, h('span', {}, 'To (cash or bank) *'), toSel),
        h('label', { class: 'field' }, h('span', {}, 'Amount *'), amount),
        h('label', { class: 'field' }, h('span', {}, 'POS shift (for a cash deposit)'), shift),
      ];
    } else {
      for (const l of existing?.lines ?? [{}, {}])
        addRow({ accountId: l.accountId, debit: l.debit, credit: l.credit, narration: l.narration, costCentreId: l.costCentreId });
    }
    const heads = kind === 'JOURNAL' ? ['Account', 'Debit', 'Credit', 'Cost centre', 'Note', ''] : ['Account', 'Amount', 'Cost centre', 'Note', ''];
    const lineBlock =
      kind === 'CONTRA'
        ? null
        : h(
            'div',
            {},
            h(
              'table',
              { class: 'vlines' },
              h(
                'thead',
                {},
                h(
                  'tr',
                  {},
                  heads.map((x) => h('th', {}, x)),
                ),
              ),
              grid,
            ),
            h(
              'div',
              { class: 'actions' },
              h('button', { type: 'button', class: 'btn small', onClick: () => addRow({}) }, kind === 'JOURNAL' ? 'Add line' : 'Add item'),
            ),
            diff,
          );
    const close = (v) => (dlg.close(), dlg.remove(), resolve(v));
    const build = () => {
      const base0 = {
        voucherDate: date.value,
        narration: narration.value.trim(),
        ...(branch.value ? { branchId: branch.value } : {}),
        ...(attach.value.trim() ? { attachmentRef: attach.value.trim() } : {}),
      };
      const line = (r) => ({
        accountId: r.account.value,
        ...(r.cc.value ? { costCentreId: r.cc.value } : {}),
        ...(r.note.value.trim() ? { narration: r.note.value.trim() } : {}),
      });
      if (kind === 'JOURNAL')
        return {
          ...base0,
          lines: rows.map((r) => ({ ...line(r), ...(r.debit.value ? { debit: r.debit.value } : {}), ...(r.credit.value ? { credit: r.credit.value } : {}) })),
        };
      if (kind === 'CONTRA')
        return {
          ...base0,
          fromAccountId: fromSel.value,
          toAccountId: toSel.value,
          amount: amount.value,
          ...(shift.value.trim() ? { sourceType: 'sales.shift', sourceId: shift.value.trim() } : {}),
        };
      return {
        ...base0,
        [kind === 'PAYMENT' ? 'paidFromAccountId' : 'receivedIntoAccountId']: bankSel.value,
        items: rows.map((r) => ({ ...line(r), amount: r.amount.value })),
      };
    };
    const save = async (post) => {
      err.textContent = '';
      try {
        const body = build();
        const v = existing
          ? await api('PUT', `/finance/vouchers/${existing.id}`, { body, version: existing.version })
          : await api('POST', `/finance/vouchers/${kind.toLowerCase()}`, { body });
        (v.warnings ?? []).forEach((w) => toast(w, 'warn'));
        if (post) {
          try {
            await api('POST', `/finance/vouchers/${v.id}/post`, {});
            toast(`${v.voucherNo} posted`);
          } catch (e) {
            toast(`${v.voucherNo} saved as a draft: ${e.message}`, 'warn');
          }
        } else toast(`${v.voucherNo} saved as a draft`);
        close(true);
      } catch (e) {
        err.textContent = e.message;
      }
    };
    dlg.append(
      h(
        'form',
        { method: 'dialog', onSubmit: (e) => e.preventDefault() },
        h('h2', {}, `${existing ? 'Edit' : 'New'} ${VOUCHER_LABEL[kind].toLowerCase()} voucher`),
        h('div', { class: 'split' }, head),
        kindFields,
        lineBlock,
        err,
        h(
          'div',
          { class: 'actions' },
          h('button', { type: 'button', class: 'btn', onClick: () => close(false) }, 'Cancel'),
          h('button', { type: 'button', class: 'btn', onClick: () => save(false) }, 'Save as draft'),
          h('button', { type: 'button', class: 'btn primary', onClick: () => save(true) }, 'Save and post'),
        ),
      ),
    );
    dlg.addEventListener('cancel', () => close(false));
    document.body.append(dlg);
    dlg.showModal();
  });
}

async function voucherDialog(id, ctx, refresh) {
  const can = (p) => ctx.perms.includes(p);
  const v = await api('GET', `/finance/vouchers/${id}`);
  const base = await loadBase();
  const done = (msg) => async () => (toast(msg), refresh());
  const post = (path, body, msg) => async () => {
    await api('POST', `/finance/vouchers/${id}/${path}`, body === undefined ? {} : { body });
    await done(msg)();
  };
  const buttons = [];
  if (v.status === 'DRAFT' && can('finance.voucher.create')) {
    buttons.push(
      action('Edit', async () => {
        dlg.close();
        if (await voucherEditor({ kind: v.kind, existing: v, base, perms: ctx.perms })) await refresh();
      }),
      v.needsApproval ? action('Submit for approval', post('submit', undefined, 'Submitted for approval')) : action('Post', post('post', undefined, 'Posted')),
      action('Cancel voucher', async () => {
        if (await confirmDialog('Cancel voucher', `Cancel ${v.voucherNo}? It keeps its number and posts nothing.`, 'Cancel voucher'))
          await post('cancel', undefined, 'Cancelled')();
      }),
    );
  }
  if (v.status === 'PENDING_APPROVAL' && can('finance.voucher.approve'))
    buttons.push(
      action('Approve and post', post('approve', undefined, 'Approved and posted')),
      action('Reject', async () => {
        const r = await formDialog({
          title: 'Reject voucher',
          fields: [{ name: 'note', label: 'Reason', type: 'textarea', required: true }],
          submit: (x) => api('POST', `/finance/vouchers/${id}/reject`, { body: { note: x.note } }),
        });
        if (r) await done('Rejected')();
      }),
    );
  if (v.status === 'POSTED' && can('finance.voucher.reverse'))
    buttons.push(
      action('Reverse', async () => {
        const r = await ask(
          'Reverse voucher',
          'Reason',
          (x) => api('POST', `/finance/vouchers/${id}/reverse`, { body: { reason: x.reason } }),
          `A mirror entry linked to ${v.voucherNo} is posted today. The original stays visible.`,
        );
        if (r) await done('Reversed')();
      }),
    );
  if (v.journalId) buttons.push(action('Accounting entries', () => showEntries({ journalId: v.journalId })));
  const { dlg } = modal(
    `${v.voucherNo} - ${VOUCHER_LABEL[v.kind]} voucher`,
    h(
      'dl',
      { class: 'facts' },
      h('dt', {}, 'Status'),
      h('dd', {}, st(v.status)),
      h('dt', {}, 'Date'),
      h('dd', {}, v.voucherDate),
      h('dt', {}, 'Narration'),
      h('dd', {}, v.narration),
      h('dt', {}, 'Amount'),
      h('dd', {}, amt(v.total)),
      v.attachmentRef ? [h('dt', {}, 'Bill / slip'), h('dd', {}, v.attachmentRef)] : null,
      v.needsApproval ? [h('dt', {}, 'Approval'), h('dd', {}, 'Above the franchise approval amount: someone else must approve')] : null,
      v.decisionNote ? [h('dt', {}, 'Decision note'), h('dd', {}, v.decisionNote)] : null,
      v.reverseReason ? [h('dt', {}, 'Reversed because'), h('dd', {}, v.reverseReason)] : null,
    ),
    table(
      [
        { title: '#', render: (l) => l.lineNo },
        { title: 'Account', render: (l) => `${l.accountCode} - ${l.accountName}` },
        { title: 'Debit', render: (l) => (Number(l.debit) ? amt(l.debit) : '') },
        { title: 'Credit', render: (l) => (Number(l.credit) ? amt(l.credit) : '') },
        { title: 'Note', render: (l) => l.narration ?? '' },
      ],
      v.lines,
      'No lines.',
      { tools: false },
    ),
    h('div', { class: 'row-actions' }, buttons),
  );
}

// ---- tabs --------------------------------------------------------------------------------------------------------------------------------------------------------------------
export async function financePage(ctx) {
  const can = (p) => ctx.perms.includes(p);

  const accountsTab = async (show) => {
    const [groups, accts] = await Promise.all([api('GET', '/finance/account-groups'), api('GET', '/finance/accounts?balances=true')]);
    const manage = can('finance.account.manage');
    // the four headline figures: assets and expenses are debit balances, liabilities and income are credit balances
    const sum = (type, sign) => accts.items.filter((a) => a.type === type).reduce((t, a) => t + sign * Number(a.balance ?? 0), 0);
    const totals = [
      { title: 'Total assets', value: money(sum('ASSET', 1)), note: 'What the franchise owns' },
      { title: 'Total liabilities', value: money(sum('LIABILITY', -1)), note: 'What it owes' },
      { title: 'Total income', value: money(sum('INCOME', -1)), note: 'Sales and other income' },
      { title: 'Total expenses', value: money(sum('EXPENSE', 1)), note: 'Cost of sales and running costs' },
    ];
    const viewAccount = (a) =>
      viewDialog(`${a.code} - ${a.name}`, [
        ['Type', titleCase(a.type)],
        ['Group', a.groupName],
        ['Status', a.active ? 'Active' : 'Inactive'],
        [
          'Kind',
          [a.isSystem ? 'System' : null, a.isControl ? 'Control' : null, a.cashBank ? titleCase(a.cashBank) : null].filter(Boolean).join(', ') || 'Ordinary',
        ],
        ['Balance (Dr - Cr)', money(a.balance)],
        ['Description', a.description],
      ]);
    const groupName = new Map(groups.items.map((g) => [g.id, g.name]));
    const rows = accts.items.map((a) => ({ ...a, groupName: groupName.get(a.groupId) ?? 'No group' }));
    const edit = (a) =>
      formDialog({
        title: `${a.code} - ${a.name}`,
        intro: a.isSystem ? 'Automatic postings use this account: its code and type are fixed and it cannot be switched off.' : undefined,
        fields: [
          { name: 'name', label: 'Name', value: a.name, required: true },
          { name: 'description', label: 'Description', value: a.description ?? '' },
          ...(a.isSystem
            ? []
            : [
                {
                  name: 'active',
                  label: 'Active',
                  type: 'checkbox',
                  value: a.active,
                  hint: 'Untick to make the account Inactive (no new postings); tick to restore it',
                },
              ]),
        ],
        submit: (v) =>
          api('PATCH', `/finance/accounts/${a.id}`, {
            version: a.version,
            body: { name: v.name, description: v.description || null, ...(a.isSystem ? {} : { active: v.active }) },
          }).then(() => toast('Account saved')),
      }).then((r) => r && show());
    const addAccount = () =>
      formDialog({
        title: 'Add account',
        fields: [
          { name: 'code', label: 'Code', required: true, hint: 'For example 6050' },
          { name: 'name', label: 'Name', required: true },
          {
            name: 'type',
            label: 'Type',
            type: 'select',
            required: true,
            searchable: true,
            options: ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'].map((t) => ({ value: t, label: titleCase(t) })),
          },
          {
            name: 'groupId',
            label: 'Group',
            type: 'select',
            searchable: true,
            options: [{ value: '', label: '(by code range)' }, ...groups.items.map((g) => ({ value: g.id, label: `${g.name} (${plain(g.type)})` }))],
          },
          { name: 'description', label: 'Description' },
        ],
        submit: (v) =>
          api('POST', '/finance/accounts', {
            body: {
              code: v.code,
              name: v.name,
              type: v.type,
              ...(v.groupId ? { groupId: v.groupId } : {}),
              ...(v.description ? { description: v.description } : {}),
            },
          }).then(() => toast('Account added')),
      }).then((r) => r && show());
    const addGroup = () =>
      formDialog({
        title: 'Add account group',
        intro: 'A group sits under one of the standard groups and is reported in the same section.',
        fields: [
          { name: 'code', label: 'Code', required: true },
          { name: 'name', label: 'Name', required: true },
          {
            name: 'parentId',
            label: 'Under',
            type: 'select',
            required: true,
            searchable: true,
            options: groups.items.map((g) => ({ value: g.id, label: g.name })),
          },
        ],
        submit: (v) => api('POST', '/finance/account-groups', { body: v }).then(() => toast('Group added')),
      }).then((r) => r && show());
    return h(
      'div',
      {},
      manage
        ? h(
            'div',
            { class: 'toolbar' },
            h('button', { class: 'btn primary', onClick: addAccount }, 'Add account'),
            h('button', { class: 'btn', onClick: addGroup }, 'Add group'),
          )
        : null,
      kpiGrid(totals),
      h(
        'p',
        { class: 'muted small' },
        'Delete makes an account Inactive: it stays in this list so the books keep their history. Pick Inactive in the status filter to see only those, and press Restore (or tick Active in Edit) to bring one back.',
      ),
      filteredTable({
        name: 'finance-accounts',
        rows,
        rowClass: (a) => (a.active ? '' : 'row-inactive'),
        empty: 'No accounts yet.',
        searchPlaceholder: 'Search by account code or name...',
        filters: [
          { label: 'All types', options: ['ASSET', 'LIABILITY', 'EQUITY', 'INCOME', 'EXPENSE'].map((t) => [t, titleCase(t)]), test: (a, v) => a.type === v },
          { label: 'All groups', options: [...new Set(rows.map((a) => a.groupName))].sort().map((g) => [g, g]), test: (a, v) => a.groupName === v },
          {
            label: 'Any status',
            options: [
              ['ACTIVE', 'Active'],
              ['INACTIVE', 'Inactive'],
            ],
            test: (a, v) => (a.active ? 'ACTIVE' : 'INACTIVE') === v,
          },
        ],
        columns: [
          { title: 'Code', render: (a) => a.code },
          { title: 'Name', render: (a) => a.name },
          { title: 'Type', render: (a) => titleCase(a.type) },
          { title: 'Group', render: (a) => a.groupName },
          {
            title: 'Kind',
            render: (a) =>
              h(
                'span',
                {},
                a.isSystem ? badge('System', 'warn') : null,
                a.isControl ? badge('Control', 'off') : null,
                a.cashBank ? badge(titleCase(a.cashBank), 'ok') : null,
              ),
          },
          { title: 'Balance (Dr - Cr)', render: (a) => amt(a.balance) },
          { title: 'Status', render: (a) => badge(a.active ? 'Active' : 'Inactive', a.active ? 'ok' : 'off') },
          {
            heading: 'Actions',
            render: (a) =>
              h(
                'div',
                { class: 'action-groups inline' },
                rowBtns([
                  { label: 'View', run: () => viewAccount(a) },
                  { label: 'Ledger', run: () => ledgerDialog(a, null, localDay()) },
                  { label: 'Edit', disabled: !manage, why: 'You need the finance.account.manage permission', run: () => edit(a) },
                  a.active
                    ? {
                        label: 'Delete',
                        danger: true,
                        disabled: !manage || a.isSystem,
                        why: a.isSystem ? 'An account that automatic postings use cannot be deleted' : 'You need the finance.account.manage permission',
                        run: async () => {
                          if (
                            !(await confirmDialog(
                              'Delete account?',
                              `${a.code} - ${a.name} will be marked Inactive: no new postings, but it stays in this list (filter by Status to hide it) and its history is kept, because an account with postings is never erased. It can only be deleted when its balance is zero. Use Restore to bring it back.`,
                              'Delete',
                            ))
                          )
                            return;
                          await api('PATCH', `/finance/accounts/${a.id}`, { version: a.version, body: { active: false } });
                          toast('Account deleted: it is now Inactive. Use Restore to bring it back.');
                          await show();
                        },
                      }
                    : {
                        label: 'Restore',
                        disabled: !manage,
                        why: 'You need the finance.account.manage permission',
                        hint: 'Make this account Active again',
                        run: async () => {
                          await api('PATCH', `/finance/accounts/${a.id}`, { version: a.version, body: { active: true } });
                          toast('Account restored: it is Active again');
                          await show();
                        },
                      },
                ]),
              ),
          },
        ],
      }),
    );
  };

  const vouchersTab = async (show) => {
    const base = await loadBase();
    const f = { kind: '', status: '', q: '' };
    const host = h('div');
    const list = async () => {
      let r;
      try {
        r = await api('GET', `/finance/vouchers${qs({ kind: f.kind, status: f.status, q: f.q })}`);
      } catch (e) {
        host.replaceChildren(h('p', { class: 'form-error' }, e.message)); // keep the filters; say why the table did not change
        return;
      }
      host.replaceChildren(
        table(
          [
            { title: 'No.', render: (v) => v.voucherNo },
            { title: 'Date', render: (v) => v.voucherDate },
            { title: 'Type', render: (v) => VOUCHER_LABEL[v.kind] },
            { title: 'Narration', render: (v) => v.narration },
            { title: 'Amount', render: (v) => amt(v.total) },
            { title: 'Status', render: (v) => st(v.status) },
            { title: '', render: (v) => action('Open', () => voucherDialog(v.id, ctx, show)) },
          ],
          r.items,
          'No vouchers match.',
          { tools: false },
        ),
      );
    };
    const make = (kind) =>
      h(
        'button',
        { class: 'btn primary', onClick: async () => (await voucherEditor({ kind, base, perms: ctx.perms })) && show() },
        `New ${VOUCHER_LABEL[kind].toLowerCase()} voucher`,
      );
    const filter = h(
      'div',
      { class: 'toolbar' },
      can('finance.voucher.create') ? ['JOURNAL', 'PAYMENT', 'RECEIPT', 'CONTRA'].map(make) : null,
      h(
        'select',
        { 'aria-label': 'Type', onChange: (e) => ((f.kind = e.target.value), list()) },
        h('option', { value: '' }, 'All types'),
        ['JOURNAL', 'PAYMENT', 'RECEIPT', 'CONTRA', 'OPENING'].map((k) => h('option', { value: k }, VOUCHER_LABEL[k])),
      ),
      h(
        'select',
        { 'aria-label': 'Status', onChange: (e) => ((f.status = e.target.value), list()) },
        h('option', { value: '' }, 'Any status'),
        ['DRAFT', 'PENDING_APPROVAL', 'POSTED', 'REVERSED', 'REJECTED', 'CANCELLED'].map((k) => h('option', { value: k }, plain(k))),
      ),
      h('input', { type: 'search', placeholder: 'Search number or narration', onInput: (e) => ((f.q = e.target.value), list()) }),
    );
    await list();
    return h('div', {}, filter, host);
  };

  const openingTab = async (show) => {
    const [op, base] = await Promise.all([api('GET', '/finance/opening-balances'), loadBase()]);
    const manage = can('finance.opening.manage');
    if (op.voucher) {
      const v = op.voucher;
      return section(
        'Opening balances',
        h(
          'p',
          {},
          `Entered as ${v.voucherNo} on ${v.voucherDate}. ${op.locked ? 'A period has been closed, so they are locked.' : 'They can be reversed and entered again until a period is closed.'}`,
        ),
        table(
          [
            { title: 'Account', render: (l) => `${l.accountCode} - ${l.accountName}` },
            { title: 'Debit', render: (l) => (Number(l.debit) ? amt(l.debit) : '') },
            { title: 'Credit', render: (l) => (Number(l.credit) ? amt(l.credit) : '') },
          ],
          v.lines,
          'No lines.',
          { tools: false },
        ),
        manage && !op.locked
          ? action('Reverse opening balances', async () => {
              const r = await ask('Reverse opening balances', 'Reason', (x) =>
                api('POST', `/finance/vouchers/${v.id}/reverse`, { body: { reason: x.reason } }),
              );
              if (r) show();
            })
          : null,
      );
    }
    const usable = base.accounts.filter((a) => !a.isControl && !a.isOpeningPlug);
    const asOn = h('input', { type: 'date', value: '', max: localDay(), required: true });
    const rows = usable.map((a) => ({
      a,
      d: h('input', { type: 'number', min: '0', step: '0.01', 'aria-label': `${a.name} debit` }),
      c: h('input', { type: 'number', min: '0', step: '0.01', 'aria-label': `${a.name} credit` }),
    }));
    const plug = h('p', { class: 'muted' }, 'Enter balances; any difference goes to Opening balance equity.');
    let find = '';
    let every = false;
    // an account with a figure typed stays visible, so nothing entered is ever hidden
    const narrow = () => {
      for (const r of rows) {
        const filled = r.d.value || r.c.value;
        const match = find ? `${r.a.code} ${r.a.name}`.toLowerCase().includes(find) : every || !['INCOME', 'EXPENSE'].includes(r.a.type);
        r.tr.hidden = !filled && !match;
      }
    };
    const upd = () => {
      const d = rows.reduce((s, r) => s + Number(r.d.value || 0), 0);
      const c = rows.reduce((s, r) => s + Number(r.c.value || 0), 0);
      plug.textContent = `Debit ${money(d)} | Credit ${money(c)} | Opening balance equity takes ${money(Math.abs(d - c))} ${d >= c ? 'credit' : 'debit'}`;
    };
    for (const r of rows) {
      r.d.addEventListener('input', upd);
      r.c.addEventListener('input', upd);
    }
    return section(
      'Opening balances',
      h('p', { class: 'muted' }, 'Cash, bank, fixed assets, loans and capital at go-live. Customer dues, supplier dues and stock open from their own screens.'),
      h('label', { class: 'field' }, h('span', {}, 'As on (the day before you start billing) *'), asOn),
      // balance-sheet accounts first; income and expense accounts and a search are there when needed, so the form is not one long column (AUX-181)
      h(
        'div',
        { class: 'toolbar' },
        h('input', {
          type: 'search',
          placeholder: 'Find an account…',
          'aria-label': 'Find an account',
          onInput: (e) => ((find = e.target.value.trim().toLowerCase()), narrow()),
        }),
        h(
          'label',
          { class: 'check' },
          h('input', { type: 'checkbox', onChange: (e) => ((every = e.target.checked), narrow()) }),
          h('span', {}, 'Show income and expense accounts'),
        ),
      ),
      h(
        'table',
        { class: 'vlines' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            ['Account', 'Debit', 'Credit'].map((x) => h('th', {}, x)),
          ),
        ),
        h(
          'tbody',
          {},
          rows.map(
            (r) =>
              (r.tr = h(
                'tr',
                { hidden: ['INCOME', 'EXPENSE'].includes(r.a.type) || null },
                h('td', { 'data-label': 'Account' }, `${r.a.code} - ${r.a.name}`),
                h('td', { 'data-label': 'Debit' }, r.d),
                h('td', { 'data-label': 'Credit' }, r.c),
              )),
          ),
        ),
      ),
      plug,
      manage
        ? action(
            'Save opening balances',
            async () => {
              const lines = rows
                .filter((r) => r.d.value || r.c.value)
                .map((r) => ({ accountId: r.a.id, ...(r.d.value ? { debit: r.d.value } : {}), ...(r.c.value ? { credit: r.c.value } : {}) }));
              if (!asOn.value) throw new Error('Choose the date the balances are as on');
              if (!lines.length) throw new Error('Enter at least one balance');
              await api('POST', '/finance/opening-balances', { body: { asOn: asOn.value, lines } });
              toast('Opening balances saved');
              show();
            },
            { cls: 'btn primary' },
          )
        : null,
    );
  };

  const bankTab = async (show) => {
    const r = await api('GET', '/finance/bank-accounts');
    const manage = can('finance.bank.manage');
    const add = () =>
      formDialog({
        title: 'Add bank account',
        intro:
          'The account number is stored encrypted; screens show only its last four digits. A ledger is created for the account and becomes available to payment modes.',
        fields: [
          { name: 'bankName', label: 'Bank', required: true },
          { name: 'branchName', label: 'Bank branch' },
          { name: 'ifsc', label: 'IFSC', required: true, hint: 'Like SBIN0001234' },
          { name: 'holderName', label: 'Account holder', required: true },
          { name: 'accountNumber', label: 'Account number', required: true },
          { name: 'upiVpa', label: 'UPI address' },
        ],
        submit: (v) =>
          api('POST', '/finance/bank-accounts', {
            body: {
              bankName: v.bankName,
              ifsc: v.ifsc,
              holderName: v.holderName,
              accountNumber: v.accountNumber,
              ...(v.branchName ? { branchName: v.branchName } : {}),
              ...(v.upiVpa ? { upiVpa: v.upiVpa } : {}),
            },
          }).then(() => toast('Bank account added')),
      }).then((x) => x && show());
    const edit = (b) =>
      formDialog({
        title: `${b.bankName} ${b.accountNumberMasked}`,
        fields: [
          { name: 'holderName', label: 'Account holder', value: b.holderName, required: true },
          { name: 'upiVpa', label: 'UPI address', value: b.upiVpa ?? '' },
          { name: 'active', label: 'Active', type: 'checkbox', value: b.active, hint: 'Only possible when the ledger balance is zero' },
        ],
        submit: (v) =>
          api('PATCH', `/finance/bank-accounts/${b.id}`, {
            version: b.version,
            body: { holderName: v.holderName, upiVpa: v.upiVpa || null, active: v.active },
          }).then(() => toast('Saved')),
      }).then((x) => x && show());
    const viewBank = (b) =>
      viewDialog(`${b.bankName} ${b.accountNumberMasked}`, [
        ['Ledger', `${b.ledgerCode} - ${b.ledgerName}`],
        ['Bank', `${b.bankName}${b.branchName ? `, ${b.branchName}` : ''}`],
        ['Account number', b.accountNumberMasked],
        ['IFSC', b.ifsc],
        ['Account holder', b.holderName],
        ['UPI address', b.upiVpa],
        ['Balance', money(b.balance)],
        ['Status', b.active ? 'Active' : 'Inactive'],
      ]);
    // newest first: ids are time-ordered, so the one added last has the largest id
    const rows = [...r.items].sort((a, b) => String(b.id).localeCompare(String(a.id)));
    return section(
      'Bank accounts',
      manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: add }, 'Add bank account')) : null,
      filteredTable({
        name: 'finance-banks',
        rows,
        empty: 'No bank accounts yet.',
        searchPlaceholder: 'Search by bank, holder, account or IFSC...',
        filters: [
          { label: 'All banks', options: [...new Set(rows.map((b) => b.bankName))].sort().map((v) => [v, v]), test: (b, v) => b.bankName === v },
          {
            label: 'Any status',
            options: [
              ['ACTIVE', 'Active'],
              ['INACTIVE', 'Inactive'],
            ],
            test: (b, v) => (b.active ? 'ACTIVE' : 'INACTIVE') === v,
          },
        ],
        columns: [
          { title: 'Ledger', render: (b) => `${b.ledgerCode} - ${b.ledgerName}` },
          { title: 'Bank', render: (b) => `${b.bankName}${b.branchName ? `, ${b.branchName}` : ''}` },
          { title: 'Account', render: (b) => `${b.accountNumberMasked} (${b.ifsc})` },
          { title: 'Holder', render: (b) => b.holderName },
          { title: 'Balance', render: (b) => amt(b.balance) },
          { title: 'Status', render: (b) => badge(b.active ? 'Active' : 'Inactive', b.active ? 'ok' : 'off') },
          {
            heading: 'Actions',
            render: (b) =>
              rowBtns([
                { label: 'View', run: () => viewBank(b) },
                { label: 'Edit', disabled: !manage, why: 'You need the finance.bank.manage permission', run: () => edit(b) },
                {
                  label: 'Delete',
                  danger: true,
                  disabled: !manage || !b.active,
                  why: b.active ? 'You need the finance.bank.manage permission' : 'Already deleted (switched off)',
                  run: async () => {
                    if (
                      !(await confirmDialog(
                        'Delete bank account?',
                        `${b.bankName} ${b.accountNumberMasked} will be switched off. Only possible when the ledger balance is zero; its history stays.`,
                        'Delete',
                      ))
                    )
                      return;
                    await api('PATCH', `/finance/bank-accounts/${b.id}`, { version: b.version, body: { active: false } });
                    toast('Bank account deleted (switched off)');
                    await show();
                  },
                },
              ]),
          },
        ],
      }),
    );
  };

  const periodsTab = async (show) => {
    const r = await api('GET', '/finance/periods');
    const lock = can('finance.period.lock');
    const reopen = can('finance.period.reopen');
    return h(
      'div',
      {},
      r.items.map((y) =>
        section(
          `Financial year ${y.label}`,
          h(
            'p',
            { class: 'muted' },
            `${y.startDate} to ${y.endDate} | ${y.status === 'LOCKED' ? 'locked' : 'open'}. Posting into a locked month is refused for every document; only the latest locked month can be reopened.`,
          ),
          table(
            [
              { title: 'Month', render: (p) => p.label },
              { title: 'Dates', render: (p) => `${p.startDate} to ${p.endDate}` },
              { title: 'Entries', render: (p) => p.journals },
              { title: 'Status', render: (p) => badge(p.status === 'LOCKED' ? 'locked' : 'open', p.status === 'LOCKED' ? 'bad' : 'ok') },
              {
                title: '',
                render: (p) =>
                  p.status === 'OPEN' && lock
                    ? action('Lock', async () => {
                        const x = await ask(`Lock ${p.label}`, 'Reason (at least 10 characters)', (v) =>
                          api('POST', `/finance/periods/${p.id}/lock`, { body: { reason: v.reason } }),
                        );
                        if (x) show();
                      })
                    : p.canReopen && reopen
                      ? action('Reopen', async () => {
                          const x = await ask(
                            `Reopen ${p.label}`,
                            'Reason (at least 10 characters)',
                            (v) => api('POST', `/finance/periods/${p.id}/unlock`, { body: { reason: v.reason } }),
                            'Reopening is recorded in the audit trail with your reason.',
                          );
                          if (x) show();
                        })
                      : null,
              },
            ],
            y.periods,
            'No periods.',
            { tools: false },
          ),
        ),
      ),
    );
  };

  const setupTab = async (show) => {
    const [cc, set] = await Promise.all([api('GET', '/finance/cost-centres'), api('GET', '/finance/settings')]);
    const manage = can('finance.account.manage');
    const editSettings = () =>
      formDialog({
        title: 'Accounting settings',
        intro: 'Leave an amount empty for no limit.',
        fields: [
          {
            name: 'journalApprovalAmount',
            label: 'Voucher amount that needs a second person to approve',
            type: 'number',
            value: set.journalApprovalAmount ?? '',
          },
          { name: 'cashPaymentLimit', label: 'Warn when a cash payment is above', type: 'number', value: set.cashPaymentLimit ?? '' },
          { name: 'attachmentRequiredAbove', label: 'Bill or slip reference required above', type: 'number', value: set.attachmentRequiredAbove ?? '' },
          {
            name: 'expenseApprovalAmount',
            label: 'Expense amount that needs a second person to approve',
            type: 'number',
            value: set.expenseApprovalAmount ?? '',
          },
          {
            name: 'expenseBasis',
            label: 'Expenses reach the books',
            type: 'select',
            value: set.expenseBasis,
            options: [
              { value: 'CASH', label: 'When they are paid' },
              { value: 'ACCRUAL', label: 'When they are approved' },
            ],
          },
          { name: 'requireCostCentre', label: 'Income and expense lines need a branch or cost centre', type: 'checkbox', value: set.requireCostCentre },
        ],
        submit: (v) =>
          api('PUT', '/finance/settings', {
            version: set.version,
            body: {
              journalApprovalAmount: v.journalApprovalAmount || null,
              cashPaymentLimit: v.cashPaymentLimit || null,
              attachmentRequiredAbove: v.attachmentRequiredAbove || null,
              requireCostCentre: v.requireCostCentre,
              expenseApprovalAmount: v.expenseApprovalAmount || null,
              expenseBasis: v.expenseBasis,
            },
          }).then(() => toast('Settings saved')),
      }).then((x) => x && show());
    const addCc = () =>
      formDialog({
        title: 'Add cost centre',
        intro: 'Every branch is already a cost centre. Add others, such as a delivery vehicle or a field team.',
        fields: [
          { name: 'code', label: 'Code', required: true },
          { name: 'name', label: 'Name', required: true },
        ],
        submit: (v) => api('POST', '/finance/cost-centres', { body: v }).then(() => toast('Cost centre added')),
      }).then((x) => x && show());
    return h(
      'div',
      {},
      section(
        'Voucher rules',
        h(
          'dl',
          { class: 'facts' },
          h('dt', {}, 'Approval needed above'),
          h('dd', {}, set.journalApprovalAmount ? money(set.journalApprovalAmount) : 'No limit set'),
          h('dt', {}, 'Cash payment warning above'),
          h('dd', {}, set.cashPaymentLimit ? money(set.cashPaymentLimit) : 'No limit set'),
          h('dt', {}, 'Bill reference required above'),
          h('dd', {}, set.attachmentRequiredAbove ? money(set.attachmentRequiredAbove) : 'No limit set'),
          h('dt', {}, 'Expense approval needed above'),
          h('dd', {}, set.expenseApprovalAmount ? money(set.expenseApprovalAmount) : 'No limit set'),
          h('dt', {}, 'Expenses reach the books'),
          h('dd', {}, set.expenseBasis === 'ACCRUAL' ? 'When approved' : 'When paid'),
          h('dt', {}, 'Cost centre required'),
          h('dd', {}, set.requireCostCentre ? 'Yes' : 'No'),
        ),
        can('finance.settings.manage') ? h('button', { class: 'btn', onClick: editSettings }, 'Change') : null,
      ),
      section(
        'Cost centres',
        manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: addCc }, 'Add cost centre')) : null,
        table(
          [
            { title: 'Code', render: (c) => c.code },
            { title: 'Name', render: (c) => c.name },
            { title: 'Status', render: (c) => badge(c.active ? 'active' : 'inactive', c.active ? 'ok' : 'off') },
            {
              title: '',
              render: (c) =>
                manage
                  ? action(c.active ? 'Switch off' : 'Switch on', () =>
                      api('PATCH', `/finance/cost-centres/${c.id}`, { version: c.version, body: { active: !c.active } }).then(() => show()),
                    )
                  : null,
            },
          ],
          cc.items,
          'No extra cost centres. Branches work as cost centres automatically.',
          { tools: false },
        ),
      ),
    );
  };

  // ---- reports ----------------------------------------------------------------------------------------------------------------------------------------------------------
  const reportsTab = async () => {
    const [accts, branches] = await Promise.all([api('GET', '/finance/accounts'), api('GET', '/branches').catch(() => ({ items: [] }))]);
    const FY_START = `${new Date().getMonth() >= 3 ? new Date().getFullYear() : new Date().getFullYear() - 1}-04-01`;
    const REPORTS = [
      ['tb', 'Trial balance'],
      ['pl', 'Profit and loss'],
      ['bs', 'Balance sheet'],
      ['gl', 'General ledger'],
      ['day', 'Day book'],
      ['cash', 'Cash book'],
      ['bank', 'Bank book'],
      ['branch', 'Branch-wise profit'],
      ['recon', 'Reconciliation'],
    ];
    const s = { report: 'tb', from: FY_START, to: localDay(), accountId: '', branchId: '', compare: false, dimension: 'branch' };
    const out = h('div');
    const bar = h('div', { class: 'toolbar' });
    const path = () => {
      const q = { from: s.from, to: s.to, branchId: s.branchId || undefined };
      return {
        tb: ['/reports/trial-balance', { ...q, asOn: undefined }],
        pl: ['/reports/profit-loss', { ...q, compare: s.compare ? 'true' : undefined }],
        bs: ['/reports/balance-sheet', { asOn: s.to, branchId: q.branchId }],
        gl: ['/reports/general-ledger', { ...q, accountId: s.accountId }],
        day: ['/reports/day-book', { from: s.from, to: s.to }],
        cash: ['/reports/cash-book', { from: s.from, to: s.to, branchId: q.branchId }],
        bank: ['/reports/bank-book', { from: s.from, to: s.to, branchId: q.branchId }],
        branch: ['/reports/profit-loss/by-branch', { from: s.from, to: s.to, dimension: s.dimension }],
        recon: ['/finance/reconciliation', { asOn: s.to }],
      }[s.report];
    };
    const csv = async () => {
      const [p, q] = path();
      if (s.report === 'recon') throw new Error('The reconciliation has no export');
      downloadBlob(`${s.report}-${s.to}.csv`, new Blob([await apiText(`${p}.csv${qs(q)}`)], { type: 'text/csv' }));
    };
    const drawTb = (r) =>
      h(
        'div',
        {},
        kpiGrid([
          { title: 'Total debit', value: money(r.totals.debit) },
          { title: 'Total credit', value: money(r.totals.credit) },
          { title: 'Closing debit', value: money(r.totals.closingDr) },
          {
            title: 'Closing credit',
            value: money(r.totals.closingCr),
            tone: r.balanced ? '' : 'bad',
            note: r.balanced ? 'Debit equals credit' : 'Does not balance',
          },
        ]),
        filteredTable({
          name: 'finance-trial-balance',
          rows: r.rows,
          empty: 'No postings in this period.',
          searchPlaceholder: 'Search by account code, name or group...',
          columns: [
            { title: 'Code', render: (x) => x.code },
            { title: 'Account', render: (x) => x.name },
            { title: 'Group', render: (x) => x.groupName ?? '' },
            { title: 'Opening Dr', render: (x) => amt(x.openingDr) },
            { title: 'Opening Cr', render: (x) => amt(x.openingCr) },
            { title: 'Debit', render: (x) => amt(x.debit) },
            { title: 'Credit', render: (x) => amt(x.credit) },
            { title: 'Closing Dr', render: (x) => amt(x.closingDr) },
            { title: 'Closing Cr', render: (x) => amt(x.closingCr) },
            {
              heading: 'Actions',
              render: (x) => {
                const a = accts.items.find((y) => y.code === x.code);
                return rowBtns([{ label: 'View', disabled: !a, why: 'Account not found', run: () => ledgerDialog(a, s.from, s.to) }]);
              },
            },
          ],
        }),
      );
    const plBlock = (p, title) => {
      const loss = Number(p.netProfit) < 0;
      const lines = p.sections.flatMap((x) => x.lines.map((l) => ({ label: `${l.code} - ${l.name}`, value: Number(l.amount) })));
      return h(
        'div',
        { class: 'report-block' },
        h('h3', {}, title),
        kpiGrid([
          ...p.sections.map((x) => ({ title: x.label, value: money(x.total) })),
          {
            title: 'Gross profit',
            value: money(p.grossProfit),
            tone: Number(p.grossProfit) < 0 ? 'bad' : Number(p.grossProfit) > 0 ? 'ok' : '',
            note:
              Number(p.grossProfit) < 0
                ? 'Cost of sales is more than sales'
                : Number(p.grossProfit) > 0
                  ? 'Sales are more than cost of sales'
                  : 'No gross profit or loss',
          },
          {
            title: 'Net profit',
            value: money(p.netProfit),
            tone: loss ? 'bad' : Number(p.netProfit) > 0 ? 'ok' : '',
            note: loss ? 'A loss for the period' : Number(p.netProfit) > 0 ? 'A profit for the period' : 'No profit or loss for the period',
          },
        ]),
        h(
          'div',
          { class: 'pl-charts' },
          section(
            'Sales, costs and profit',
            barChart(
              [
                ...p.sections.map((x) => ({ label: x.label.replace(/\s*\(.*\)/, ''), value: x.total })),
                { label: 'Gross profit', value: p.grossProfit },
                { label: 'Net profit', value: p.netProfit },
              ],
              { title: `Sales, costs and profit, ${title}` },
            ),
          ),
          lines.length
            ? section(
                'What each account adds',
                barChart(lines, { horizontal: true, title: `Accounts, ${title}`, max: 12 }),
                lines.length > 12 ? h('p', { class: 'muted small' }, 'The 12 first accounts; the tables below list them all.') : null,
              )
            : null,
        ),
        p.sections
          .filter((x) => x.lines.length)
          .map((x) =>
            section(
              `${x.label}: ${money(x.total)}`,
              table(
                [
                  { title: 'Account', render: (l) => `${l.code} - ${l.name}` },
                  { title: 'Amount', render: (l) => amt(l.amount) },
                ],
                x.lines,
                '',
                { tools: false, pager: true, search: x.lines.length > 3, searchPlaceholder: 'Search by account code or name...' },
              ),
            ),
          ),
      );
    };
    const drawPl = (r) =>
      h(
        'div',
        {},
        h(
          'div',
          { class: 'report-head' },
          h('strong', {}, 'Profit and loss'),
          ` | ${r.from ?? 'Beginning'} to ${r.to} | ${s.branchId ? (branches.items.find((b) => b.id === s.branchId)?.name ?? 'Branch') : 'All branches'}`,
        ),
        plBlock(r.current, 'This period'),
        r.previous
          ? section(
              'This period against the previous one',
              h(
                'div',
                { class: 'pl-charts' },
                h('div', {}, h('h3', {}, 'Net profit'), compareChart(['This period', 'Previous period'], [r.current.netProfit, r.previous.netProfit])),
                h(
                  'div',
                  {},
                  h('h3', {}, r.current.sections[0]?.label ?? 'Sales'),
                  compareChart(['This period', 'Previous period'], [r.current.sections[0]?.total ?? 0, r.previous.sections[0]?.total ?? 0]),
                ),
              ),
            )
          : null,
        r.previous ? plBlock(r.previous, `Previous period ${r.previous.from} to ${r.previous.to}`) : null,
      );
    const bsBlock = (title, secs, total) =>
      section(
        title,
        secs.map((x) => [
          h('h3', {}, `${x.label}: ${money(x.total)}`),
          x.lines.length
            ? table(
                [
                  { title: 'Account', render: (l) => `${l.code} ${l.name}` },
                  { title: 'Amount', render: (l) => amt(l.amount) },
                ],
                x.lines,
                '',
                { tools: false },
              )
            : null,
        ]),
        h('p', {}, h('strong', {}, `Total ${money(total)}`)),
      );
    const drawBs = (r) =>
      h(
        'div',
        {},
        kpiGrid([
          { title: 'Total assets', value: money(r.totalAssets) },
          { title: 'Total liabilities', value: money(r.totalLiabilities) },
          {
            title: 'Total equity',
            value: money(r.totalEquity),
            tone: r.balanced ? 'ok' : 'bad',
            note: r.balanced ? 'Assets equal liabilities plus equity' : 'Does not balance',
          },
        ]),
        bsBlock('Assets', r.assets, r.totalAssets),
        bsBlock('Liabilities', r.liabilities, r.totalLiabilities),
        bsBlock('Equity', r.equity, r.totalEquity),
      );
    const drawGl = (r) =>
      h(
        'div',
        {},
        kpiGrid([
          { title: 'Opening', value: money(r.opening) },
          { title: 'Debit', value: money(r.debit) },
          { title: 'Credit', value: money(r.credit) },
          { title: 'Closing', value: money(r.closing), note: `${r.code} - ${r.name}` },
        ]),
        filteredTable({
          name: 'finance-general-ledger',
          rows: r.entries,
          empty: 'No postings in this period.',
          searchPlaceholder: 'Search by voucher, narration or amount...',
          columns: [
            { title: 'Date', render: (e) => e.date },
            { title: 'Voucher / source', render: (e) => e.voucherNo ?? sourceName(e.sourceType) },
            { title: 'Narration', render: (e) => e.narration ?? plain(e.purpose) },
            { title: 'Debit', render: (e) => (Number(e.debit) ? amt(e.debit) : '') },
            { title: 'Credit', render: (e) => (Number(e.credit) ? amt(e.credit) : '') },
            { title: 'Balance', render: (e) => amt(e.running) },
            { heading: 'Actions', render: (e) => rowBtns([{ label: 'View', run: () => showEntries({ journalId: e.journalId }) }]) },
          ],
        }),
      );
    const drawDay = (r) =>
      h(
        'div',
        {},
        kpiGrid([
          { title: 'Entries', value: String(r.journals.length) },
          { title: 'Total debit', value: money(r.totals.debit) },
          {
            title: 'Total credit',
            value: money(r.totals.credit),
            tone: r.balanced ? '' : 'bad',
            note: r.balanced ? 'Debit equals credit' : 'Does not balance',
          },
        ]),
        filteredTable({
          name: 'finance-day-book',
          rows: r.journals,
          empty: 'Nothing was posted on these days.',
          searchPlaceholder: 'Search by voucher, narration or amount...',
          columns: [
            { title: 'Date', render: (j) => j.date },
            { title: 'Voucher / source', render: (j) => j.voucherNo ?? sourceName(j.sourceType) },
            { title: 'What', render: (j) => j.narration ?? plain(j.purpose) },
            { title: 'Debit', render: (j) => amt(j.debit) },
            { title: 'Credit', render: (j) => amt(j.credit) },
            { heading: 'Actions', render: (j) => rowBtns([{ label: 'View', run: () => showEntries({ journalId: j.id }) }]) },
          ],
        }),
      );
    const drawBook = (r) =>
      h(
        'div',
        {},
        r.accounts.length ? null : h('p', { class: 'empty' }, 'No ledgers of this kind.'),
        r.accounts.map((a) =>
          section(
            `${a.code} - ${a.name}`,
            h(
              'p',
              { class: 'muted' },
              `Opening ${money(a.opening)} | receipts ${money(a.receipts)} | payments ${money(a.payments)} | closing ${money(a.closing)}`,
            ),
            a.negative ? h('p', {}, badge('negative balance', 'bad')) : null,
            table(
              [
                { title: 'Date', render: (d) => d.date },
                { title: 'Opening', render: (d) => amt(d.opening) },
                { title: 'Receipts', render: (d) => amt(d.receipts) },
                { title: 'Payments', render: (d) => amt(d.payments) },
                { title: 'Closing', render: (d) => h('span', {}, amt(d.closing), d.negative ? badge('negative', 'bad') : null) },
              ],
              a.days,
              'No movement in this period.',
              { tools: false, pager: true },
            ),
          ),
        ),
      );
    const drawBranch = (r) => {
      const cols = [...r.columns.map((c) => ({ name: c.name, pl: c.pl })), { name: 'Consolidated', pl: r.consolidated }];
      const line = (label, pick) => ({ label, cells: cols.map((c) => pick(c.pl)) });
      const rows = [
        line('Net sales', (p) => p.netSales),
        line('Cost of sales', (p) => p.costOfSales),
        line('Gross profit', (p) => p.grossProfit),
        line('Operating expenses', (p) => p.operatingExpenses),
        line('Other income', (p) => p.otherIncome),
        line('Net profit', (p) => p.netProfit),
      ];
      return h(
        'div',
        {},
        h('p', {}, r.sumOfColumnsEqualsConsolidated ? badge('Columns add up to the consolidated figure', 'ok') : badge('Columns do not add up', 'bad')),
        table([{ title: '', render: (x) => x.label }, ...cols.map((c, i) => ({ title: c.name, render: (x) => amt(x.cells[i]) }))], rows, '', { tools: false }),
      );
    };
    const drawRecon = (r) =>
      h(
        'div',
        {},
        h('p', {}, r.reconciled ? badge('Every sub-ledger agrees with its control account', 'ok') : badge('There are differences to investigate', 'bad')),
        h(
          'p',
          { class: 'muted' },
          'A difference is never plugged. Find the document, then correct it with a reversal or an adjustment that has a reason and an approver.',
        ),
        table(
          [
            { title: 'Check', render: (x) => x.title },
            { title: 'Sub-ledger', render: (x) => amt(x.subLedger) },
            { title: 'Books', render: (x) => amt(x.glBalance) },
            { title: 'Difference', render: (x) => amt(x.variance) },
            { title: '', render: (x) => badge(x.reconciled ? 'agrees' : 'differs', x.reconciled ? 'ok' : 'bad') },
            {
              title: '',
              render: (x) =>
                x.key === 'grni'
                  ? action('Unbilled receipts', async () => {
                      const g = await api('GET', `/procurement/reports/grni${qs({ asOf: s.to })}`);
                      modal(
                        'Receipts not yet billed',
                        table(
                          [
                            { title: 'Receipt', render: (y) => y.number },
                            { title: 'Supplier', render: (y) => y.supplierName },
                            { title: 'Date', render: (y) => y.receiptDate },
                            { title: 'Unbilled value', render: (y) => amt(y.unbilled) },
                          ],
                          g.rows,
                          'Every receipt is billed.',
                          { tools: false },
                        ),
                      );
                    })
                  : null,
            },
          ],
          r.sections,
          '',
          { tools: false },
        ),
      );
    const DRAW = { tb: drawTb, pl: drawPl, bs: drawBs, gl: drawGl, day: drawDay, cash: drawBook, bank: drawBook, branch: drawBranch, recon: drawRecon };
    const go = async () => {
      if (s.report === 'gl' && !s.accountId) return out.replaceChildren(h('p', { class: 'empty' }, 'Choose an account.'));
      out.replaceChildren(h('p', { class: 'muted' }, 'Loading...'));
      try {
        const [p, q] = path();
        out.replaceChildren(DRAW[s.report](await api('GET', p + qs(q))));
      } catch (e) {
        out.replaceChildren(h('p', { class: 'form-error' }, e.message));
      }
    };
    const draw = () => {
      const range = s.report !== 'bs' && s.report !== 'recon';
      put(
        bar,
        h(
          'select',
          { 'aria-label': 'Report', onChange: (e) => ((s.report = e.target.value), draw(), go()) },
          REPORTS.map(([k, l]) => h('option', { value: k, selected: k === s.report || null }, l)),
        ),
        ...(() => {
          const rng = dateRangeInputs({
            from: s.from,
            to: s.to,
            onChange: (a, b) => {
              s.from = a;
              s.to = b;
              if (a && b && a > b) return; // an impossible range is not run
              go();
            },
          });
          return range
            ? [h('label', { class: 'check' }, 'From', rng.from), h('label', { class: 'check' }, 'To', rng.to)]
            : [h('label', { class: 'check' }, 'As on', rng.to)];
        })(),
        s.report === 'gl'
          ? h(
              'select',
              { 'aria-label': 'Account', onChange: (e) => ((s.accountId = e.target.value), go()) },
              h('option', { value: '' }, 'Choose account'),
              accts.items.map((a) => h('option', { value: a.id, selected: a.id === s.accountId || null }, `${a.code} - ${a.name}`)),
            )
          : null,
        ['tb', 'pl', 'bs', 'gl', 'cash', 'bank'].includes(s.report) && branches.items.length > 1
          ? h(
              'select',
              { 'aria-label': 'Branch', onChange: (e) => ((s.branchId = e.target.value), go()) },
              h('option', { value: '' }, 'All branches'),
              branches.items.map((b) => h('option', { value: b.id, selected: b.id === s.branchId || null }, b.name)),
            )
          : null,
        s.report === 'pl'
          ? h(
              'label',
              { class: 'check' },
              h('input', { type: 'checkbox', checked: s.compare || null, onChange: (e) => ((s.compare = e.target.checked), go()) }),
              'Compare with previous period',
            )
          : null,
        s.report === 'branch'
          ? h(
              'select',
              { 'aria-label': 'Split by', onChange: (e) => ((s.dimension = e.target.value), go()) },
              h('option', { value: 'branch' }, 'By branch'),
              h('option', { value: 'cost_centre' }, 'By cost centre'),
            )
          : null,
        s.report !== 'recon' ? action('Download CSV', csv, { cls: 'btn small tool' }) : null,
      );
    };
    draw();
    await go();
    return h('div', {}, bar, out);
  };

  return tabbed(ctx, 'finance', 'Accounting', 'Chart of accounts, vouchers, bank accounts, periods and the financial reports.', [
    ['dashboard', 'Dashboard', can('finance.account.view'), (show) => financeDashboard(ctx, show)],
    ['accounts', 'Chart of accounts', can('finance.account.view'), accountsTab],
    ['vouchers', 'Vouchers', can('finance.account.view'), vouchersTab],
    ['opening', 'Opening balances', can('finance.account.view'), openingTab],
    ['banks', 'Bank accounts', can('finance.account.view'), bankTab],
    ['periods', 'Periods', can('finance.account.view'), periodsTab],
    ['reports', 'Reports', can('reports.financial'), reportsTab],
    ['expenses', 'Expenses', can('finance.account.view'), expensesTab(ctx)],
    ['petty', 'Petty cash', can('finance.account.view'), pettyTab(ctx)],
    ['bankrec', 'Bank reconciliation', can('finance.account.view'), bankRecTab(ctx)],
    ['budgets', 'Budgets', can('finance.account.view'), budgetsTab(ctx)],
    ['analysis', 'Analysis', can('reports.financial'), analysisTab(ctx)],
    ['exceptions', 'Exceptions', can('finance.account.view'), exceptionsTab(ctx)],
    ['yearend', 'Year-end', can('finance.account.view'), yearEndTab(ctx)],
    ['export', 'Export', can('finance.export.run'), exportTab()],
    ['setup', 'Setup', can('finance.account.view'), setupTab],
  ]);
}
