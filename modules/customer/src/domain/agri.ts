import { GST_STATE_MESSAGE, Reader, isGstStateCode, addDays, cmp, daysBetween, dec, isIsoDate, isObj, mul, toFixed } from '#kernel';

// M08 domain rules for villages, territories, farms, plots, the crop master, crop plans / cycles and purchase plans (UC-142, 143, 157, 158, 337..339, 341).
// Pure functions: no database, and no clock except where a date is passed in.

const STATE_RE = /^[0-9]{2}$/;
const PIN_RE = /^[0-9]{6}$/;

export const SEASONS = ['KHARIF', 'RABI', 'ZAID', 'PERENNIAL'] as const;
export type Season = (typeof SEASONS)[number];
export const AREA_UNITS = ['ACRE', 'HECTARE', 'GUNTHA'] as const;
export type AreaUnit = (typeof AREA_UNITS)[number];
export const OWNERSHIPS = ['OWNED', 'LEASED', 'SHARED'] as const;
export const PLOT_OWNERSHIPS = ['OWNED', 'LEASED'] as const;
export const SOIL_TYPES = ['ALLUVIAL', 'BLACK', 'RED', 'LATERITE', 'SANDY', 'LOAMY', 'CLAY', 'OTHER'] as const;
export const IRRIGATION_SOURCES = ['RAINFED', 'WELL', 'BOREWELL', 'CANAL', 'DRIP', 'SPRINKLER', 'RIVER_TANK', 'OTHER'] as const;
export const PLAN_STATUSES = ['PLANNED', 'SOWN', 'GROWING', 'HARVESTED', 'ABANDONED'] as const;
export type PlanStatus = (typeof PLAN_STATUSES)[number];
export const PURCHASE_PLAN_STATUSES = ['DRAFT', 'CONFIRMED', 'CLOSED'] as const;

// ---- area (UC-142): stored in acres. 1 hectare = 2.4711 acres, 1 acre = 40 guntha (so 1 guntha = 0.025 acre). -------------------------------------------------------
const ACRES_PER: Record<AreaUnit, string> = { ACRE: '1', HECTARE: '2.4711', GUNTHA: '0.025' };
/** The acres for `value` of `unit`, exact, with four decimals. */
export function toAcres(value: string, unit: AreaUnit): string {
  return toFixed(mul(dec(value), dec(ACRES_PER[unit])), 4);
}
export const acresGreater = (a: string, b: string): boolean => cmp(dec(a), dec(b)) > 0;

/** An identifier shown masked: only the last four characters stay visible (UC-146 / D3001: identifiers are stored masked). */
export function maskIdentifier(raw: string): string {
  const s = raw.trim().replace(/\s+/g, '');
  if (s.length <= 4) return '*'.repeat(s.length);
  return '*'.repeat(s.length - 4) + s.slice(-4);
}

// ---- seasons (D3001-OD defaults; region specific windows are an open decision) -----------------------------------------------------------------------------------
/**
 * Default season calendar: Kharif June-October, Rabi November-March (it crosses the new year: January 2027 is still Rabi 2026), Zaid April-May. Perennial crops have no window.
 * `year` of a season is the calendar year in which it starts.
 */
export function seasonOf(date: string): { season: Exclude<Season, 'PERENNIAL'>; year: number } {
  const y = Number(date.slice(0, 4));
  const m = Number(date.slice(5, 7));
  if (m >= 6 && m <= 10) return { season: 'KHARIF', year: y };
  if (m >= 11) return { season: 'RABI', year: y };
  if (m <= 3) return { season: 'RABI', year: y - 1 };
  return { season: 'ZAID', year: y };
}
export function seasonWindow(season: Exclude<Season, 'PERENNIAL'>, year: number): { from: string; to: string } {
  if (season === 'KHARIF') return { from: `${year}-06-01`, to: `${year}-10-31` };
  if (season === 'RABI') return { from: `${year}-11-01`, to: `${year + 1}-03-31` };
  return { from: `${year}-04-01`, to: `${year}-05-31` };
}
/** The season before `season`/`year` in calendar order (Kharif <- Zaid <- Rabi of the previous year <- Kharif of the previous year ...). */
export function previousSeason(season: Exclude<Season, 'PERENNIAL'>, year: number): { season: Exclude<Season, 'PERENNIAL'>; year: number } {
  if (season === 'KHARIF') return { season: 'ZAID', year };
  if (season === 'ZAID') return { season: 'RABI', year: year - 1 };
  return { season: 'KHARIF', year };
}

