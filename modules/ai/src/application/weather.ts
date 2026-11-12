// UC-257 weather alerts: the places forecasts are taken for, the rules, the stored forecasts and the alerts made from them. Persists in schema `ai` only. M15 imports no other module: the
// provider that fetches a forecast is a port the API layer passes in (WeatherProvider), and a branch is only referred to by its id.
import { DomainError, UUID_RE, uuidv7, writeAudit } from '#kernel';
import type { Tx } from '#kernel';
import { WEATHER_RULES, evaluateWeather, ruleDef } from '../domain/weather.ts';
import type { RuleSetting, WeatherEvaluation, WeatherHour, WeatherRuleCode } from '../domain/weather.ts';
import { notify } from './jobs.ts';

const fail = (field: string, message: string): DomainError => new DomainError('VALIDATION_FAILED', `${field}: ${message}`, { errors: [{ field, message }] });
const scopeArg = (scope?: readonly string[]): string[] | null => (scope && scope.length ? [...scope] : null);

/** What the API layer provides: one forecast for one point, as received. It throws when the service cannot be reached or answers nonsense. */
export interface WeatherProvider {
  readonly source: string;
  fetch(point: { latitude: number; longitude: number }): Promise<{ hours: WeatherHour[]; dropped: number }>;
}

// ---- locations -----------------------------------------------------------------------------------------------------------------------------------------------------
export interface WeatherLocation {
  id: string;
  branchId: string;
  name: string;
  latitude: number;
  longitude: number;
  active: boolean;
  version: number;
}
const lview = (x: Record<string, any>): WeatherLocation => ({
  id: x.id,
  branchId: x.branch_id,
  name: x.name,
  latitude: Number(x.latitude),
  longitude: Number(x.longitude),
  active: x.active,
  version: x.version,
});
const LCOLS = `id, branch_id, name, latitude, longitude, active, version`;
export async function listLocations(tx: Tx, scope?: readonly string[], onlyActive = false): Promise<WeatherLocation[]> {
  const r = await tx.query(
    `SELECT ${LCOLS} FROM ai.weather_location WHERE ($1::uuid[] IS NULL OR branch_id = ANY($1::uuid[])) AND (NOT $2 OR active) ORDER BY name, id`,
    [scopeArg(scope), onlyActive],
  );
  return r.rows.map(lview);
}
export async function getLocation(tx: Tx, id: string, scope?: readonly string[]): Promise<WeatherLocation> {
  if (!UUID_RE.test(id)) throw new DomainError('NOT_FOUND', 'weather location not found');
  const r = await tx.query(`SELECT ${LCOLS} FROM ai.weather_location WHERE id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[]))`, [
    id,
    scopeArg(scope),
  ]);
  if (!r.rows[0]) throw new DomainError('NOT_FOUND', 'weather location not found');
  return lview(r.rows[0]);
}
export async function locationOfBranch(tx: Tx, branchId: string, scope?: readonly string[]): Promise<WeatherLocation | null> {
  if (!UUID_RE.test(branchId)) throw new DomainError('NOT_FOUND', 'branch not found');
  const r = await tx.query(`SELECT ${LCOLS} FROM ai.weather_location WHERE branch_id = $1 AND ($2::uuid[] IS NULL OR branch_id = ANY($2::uuid[]))`, [
    branchId,
    scopeArg(scope),
  ]);
  return r.rows[0] ? lview(r.rows[0]) : null;
}
/** Sets (or changes) the point a branch's forecast is taken for. Latitude and longitude must be numbers in range. */
export async function saveLocation(tx: Tx, branchId: string, body: Record<string, unknown>, expectedVersion: number | null): Promise<WeatherLocation> {
  for (const k of Object.keys(body)) if (!['name', 'latitude', 'longitude', 'active'].includes(k)) throw fail(k, 'is not a known field');
  const cur = await locationOfBranch(tx, branchId);
  const name = typeof body.name === 'string' ? body.name.trim() : cur?.name;
  if (!name || name.length < 2 || name.length > 80) throw fail('name', '2 to 80 characters');
  const lat = body.latitude === undefined ? cur?.latitude : body.latitude;
  const lon = body.longitude === undefined ? cur?.longitude : body.longitude;
  if (typeof lat !== 'number' || !Number.isFinite(lat) || lat < -90 || lat > 90) throw fail('latitude', 'a number from -90 to 90');
  if (typeof lon !== 'number' || !Number.isFinite(lon) || lon < -180 || lon > 180) throw fail('longitude', 'a number from -180 to 180');
  const active = body.active === undefined ? (cur?.active ?? true) : body.active;
  if (typeof active !== 'boolean') throw fail('active', 'true or false');
  if (cur) {
    if (expectedVersion !== null && cur.version !== expectedVersion)
      throw new DomainError('VERSION_CONFLICT', 'the location was changed by someone else; reload and try again');
    await tx.query(
      `UPDATE ai.weather_location SET name = $2, latitude = $3, longitude = $4, active = $5, version = version + 1, updated_by = $6, updated_at = now() WHERE id = $1`,
      [cur.id, name, lat, lon, active, tx.ctx.actorId],
    );
  } else {
    await tx.query(
      `INSERT INTO ai.weather_location (tenant_id, id, branch_id, name, latitude, longitude, active, updated_by) VALUES (shared.current_tenant(), $1, $2, $3, $4, $5, $6, $7)`,
      [uuidv7(), branchId, name, lat, lon, active, tx.ctx.actorId],
    );
  }
  await writeAudit(tx, {
    action: 'ai.weather_location.save',
    targetType: 'ai.weather_location',
    detail: { branchId, name, latitude: lat, longitude: lon, active },
  });
  return (await locationOfBranch(tx, branchId))!;
}

