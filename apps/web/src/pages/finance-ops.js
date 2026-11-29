// M10 slice B screens: expenses, petty cash, bank reconciliation, budgets, the exception queue, year-end closing, accounting export and the analysis reports (cash flow, forecast, working
// capital, consolidation, tax check, inter-branch). Each tab shows only when the signed-in role holds its permission (the API checks again); every figure comes from the API.
import { api, qs } from '../api.js';
import { actionGroup, action, badge, confirmDialog, downloadBlob, filteredTable, formDialog, h, rowBtns, section, table, toast, viewDialog } from '../ui.js';
import { acctOptions, amt, ask, dateRangeInputs, kpiGrid, loadBase, localDay, modal, money, plain, put, st, titleCase } from './finance-ui.js';

const branchOptions = (base, blank) => [...(blank ? [{ value: '', label: blank }] : []), ...base.branches.map((b) => ({ value: b.id, label: b.name }))];
const cashBank = (base) => base.accounts.filter((a) => a.cashBank);

// ---- expenses (UC-185, 367) ----------------------------------------------------------------------------------------------------------------------------------------------
export function expensesTab(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return async (show) => {
    const base = await loadBase();
    const cats = base.accounts.filter((a) => a.type === 'EXPENSE' && !a.isControl);
    const host = h('div');
    const form = (e) => [
      { name: 'expenseDate', label: 'Date', type: 'date', value: e?.expenseDate ?? localDay(), required: true },
      {
        name: 'accountId',
        label: 'Category (expense account)',
        type: 'select',
        required: true,
        value: e?.accountId,
        options: [{ value: '', label: 'Choose' }, ...acctOptions(cats)],
      },
      { name: 'payee', label: 'Payee', value: e?.payee ?? '', required: true },
      { name: 'amount', label: 'Amount before tax', type: 'number', value: e?.amount ? Number(e.amount) : '', required: true },
      { name: 'taxAmount', label: 'GST on the bill', type: 'number', value: e?.taxAmount && Number(e.taxAmount) ? Number(e.taxAmount) : '' },
      { name: 'inputTaxEligible', label: 'The GST can be claimed as input tax', type: 'checkbox', value: e?.inputTaxEligible },
      { name: 'documentNo', label: 'Bill number', value: e?.documentNo ?? '' },
      { name: 'attachmentRef', label: 'Bill photo or slip reference', value: e?.attachmentRef ?? '' },
      {
        name: 'branchId',
        label: 'Branch',
        type: 'select',
        value: e?.branchId ?? (base.branches.length === 1 ? base.branches[0].id : ''),
        options: branchOptions(base, '(whole franchise)'),
      },
      { name: 'notes', label: 'Notes', type: 'textarea', value: e?.notes ?? '' },
    ];
    const body = (v, confirmDuplicate) => ({
      expenseDate: v.expenseDate,
      accountId: v.accountId,
      payee: v.payee,
      amount: v.amount,
      ...(v.taxAmount ? { taxAmount: v.taxAmount } : {}),
      inputTaxEligible: v.inputTaxEligible,
      ...(v.documentNo ? { documentNo: v.documentNo } : {}),
      ...(v.attachmentRef ? { attachmentRef: v.attachmentRef } : {}),
      ...(v.branchId ? { branchId: v.branchId } : {}),
      ...(v.notes ? { notes: v.notes } : {}),
      ...(confirmDuplicate ? { confirmDuplicate: true } : {}),
    });
    const save = async (v, existing) => {
      const call = (dup) =>
        existing
          ? api('PUT', `/finance/expenses/${existing.id}`, { body: body(v, dup), version: existing.version })
          : api('POST', '/finance/expenses', { body: body(v, dup) });
      try {
        return await call(false);
      } catch (e) {
        if (/looks like/i.test(e.message) && (await confirmDialog('Possible duplicate', `${e.message}. Record it anyway?`, 'Record anyway'))) return call(true);
        throw e;
      }
    };
    const open = async (id) => {
      const e = await api('GET', `/finance/expenses/${id}`);
      const buttons = [];
      const done = (msg) => () => {
        toast(msg);
        dlg.close();
        dlg.remove();
        show();
      };
      const post = (path, msg, bodyObj) => async () => {
        await api('POST', `/finance/expenses/${id}/${path}`, bodyObj === undefined ? {} : { body: bodyObj });
        done(msg)();
      };
      if (e.status === 'DRAFT' && can('finance.expense.create'))
        buttons.push(
          action('Edit', async () => {
            dlg.close();
            dlg.remove();
            const r = await formDialog({ title: `Edit ${e.expenseNo}`, fields: form(e), submit: (v) => save(v, e) });
            if (r) show();
          }),
          action('Submit', post('submit', 'Submitted')),
        );
      if (e.status === 'SUBMITTED' && can('finance.expense.approve'))
        buttons.push(
          action('Approve', post('approve', 'Approved')),
          action('Reject', async () => {
            const r = await formDialog({
              title: 'Reject expense',
              fields: [{ name: 'note', label: 'Reason', type: 'textarea', required: true }],
              submit: (v) => api('POST', `/finance/expenses/${id}/reject`, { body: { note: v.note } }),
            });
            if (r) done('Rejected')();
          }),
        );
      if (e.status === 'APPROVED' && can('finance.expense.pay'))
        buttons.push(
          action('Pay', async () => {
            const r = await formDialog({
              title: `Pay ${e.expenseNo}`,
              fields: [
                {
                  name: 'paymentAccountId',
                  label: 'Paid from',
                  type: 'select',
                  required: true,
                  options: [{ value: '', label: 'Choose cash or bank ledger' }, ...acctOptions(cashBank(base))],
                },
                { name: 'paidOn', label: 'Paid on', type: 'date', value: localDay(), required: true },
              ],
              submit: (v) => api('POST', `/finance/expenses/${id}/pay`, { body: { paymentAccountId: v.paymentAccountId, paidOn: v.paidOn } }),
            });
            if (r) done('Paid and posted')();
          }),
        );
      if ((e.status === 'PAID' || e.status === 'APPROVED') && can('finance.voucher.reverse'))
        buttons.push(
          action('Reverse', async () => {
            const r = await ask('Reverse expense', 'Reason', (v) => api('POST', `/finance/expenses/${id}/reverse`, { body: { reason: v.reason } }));
            if (r) done('Reversed')();
          }),
        );
      const { dlg } = modal(
        `${e.expenseNo} - ${e.payee}`,
        h(
          'dl',
          { class: 'facts' },
          h('dt', {}, 'Status'),
          h('dd', {}, st(e.status)),
          h('dt', {}, 'Date'),
          h('dd', {}, e.expenseDate),
          h('dt', {}, 'Category'),
          h('dd', {}, `${e.accountCode} - ${e.accountName}`),
          h('dt', {}, 'Amount'),
          h('dd', {}, amt(e.amount)),
          h('dt', {}, 'GST'),
          h('dd', {}, `${money(e.taxAmount)} ${Number(e.taxAmount) ? (e.inputTaxEligible ? '(claimable input tax)' : '(part of the expense)') : ''}`),
          h('dt', {}, 'Total'),
          h('dd', {}, amt(e.total)),
          e.documentNo ? [h('dt', {}, 'Bill number'), h('dd', {}, e.documentNo)] : null,
          e.needsApproval ? [h('dt', {}, 'Approval'), h('dd', {}, 'Above the franchise amount: someone else approves')] : null,
          e.decisionNote ? [h('dt', {}, 'Decision note'), h('dd', {}, e.decisionNote)] : null,
          e.reverseReason ? [h('dt', {}, 'Reversed because'), h('dd', {}, e.reverseReason)] : null,
        ),
        h('div', { class: 'row-actions' }, buttons),
      );
    };
    const list = async () => {
      const [r, cat] = await Promise.all([api('GET', '/finance/expenses'), api('GET', '/reports/expenses').catch(() => null)]);
      const sumOf = (xs) => xs.reduce((t, e) => t + Number(e.total ?? 0), 0);
      const live = r.items.filter((e) => !['REJECTED', 'REVERSED'].includes(e.status));
      const drafts = r.items.filter((e) => e.status === 'DRAFT');
      const pending = r.items.filter((e) => ['SUBMITTED', 'APPROVED'].includes(e.status));
      const paid = r.items.filter((e) => e.status === 'PAID');
      const editExpense = async (e) => {
        const full = await api('GET', `/finance/expenses/${e.id}`);
        if (await formDialog({ title: `Edit ${full.expenseNo}`, fields: form(full), submit: (v) => save(v, full) })) show();
      };
      put(
        host,
        kpiGrid([
          { title: 'Total expenses', value: money(sumOf(live)), note: `${live.length} expenses, not counting rejected or reversed` },
          { title: 'Draft', value: money(sumOf(drafts)), note: `${drafts.length} not submitted yet`, tone: drafts.length ? 'warn' : '' },
          { title: 'Waiting to be paid', value: money(sumOf(pending)), note: `${pending.length} submitted or approved` },
          { title: 'Paid', value: money(sumOf(paid)), note: `${paid.length} paid`, tone: 'ok' },
        ]),
        filteredTable({
          name: 'finance-expenses',
          rows: r.items,
          empty: 'No expenses yet.',
          searchPlaceholder: 'Search payee, number or bill',
          filters: [
            {
              label: 'Any status',
              options: ['DRAFT', 'SUBMITTED', 'APPROVED', 'PAID', 'REJECTED', 'REVERSED'].map((k) => [k, titleCase(k)]),
              test: (e, v) => e.status === v,
            },
          ],
          columns: [
            { title: 'No.', render: (e) => e.expenseNo },
            { title: 'Date', render: (e) => e.expenseDate },
            { title: 'Payee', render: (e) => e.payee },
            { title: 'Category', render: (e) => `${e.accountCode} ${e.accountName}` },
            { title: 'Total', render: (e) => amt(e.total) },
            { title: 'Status', render: (e) => st(e.status) },
            {
              heading: 'Actions',
              render: (e) =>
                rowBtns([
                  { label: 'View', run: () => open(e.id) },
                  {
                    label: 'Edit',
                    disabled: !(e.status === 'DRAFT' && can('finance.expense.create')),
                    why: 'Only a draft expense can be edited. A submitted one is decided by an approver; a paid one is reversed.',
                    run: () => editExpense(e),
                  },
                  {
                    label: 'Delete',
                    danger: true,
                    disabled: !(e.status === 'DRAFT' && can('finance.expense.create')),
                    why: 'Only a draft expense can be deleted. A submitted one is rejected, a paid one is reversed (View has the buttons).',
                    run: async () => {
                      if (
                        !(await confirmDialog(
                          'Delete draft expense?',
                          `${e.expenseNo} (${e.payee}) will be removed. Nothing was posted to the books for it.`,
                          'Delete',
                        ))
                      )
                        return;
                      await api('DELETE', `/finance/expenses/${e.id}`);
                      toast('Expense deleted');
                      show();
                    },
                  },
                ]),
            },
          ],
        }),
        cat
          ? section(
              `Expenses by category, ${cat.from} to ${cat.to}`,
              table(
                [
                  { title: 'Category', render: (x) => `${x.code} ${x.name}` },
                  { title: 'Count', render: (x) => x.count },
                  { title: 'Amount', render: (x) => amt(x.amount) },
                  { title: 'Claimable GST', render: (x) => amt(x.tax) },
                ],
                cat.rows,
                'Nothing reached the books in this period.',
                { tools: false, pager: true, search: false },
              ),
              h('p', {}, h('strong', {}, `Total ${money(cat.total)}`)),
            )
          : null,
      );
    };
    const templates = async () => {
      const r = await api('GET', '/finance/expense-templates');
      const { dlg } = modal(
        'Recurring expenses',
        h('p', { class: 'muted' }, 'A template makes one draft expense each month on its day. Running it twice never makes a second draft for the same month.'),
        table(
          [
            { title: 'Name', render: (t) => t.name },
            { title: 'Payee', render: (t) => t.payee },
            { title: 'Amount', render: (t) => amt(t.amount) },
            { title: 'Day', render: (t) => t.dayOfMonth },
            { title: 'Next', render: (t) => t.nextDate },
            {
              title: '',
              render: (t) =>
                can('finance.expense.create')
                  ? action(
                      t.active ? 'Switch off' : 'Switch on',
                      async () => (
                        await api('PATCH', `/finance/expense-templates/${t.id}`, { body: { active: !t.active }, version: t.version }),
                        dlg.close(),
                        dlg.remove(),
                        templates()
                      ),
                    )
                  : null,
            },
          ],
          r.items,
          'No templates yet.',
          { tools: false },
        ),
        can('finance.expense.create')
          ? h(
              'div',
              { class: 'row-actions' },
              action('Add template', async () => {
                dlg.close();
                dlg.remove();
                await formDialog({
                  title: 'New recurring expense',
                  fields: [
                    { name: 'name', label: 'Name', required: true },
                    { name: 'accountId', label: 'Category', type: 'select', required: true, options: [{ value: '', label: 'Choose' }, ...acctOptions(cats)] },
                    { name: 'payee', label: 'Payee', required: true },
                    { name: 'amount', label: 'Amount', type: 'number', required: true },
                    { name: 'dayOfMonth', label: 'Day of the month (1-28)', type: 'number', value: 1, required: true },
                    { name: 'startDate', label: 'Starting from', type: 'date', value: localDay(), required: true },
                  ],
                  submit: (v) =>
                    api('POST', '/finance/expense-templates', {
                      body: {
                        name: v.name,
                        accountId: v.accountId,
                        payee: v.payee,
                        amount: v.amount,
                        dayOfMonth: Number(v.dayOfMonth),
                        startDate: v.startDate,
                      },
                    }),
                });
                templates();
              }),
              action('Make the drafts that are due', async () => {
                const g = await api('POST', '/finance/expense-templates/generate', { body: {} });
                toast(`${g.created} draft expense(s) made`);
                dlg.close();
                dlg.remove();
                show();
              }),
            )
          : null,
      );
    };
    await list();
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        can('finance.expense.create')
          ? h(
              'button',
              {
                class: 'btn primary',
                onClick: async () => (await formDialog({ title: 'New expense', fields: form(null), submit: (v) => save(v, null) })) && show(),
              },
              'New expense',
            )
          : null,
        h('button', { class: 'btn', onClick: templates }, 'Recurring'),
      ),
      host,
    );
  };
}

