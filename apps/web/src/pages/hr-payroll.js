// M12 payroll side: payroll runs (prepare, calculate, review, approve by someone else, pay, reverse), payslips, salary payments, incentives. Salary figures only reach people holding the salary permissions;
// the API decides what each user may see, this file only draws what it is given.
import { api, qs } from '../api.js';
import { action, confirmDialog, formDialog, h, pctText, table, toast } from '../ui.js';
import { kpiGrid } from './finance-ui.js';
import {
  amt,
  ask,
  facts,
  listTab,
  modal,
  money,
  periodView,
  plain,
  post,
  localDay,
  printButton,
  put,
  saveText,
  textOrNull,
  thisMonth,
} from './compliance-ui.js';
import { branchOptions, hrst } from './hr-ui.js';
import { emptyState } from './report-kit.js';

const PAY_MODES = ['BANK_TRANSFER', 'CASH', 'UPI', 'CHEQUE'].map((v) => ({ value: v, label: plain(v) }));
const due = (s) => (Number(s.net) - Number(s.paidAmount ?? 0)).toFixed(2);
const monthName = (period) => new Date(`${period}-01T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** What Calculate did, in a sentence: how many payslips were drawn, the totals, and what still needs a person (no salary set, missing attendance...). */
export function calculateSummary(run) {
  const left = run.exceptions ?? [];
  const noSalary = left.filter((e) => e.code === 'NO_SALARY').length;
  const other = left.length - noSalary;
  if (!run.employeeCount) {
    return {
      ok: false,
      text: noSalary
        ? `Calculated, but no payslip was drawn: ${plural(noSalary, 'employee')} ${noSalary === 1 ? 'has' : 'have'} no salary set for ${run.period}. Add a salary in the Salary tab, then Calculate again.`
        : `Calculated, but no payslip was drawn: no employee was in service for ${run.period} in this run's branch. Check the month and branch.`,
    };
  }
  const extra = [noSalary ? `${plural(noSalary, 'employee')} without a salary` : '', other ? `${plural(other, 'other item')} to review` : ''].filter(Boolean);
  return {
    ok: true,
    text: `Calculated ${plural(run.employeeCount, 'payslip')}: gross ${money(run.grossTotal)}, net ${money(run.netTotal)}.${extra.length ? ` Still to review: ${extra.join(', ')}.` : ''}`,
  };
}

const lineTable = (title, lines) =>
  h(
    'div',
    {},
    h('h4', {}, title),
    table(
      [
        { title: 'Component', render: (l) => l.name ?? l.code },
        { title: 'Amount', render: (l) => amt(l.amount) },
      ],
      lines ?? [],
      'None.',
      { tools: false },
    ),
  );

async function showPayslip(id) {
  const p = await api('GET', `/hr/payslips/${id}`);
  const sheet = h(
    'div',
    { class: 'payslip' },
    h('h3', {}, `Payslip ${p.slipNo ?? ''} - ${p.period ?? ''}`),
    facts([
      ['Employee', `${p.employeeCode ?? ''} ${p.employeeName ?? ''}`.trim()],
      ['Designation', p.designation],
      ['Working days', p.workingDays],
      ['Paid days', p.paidDays],
      ['Unpaid days', p.unpaidDays],
      ['Status', plain(p.status)],
    ]),
    lineTable('Earnings', p.earnings),
    p.incentive && Number(p.incentive) > 0 ? lineTable('Incentive', [{ name: 'Incentive', amount: p.incentive }]) : null,
    lineTable('Deductions', p.deductions),
    Number(p.advanceRecovery) > 0 ? lineTable('Advance recovery', [{ name: 'Advance recovery', amount: p.advanceRecovery }]) : null,
    Number(p.adjustment) !== 0 ? lineTable('Adjustment', [{ name: 'Adjustment', amount: p.adjustment }]) : null,
    h('p', {}, h('strong', {}, 'Net pay: '), amt(p.net)),
  );
  modal('Payslip', sheet, printButton());
}