// ---- rules ---------------------------------------------------------------------------------------------------------------------------------------------------------
export interface RuleView extends RuleSetting {
  label: string;
  unit: string;
  direction: 'ABOVE' | 'BELOW';
  basis: string;
  defaultThreshold: number;
  isDefault: boolean;
  version: number;
}
export async function listRules(tx: Tx): Promise<RuleView[]> {
  const r = await tx.query<{ code: WeatherRuleCode; enabled: boolean; threshold: string; version: number }>(
    `SELECT code, enabled, threshold::text, version FROM ai.weather_rule`,
  );
  const mine = new Map(r.rows.map((x) => [x.code, x]));
  return WEATHER_RULES.map((d) => {
    const o = mine.get(d.code);
    return {
      code: d.code,
      enabled: o ? o.enabled : true,
      threshold: o ? Number(o.threshold) : d.defaultThreshold,
      label: d.label,
      unit: d.unit,
      direction: d.direction,
      basis: d.basis,
      defaultThreshold: d.defaultThreshold,
      isDefault: !o,
      version: o?.version ?? 0,
    };
  });
}
export async function ruleSettings(tx: Tx): Promise<RuleSetting[]> {
  return (await listRules(tx)).map((r) => ({ code: r.code, enabled: r.enabled, threshold: r.threshold }));
}
export async function saveRule(tx: Tx, code: string, body: Record<string, unknown>, expectedVersion: number): Promise<RuleView> {
  const def = ruleDef(code);
  for (const k of Object.keys(body)) if (!['enabled', 'threshold'].includes(k)) throw fail(k, 'is not a known field');
  const cur = (await listRules(tx)).find((r) => r.code === def.code)!;
  if (cur.version !== expectedVersion) throw new DomainError('VERSION_CONFLICT', 'the rule was changed by someone else; reload and try again');
  const enabled = body.enabled === undefined ? cur.enabled : body.enabled;
  const threshold = body.threshold === undefined ? cur.threshold : body.threshold;
  if (typeof enabled !== 'boolean') throw fail('enabled', 'true or false');
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold <= 0 || threshold >= 10000)
    throw fail('threshold', `a number above 0 (${def.unit})`);
  await tx.query(
    `INSERT INTO ai.weather_rule (tenant_id, code, enabled, threshold, version, updated_by) VALUES (shared.current_tenant(), $1, $2, $3, 1, $4)
     ON CONFLICT (tenant_id, code) DO UPDATE SET enabled = $2, threshold = $3, version = ai.weather_rule.version + 1, updated_by = $4, updated_at = now()`,
    [def.code, enabled, threshold, tx.ctx.actorId],
  );
  await writeAudit(tx, { action: 'ai.weather_rule.save', targetType: 'ai.weather_rule', detail: { code: def.code, enabled, threshold } });
  return (await listRules(tx)).find((r) => r.code === def.code)!;
}