// ---- petty cash (UC-198) -------------------------------------------------------------------------------------------------------------------------------------------------
export function pettyTab(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return async (show) => {
    const [base, r] = await Promise.all([loadBase(), api('GET', '/finance/petty-cash')]);
    const manage = can('finance.pettycash.manage');
    const cats = base.accounts.filter((a) => a.type === 'EXPENSE' && !a.isControl);
    const counts = async (fund) => {
      const c = await api('GET', `/finance/petty-cash/${fund.id}/counts`);
      const { dlg } = modal(
        `Counts - ${fund.branchName}`,
        table(
          [
            { title: 'Date', render: (x) => x.countedOn },
            { title: 'Counted', render: (x) => amt(x.countedAmount) },
            { title: 'Books', render: (x) => amt(x.bookAmount) },
            { title: 'Difference', render: (x) => amt(x.difference) },
            { title: 'Status', render: (x) => st(x.status) },
            {
              title: '',
              render: (x) =>
                x.status === 'PENDING_APPROVAL' && can('finance.voucher.approve')
                  ? h(
                      'span',
                      { class: 'row-actions' },
                      action(
                        'Approve',
                        async () => (
                          await api('POST', `/finance/petty-cash/counts/${x.id}/approve`, { body: {} }),
                          toast('Difference posted'),
                          dlg.close(),
                          dlg.remove(),
                          show()
                        ),
                      ),
                      action('Reject', async () => {
                        const n = await formDialog({
                          title: 'Reject difference',
                          fields: [{ name: 'note', label: 'Reason', type: 'textarea', required: true }],
                          submit: (v) => api('POST', `/finance/petty-cash/counts/${x.id}/reject`, { body: { note: v.note } }),
                        });
                        if (n) {
                          dlg.close();
                          dlg.remove();
                          show();
                        }
                      }),
                    )
                  : null,
            },
          ],
          c.items,
          'No counts yet.',
          { tools: false },
        ),
      );
    };
    const addFund = () =>
      formDialog({
        title: 'New petty cash fund',
        intro: 'One fund per branch. It gets its own cash ledger.',
        fields: [
          { name: 'branchId', label: 'Branch', type: 'select', required: true, options: branchOptions(base, 'Choose') },
          { name: 'floatAmount', label: 'Float (the amount the box is topped up to)', type: 'number', required: true },
          { name: 'custodian', label: 'Custodian', required: true },
        ],
        submit: (v) =>
          api('POST', '/finance/petty-cash', { body: { branchId: v.branchId, floatAmount: v.floatAmount, custodian: v.custodian } }).then(() =>
            toast('Fund created'),
          ),
      }).then((x) => x && show());
    const spend = (fund) =>
      formDialog({
        title: `Petty cash expense - ${fund.branchName}`,
        intro: `The box holds ${money(fund.balance)}.`,
        fields: [
          { name: 'date', label: 'Date', type: 'date', value: localDay(), required: true },
          { name: 'accountId', label: 'Category', type: 'select', required: true, options: [{ value: '', label: 'Choose' }, ...acctOptions(cats)] },
          { name: 'amount', label: 'Amount', type: 'number', required: true },
          { name: 'narration', label: 'What for', required: true },
          { name: 'slipRef', label: 'Slip number' },
        ],
        submit: (v) =>
          api('POST', `/finance/petty-cash/${fund.id}/expense`, {
            body: { date: v.date, accountId: v.accountId, amount: v.amount, narration: v.narration, ...(v.slipRef ? { slipRef: v.slipRef } : {}) },
          }).then(() => toast('Expense posted')),
      }).then((x) => x && show());
    const replenish = (fund) =>
      formDialog({
        title: `Replenish - ${fund.branchName}`,
        intro: `Tops the box up by ${money(fund.toReplenish)} to its float of ${money(fund.floatAmount)}.`,
        fields: [
          {
            name: 'fromAccountId',
            label: 'Money comes from',
            type: 'select',
            required: true,
            options: [{ value: '', label: 'Choose cash or bank ledger' }, ...acctOptions(cashBank(base))],
          },
          { name: 'date', label: 'Date', type: 'date', value: localDay(), required: true },
        ],
        submit: (v) =>
          api('POST', `/finance/petty-cash/${fund.id}/replenish`, { body: { fromAccountId: v.fromAccountId, date: v.date } }).then(() => toast('Replenished')),
      }).then((x) => x && show());
    const count = (fund) =>
      formDialog({
        title: `Count the box - ${fund.branchName}`,
        intro: `The books say ${money(fund.balance)}. A difference needs another person to approve it.`,
        fields: [
          { name: 'countedAmount', label: 'Cash counted', type: 'number', required: true },
          { name: 'date', label: 'Date', type: 'date', value: localDay(), required: true },
          { name: 'note', label: 'Note' },
        ],
        submit: (v) =>
          api('POST', `/finance/petty-cash/${fund.id}/count`, {
            body: { countedAmount: v.countedAmount, date: v.date, ...(v.note ? { note: v.note } : {}) },
          }).then((c) => toast(c.status === 'MATCHED' ? 'The box agrees with the books' : 'Difference recorded, waiting for approval')),
      }).then((x) => x && show());
    return section(
      'Petty cash',
      manage ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: addFund }, 'New fund')) : null,
      table(
        [
          { title: 'Branch', render: (x) => x.branchName },
          { title: 'Ledger', render: (x) => x.ledgerCode },
          { title: 'Custodian', render: (x) => x.custodian },
          { title: 'Float', render: (x) => amt(x.floatAmount) },
          { title: 'In the box', render: (x) => amt(x.balance) },
          { title: 'To top up', render: (x) => amt(x.toReplenish) },
          { title: 'Last count', render: (x) => (x.lastCount ? `${x.lastCount.countedOn}: ${money(x.lastCount.difference)}` : '-') },
          {
            title: '',
            render: (x) =>
              h(
                'span',
                { class: 'row-actions' },
                manage ? [action('Spend', () => spend(x)), action('Replenish', () => replenish(x)), action('Count', () => count(x))] : null,
                action('Counts', () => counts(x)),
              ),
          },
        ],
        r.items,
        'No petty cash fund yet.',
        { tools: false },
      ),
    );
  };
}

