// The Dashboard tab of Engagement: how many customers agreed to be contacted, what is coming on the farming calendar and what happened to messages.
import { api } from '../api.js';
import { fmtDate } from '../ui.js';
import { localDay } from './finance-ui.js';
import { attempt, bars, card, dashboard, failed, nothing, tile, todo } from './dashboard-kit.js';
import { consentModel, eventModel, messageModel } from '../setup-models.js';

const MESSAGES = 200;

export async function engagementDashboard(ctx, show) {
  const can = (p) => ctx.perms.includes(p);
  const today = localDay();
  const [tiers, purposes, events, coverage, messages] = await Promise.all([
    api('GET', '/crm/loyalty/tiers'),
    api('GET', '/crm/consent/purposes'),
    api('GET', `/crm/events?from=${today}`),
    attempt(can('privacy.consent.manage'), () => api('GET', '/crm/consent/coverage')),
    attempt(can('crm.greeting.manage'), () => api('GET', `/crm/messages?limit=${MESSAGES}`)),
  ]);
  const consent = consentModel(coverage?.data, purposes.items);
  const calendar = eventModel(events.items, today);
  const sent = messages?.data ? messageModel(messages.data.items) : null;
  const offers = consent.purposes.find((p) => p.code === 'PROMOTIONAL');
  const toLoyalty = () => show('loyalty');
  const toConsent = () => show('consent');
  const toCalendar = () => show('calendar');
  const toMessages = () => show('greetings');

  const tiles = [
    coverage
      ? tile({
          tone: 'blue',
          icon: 'check-circle',
          label: 'Agreed to offers',
          value: coverage.data ? String(offers?.granted ?? 0) : '—',
          note: coverage.data ? `of ${consent.customers} active customers` : 'Could not load',
          open: toConsent,
        })
      : null,
    tile({ tone: 'purple', icon: 'wallet', label: 'Loyalty tiers', value: String(tiers.items.length), note: 'Reward levels for customers', open: toLoyalty }),
    tile({ tone: 'green', icon: 'calendar', label: 'Events coming', value: String(calendar.soon), note: 'In the next 30 days', open: toCalendar }),
    messages
      ? tile({
          tone: 'orange',
          icon: 'message',
          label: 'Messages waiting',
          value: sent ? String(sent.queued) : '—',
          note: !sent ? 'Could not load' : messages.data.providerConfigured ? 'Queued to be sent' : 'No SMS or WhatsApp provider connected',
          open: toMessages,
        })
      : null,
  ];

  const consentCard = coverage
    ? card(
        'Who agreed to what',
        'Customers per purpose, on the channel most agreed to',
        coverage.error
          ? failed(coverage)
          : bars(
              consent.purposes.map((p) => ({
                name: p.name,
                total: p.granted,
                shown: `${p.granted} · ${p.pct}%`,
                details: [
                  ['Agreed', String(p.granted)],
                  ['Channel', p.channel],
                  ['Active customers', String(consent.customers)],
                ],
              })),
              { empty: 'No customer has agreed to anything yet.', open: toConsent },
            ),
        { open: toConsent },
      )
    : null;
  const eventCard = card(
    'Coming up',
    'From the farming calendar',
    calendar.next.length
      ? bars(
          calendar.next.map((e) => ({
            name: e.title,
            total: Math.max(1, e.inDays),
            shown: e.inDays === 0 ? 'Today' : e.inDays === 1 ? '1 day' : `${e.inDays} days`,
            details: [
              ['Starts', fmtDate(e.startDate)],
              ['Type', e.kind],
            ],
          })),
          { empty: '', open: toCalendar },
        )
      : nothing('No event is on the calendar.'),
    { open: toCalendar },
  );
  const messageCard = messages
    ? card(
        'Messages',
        sent && sent.total === MESSAGES ? `The newest ${MESSAGES}` : 'By what happened to them',
        !sent
          ? failed(messages)
          : bars(
              sent.byStatus.map((r) => ({ ...r, shown: String(r.total) })),
              { empty: 'No message yet.', open: toMessages },
            ),
      )
    : null;
  const work = card(
    'Needs attention',
    null,
    todo([
      { icon: 'file', tone: 'red', label: 'Consent purposes with no wording', count: consent.noWording, open: toConsent },
      { icon: 'clipboard', tone: 'orange', label: 'Wordings still marked draft', count: consent.draftWording, open: toConsent },
      ...(messages ? [{ icon: 'alert', tone: 'red', label: 'Messages that failed', count: sent?.failed, open: toMessages }] : []),
    ]),
  );

  return dashboard(tiles, [consentCard, work], [eventCard, messageCard]);
}
