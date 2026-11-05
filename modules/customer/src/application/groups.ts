import { DomainError, uuidv7 } from '#kernel';
import { scopeFilter } from './scope.ts';
import type { ScopeWho } from './scope.ts';
import type { Tx } from '#kernel';
import { parseContact, parseGroup, parseHousehold, parseMembers } from '../domain/crm.ts';
import { assertId, audit, emit, fieldError, nameKeyOf, nextCounter, notFound, staleVersion } from './common.ts';
import { getCustomer } from './customers.ts';

// UC-152 / UC-348 farmer groups, FPOs and cooperatives: members stay individual customers (a member may be in several groups), the leader must be a member, a group can have an account
// customer of its own, and a group can be dissolved or merged into another. UC-336 households: members stay separate customers, with a decision maker and a payer, and contacts (extra phones).

export interface GroupMemberView {
  customerId: string;
  name: string;
  code: string;
  mobile: string | null;
  village: string | null;
  role: string;
  joinedOn: string;
}
export interface GroupView {
  id: string;
  code: string;
  name: string;
  kind: string;
  leaderCustomerId: string | null;
  accountCustomerId: string | null;
  exposureLimit: string | null;
  notes: string | null;
  status: string;
  version: number;
  memberCount: number;
  members: GroupMemberView[];
}
const GCOLS = `id, code, name, kind, leader_customer_id, account_customer_id, exposure_limit, notes, status, version`;
async function gviews(tx: Tx, rows: Record<string, unknown>[], withMembers: boolean): Promise<GroupView[]> {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id as string);
  const ms = await tx.query(
    `SELECT m.group_id, m.customer_id, m.role, to_char(m.joined_on,'YYYY-MM-DD') AS joined_on, c.name, c.code, c.mobile, c.village
       FROM customer.customer_group_member m JOIN customer.customer c ON c.tenant_id = m.tenant_id AND c.id = m.customer_id
      WHERE m.group_id = ANY($1::uuid[]) AND m.left_on IS NULL ORDER BY c.name`,
    [ids],
  );
  return rows.map((r) => {
    const mine = ms.rows.filter((m) => m.group_id === r.id);
    return {
      id: r.id as string,
      code: r.code as string,
      name: r.name as string,
      kind: r.kind as string,
      leaderCustomerId: r.leader_customer_id as string | null,
      accountCustomerId: r.account_customer_id as string | null,
      exposureLimit: r.exposure_limit === null ? null : String(r.exposure_limit),
      notes: r.notes as string | null,
      status: r.status as string,
      version: r.version as number,
      memberCount: mine.length,
      members: withMembers
        ? mine.map((m) => ({
            customerId: m.customer_id as string,
            name: m.name as string,
            code: m.code as string,
            mobile: m.mobile as string | null,
            village: m.village as string | null,
            role: m.role as string,
            joinedOn: m.joined_on as string,
          }))
        : [],
    };
  });
}
export async function listGroups(tx: Tx, f: { q?: string; status?: string; customerId?: string; scope?: ScopeWho } = {}): Promise<GroupView[]> {
  const p: unknown[] = [];
  const w: string[] = [];
  if (f.q?.trim()) {
    p.push(`%${f.q.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    w.push(`(name ILIKE $${p.length} OR code ILIKE $${p.length})`);
  }
  if (f.status) {
    p.push(f.status);
    w.push(`status = $${p.length}`);
  }
  if (f.customerId) {
    p.push(f.customerId);
    w.push(`id IN (SELECT group_id FROM customer.customer_group_member WHERE customer_id::text = $${p.length} AND left_on IS NULL)`);
  }
  // UC-158: a scoped user sees the groups that have at least one member in scope
  if (f.scope)
    w.push(`id IN (SELECT m.group_id FROM customer.customer_group_member m WHERE m.left_on IS NULL AND ${scopeFilter(f.scope, p, 'm.customer_id')})`);
  const r = await tx.query(`SELECT ${GCOLS} FROM customer.customer_group ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY lower(name)`, p);
  return gviews(tx, r.rows, false);
}
export async function getGroup(tx: Tx, id: string): Promise<GroupView> {
  assertId(id, 'group');
  const r = await tx.query(`SELECT ${GCOLS} FROM customer.customer_group WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('group');
  return (await gviews(tx, r.rows, true))[0]!;
}
async function assertCustomers(tx: Tx, ids: string[], field: string): Promise<void> {
  if (!ids.length) return;
  const r = await tx.query<{ id: string; status: string }>(`SELECT id, status FROM customer.customer WHERE id = ANY($1::uuid[])`, [ids]);
  const m = new Map(r.rows.map((x) => [x.id, x.status]));
  for (const [i, id] of ids.entries()) {
    if (!m.has(id)) throw fieldError(`${field}[${i}]`, 'is not a customer of this franchise');
    if (m.get(id) !== 'ACTIVE') throw fieldError(`${field}[${i}]`, 'the customer is not active');
  }
}
async function addMembers(tx: Tx, groupId: string, add: { customerId: string; role: string }[]): Promise<void> {
  for (const m of add)
    await tx.query(
      `INSERT INTO customer.customer_group_member (tenant_id, group_id, customer_id, role) VALUES (shared.current_tenant(), $1,$2,$3)
       ON CONFLICT (tenant_id, group_id, customer_id) DO UPDATE SET left_on = NULL, role = EXCLUDED.role, joined_on = CASE WHEN customer.customer_group_member.left_on IS NULL THEN customer.customer_group_member.joined_on ELSE current_date END`,
      [groupId, m.customerId, m.role],
    );
}
export async function createGroup(tx: Tx, body: unknown): Promise<GroupView> {
  const i = parseGroup(body, 'create');
  const members = i.memberIds ?? [];
  await assertCustomers(tx, members, 'memberIds');
  await assertCustomers(tx, i.accountCustomerId ? [i.accountCustomerId] : [], 'accountCustomerId');
  // UC-152: the leader must be a member (the leader is added when not listed)
  const all = new Set(members);
  if (i.leaderCustomerId) {
    await assertCustomers(tx, [i.leaderCustomerId], 'leaderCustomerId');
    all.add(i.leaderCustomerId);
  }
  if ((await tx.query(`SELECT 1 FROM customer.customer_group WHERE name_key = $1 AND status = 'ACTIVE'`, [nameKeyOf(i.name!)])).rowCount)
    throw fieldError('name', 'a group with this name exists', 'DUPLICATE');
  const id = uuidv7();
  const code = `GRP-${String(await nextCounter(tx, 'GROUP')).padStart(4, '0')}`;
  await tx.query(
    `INSERT INTO customer.customer_group (tenant_id, id, code, name, name_key, kind, leader_customer_id, account_customer_id, exposure_limit, notes, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      id,
      code,
      i.name,
      nameKeyOf(i.name!),
      i.kind,
      i.leaderCustomerId ?? null,
      i.accountCustomerId ?? null,
      i.exposureLimit ?? null,
      i.notes ?? null,
      tx.ctx.actorId,
    ],
  );
  await addMembers(
    tx,
    id,
    [...all].map((c) => ({ customerId: c, role: c === i.leaderCustomerId ? 'LEADER' : 'MEMBER' })),
  );
  await audit(tx, 'customer.group.create', 'customer.group', id, { code, members: all.size });
  await emit(tx, 'CustomerGroup', id, 'CustomerGroupCreated', { groupId: id, code });
  return getGroup(tx, id);
}
export async function updateGroup(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<GroupView> {
  assertId(id, 'group');
  const i = parseGroup(body, 'update');
  const cur = (await tx.query(`SELECT ${GCOLS} FROM customer.customer_group WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('group');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (cur.status !== 'ACTIVE') throw new DomainError('INVALID_TRANSITION', 'a dissolved group cannot be edited');
  if (
    i.name &&
    (await tx.query(`SELECT 1 FROM customer.customer_group WHERE name_key = $1 AND status = 'ACTIVE' AND id <> $2`, [nameKeyOf(i.name), id])).rowCount
  )
    throw fieldError('name', 'a group with this name exists', 'DUPLICATE');
  const leader = i.leaderCustomerId !== undefined ? i.leaderCustomerId : cur.leader_customer_id;
  if (leader) {
    await assertCustomers(tx, [leader], 'leaderCustomerId');
    await addMembers(tx, id, [{ customerId: leader, role: 'LEADER' }]);
    await tx.query(`UPDATE customer.customer_group_member SET role = 'MEMBER' WHERE group_id = $1 AND role = 'LEADER' AND customer_id <> $2`, [id, leader]);
  }
  if (i.accountCustomerId) await assertCustomers(tx, [i.accountCustomerId], 'accountCustomerId');
  await tx.query(
    `UPDATE customer.customer_group SET name = $2, name_key = $3, kind = $4, leader_customer_id = $5, account_customer_id = $6, exposure_limit = $7, notes = $8, version = version + 1, updated_at = now() WHERE id = $1`,
    [
      id,
      i.name ?? cur.name,
      nameKeyOf(i.name ?? cur.name),
      i.kind ?? cur.kind,
      leader,
      i.accountCustomerId !== undefined ? i.accountCustomerId : cur.account_customer_id,
      i.exposureLimit !== undefined ? i.exposureLimit : cur.exposure_limit,
      i.notes !== undefined ? i.notes : cur.notes,
    ],
  );
  await audit(tx, 'customer.group.update', 'customer.group', id, { fields: Object.keys(i) });
  return getGroup(tx, id);
}
export async function changeGroupMembers(tx: Tx, id: string, body: unknown): Promise<GroupView> {
  assertId(id, 'group');
  const m = parseMembers(body);
  const g = await getGroup(tx, id);
  if (g.status !== 'ACTIVE') throw new DomainError('INVALID_TRANSITION', 'a dissolved group cannot change members');
  await assertCustomers(
    tx,
    m.add.map((x) => x.customerId),
    'add',
  );
  if (g.leaderCustomerId && m.remove.includes(g.leaderCustomerId)) throw fieldError('remove', 'the leader is a member; change the leader first');
  await addMembers(tx, id, m.add);
  for (const c of m.remove)
    await tx.query(`UPDATE customer.customer_group_member SET left_on = current_date WHERE group_id = $1 AND customer_id = $2 AND left_on IS NULL`, [id, c]);
  await audit(tx, 'customer.group.members', 'customer.group', id, { added: m.add.length, removed: m.remove.length });
  return getGroup(tx, id);
}
/** UC-348: dissolve a group (members stay customers), or merge it into another (members move; the leader of the target stays). */
export async function dissolveGroup(tx: Tx, id: string, body: unknown): Promise<GroupView> {
  assertId(id, 'group');
  const b = (typeof body === 'object' && body !== null ? body : {}) as Record<string, unknown>;
  const into = typeof b.mergeIntoGroupId === 'string' ? b.mergeIntoGroupId : null;
  const g = await getGroup(tx, id);
  if (g.status !== 'ACTIVE') throw new DomainError('INVALID_TRANSITION', 'the group is already dissolved');
  if (into) {
    if (into === id) throw fieldError('mergeIntoGroupId', 'cannot merge a group into itself');
    const target = await getGroup(tx, into);
    if (target.status !== 'ACTIVE') throw fieldError('mergeIntoGroupId', 'the target group is dissolved');
    // every member moves, as an ordinary member; whoever already holds a role in the target keeps it
    for (const m of g.members)
      await tx.query(
        `INSERT INTO customer.customer_group_member (tenant_id, group_id, customer_id, role) VALUES (shared.current_tenant(), $1,$2,'MEMBER')
         ON CONFLICT (tenant_id, group_id, customer_id) DO UPDATE SET left_on = NULL WHERE customer.customer_group_member.left_on IS NOT NULL`,
        [into, m.customerId],
      );
  }
  await tx.query(`UPDATE customer.customer_group_member SET left_on = current_date WHERE group_id = $1 AND left_on IS NULL`, [id]);
  await tx.query(`UPDATE customer.customer_group SET status = 'DISSOLVED', version = version + 1, updated_at = now() WHERE id = $1`, [id]);
  await audit(tx, into ? 'customer.group.merge' : 'customer.group.dissolve', 'customer.group', id, { into });
  return getGroup(tx, id);
}

// ---- households (UC-336) -------------------------------------------------------------------------------------------------------------------------------------------------
export interface HouseholdView {
  id: string;
  name: string;
  decisionMakerCustomerId: string | null;
  payerCustomerId: string | null;
  notes: string | null;
  version: number;
  members: { customerId: string; name: string; code: string; mobile: string | null; relationship: string }[];
}
async function hviews(tx: Tx, rows: Record<string, unknown>[]): Promise<HouseholdView[]> {
  if (!rows.length) return [];
  const ms = await tx.query(
    `SELECT m.household_id, m.customer_id, m.relationship, c.name, c.code, c.mobile FROM customer.household_member m JOIN customer.customer c ON c.tenant_id = m.tenant_id AND c.id = m.customer_id WHERE m.household_id = ANY($1::uuid[]) ORDER BY c.name`,
    [rows.map((r) => r.id as string)],
  );
  return rows.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    decisionMakerCustomerId: r.decision_maker_customer_id as string | null,
    payerCustomerId: r.payer_customer_id as string | null,
    notes: r.notes as string | null,
    version: r.version as number,
    members: ms.rows
      .filter((m) => m.household_id === r.id)
      .map((m) => ({
        customerId: m.customer_id as string,
        name: m.name as string,
        code: m.code as string,
        mobile: m.mobile as string | null,
        relationship: m.relationship as string,
      })),
  }));
}
export async function getHousehold(tx: Tx, id: string): Promise<HouseholdView> {
  assertId(id, 'household');
  const r = await tx.query(`SELECT id, name, decision_maker_customer_id, payer_customer_id, notes, version FROM customer.household WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('household');
  return (await hviews(tx, r.rows))[0]!;
}
export async function householdOf(tx: Tx, customerId: string): Promise<HouseholdView | null> {
  await getCustomer(tx, customerId);
  const r = await tx.query(
    `SELECT h.id, h.name, h.decision_maker_customer_id, h.payer_customer_id, h.notes, h.version FROM customer.household h JOIN customer.household_member m ON m.tenant_id = h.tenant_id AND m.household_id = h.id WHERE m.customer_id = $1`,
    [customerId],
  );
  return r.rows[0] ? (await hviews(tx, r.rows))[0]! : null;
}
async function setHouseholdMembers(
  tx: Tx,
  id: string,
  members: { customerId: string; relationship: string }[],
  dm: string | null,
  payer: string | null,
): Promise<void> {
  await assertCustomers(
    tx,
    members.map((m) => m.customerId),
    'members',
  );
  const ids = new Set(members.map((m) => m.customerId));
  if (dm && !ids.has(dm)) throw fieldError('decisionMakerId', 'the decision maker must be a member of the household');
  if (payer && !ids.has(payer)) throw fieldError('payerId', 'the payer must be a member of the household');
  const taken = await tx.query<{ customer_id: string; name: string }>(
    `SELECT m.customer_id, h.name FROM customer.household_member m JOIN customer.household h ON h.tenant_id = m.tenant_id AND h.id = m.household_id WHERE m.customer_id = ANY($1::uuid[]) AND m.household_id <> $2`,
    [[...ids], id],
  );
  if (taken.rows[0])
    throw new DomainError('CUSTOMER_IN_HOUSEHOLD', `a member already belongs to the household ${taken.rows[0].name}`, {
      errors: [{ field: 'members', message: `a member already belongs to the household ${taken.rows[0].name}` }],
    });
  await tx.query(`DELETE FROM customer.household_member WHERE household_id = $1 AND NOT (customer_id = ANY($2::uuid[]))`, [id, [...ids]]);
  for (const m of members)
    await tx.query(
      `INSERT INTO customer.household_member (tenant_id, household_id, customer_id, relationship) VALUES (shared.current_tenant(), $1,$2,$3) ON CONFLICT (tenant_id, household_id, customer_id) DO UPDATE SET relationship = $3`,
      [id, m.customerId, m.relationship],
    );
}
export async function createHousehold(tx: Tx, body: unknown): Promise<HouseholdView> {
  const i = parseHousehold(body, 'create');
  const id = uuidv7();
  await tx.query(`INSERT INTO customer.household (tenant_id, id, name, notes, created_by) VALUES (shared.current_tenant(), $1,$2,$3,$4)`, [
    id,
    i.name,
    i.notes ?? null,
    tx.ctx.actorId,
  ]);
  await setHouseholdMembers(tx, id, i.members ?? [], i.decisionMakerId ?? null, i.payerId ?? null);
  await tx.query(`UPDATE customer.household SET decision_maker_customer_id = $2, payer_customer_id = $3 WHERE id = $1`, [
    id,
    i.decisionMakerId ?? null,
    i.payerId ?? null,
  ]);
  await audit(tx, 'customer.household.create', 'customer.household', id, { members: (i.members ?? []).length });
  return getHousehold(tx, id);
}
export async function updateHousehold(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<HouseholdView> {
  assertId(id, 'household');
  const i = parseHousehold(body, 'update');
  const cur = await getHousehold(tx, id);
  await tx.query(`SELECT 1 FROM customer.household WHERE id = $1 FOR UPDATE`, [id]);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const members = i.members ?? cur.members.map((m) => ({ customerId: m.customerId, relationship: m.relationship }));
  const dm = i.decisionMakerId !== undefined ? i.decisionMakerId : cur.decisionMakerCustomerId;
  const payer = i.payerId !== undefined ? i.payerId : cur.payerCustomerId;
  await setHouseholdMembers(tx, id, members as { customerId: string; relationship: string }[], dm, payer);
  await tx.query(
    `UPDATE customer.household SET name = $2, notes = $3, decision_maker_customer_id = $4, payer_customer_id = $5, version = version + 1 WHERE id = $1`,
    [id, i.name ?? cur.name, i.notes !== undefined ? i.notes : cur.notes, dm, payer],
  );
  await audit(tx, 'customer.household.update', 'customer.household', id, { fields: Object.keys(i) });
  return getHousehold(tx, id);
}
export async function removeFromHousehold(tx: Tx, id: string, customerId: string): Promise<HouseholdView> {
  const cur = await getHousehold(tx, id);
  if (cur.decisionMakerCustomerId === customerId || cur.payerCustomerId === customerId)
    throw fieldError('customerId', 'is the decision maker or payer; change that first');
  await tx.query(`DELETE FROM customer.household_member WHERE household_id = $1 AND customer_id = $2`, [id, customerId]);
  await audit(tx, 'customer.household.remove', 'customer.household', id, { customerId });
  return getHousehold(tx, id);
}
/** The ids whose history a household view combines (UC-336: combined history, shown only to people allowed to see purchases). */
export async function householdMemberIds(tx: Tx, id: string): Promise<string[]> {
  return (await getHousehold(tx, id)).members.map((m) => m.customerId);
}

export interface ContactView {
  id: string;
  name: string;
  phone: string;
  relation: string | null;
  isPrimary: boolean;
}
export async function listContacts(tx: Tx, customerId: string): Promise<ContactView[]> {
  await getCustomer(tx, customerId);
  const r = await tx.query(
    `SELECT id, name, phone, relation, is_primary FROM customer.contact WHERE customer_id = $1 AND status = 'ACTIVE' ORDER BY is_primary DESC, name`,
    [customerId],
  );
  return r.rows.map((x) => ({ id: x.id, name: x.name, phone: x.phone, relation: x.relation, isPrimary: x.is_primary }));
}
export async function addContact(tx: Tx, customerId: string, body: unknown): Promise<ContactView[]> {
  const c = parseContact(body);
  await getCustomer(tx, customerId);
  if ((await tx.query(`SELECT 1 FROM customer.contact WHERE customer_id = $1 AND phone = $2 AND status = 'ACTIVE'`, [customerId, c.phone])).rowCount)
    throw fieldError('phone', 'this number is already linked', 'DUPLICATE');
  if (c.isPrimary) await tx.query(`UPDATE customer.contact SET is_primary = false WHERE customer_id = $1`, [customerId]);
  await tx.query(
    `INSERT INTO customer.contact (tenant_id, id, customer_id, name, phone, relation, is_primary) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6)`,
    [uuidv7(), customerId, c.name, c.phone, c.relation, c.isPrimary],
  );
  await audit(tx, 'customer.contact.add', 'customer.customer', customerId, {});
  return listContacts(tx, customerId);
}
export async function removeContact(tx: Tx, customerId: string, contactId: string): Promise<ContactView[]> {
  assertId(contactId, 'contact');
  const r = await tx.query(`UPDATE customer.contact SET status = 'REMOVED' WHERE id = $1 AND customer_id = $2 AND status = 'ACTIVE' RETURNING id`, [
    contactId,
    customerId,
  ]);
  if (!r.rows[0]) throw notFound('contact');
  await audit(tx, 'customer.contact.remove', 'customer.customer', customerId, {});
  return listContacts(tx, customerId);
}
