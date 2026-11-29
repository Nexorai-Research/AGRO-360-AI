// The first tab of Complaints: how many tickets are open, which are late or serious, what they are about and who has waited longest.
import { api } from '../api.js';
import { fmtDate } from '../ui.js';
import { attempt, bars, card, dashboard, failed, tile, todo } from './dashboard-kit.js';
import { complaintModel, words } from '../area-models.js';

const LIMIT = 500;
const SEVERITY_TONE = { Low: 'age-ok', Medium: 'age-warn', High: 'age-warn2', Critical: 'age-bad2' };

/** Whole days since the ticket was raised. */
const waited = (c) => Math.max(0, Math.floor((Date.now() - Date.parse(c.createdAt)) / 86_400_000));

export async function complaintsDashboard(ctx, show) {
  const can = (p) => ctx.perms.includes(p);
  const [list, trends] = await Promise.all([
    api('GET', `/complaints?open=true&limit=${LIMIT}`),
    attempt(can('customer.complaint.resolve'), () => api('GET', '/crm/complaints/trends')),
  ]);
  const m = complaintModel(list.items);
  const capped = list.items.length === LIMIT;
  const t = trends?.data;
  const toBoard = () => show('board');

  const tiles = [
    tile({
      tone: 'blue',
      icon: 'message',
      label: 'Open tickets',
      value: `${m.open}${capped ? '+' : ''}`,
      note: capped ? 'The newest 500 are counted' : 'Not yet resolved',
      open: toBoard,
    }),
    tile({ tone: m.late ? 'red' : 'green', icon: 'alert', label: 'Late', value: String(m.late), note: 'Past the date they were due', open: toBoard }),
    tile({ tone: 'orange', icon: 'alert-circle', label: 'High or critical', value: String(m.serious), note: 'Open and serious', open: toBoard }),
    trends
      ? tile({
          tone: 'purple',
          icon: 'check-circle',
          label: 'Average time to resolve',
          value: t?.avgResolutionHours === null || t?.avgResolutionHours === undefined ? '—' : `${Math.round(t.avgResolutionHours)} h`,
          // the note speaks about the time shown, and adds the rating only when there is one (AUX-169)
          note: !t
            ? 'Could not load'
            : t.avgResolutionHours === null || t.avgResolutionHours === undefined
              ? 'No complaint resolved yet'
              : t.avgRating === null
                ? 'From opened to resolved'
                : `Average rating ${Number(t.avgRating).toFixed(1)}`,
        })
      : null,
  ];

  const category = card(
    'What they are about',
    'Open tickets',
    bars(
      m.byCategory.map((r) => ({ ...r, shown: String(r.total) })),
      { empty: 'No ticket is open.', open: toBoard },
    ),
  );
  const severity = card(
    'How serious',
    'Open tickets',
    bars(
      m.bySeverity.map((r) => ({ ...r, shown: String(r.total), tone: SEVERITY_TONE[r.name] })),
      { empty: 'No ticket is open.', open: toBoard },
    ),
  );
  const work = card(
    'Needs attention',
    null,
    todo([
      { icon: 'user', tone: 'blue', label: 'Tickets nobody holds', count: m.unassigned, open: toBoard },
      { icon: 'alert', tone: 'red', label: 'Late tickets', count: m.late, open: toBoard },
      { icon: 'truck', tone: 'orange', label: 'Passed to the supplier', count: m.withSupplier, open: toBoard },
    ]),
  );
  const waiting = card(
    'Waiting the longest',
    'Late ones first',
    bars(
      m.oldest.map((c) => ({
        name: `${c.ticketNo} · ${c.customerName}`,
        shown: waited(c) === 1 ? '1 day' : `${waited(c)} days`,
        total: Math.max(1, waited(c)),
        note: c.overdue ? `Late · due ${fmtDate(c.slaDueAt)}` : null,
        details: [
          ['Raised', fmtDate(c.createdAt)],
          ['About', words(c.category)],
          ['Severity', words(c.severity)],
          ['Due', fmtDate(c.slaDueAt)],
        ],
      })),
      { warm: true, empty: 'No ticket is open.', open: toBoard },
    ),
    { open: toBoard },
  );
  const failedTrends = trends?.error ? card('Averages', null, failed(trends)) : null;

  return dashboard(tiles, [category, severity, work], [waiting, failedTrends]);
}