// ---- forecasts -----------------------------------------------------------------------------------------------------------------------------------------------------
export interface StoredForecast {
  id: string;
  locationId: string;
  source: string;
  fetchedAt: string;
  hours: WeatherHour[];
}
export async function saveSnapshot(tx: Tx, locationId: string, source: string, hours: readonly WeatherHour[]): Promise<string> {
  if (hours.length === 0) throw new DomainError('WEATHER_UNREADABLE', 'the weather service gave no usable hours');
  const id = uuidv7();
  await tx.query(
    `INSERT INTO ai.weather_snapshot (tenant_id, id, location_id, source, hourly, hours) VALUES (shared.current_tenant(), $1, $2, $3, $4::jsonb, $5)`,
    [id, locationId, source, JSON.stringify(hours), hours.length],
  );
  return id;
}
export async function latestSnapshot(tx: Tx, locationId: string): Promise<StoredForecast | null> {
  const r = await tx.query(
    `SELECT id, location_id, source, fetched_at, hourly FROM ai.weather_snapshot WHERE location_id = $1 ORDER BY fetched_at DESC, id DESC LIMIT 1`,
    [locationId],
  );
  const x = r.rows[0];
  return x ? { id: x.id, locationId: x.location_id, source: x.source, fetchedAt: new Date(x.fetched_at).toISOString(), hours: x.hourly } : null;
}
export async function pruneSnapshots(tx: Tx, keepDays = 30): Promise<number> {
  const r = await tx.query(`DELETE FROM ai.weather_snapshot WHERE fetched_at < now() - ($1::int * interval '1 day')`, [keepDays]);
  return r.rowCount ?? 0;
}

/** A forecast older than this is shown as out of date and raises no alert (a stale forecast is not a forecast). */
export const STALE_AFTER_HOURS = 12;
export interface WeatherView {
  location: WeatherLocation | null;
  source: string | null;
  /** When the forecast was fetched: shown next to it on the screen. */
  fetchedAt: string | null;
  ageMinutes: number | null;
  stale: boolean;
  evaluation: WeatherEvaluation | null;
  /** Why there is nothing to show, in a sentence; null when there is a forecast. */
  unavailable: string | null;
}
/** What the screen and GET /ai/weather show for one location, from the latest stored forecast only. With none (or a stale one) it says so and shows no alert. */
export async function weatherView(tx: Tx, location: WeatherLocation | null, now: Date): Promise<WeatherView> {
  if (!location)
    return {
      location: null,
      source: null,
      fetchedAt: null,
      ageMinutes: null,
      stale: false,
      evaluation: null,
      unavailable: 'No weather location is set for this branch.',
    };
  const snap = await latestSnapshot(tx, location.id);
  if (!snap)
    return { location, source: null, fetchedAt: null, ageMinutes: null, stale: false, evaluation: null, unavailable: 'No forecast has been fetched yet.' };
  const ageMinutes = Math.max(0, Math.round((now.getTime() - Date.parse(snap.fetchedAt)) / 60_000));
  const stale = ageMinutes > STALE_AFTER_HOURS * 60;
  const evaluation = stale ? null : evaluateWeather(snap.hours, await ruleSettings(tx), now);
  const unavailable = stale
    ? `The last forecast is ${Math.round(ageMinutes / 60)} hours old, so no alert is made from it.`
    : evaluation && !evaluation.covered
      ? `The forecast covers only ${evaluation.hoursInWindow} of the next 24 hours, so no alert is made from it.`
      : null;
  return { location, source: snap.source, fetchedAt: snap.fetchedAt, ageMinutes, stale, evaluation, unavailable };
}

/** Raises an inbox notice for each alert (once per branch, rule and day) and returns how many were new. The text is the alert's own, with the figure and the source of the forecast. */
export async function raiseWeatherNotices(
  tx: Tx,
  a: { branchId: string; branchName: string; day: string; source: string; fetchedAt: string },
  ev: WeatherEvaluation,
): Promise<number> {
  let n = 0;
  for (const x of ev.alerts)
    if (
      await notify(tx, {
        kind: 'WEATHER',
        severity: x.severity,
        title: `${a.branchName}: ${x.title}`,
        body: `${x.detail} Source: ${a.source}, fetched ${a.fetchedAt.slice(0, 16)}Z. ${x.advisory}`,
        link: `/ai/weather?branch=${a.branchId}`,
        branchId: a.branchId,
        needsPermission: null,
        dedupeKey: `WEATHER:${a.branchId}:${x.code}:${a.day}`,
      })
    )
      n++;
  return n;
}