// ---- bank reconciliation (UC-187, 358, 359) ---------------------------------------------------------------------------------------------------------------------------
export function bankRecTab(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return async () => {
    const [banks, base] = await Promise.all([api('GET', '/finance/bank-accounts?active=true'), loadBase()]);
    if (!banks.items.length) return section('Bank reconciliation', h('p', { class: 'empty' }, 'Add a bank account first (Bank accounts tab).'));
    const manage = can('finance.bankrec.manage');
    const s = { bank: sessionStorage.getItem('agro360.bankrec') ?? banks.items[0].id, status: '', asOn: localDay() };
    if (!banks.items.some((b) => b.id === s.bank)) s.bank = banks.items[0].id;
    const out = h('div');
    const refresh = async () => {
      sessionStorage.setItem('agro360.bankrec', s.bank);
      const [lines, rec] = await Promise.all([
        api('GET', `/finance/bank-statements/lines${qs({ bankAccountId: s.bank, status: s.status })}`),
        api('GET', `/finance/bank-reconciliation/${s.bank}${qs({ asOn: s.asOn })}`),
      ]);
      const matchDlg = async (line) => {
        const dir = Number(line.deposit) > 0 ? 'IN' : 'OUT';
        const amount = Number(line.deposit) > 0 ? Number(line.deposit) : Number(line.withdrawal);
        const cands = rec.unmatchedBook.filter((e) => e.direction === dir && Number(e.amount) === amount);
        if (!cands.length) return toast('No open book entry with this amount and direction', 'warn');
        const r = await formDialog({
          title: 'Match with a book entry',
          fields: [
            {
              name: 'journalLineId',
              label: 'Book entry',
              type: 'select',
              required: true,
              options: cands.map((e) => ({ value: e.journalLineId, label: `${e.date} ${e.voucherNo ?? ''} ${e.narration}` })),
            },
          ],
          submit: (v) => api('POST', `/finance/bank-lines/${line.id}/match`, { body: { journalLineId: v.journalLineId } }),
        });
        if (r) refresh();
      };
      const entryDlg = async (line) => {
        const out1 = Number(line.withdrawal) > 0;
        const accts = base.accounts.filter((a) => (out1 ? a.type === 'EXPENSE' : a.type === 'INCOME') && !a.isControl);
        const r = await formDialog({
          title: out1 ? 'Record a bank charge' : 'Record bank interest',
          intro: 'Makes a voucher dated the statement date and matches it to this line.',
          fields: [
            {
              name: 'accountId',
              label: out1 ? 'Expense account' : 'Income account',
              type: 'select',
              required: true,
              options: [{ value: '', label: 'Choose' }, ...acctOptions(accts)],
            },
          ],
          submit: (v) => api('POST', `/finance/bank-lines/${line.id}/entry`, { body: { kind: out1 ? 'CHARGE' : 'INTEREST', accountId: v.accountId } }),
        });
        if (r) refresh();
      };
      const act = (label, path, msg) => action(label, async () => (await api('POST', `/finance/bank-lines/${path}`, { body: {} }), toast(msg), refresh()));
      put(
        out,
        section(
          `Book against bank as on ${rec.asOn}`,
          h(
            'dl',
            { class: 'facts' },
            h('dt', {}, 'Balance in the books'),
            h('dd', {}, amt(rec.bookBalance)),
            h('dt', {}, 'Balance on the statement'),
            h('dd', {}, rec.statementBalance === null ? 'Not known: enter it to reconcile' : amt(rec.statementBalance)),
            h('dt', {}, 'Deposits not yet on the statement'),
            h('dd', {}, amt(rec.depositsInTransit)),
            h('dt', {}, 'Payments not yet presented'),
            h('dd', {}, amt(rec.outstandingPayments)),
            h('dt', {}, 'On the statement only (in / out)'),
            h('dd', {}, `${money(rec.bankOnlyDeposits)} / ${money(rec.bankOnlyWithdrawals)}`),
            h('dt', {}, 'Adjusted bank / adjusted books'),
            h('dd', {}, `${rec.adjustedBank === null ? '-' : money(rec.adjustedBank)} / ${money(rec.adjustedBook)}`),
          ),
          rec.signed
            ? h('p', {}, badge(`Signed ${rec.signed.signedAt.slice(0, 10)}`, 'ok'))
            : rec.difference === null
              ? null
              : h('p', {}, rec.reconciled ? badge('Agrees: ready to sign', 'ok') : badge(`Difference ${money(rec.difference)}`, 'bad')),
          manage
            ? h(
                'div',
                { class: 'row-actions' },
                action('Enter the statement balance and sign', async () => {
                  const r = await formDialog({
                    title: 'Sign the reconciliation',
                    intro:
                      'It is signed only when the adjusted bank balance equals the adjusted book balance. A difference goes to the exception queue; it is never plugged.',
                    fields: [
                      { name: 'asOn', label: 'As on', type: 'date', value: s.asOn, required: true },
                      {
                        name: 'statementBalance',
                        label: 'Closing balance on the statement',
                        type: 'number',
                        value: rec.statementBalance ?? '',
                        required: true,
                      },
                    ],
                    submit: async (v) => {
                      const x = await api('POST', `/finance/bank-reconciliation/${s.bank}/sign`, {
                        body: { asOn: v.asOn, statementBalance: v.statementBalance },
                      });
                      if (x.refused) throw new Error(x.refused);
                    },
                  });
                  if (r) {
                    toast('Reconciliation signed');
                    refresh();
                  }
                }),
                action('Run the matching again', async () => {
                  const m = await api('POST', `/finance/bank-statements/${s.bank}/auto-match`, { body: {} });
                  toast(`${m.autoMatched} matched, ${m.suggested} suggested, ${m.unmatched} open`);
                  refresh();
                }),
              )
            : null,
        ),
        h(
          'div',
          { class: 'toolbar' },
          h(
            'select',
            { 'aria-label': 'Line status', onChange: (e) => ((s.status = e.target.value), refresh()) },
            h('option', { value: '' }, 'All lines'),
            ['UNMATCHED', 'SUGGESTED', 'MATCHED', 'RECONCILED'].map((k) => h('option', { value: k, selected: k === s.status || null }, plain(k))),
          ),
        ),
        table(
          [
            { title: 'Date', render: (l) => l.date },
            { title: 'Narration', render: (l) => l.narration },
            { title: 'Ref', render: (l) => l.reference ?? '' },
            { title: 'Withdrawal', render: (l) => (Number(l.withdrawal) ? amt(l.withdrawal) : '') },
            { title: 'Deposit', render: (l) => (Number(l.deposit) ? amt(l.deposit) : '') },
            { title: 'Status', render: (l) => h('span', {}, st(l.status), l.confidence ? ` ${Math.round(Number(l.confidence))}%` : '') },
            {
              title: '',
              render: (l) =>
                manage
                  ? h(
                      'span',
                      { class: 'row-actions' },
                      l.status === 'SUGGESTED' ? act('Accept', `${l.id}/accept`, 'Matched') : null,
                      l.status === 'MATCHED' ? act('Unmatch', `${l.id}/unmatch`, 'Match taken back') : null,
                      l.status === 'UNMATCHED' || l.status === 'SUGGESTED' ? action('Match...', () => matchDlg(l)) : null,
                      l.status === 'UNMATCHED' ? action(Number(l.withdrawal) > 0 ? 'Charge...' : 'Interest...', () => entryDlg(l)) : null,
                    )
                  : null,
            },
          ],
          lines.items,
          'No statement lines yet. Import a statement.',
          { tools: false },
        ),
        rec.unmatchedBook.length
          ? section(
              'Entries in the books that are not on the statement',
              table(
                [
                  { title: 'Date', render: (e) => e.date },
                  { title: 'Voucher', render: (e) => e.voucherNo ?? '' },
                  { title: 'Narration', render: (e) => e.narration },
                  { title: 'In', render: (e) => (e.direction === 'IN' ? amt(e.amount) : '') },
                  { title: 'Out', render: (e) => (e.direction === 'OUT' ? amt(e.amount) : '') },
                ],
                rec.unmatchedBook,
                '',
                { tools: false },
              ),
            )
          : null,
      );
    };
    const importDlg = () =>
      formDialog({
        title: 'Import a bank statement',
        intro: 'A CSV file. Tell us the name of each column as it is in the file. The same file, or a line already imported, is never counted twice.',
        fields: [
          { name: 'file', label: 'Statement file (CSV)', type: 'file', accept: '.csv,text/csv', required: true },
          { name: 'date', label: 'Date column', value: 'Date', required: true },
          { name: 'narration', label: 'Narration column', value: 'Narration' },
          { name: 'reference', label: 'Reference / cheque column', value: 'Reference' },
          { name: 'withdrawal', label: 'Withdrawal column', value: 'Withdrawal' },
          { name: 'deposit', label: 'Deposit column', value: 'Deposit' },
          { name: 'amount', label: 'Signed amount column (instead of withdrawal / deposit)', value: '' },
          { name: 'balance', label: 'Balance column', value: 'Balance' },
        ],
        submit: async (v) => {
          if (!v.file) throw new Error('Choose the statement file');
          const csv = await v.file.text();
          const mapping = {
            date: v.date,
            ...(v.narration ? { narration: v.narration } : {}),
            ...(v.reference ? { reference: v.reference } : {}),
            ...(v.amount ? { amount: v.amount } : { withdrawal: v.withdrawal, deposit: v.deposit }),
            ...(v.balance ? { balance: v.balance } : {}),
          };
          const r = await api('POST', '/finance/bank-statements/import', { body: { bankAccountId: s.bank, fileName: v.file.name, csv, mapping } });
          toast(`${r.imported} lines imported (${r.skippedDuplicates} already known): ${r.autoMatched} matched, ${r.suggested} suggested, ${r.unmatched} open`);
        },
      }).then((x) => x && refresh());
    await refresh();
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        h(
          'select',
          { 'aria-label': 'Bank account', onChange: (e) => ((s.bank = e.target.value), refresh()) },
          banks.items.map((b) => h('option', { value: b.id, selected: b.id === s.bank || null }, `${b.ledgerCode} ${b.bankName} ${b.accountNumberMasked}`)),
        ),
        h(
          'label',
          { class: 'check' },
          'As on',
          h('input', { type: 'date', value: s.asOn, max: localDay(), onChange: (e) => ((s.asOn = e.target.value), refresh()) }),
        ),
        manage ? h('button', { class: 'btn primary', onClick: importDlg }, 'Import statement') : null,
      ),
      out,
    );
  };
}

