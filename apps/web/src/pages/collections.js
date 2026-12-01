// M09 Credit & Collections screens: the follow-up list for the day, promises to pay, the cheque register, ageing, overdue interest, write-offs, settlement discounts, reminders and
// the franchise's credit settings. Each tab shows only when the signed-in role holds its permission (the API checks again); every number comes from the API.
import { wholeField } from '../customer-rules.js';
import { api, apiText, qs } from '../api.js';
import { action, badge, confirmDialog, downloadBlob, fmtDate, formDialog, h, section, table, toast } from '../ui.js';
import { money } from '../ui.js';
import { tabbed } from './crm-admin.js';
import { collectionsDashboard } from './collections-dashboard.js';

const today = () => new Date().toISOString().slice(0, 10);
const KIND = {
  OPEN: 'warn',
  DONE: 'ok',
  PENDING: 'warn',
  KEPT: 'ok',
  PARTIAL: 'warn',
  BROKEN: 'bad',
  CANCELLED: 'off',
  RECEIVED: 'warn',
  DEPOSITED: 'warn',
  CLEARED: 'ok',
  BOUNCED: 'bad',
  DRAFT: 'warn',
  POSTED: 'ok',
  PROPOSED: 'warn',
  APPROVED: 'ok',
  REJECTED: 'bad',
  QUEUED: 'warn',
  SENT: 'ok',
  SUPPRESSED: 'off',
  FAILED: 'bad',
  INCLUDED: 'ok',
  WAIVED: 'off',
};
const st = (v) => badge(String(v).replace(/_/g, ' '), KIND[v] ?? 'off');
const OUTCOMES = [
  { value: 'PAID', label: 'Paid' },
  { value: 'PROMISE', label: 'Promised to pay' },
  { value: 'NOT_REACHABLE', label: 'Not reachable' },
  { value: 'DISPUTE', label: 'Dispute' },
];

const saveText = async (name, path, type) => downloadBlob(name, new Blob([await apiText(path)], { type }));

