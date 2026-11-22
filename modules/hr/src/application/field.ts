import { DomainError, Reader, uuidv7 } from '#kernel';
import type { Tx } from '#kernel';
import { assertId, audit, can, emit, fieldError, notFound, scopeSql, today } from './common.ts';
import type { HrAccess } from './common.ts';
import { employeeOfUser } from './employees.ts';

// UC-220 field staff: a beat plan (the villages and customers an officer means to visit on a day) and the visits actually made, with outcome and, only with the employee's consent, the place.
// A visit made offline carries the device's own reference (`offlineRef`), so syncing it twice stores it once. Visits are immutable. This module does not import M08: a visit may name a customer
// id and an interaction id that M08 owns, as plain references.

export interface BeatView {
  id: string;
  employeeId: string;
  employeeName: string;
  planDate: string;
  village: string | null;
  customerId: string | null;
  purpose: string | null;
  status: 'PLANNED' | 'VISITED' | 'MISSED' | 'CANCELLED';
}
const BEAT_COLS = `b.id::text, b.employee_id::text, e.name AS employee_name, to_char(b.plan_date,'YYYY-MM-DD') AS d, b.village, b.customer_id::text, b.purpose, b.status`;
const BEAT_FROM = `FROM hr.beat_plan b JOIN hr.employee e ON e.tenant_id = b.tenant_id AND e.id = b.employee_id`;
const beatView = (r: Record<string, unknown>): BeatView => ({
  id: r.id as string,
  employeeId: r.employee_id as string,
  employeeName: r.employee_name as string,
  planDate: r.d as string,
  village: (r.village as string | null) ?? null,
  customerId: (r.customer_id as string | null) ?? null,
  purpose: (r.purpose as string | null) ?? null,
  status: r.status as BeatView['status'],
});

export interface VisitView {
  id: string;
  employeeId: string;
  employeeName: string;
  beatPlanId: string | null;
  customerId: string | null;
  village: string | null;
  visitedAt: string;
  lat: string | null;
  lng: string | null;
  outcome: string;
  notes: string | null;
  interactionId: string | null;
}
const VISIT_COLS = `v.id::text, v.employee_id::text, e.name AS employee_name, v.beat_plan_id::text, v.customer_id::text, v.village, v.visited_at, v.lat::text, v.lng::text, v.outcome, v.notes, v.interaction_id::text`;
const VISIT_FROM = `FROM hr.field_visit v JOIN hr.employee e ON e.tenant_id = v.tenant_id AND e.id = v.employee_id`;
const visitView = (r: Record<string, unknown>): VisitView => ({
  id: r.id as string,
  employeeId: r.employee_id as string,
  employeeName: r.employee_name as string,
  beatPlanId: (r.beat_plan_id as string | null) ?? null,
  customerId: (r.customer_id as string | null) ?? null,
  village: (r.village as string | null) ?? null,
  visitedAt: (r.visited_at as Date).toISOString(),
  lat: (r.lat as string | null) ?? null,
  lng: (r.lng as string | null) ?? null,
  outcome: r.outcome as string,
  notes: (r.notes as string | null) ?? null,
  interactionId: (r.interaction_id as string | null) ?? null,
});

/** Which employee a call is for: a manager names one; a field officer is always themselves. */
async function subjectEmployee(tx: Tx, a: HrAccess, asked: string | null | undefined): Promise<{ id: string; branchId: string; geoConsent: boolean }> {
  const managing = can(a, 'hr.field.manage');
  if (asked && managing) {
    assertId(asked, 'employee');
    const r = await tx.query(`SELECT id::text, branch_id::text, geo_consent, status FROM hr.employee WHERE id = $1`, [asked]);
    const e = r.rows[0];
    if (!e) throw notFound('employee');
    if (a.scope.length > 0 && !a.scope.includes(e.branch_id)) throw notFound('employee');
    if (e.status === 'EXITED') throw new DomainError('EMPLOYEE_EXITED', 'an exited employee has no field plan');
    return { id: e.id, branchId: e.branch_id, geoConsent: e.geo_consent };
  }
  const me = await employeeOfUser(tx, a.userId);
  if (asked && asked !== me.id) throw new DomainError('FORBIDDEN', 'you can plan and record only your own visits');
  if (me.status === 'EXITED') throw new DomainError('EMPLOYEE_EXITED', 'an exited employee has no field plan');
  const r = await tx.query(`SELECT geo_consent FROM hr.employee WHERE id = $1`, [me.id]);
  return { id: me.id, branchId: me.branchId, geoConsent: r.rows[0]!.geo_consent as boolean };
}