// ---- crop stage (UC-143): derived from the sowing date and the crop master -----------------------------------------------------------------------------------------
export interface StageDef {
  seq: number;
  name: string;
  fromDay: number;
}
export function deriveStage(stages: readonly StageDef[], sowingDate: string, onDate: string, status: PlanStatus): string | null {
  if (status === 'ABANDONED') return null;
  if (status === 'HARVESTED') return 'Harvested';
  if (status === 'PLANNED' || onDate < sowingDate) return 'Not sown yet';
  const days = daysBetween(sowingDate, onDate);
  const sorted = [...stages].sort((a, b) => a.fromDay - b.fromDay);
  let name: string | null = null;
  for (const s of sorted) if (s.fromDay <= days) name = s.name;
  return name ?? 'Sown';
}

/** Statuses only move forward; a correction is a new log row, not a step back (D3001 rule 2). */
export const NEXT_STATUSES: Record<PlanStatus, readonly PlanStatus[]> = {
  PLANNED: ['SOWN', 'ABANDONED'],
  SOWN: ['GROWING', 'HARVESTED', 'ABANDONED'],
  GROWING: ['HARVESTED', 'ABANDONED'],
  HARVESTED: [],
  ABANDONED: [],
};
export const canMove = (from: PlanStatus, to: PlanStatus): boolean => NEXT_STATUSES[from].includes(to);

/** Do two [start, end] date ranges share a day? */
export const rangesOverlap = (aFrom: string, aTo: string, bFrom: string, bTo: string): boolean => aFrom <= bTo && bFrom <= aTo;
export const addDaysIso = addDays;

// ---- parsers -------------------------------------------------------------------------------------------------------------------------------------------------------------
const FIELD_ERR = (r: Reader, f: string, m: string): void => r.fail(f, m);

export interface VillageInput {
  stateCode: string;
  district: string;
  taluka: string;
  name: string;
  pin?: string | null;
  status?: 'ACTIVE' | 'INACTIVE';
}
export function parseVillage(body: unknown, mode: 'create' | 'update'): Partial<VillageInput> {
  const r = new Reader(body, ['stateCode', 'district', 'taluka', 'name', 'pin', 'status', 'expectedVersion']);
  const req = mode === 'create';
  const stateCode = r.str('stateCode', {
    min: 2,
    max: 2,
    pattern: STATE_RE,
    msg: GST_STATE_MESSAGE,
    check: (v) => (isGstStateCode(v) ? null : GST_STATE_MESSAGE),
    required: req,
  });
  const district = r.str('district', { min: 2, max: 80, required: req });
  const taluka = r.str('taluka', { min: 2, max: 80, required: req });
  const name = r.str('name', { min: 2, max: 80, required: req });
  const pin = r.str('pin', { min: 6, max: 6, pattern: PIN_RE, msg: 'must be a 6-digit PIN code', nullable: true });
  const status = r.oneOf('status', ['ACTIVE', 'INACTIVE'] as const);
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return {
    ...(stateCode ? { stateCode } : {}),
    ...(district ? { district } : {}),
    ...(taluka ? { taluka } : {}),
    ...(name ? { name } : {}),
    ...(pin !== undefined ? { pin } : {}),
    ...(status ? { status } : {}),
  };
}

export function parseTerritory(body: unknown, mode: 'create' | 'update'): { name?: string; status?: 'ACTIVE' | 'INACTIVE'; villageIds?: string[] } {
  const r = new Reader(body, ['name', 'status', 'villageIds', 'expectedVersion']);
  const name = r.str('name', { min: 2, max: 80, required: mode === 'create' });
  const status = r.oneOf('status', ['ACTIVE', 'INACTIVE'] as const);
  const ids = r.arr('villageIds', 500);
  const villageIds = parseIds(r, 'villageIds', ids);
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return { ...(name ? { name } : {}), ...(status ? { status } : {}), ...(villageIds ? { villageIds } : {}) };
}
export function parseIds(r: Reader, field: string, list: unknown[] | undefined): string[] | undefined {
  if (!list) return undefined;
  const out: string[] = [];
  list.forEach((v, i) => {
    if (typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)) out.push(v.toLowerCase());
    else FIELD_ERR(r, `${field}[${i}]`, 'must be an id (uuid)');
  });
  if (new Set(out).size !== out.length) FIELD_ERR(r, field, 'lists the same id twice');
  return out;
}
export function parseAssignees(body: unknown): string[] {
  const r = new Reader(body, ['userIds']);
  const ids = parseIds(r, 'userIds', r.arr('userIds', 100, { required: true }));
  r.done();
  return ids ?? [];
}