export async function collectionsPage(ctx) {
  const can = (p) => ctx.perms.includes(p);
  const customers = async () =>
    (await api('GET', '/customers?status=ACTIVE&limit=500')).items.map((c) => ({ value: c.id, label: `${c.name} - ${c.mobile ?? ''}` }));
  const people = async () => {
    try {
      return (await api('GET', '/users')).items.map((u) => ({ value: u.id, label: u.fullName ?? u.username }));
    } catch {
      return []; // the manager may not hold the user-management right: the list is then just "branch manager list"
    }
  };

  // ---- UC-169 follow-up tasks ----------------------------------------------------------------------------------------------------------------------
  const tasksTab = async (show) => {
    const all = can('credit.followup.assign');
    const r = await api('GET', `/credit/tasks${qs({ status: 'OPEN' })}`);
    const outcome = async (t) =>
      formDialog({
        title: `Outcome: ${t.customerName}`,
        intro: `${money(t.overdueAmount)} overdue, oldest ${t.oldestDays} days.`,
        fields: [
          { name: 'outcome', label: 'What happened', type: 'select', required: true, options: OUTCOMES },
          { name: 'note', label: 'Note', type: 'textarea', hint: 'Required for a dispute' },
          { name: 'promiseAmount', label: 'Promised amount (for a promise)', ...wholeField('Amount') },
          { name: 'promiseDate', label: 'Promised date (for a promise)', type: 'date' },
        ],
        submit: (x) =>
          api('POST', `/credit/tasks/${t.id}/outcome`, {
            body: {
              outcome: x.outcome,
              ...(x.note ? { note: x.note } : {}),
              ...(x.outcome === 'PROMISE' ? { promiseAmount: x.promiseAmount, promiseDate: x.promiseDate } : {}),
            },
          }),
      });
    const assign = async (t) => {
      const ppl = await people();
      return formDialog({
        title: `Assign: ${t.customerName}`,
        fields: [
          {
            name: 'assignedTo',
            label: 'Field officer',
            type: 'select',
            options: [{ value: '', label: 'Branch manager list' }, ...ppl],
            value: t.assignedTo ?? '',
          },
        ],
        submit: (x) => api('POST', `/credit/tasks/${t.id}/assign`, { body: { assignedTo: x.assignedTo || null } }),
      });
    };
    return h(
      'div',
      {},
      all
        ? action(
            'Refresh the list',
            async () => {
              const g = await api('POST', '/credit/tasks/generate', { body: {} });
              toast(`${g.created} new, ${g.updated} refreshed, ${g.closed} closed (paid).`);
            },
            { cls: 'btn primary', after: show },
          )
        : null,
      table(
        [
          { title: 'Customer', render: (x) => x.customerName },
          { title: 'Village', render: (x) => x.village ?? '' },
          { title: 'Mobile', render: (x) => (x.mobile ? h('a', { href: `tel:${x.mobile}` }, x.mobile) : '') },
          { title: 'Overdue', render: (x) => money(x.overdueAmount) },
          { title: 'Oldest (days)', render: (x) => x.oldestDays },
          { title: 'List', render: (x) => (x.assignedTo ? 'Officer' : 'Branch manager') },
          {
            title: '',
            render: (x) =>
              h(
                'span',
                {},
                action('Record outcome', async () => void (await outcome(x)), { after: show }),
                all ? action('Assign', async () => void (await assign(x)), { after: show }) : null,
              ),
          },
        ],
        r.items,
        'No follow-up tasks in the list. The list is built by the daily pass, so a customer who became overdue today may not be on it yet. Use "Refresh the list" above to rebuild it now.',
      ),
    );
  };

  // ---- UC-170 promises -----------------------------------------------------------------------------------------------------------------------------
  const promisesTab = async (show) => {
    const r = await api('GET', '/credit/promises?limit=200');
    const add = async () => {
      const cs = await customers();
      await formDialog({
        title: 'Record a promise to pay',
        fields: [
          { name: 'customerId', label: 'Customer', type: 'select', required: true, options: cs },
          { name: 'amount', label: 'Amount promised', required: true, ...wholeField('Amount') },
          { name: 'promiseDate', label: 'Promised date', type: 'date', required: true },
          { name: 'note', label: 'Note', type: 'textarea' },
        ],
        submit: (x) =>
          api('POST', `/customers/${x.customerId}/promises`, { body: { amount: x.amount, promiseDate: x.promiseDate, ...(x.note ? { note: x.note } : {}) } }),
      });
    };
    return h(
      'div',
      {},
      action('Record a promise', add, { cls: 'btn primary', after: show }),
      table(
        [
          { title: 'Customer', render: (x) => x.customerName },
          { title: 'Promised', render: (x) => money(x.promisedAmount) },
          { title: 'By', render: (x) => fmtDate(x.promiseDate) },
          { title: 'Received', render: (x) => money(x.receivedAmount) },
          { title: 'Status', render: (x) => st(x.status) },
          {
            title: '',
            render: (x) =>
              x.status === 'PENDING'
                ? action(
                    'Cancel',
                    async () => {
                      if (await confirmDialog('Cancel this promise', 'The customer will no longer be expected to pay on the promised date.', 'Cancel promise'))
                        await api('POST', `/credit/promises/${x.id}/cancel`, { body: {} });
                    },
                    { after: show },
                  )
                : '',
          },
        ],
        r.items,
        'No promises yet.',
      ),
    );
  };

  // ---- UC-171 cheques ------------------------------------------------------------------------------------------------------------------------------
  const chequesTab = async (show) => {
    const r = await api('GET', '/cheques?limit=300');
    const can2 = can('receipt.cheque');
    const dateDialog = (title, path) =>
      formDialog({
        title,
        fields: [{ name: 'date', label: 'Date', type: 'date', value: today() }],
        submit: (x) => api('POST', path, { body: x.date ? { date: x.date } : {} }),
      });
    const bounce = (c) =>
      formDialog({
        title: `Cheque ${c.chequeNo} bounced`,
        intro: 'The receipt is cancelled, the dues are open again and the bounce charge (if any) is added to what the customer owes.',
        fields: [
          { name: 'reason', label: 'Reason from the bank', required: true },
          { name: 'date', label: 'Date', type: 'date', value: today() },
          { name: 'charge', label: 'Bounce charge (blank = franchise default)', type: 'number' },
        ],
        submit: (x) =>
          api('POST', `/cheques/${c.id}/bounce`, {
            body: { reason: x.reason, ...(x.date ? { date: x.date } : {}), ...(x.charge ? { charge: x.charge } : {}) },
          }),
      });
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        action('Refresh', async () => {}, { after: show }),
        h('span', { class: 'muted small' }, `${r.items.length} cheque${r.items.length === 1 ? '' : 's'}`),
      ),
      table(
        [
          { title: 'Cheque no.', render: (x) => x.chequeNo ?? '-' },
          { title: 'Bank', render: (x) => x.bank ?? '-' },
          { title: 'Customer', render: (x) => x.customerName ?? '-' },
          { title: 'Receipt', render: (x) => x.receiptNumber ?? '-' },
          { title: 'Cheque date', render: (x) => h('span', {}, fmtDate(x.chequeDate), x.postDated ? ' ' : '', x.postDated ? badge('post-dated', 'warn') : '') },
          { title: 'Amount', render: (x) => money(x.amount) },
          {
            title: 'Status',
            render: (x) =>
              h(
                'span',
                {},
                st(x.status),
                x.status === 'RECEIVED' && x.readyToDeposit ? ' ' : '',
                x.status === 'RECEIVED' && x.readyToDeposit ? badge('ready to deposit', 'ok') : '',
              ),
          },
          {
            title: 'Deposited / cleared / bounced',
            render: (x) =>
              x.bouncedOn
                ? `Bounced ${fmtDate(x.bouncedOn)}${x.bounceReason ? `: ${x.bounceReason}` : ''}`
                : x.clearedOn
                  ? `Cleared ${fmtDate(x.clearedOn)}`
                  : x.depositedOn
                    ? `Deposited ${fmtDate(x.depositedOn)}`
                    : '-',
          },
          {
            title: '',
            render: (x) =>
              !can2
                ? ''
                : h(
                    'span',
                    {},
                    x.status === 'RECEIVED' ? action('Deposit', () => dateDialog('Deposit the cheque', `/cheques/${x.id}/deposit`), { after: show }) : null,
                    x.status === 'DEPOSITED' ? action('Cleared', () => dateDialog('Cheque cleared', `/cheques/${x.id}/clear`), { after: show }) : null,
                    x.status === 'DEPOSITED' ? action('Bounced', async () => void (await bounce(x)), { after: show }) : null,
                  ),
          },
        ],
        r.items,
        'No cheques yet. A cheque appears here when it is received: use Sales > Receipts & dues > Receive payment with mode CHEQUE. If CHEQUE is not in the Mode list, switch it on first in Settings > Payment modes (it needs a ledger account).',
      ),
    );
  };

  // ---- UC-167 ageing -------------------------------------------------------------------------------------------------------------------------------
  const agingTab = async () => {
    const asOn = h('input', { type: 'date', value: today(), 'aria-label': 'As on' });
    const host = h('div');
    const BUCKETS = ['NOT_DUE', '0-30', '31-60', '61-90', '91-180', '180+'];
    const bucketName = (b) => (b === 'NOT_DUE' ? 'Not due' : `${b} days`);
    const paint = async () => {
      const r = await api('GET', `/reports/receivables/aging${qs({ asOn: asOn.value })}`);
      host.replaceChildren(
        table(
          [
            { title: 'Customer', render: (x) => h('a', { href: `#/customers/${x.customerId}` }, x.customerName) },
            // an empty bucket is a dash, not 0.00, so the amounts that matter stand out (AUX-165)
            ...BUCKETS.map((b) => ({ title: bucketName(b), render: (x) => (Number(x.buckets[b]) ? money(x.buckets[b]) : '—') })),
            { title: 'Total', render: (x) => money(x.total) },
            { title: 'Advance', render: (x) => (Number(x.onAccount) ? money(x.onAccount) : '') },
          ],
          r.rows,
          'Nothing is owed.',
        ),
        // the totals per bucket, under the table (AUX-165)
        h(
          'p',
          { class: 'ageing-totals' },
          ...BUCKETS.filter((b) => Number(r.totals?.[b])).map((b) => h('span', {}, `${bucketName(b)}: ₹${money(r.totals[b])}`)),
          h('strong', {}, `Total ₹${money(Object.values(r.totals).reduce((a, v) => a + Number(v), 0))}`),
        ),
      );
    };
    asOn.addEventListener('change', paint);
    await paint();
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        asOn,
        action('Download CSV', () => saveText(`receivables-aging-${asOn.value}.csv`, `/reports/receivables/aging.csv${qs({ asOn: asOn.value })}`, 'text/csv'), {
          cls: 'btn small tool',
        }),
      ),
      host,
    );
  };

  // ---- UC-163 interest -----------------------------------------------------------------------------------------------------------------------------
  const interestTab = async (show) => {
    const r = await api('GET', '/credit/interest-runs');
    const create = async () => {
      await formDialog({
        title: 'Calculate interest',
        intro: 'Drafts the interest of the period for your review. Nothing reaches a customer account until you post it.',
        fields: [{ name: 'periodTo', label: 'Charge up to', type: 'date', required: true, value: today() }],
        submit: (x) => api('POST', '/credit/interest-runs', { body: { periodTo: x.periodTo } }),
      });
    };
    const open = async (run) => {
      const d = await api('GET', `/credit/interest-runs/${run.id}`);
      const waive = (l) =>
        formDialog({
          title: `Waive interest: ${l.customerName}`,
          fields: [{ name: 'reason', label: 'Reason', required: true }],
          submit: (x) => api('POST', `/credit/interest-runs/${run.id}/lines/${l.id}/waive`, { body: { reason: x.reason } }),
        });
      host.replaceChildren(
        section(
          `${d.number}: ${fmtDate(d.periodFrom)} to ${fmtDate(d.periodTo)} at ${Number(d.ratePa)}% a year`,
          h('p', {}, st(d.status), ` Total ${money(d.total)}`),
          d.status === 'DRAFT'
            ? h(
                'div',
                { class: 'toolbar' },
                action(
                  'Post (approve)',
                  async () => {
                    await api('POST', `/credit/interest-runs/${d.id}/post`, { body: {} });
                    toast('Interest posted as debit notes.');
                  },
                  { cls: 'btn primary', after: show },
                ),
                action(
                  'Cancel the run',
                  async () =>
                    void (await formDialog({
                      title: 'Cancel the run',
                      fields: [{ name: 'reason', label: 'Reason', required: true }],
                      submit: (x) => api('POST', `/credit/interest-runs/${d.id}/cancel`, { body: { reason: x.reason } }),
                    })),
                  { cls: 'btn', after: show },
                ),
              )
            : null,
          table(
            [
              { title: 'Customer', render: (l) => l.customerName },
              { title: 'Interest', render: (l) => money(l.amount) },
              { title: 'Items', render: (l) => l.detail.map((i) => `${i.docNumber ?? 'item'}: ${i.days}d`).join(', ') },
              { title: 'Status', render: (l) => st(l.status) },
              { title: 'Debit note', render: (l) => l.debitNoteNo ?? '' },
              {
                title: '',
                render: (l) =>
                  d.status === 'DRAFT' && l.status === 'INCLUDED' ? action('Waive', async () => void (await waive(l)), { after: () => open(run) }) : '',
              },
            ],
            d.lines,
            'Nothing to charge.',
          ),
        ),
      );
    };
    const host = h('div');
    return h(
      'div',
      {},
      action('Calculate interest', create, { cls: 'btn primary', after: show }),
      table(
        [
          { title: 'Run', render: (x) => x.number },
          { title: 'Period', render: (x) => `${fmtDate(x.periodFrom)} - ${fmtDate(x.periodTo)}` },
          { title: 'Total', render: (x) => money(x.total) },
          { title: 'Status', render: (x) => st(x.status) },
          { title: '', render: (x) => action('Review', () => open(x)) },
        ],
        r.items,
        'No interest runs yet.',
      ),
      host,
    );
  };

  // ---- UC-173 write-offs ---------------------------------------------------------------------------------------------------------------------------
  const writeoffsTab = async (show) => {
    const r = await api('GET', '/credit/write-offs');
    const propose = async () => {
      const cs = await customers();
      await formDialog({
        title: 'Propose a write-off',
        intro: 'Another person must approve it. Say what was tried to collect the money.',
        fields: [
          { name: 'customerId', label: 'Customer', type: 'select', required: true, options: cs },
          { name: 'amount', label: 'Amount to write off', type: 'number', required: true },
          { name: 'reason', label: 'Reason', required: true },
          { name: 'evidence', label: 'Collection attempts and documents', type: 'textarea', required: true },
        ],
        submit: (x) => api('POST', '/credit/write-offs', { body: x }),
      });
    };
    const decide = (w, what) =>
      formDialog({
        title: `${what === 'approve' ? 'Approve' : 'Reject'} ${w.number}`,
        fields: [{ name: 'note', label: 'Note' }],
        submit: (x) => api('POST', `/credit/write-offs/${w.id}/${what}`, { body: x.note ? { note: x.note } : {} }),
      });
    const recover = (w) =>
      formDialog({
        title: `Recovery against ${w.number}`,
        fields: [
          {
            name: 'amount',
            label: 'Amount recovered',
            type: 'number',
            required: true,
            // never more than what is still unrecovered on this write-off
            attrs: { min: '0.01', max: String(Math.max(0, Number(w.amount) - Number(w.recovered ?? 0))) },
            hint: `Up to ${money(Math.max(0, Number(w.amount) - Number(w.recovered ?? 0)))} is still unrecovered`,
          },
          {
            name: 'modeCode',
            label: 'Mode',
            type: 'select',
            required: true,
            options: ['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'CARD'].map((m) => ({ value: m, label: m })),
          },
          { name: 'recoveryDate', label: 'Date', type: 'date', required: true, value: today() },
          { name: 'reference', label: 'Reference' },
        ],
        submit: (x) => api('POST', `/credit/write-offs/${w.id}/recover`, { body: { ...x, reference: x.reference || undefined } }),
      });
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        can('credit.writeoff') ? action('Propose a write-off', propose, { cls: 'btn primary', after: show }) : null,
        action('Download CSV', () => saveText('write-offs.csv', '/credit/write-offs/export.csv', 'text/csv'), { cls: 'btn small tool' }),
      ),
      h('p', { class: 'muted' }, `Approved ${money(r.totals.approved)} - recovered ${money(r.totals.recovered)} - waiting ${money(r.totals.proposed)}`),
      table(
        [
          { title: 'Number', render: (x) => x.number },
          { title: 'Customer', render: (x) => x.customerName },
          { title: 'Amount', render: (x) => money(x.amount) },
          { title: 'Recovered', render: (x) => money(x.recovered) },
          { title: 'Reason', render: (x) => x.reason },
          { title: 'Status', render: (x) => st(x.status) },
          {
            title: '',
            render: (x) =>
              h(
                'span',
                {},
                x.status === 'PROPOSED' && can('credit.writeoff.approve')
                  ? action('Approve', async () => void (await decide(x, 'approve')), { after: show })
                  : null,
                x.status === 'PROPOSED' && can('credit.writeoff.approve')
                  ? action('Reject', async () => void (await decide(x, 'reject')), { after: show })
                  : null,
                x.status === 'APPROVED' && can('credit.writeoff') && Number(x.amount) > Number(x.recovered)
                  ? action('Record recovery', async () => void (await recover(x)), { after: show })
                  : null,
              ),
          },
        ],
        r.items,
        'No write-offs.',
      ),
    );
  };

  // ---- UC-175 settlements --------------------------------------------------------------------------------------------------------------------------
  const settlementsTab = async (show) => {
    const r = await api('GET', '/credit/settlements');
    const propose = async () => {
      const cs = await customers();
      await formDialog({
        title: 'Settle an account for less',
        intro:
          'Record the payment first (Receipts). This closes what is still open on the customer; the difference is the discount. Another person approves it.',
        fields: [
          { name: 'customerId', label: 'Customer', type: 'select', required: true, options: cs },
          { name: 'reason', label: 'Reason', required: true },
        ],
        submit: (x) => api('POST', '/credit/settlements', { body: x }),
      });
    };
    const decide = (s, what) =>
      formDialog({
        title: `${what === 'approve' ? 'Approve' : 'Reject'} ${s.number}`,
        intro: `Discount ${money(s.discount)} for ${s.customerName}.`,
        fields: [{ name: 'note', label: 'Note' }],
        submit: (x) => api('POST', `/credit/settlements/${s.id}/${what}`, { body: x.note ? { note: x.note } : {} }),
      });
    return h(
      'div',
      {},
      can('credit.settlement') ? action('Record a settlement', propose, { cls: 'btn primary', after: show }) : null,
      table(
        [
          { title: 'Number', render: (x) => x.number },
          { title: 'Customer', render: (x) => x.customerName },
          { title: 'Discount', render: (x) => money(x.discount) },
          { title: 'Reason', render: (x) => x.reason },
          { title: 'Status', render: (x) => st(x.status) },
          {
            title: '',
            render: (x) =>
              x.status === 'PENDING' && can('credit.settlement')
                ? h(
                    'span',
                    {},
                    action('Approve', async () => void (await decide(x, 'approve')), { after: show }),
                    action('Reject', async () => void (await decide(x, 'reject')), { after: show }),
                  )
                : '',
          },
        ],
        r.items,
        'No settlements.',
      ),
    );
  };

  // ---- UC-168 reminders ----------------------------------------------------------------------------------------------------------------------------
  const remindersTab = async (show) => {
    const [rules, log] = await Promise.all([api('GET', '/credit/reminder-rules'), api('GET', '/credit/reminders/log?limit=100')]);
    const edit = async (rule) => {
      const all = rules.items.map((r) => ({ ...r }));
      await formDialog({
        title: rule ? `Reminder: ${rule.name}` : 'New reminder',
        intro: 'Use {name}, {amount}, {invoice} and {due_date} in the message. Nothing is sent between 9 PM and 8 AM.',
        fields: [
          { name: 'name', label: 'Name', required: true, value: rule?.name ?? '' },
          { name: 'offsetDays', label: 'Days from the due date (negative = before)', type: 'number', required: true, value: rule?.offsetDays ?? 0 },
          {
            name: 'channel',
            label: 'Channel',
            type: 'select',
            options: [
              { value: 'SMS', label: 'SMS' },
              { value: 'WHATSAPP', label: 'WhatsApp' },
            ],
            value: rule?.channel ?? 'SMS',
          },
          { name: 'bodyEn', label: 'Message (English)', type: 'textarea', required: true, value: rule?.bodyEn ?? '' },
          { name: 'bodyHi', label: 'Message (Hindi)', type: 'textarea', value: rule?.bodyHi ?? '' },
          { name: 'bodyMr', label: 'Message (Marathi)', type: 'textarea', value: rule?.bodyMr ?? '' },
          { name: 'active', label: 'On', type: 'checkbox', value: rule ? rule.active : true },
        ],
        submit: (x) => {
          const next = {
            id: rule?.id ?? null,
            name: x.name,
            offsetDays: Number(x.offsetDays),
            channel: x.channel,
            bodyEn: x.bodyEn,
            bodyHi: x.bodyHi || null,
            bodyMr: x.bodyMr || null,
            active: x.active,
          };
          const list = rule ? all.map((r) => (r.id === rule.id ? next : r)) : [...all, next];
          return api('PUT', '/credit/reminder-rules', { body: { rules: list.map((r) => ({ ...r, id: r.id ?? undefined })) } });
        },
      });
    };
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        action('Add a reminder', () => edit(null), { cls: 'btn primary', after: show }),
        action(
          'Send due reminders now',
          async () => {
            const r = await api('POST', '/credit/reminders/run', { body: {} });
            toast(`${r.queued} queued, ${r.suppressed} held back.`);
          },
          { cls: 'btn', after: show },
        ),
      ),
      table(
        [
          { title: 'Name', render: (x) => x.name },
          {
            title: 'When',
            render: (x) => (x.offsetDays < 0 ? `${-x.offsetDays} days before` : x.offsetDays === 0 ? 'on the due date' : `${x.offsetDays} days after`),
          },
          { title: 'Channel', render: (x) => x.channel },
          { title: 'On', render: (x) => (x.active ? 'Yes' : 'No') },
          { title: '', render: (x) => action('Edit', async () => void (await edit(x)), { after: show }) },
        ],
        rules.items,
        'No reminder rules yet. Add one to remind customers politely before and after the due date.',
      ),
      h('h3', {}, 'Delivery log'),
      table(
        [
          { title: 'Date', render: (x) => fmtDate(x.runDate) },
          { title: 'Customer', render: (x) => x.customerName },
          { title: 'Document', render: (x) => x.docNumber ?? '' },
          { title: 'Rule', render: (x) => x.ruleName },
          { title: 'Reminder', render: (x) => st(x.status) },
          { title: 'Message', render: (x) => (x.message ? st(x.message.status) : '') },
          { title: 'Why not', render: (x) => x.reason ?? x.message?.suppressReason ?? x.message?.error ?? '' },
        ],
        log.items,
        'No reminders sent yet.',
      ),
    );
  };

  // ---- UC-169 efficiency ---------------------------------------------------------------------------------------------------------------------------
  const efficiencyTab = async () => {
    const r = await api('GET', '/credit/tasks/efficiency');
    return h(
      'div',
      {},
      h('p', { class: 'muted' }, `Outcomes of follow-ups closed from ${fmtDate(r.from)} to ${fmtDate(r.to)}.`),
      table(
        [
          { title: 'List', render: (x) => (x.assignedTo ? `Officer ${x.assignedTo.slice(-6)}` : 'Branch manager') },
          { title: 'Open', render: (x) => x.open },
          { title: 'Closed', render: (x) => x.done },
          { title: 'Paid', render: (x) => x.paid },
          { title: 'Promised', render: (x) => x.promise },
          { title: 'Not reachable', render: (x) => x.notReachable },
          { title: 'Dispute', render: (x) => x.dispute },
          { title: 'Resolved %', render: (x) => x.resolutionRate },
        ],
        r.rows,
        'No follow-ups closed in this period.',
      ),
    );
  };

  // ---- settings (interest, automatic hold, bounce, settlement limit) --------------------------------------------------------------------------------
  const settingsTab = async (show) => {
    const s = await api('GET', '/credit/settings');
    const edit = () =>
      formDialog({
        title: 'Credit settings',
        intro: 'Interest and automatic holds stay off until you switch them on. Rates and limits are your own decision.',
        fields: [
          { name: 'interestEnabled', label: 'Charge interest on overdue dues', type: 'checkbox', value: s.interestEnabled },
          { name: 'interestRatePa', label: 'Interest rate (% a year)', type: 'number', value: Number(s.interestRatePa) },
          { name: 'interestGraceDays', label: 'Grace days after the due date', type: 'number', value: s.interestGraceDays },
          { name: 'interestFirst', label: 'Receipts pay interest notes before invoices', type: 'checkbox', value: s.interestFirst },
          { name: 'autoHoldEnabled', label: 'Put overdue customers on credit hold automatically', type: 'checkbox', value: s.autoHoldEnabled },
          { name: 'holdOverdueDays', label: 'Hold when overdue more than (days)', type: 'number', value: s.holdOverdueDays ?? '' },
          {
            name: 'holdOverdueAmount',
            label: 'Hold when the overdue amount is more than',
            type: 'number',
            value: s.holdOverdueAmount ? Number(s.holdOverdueAmount) : '',
          },
          { name: 'holdOnBounce', label: 'Hold a customer whose cheque bounces', type: 'checkbox', value: s.holdOnBounce },
          { name: 'bounceCharge', label: 'Bounce charge', type: 'number', value: Number(s.bounceCharge) },
          {
            name: 'settlementLimit',
            label: 'Settlement discount above this needs the franchise admin',
            type: 'number',
            value: s.settlementLimit ? Number(s.settlementLimit) : '',
          },
        ],
        submit: (x) =>
          api('PUT', '/credit/settings', {
            version: s.version,
            body: {
              interestEnabled: x.interestEnabled,
              interestRatePa: x.interestRatePa || '0',
              interestGraceDays: Number(x.interestGraceDays || 0),
              interestFirst: x.interestFirst,
              autoHoldEnabled: x.autoHoldEnabled,
              holdOverdueDays: x.holdOverdueDays ? Number(x.holdOverdueDays) : null,
              holdOverdueAmount: x.holdOverdueAmount || null,
              holdOnBounce: x.holdOnBounce,
              bounceCharge: x.bounceCharge || '0',
              settlementLimit: x.settlementLimit || null,
            },
          }),
      });
    const yes = (b) => badge(b ? 'On' : 'Off', b ? 'ok' : 'off');
    const withNote = (b, note) => h('span', {}, yes(b), note ? ` ${note}` : '');
    return h(
      'div',
      {},
      h(
        'div',
        { class: 'toolbar' },
        action('Change settings', async () => void (await edit()), { cls: 'btn primary', after: show }),
        action(
          'Update dues and reminders now', // plain words for the daily collections run (AUX-166)
          async () => {
            const r = await api('POST', '/credit/collections/run', { body: {} });
            toast(
              `${r.held} held, ${r.tasks.created} new tasks, ${r.reminders.queued} reminders queued${r.interestDraft ? `, interest ${r.interestDraft} drafted` : ''}.`,
            );
          },
          { cls: 'btn' },
        ),
      ),
      h(
        'div',
        { class: 'table-narrow' },
        table(
          [
            { title: 'Setting', render: (x) => x[0] },
            { title: 'Value', render: (x) => x[1] },
          ],
          [
            [
              'Interest on overdue dues',
              withNote(s.interestEnabled, s.interestEnabled ? `${Number(s.interestRatePa)}% a year, ${s.interestGraceDays} grace days` : ''),
            ],
            ['Interest notes paid first', yes(s.interestFirst)],
            [
              'Automatic credit hold',
              withNote(
                s.autoHoldEnabled,
                s.autoHoldEnabled
                  ? [
                      s.holdOverdueDays ? `overdue more than ${s.holdOverdueDays} days` : '',
                      s.holdOverdueAmount ? `overdue more than ${money(s.holdOverdueAmount)}` : '',
                    ]
                      .filter(Boolean)
                      .join(' or ') || 'no trigger set'
                  : '',
              ),
            ],
            ['Hold on a bounced cheque', yes(s.holdOnBounce)],
            ['Bounce charge', Number(s.bounceCharge) > 0 ? h('strong', {}, money(s.bounceCharge)) : h('span', { class: 'muted' }, `${money(0)} (no charge)`)],
            ['Settlement discount limit', s.settlementLimit ? h('strong', {}, money(s.settlementLimit)) : h('span', { class: 'muted' }, 'No limit')],
          ],
          '',
          { tools: false },
        ),
      ),
    );
  };

  // ---- UC-356 customer credit / debit adjustments ------------------------------------------------------------------------------------------------------
  const CREDIT_ACCOUNTS = [
    { value: '4030', label: '4030 - Discounts and loyalty (contra revenue)' },
    { value: '4040', label: '4040 - Sales adjustments' },
    { value: '5050', label: '5050 - Expense (goodwill)' },
  ];
  const DEBIT_ACCOUNTS = [
    { value: '4900', label: '4900 - Other income' },
    { value: '4910', label: '4910 - Charges recovered' },
  ];
  const adjustmentsTab = async (show) => {
    const r = await api('GET', '/credit/adjustments');
    const rows = Array.isArray(r) ? r : (r.items ?? []);
    const names = new Map((await customers()).map((c) => [c.value, c.label.split(' - ')[0]]));
    const add = async () => {
      const [cs, branches] = await Promise.all([customers(), api('GET', '/branches')]);
      const key = crypto.randomUUID(); // one key per dialog: pressing Save twice, or retrying after a lost answer, never posts twice
      await formDialog({
        title: 'Credit or debit adjustment',
        intro:
          'A credit lowers what the customer owes (oldest dues first). A debit adds a charge. Nothing is edited later: a mistake is corrected by another adjustment. A reason is required and the entry is audited.',
        fields: [
          { name: 'customerId', label: 'Customer', type: 'select', required: true, options: cs },
          {
            name: 'branchId',
            label: 'Branch',
            type: 'select',
            required: true,
            options: branches.items.filter((b) => b.status === 'ACTIVE').map((b) => ({ value: b.id, label: b.name })),
          },
          {
            name: 'kind',
            label: 'Type',
            type: 'select',
            required: true,
            options: [
              { value: 'CREDIT', label: 'Credit - customer owes less' },
              { value: 'DEBIT', label: 'Debit - customer owes more' },
            ],
          },
          { name: 'amount', label: 'Amount', type: 'number', required: true, attrs: { min: '0.01' } },
          {
            name: 'accountCode',
            label: 'Account on the other side',
            type: 'select',
            required: true,
            hint: 'Credit: 4030, 4040 or 5050. Debit: 4900 or 4910.',
            options: [...CREDIT_ACCOUNTS, ...DEBIT_ACCOUNTS],
          },
          { name: 'adjustmentDate', label: 'Date', type: 'date', value: today() },
          { name: 'reason', label: 'Reason', type: 'textarea', required: true, attrs: { minlength: '3', maxlength: '500' } },
        ],
        submitLabel: 'Post adjustment',
        submit: async (x) => {
          const ok = x.kind === 'DEBIT' ? DEBIT_ACCOUNTS : CREDIT_ACCOUNTS;
          if (!ok.some((a) => a.value === x.accountCode)) throw new Error(`For a ${x.kind.toLowerCase()} use account ${ok.map((a) => a.value).join(', ')}.`);
          const res = await api('POST', '/credit/adjustments', {
            headers: { 'Idempotency-Key': key },
            body: {
              customerId: x.customerId,
              branchId: x.branchId,
              kind: x.kind,
              amount: x.amount,
              accountCode: x.accountCode,
              reason: x.reason,
              ...(x.adjustmentDate ? { adjustmentDate: x.adjustmentDate } : {}),
            },
          });
          toast(`Adjustment ${res.number} posted for ${money(res.amount)}.`);
        },
      });
    };
    return h(
      'div',
      {},
      can('credit.adjustment')
        ? h(
            'div',
            { class: 'toolbar' },
            action('New adjustment', async () => void (await add()), { cls: 'btn primary', after: show }),
          )
        : null,
      table(
        [
          { title: 'Number', render: (x) => x.number },
          { title: 'Date', render: (x) => fmtDate(x.adjustmentDate) },
          { title: 'Customer', render: (x) => names.get(x.customerId) ?? x.customerId.slice(0, 8) },
          { title: 'Type', render: (x) => badge(x.kind === 'CREDIT' ? 'Credit' : 'Debit', x.kind === 'CREDIT' ? 'ok' : 'warn') },
          { title: 'Amount', render: (x) => money(x.amount) },
          { title: 'Account', render: (x) => x.accountCode },
          { title: 'Reason', render: (x) => x.reason },
        ],
        rows,
        'No adjustments yet.',
      ),
    );
  };

  return tabbed(ctx, 'collections', 'Collections', 'Overdue dues, promises, cheques, interest, write-offs and reminders.', [
    ['dashboard', 'Dashboard', can('reports.receivables'), (show) => collectionsDashboard(ctx, show)],
    ['tasks', 'Follow-up', can('credit.followup'), tasksTab],
    ['promises', 'Promises', can('credit.promise'), promisesTab],
    ['cheques', 'Cheques', can('customer.ledger.view'), chequesTab],
    ['aging', 'Ageing', can('reports.receivables'), agingTab],
    ['interest', 'Interest', can('credit.interest'), interestTab],
    ['writeoffs', 'Write-offs', can('reports.receivables'), writeoffsTab],
    ['settlements', 'Settlements', can('reports.receivables'), settlementsTab],
    ['adjustments', 'Adjustments', can('reports.receivables'), adjustmentsTab],
    ['reminders', 'Reminders', can('credit.reminders'), remindersTab],
    ['efficiency', 'Efficiency', can('credit.followup.assign'), efficiencyTab],
    ['settings', 'Settings', can('credit.settings.manage'), settingsTab],
  ]);
}