// ---- beat plans -------------------------------------------------------------------------------------------------------------------------------
export async function createBeat(tx: Tx, a: HrAccess, body: unknown): Promise<BeatView> {
  const r = new Reader(body, ['employeeId', 'planDate', 'village', 'customerId', 'purpose']);
  const employeeId = r.uuid('employeeId', { nullable: true });
  const planDate = r.date('planDate', { required: true });
  const village = r.str('village', { max: 100, nullable: true });
  const customerId = r.uuid('customerId', { nullable: true });
  const purpose = r.str('purpose', { max: 200, nullable: true });
  if (!village && !customerId) r.fail('village', 'name a village or a customer to visit');
  r.done();
  const emp = await subjectEmployee(tx, a, employeeId);
  const id = uuidv7();
  await tx.query(
    `INSERT INTO hr.beat_plan (tenant_id, id, employee_id, plan_date, village, customer_id, purpose, created_by) VALUES (shared.current_tenant(), $1, $2, $3::date, $4, $5, $6, $7)`,
    [id, emp.id, planDate, village ?? null, customerId ?? null, purpose ?? null, a.userId ?? null],
  );
  await audit(tx, 'hr.beat.create', 'hr.beat_plan', id, { employeeId: emp.id, planDate });
  return getBeat(tx, a, id);
}
export async function getBeat(tx: Tx, a: HrAccess, id: string): Promise<BeatView> {
  assertId(id, 'beat plan');
  const r = await tx.query(`SELECT ${BEAT_COLS}, e.branch_id::text AS branch_id ${BEAT_FROM} WHERE b.id = $1`, [id]);
  const x = r.rows[0];
  if (!x) throw notFound('beat plan');
  await assertMayRead(tx, a, x.employee_id, x.branch_id);
  return beatView(x);
}
async function assertMayRead(tx: Tx, a: HrAccess, employeeId: string, branchId: string): Promise<void> {
  if (can(a, 'hr.field.manage')) {
    if (a.scope.length > 0 && !a.scope.includes(branchId)) throw notFound('beat plan');
    return;
  }
  const me = await employeeOfUser(tx, a.userId);
  if (me.id !== employeeId) throw notFound('beat plan');
}
export async function listBeats(tx: Tx, a: HrAccess, f: { from?: string; to?: string; employeeId?: string; status?: string } = {}): Promise<BeatView[]> {
  const params: unknown[] = [f.from ?? null, f.to ?? null, f.status ?? null];
  let who = '';
  if (can(a, 'hr.field.manage')) {
    if (f.employeeId) {
      assertId(f.employeeId, 'employee');
      params.push(f.employeeId);
      who += ` AND b.employee_id = $${params.length}`;
    }
    const sc = scopeSql('e.branch_id', params.length + 1, a.scope);
    who += sc.sql;
    params.push(...sc.params);
  } else {
    const me = await employeeOfUser(tx, a.userId);
    params.push(me.id);
    who += ` AND b.employee_id = $${params.length}`;
  }
  const r = await tx.query(
    `SELECT ${BEAT_COLS} ${BEAT_FROM} WHERE ($1::date IS NULL OR b.plan_date >= $1) AND ($2::date IS NULL OR b.plan_date <= $2) AND ($3::text IS NULL OR b.status = $3)${who} ORDER BY b.plan_date DESC, e.name LIMIT 500`,
    params,
  );
  return r.rows.map(beatView);
}
export async function cancelBeat(tx: Tx, a: HrAccess, id: string): Promise<BeatView> {
  const b = await getBeat(tx, a, id);
  if (b.status !== 'PLANNED') throw new DomainError('INVALID_STATE', `a ${b.status.toLowerCase()} beat cannot be cancelled`);
  await tx.query(`UPDATE hr.beat_plan SET status = 'CANCELLED' WHERE id = $1`, [id]);
  await audit(tx, 'hr.beat.cancel', 'hr.beat_plan', id);
  return getBeat(tx, a, id);
}
/** Beats of past days that were never visited become MISSED (run by the daily job, or on demand by a manager). */
export async function markMissedBeats(tx: Tx): Promise<{ marked: number }> {
  const d = await today(tx);
  const r = await tx.query(`UPDATE hr.beat_plan SET status = 'MISSED' WHERE status = 'PLANNED' AND plan_date < $1::date RETURNING id`, [d]);
  return { marked: r.rows.length };
}