// ---- budgets (UC-366) ---------------------------------------------------------------------------------------------------------------------------------------------------
export function budgetsTab(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return async (show) => {
    const [r, base, periods] = await Promise.all([api('GET', '/finance/budgets'), loadBase(), api('GET', '/finance/periods')]);
    const labels = periods.items.map((y) => y.label);
    const pl = base.accounts.filter((a) => a.type === 'INCOME' || a.type === 'EXPENSE');
    const view = async (b) => {
      const x = await api('GET', `/finance/budgets/${b.id}`);
      modal(
        `${x.name} - ${x.fyLabel} v${x.version}`,
        h('p', {}, st(x.status)),
        table(
          [
            { title: 'Account', render: (l) => `${l.accountCode} ${l.accountName}` },
            { title: 'Month', render: (l) => l.month.slice(0, 7) },
            { title: 'Amount', render: (l) => amt(l.amount) },
          ],
          x.lines,
          'No lines.',
          { tools: false },
        ),
      );
    };
    const variance = async (b) => {
      const v = await api('GET', `/reports/budget-variance${qs({ fyLabel: b.fyLabel })}`);
      modal(
        `Budget against actual - ${b.fyLabel}`,
        h('p', { class: 'muted' }, `${v.from} to ${v.to}. Positive is favourable: income above budget, expense below budget.`),
        table(
          [
            { title: 'Account', render: (x) => `${x.code} ${x.name}` },
            { title: 'Budget', render: (x) => amt(x.budget) },
            { title: 'Actual', render: (x) => amt(x.actual) },
            { title: 'Variance', render: (x) => h('span', {}, amt(x.variance), Number(x.variance) < 0 ? badge('over', 'bad') : null) },
            { title: '%', render: (x) => (x.variancePct === null ? '' : x.variancePct) },
          ],
          v.rows,
          'This year has no approved budget yet.',
          { tools: false },
        ),
      );
    };
    const newBudget = async () => {
      if (!labels.length) return toast('Create the financial year first', 'warn');
      const lines = [];
      const r1 = await formDialog({
        title: 'New budget',
        intro: 'Enter a monthly amount for each account; it is spread over the 12 months. Edit the draft later for month-by-month figures.',
        fields: [
          { name: 'name', label: 'Name', value: 'Annual budget', required: true },
          { name: 'fyLabel', label: 'Financial year', type: 'select', required: true, options: labels.map((l) => ({ value: l, label: l })) },
          { name: 'a1', label: 'Account 1', type: 'select', required: true, options: [{ value: '', label: 'Choose' }, ...acctOptions(pl)] },
          { name: 'm1', label: 'Monthly amount 1', type: 'number', required: true },
          { name: 'a2', label: 'Account 2', type: 'select', options: [{ value: '', label: '(none)' }, ...acctOptions(pl)] },
          { name: 'm2', label: 'Monthly amount 2', type: 'number' },
          { name: 'a3', label: 'Account 3', type: 'select', options: [{ value: '', label: '(none)' }, ...acctOptions(pl)] },
          { name: 'm3', label: 'Monthly amount 3', type: 'number' },
        ],
        submit: async (v) => {
          const y = Number(v.fyLabel.slice(0, 4));
          const months = Array.from({ length: 12 }, (_, i) => `${i < 9 ? y : y + 1}-${String(((i + 3) % 12) + 1).padStart(2, '0')}-01`);
          for (const k of ['1', '2', '3'])
            if (v[`a${k}`] && v[`m${k}`]) for (const m of months) lines.push({ accountId: v[`a${k}`], month: m, amount: v[`m${k}`] });
          await api('POST', '/finance/budgets', { body: { name: v.name, fyLabel: v.fyLabel, lines } });
          toast('Budget saved as a draft');
        },
      });
      if (r1) show();
    };
    const step = (label, path, msg) => (b) =>
      action(label, async () => (await api('POST', `/finance/budgets/${b.id}/${path}`, { body: {} }), toast(msg), show()));
    const years = [...new Set(r.items.map((b) => b.fyLabel))].sort().reverse();
    return section(
      'Budgets',
      can('finance.budget.manage') ? h('div', { class: 'toolbar' }, h('button', { class: 'btn primary', onClick: newBudget }, 'New budget')) : null,
      filteredTable({
        name: 'finance-budgets',
        rows: r.items,
        empty: 'No budgets yet.',
        searchPlaceholder: 'Search by name or year...',
        filters: [
          { label: 'All years', options: years.map((y) => [y, y]), test: (b, v) => b.fyLabel === v },
          {
            label: 'All statuses',
            options: ['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SUPERSEDED'].map((k) => [k, titleCase(k)]),
            test: (b, v) => b.status === v,
          },
        ],
        columns: [
          { title: 'Year', render: (b) => `${b.fyLabel} v${b.version}` },
          { title: 'Name', render: (b) => b.name },
          { title: 'Total', render: (b) => amt(b.total) },
          { title: 'Lines', render: (b) => b.lineCount },
          { title: 'Status', render: (b) => st(b.status) },
          {
            heading: 'Actions',
            render: (b) =>
              actionGroup(
                rowBtns([
                  { label: 'View', run: () => view(b) },
                  {
                    label: 'Delete',
                    danger: true,
                    disabled: !(b.status === 'DRAFT' && can('finance.budget.manage')),
                    why: 'Only a draft budget can be deleted. A submitted, approved or replaced budget is a record; make a new version instead.',
                    run: async () => {
                      if (!(await confirmDialog('Delete draft budget?', `${b.name} (${b.fyLabel} v${b.version}) and its lines will be removed.`, 'Delete')))
                        return;
                      await api('DELETE', `/finance/budgets/${b.id}`);
                      toast('Budget deleted');
                      show();
                    },
                  },
                ]),
                h(
                  'span',
                  { class: 'row-actions' },
                  b.status === 'APPROVED' ? action('Against actual', () => variance(b)) : null,
                  b.status === 'DRAFT' && can('finance.budget.manage') ? step('Submit', 'submit', 'Submitted')(b) : null,
                  b.status === 'PENDING_APPROVAL' && can('finance.budget.approve')
                    ? [
                        step('Approve', 'approve', 'Approved')(b),
                        action('Reject', async () => {
                          const x = await formDialog({
                            title: 'Reject budget',
                            fields: [{ name: 'note', label: 'Reason', type: 'textarea', required: true }],
                            submit: (v) => api('POST', `/finance/budgets/${b.id}/reject`, { body: { note: v.note } }),
                          });
                          if (x) show();
                        }),
                      ]
                    : null,
                  b.status === 'APPROVED' && can('finance.budget.manage')
                    ? action(
                        'New version',
                        async () => (await api('POST', '/finance/budgets/revise', { body: { fyLabel: b.fyLabel } }), toast('A draft copy was made'), show()),
                      )
                    : null,
                ),
              ),
          },
        ],
      }),
    );
  };
}

