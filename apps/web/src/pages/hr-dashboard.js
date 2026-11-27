// The first tab of Staff & payroll: who is in today, what waits for approval and what the pay has cost. Pay figures only for people who may see them.
import { api, qs } from '../api.js';
import { localDay } from './compliance-ui.js';
import { attempt, bars, card, dashboard, failed, rs, tile, todo } from './dashboard-kit.js';
import { attendanceModel, payrollModel } from '../dashboard-models.js';

/** The people who have a record today, standing in for the employee list. */
const markedStaff = (records) => records.map((r) => ({ id: r.employeeId }));

export async function hrDashboard(ctx, show) {
  const can = (p) => ctx.perms.includes(p);
  const today = localDay();
  const [employees, attendance, leaves, advances, runs] = await Promise.all([
    attempt(can('hr.employee.manage'), () => api('GET', '/hr/employees?limit=500')),
    attempt(can('hr.attendance.view'), () => api('GET', `/hr/attendance${qs({ from: today, to: today })}`)),
    attempt(can('hr.leave.approve'), () => api('GET', '/hr/leaves?status=SUBMITTED')),
    attempt(can('hr.advance.manage'), () => api('GET', '/hr/advances?status=PENDING')),
    attempt(can('hr.payroll.prepare'), () => api('GET', '/hr/payroll-runs')),
  ]);

  const staff = employees?.data ? attendanceModel(employees.data.items, attendance?.data?.items) : null;
  const marked = staff && attendance?.data ? staff : null;
  const pay = runs?.data ? payrollModel(runs.data.items) : null;

  const tiles = [
    employees
      ? tile({
          tone: 'blue',
          icon: 'users',
          label: 'Employees',
          value: staff ? String(staff.active) : '—',
          note: staff ? 'Working now (not exited)' : 'Could not load',
          open: () => show('employees'),
        })
      : null,
    attendance && employees
      ? tile({
          tone: 'green',
          icon: 'check-circle',
          label: 'Present today',
          value: marked ? `${marked.present + marked.halfDay} / ${marked.active}` : '—',
          note: marked ? `${marked.notMarked} not marked yet` : 'Could not load',
          open: () => show('attendance'),
        })
      : null,
    leaves
      ? tile({
          tone: 'orange',
          icon: 'calendar',
          label: 'Leave to approve',
          value: leaves.data ? String(leaves.data.items.length) : '—',
          note: 'Requests waiting',
          open: () => show('leave'),
        })
      : null,
    runs
      ? tile({
          tone: 'purple',
          icon: 'rupee',
          label: 'Latest payroll (net)',
          value: pay?.latest ? rs(pay.latest.total) : '—',
          note: !pay ? 'Could not load' : pay.latest ? `Month ${pay.latest.period}` : 'No payroll run yet',
        })
      : null,
  ];

  // a role may see attendance without the employee list (a branch manager): it then gets what has been marked, and no "not marked" count
  const seen = marked ?? (!employees && attendance?.data ? attendanceModel(markedStaff(attendance.data.items), attendance.data.items) : null);
  const today_ = attendance
    ? card(
        "Today's attendance",
        employees ? null : 'Marked so far',
        !seen
          ? failed(attendance.error ? attendance : employees)
          : bars(
              [
                ['Present', seen.present, 'age-ok'],
                ['Half day', seen.halfDay, 'age-info'],
                ['On leave', seen.onLeave, 'age-warn'],
                ['Absent', seen.absent, 'age-bad'],
                ...(employees ? [['Not marked', seen.notMarked, 'age-warn2']] : []),
              ].map(([name, n, tone]) => ({ name, tone, total: n, shown: String(n) })),
              { empty: 'No attendance marked today.', open: () => show('attendance') },
            ),
        { open: () => show('attendance') },
      )
    : null;

  const items = [
    ...(leaves ? [{ icon: 'calendar', tone: 'orange', label: 'Leave requests to decide', count: leaves.data?.items.length, open: () => show('leave') }] : []),
    ...(advances
      ? [{ icon: 'wallet', tone: 'blue', label: 'Advances waiting for approval', count: advances.data?.items.length, open: () => show('advances') }]
      : []),
  ];
  const work = items.length ? card('Waiting for you', null, todo(items)) : null;

  const branches = employees
    ? card(
        'Staff by branch',
        null,
        !staff
          ? failed(employees)
          : bars(
              staff.byBranch.map((b) => ({ ...b, shown: String(b.total) })),
              { empty: 'No employees yet.', open: () => show('employees') },
            ),
      )
    : null;

  const cost = runs
    ? card(
        'Net pay by month',
        pay ? `${pay.toApprove} run(s) to approve · ${pay.toPay} to pay` : null,
        !pay
          ? failed(runs)
          : bars(
              pay.series.map((p) => ({ name: p.period, total: p.total, shown: rs(p.total) })),
              { empty: 'No payroll has been calculated yet.' },
            ),
      )
    : null;

  return dashboard(tiles, [today_, work], [branches, cost]);
}