// ---- visits ---------------------------------------------------------------------------------------------------------------------------------------
export const VISIT_OUTCOMES = ['COMPLETED', 'NOT_AVAILABLE', 'FOLLOW_UP', 'ORDER', 'COMPLAINT'] as const;

/**
 * Record a visit. Location is stored ONLY when the employee has consented and the franchise allows it; otherwise it is dropped and `locationIgnored` says so. A repeated `offlineRef` of the same
 * employee returns the stored visit instead of a second one. A visit that matches a planned beat of that day (same customer, else same village) marks the beat VISITED.
 */
export async function recordVisit(tx: Tx, a: HrAccess, body: unknown): Promise<VisitView & { locationIgnored: boolean; replay: boolean }> {
  const r = new Reader(body, [
    'employeeId',
    'beatPlanId',
    'customerId',
    'village',
    'visitedAt',
    'lat',
    'lng',
    'outcome',
    'notes',
    'offlineRef',
    'interactionId',
    'locationConsent',
  ]);
  const employeeId = r.uuid('employeeId', { nullable: true });
  const beatPlanId = r.uuid('beatPlanId', { nullable: true });
  const customerId = r.uuid('customerId', { nullable: true });
  const village = r.str('village', { max: 100, nullable: true });
  const visitedAtRaw = r.str('visitedAt', { max: 40, nullable: true });
  const outcome = r.oneOf('outcome', VISIT_OUTCOMES, true);
  const notes = r.str('notes', { max: 1000, nullable: true });
  const offlineRef = r.str('offlineRef', { max: 80, nullable: true });
  const interactionId = r.uuid('interactionId', { nullable: true });
  const lat = coord(r, 'lat', 90);
  const lng = coord(r, 'lng', 180);
  if ((lat === null) !== (lng === null)) r.fail('lat', 'send latitude and longitude together');
  // the person agreed to save the location of THIS visit (the box on the screen); consent given once on the employee record also counts
  const visitConsent = r.bool('locationConsent') === true;
  let visitedAt: Date | null = null;
  if (visitedAtRaw) {
    visitedAt = new Date(visitedAtRaw);
    if (Number.isNaN(visitedAt.getTime())) r.fail('visitedAt', 'must be a date and time');
  }
  r.done();
  if (!village && !customerId && !beatPlanId) throw fieldError('village', 'name a village, a customer or the planned beat visited');
  const emp = await subjectEmployee(tx, a, employeeId);
  const when = visitedAt ?? new Date();
  if (when.getTime() > Date.now() + 5 * 60_000) throw fieldError('visitedAt', 'cannot be in the future');
  if (offlineRef) {
    const dup = await tx.query(`SELECT v.id::text FROM hr.field_visit v WHERE v.employee_id = $1 AND v.offline_ref = $2`, [emp.id, offlineRef]);
    if (dup.rows[0]) return { ...(await getVisit(tx, a, dup.rows[0].id)), locationIgnored: false, replay: true };
  }
  const allowed = (await tx.query(`SELECT geo_capture_allowed FROM hr.setting`)).rows[0]?.geo_capture_allowed === true;
  const keep = allowed && (emp.geoConsent || visitConsent) && lat !== null && lng !== null;
  const dropped = lat !== null && !keep;
  let beatId: string | null = beatPlanId ?? null;
  if (beatId) {
    const b = await tx.query(`SELECT 1 FROM hr.beat_plan WHERE id = $1 AND employee_id = $2`, [beatId, emp.id]);
    if (!b.rows[0]) throw fieldError('beatPlanId', 'is not one of your planned beats');
  }
  const day = when.toISOString().slice(0, 10);
  if (!beatId) {
    const m = await tx.query(
      `SELECT id::text FROM hr.beat_plan WHERE employee_id = $1 AND plan_date = (($2::timestamptz) AT TIME ZONE 'Asia/Kolkata')::date AND status = 'PLANNED'
          AND (($3::uuid IS NOT NULL AND customer_id = $3) OR ($3::uuid IS NULL AND $4::text IS NOT NULL AND lower(village) = lower($4))) ORDER BY created_at LIMIT 1`,
      [emp.id, when.toISOString(), customerId ?? null, village ?? null],
    );
    beatId = (m.rows[0]?.id as string | undefined) ?? null;
  }
  const id = uuidv7();
  await tx.query(
    `INSERT INTO hr.field_visit (tenant_id, id, employee_id, beat_plan_id, customer_id, village, visited_at, lat, lng, outcome, notes, offline_ref, interaction_id, created_by)
     VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6::timestamptz, $7::numeric, $8::numeric, $9, $10, $11, $12, $13)`,
    [
      id,
      emp.id,
      beatId,
      customerId ?? null,
      village ?? null,
      when.toISOString(),
      keep ? lat : null,
      keep ? lng : null,
      outcome,
      notes ?? null,
      offlineRef ?? null,
      interactionId ?? null,
      a.userId ?? null,
    ],
  );
  if (beatId) await tx.query(`UPDATE hr.beat_plan SET status = 'VISITED' WHERE id = $1 AND status = 'PLANNED'`, [beatId]);
  await emit(tx, 'hr.field_visit', id, 'FieldVisitRecorded', { employeeId: emp.id, day });
  return { ...(await getVisit(tx, a, id)), locationIgnored: dropped, replay: false };
}
function coord(r: Reader, key: 'lat' | 'lng', max: number): number | null {
  if (!r.has(key) || r.body[key] === null) return null;
  const v = r.body[key];
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  if (!Number.isFinite(n) || Math.abs(n) > max) {
    r.fail(key, `must be a number between -${max} and ${max}`);
    return null;
  }
  return Math.round(n * 1e6) / 1e6;
}