// ---- exception queue (UC-368) -------------------------------------------------------------------------------------------------------------------------------------------
export function exceptionsTab(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return async (show) => {
    const r = await api('GET', '/finance/exceptions');
    const manage = can('finance.exception.manage');
    // figures such as books, subLedger and difference read as money; everything else as typed
    const FIG = /^(books|subLedger|glBalance|difference|variance|amount|expected|actual|total|balance)$/i;
    const fmtDetail = (k, v) => (FIG.test(k) && v !== '' && v !== null && Number.isFinite(Number(v)) ? money(v) : String(v));
    const detailText = (x) =>
      Object.entries(x.detail ?? {})
        .map(([k, v]) => `${titleCase(k.replace(/([a-z])([A-Z])/g, '$1_$2'))}: ${fmtDetail(k, v)}`)
        .join(' | ');
    const viewException = (x) =>
      viewDialog(`${x.exceptionNo} - ${x.title}`, [
        ['Check', x.code],
        ['Severity', x.severity],
        ['Status', titleCase(x.status)],
        ...Object.entries(x.detail ?? {}).map(([k, v]) => [titleCase(k.replace(/([a-z])([A-Z])/g, '$1_$2')), fmtDetail(k, v)]),
        ['Resolution', x.resolution],
      ]);
    return section(
      'Financial exceptions',
      h(
        'p',
        { class: 'muted' },
        'A difference between a sub-ledger and its control account, books that do not balance, or a bank statement that does not agree. Nothing is plugged: find the document, correct it with a reversal or an adjustment, then close the item with a note.',
      ),
      manage
        ? h(
            'div',
            { class: 'toolbar' },
            h(
              'button',
              {
                class: 'btn primary',
                onClick: async () => {
                  try {
                    const c = await api('POST', '/finance/exceptions/run-checks', { body: {} });
                    toast(`${c.checked} checks run: ${c.raised} raised, ${c.cleared} closed`);
                    show();
                  } catch (e) {
                    toast(e.message, 'err');
                  }
                },
              },
              'Run the checks now',
            ),
          )
        : null,
      filteredTable({
        name: 'finance-exceptions',
        rows: r.items,
        empty: 'Nothing to investigate.',
        searchPlaceholder: 'Search by number, code or what happened...',
        filters: [
          { label: 'Any severity', options: ['S1', 'S2', 'S3'].map((k) => [k, k]), test: (x, v) => x.severity === v },
          { label: 'Any status', options: ['OPEN', 'ACKNOWLEDGED', 'RESOLVED'].map((k) => [k, titleCase(k)]), test: (x, v) => x.status === v },
          { label: 'Any check', options: [...new Set(r.items.map((x) => x.code))].sort().map((k) => [k, k]), test: (x, v) => x.code === v },
        ],
        columns: [
          { title: 'No.', render: (x) => x.exceptionNo },
          { title: 'Code', render: (x) => x.code },
          { title: 'Severity', render: (x) => st(x.severity) },
          { title: 'What', render: (x) => x.title },
          { title: 'Detail', render: (x) => detailText(x) },
          { title: 'Status', render: (x) => st(x.status) },
          {
            heading: 'Actions',
            render: (x) =>
              actionGroup(
                rowBtns([{ label: 'View', run: () => viewException(x) }]),
                manage && x.status !== 'RESOLVED'
                  ? h(
                      'span',
                      { class: 'row-actions' },
                      x.status === 'OPEN'
                        ? action('Acknowledge', async () => (await api('POST', `/finance/exceptions/${x.id}/acknowledge`, { body: {} }), show()))
                        : null,
                      action('Resolve', async () => {
                        const n = await formDialog({
                          title: `Resolve ${x.exceptionNo}`,
                          fields: [{ name: 'resolution', label: 'What was found and done', type: 'textarea', required: true }],
                          submit: (v) => api('POST', `/finance/exceptions/${x.id}/resolve`, { body: { resolution: v.resolution } }),
                        });
                        if (n) show();
                      }),
                    )
                  : h('span', { class: 'muted small' }, x.resolution ?? ''),
              ),
          },
        ],
      }),
    );
  };
}