export interface FarmInput {
  name: string;
  ownership: (typeof OWNERSHIPS)[number];
  areaAcres?: string | null;
  villageId?: string | null;
  status?: 'ACTIVE' | 'ARCHIVED';
}
export function parseFarm(body: unknown, mode: 'create' | 'update'): Partial<FarmInput> {
  const r = new Reader(body, ['name', 'ownership', 'areaValue', 'areaUnit', 'villageId', 'status', 'expectedVersion']);
  const name = r.str('name', { min: 1, max: 80, required: mode === 'create' });
  const ownership = r.oneOf('ownership', OWNERSHIPS);
  const areaValue = r.decimal('areaValue', { dp: 4, positive: true, nullable: true, max: '1000000' });
  const areaUnit = r.oneOf('areaUnit', AREA_UNITS);
  const villageId = r.uuid('villageId', { nullable: true });
  const status = r.oneOf('status', ['ACTIVE', 'ARCHIVED'] as const);
  if (areaValue && !areaUnit) r.fail('areaUnit', 'is required with areaValue');
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return {
    ...(name ? { name } : {}),
    ...(ownership ? { ownership } : {}),
    ...(areaValue === null ? { areaAcres: null } : areaValue ? { areaAcres: toAcres(areaValue, areaUnit!) } : {}),
    ...(villageId !== undefined ? { villageId } : {}),
    ...(status ? { status } : {}),
  };
}

export interface PlotInput {
  farmId?: string | null;
  name: string;
  areaValue: string;
  areaUnit: AreaUnit;
  areaAcres: string;
  soilType?: (typeof SOIL_TYPES)[number] | null;
  irrigationSource?: (typeof IRRIGATION_SOURCES)[number] | null;
  surveyNoMasked?: string | null;
  ownership?: (typeof PLOT_OWNERSHIPS)[number];
  geoLat?: string | null;
  geoLng?: string | null;
  geoConsent?: boolean;
  status?: 'ACTIVE' | 'ARCHIVED';
}
const round2 = (n: number): string => (Math.round(n * 100) / 100).toFixed(2);
export function parsePlot(body: unknown, mode: 'create' | 'update'): Partial<PlotInput> {
  const r = new Reader(body, [
    'farmId',
    'name',
    'areaValue',
    'areaUnit',
    'soilType',
    'irrigationSource',
    'surveyNo',
    'ownership',
    'geoLat',
    'geoLng',
    'geoConsent',
    'status',
    'expectedVersion',
  ]);
  const create = mode === 'create';
  const farmId = r.uuid('farmId', { nullable: true });
  const name = r.str('name', { min: 1, max: 80, required: create });
  const areaValue = r.decimal('areaValue', { dp: 4, positive: true, required: create, max: '1000000' });
  const areaUnit = r.oneOf('areaUnit', AREA_UNITS, create);
  const soilType = r.oneOf('soilType', SOIL_TYPES);
  const irrigationSource = r.oneOf('irrigationSource', IRRIGATION_SOURCES);
  const surveyNo = r.str('surveyNo', { min: 1, max: 40, nullable: true });
  const ownership = r.oneOf('ownership', PLOT_OWNERSHIPS);
  const geoConsent = r.bool('geoConsent');
  const status = r.oneOf('status', ['ACTIVE', 'ARCHIVED'] as const);
  let geoLat: string | null | undefined;
  let geoLng: string | null | undefined;
  for (const [k, lim] of [
    ['geoLat', 90],
    ['geoLng', 180],
  ] as const) {
    if (!r.has(k)) continue;
    const v = r.body[k];
    if (v === null) {
      if (k === 'geoLat') geoLat = null;
      else geoLng = null;
      continue;
    }
    if (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > lim) {
      r.fail(k, `must be a number between -${lim} and ${lim}`);
      continue;
    }
    if (k === 'geoLat')
      geoLat = round2(v); // about 1 km: "village centroid by default"
    else geoLng = round2(v);
  }
  if ((geoLat !== undefined && geoLat !== null) !== (geoLng !== undefined && geoLng !== null) && (geoLat != null || geoLng != null))
    r.fail('geoLat', 'latitude and longitude go together');
  if ((geoLat ?? geoLng) != null && geoConsent !== true) r.fail('geoConsent', 'must be true: the farmer has to agree before a location is kept');
  if (areaValue && !areaUnit) r.fail('areaUnit', 'is required with areaValue');
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return {
    ...(farmId !== undefined ? { farmId } : {}),
    ...(name ? { name } : {}),
    ...(areaValue ? { areaValue, areaUnit: areaUnit!, areaAcres: toAcres(areaValue, areaUnit!) } : {}),
    ...(soilType ? { soilType } : {}),
    ...(irrigationSource ? { irrigationSource } : {}),
    ...(surveyNo !== undefined ? { surveyNoMasked: surveyNo === null ? null : maskIdentifier(surveyNo) } : {}),
    ...(ownership ? { ownership } : {}),
    ...(geoLat !== undefined ? { geoLat } : {}),
    ...(geoLng !== undefined ? { geoLng } : {}),
    ...(geoConsent !== undefined ? { geoConsent } : {}),
    ...(status ? { status } : {}),
  };
}

