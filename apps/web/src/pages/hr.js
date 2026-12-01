// M12 Workforce & Payroll: employees, attendance (check-in), leave, salary structures, advances, field visits and the staff performance report. The payroll screens are in hr-payroll.js.
// Salary and bank details are restricted personal data: the API only sends them to people who hold the salary permission, and the bank number always arrives masked.
import { api, qs } from '../api.js';
import { actionGroup, action, confirmDialog, filteredTable, formDialog, h, rowActions, table, toast, viewDialog } from '../ui.js';
/** The screen's main create button in the green primary style, as on the other pages (AUX-173, AUX-204). */
const asPrimary = (b) => ((b.className = 'btn primary'), b);
import { tabbed } from './crm-admin.js';
import { openEmployeeDashboard } from './record-dashboards.js';
import { hrDashboard } from './hr-dashboard.js';
import { ask, facts, listTab, localDay, modal, plain, post, put, saveText, textOrNull, thisMonth } from './compliance-ui.js';
import { kpiGrid } from './finance-ui.js';
import { advanceTotals, leaveByType, scheduleText } from '../hr-model.js';
import { rupee } from '../report-model.js';
import { toggleGraph } from './hr-graphs.js';
import { payrollTabs } from './hr-payroll.js';
import { leaveChart } from './hr-leave-chart.js';
import { emptyState } from './report-kit.js';
import { branchOptions, employeeOptions, emptyToNull, hrst, rangeView } from './hr-ui.js';
import { bankOptions, ifscProblem } from '../banks.js';

// only the kinds the server accepts (modules/hr employees.ts): offering one it refuses lets a person fill the whole form and then lose it
const EMPLOYMENT = ['PERMANENT', 'CONTRACT', 'DAILY_WAGE'].map((v) => ({ value: v, label: plain(v) }));
// the server sends an instant in UTC; show it as the wall-clock time of this device (09:30, not 04:00)
const rs = (v) => h('span', { class: 'num' }, rupee(v));
const TIME = (v) => (v ? new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : '');