// ---- year-end closing (UC-196) ----------------------------------------------------------------------------------------------------------------------------------------
export function yearEndTab(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return async (show) => {
    const periods = await api('GET', '/finance/periods');
    const years = periods.items;
    let cur = sessionStorage.getItem('agro360.yearend') ?? years[0]?.id;
    if (!years.some((y) => y.id === cur)) cur = years[0]?.id;
    if (!cur) return section('Year-end closing', h('p', { class: 'empty' }, 'No financial year yet.'));
    const v = await api('GET', `/finance/year-end/${cur}`);
    sessionStorage.setItem('agro360.yearend', cur);
    return section(
      `Year-end closing - ${v.fyLabel}`,
      h(
        'div',
        { class: 'toolbar' },
        h(
          'select',
          { 'aria-label': 'Financial year', onChange: (e) => (sessionStorage.setItem('agro360.yearend', e.target.value), show()) },
          years.map((y) => h('option', { value: y.id, selected: y.id === cur || null }, `${y.label} (${plain(y.status)})`)),
        ),
      ),
      h(
        'p',
        { class: 'muted' },
        `${v.startDate} to ${v.endDate}. Closing moves the profit or loss of the year into retained earnings with one journal on the last day, locks the year and its months, and prepares the next year. Balances and party ledgers carry on unchanged.`,
      ),
      v.closed
        ? kpiGrid([
            { title: 'Status', value: 'Closed', tone: 'ok', note: `Closed on ${v.closed.closedOn}` },
            { title: 'Net profit moved', value: money(v.closed.netProfit), note: 'To retained earnings' },
            { title: 'Next year', value: v.closed.nextFyLabel ?? '-' },
          ])
        : kpiGrid([
            {
              title: 'Readiness',
              value: v.canClose ? 'Ready to close' : 'Not ready',
              tone: v.canClose ? 'ok' : 'bad',
              note: v.canClose ? 'Every blocking check passed' : 'Fix the blocking checks first',
            },
            { title: 'Passed', value: String(v.checks.filter((c) => c.ok).length), tone: 'ok' },
            {
              title: 'Blocking closing',
              value: String(v.checks.filter((c) => !c.ok && c.blocking).length),
              tone: v.checks.some((c) => !c.ok && c.blocking) ? 'bad' : '',
            },
            {
              title: 'Warnings',
              value: String(v.checks.filter((c) => !c.ok && !c.blocking).length),
              tone: v.checks.some((c) => !c.ok && !c.blocking) ? 'warn' : '',
            },
          ]),
      v.closed
        ? h(
            'dl',
            { class: 'facts' },
            h('dt', {}, 'Closed on'),
            h('dd', {}, v.closed.closedOn),
            h('dt', {}, 'Net profit moved to retained earnings'),
            h('dd', {}, amt(v.closed.netProfit)),
            h('dt', {}, 'Next year'),
            h('dd', {}, v.closed.nextFyLabel ?? '-'),
          )
        : [
            filteredTable({
              name: 'finance-yearend-checks',
              rows: v.checks,
              empty: 'No checks.',
              searchPlaceholder: 'Search the checks...',
              filters: [
                {
                  label: 'Any result',
                  options: [
                    ['OK', 'Passed'],
                    ['BLOCKS', 'Blocks closing'],
                    ['WARNING', 'Warning'],
                  ],
                  test: (c, k) => (c.ok ? 'OK' : c.blocking ? 'BLOCKS' : 'WARNING') === k,
                },
              ],
              columns: [
                { title: 'Check', render: (c) => c.label },
                {
                  title: 'Result',
                  render: (c) =>
                    h(
                      'span',
                      {},
                      badge(c.ok ? 'Passed' : c.blocking ? 'Blocks closing' : 'Warning', c.ok ? 'ok' : c.blocking ? 'bad' : 'warn'),
                      ` ${c.detail}`,
                    ),
                },
              ],
            }),
            can('finance.yearend.close')
              ? closeYearButton(
                  v.canClose,
                  'Close the year',
                  async () => {
                    const r = await ask(
                      `Close ${v.fyLabel}`,
                      'Reason (at least 10 characters)',
                      (x) => api('POST', `/finance/year-end/${cur}/close`, { body: { reason: x.reason } }),
                      'This locks the year. It cannot be undone here.',
                    );
                    if (r) {
                      toast('Year closed');
                      show();
                    }
                  },
                  { cls: v.canClose ? 'btn primary' : 'btn' },
                )
              : null,
          ],
    );
  };
}