export async function getVisit(tx: Tx, a: HrAccess, id: string): Promise<VisitView> {
  assertId(id, 'visit');
  const r = await tx.query(`SELECT ${VISIT_COLS}, e.branch_id::text AS branch_id ${VISIT_FROM} WHERE v.id = $1`, [id]);
  const x = r.rows[0];
  if (!x) throw notFound('visit');
  if (can(a, 'hr.field.manage')) {
    if (a.scope.length > 0 && !a.scope.includes(x.branch_id)) throw notFound('visit');
  } else if ((await employeeOfUser(tx, a.userId)).id !== x.employee_id) throw notFound('visit');
  return visitView(x);
}
export async function listVisits(tx: Tx, a: HrAccess, f: { from?: string; to?: string; employeeId?: string; outcome?: string } = {}): Promise<VisitView[]> {
  const params: unknown[] = [f.from ?? null, f.to ?? null, f.outcome ?? null];
  let who = '';
  if (can(a, 'hr.field.manage')) {
    if (f.employeeId) {
      assertId(f.employeeId, 'employee');
      params.push(f.employeeId);
      who += ` AND v.employee_id = $${params.length}`;
    }
    const sc = scopeSql('e.branch_id', params.length + 1, a.scope);
    who += sc.sql;
    params.push(...sc.params);
  } else {
    params.push((await employeeOfUser(tx, a.userId)).id);
    who += ` AND v.employee_id = $${params.length}`;
  }
  const r = await tx.query(
    `SELECT ${VISIT_COLS} ${VISIT_FROM} WHERE ($1::date IS NULL OR (v.visited_at AT TIME ZONE 'Asia/Kolkata')::date >= $1) AND ($2::date IS NULL OR (v.visited_at AT TIME ZONE 'Asia/Kolkata')::date <= $2)
        AND ($3::text IS NULL OR v.outcome = $3)${who} ORDER BY v.visited_at DESC LIMIT 500`,
    params,
  );
  return r.rows.map(visitView);
}