export function payrollTabs(ctx) {
  const can = (p) => ctx.perms.includes(p);
  // Month-wise or Day-wise. A payroll run is always worked out for a whole month, so a chosen day shows the run of the month it falls in.
  let runMode = 'month';
  let runDay = '';
  const dayName = (d) => new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const periodField = [
    { name: 'period', label: 'Month', type: 'month', value: thisMonth() },
    {
      name: 'day',
      label: 'Or pick a day (optional)',
      type: 'date',
      hint: 'Payroll is worked out for a whole month: picking a day uses that day\u2019s month.',
    },
  ];
  const chosenPeriod = (v) => {
    const period = v.day ? String(v.day).slice(0, 7) : v.period;
    if (!period) throw new Error('Choose a month, or pick a day in it.');
    return period;
  };

  const payOne = (slip) =>
    formDialog({
      title: `Pay ${slip.employeeName ?? 'salary'}`,
      intro: 'Records a payment against this payslip. A part payment is fine; the rest stays due.',
      fields: [
        { name: 'amount', label: 'Amount', type: 'number', required: true, value: due(slip) },
        { name: 'mode', label: 'Payment mode', type: 'select', value: 'BANK_TRANSFER', options: PAY_MODES },
        { name: 'paidOn', label: 'Date', type: 'date', required: true, value: new Date().toISOString().slice(0, 10) },
        { name: 'reference', label: 'Reference (UTR, cheque no)' },
      ],
      submit: (v) =>
        post(
          `/hr/payslips/${slip.id}/payments`,
          { amount: String(v.amount), mode: v.mode, paidOn: v.paidOn, reference: textOrNull(v.reference) },
          'Payment recorded',
        ),
    });

  // ---- UC-217 payroll runs ---------------------------------------------------------------------------------------------------------------------------------
  async function openRun(id, after) {
    const r = await api('GET', `/hr/payroll-runs/${id}`);
    const editable = ['DRAFT', 'CALCULATED'].includes(r.status) && can('hr.payroll.prepare');
    const payable = can('hr.payroll.pay') && ['APPROVED', 'PAID'].includes(r.status);
    modal(
      `Payroll ${r.period} - ${r.runNo ?? ''} (${plain(r.status)})`,
      r.exceptions?.length
        ? h(
            'div',
            { class: 'warning' },
            h('strong', {}, 'To review: '),
            h('ul', {}, ...r.exceptions.map((e) => h('li', {}, `${e.employeeCode ? `${e.employeeCode}: ` : ''}${e.message ?? plain(e.code)}`))),
          )
        : h('p', { class: 'muted' }, 'No exceptions.'),
      table(
        [
          { title: 'Employee', render: (p) => `${p.employeeCode ?? ''} ${p.employeeName ?? ''}`.trim() },
          { title: 'Paid days', render: (p) => p.paidDays },
          { title: 'Earnings', render: (p) => amt(p.gross) },
          { title: 'Deductions', render: (p) => amt(Number(p.totalDeductions) + Number(p.advanceRecovery)) },
          { title: 'Net', render: (p) => amt(p.net) },
          { title: 'Paid', render: (p) => amt(p.paidAmount) },
          {
            title: '',
            render: (p) =>
              h(
                'span',
                {},
                action('Payslip', () => showPayslip(p.id)),
                editable
                  ? action('Adjust', async () => {
                      const ok = await formDialog({
                        title: `Adjust ${p.employeeName ?? 'payslip'}`,
                        intro: 'A manual change to this month only. A negative amount reduces the pay. The reason is kept with the run.',
                        fields: [
                          { name: 'adjustment', label: 'Amount (+ or -)', type: 'number', required: true, value: p.adjustment },
                          { name: 'reason', label: 'Reason', type: 'textarea', required: true },
                        ],
                        submit: (v) =>
                          post(`/hr/payroll-runs/${r.id}/payslips/${p.id}/adjust`, { adjustment: String(v.adjustment), reason: v.reason }, 'Adjusted'),
                      });
                      if (ok) after?.();
                    })
                  : null,
                payable && Number(due(p)) > 0
                  ? action('Pay', async () => {
                      if (await payOne(p)) after?.();
                    })
                  : null,
              ),
          },
        ],
        r.slips ?? [],
        'Calculate the run to see the payslips.',
        { tools: false },
      ),
      payable
        ? action('Download bank file (CSV)', async () =>
            saveText(`salary-${r.period}.csv`, 'text/csv', (await api('GET', `/hr/payroll-runs/${id}/bank-file`)).csv),
          )
        : null,
    );
  }

  const runsTab = async (show) => {
    const branches = await branchOptions(false).catch(() => []);
    const branchName = (id) => branches.find((b) => b.value === id)?.label ?? '';
    // the month filter lists the months that have a run (newest first); the first entry, "Month", shows every month again. A typed-in month box could be left half empty and stuck.
    const months = [...new Set(((await api('GET', '/hr/payroll-runs').catch(() => ({ items: [] }))).items ?? []).map((r) => r.period))].sort().reverse();
    if (runMode === 'day' && !runDay) runDay = localDay();
    const mode = h(
      'select',
      { 'aria-label': 'View', onChange: (e) => ((runMode = e.target.value), show()) },
      h('option', { value: 'month', selected: runMode === 'month' || null }, 'Month-wise'),
      h('option', { value: 'day', selected: runMode === 'day' || null }, 'Day-wise'),
    );
    const list = await listTab(
      {
        path: '/hr/payroll-runs',
        intro:
          'Prepare, calculate and review a month. A different person approves it (not the one who prepared it); the approval posts one journal and the run can no longer change. Calculate needs a salary set for each employee in the Salary tab.',
        cols: [
          { title: 'Run', render: (r) => r.runNo },
          { title: 'Month', render: (r) => `${r.period} · ${monthName(r.period)}` },
          { title: 'Employees', render: (r) => r.employeeCount },
          { title: 'Gross', render: (r) => amt(r.grossTotal) },
          { title: 'Net', render: (r) => amt(r.netTotal) },
          { title: 'Status', render: (r) => hrst(r.status) },
          { title: 'To review', render: (r) => r.exceptions?.length ?? 0 },
        ],
        name: 'hr-payroll-runs',
        searchPlaceholder: 'Search by run number, month or status',
        headerFollows: true,
        header: (rows) => {
          const live = rows.filter((r) => r.status !== 'REVERSED');
          const sum = (k) => live.reduce((t, r) => t + Number(r[k] ?? 0), 0);
          const empty = rows.filter((r) => r.status === 'CALCULATED' && !r.employeeCount).length;
          const cards = kpiGrid([
            { title: 'Payroll runs', value: String(rows.length) },
            { title: 'Employees paid', value: String(live.reduce((t, r) => t + Number(r.employeeCount ?? 0), 0)) },
            { title: 'Gross', value: amt(sum('grossTotal')) },
            { title: 'Net', value: amt(sum('netTotal')) },
            { title: 'Draft runs', value: String(rows.filter((r) => r.status === 'DRAFT').length) },
            {
              title: 'To review',
              value: String(live.reduce((t, r) => t + (r.exceptions?.length ?? 0), 0)),
              ...(live.some((r) => r.exceptions?.length) ? { tone: 'warn' } : {}),
            },
          ]);
          return h(
            'div',
            {},
            cards,
            empty
              ? h(
                  'p',
                  { class: 'warning', role: 'note' },
                  `${plural(empty, 'calculated run')} ${empty === 1 ? 'has' : 'have'} no payslips, so there is nothing to approve. Set salaries in the Salary tab, then press Calculate again.`,
                )
              : null,
            runMode === 'day'
              ? h(
                  'p',
                  { class: 'muted' },
                  `Day-wise: showing the run of the month that includes ${runDay ? dayName(runDay) : 'the chosen day'}. Payroll is worked out for a whole month.`,
                )
              : null,
          );
        },
        filters: [
          {
            key: 'status',
            label: 'Status',
            options: ['DRAFT', 'CALCULATED', 'APPROVED', 'PAID', 'REVERSED'].map((v) => [v, plain(v).replace(/^./, (c) => c.toUpperCase())]),
            test: (r, v) => r.status === v,
          },
          runMode === 'day'
            ? { key: 'day', label: 'Day', type: 'date', value: runDay, test: (r, v) => ((runDay = v), r.period === v.slice(0, 7)) }
            : { key: 'month', label: 'Month', options: months.map((m) => [m, monthName(m)]), test: (r, v) => r.period === v },
          ...(branches.length > 1
            ? [{ key: 'branch', label: 'Branch', options: branches.map((b) => [b.value, b.label]), test: (r, v) => r.branchId === v }]
            : []),
        ],
        rowButtons: (r, reload) => [
          { label: 'View', run: () => openRun(r.id, reload) },
          ...(can('hr.payroll.prepare')
            ? [
                {
                  label: 'Edit',
                  disabled: r.status !== 'DRAFT',
                  why: 'Only a draft run can be edited. Reopen a calculated run first.',
                  run: async () => {
                    const ok = await formDialog({
                      title: `Edit ${r.runNo}`,
                      intro: r.branchId
                        ? `Branch: ${branchName(r.branchId)}. Payslips already drawn are cleared; calculate again after changing the month.`
                        : 'Payslips already drawn are cleared; calculate again after changing the month.',
                      fields: [{ ...periodField[0], value: r.period }, periodField[1]],
                      submit: (v) => api('PATCH', `/hr/payroll-runs/${r.id}`, { body: { period: chosenPeriod(v) } }).then(() => toast('Run updated')),
                    });
                    if (ok) reload();
                  },
                },
                {
                  label: 'Delete',
                  danger: true,
                  disabled: r.status !== 'DRAFT',
                  why: 'Only a draft run can be deleted. An approved run is reversed instead.',
                  run: async () => {
                    if (
                      !(await confirmDialog(
                        `Delete ${r.runNo}?`,
                        `The draft run for ${r.period} and its draft payslips will be removed. This cannot be undone.`,
                        'Delete',
                      ))
                    )
                      return;
                    await api('DELETE', `/hr/payroll-runs/${r.id}`);
                    toast('Run deleted');
                    reload();
                  },
                },
              ]
            : []),
        ],
        create: can('hr.payroll.prepare')
          ? {
              label: 'New payroll run',
              form: {
                title: 'New payroll run',
                fields: periodField,
                submit: (v) => post('/hr/payroll-runs', { period: chosenPeriod(v) }, 'Run created'),
              },
            }
          : undefined,
        rowActions: [
          {
            label: 'Calculate',
            show: (r) => can('hr.payroll.prepare') && ['DRAFT', 'CALCULATED'].includes(r.status),
            run: async (r, s) => {
              const done = await api('POST', `/hr/payroll-runs/${r.id}/calculate`, { body: {} });
              const sum = calculateSummary(done);
              toast(sum.text, sum.ok ? 'ok' : 'err');
              await s();
            },
          },
          {
            label: 'Approve',
            show: (r) => can('hr.payroll.approve') && r.status === 'CALCULATED',
            blocked: (r) => (r.employeeCount ? '' : 'Nothing to approve: this run has no payslips. Set salaries in the Salary tab, then Calculate again.'),
            run: async (r, s) => {
              if (!r.employeeCount) throw new Error('Nothing to approve: this run has no payslips. Set salaries in the Salary tab, then Calculate again.');
              if (r.exceptions?.some((e) => e.code === 'NEGATIVE_NET'))
                throw new Error('A net pay is negative in this run. Adjust it or fix the salary structure, then Calculate again.');
              try {
                await api('POST', `/hr/payroll-runs/${r.id}/approve`, { body: {} });
              } catch (e) {
                // the rule is "a different person approves": say what to do, not only what is refused
                if (/prepared it/i.test(e.message))
                  throw new Error(
                    'You prepared this run, so someone else with approval rights must approve it. Ask another approver to sign in and press Approve.',
                    { cause: e },
                  );
                throw e;
              }
              toast('Approved. One journal was posted and the run is now locked.');
              await s();
            },
          },
          {
            label: 'Reopen',
            show: (r) => can('hr.payroll.prepare') && r.status === 'CALCULATED',
            run: (r, s) => ask('Reopen run', 'Reason', (v) => post(`/hr/payroll-runs/${r.id}/reopen`, { reason: v.reason }, 'Reopened')).then((x) => x && s()),
          },
          {
            label: 'Publish payslips',
            show: (r) => can('hr.payroll.pay') && ['APPROVED', 'PAID'].includes(r.status),
            run: (r, s) => post(`/hr/payroll-runs/${r.id}/publish`, {}, 'Payslips published').then(s),
          },
          {
            label: 'Reverse',
            show: (r) => can('hr.payroll.approve') && ['APPROVED', 'PAID'].includes(r.status),
            run: (r, s) =>
              ask('Reverse payroll run', 'Reason', (v) => post(`/hr/payroll-runs/${r.id}/reverse`, { reason: v.reason }, 'Reversed')).then((x) => x && s()),
          },
        ],
      },
      show,
    );
    return h('div', {}, h('div', { class: 'toolbar' }, h('label', {}, 'View ', mode)), list);
  };

  // ---- UC-218 payslips -------------------------------------------------------------------------------------------------------------------------------------
  /** Why there are no payslips, from the state of the payroll runs: nothing prepared, nothing calculated, no salary set, or (for staff) not published yet. */
  const payslipGap = async () => {
    if (!can('hr.payroll.prepare')) {
      return 'No payslips are shown to you yet. A payslip appears here after payroll for a month is approved and published. If you expected one, ask HR to check that your login is linked to your employee record (Employees, Edit, Linked login) and that your salary is set.';
    }
    const runs = ((await api('GET', '/hr/payroll-runs').catch(() => ({ items: [] }))).items ?? []).filter((r) => r.status !== 'REVERSED');
    if (!runs.length)
      return "No payslips yet: there is no payroll run. Set each employee's salary in the Salary tab, then create a run in Payroll and press Calculate.";
    if (runs.every((r) => r.status === 'DRAFT'))
      return 'No payslips yet: the payroll runs have not been calculated. Open Payroll and press Calculate on the run.';
    if (runs.some((r) => !r.employeeCount && r.exceptions?.some((e) => e.code === 'NO_SALARY')))
      return 'No payslips yet: the calculated runs found employees with no salary set. Add their salary in the Salary tab, then Calculate the run again.';
    return 'No payslips match this view yet.';
  };
  const payslipsTab = async (show) =>
    listTab(
      {
        path: '/hr/payslips',
        empty: await payslipGap(),
        intro: 'Your own payslips. Payroll staff see everyone through the payroll run.',
        cols: [
          { title: 'Payslip', render: (p) => p.slipNo },
          { title: 'Month', render: (p) => p.period },
          { title: 'Employee', render: (p) => `${p.employeeCode ?? ''} ${p.employeeName ?? ''}`.trim() },
          { title: 'Net', render: (p) => amt(p.net) },
          { title: 'Paid', render: (p) => amt(p.paidAmount) },
          { title: 'Status', render: (p) => hrst(p.status) },
        ],
        rowActions: [{ label: 'View / print', run: (p) => showPayslip(p.id) }],
      },
      show,
    );

  // ---- UC-218 payments -------------------------------------------------------------------------------------------------------------------------------------
  const paymentsTab = async (show) =>
    listTab(
      {
        path: '/hr/payments',
        cols: [
          { title: 'Date', render: (p) => p.paidOn },
          { title: 'Payslip', render: (p) => p.payslipId?.slice(0, 8) },
          { title: 'Mode', render: (p) => plain(p.mode) },
          { title: 'Reference', render: (p) => p.reference ?? '' },
          { title: 'Amount', render: (p) => amt(p.amount) },
        ],
        empty: 'No salary payments recorded yet.',
      },
      show,
    );

  // ---- UC-219 incentives -----------------------------------------------------------------------------------------------------------------------------------
  const incentivesTab = async (show) => {
    // product categories a sales rule can be limited to; without catalogue access the rule simply applies to every category
    const categories = await api('GET', '/product-categories')
      .then((r) => r.items ?? r)
      .catch(() => []);
    const catLabel = (c) => `${'    '.repeat(Math.max(0, (c.level ?? 1) - 1))}${c.name}`;
    const catName = (id) => categories.find((c) => c.id === id)?.name ?? 'Unknown category';
    const rules = await listTab(
      {
        path: '/hr/incentive-rules',
        intro: 'Rules say what earns an incentive. They are applied to real invoices and receipts; returns reduce the amount.',
        cols: [
          { title: 'Code', render: (r) => r.code },
          { title: 'Rule', render: (r) => r.name },
          { title: 'Basis', render: (r) => plain(r.basis) },
          { title: 'Category', render: (r) => (r.categoryId ? catName(r.categoryId) : 'All categories') },
          { title: 'Rate / slabs', render: (r) => (r.ratePct ? `${pctText(r.ratePct)} %` : `${(r.slabs ?? []).length} slabs`) },
          { title: 'From', render: (r) => r.effectiveFrom },
          { title: 'Status', render: (r) => hrst(r.status) },
        ],
        create: can('hr.incentive.manage')
          ? {
              label: 'New rule',
              form: {
                title: 'New incentive rule',
                fields: [
                  { name: 'code', label: 'Code', required: true },
                  { name: 'name', label: 'Name', required: true },
                  {
                    name: 'basis',
                    label: 'Based on',
                    type: 'select',
                    value: 'SALES',
                    options: [
                      { value: 'SALES', label: 'Sales' },
                      { value: 'COLLECTION', label: 'Collection' },
                    ],
                  },
                  ...(categories.length
                    ? [
                        {
                          name: 'categoryId',
                          label: 'Product category',
                          type: 'select',
                          searchable: true,
                          value: '',
                          hint: 'Only sales of this category earn the incentive. Leave as All categories for every product. Not used by a collection rule.',
                          options: [{ value: '', label: 'All categories' }, ...categories.map((c) => ({ value: c.id, label: catLabel(c) }))],
                        },
                      ]
                    : []),
                  { name: 'ratePct', label: 'Percent', type: 'number', required: true },
                  // a rule may start today or on any later date (a coming campaign); only the start of the range is the person's choice
                  { name: 'effectiveFrom', label: 'Effective from', type: 'date', required: true, value: localDay(), attrs: { min: null, max: null } },
                ],
                submit: (v) => {
                  if (v.categoryId && v.basis === 'COLLECTION')
                    throw new Error('A collection rule cannot be limited to a product category. Choose All categories, or base the rule on Sales.');
                  return post(
                    '/hr/incentive-rules',
                    {
                      code: v.code,
                      name: v.name,
                      basis: v.basis,
                      ...(v.categoryId ? { categoryId: v.categoryId } : {}),
                      ratePct: String(v.ratePct),
                      effectiveFrom: v.effectiveFrom,
                    },
                    'Rule saved',
                  );
                },
              },
            }
          : undefined,
        rowActions: can('hr.incentive.manage')
          ? [{ label: 'Retire', show: (r) => r.status === 'ACTIVE', run: (r, s) => post(`/hr/incentive-rules/${r.id}/retire`, {}, 'Retired').then(s) }]
          : [],
      },
      show,
    );
    // the usual reasons a month calculates to nothing, said once for both Preview and Calculate and save
    const whyNothing = () =>
      'It needs an active rule that covers the month, and invoices or receipts made by an employee whose login is linked to their employee record. Link a login under Employees > Edit > Linked login.';
    const calc = periodView(
      async (period) => {
        const r = await api('GET', `/hr/incentives${qs({ period })}`);
        const rows = r.items ?? [];
        if (!rows.length) {
          // say why it is empty and what to do: no rules yet, or rules exist but nothing was calculated for this month
          const rulesList = await api('GET', '/hr/incentive-rules')
            .then((x) => x.items ?? [])
            .catch(() => null);
          const month = new Date(`${period}-01T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
          const hasRule = rulesList === null ? true : rulesList.some((x) => x.status === 'ACTIVE');
          return emptyState(
            'wallet',
            `No incentives for ${month} yet`,
            hasRule
              ? `No incentive records have been calculated for ${month}. If nobody qualified, the result also stays empty.`
              : 'No incentive rule is active, so nothing can be calculated. Add a rule in the Incentive rules list above first.',
            hasRule
              ? 'Click "Preview" to see what would be earned, then "Calculate and save" to create the records.'
              : 'After adding a rule, use "Calculate and save".',
          );
        }
        return h(
          'div',
          {},
          can('hr.incentive.manage') && rows.some((c) => c.status === 'DRAFT')
            ? h(
                'div',
                { class: 'toolbar' },
                action('Approve all drafts', () => post('/hr/incentives/approve', { period }, 'Approved').then(() => calc.reload())),
              )
            : null,
          table(
            [
              { title: 'Employee', render: (c) => `${c.employeeCode ?? ''} ${c.employeeName ?? ''}`.trim() },
              { title: 'Rule', render: (c) => c.ruleCode },
              { title: 'Sales / receipts', render: (c) => amt(c.result?.netBase) },
              { title: 'Rate %', render: (c) => pctText(c.result?.ratePct) },
              { title: 'Incentive', render: (c) => amt(c.result?.amount) },
              { title: 'Status', render: (c) => hrst(c.status) },
              {
                title: '',
                render: (c) =>
                  action('Documents', () =>
                    modal(
                      'Invoices and receipts behind this figure',
                      table(
                        [
                          { title: 'Document', render: (d) => d.docNo },
                          { title: 'Kind', render: (d) => plain(d.kind) },
                          { title: 'Date', render: (d) => d.date },
                          { title: 'Amount', render: (d) => amt(d.amount) },
                        ],
                        c.result?.detail ?? [],
                        'None.',
                        { tools: false },
                      ),
                    ),
                  ),
              },
            ],
            rows,
            'No incentives calculated for this month.',
            { tools: false },
          ),
        );
      },
      {
        label: 'Month',
        extra: can('hr.incentive.manage')
          ? [
              action('Preview', async () => {
                const r = await api('POST', '/hr/incentives/calculate', { body: { period: calc.value(), save: false } });
                if (!(r.rows ?? []).length) {
                  toast(`Nothing would be earned in ${monthName(calc.value())}. ${whyNothing()}`, 'err');
                  return;
                }
                modal(
                  `Preview ${calc.value()} (nothing saved)`,
                  table(
                    [
                      { title: 'Employee', render: (c) => c.employeeName },
                      { title: 'Rule', render: (c) => c.ruleCode },
                      { title: 'Incentive', render: (c) => amt(c.result?.amount) },
                    ],
                    r.rows ?? [],
                    'Nothing to calculate.',
                    { tools: false },
                  ),
                );
              }),
              action('Calculate and save', async () => {
                const r = await api('POST', '/hr/incentives/calculate', { body: { period: calc.value(), save: true } });
                const rows = r.rows ?? [];
                const fresh = rows.filter((x) => !x.locked).length;
                if (!rows.length) toast(`Nothing was saved for ${monthName(calc.value())}. ${whyNothing()}`, 'err');
                else
                  toast(
                    `Saved ${plural(fresh, 'incentive')} for ${monthName(calc.value())}, total ${money(r.total)}.${rows.length > fresh ? ` ${plural(rows.length - fresh, 'approved figure')} left as it was.` : ''}`,
                  );
                calc.reload();
              }),
            ]
          : [],
      },
    );
    const wrap = h('div', {});
    put(wrap, rules, h('h3', {}, 'Calculated incentives'), calc.el);
    return wrap;
  };

  return [
    ['payroll', 'Payroll', can('hr.payroll.prepare'), runsTab], // the list of runs needs the prepare right on the server
    ['payslips', 'Payslips', can('hr.payslip.self') || can('hr.payroll.pay') || can('hr.payroll.prepare'), payslipsTab],
    ['payments', 'Salary payments', can('hr.payroll.pay') || can('hr.payroll.approve'), paymentsTab],
    ['incentives', 'Incentives', can('hr.incentive.manage'), incentivesTab],
  ];
}