// ---- accounting export (UC-200, 369) ------------------------------------------------------------------------------------------------------------------------------------
export function exportTab() {
  return async (show) => {
    const [maps, hist] = await Promise.all([api('GET', '/finance/export/mappings'), api('GET', '/finance/export/history')]);
    const inputs = new Map();
    const fmt = h('select', { 'aria-label': 'Format' }, h('option', { value: 'GENERIC' }, 'Generic CSV'), h('option', { value: 'TALLY' }, 'Tally XML'));
    // neither date can be in the future and From can never be after To
    const { from, to } = dateRangeInputs({ from: `${localDay().slice(0, 4)}-04-01`, to: localDay() });
    return h(
      'div',
      {},
      section(
        'Export for the accountant',
        h(
          'p',
          { class: 'muted' },
          "The journals of a period as one file. The same period with the same content is exported once; every export is recorded. Map your accounts to the names of the accountant's books below.",
        ),
        h(
          'div',
          { class: 'toolbar' },
          fmt,
          h('label', { class: 'check' }, 'From', from),
          h('label', { class: 'check' }, 'To', to),
          action(
            'Export',
            async () => {
              const r = await api('POST', '/finance/export', { body: { format: fmt.value, from: from.value, to: to.value } });
              downloadBlob(r.fileName, new Blob([r.content], { type: r.contentType }));
              toast(r.replay ? `Same as export ${r.id.slice(0, 8)}: nothing new` : `${r.rowCount} lines exported`);
              if (r.unmappedAccounts.length) toast(`Not mapped yet: ${r.unmappedAccounts.join(', ')}`, 'warn');
              show();
            },
            { cls: 'btn primary' },
          ),
        ),
      ),
      section(
        'Account mapping',
        filteredTable({
          name: 'finance-export-mapping',
          rows: maps.items,
          empty: 'No accounts.',
          searchPlaceholder: 'Search by account code or name...',
          filters: [
            {
              label: 'Any mapping',
              options: [
                ['MAPPED', 'Mapped'],
                ['UNMAPPED', 'Not mapped yet'],
              ],
              test: (m, v) => (m.externalName ? 'MAPPED' : 'UNMAPPED') === v,
            },
          ],
          columns: [
            { title: 'Account', render: (m) => `${m.code} ${m.name}` },
            {
              title: "Accountant's ledger name",
              render: (m) => {
                const i = h('input', { type: 'text', value: m.externalName ?? '', maxlength: 100, 'aria-label': `${m.name} ledger name` });
                inputs.set(m.accountId, i);
                return i;
              },
            },
          ],
        }),
        action('Save mapping', async () => {
          const items = [...inputs.entries()]
            .filter(([, i]) => i.value.trim())
            .map(([accountId, i]) => ({ accountId, externalCode: i.value.trim(), externalName: i.value.trim() }));
          if (!items.length) throw new Error('Type at least one ledger name');
          await api('PUT', '/finance/export/mappings', { body: { items } });
          toast('Mapping saved');
          show();
        }),
      ),
      section(
        'Earlier exports',
        filteredTable({
          name: 'finance-export-history',
          rows: hist.items,
          empty: 'None yet.',
          searchPlaceholder: 'Search earlier exports...',
          filters: [{ label: 'Any format', options: [...new Set(hist.items.map((x) => x.format))].map((f) => [f, f]), test: (x, v) => x.format === v }],
          columns: [
            { title: 'When', render: (x) => x.createdAt.slice(0, 16).replace('T', ' ') },
            { title: 'Format', render: (x) => x.format },
            { title: 'Period', render: (x) => `${x.from} to ${x.to}` },
            { title: 'Lines', render: (x) => x.rowCount },
          ],
        }),
      ),
    );
  };
}