export interface CropInput {
  name: string;
  durationDays: number;
  seasons: Season[];
  stages?: { name: string; fromDay: number }[];
  varieties?: { name: string; durationDays?: number | null }[];
}
export function parseCrop(body: unknown): CropInput {
  const r = new Reader(body, ['name', 'durationDays', 'seasons', 'stages', 'varieties']);
  const name = r.str('name', { min: 2, max: 60, required: true });
  const durationDays = r.int('durationDays', 1, 730);
  if (durationDays === undefined && !r.has('durationDays')) r.fail('durationDays', 'is required');
  const rawSeasons = r.arr('seasons', 4) ?? [];
  const seasons = rawSeasons.filter((s): s is Season => typeof s === 'string' && (SEASONS as readonly string[]).includes(s));
  if (rawSeasons.length !== seasons.length) r.fail('seasons', `must be from ${SEASONS.join(', ')}`);
  const stages: { name: string; fromDay: number }[] = [];
  (r.arr('stages', 20) ?? []).forEach((s, i) => {
    const sr = new Reader(s, ['name', 'fromDay'], `stages[${i}]`);
    const n = sr.str('name', { min: 2, max: 40, required: true });
    const d = sr.int('fromDay', 0, 730);
    if (d === undefined) sr.fail('fromDay', 'is required');
    r.errs.push(...sr.errs);
    if (n && d !== undefined && d !== null) stages.push({ name: n, fromDay: d });
  });
  for (let i = 1; i < stages.length; i++) if (stages[i]!.fromDay <= stages[i - 1]!.fromDay) r.fail('stages', 'must start on later and later days');
  const varieties: { name: string; durationDays?: number | null }[] = [];
  (r.arr('varieties', 50) ?? []).forEach((s, i) => {
    const vr = new Reader(s, ['name', 'durationDays'], `varieties[${i}]`);
    const n = vr.str('name', { min: 1, max: 60, required: true });
    const d = vr.int('durationDays', 1, 730, { nullable: true });
    r.errs.push(...vr.errs);
    if (n) varieties.push({ name: n, ...(d !== undefined ? { durationDays: d } : {}) });
  });
  r.done();
  return { name: name!, durationDays: durationDays as number, seasons, ...(stages.length ? { stages } : {}), ...(varieties.length ? { varieties } : {}) };
}

export interface PlanInput {
  season: Season;
  seasonYear: number;
  cropId: string;
  varietyId?: string | null;
  plotId?: string | null;
  areaValue?: string;
  areaUnit?: AreaUnit;
  areaAcres?: string;
  sowingDate: string;
  expectedHarvestDate?: string;
  intercrop?: boolean;
  notes?: string | null;
}
export function parsePlan(body: unknown, mode: 'create' | 'update'): Partial<PlanInput> {
  const r = new Reader(body, [
    'season',
    'seasonYear',
    'cropId',
    'varietyId',
    'plotId',
    'areaValue',
    'areaUnit',
    'sowingDate',
    'expectedHarvestDate',
    'intercrop',
    'notes',
    'expectedVersion',
  ]);
  const create = mode === 'create';
  const season = r.oneOf('season', SEASONS, create);
  const seasonYear = r.int('seasonYear', 2000, 2100);
  if (create && seasonYear === undefined && !r.has('seasonYear')) r.fail('seasonYear', 'is required');
  const cropId = r.uuid('cropId', { required: create });
  const varietyId = r.uuid('varietyId', { nullable: true });
  const plotId = r.uuid('plotId', { nullable: true });
  const areaValue = r.decimal('areaValue', { dp: 4, positive: true, required: create, max: '1000000' });
  const areaUnit = r.oneOf('areaUnit', AREA_UNITS);
  const sowingDate = r.date('sowingDate', { required: create });
  const expectedHarvestDate = r.date('expectedHarvestDate');
  const intercrop = r.bool('intercrop');
  const notes = r.str('notes', { max: 500, nullable: true });
  if (sowingDate && expectedHarvestDate && expectedHarvestDate < sowingDate) r.fail('expectedHarvestDate', 'cannot be before the sowing date');
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  const unit = areaUnit ?? 'ACRE';
  return {
    ...(season ? { season } : {}),
    ...(seasonYear !== undefined && seasonYear !== null ? { seasonYear } : {}),
    ...(cropId ? { cropId } : {}),
    ...(varietyId !== undefined ? { varietyId } : {}),
    ...(plotId !== undefined ? { plotId } : {}),
    ...(areaValue ? { areaValue, areaUnit: unit, areaAcres: toAcres(areaValue, unit) } : {}),
    ...(sowingDate ? { sowingDate } : {}),
    ...(expectedHarvestDate ? { expectedHarvestDate } : {}),
    ...(intercrop !== undefined ? { intercrop } : {}),
    ...(notes !== undefined ? { notes } : {}),
  };
}

