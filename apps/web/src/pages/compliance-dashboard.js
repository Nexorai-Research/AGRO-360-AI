// The first tab of Compliance & tax: the month's GST working, licences that run out, and the cases that are still open. Every figure is for a qualified
// person to review; nothing here is filed with a portal.
import { api } from '../api.js';
import { fmtDate } from '../ui.js';
import { localDay } from './finance-ui.js';
import { attempt, bars, card, dashboard, failed, nothing, rs, tile, todo } from './dashboard-kit.js';
import { gstModel, licenceModel, words } from '../area-models.js';

export async function complianceDashboard(ctx, show) {
  const can = (p) => ctx.perms.includes(p);
  const month = localDay().slice(0, 7);
  const [gstr, licences, alerts, renewals, recalls, cases, incidents, quarantine, samples] = await Promise.all([
    attempt(can('compliance.gst.view'), () => api('GET', `/gst/gstr3b?period=${month}`)),
    attempt(can('org.config.view'), () => api('GET', '/licences')),
    attempt(can('compliance.vault.view'), () => api('GET', '/compliance/alerts?open=true')),
    attempt(can('compliance.vault.view'), () => api('GET', '/compliance/renewal-tasks?status=OPEN')),
    attempt(can('compliance.recall.manage'), () => api('GET', '/compliance/recalls')),
    attempt(can('compliance.case.manage'), () => api('GET', '/compliance/cases')),
    attempt(can('compliance.incident.view'), () => api('GET', '/compliance/incidents')),
    attempt(can('compliance.quarantine.manage'), () => api('GET', '/compliance/quarantine?status=QUARANTINED')),
    attempt(can('compliance.sample.manage'), () => api('GET', '/compliance/samples')),
  ]);

  const gst = gstr?.data ? gstModel(gstr.data) : null;
  const lic = licences?.data ? licenceModel(licences.data.items) : null;
  // how many records of a part are not finished; undefined (shown as "?") when it could not be read
  const unfinished = (part) => part?.data?.items.filter((x) => x.status !== 'CLOSED').length;
  const count = (part) => part?.data?.items.length;
  // licences are kept under Settings, which has its own screen
  const toSettings = () => (location.hash = '#/settings');

  const tiles = [
    gstr
      ? tile({
          tone: 'blue',
          icon: 'rupee',
          label: 'GST payable this month',
          value: gst ? rs(gst.payable) : '—',
          note: gst ? `${month} · indicative, not filed` : 'Could not load',
          open: () => show('gstr3b'),
        })
      : null,
    licences
      ? tile({
          tone: lic && lic.expired ? 'red' : 'green',
          icon: 'shield',
          label: 'Licences to renew',
          value: lic ? String(lic.expired + lic.expiring) : '—',
          note: lic ? `${lic.expired} expired · ${lic.expiring} expiring · ${lic.total} on record` : 'Could not load',
          open: toSettings,
        })
      : null,
    alerts
      ? tile({
          tone: 'orange',
          icon: 'alert',
          label: 'Expiry alerts open',
          value: alerts.data ? String(count(alerts)) : '—',
          note: alerts.data ? 'Documents, registrations and licences' : 'Could not load',
          open: () => show('vault'),
        })
      : null,
    recalls
      ? tile({
          tone: 'purple',
          icon: 'restore',
          label: 'Recalls not closed',
          value: recalls.data ? String(unfinished(recalls)) : '—',
          note: recalls.data ? 'Products being called back' : 'Could not load',
          open: () => show('recalls'),
        })
      : null,
  ];

  const gstCard = gstr
    ? card(
        'GST this month',
        'From the GSTR-3B working',
        !gst
          ? failed(gstr)
          : bars(
              [
                ['Taxable sales', gst.taxable],
                ['Exempt sales', gst.exempt],
                ['Tax on sales', gst.liability],
                ['Input credit', gst.credit],
                ['Payable', gst.payable],
              ].map(([name, v]) => ({
                // returns larger than the month's sales make a figure negative; the line says so instead of showing a bare minus (AUX-184)
                name: Number(v) < 0 ? `${name} (returns larger than sales)` : name,
                total: Math.max(0, v),
                shown: rs(v),
              })),
              { empty: 'No sales or credit in this month.', open: () => show('gstr3b') },
            ),
        { open: () => show('gstr3b') },
      )
    : null;

  const licenceCard = licences
    ? card(
        'Licences',
        'The ones that run out first · the bar is the time left',
        !lic
          ? failed(licences)
          : lic.soonest.length
            ? bars(
                lic.soonest.map((l) => ({
                  name: `${words(l.licenceType)} · ${l.number}`,
                  shown: l.daysToExpiry < 0 ? 'Expired' : `${l.daysToExpiry} days`,
                  total: Math.max(1, l.daysToExpiry),
                  tone: l.state === 'EXPIRED' ? 'age-bad2' : l.state === 'EXPIRING' ? 'age-warn2' : 'age-ok',
                  details: [
                    ['Valid to', fmtDate(l.validTo)],
                    ['State', words(l.state)],
                  ],
                })),
                { empty: '', open: toSettings },
              )
            : nothing('No licence is on record.'),
        { open: toSettings },
      )
    : null;

  const items = [
    ...(renewals ? [{ icon: 'calendar', tone: 'orange', label: 'Renewal tasks open', count: count(renewals), open: () => show('vault') }] : []),
    ...(quarantine ? [{ icon: 'ban', tone: 'red', label: 'Stock held in quarantine', count: count(quarantine), open: () => show('quarantine') }] : []),
    ...(cases ? [{ icon: 'clipboard', tone: 'blue', label: 'Product cases not closed', count: unfinished(cases), open: () => show('cases') }] : []),
    ...(incidents
      ? [{ icon: 'alert-circle', tone: 'red', label: 'Safety incidents not closed', count: unfinished(incidents), open: () => show('cases') }]
      : []),
    ...(samples ? [{ icon: 'package', tone: 'purple', label: 'Inspection samples not closed', count: unfinished(samples), open: () => show('samples') }] : []),
  ];
  const work = items.length ? card('Waiting for action', null, todo(items)) : null;

  return dashboard(tiles, [gstCard, licenceCard], [work]);
}