// ---- analysis: cash flow, forecast, working capital, consolidation, tax check, inter-branch (UC-360..363, 370) -----------------------------------------------------------
export function analysisTab(ctx) {
  const can = (p) => ctx.perms.includes(p);
  return async () => {
    const base = await loadBase();
    const FY = `${new Date().getMonth() >= 3 ? new Date().getFullYear() : new Date().getFullYear() - 1}-04-01`;
    const REPORTS = [
      ['cash', 'Cash flow (actual)'],
      ['forecast', 'Cash flow forecast'],
      ['wc', 'Working capital'],
      ['cons', 'Branch consolidation'],
      ['tax', 'Tax check'],
      ['ic', 'Between branches'],
    ];
    const s = { r: 'cash', from: FY, to: localDay() };
    const out = h('div');
    const bar = h('div', { class: 'toolbar' });
    const draw = {
      cash: (r) =>
        h(
          'div',
          {},
          h('p', { class: 'muted' }, `${r.from} to ${r.to}`),
          kpiGrid([
            { title: 'Opening', value: money(r.opening) },
            { title: 'Money in', value: money(r.inflow), tone: 'ok' },
            { title: 'Money out', value: money(r.outflow) },
            { title: 'Closing', value: money(r.closing), tone: Number(r.closing) < 0 ? 'bad' : '' },
          ]),
          filteredTable({
            name: 'finance-cash-flow',
            rows: r.categories,
            empty: 'No cash or bank movement.',
            searchPlaceholder: 'Search what the money was for...',
            columns: [
              { title: 'What the money was for', render: (c) => c.label },
              { title: 'In', render: (c) => amt(c.inflow) },
              { title: 'Out', render: (c) => amt(c.outflow) },
              { title: 'Net', render: (c) => amt(c.net) },
              {
                heading: 'Actions',
                render: (c) =>
                  rowBtns([
                    {
                      label: 'View',
                      run: () =>
                        viewDialog(c.label, [
                          ['Period', `${r.from} to ${r.to}`],
                          ['Money in', money(c.inflow)],
                          ['Money out', money(c.outflow)],
                          ['Net', money(c.net)],
                        ]),
                    },
                  ]),
              },
            ],
          }),
        ),
      forecast: (r) =>
        h(
          'div',
          {},
          h(
            'p',
            { class: 'muted' },
            `The next ${r.days} days (${r.from} to ${r.to}). Every line says where it comes from and what it assumes; it is arithmetic, not a prediction model.`,
          ),
          table(
            [
              { title: 'Line', render: (l) => l.label },
              { title: 'Amount', render: (l) => amt(l.amount) },
              { title: 'Source', render: (l) => l.source },
              { title: 'Assumption', render: (l) => l.assumption },
            ],
            r.lines,
            '',
            { tools: false },
          ),
          h('p', {}, h('strong', {}, `Expected closing cash and bank: ${money(r.closing)}`)),
        ),
      wc: (r) =>
        h(
          'div',
          {},
          h(
            'dl',
            { class: 'facts' },
            h('dt', {}, 'Working capital'),
            h('dd', {}, amt(r.workingCapital)),
            h('dt', {}, 'Current ratio'),
            h('dd', {}, r.currentRatio ?? '-'),
            h('dt', {}, 'Quick ratio'),
            h('dd', {}, r.quickRatio ?? '-'),
            h('dt', {}, 'Receivable days'),
            h('dd', {}, r.receivableDays ?? '-'),
            h('dt', {}, 'Stock days'),
            h('dd', {}, r.inventoryDays ?? '-'),
            h('dt', {}, 'Payable days'),
            h('dd', {}, r.payableDays ?? '-'),
            h('dt', {}, 'Cash conversion days'),
            h('dd', {}, r.cashConversionDays ?? '-'),
          ),
          section(
            'Seasonal funding need (last 12 months)',
            h('p', {}, `Deepest cumulative dip: ${money(r.seasonal.peakFundingNeed)}${r.seasonal.lowestMonth ? ` in ${r.seasonal.lowestMonth}` : ''}`),
            table(
              [
                { title: 'Month', render: (m) => m.month },
                { title: 'In', render: (m) => amt(m.inflow) },
                { title: 'Out', render: (m) => amt(m.outflow) },
                { title: 'Cumulative', render: (m) => amt(m.cumulative) },
              ],
              r.seasonal.months,
              'No movement yet.',
              { tools: false },
            ),
          ),
        ),
      cons: (r) =>
        h(
          'div',
          {},
          h(
            'p',
            {},
            r.eliminated ? badge('Inter-branch balances eliminate to zero', 'ok') : badge(`Inter-branch difference ${money(r.eliminationDifference)}`, 'bad'),
          ),
          table(
            [
              { title: 'Branch', render: (c) => c.branchName },
              { title: 'Assets', render: (c) => amt(c.assets) },
              { title: 'Liabilities and equity', render: (c) => amt(c.liabilitiesAndEquity) },
              { title: 'Profit', render: (c) => amt(c.profit) },
              { title: 'Inter-branch owed to it', render: (c) => amt(c.interBranchReceivable) },
              { title: 'Inter-branch it owes', render: (c) => amt(c.interBranchPayable) },
            ],
            [...r.columns, { branchName: 'Consolidated', ...r.consolidated }],
            '',
            { tools: false },
          ),
        ),
      tax: (r) =>
        h(
          'div',
          {},
          h('p', { class: 'muted' }, r.note),
          table(
            [
              { title: '', render: (x) => x.k },
              { title: 'In the registers', render: (x) => amt(x.register) },
              { title: 'In the books', render: (x) => amt(x.books) },
              { title: 'Difference', render: (x) => amt(x.difference) },
              { title: '', render: (x) => badge(x.reconciled ? 'agrees' : 'differs', x.reconciled ? 'ok' : 'bad') },
            ],
            [
              { k: 'Output tax (account 2200)', ...r.output },
              { k: 'Input tax (account 1300)', ...r.input },
            ],
            '',
            { tools: false },
          ),
          h('p', {}, `Net payable by the registers ${money(r.netPayableByRegisters)}, by the books ${money(r.netPayableByBooks)}`),
        ),
    };
    const path = () =>
      ({
        cash: ['/reports/cash-flow', { from: s.from, to: s.to }],
        forecast: ['/reports/cash-flow/forecast', {}],
        wc: ['/reports/working-capital', { asOn: s.to }],
        cons: ['/reports/consolidation', { asOn: s.to }],
        tax: ['/reports/tax-reconciliation', { from: s.from, to: s.to }],
      })[s.r];
    const icView = async () => {
      const r = await api('GET', '/finance/intercompany');
      put(
        out,
        can('finance.intercompany.manage')
          ? h(
              'div',
              { class: 'toolbar' },
              h(
                'button',
                {
                  class: 'btn primary',
                  onClick: async () => {
                    const x = await formDialog({
                      title: 'Cash sent to another branch',
                      intro: 'One journal with both sides: the sending branch is owed, the receiving branch owes. The consolidated books show neither.',
                      fields: [
                        { name: 'fromBranch', label: 'From branch', type: 'select', required: true, options: branchOptions(base, 'Choose') },
                        { name: 'toBranch', label: 'To branch', type: 'select', required: true, options: branchOptions(base, 'Choose') },
                        {
                          name: 'cashAccountId',
                          label: 'Cash or bank ledger',
                          type: 'select',
                          required: true,
                          options: [{ value: '', label: 'Choose' }, ...acctOptions(cashBank(base))],
                        },
                        { name: 'amount', label: 'Amount', type: 'number', required: true },
                        { name: 'date', label: 'Date', type: 'date', value: localDay(), required: true },
                        { name: 'description', label: 'What for', required: true },
                      ],
                      submit: (v) => api('POST', '/finance/intercompany', { body: v }).then(() => toast('Posted')),
                    });
                    if (x) icView();
                  },
                },
                'New transfer',
              ),
            )
          : null,
        table(
          [
            { title: 'No.', render: (x) => x.txnNo },
            { title: 'Date', render: (x) => x.date },
            { title: 'From', render: (x) => base.branches.find((b) => b.id === x.fromBranch)?.name ?? x.fromBranch.slice(0, 8) },
            { title: 'To', render: (x) => base.branches.find((b) => b.id === x.toBranch)?.name ?? x.toBranch.slice(0, 8) },
            { title: 'Amount', render: (x) => amt(x.amount) },
            { title: 'What for', render: (x) => x.description },
          ],
          r.items,
          'No transfers between branches yet.',
          { tools: false },
        ),
      );
    };
    const go = async () => {
      if (s.r === 'ic') return icView();
      put(out, h('p', { class: 'muted' }, 'Loading...'));
      try {
        const [p, q] = path();
        put(out, draw[s.r](await api('GET', p + qs(q))));
      } catch (e) {
        put(out, h('p', { class: 'form-error' }, e.message));
      }
    };
    const paint = () =>
      put(
        bar,
        h(
          'select',
          { 'aria-label': 'Analysis', onChange: (e) => ((s.r = e.target.value), paint(), go()) },
          REPORTS.map(([k, l]) => h('option', { value: k, selected: k === s.r || null }, l)),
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
          if (['cash', 'tax'].includes(s.r)) return [h('label', { class: 'check' }, 'From', rng.from), h('label', { class: 'check' }, 'To', rng.to)];
          return ['wc', 'cons'].includes(s.r) ? [h('label', { class: 'check' }, 'As on', rng.to)] : [];
        })(),
      );
    paint();
    await go();
    return h('div', {}, bar, out);
  };
}

/** "Close the year" cannot be pressed while a check blocks closing; it says why (AUX-180). */
function closeYearButton(canClose, ...args) {
  const b = action(...args);
  if (!canClose) {
    b.disabled = true;
    b.title = 'Fix every check marked "Blocks closing" first.';
  }
  return b;
}
