// The Dashboard tab of AI & intelligence: the risks still open, proposals waiting for a person's decision and how much of the month's AI allowance is
// used. It only reads; nothing here asks the AI for anything new.
import { api } from '../api.js';
import { h } from '../ui.js';
import { attempt, bars, card, dashboard, failed, nothing, tile, todo } from './dashboard-kit.js';
import { riskModel } from '../setup-models.js';

const RISKS = 500;
const SEVERITY_TONE = { High: 'age-bad2', Medium: 'age-warn', Low: 'age-ok' };

export async function aiDashboard(ctx, show) {
  const can = (p) => ctx.perms.includes(p);
  const [risks, overdue, recs, inbox, quota] = await Promise.all([
    attempt(can('ai.recommendation.view'), () => api('GET', `/ai/risks?limit=${RISKS}`)),
    attempt(can('ai.recommendation.view'), () => api('GET', '/ai/risks-overdue')),
    attempt(can('ai.recommendation.view'), () => api('GET', '/ai/recommendations?status=PRESENTED&limit=200')),
    attempt(true, () => api('GET', '/ai/inbox?unread=true&limit=200')),
    attempt(can('ai.governance.manage'), () => api('GET', '/ai/quota')),
  ]);
  const m = risks?.data ? riskModel(risks.data.items) : null;
  const waiting = recs?.data?.items.length;
  const q = quota?.data;
  const toRisks = () => show('risks');
  const toRecs = () => show('recs');
  const toInbox = () => show('inbox');

  const tiles = [
    risks
      ? tile({
          tone: m?.open ? 'orange' : 'green',
          icon: 'alert',
          label: 'Open risks',
          value: m ? String(m.open) : '—',
          note: m ? `${m.unclaimed} not taken up yet` : 'Could not load',
          open: toRisks,
        })
      : null,
    risks
      ? tile({
          tone: m?.urgent ? 'red' : 'green',
          icon: 'alert-circle',
          label: 'Urgent',
          value: m ? String(m.urgent) : '—',
          note: m ? 'High severity, still open' : 'Could not load',
          open: toRisks,
        })
      : null,
    recs
      ? tile({
          tone: 'blue',
          icon: 'clipboard',
          label: 'Proposals to decide',
          value: waiting === undefined ? '—' : String(waiting),
          note: waiting === undefined ? 'Could not load' : 'A person approves or rejects each one',
          open: toRecs,
        })
      : null,
    quota
      ? tile({
          tone: 'purple',
          icon: 'check-circle',
          label: 'AI used this month',
          value: q ? String(q.used) : '—',
          note: !q ? 'Could not load' : q.effectiveQuota === null ? 'No limit set' : `of ${q.effectiveQuota} units`,
          open: can('ai.governance.manage') ? () => show('settings') : null,
        })
      : null,
  ];

  const work = card(
    'Needs attention',
    null,
    todo([
      { icon: 'message', tone: 'blue', label: 'Unread notices in the inbox', count: inbox.data?.unread, open: toInbox },
      ...(risks ? [{ icon: 'alert', tone: 'orange', label: 'Risks not taken up', count: m?.unclaimed, open: toRisks }] : []),
      ...(overdue ? [{ icon: 'calendar', tone: 'red', label: 'Risks past their due date', count: overdue.data?.items.length, open: toRisks }] : []),
      ...(recs ? [{ icon: 'clipboard', tone: 'purple', label: 'Proposals waiting for a decision', count: waiting, open: toRecs }] : []),
    ]),
  );
  const kind = risks
    ? card(
        'What the risks are about',
        'Open risks',
        !m
          ? failed(risks)
          : bars(
              m.byKind.map((r) => ({ ...r, shown: String(r.total) })),
              { empty: 'No risk is open.', open: toRisks },
            ),
        { open: toRisks },
      )
    : null;
  const severity = m
    ? card(
        'How serious',
        'Open risks',
        bars(
          m.bySeverity.map((r) => ({ ...r, shown: String(r.total), tone: SEVERITY_TONE[r.name] })),
          { empty: 'No risk is open.', open: toRisks },
        ),
      )
    : null;
  const first = m
    ? card(
        'Look at these first',
        'Most severe first',
        m.first.length
          ? h(
              'ul',
              { class: 'pd-todo' },
              m.first.map((r) => h('li', {}, h('button', { type: 'button', onClick: toRisks }, h('span', { class: 'lbl' }, r.title)))),
            )
          : nothing('No risk is open.'),
      )
    : null;

  return dashboard(tiles, [work, kind, severity], [first]);
}