export interface TransitionInput {
  status: PlanStatus;
  date?: string;
  yieldQty?: string;
  yieldUnit?: string | null;
  note?: string | null;
}
export function parseTransition(body: unknown): TransitionInput {
  const r = new Reader(body, ['status', 'date', 'yieldQty', 'yieldUnit', 'note', 'expectedVersion']);
  const status = r.oneOf('status', PLAN_STATUSES, true);
  const date = r.date('date');
  const yieldQty = r.decimal('yieldQty', { dp: 3, max: '999999999' });
  const yieldUnit = r.str('yieldUnit', { max: 20, nullable: true });
  const note = r.str('note', { max: 500, nullable: true });
  if (status === 'ABANDONED' && !note) r.fail('note', 'a reason is required to abandon a crop');
  if (status === 'HARVESTED' && !date) r.fail('date', 'the harvest date is required');
  r.done();
  return {
    status: status!,
    ...(date ? { date } : {}),
    ...(yieldQty ? { yieldQty } : {}),
    ...(yieldUnit !== undefined ? { yieldUnit } : {}),
    ...(note !== undefined ? { note } : {}),
  };
}
export function parseStageLog(body: unknown): { stage: string; observedOn: string; note: string | null } {
  const r = new Reader(body, ['stage', 'observedOn', 'note']);
  const stage = r.str('stage', { min: 2, max: 40, required: true });
  const observedOn = r.date('observedOn', { required: true });
  const note = r.str('note', { max: 500, nullable: true });
  r.done();
  return { stage: stage!, observedOn: observedOn!, note: note ?? null };
}

export interface PurchasePlanInput {
  season: Season;
  seasonYear: number;
  notes?: string | null;
  lines: { skuId?: string | null; description: string; qty: string; neededBy?: string | null }[];
}
export function parsePurchasePlan(body: unknown, mode: 'create' | 'update'): Partial<PurchasePlanInput> {
  const r = new Reader(body, ['season', 'seasonYear', 'notes', 'lines', 'expectedVersion']);
  const create = mode === 'create';
  const season = r.oneOf('season', SEASONS, create);
  const seasonYear = r.int('seasonYear', 2000, 2100);
  if (create && seasonYear === undefined && !r.has('seasonYear')) r.fail('seasonYear', 'is required');
  const notes = r.str('notes', { max: 500, nullable: true });
  const lines: PurchasePlanInput['lines'] = [];
  const raw = r.arr('lines', 100, { required: create });
  (raw ?? []).forEach((l, i) => {
    const lr = new Reader(l, ['skuId', 'description', 'qty', 'neededBy'], `lines[${i}]`);
    const skuId = lr.uuid('skuId', { nullable: true });
    const description = lr.str('description', { min: 1, max: 120, required: true });
    const qty = lr.decimal('qty', { dp: 3, positive: true, required: true, max: '999999999' });
    const neededBy = lr.date('neededBy', { nullable: true });
    r.errs.push(...lr.errs);
    if (description && qty) lines.push({ ...(skuId !== undefined ? { skuId } : {}), description, qty, ...(neededBy !== undefined ? { neededBy } : {}) });
  });
  if (mode === 'update' && Object.keys(r.body).filter((k) => k !== 'expectedVersion').length === 0) r.fail('body', 'at least one field is required');
  r.done();
  return {
    ...(season ? { season } : {}),
    ...(seasonYear !== undefined && seasonYear !== null ? { seasonYear } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(raw ? { lines } : {}),
  };
}

export { isIsoDate, isObj };
