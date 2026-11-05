import { DomainError, UUID_RE, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { getUser, listRoles } from '#identity';
import { MAX_IMPORT_ROWS, parseCsv, rowsAsObjects } from '../domain/csv.ts';
import { parseAssignees, parseTerritory, parseVillage } from '../domain/agri.ts';
import type { VillageInput } from '../domain/agri.ts';
import { assertId, audit, emit, fieldError, ilike, lock, nameKeyOf, notFound, staleVersion } from './common.ts';

// UC-157 village and territory master, UC-158 field officer assignment. A village is unique per taluka; a village belongs to at most one territory; an assignment is
// history (a reassignment closes the old row and opens a new one); an officer must hold the Field Officer role.

export interface VillageView {
  id: string;
  stateCode: string;
  district: string;
  taluka: string;
  name: string;
  pin: string | null;
  status: string;
  version: number;
  territoryId: string | null;
  territoryName: string | null;
}
const VCOLS = `v.id, v.state_code, v.district, v.taluka, v.name, v.pin, v.status, v.version, tv.territory_id, t.name AS territory_name`;
const VFROM = `customer.village v LEFT JOIN customer.territory_village tv ON tv.tenant_id = v.tenant_id AND tv.village_id = v.id
               LEFT JOIN customer.territory t ON t.tenant_id = tv.tenant_id AND t.id = tv.territory_id`;
const vview = (r: Record<string, unknown>): VillageView => ({
  id: r.id as string,
  stateCode: r.state_code as string,
  district: r.district as string,
  taluka: r.taluka as string,
  name: r.name as string,
  pin: r.pin as string | null,
  status: r.status as string,
  version: r.version as number,
  territoryId: r.territory_id as string | null,
  territoryName: r.territory_name as string | null,
});

export async function listVillages(
  tx: Tx,
  f: { q?: string; stateCode?: string; district?: string; taluka?: string; territoryId?: string; unassigned?: boolean; status?: string; limit?: number } = {},
): Promise<VillageView[]> {
  const p: unknown[] = [];
  const where: string[] = [];
  const add = (sql: string, v: unknown): void => {
    p.push(v);
    where.push(sql.replace('$?', `$${p.length}`));
  };
  if (f.q?.trim()) {
    p.push(ilike(f.q.trim()), f.q.trim());
    where.push(`(v.name ILIKE $${p.length - 1} OR v.taluka ILIKE $${p.length - 1} OR v.district ILIKE $${p.length - 1} OR v.pin = $${p.length})`);
  }
  if (f.stateCode) add('v.state_code = $?', f.stateCode);
  if (f.district) add('lower(v.district) = lower($?)', f.district);
  if (f.taluka) add('lower(v.taluka) = lower($?)', f.taluka);
  if (f.territoryId) {
    assertId(f.territoryId, 'territory');
    add('tv.territory_id = $?::uuid', f.territoryId);
  }
  if (f.unassigned) where.push('tv.village_id IS NULL');
  if (f.status) add('v.status = $?', f.status);
  p.push(Math.min(Math.max(f.limit ?? 200, 1), 1000));
  const r = await tx.query(
    `SELECT ${VCOLS} FROM ${VFROM} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY v.state_code, lower(v.district), lower(v.taluka), lower(v.name) LIMIT $${p.length}`,
    p,
  );
  return r.rows.map(vview);
}
export async function getVillage(tx: Tx, id: string): Promise<VillageView> {
  assertId(id, 'village');
  const r = await tx.query(`SELECT ${VCOLS} FROM ${VFROM} WHERE v.id = $1`, [id]);
  if (!r.rows[0]) throw notFound('village');
  return vview(r.rows[0]);
}
async function villageExists(tx: Tx, v: { stateCode: string; district: string; taluka: string; name: string }, exceptId?: string): Promise<string | null> {
  const r = await tx.query<{ id: string }>(
    `SELECT id FROM customer.village WHERE state_code = $1 AND lower(btrim(district)) = lower(btrim($2)) AND lower(btrim(taluka)) = lower(btrim($3)) AND lower(btrim(name)) = lower(btrim($4))
        AND ($5::uuid IS NULL OR id <> $5)`,
    [v.stateCode, v.district, v.taluka, v.name, exceptId ?? null],
  );
  return r.rows[0]?.id ?? null;
}
export async function createVillage(tx: Tx, body: unknown): Promise<VillageView> {
  const v = parseVillage(body, 'create') as VillageInput;
  await lock(tx, 'village');
  if (await villageExists(tx, v)) throw fieldError('name', 'this village already exists in this taluka', 'DUPLICATE');
  const id = uuidv7();
  await tx.query(`INSERT INTO customer.village (tenant_id, id, state_code, district, taluka, name, pin) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6)`, [
    id,
    v.stateCode,
    v.district,
    v.taluka,
    v.name,
    v.pin ?? null,
  ]);
  await audit(tx, 'customer.village.create', 'customer.village', id, { name: v.name });
  return getVillage(tx, id);
}
export async function updateVillage(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<VillageView> {
  assertId(id, 'village');
  const i = parseVillage(body, 'update');
  await lock(tx, 'village');
  const cur = await getVillage(tx, id);
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  const m = { ...cur, ...i };
  if (await villageExists(tx, m, id)) throw fieldError('name', 'this village already exists in this taluka', 'DUPLICATE');
  await tx.query(
    `UPDATE customer.village SET state_code = $2, district = $3, taluka = $4, name = $5, pin = $6, status = $7, version = version + 1 WHERE id = $1`,
    [id, m.stateCode, m.district, m.taluka, m.name, m.pin, m.status],
  );
  await audit(tx, 'customer.village.update', 'customer.village', id, { fields: Object.keys(i) });
  return getVillage(tx, id);
}

export interface VillageImportResult {
  total: number;
  created: number;
  duplicates: number;
  failed: number;
  errors: { row: number; message: string }[];
}
/** UC-157 alternative: village import from CSV (header: stateCode,district,taluka,name,pin). Row by row; a duplicate is reported, not imported. */
export async function importVillages(tx: Tx, body: unknown): Promise<VillageImportResult> {
  const csv = typeof body === 'object' && body !== null ? (body as Record<string, unknown>).csv : undefined;
  if (typeof csv !== 'string' || !csv.trim()) throw fieldError('csv', 'is required: the CSV text');
  const { objects, missing } = rowsAsObjects(parseCsv(csv), ['stateCode', 'district', 'taluka', 'name', 'pin']);
  const required = missing.filter((c) => c !== 'pin');
  if (required.length) throw fieldError('csv', `the column "${required[0]}" is missing`);
  if (objects.length > MAX_IMPORT_ROWS) throw fieldError('csv', `at most ${MAX_IMPORT_ROWS} rows per file`);
  await lock(tx, 'village');
  const out: VillageImportResult = { total: objects.length, created: 0, duplicates: 0, failed: 0, errors: [] };
  for (const [n, o] of objects.entries()) {
    try {
      const i = parseVillage(
        { stateCode: o.stateCode, district: o.district, taluka: o.taluka, name: o.name, ...(o.pin ? { pin: o.pin } : {}) },
        'create',
      ) as VillageInput;
      if (await villageExists(tx, i)) {
        out.duplicates++;
        continue;
      }
      await tx.query(
        `INSERT INTO customer.village (tenant_id, id, state_code, district, taluka, name, pin) VALUES (shared.current_tenant(), $1,$2,$3,$4,$5,$6)`,
        [uuidv7(), i.stateCode, i.district, i.taluka, i.name, i.pin ?? null],
      );
      out.created++;
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      out.failed++;
      if (out.errors.length < 50) out.errors.push({ row: n + 2, message: e.message.replace(/^[A-Z_]+: /, '') });
    }
  }
  await audit(tx, 'customer.village.import', 'customer.village', undefined, { created: out.created, duplicates: out.duplicates, failed: out.failed });
  return out;
}

// ---- territories -------------------------------------------------------------------------------------------------------------------------------------------
export interface AssigneeView {
  userId: string;
  fullName: string | null;
  assignedFrom: string;
}
export interface TerritoryView {
  id: string;
  name: string;
  status: string;
  version: number;
  villageCount: number;
  customerCount: number;
  villages: { id: string; name: string; taluka: string }[];
  assignees: AssigneeView[];
}
async function territoryView(tx: Tx, r: Record<string, unknown>): Promise<TerritoryView> {
  const id = r.id as string;
  const vs = await tx.query(
    `SELECT v.id, v.name, v.taluka FROM customer.territory_village tv JOIN customer.village v ON v.tenant_id = tv.tenant_id AND v.id = tv.village_id WHERE tv.territory_id = $1 ORDER BY v.name`,
    [id],
  );
  const cc = await tx.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM customer.customer c JOIN customer.territory_village tv ON tv.tenant_id = c.tenant_id AND tv.village_id = c.village_id WHERE tv.territory_id = $1`,
    [id],
  );
  const as = await tx.query(
    `SELECT user_id, assigned_from FROM customer.territory_assignment WHERE territory_id = $1 AND assigned_to IS NULL ORDER BY assigned_from`,
    [id],
  );
  const assignees: AssigneeView[] = [];
  for (const a of as.rows) {
    let fullName: string | null = null;
    try {
      fullName = (await getUser(tx, a.user_id as string)).fullName;
    } catch {
      /* the user was removed from the directory: keep the assignment visible */
    }
    assignees.push({ userId: a.user_id as string, fullName, assignedFrom: new Date(a.assigned_from as string).toISOString() });
  }
  return {
    id,
    name: r.name as string,
    status: r.status as string,
    version: r.version as number,
    villageCount: vs.rows.length,
    customerCount: Number(cc.rows[0]!.n),
    villages: vs.rows.map((v) => ({ id: v.id as string, name: v.name as string, taluka: v.taluka as string })),
    assignees,
  };
}
export async function listTerritories(tx: Tx): Promise<TerritoryView[]> {
  const r = await tx.query(`SELECT id, name, status, version FROM customer.territory ORDER BY lower(name)`);
  return Promise.all(r.rows.map((x) => territoryView(tx, x)));
}
export async function getTerritory(tx: Tx, id: string): Promise<TerritoryView> {
  assertId(id, 'territory');
  const r = await tx.query(`SELECT id, name, status, version FROM customer.territory WHERE id = $1`, [id]);
  if (!r.rows[0]) throw notFound('territory');
  return territoryView(tx, r.rows[0]);
}
async function setVillages(tx: Tx, territoryId: string, villageIds: string[]): Promise<void> {
  if (villageIds.length) {
    const found = await tx.query<{ id: string; status: string }>(`SELECT id, status FROM customer.village WHERE id = ANY($1::uuid[])`, [villageIds]);
    const known = new Map(found.rows.map((x) => [x.id, x.status]));
    for (const [i, v] of villageIds.entries()) {
      if (!known.has(v)) throw fieldError(`villageIds[${i}]`, 'is not a village of this franchise');
      if (known.get(v) !== 'ACTIVE') throw fieldError(`villageIds[${i}]`, 'the village is inactive');
    }
    const taken = await tx.query<{ name: string; territory: string }>(
      `SELECT v.name, t.name AS territory FROM customer.territory_village tv JOIN customer.village v ON v.tenant_id = tv.tenant_id AND v.id = tv.village_id
         JOIN customer.territory t ON t.tenant_id = tv.tenant_id AND t.id = tv.territory_id WHERE tv.village_id = ANY($1::uuid[]) AND tv.territory_id <> $2`,
      [villageIds, territoryId],
    );
    if (taken.rows[0])
      throw new DomainError('VILLAGE_IN_TERRITORY', `${taken.rows[0].name} already belongs to the territory ${taken.rows[0].territory}`, {
        villages: taken.rows.map((x) => x.name),
      });
  }
  await tx.query(`DELETE FROM customer.territory_village WHERE territory_id = $1 AND NOT (village_id = ANY($2::uuid[]))`, [territoryId, villageIds]);
  for (const v of villageIds)
    await tx.query(
      `INSERT INTO customer.territory_village (tenant_id, territory_id, village_id) VALUES (shared.current_tenant(), $1, $2) ON CONFLICT DO NOTHING`,
      [territoryId, v],
    );
}
export async function createTerritory(tx: Tx, body: unknown): Promise<TerritoryView> {
  const i = parseTerritory(body, 'create');
  await lock(tx, 'territory');
  if ((await tx.query(`SELECT 1 FROM customer.territory WHERE name_key = $1`, [nameKeyOf(i.name!)])).rowCount)
    throw fieldError('name', 'a territory with this name exists', 'DUPLICATE');
  const id = uuidv7();
  await tx.query(`INSERT INTO customer.territory (tenant_id, id, name, name_key) VALUES (shared.current_tenant(), $1, $2, $3)`, [
    id,
    i.name,
    nameKeyOf(i.name!),
  ]);
  await setVillages(tx, id, i.villageIds ?? []);
  await audit(tx, 'customer.territory.create', 'customer.territory', id, { name: i.name });
  return getTerritory(tx, id);
}
export async function updateTerritory(tx: Tx, id: string, body: unknown, expectedVersion: number): Promise<TerritoryView> {
  assertId(id, 'territory');
  const i = parseTerritory(body, 'update');
  await lock(tx, 'territory');
  const cur = (await tx.query(`SELECT name, status, version FROM customer.territory WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!cur) throw notFound('territory');
  if (cur.version !== expectedVersion) throw staleVersion(cur.version);
  if (i.name && (await tx.query(`SELECT 1 FROM customer.territory WHERE name_key = $1 AND id <> $2`, [nameKeyOf(i.name), id])).rowCount)
    throw fieldError('name', 'a territory with this name exists', 'DUPLICATE');
  await tx.query(`UPDATE customer.territory SET name = $2, name_key = $3, status = $4, version = version + 1 WHERE id = $1`, [
    id,
    i.name ?? cur.name,
    nameKeyOf(i.name ?? cur.name),
    i.status ?? cur.status,
  ]);
  if (i.villageIds) await setVillages(tx, id, i.villageIds);
  await audit(tx, 'customer.territory.update', 'customer.territory', id, { fields: Object.keys(i) });
  return getTerritory(tx, id);
}

/** UC-158: the officers of a territory become exactly `userIds`. Officers who leave keep their closed row (history); a user without the Field Officer role is refused. */
export async function setTerritoryAssignees(tx: Tx, id: string, body: unknown): Promise<TerritoryView> {
  assertId(id, 'territory');
  const userIds = parseAssignees(body);
  await lock(tx, 'territory');
  if (!(await tx.query(`SELECT 1 FROM customer.territory WHERE id = $1 FOR UPDATE`, [id])).rowCount) throw notFound('territory');
  const roles = await listRoles(tx);
  const officerRole = roles.find((r) => r.systemKey === 'field_officer');
  for (const [i, uid] of userIds.entries()) {
    let u;
    try {
      u = await getUser(tx, uid);
    } catch {
      throw fieldError(`userIds[${i}]`, 'is not a user of this franchise');
    }
    if (u.status === 'DEACTIVATED') throw fieldError(`userIds[${i}]`, 'the user is deactivated');
    if (!officerRole || !u.roleIds.includes(officerRole.id)) throw fieldError(`userIds[${i}]`, 'the user must hold the Field Officer role');
  }
  const closed = await tx.query<{ user_id: string }>(
    `UPDATE customer.territory_assignment SET assigned_to = now() WHERE territory_id = $1 AND assigned_to IS NULL AND NOT (user_id = ANY($2::uuid[])) RETURNING user_id`,
    [id, userIds],
  );
  let opened = 0;
  for (const uid of userIds) {
    const r = await tx.query(
      `INSERT INTO customer.territory_assignment (tenant_id, id, territory_id, user_id, assigned_by) VALUES (shared.current_tenant(), $1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING id`,
      [uuidv7(), id, uid, tx.ctx.actorId],
    );
    opened += r.rowCount ?? 0;
  }
  await audit(tx, 'customer.territory.assign', 'customer.territory', id, { opened, closed: closed.rowCount ?? 0 });
  await emit(tx, 'Territory', id, 'TerritoryAssigneesChanged', { territoryId: id, opened, closed: closed.rowCount ?? 0 });
  return getTerritory(tx, id);
}
/** Assignment history of a territory, newest first (UC-158: reassignment keeps history). */
export async function territoryAssignmentHistory(tx: Tx, id: string): Promise<{ userId: string; assignedFrom: string; assignedTo: string | null }[]> {
  assertId(id, 'territory');
  const r = await tx.query(
    `SELECT user_id, assigned_from, assigned_to FROM customer.territory_assignment WHERE territory_id = $1 ORDER BY assigned_from DESC, id DESC`,
    [id],
  );
  return r.rows.map((x) => ({
    userId: x.user_id as string,
    assignedFrom: new Date(x.assigned_from as string).toISOString(),
    assignedTo: x.assigned_to ? new Date(x.assigned_to as string).toISOString() : null,
  }));
}
/** The territories an officer is responsible for now. */
export async function territoriesOfOfficer(tx: Tx, userId: string): Promise<{ id: string; name: string }[]> {
  if (!UUID_RE.test(userId)) return [];
  const r = await tx.query(
    `SELECT t.id, t.name FROM customer.territory_assignment a JOIN customer.territory t ON t.tenant_id = a.tenant_id AND t.id = a.territory_id WHERE a.user_id = $1 AND a.assigned_to IS NULL ORDER BY t.name`,
    [userId],
  );
  return r.rows.map((x) => ({ id: x.id as string, name: x.name as string }));
}
/** SQL fragment: customers in a village of a territory the officer is assigned to. `p` is the parameter placeholder holding the officer id. */
export const officerCustomersSql = (alias: string, p: string): string =>
  `${alias}.village_id IN (SELECT tv.village_id FROM customer.territory_village tv JOIN customer.territory_assignment a ON a.tenant_id = tv.tenant_id AND a.territory_id = tv.territory_id
                            WHERE a.user_id = ${p}::uuid AND a.assigned_to IS NULL)`;
