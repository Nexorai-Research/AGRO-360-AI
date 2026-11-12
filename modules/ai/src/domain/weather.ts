// UC-257 weather alerts. Pure: the rules, the check of a forecast and the alerts. Nothing here fetches anything. The thresholds are the commonly used public ones (IMD rainfall classes and
// heat / cold-wave limits for the plains, and the usual spray-drift wind limit); a franchise can change a threshold or switch a rule off. A forecast is never invented: hours that are missing or
// out of range are left out, and when the next 24 hours are not covered well enough NO alert is made and the answer says so.
import { DomainError } from '#kernel';

export type WeatherRuleCode = 'RAIN_24H' | 'HEAT' | 'COLD' | 'WIND_SPRAY';
export const WEATHER_RULE_CODES: readonly WeatherRuleCode[] = ['RAIN_24H', 'HEAT', 'COLD', 'WIND_SPRAY'];
export type WeatherSeverity = 'HIGH' | 'MEDIUM' | 'LOW';

export interface WeatherRuleDef {
  code: WeatherRuleCode;
  label: string;
  unit: string;
  /** The rule fires when the value is at or above (below for COLD) this threshold. */
  defaultThreshold: number;
  direction: 'ABOVE' | 'BELOW';
  /** Where the default comes from, shown to the person who changes it. */
  basis: string;
}
export const WEATHER_RULES: readonly WeatherRuleDef[] = [
  {
    code: 'RAIN_24H',
    label: 'Rain in the next 24 hours',
    unit: 'mm',
    defaultThreshold: 2.5,
    direction: 'ABOVE',
    basis: 'IMD: 2.5 mm in a day is a rainy day; 15.6 mm is moderate and 64.5 mm is heavy rain',
  },
  {
    code: 'HEAT',
    label: 'Heat in the next 24 hours',
    unit: '°C',
    defaultThreshold: 40,
    direction: 'ABOVE',
    basis: 'IMD heat-wave limit for the plains (40 °C); 5 degrees above it is severe',
  },
  {
    code: 'COLD',
    label: 'Cold in the next 24 hours',
    unit: '°C',
    defaultThreshold: 4,
    direction: 'BELOW',
    basis: 'IMD cold-wave limit for the plains (4 °C or less); 2 degrees under it is severe',
  },
  {
    code: 'WIND_SPRAY',
    label: 'Strong wind (spray drift)',
    unit: 'km/h',
    defaultThreshold: 20,
    direction: 'ABOVE',
    basis: 'Spraying is usually avoided above about 20 km/h because the spray drifts',
  },
];
export const ruleDef = (code: string): WeatherRuleDef => {
  const r = WEATHER_RULES.find((x) => x.code === code);
  if (!r) throw new DomainError('VALIDATION_FAILED', `rule: ${code} is not a weather rule`);
  return r;
};

export interface WeatherHour {
  /** ISO instant (UTC). */
  time: string;
  precipMm: number;
  tempC: number;
  windKmh: number;
}
export interface RuleSetting {
  code: WeatherRuleCode;
  enabled: boolean;
  threshold: number;
}
export const defaultSettings = (): RuleSetting[] => WEATHER_RULES.map((r) => ({ code: r.code, enabled: true, threshold: r.defaultThreshold }));

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Keeps only the hours that are readable and physically possible, in time order, one per instant. Whatever is left out is counted, not repaired. */
export function cleanHours(raw: readonly unknown[]): { hours: WeatherHour[]; dropped: number } {
  const seen = new Set<number>();
  const out: WeatherHour[] = [];
  let dropped = 0;
  for (const x of raw) {
    const o = (typeof x === 'object' && x !== null ? x : {}) as Record<string, unknown>;
    const t = typeof o.time === 'string' ? Date.parse(o.time) : NaN;
    const p = num(o.precipMm);
    const c = num(o.tempC);
    const w = num(o.windKmh);
    if (!Number.isFinite(t) || p === null || c === null || w === null || p < 0 || p > 500 || c < -60 || c > 60 || w < 0 || w > 400 || seen.has(t)) {
      dropped++;
      continue;
    }
    seen.add(t);
    out.push({ time: new Date(t).toISOString(), precipMm: p, tempC: c, windKmh: w });
  }
  out.sort((a, b) => a.time.localeCompare(b.time));
  return { hours: out, dropped };
}

/**
 * Reads an Open-Meteo hourly answer (asked with timezone=UTC): parallel arrays of time, precipitation (mm), temperature_2m (°C) and wind_speed_10m (km/h). A body that is not in that shape is
 * refused whole (the provider changed or something else answered); individual bad numbers are dropped by cleanHours.
 */
export function parseOpenMeteo(body: unknown): { hours: WeatherHour[]; dropped: number } {
  const h = (body as { hourly?: Record<string, unknown> } | null)?.hourly;
  const time = h?.time;
  const p = h?.precipitation;
  const t = h?.temperature_2m;
  const w = h?.wind_speed_10m;
  if (
    !Array.isArray(time) ||
    !Array.isArray(p) ||
    !Array.isArray(t) ||
    !Array.isArray(w) ||
    time.length === 0 ||
    time.length !== p.length ||
    time.length !== t.length ||
    time.length !== w.length
  )
    throw new DomainError('WEATHER_UNREADABLE', 'the weather service answered in a form that cannot be read');
  return cleanHours(time.map((x, i) => ({ time: typeof x === 'string' ? (x.endsWith('Z') ? x : `${x}Z`) : x, precipMm: p[i], tempC: t[i], windKmh: w[i] })));
}