export async function hrPage(ctx) {
  const can = (p) => ctx.perms.includes(p);

  // ---- UC-213 employees ------------------------------------------------------------------------------------------------------------------------------------
  // whether bank account and ID numbers can be stored on this system (the sealing key is configured); asked once, the answer is kept for the screen
  let secureStorage = null;
  const storageOn = async () => {
    if (secureStorage === null)
      secureStorage = await api('GET', '/hr/settings')
        .then((x) => x.secureStorage !== false)
        .catch(() => true);
    return secureStorage;
  };
  // the logins an employee can be linked to (needs the user-management permission; without it the field is simply not offered)
  // asked once per form (the list is reused for a few seconds, so building the field twice costs one call)
  let loginsAt = 0;
  let logins = null;
  const loginOptions = async () => {
    if (!can('identity.user.manage')) return null;
    if (Date.now() - loginsAt > 5000) {
      const r = await api('GET', '/users').catch(() => null);
      logins = r ? [{ value: '', label: 'Not linked' }, ...(r.items ?? []).map((u) => ({ value: u.id, label: u.fullName ?? u.username ?? u.id }))] : null;
      loginsAt = Date.now();
    }
    return logins;
  };
  const employeeFields = async (e = {}) => [
    { name: 'name', label: 'Name', required: true, value: e.name },
    { name: 'branchId', label: 'Branch', type: 'select', required: true, value: e.branchId, options: await branchOptions() },
    { name: 'designation', label: 'Designation', value: e.designation },
    { name: 'department', label: 'Department', value: e.department },
    { name: 'joinDate', label: 'Joining date', type: 'date', required: true, value: e.joinDate },
    { name: 'employmentType', label: 'Employment type', type: 'select', value: e.employmentType ?? 'PERMANENT', options: EMPLOYMENT },
    { name: 'mobile', label: 'Mobile', value: e.mobile },
    { name: 'emergencyName', label: 'Emergency contact name', value: e.emergencyName },
    { name: 'emergencyMobile', label: 'Emergency contact mobile', value: e.emergencyMobile },
    ...((await loginOptions())
      ? [
          {
            name: 'userId',
            label: 'Linked login',
            type: 'select',
            searchable: true,
            value: e.userId ?? '',
            options: await loginOptions(),
            hint: 'Links this person to their sign-in. Their own attendance, leave and payslips, and the invoices and receipts that count towards their incentive, are found through this link.',
          },
        ]
      : []),
    // bank details are salary data: the edit form shows them only to people who hold hr.salary.view, like the list column
    ...(can('hr.salary.view')
      ? [
          { name: 'bankName', label: 'Bank name', type: 'select', searchable: true, value: e.bank?.name ?? '', options: bankOptions(e.bank?.name) },
          {
            name: 'bankIfsc',
            label: 'IFSC',
            value: e.bank?.ifsc,
            hint: '11 characters, for example SBIN0001234',
            attrs: { maxlength: 11, pattern: '[A-Za-z0-9]{0,11}', title: 'IFSC: 4 letters, the digit 0, then 6 letters or digits (11 characters)' },
          },
          { name: 'bankHolder', label: 'Account holder', value: e.bank?.holder },
          (await storageOn())
            ? {
                name: 'bankAccountNumber',
                label: e.bank?.accountMasked ? `Bank account (now ${e.bank.accountMasked}; leave empty to keep)` : 'Bank account number',
                value: '',
              }
            : {
                name: 'bankAccountNumber',
                label: 'Bank account number (not available yet)',
                value: '',
                hint: 'Secure storage for bank numbers has not been set up on this system, so this cannot be saved yet. Ask your system administrator to complete the setup. You can still save the employee without it.',
                attrs: { disabled: true },
              },
        ]
      : []),
  ];
  /** The same checks the server makes, in words a person can act on; run before the form is sent. */
  const checkBank = (v) => {
    const problem = ifscProblem(v.bankIfsc);
    if (problem) throw new Error(problem);
    if (textOrNull(v.bankAccountNumber) && !textOrNull(v.bankIfsc)) throw new Error('Please enter the IFSC code that goes with the bank account number.');
  };
  const employeeBody = (v) => ({
    name: v.name,
    branchId: v.branchId,
    designation: textOrNull(v.designation),
    department: textOrNull(v.department),
    joinDate: v.joinDate,
    employmentType: v.employmentType,
    mobile: textOrNull(v.mobile),
    emergencyName: textOrNull(v.emergencyName),
    emergencyMobile: textOrNull(v.emergencyMobile),
    // only when the field was on the form: an edit by someone who cannot see logins must not unlink anybody
    ...(v.userId !== undefined ? { userId: textOrNull(v.userId) } : {}),
    ...(textOrNull(v.bankName) ? { bankName: v.bankName } : {}),
    ...(textOrNull(v.bankIfsc) ? { bankIfsc: String(v.bankIfsc).trim().toUpperCase() } : {}),
    ...(textOrNull(v.bankHolder) ? { bankHolder: v.bankHolder } : {}),
    ...(textOrNull(v.bankAccountNumber) ? { bankAccountNumber: v.bankAccountNumber } : {}),
  });
  const employeesTab = async () => {
    const branch = h('select', { 'aria-label': 'Branch' }, ...(await branchOptions(true)).map((o) => h('option', { value: o.value }, o.label)));
    const body = h('div');
    const showBank = can('hr.salary.view');
    const viewEmployee = async (e) => {
      const f = await api('GET', `/hr/employees/${e.id}`);
      await viewDialog(`${f.code} - ${f.name}`, [
        ['Code', f.code],
        ['Name', f.name],
        ['Status', plain(f.status)],
        ['Branch', f.branchName ?? e.branchName],
        ['Designation', f.designation],
        ['Department', f.department],
        ['Employment type', plain(f.employmentType)],
        ['Joined', f.joinDate],
        ['Last working day', f.exitDate],
        ['Exit reason', f.exitReason],
        ['Mobile', f.mobile],
        ['Emergency contact', [f.emergencyName, f.emergencyMobile].filter(Boolean).join(' - ')],
        ['Linked login', f.userId ? 'Linked' : 'Not linked'],
        ...(showBank
          ? [
              ['Bank', f.bank?.name],
              ['IFSC', f.bank?.ifsc],
              ['Account holder', f.bank?.holder],
              ['Account number', f.bank?.accountMasked],
            ]
          : []),
      ]);
    };
    const load = async () => {
      const r = await api('GET', `/hr/employees${qs({ branchId: branch.value })}`);
      const rows = r.items ?? [];
      const designations = [...new Set(rows.map((e) => e.designation).filter(Boolean))].sort().map((d) => [d, d]);
      put(
        body,
        filteredTable({
          name: 'hr-employees',
          columns: [
            { title: 'Code', render: (e) => e.code },
            { title: 'Name', render: (e) => e.name },
            { title: 'Designation', render: (e) => e.designation ?? '' },
            { title: 'Branch', render: (e) => e.branchName ?? '' },
            { title: 'Joined', render: (e) => e.joinDate },
            { title: 'Status', render: (e) => hrst(e.status) },
            // an empty bank cell says so in words instead of looking like a missing value
            ...(showBank
              ? [
                  {
                    title: 'Bank',
                    render: (e) =>
                      e.bank?.accountMasked ? `${e.bank.name ? `${e.bank.name} ` : ''}${e.bank.accountMasked}` : h('span', { class: 'muted' }, 'Not added'),
                  },
                ]
              : []),
            {
              title: 'Actions',
              render: (e) =>
                actionGroup(
                  can('hr.attendance.view') ? action('Dashboard', () => openEmployeeDashboard(ctx, e)) : null,
                  rowActions({
                    view: () => viewEmployee(e),
                    edit: can('hr.employee.manage')
                      ? async () => {
                          const full = await api('GET', `/hr/employees/${e.id}`);
                          await formDialog({
                            title: `Edit ${e.name}`,
                            fields: await employeeFields(full),
                            submit: (v) => (
                              checkBank(v),
                              api('PATCH', `/hr/employees/${e.id}`, { version: full.version, body: employeeBody(v) }).then(() => toast('Saved'))
                            ),
                          });
                        }
                      : undefined,
                    remove: can('hr.employee.manage') ? () => api('DELETE', `/hr/employees/${e.id}`).then(() => toast('Employee deleted')) : undefined,
                    what: `${e.code} ${e.name} will be removed. Only an employee with no attendance, leave, salary or payslips can be deleted; otherwise use Exit.`,
                    after: load,
                  }),
                  can('hr.employee.manage') && e.status !== 'EXITED'
                    ? h(
                        'span',
                        { class: 'row-actions' },
                        action('Exit', async () => {
                          const ok = await formDialog({
                            title: `Exit ${e.name}`,
                            intro: 'Sets the last working day and switches off the linked login.',
                            fields: [
                              { name: 'lastWorkingDay', label: 'Last working day', type: 'date', required: true, value: localDay() },
                              { name: 'reason', label: 'Reason', type: 'textarea', required: true },
                            ],
                            submit: (v) => post(`/hr/employees/${e.id}/exit`, { lastWorkingDay: v.lastWorkingDay, reason: v.reason }, 'Exit recorded'),
                          });
                          if (ok) load();
                        }),
                      )
                    : null,
                ),
            },
          ],
          rows,
          empty: 'No employees yet.',
          searchPlaceholder: 'Search by name, code or designation',
          filters: [
            {
              key: 'status',
              label: 'Status',
              options: [
                ['ACTIVE', 'Active'],
                ['ON_LEAVE', 'On leave'],
                ['EXITED', 'Exited'],
              ],
              test: (e, v) => e.status === v,
            },
            { key: 'designation', label: 'Designation', options: designations, test: (e, v) => e.designation === v },
            ...(showBank
              ? [
                  {
                    key: 'bank',
                    label: 'Bank details',
                    options: [
                      ['ADDED', 'Added'],
                      ['MISSING', 'Not added'],
                    ],
                    test: (e, v) => (v === 'ADDED' ? !!e.bank?.accountMasked : !e.bank?.accountMasked),
                  },
                ]
              : []),
          ],
        }),
      );
    };
    branch.addEventListener('change', load);
    await load();
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        h('label', {}, 'Branch ', branch),
        can('hr.employee.manage')
          ? asPrimary(
              action('New employee', async () => {
                const ok = await formDialog({
                  title: 'New employee',
                  fields: await employeeFields(),
                  submit: (v) => (checkBank(v), post('/hr/employees', employeeBody(v), 'Employee added')),
                });
                if (ok) load();
              }),
            )
          : null,
      ),
      body,
    );
  };

  // ---- UC-214 attendance -----------------------------------------------------------------------------------------------------------------------------------
  const attendanceTab = async () => {
    // Download CSV works for whatever is on screen (a month or a single day); it stays off while there is nothing to export
    let shown = { rows: [], v: null };
    const csvBtn = h(
      'button',
      { type: 'button', class: 'btn small tool', disabled: true, title: 'No attendance data available to export for the selected period.' },
      'Download CSV',
    );
    csvBtn.addEventListener('click', async () => {
      if (csvBtn.disabled) return;
      csvBtn.disabled = true;
      try {
        const v = shown.v;
        if (v.mode === 'month') {
          const f = await api('GET', `/hr/attendance/register${qs({ period: v.month, format: 'csv' })}`);
          saveText(f.fileName, 'text/csv', f.content);
        } else saveText(`attendance-${v.date}.csv`, 'text/csv', dayCsv(shown.rows));
      } catch (e) {
        toast(e.message, 'err');
      } finally {
        csvBtn.disabled = shown.rows.length === 0;
      }
    });
    const csvState = (rows, v) => {
      shown = { rows, v };
      const none = rows.length === 0;
      csvBtn.disabled = none;
      csvBtn.title = none
        ? `No attendance data available to export for ${v.mode === 'day' ? 'this day' : 'the selected month'}.`
        : v.mode === 'day'
          ? 'Download this day as a CSV file'
          : 'Download this month as a CSV file';
    };
    const mins = (m) => (m === null || m === undefined ? '' : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`);
    const csvCell = (x) => (/[",\n]/.test(String(x ?? '')) ? `"${String(x).replace(/"/g, '""')}"` : String(x ?? ''));
    const dayCsv = (rows) =>
      [
        ['Date', 'Code', 'Employee', 'Check in', 'Check out', 'Worked', 'Status', 'Method', 'Note'],
        ...rows.map((a) => [
          a.date,
          a.employeeCode,
          a.employeeName,
          TIME(a.checkIn),
          TIME(a.checkOut),
          mins(a.workedMinutes),
          plain(a.status),
          plain(a.method),
          a.flag ?? a.correctionReason ?? '',
        ]),
      ]
        .map((l) => l.map(csvCell).join(','))
        .join('\n');
    /** For one day: how many people were present, on leave, absent, off or not marked yet, taken from the month's register. */
    const daySummary = async (date) => {
      const reg = await api('GET', `/hr/attendance/register${qs({ period: date.slice(0, 7) })}`).catch(() => null);
      if (!reg?.rows?.length) return null;
      const n = { P: 0, H: 0, L: 0, A: 0, W: 0, '-': 0 };
      for (const r of reg.rows) if (r.days?.[date] in n) n[r.days[date]] += 1;
      const parts = [
        ['Present', n.P],
        ['Half day', n.H],
        ['On leave', n.L],
        ['Absent', n.A],
        ['Weekly off', n.W],
        ['Not marked', n['-']],
      ].filter(([, c]) => c > 0);
      return parts.length ? h('p', { class: 'muted' }, `Turnout on ${date}: ${parts.map(([l, c]) => `${l} ${c}`).join(' · ')}.`) : null;
    };
    const reg = rangeView(
      async (v) => {
        // the register needs hr.attendance.view; a person with only self-service (check in / out) must not hit a refused call
        if (!can('hr.attendance.view')) return h('p', { class: 'muted' }, 'Use Check in and Check out above. The full attendance register is for managers.');
        const r = await api('GET', `/hr/attendance${qs({ from: v.from, to: v.to })}`);
        const rows = r.items ?? [];
        csvState(rows, v);
        const summary = v.mode === 'day' ? await daySummary(v.date).catch(() => null) : null;
        return h(
          'div',
          {},
          summary,
          table(
            [
              { title: 'Date', render: (a) => a.date },
              { title: 'Employee', render: (a) => a.employeeName ?? '' },
              { title: 'In', render: (a) => TIME(a.checkIn) },
              { title: 'Out', render: (a) => TIME(a.checkOut) },
              ...(v.mode === 'day' ? [{ title: 'Worked', render: (a) => mins(a.workedMinutes) }] : []),
              { title: 'Status', render: (a) => hrst(a.status) },
              { title: 'Method', render: (a) => plain(a.method) },
              ...(v.mode === 'day'
                ? [
                    {
                      title: 'Note',
                      render: (a) => [a.flag ?? a.correctionReason ?? '', a.hasLocation ? 'Location recorded' : ''].filter(Boolean).join(' · '),
                    },
                  ]
                : []),
              {
                title: '',
                render: (a) =>
                  can('hr.attendance.manage')
                    ? action('Correct', async () => {
                        const ok = await formDialog({
                          title: `Correct ${a.employeeName ?? ''} ${a.date}`,
                          intro: 'A correction after payroll was calculated needs the run reopened first.',
                          fields: [
                            {
                              name: 'status',
                              label: 'Status',
                              type: 'select',
                              value: a.status,
                              options: ['PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE'].map((x) => ({ value: x, label: plain(x) })),
                            },
                            { name: 'reason', label: 'Reason', type: 'textarea', required: true },
                          ],
                          submit: (x) =>
                            api('POST', '/hr/attendance/mark', { body: { employeeId: a.employeeId, date: a.date, status: x.status, reason: x.reason } }).then(
                              () => toast('Corrected'),
                            ),
                        });
                        if (ok) reg.reload();
                      })
                    : '',
              },
            ],
            rows,
            v.mode === 'day'
              ? `No attendance recorded on ${v.date}. Nobody checked in and nothing was marked by hand for this day, so there is nothing to download.`
              : 'No attendance recorded this month. There is nothing to download for this month yet.',
            { tools: false },
          ),
        );
      },
      {
        extra: [
          can('hr.attendance.self')
            ? action('Check in', async () => {
                await api('POST', '/hr/attendance/check-in', { body: {} });
                toast('Checked in');
                reg.reload();
              })
            : null,
          can('hr.attendance.self')
            ? action('Check out', async () => {
                await api('POST', '/hr/attendance/check-out', { body: {} });
                toast('Checked out');
                reg.reload();
              })
            : null,
          can('hr.attendance.manage') || can('hr.attendance.view') ? csvBtn : null,
        ],
      },
    );
    return h('div', {}, h('p', { class: 'muted' }, 'Location is not captured unless you agree to it when you check in.'), reg.el);
  };

  // ---- UC-215 leave ----------------------------------------------------------------------------------------------------------------------------------------
  const leaveTab = async (show) => {
    const types = await api('GET', '/hr/leave-types');
    const opts = (types.items ?? []).map((t) => ({ value: t.id, label: t.name }));
    const newLeaveType = () =>
      formDialog({
        title: 'New leave type',
        fields: [
          { name: 'code', label: 'Code', required: true },
          { name: 'name', label: 'Name', required: true },
          { name: 'yearlyQuota', label: 'Days per year', type: 'number', required: true },
          { name: 'paid', label: 'Paid leave', type: 'checkbox', value: true },
          { name: 'carryForward', label: 'Carry forward unused days', type: 'checkbox' },
        ],
        submit: (v) =>
          post('/hr/leave-types', { code: v.code, name: v.name, yearlyQuota: String(v.yearlyQuota), paid: v.paid, carryForward: v.carryForward }, 'Saved'),
      }).then((x) => x && show());
    // with no leave type there is nothing to pick: say so and, for someone who may, offer to create one instead of opening a form that cannot be sent
    const noTypes = async () => {
      if (opts.length) return true;
      if (can('hr.leave.approve')) {
        if (await confirmDialog('No leave types yet', 'A leave request needs a leave type (Casual, Sick...). Create the first one now?', 'New leave type'))
          await newLeaveType();
      } else toast('No leave types are set up yet. Ask your manager to add one before applying for leave.', 'err');
      return false;
    };
    const requests = await listTab(
      {
        path: '/hr/leaves',
        cols: [
          { title: 'Employee', render: (l) => l.employeeName ?? '' },
          { title: 'Type', render: (l) => l.leaveType ?? l.typeName ?? '' },
          { title: 'From', render: (l) => l.fromDate },
          { title: 'To', render: (l) => l.toDate },
          { title: 'Days', render: (l) => l.days },
          { title: 'Status', render: (l) => hrst(l.status) },
        ],
        create:
          can('hr.leave.self') || can('hr.leave.approve')
            ? {
                label: 'Apply for leave',
                guard: noTypes,
                form: {
                  title: 'Apply for leave',
                  fields: [
                    ...(can('hr.leave.approve')
                      ? [
                          {
                            name: 'employeeId',
                            label: 'Employee (empty = me)',
                            type: 'select',
                            options: [{ value: '', label: 'Me' }, ...(await employeeOptions())],
                          },
                        ]
                      : []),
                    { name: 'leaveTypeId', label: 'Leave type', type: 'select', required: true, options: opts },
                    { name: 'fromDate', label: 'From', type: 'date', required: true },
                    { name: 'toDate', label: 'To', type: 'date', required: true },
                    { name: 'reason', label: 'Reason', type: 'textarea' },
                  ],
                  submit: (v) =>
                    post(
                      '/hr/leaves',
                      {
                        employeeId: emptyToNull(v.employeeId),
                        leaveTypeId: v.leaveTypeId,
                        fromDate: v.fromDate,
                        toDate: v.toDate,
                        reason: textOrNull(v.reason),
                      },
                      'Request sent',
                    ),
                },
              }
            : undefined,
        rowActions: [
          {
            label: 'Approve',
            show: (l) => can('hr.leave.approve') && l.status === 'SUBMITTED',
            run: (l, s) => post(`/hr/leaves/${l.id}/approve`, {}, 'Approved').then(s),
          },
          {
            label: 'Reject',
            show: (l) => can('hr.leave.approve') && l.status === 'SUBMITTED',
            run: (l, s) => ask('Reject leave', 'Reason', (v) => post(`/hr/leaves/${l.id}/reject`, { reason: v.reason }, 'Rejected')).then((x) => x && s()),
          },
          {
            label: 'Cancel',
            show: (l) => ['SUBMITTED', 'APPROVED'].includes(l.status),
            run: (l, s) => post(`/hr/leaves/${l.id}/cancel`, {}, 'Cancelled').then(s),
          },
        ],
      },
      show,
    );
    const typeTable = table(
      [
        { title: 'Leave type', render: (t) => t.name },
        { title: 'Yearly quota', render: (t) => t.yearlyQuota },
        { title: 'Paid', render: (t) => (t.paid ? 'yes' : 'no') },
      ],
      types.items ?? [],
      'No leave types yet.',
      { tools: false },
    );
    // weekly-off days are not leave days; reading the setting needs the employee permission, so without it the chart simply counts every calendar day
    const weeklyOff = can('hr.employee.manage')
      ? await api('GET', '/hr/settings')
          .then((x) => x.weeklyOff ?? [])
          .catch(() => [])
      : [];
    // the graph under the Leave types table follows the period chosen on the chart above; the quota is the type's yearly figure
    const typeGraph = h('div');
    const chart = leaveChart({
      types: types.items ?? [],
      weeklyOff,
      onData: (series, period) => put(typeGraph, leaveTypeGraph(types.items ?? [], series, period)),
    });
    return h(
      'div',
      {},
      chart.el,
      requests,
      h('h3', {}, 'Leave types'),
      can('hr.leave.approve') ? h('div', { class: 'toolbar' }, action('New leave type', newLeaveType)) : null,
      typeTable,
      typeGraph,
    );
  };

  /** Yearly quota against days taken and applied for, one group of bars for every leave type. series: null while loading, { error } when it failed. */
  const leaveTypeGraph = (types, series, period) => {
    if (!types.length)
      return emptyState('activity', 'No leave types yet', 'There is nothing to draw until a leave type is added.', 'Use New leave type above.');
    if (!series) return h('p', { class: 'muted' }, 'Loading...');
    if (series.error) return h('p', { class: 'form-error' }, series.error);
    const rows = leaveByType(types, series.rows);
    const none = rows.every((r) => !r.taken && !r.applied);
    return h(
      'div',
      {},
      toggleGraph({
        title: `Leave types: quota and use in ${period.title}`,
        help: `Days. The quota is for a whole year; taken and applied for are the days of ${period.title}, chosen on the chart above.`,
        series: [
          { key: 'quota', label: 'Yearly quota' },
          { key: 'taken', label: 'Leave taken' },
          { key: 'applied', label: 'Leave applied for' },
        ],
        rows: rows.map((r) => ({
          label: r.name,
          values: r,
          lines: [`Yearly quota ${r.quota}`, `Paid ${r.paid ? 'yes' : 'no'}`, `Leave taken ${r.taken}`, `Leave applied for ${r.applied}`],
        })),
        format: (v) => String(Math.round(v * 100) / 100),
      }),
      none ? h('p', { class: 'muted' }, `No leave was taken or applied for in ${period.title}; only the quotas have bars.`) : null,
    );
  };

  // ---- UC-216 salary ---------------------------------------------------------------------------------------------------------------------------------------
  const salaryTab = async (show) => {
    const comps = await listTab(
      {
        path: '/hr/salary-components',
        intro: 'Pay heads you define. A deduction such as PF or professional tax is an ordinary component you set up yourself; nothing statutory is built in.',
        cols: [
          { title: 'Code', render: (c) => c.code },
          { title: 'Name', render: (c) => c.name },
          { title: 'Kind', render: (c) => plain(c.kind) },
        ],
        create: can('hr.salary.manage')
          ? {
              label: 'New component',
              form: {
                title: 'New salary component',
                fields: [
                  { name: 'code', label: 'Code', required: true },
                  { name: 'name', label: 'Name', required: true },
                  {
                    name: 'kind',
                    label: 'Kind',
                    type: 'select',
                    value: 'EARNING',
                    options: [
                      { value: 'EARNING', label: 'Earning' },
                      { value: 'DEDUCTION', label: 'Deduction' },
                    ],
                  },
                ],
                submit: (v) => post('/hr/salary-components', { code: v.code, name: v.name, kind: v.kind }, 'Saved'),
              },
            }
          : undefined,
      },
      show,
    );
    const structures = await listTab(
      {
        path: '/hr/salary-structures',
        intro: 'Amounts are fixed or a formula such as basic * 0.4. Formulas are read by a safe parser; they cannot run code.',
        cols: [
          { title: 'Structure', render: (s) => s.name },
          { title: 'Lines', render: (s) => (s.lines ?? []).map((l) => `${l.code}: ${l.value}`).join(', ') },
        ],
        create: can('hr.salary.manage')
          ? {
              label: 'New structure',
              form: {
                title: 'New salary structure',
                intro: 'One line per row: CODE=amount or CODE=formula, for example BASIC=15000 and HRA=BASIC*0.4.',
                fields: [
                  { name: 'name', label: 'Name', required: true },
                  { name: 'lines', label: 'Lines', type: 'textarea', required: true },
                ],
                submit: (v) =>
                  post(
                    '/hr/salary-structures',
                    {
                      name: v.name,
                      lines: String(v.lines)
                        .split('\n')
                        .map((x) => x.trim())
                        .filter(Boolean)
                        .map((x) => {
                          const [code, ...rest] = x.split('=');
                          const expr = rest.join('=').trim();
                          return { code: code.trim(), calcType: /^\d+(\.\d+)?$/.test(expr) ? 'FIXED' : 'FORMULA', value: expr };
                        }),
                    },
                    'Saved',
                  ),
              },
            }
          : undefined,
        rowActions: can('hr.salary.manage')
          ? [
              {
                label: 'Assign',
                run: async (s, sh) => {
                  const ok = await formDialog({
                    title: `Assign ${s.name}`,
                    intro: 'From the effective date the employee is paid on this structure. Earlier months do not change.',
                    fields: [
                      { name: 'employeeId', label: 'Employee', type: 'select', required: true, options: await employeeOptions() },
                      { name: 'effectiveFrom', label: 'Effective from', type: 'date', required: true, value: localDay() },
                    ],
                    submit: (v) => post(`/hr/employees/${v.employeeId}/salary`, { structureId: s.id, effectiveFrom: v.effectiveFrom }, 'Assigned'),
                  });
                  if (ok) sh();
                },
              },
            ]
          : [],
      },
      show,
    );
    return h('div', {}, comps, h('h3', {}, 'Structures'), structures);
  };

  // ---- UC-221 advances -------------------------------------------------------------------------------------------------------------------------------------
  const advancesTab = async (show) =>
    listTab(
      {
        path: '/hr/advances',
        intro: 'Advances are recovered by payroll in instalments. Recovery never takes pay below the configured floor unless someone approves it.',
        searchPlaceholder: 'Search by employee, date or status',
        headerFollows: true,
        header: (rows) => {
          const t = advanceTotals(rows);
          return kpiGrid([
            { title: 'Advances paid out', value: rupee(t.given) },
            { title: 'Recovered', value: rupee(t.recovered) },
            { title: 'Still to recover', value: rupee(t.balance) },
            { title: 'Waiting for approval', value: String(t.waiting), ...(t.waiting ? { tone: 'warn' } : {}) },
          ]);
        },
        filters: [
          {
            key: 'status',
            label: 'Status',
            options: ['PENDING', 'OPEN', 'RECOVERING', 'CLOSED', 'CANCELLED'].map((v) => [v, plain(v).replace(/^./, (c) => c.toUpperCase())]),
            test: (r, v) => r.status === v,
          },
        ],
        cols: [
          { title: 'Employee', render: (a) => a.employeeName ?? '' },
          { title: 'Given on', render: (a) => a.issuedOn },
          { title: 'Amount', render: (a) => rs(a.amount) },
          { title: 'Instalments', render: (a) => h('span', { class: 'num' }, scheduleText(a.amount, a.installments, a.installmentAmount, rupee)) },
          { title: 'Recovered', render: (a) => rs(a.recovered) },
          { title: 'Balance', render: (a) => rs(a.balance) },
          { title: 'Status', render: (a) => hrst(a.status) },
        ],
        create: can('hr.advance.manage')
          ? {
              label: 'New advance',
              form: {
                title: 'New advance',
                fields: [
                  { name: 'employeeId', label: 'Employee', type: 'select', required: true, options: await employeeOptions() },
                  { name: 'amount', label: 'Amount', type: 'number', required: true },
                  { name: 'installments', label: 'Number of monthly instalments', type: 'number', required: true, value: '3' },
                  { name: 'startPeriod', label: 'Recovery starts in month', type: 'month', required: true, value: thisMonth() },
                  { name: 'issuedOn', label: 'Date', type: 'date', required: true, value: localDay() },
                  { name: 'reason', label: 'Reason', type: 'textarea' },
                ],
                submit: (v) =>
                  post(
                    '/hr/advances',
                    {
                      employeeId: v.employeeId,
                      amount: String(v.amount),
                      installments: Number(v.installments),
                      startPeriod: v.startPeriod,
                      issuedOn: v.issuedOn,
                      reason: textOrNull(v.reason),
                    },
                    'Advance requested',
                  ),
              },
            }
          : undefined,
        rowActions: can('hr.advance.manage')
          ? [
              {
                label: 'Ledger',
                run: async (a) =>
                  modal(
                    `Advance of ${a.employeeName ?? ''}`,
                    h(
                      'p',
                      {},
                      `Plan: ${scheduleText(a.amount, a.installments, a.installmentAmount, rupee)}, from ${a.startPeriod}. Each instalment is rounded up to the paisa and the last one is what is left, so the total is never more than ${rupee(a.amount)}. Payroll may take less in a month to keep pay above the configured floor.`,
                    ),
                    table(
                      [
                        { title: 'Date', render: (e) => e.recoveredOn },
                        { title: 'Kind', render: (e) => plain(e.kind) },
                        { title: 'Amount', render: (e) => rs(e.amount) },
                        { title: 'Note', render: (e) => e.note ?? '' },
                      ],
                      (await api('GET', `/hr/advances/${a.id}`)).recoveries ?? [],
                      'Nothing recovered yet.',
                      { tools: false },
                    ),
                  ),
              },
              {
                label: 'Approve',
                show: (a) => a.status === 'REQUESTED',
                run: (a, s) => post(`/hr/advances/${a.id}/approve`, {}, 'Approved and paid out').then(s),
              },
              {
                label: 'Cancel',
                show: (a) => a.status === 'REQUESTED',
                run: (a, s) => post(`/hr/advances/${a.id}/cancel`, {}, 'Cancelled').then(s),
              },
              {
                label: 'Repay early',
                show: (a) => ['OPEN', 'RECOVERING'].includes(a.status), // only an advance that was paid out can be repaid
                run: async (a, s) => {
                  const ok = await formDialog({
                    title: 'Early repayment',
                    fields: [
                      { name: 'amount', label: 'Amount received', type: 'number', required: true },
                      { name: 'date', label: 'Date', type: 'date', required: true, value: localDay() },
                    ],
                    submit: (v) => post(`/hr/advances/${a.id}/repay`, { amount: String(v.amount), date: v.date }, 'Recorded'),
                  });
                  if (ok) s();
                },
              },
            ]
          : [],
      },
      show,
    );

  /** The visits the same officer recorded on the day of a planned beat. */
  const showVisits = async (b) => {
    const all = (await api('GET', '/hr/field-visits')).items ?? [];
    const mine = all.filter((v) => v.employeeId === b.employeeId && localDay(new Date(v.visitedAt)) === b.planDate);
    modal(
      `Visits on ${b.planDate} by ${b.employeeName ?? ''}`,
      h('p', { class: 'muted' }, `Planned beat: ${b.village || '—'}. ${mine.length} visit${mine.length === 1 ? '' : 's'} recorded that day.`),
      table(
        [
          { title: 'Time', render: (v) => TIME(v.visitedAt) },
          { title: 'Customer / village', render: (v) => v.customerName ?? v.village ?? '—' },
          { title: 'Outcome', render: (v) => plain(v.outcome ?? '—') },
          { title: 'Notes', render: (v) => v.notes || '—' },
        ],
        mine,
        'No visit was recorded for this beat.',
        { tools: false },
      ),
    );
  };

  // ---- UC-220 field visits ---------------------------------------------------------------------------------------------------------------------------------
  const fieldTab = async (show) => {
    const plans = await listTab(
      {
        path: '/hr/beat-plans',
        intro: 'The beat a field officer plans for a day, set against the visits actually recorded.',
        cols: [
          { title: 'Date', render: (b) => b.planDate },
          { title: 'Officer', render: (b) => b.employeeName ?? '' },
          { title: 'Village', render: (b) => b.village || '—' },
          { title: 'Purpose', render: (b) => b.purpose || '—' },
          { title: 'Status', render: (b) => hrst(b.status) },
        ],
        searchPlaceholder: 'Search by date, officer, village or status',
        rowActions: [{ label: 'View visits', run: (b) => showVisits(b) }],
        create:
          can('hr.field.manage') || can('hr.field.self')
            ? {
                label: 'Plan a beat',
                form: {
                  title: 'Plan a beat',
                  fields: [
                    ...(can('hr.field.manage')
                      ? [
                          {
                            name: 'employeeId',
                            label: 'Officer (empty = me)',
                            type: 'select',
                            options: [{ value: '', label: 'Me' }, ...(await employeeOptions())],
                          },
                        ]
                      : []),
                    { name: 'planDate', label: 'Date', type: 'date', required: true, value: localDay() },
                    { name: 'village', label: 'Village', required: true },
                    { name: 'purpose', label: 'Purpose', type: 'textarea' },
                  ],
                  submit: (v) =>
                    post(
                      '/hr/beat-plans',
                      {
                        employeeId: emptyToNull(v.employeeId),
                        planDate: v.planDate,
                        village: v.village,
                        purpose: textOrNull(v.purpose),
                      },
                      'Beat planned',
                    ),
                },
              }
            : undefined,
      },
      show,
    );
    const visits = await listTab(
      {
        path: '/hr/field-visits',
        searchPlaceholder: 'Search by date, officer, village or outcome',
        cols: [
          { title: 'Date', render: (f) => f.visitedAt?.slice(0, 10) },
          { title: 'Officer', render: (f) => f.employeeName ?? '' },
          { title: 'Customer / village', render: (f) => f.customerName ?? f.village ?? '' },
          { title: 'Outcome', render: (f) => f.outcome ?? '' },
          { title: 'Place', render: (f) => (f.lat != null && f.lng != null ? `${Number(f.lat).toFixed(4)}, ${Number(f.lng).toFixed(4)}` : 'not shared') },
        ],
        create:
          can('hr.field.manage') || can('hr.field.self')
            ? {
                label: 'Record a visit',
                form: {
                  title: 'Record a visit',
                  intro: 'Location is optional and is only saved if you agree.',
                  fields: [
                    { name: 'village', label: 'Village', required: true },
                    {
                      name: 'outcome',
                      label: 'Outcome',
                      type: 'select',
                      value: 'COMPLETED',
                      options: ['COMPLETED', 'NOT_AVAILABLE', 'FOLLOW_UP', 'ORDER', 'COMPLAINT'].map((v) => ({ value: v, label: plain(v) })),
                    },
                    { name: 'notes', label: 'Notes', type: 'textarea' },
                    { name: 'shareLocation', label: 'Save my location with this visit', type: 'checkbox' },
                  ],
                  submit: async (v) => {
                    let geo = {};
                    let noFix = false;
                    if (v.shareLocation) {
                      const p = navigator.geolocation
                        ? await new Promise((res) => navigator.geolocation.getCurrentPosition(res, () => res(null), { timeout: 8000 }))
                        : null;
                      if (p) geo = { lat: String(p.coords.latitude), lng: String(p.coords.longitude), locationConsent: true };
                      else noFix = true;
                    }
                    const r = await post('/hr/field-visits', { village: v.village, outcome: v.outcome, notes: textOrNull(v.notes), ...geo }, 'Visit recorded');
                    // say plainly what happened to the location instead of silently dropping it
                    if (noFix) toast('The visit is saved. Your location could not be read (allow location access in the browser to save it next time).');
                    else if (r?.locationIgnored)
                      toast('The visit is saved, but the location was not stored because location capture is switched off for your franchise.');
                    return r;
                  },
                },
              }
            : undefined,
      },
      show,
    );
    return h('div', {}, plans, h('h3', {}, 'Visits'), visits);
  };

  // ---- UC-222 performance ----------------------------------------------------------------------------------------------------------------------------------
  const performanceTab = async () =>
    rangeView(async (v) => {
      const r = await api('GET', `/hr/performance${qs({ from: v.from, to: v.to })}`);
      const day = v.mode === 'day';
      const rows = r.rows ?? r.items ?? [];
      const who = (p) => [p.code, p.name].filter(Boolean).join(' — ');
      const count = (x) => h('span', { class: 'num' }, String(x ?? 0));
      const visits = (p) => `${p.visitsDone ?? 0} / ${p.visitsPlanned ?? 0}`;
      const period = day ? v.date : new Date(`${v.month}-01T00:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
      const quiet = (p) =>
        !p.salesCount && !Number(p.netSales) && !Number(p.collections) && !Number(p.presentDays) && !Number(p.incentive) && !p.visitsPlanned && !p.visitsDone;
      const details = (p) =>
        modal(
          `${who(p)} — ${period}`,
          facts([
            ['Invoices', String(p.salesCount ?? 0)],
            ['Net sales (invoices less returns)', rupee(p.netSales)],
            ['Returns taken off', rupee(p.returns)],
            ['Collections received', rupee(p.collections)],
            ['Days present (a half day counts 0.5)', String(p.presentDays ?? 0)],
            ['Days absent', String(p.absentDays ?? 0)],
            ['Days on leave', String(p.leaveDays ?? 0)],
            ['Approved incentive', rupee(p.incentive)],
            ['Visits done / planned', visits(p)],
          ]),
          h(
            'p',
            { class: 'muted' },
            'Invoices and receipts count for the person whose login is linked to the employee record. Beats give planned and done visits; attendance gives the days.',
          ),
        );
      const sum = (k) => rows.reduce((t, p) => t + Number(p[k] ?? 0), 0);
      const graphRows = rows.map((p) => ({
        label: who(p),
        values: p,
        lines: [
          period,
          `Net sales ${rupee(p.netSales)}`,
          `Collections ${rupee(p.collections)}`,
          `Incentive ${rupee(p.incentive)}`,
          `Invoices ${p.salesCount ?? 0}`,
          `Days present ${p.presentDays ?? 0}`,
          `Visits ${visits(p)}`,
        ],
      }));
      return h(
        'div',
        {},
        h('p', { class: 'muted' }, `${day ? 'Day-wise' : 'Month-wise'}: ${period}`),
        kpiGrid([
          { title: 'Invoices', value: String(sum('salesCount')) },
          { title: 'Net sales', value: rupee(sum('netSales')) },
          { title: 'Collections', value: rupee(sum('collections')) },
          { title: 'Incentive', value: rupee(sum('incentive')) },
          { title: 'Visits done / planned', value: `${sum('visitsDone')} / ${sum('visitsPlanned')}` },
        ]),
        table(
          [
            { title: 'Employee', render: (p) => who(p) },
            { title: 'Invoices', render: (p) => count(p.salesCount) },
            { title: 'Net sales', render: (p) => rs(p.netSales) },
            { title: 'Collections', render: (p) => rs(p.collections) },
            // for one day "days present" is that day's presence (1, 0.5 or 0), so the column says Present / Half day / Absent / Leave
            { title: day ? 'Attendance' : 'Days present', render: (p) => (day ? dayPresence(p) : count(p.presentDays)) },
            { title: 'Incentive', render: (p) => rs(p.incentive) },
            { title: 'Visits (done / planned)', render: (p) => h('span', { class: 'num' }, visits(p)) },
            { title: '', heading: 'Details', render: (p) => action('Details', () => details(p)) },
          ],
          rows,
          day ? `No staff to show for ${v.date}.` : 'No figures for this month.',
          { tools: false, search: true, searchPlaceholder: 'Search by employee code or name' },
        ),
        rows.some(quiet)
          ? h('p', { class: 'muted' }, 'A row of zeros means nothing was billed, collected, attended or visited by that person in this period.')
          : null,
        rows.length
          ? h(
              'div',
              {},
              toggleGraph({
                title: 'Revenue and incentives (₹)',
                help: `One group for every employee, ${period}.`,
                series: [
                  { key: 'netSales', label: 'Net sales' },
                  { key: 'collections', label: 'Collections' },
                  { key: 'incentive', label: 'Incentive' },
                ],
                rows: graphRows,
                format: rupee,
                empty: ['No money figures', `Nothing was sold, collected or earned in ${period}.`, 'Choose another period.'],
              }),
              toggleGraph({
                title: 'Activity and visits (counts)',
                help: 'Counts are drawn apart from rupees because they cannot share one scale.',
                series: [
                  { key: 'salesCount', label: 'Invoices' },
                  { key: 'presentDays', label: 'Days present' },
                  { key: 'visitsDone', label: 'Visits done' },
                  { key: 'visitsPlanned', label: 'Visits planned' },
                ],
                rows: graphRows,
                format: (n) => String(n),
                empty: ['No activity', `No invoices, attendance or visits in ${period}.`, 'Choose another period.'],
              }),
            )
          : null,
      );
    }).el;
  /** One day's presence from the counts the report gives for that day. */
  const dayPresence = (p) => {
    if (Number(p.presentDays) >= 1) return 'Present';
    if (Number(p.presentDays) > 0) return 'Half day';
    if (Number(p.leaveDays) > 0) return 'On leave';
    if (Number(p.absentDays) > 0) return 'Absent';
    return 'Not marked';
  };

  // this screen gets its own class, so its styles cannot reach other screens
  const scoped = Object.create(ctx);
  scoped.mount = (node) => {
    node.classList.add('hr-screen');
    ctx.mount(node);
  };
  return tabbed(
    scoped,
    'hr',
    'Staff & payroll',
    'Employees, attendance, leave, pay and field work. Pay figures are visible only to people with the salary permission.',
    [
      ['dashboard', 'Dashboard', can('hr.employee.manage') || can('hr.attendance.view'), (show) => hrDashboard(ctx, show)],
      ['employees', 'Employees', can('hr.employee.manage'), employeesTab], // the list itself needs hr.employee.manage on the server
      ['attendance', 'Attendance', can('hr.attendance.self') || can('hr.attendance.view') || can('hr.attendance.manage'), attendanceTab],
      ['leave', 'Leave', can('hr.leave.self') || can('hr.leave.approve'), leaveTab],
      ['salary', 'Salary', can('hr.salary.manage') || can('hr.salary.view'), salaryTab],
      ...payrollTabs(ctx),
      ['advances', 'Advances', can('hr.advance.manage'), advancesTab],
      ['field', 'Field visits', can('hr.field.manage') || can('hr.field.self'), fieldTab],
      ['performance', 'Performance', can('hr.performance.view'), performanceTab],
    ],
  );
}