/** Planned versus actual per employee for a period: beats planned, visited, missed, and visits made (with and without a plan). */
export async function plannedVsActual(
  tx: Tx,
  a: HrAccess,
  f: { from: string; to: string; employeeId?: string },
): Promise<{
  from: string;
  to: string;
  rows: {
    employeeId: string;
    employeeName: string;
    planned: number;
    visited: number;
    missed: number;
    visits: number;
    unplanned: number;
    adherencePct: string;
  }[];
}> {
  if (!can(a, 'hr.field.manage')) throw new DomainError('FORBIDDEN', 'the field summary is for managers');
  for (const k of ['from', 'to'] as const) if (!/^\d{4}-\d{2}-\d{2}$/.test(f[k])) throw fieldError(k, 'must be a date (YYYY-MM-DD)');
  const sc = a.scope.length > 0 ? [...a.scope] : null;
  const r = await tx.query(
    `SELECT e.id::text AS employee_id, e.name,
            (SELECT count(*) FROM hr.beat_plan b WHERE b.tenant_id = e.tenant_id AND b.employee_id = e.id AND b.plan_date BETWEEN $1::date AND $2::date AND b.status <> 'CANCELLED')::int AS planned,
            (SELECT count(*) FROM hr.beat_plan b WHERE b.tenant_id = e.tenant_id AND b.employee_id = e.id AND b.plan_date BETWEEN $1::date AND $2::date AND b.status = 'VISITED')::int AS visited,
            (SELECT count(*) FROM hr.beat_plan b WHERE b.tenant_id = e.tenant_id AND b.employee_id = e.id AND b.plan_date BETWEEN $1::date AND $2::date AND b.status = 'MISSED')::int AS missed,
            (SELECT count(*) FROM hr.field_visit v WHERE v.tenant_id = e.tenant_id AND v.employee_id = e.id AND (v.visited_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date)::int AS visits,
            (SELECT count(*) FROM hr.field_visit v WHERE v.tenant_id = e.tenant_id AND v.employee_id = e.id AND v.beat_plan_id IS NULL AND (v.visited_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date)::int AS unplanned
       FROM hr.employee e WHERE ($3::uuid[] IS NULL OR e.branch_id = ANY($3::uuid[])) AND ($4::uuid IS NULL OR e.id = $4) AND e.status <> 'EXITED'
        AND (EXISTS (SELECT 1 FROM hr.beat_plan b WHERE b.tenant_id = e.tenant_id AND b.employee_id = e.id AND b.plan_date BETWEEN $1::date AND $2::date)
          OR EXISTS (SELECT 1 FROM hr.field_visit v WHERE v.tenant_id = e.tenant_id AND v.employee_id = e.id AND (v.visited_at AT TIME ZONE 'Asia/Kolkata')::date BETWEEN $1::date AND $2::date))
      ORDER BY e.name`,
    [f.from, f.to, sc, f.employeeId ?? null],
  );
  return {
    from: f.from,
    to: f.to,
    rows: r.rows.map((x) => ({
      employeeId: x.employee_id,
      employeeName: x.name,
      planned: x.planned,
      visited: x.visited,
      missed: x.missed,
      visits: x.visits,
      unplanned: x.unplanned,
      adherencePct: x.planned > 0 ? ((x.visited * 100) / x.planned).toFixed(1) : '0.0',
    })),
  };
}