export interface WeatherAlert {
  code: WeatherRuleCode;
  severity: WeatherSeverity;
  title: string;
  /** What the forecast says, with the actual figure and the window it covers. */
  detail: string;
  value: number;
  threshold: number;
  /** A draft sentence for staff or farmers; nothing sends it. */
  advisory: string;
  from: string;
  to: string;
}
export interface WeatherEvaluation {
  /** The 24-hour window the alerts are about. */
  window: { from: string; to: string };
  hoursInWindow: number;
  /** False when too few valid hours cover the window: then there are no alerts and no figures. */
  covered: boolean;
  summary: { rainMm: number; maxTempC: number; minTempC: number; maxWindKmh: number } | null;
  alerts: WeatherAlert[];
}
const MIN_COVERAGE_HOURS = 18;
const r1 = (n: number): number => Math.round(n * 10) / 10;

/** The alerts the rules give for the next 24 hours after `now`. Pure and deterministic. */
export function evaluateWeather(hours: readonly WeatherHour[], settings: readonly RuleSetting[], now: Date): WeatherEvaluation {
  const from = new Date(Math.floor(now.getTime() / 3_600_000) * 3_600_000 + 3_600_000); // the first full hour after now
  const to = new Date(from.getTime() + 24 * 3_600_000);
  const win = hours.filter((h) => Date.parse(h.time) >= from.getTime() && Date.parse(h.time) < to.getTime());
  const window = { from: from.toISOString(), to: to.toISOString() };
  if (win.length < MIN_COVERAGE_HOURS) return { window, hoursInWindow: win.length, covered: false, summary: null, alerts: [] };
  const rainMm = r1(win.reduce((s, h) => s + h.precipMm, 0));
  const maxTempC = Math.max(...win.map((h) => h.tempC));
  const minTempC = Math.min(...win.map((h) => h.tempC));
  const maxWindKmh = Math.max(...win.map((h) => h.windKmh));
  const alerts: WeatherAlert[] = [];
  const on = (code: WeatherRuleCode): RuleSetting | undefined => settings.find((s) => s.code === code && s.enabled);
  const base = { from: window.from, to: window.to };
  const span = `${win.length} forecast hours from ${window.from.slice(0, 16)}Z to ${window.to.slice(0, 16)}Z`;
  const rain = on('RAIN_24H');
  if (rain && rainMm >= rain.threshold)
    alerts.push({
      code: 'RAIN_24H',
      severity: rainMm >= 64.5 ? 'HIGH' : rainMm >= 15.6 ? 'MEDIUM' : 'LOW',
      title: `Rain expected: ${rainMm} mm in 24 hours`,
      detail: `The forecast adds up to ${rainMm} mm of rain (rule: ${rain.threshold} mm or more) over ${span}.`,
      value: rainMm,
      threshold: rain.threshold,
      advisory: `Rain of about ${rainMm} mm is forecast in the next 24 hours. Do not spray pesticides or apply fertilizer on the field before it; cover bagged stock and keep godown doors shut.`,
      ...base,
    });
  const heat = on('HEAT');
  if (heat && maxTempC >= heat.threshold)
    alerts.push({
      code: 'HEAT',
      severity: maxTempC >= heat.threshold + 5 ? 'HIGH' : 'MEDIUM',
      title: `Heat expected: up to ${r1(maxTempC)} °C`,
      detail: `The forecast reaches ${r1(maxTempC)} °C (rule: ${heat.threshold} °C or more) over ${span}.`,
      value: r1(maxTempC),
      threshold: heat.threshold,
      advisory: `Very hot weather (up to ${r1(maxTempC)} °C) is forecast. Spray in the early morning or evening only, irrigate the crop, and keep seed and pesticide stock out of the sun.`,
      ...base,
    });
  const cold = on('COLD');
  if (cold && minTempC <= cold.threshold)
    alerts.push({
      code: 'COLD',
      severity: minTempC <= cold.threshold - 2 ? 'HIGH' : 'MEDIUM',
      title: `Cold expected: down to ${r1(minTempC)} °C`,
      detail: `The forecast falls to ${r1(minTempC)} °C (rule: ${cold.threshold} °C or less) over ${span}.`,
      value: r1(minTempC),
      threshold: cold.threshold,
      advisory: `Cold weather (down to ${r1(minTempC)} °C) is forecast. Protect young plants and nurseries from frost, and keep liquid products that can freeze indoors.`,
      ...base,
    });
  const wind = on('WIND_SPRAY');
  if (wind && maxWindKmh >= wind.threshold)
    alerts.push({
      code: 'WIND_SPRAY',
      severity: maxWindKmh >= 40 ? 'HIGH' : 'MEDIUM',
      title: `Strong wind: up to ${r1(maxWindKmh)} km/h`,
      detail: `The forecast reaches ${r1(maxWindKmh)} km/h (rule: ${wind.threshold} km/h or more) over ${span}.`,
      value: r1(maxWindKmh),
      threshold: wind.threshold,
      advisory: `Strong wind (up to ${r1(maxWindKmh)} km/h) is forecast. Avoid spraying: the spray drifts to other fields and is wasted.`,
      ...base,
    });
  return {
    window,
    hoursInWindow: win.length,
    covered: true,
    summary: { rainMm, maxTempC: r1(maxTempC), minTempC: r1(minTempC), maxWindKmh: r1(maxWindKmh) },
    alerts,
  };
}
