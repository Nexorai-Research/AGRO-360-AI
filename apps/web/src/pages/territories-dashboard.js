// The Dashboard tab of Villages & territories: how much of the village list is covered by a territory and an officer, where the customers are and
// where the money is still to be collected.
import { api, qs } from '../api.js';
import { attempt, bars, card, dashboard, failed, rs, tile, todo } from './dashboard-kit.js';
import { villageModel } from '../collections-model.js';
import { customerPlaceModel, territoryModel } from '../setup-models.js';

const CUSTOMERS = 500;

export async function territoriesDashboard(ctx, show) {
  const can = (p) => ctx.perms.includes(p);
  const [villages, territories, customers, dues] = await Promise.all([
    api('GET', '/villages?limit=1000'),
    api('GET', '/territories'),
    attempt(true, () => api('GET', `/customers?limit=${CUSTOMERS}`)),
    attempt(can('reports.receivables'), () => api('GET', `/reports/collections/efficiency${qs({ groupBy: 'village', limit: 1000 })}`)),
  ]);
  const m = territoryModel(villages.items, territories.items);
  const places = customers.data ? customerPlaceModel(customers.data.items) : null;
  const capped = customers.data?.items.length === CUSTOMERS;
  const toVillages = () => show('villages');
  const toTerritories = () => show('territories');
  const toCustomers = () => (location.hash = '#/customers');

  const tiles = [
    tile({ tone: 'blue', icon: 'home', label: 'Villages', value: String(m.villages), note: 'Active in the village list', open: toVillages }),
    tile({
      tone: m.unassigned ? 'orange' : 'green',
      icon: 'alert',
      label: 'In no territory',
      value: String(m.unassigned),
      note: 'Villages no officer covers',
      open: toTerritories,
    }),
    tile({
      tone: 'purple',
      icon: 'user',
      label: 'Territories with an officer',
      value: `${m.staffed} / ${m.territories}`,
      note: `${m.withoutOfficer} without an officer`,
      open: toTerritories,
    }),
    tile({
      tone: 'green',
      icon: 'user',
      label: 'Active customers',
      value: places ? `${places.total}${capped ? '+' : ''}` : '—',
      note: !places ? 'Could not load' : capped ? `Counted from the first ${CUSTOMERS}` : `${places.unlinked} with no village from the list`,
      open: toCustomers,
    }),
  ];

  const byVillage = card(
    'Where the customers are',
    'Active customers by village',
    !places
      ? failed(customers)
      : bars(
          places.byVillage.map((r) => ({ ...r, shown: String(r.total) })),
          { empty: 'No customer has a village from the list.', open: toCustomers },
        ),
  );
  const owed = dues?.data ? villageModel(dues.data) : null;
  const duesCard = dues
    ? card(
        'Where money is still to be collected',
        owed?.omitted ? `Top villages · ${owed.omitted} more not shown` : 'Dues already due, by village',
        !owed
          ? failed(dues)
          : bars(
              owed.villages.map((r) => ({ ...r, shown: rs(r.total) })),
              { warm: true, empty: 'Nothing is waiting to be collected.', open: () => (location.hash = '#/collections') },
            ),
      )
    : null;
  const work = card(
    'To set up',
    null,
    todo([
      { icon: 'home', tone: 'orange', label: 'Villages in no territory', count: m.unassigned, open: toTerritories },
      { icon: 'user', tone: 'red', label: 'Territories with no officer', count: m.withoutOfficer, open: toTerritories },
      { icon: 'clipboard', tone: 'blue', label: 'Territories with no village', count: m.empty, open: toTerritories },
      { icon: 'alert-circle', tone: 'purple', label: 'Customers with no village from the list', count: places?.unlinked, open: toCustomers },
    ]),
  );
  const byTerritory = card(
    'Customers by territory',
    null,
    bars(
      m.byCustomers.map((r) => ({
        ...r,
        shown: String(r.total),
        details: [
          ['Customers', String(r.total)],
          ['Villages', String(r.villages)],
        ],
      })),
      { empty: 'No territory has a customer yet: add villages to a territory under Territories & officers.', open: toTerritories }, // says what to do next (AUX-172)
    ),
    { open: toTerritories },
  );
  const byDistrict = card(
    'Villages by district',
    null,
    bars(
      m.byDistrict.map((r) => ({ ...r, shown: String(r.total) })),
      { empty: 'No village yet.', open: toVillages },
    ),
  );

  return dashboard(tiles, [work, byVillage, byTerritory], [duesCard, byDistrict]);
}
