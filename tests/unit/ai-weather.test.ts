import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DomainError } from '#kernel';
import { cleanHours, defaultSettings, evaluateWeather, parseOpenMeteo, ruleDef } from '#ai';
import type { RuleSetting, WeatherHour } from '#ai';

// UC-257 weather alerts: the rules, the cleaning of a forecast and the alerts. Pure, no network, no database.
const NOW = new Date('2026-11-12T10:20:00Z'); // the window is 11:00Z to 11:00Z the next day
const refused = (fn: () => unknown, code: string) => assert.throws(fn, (e: unknown) => e instanceof DomainError && e.code === code, code);
/** 48 clean hours from 00:00Z of the day, each with the same weather unless overridden by hour. */
const hours = (over: (h: number) => Partial<WeatherHour> = () => ({})): WeatherHour[] =>
  Array.from({ length: 48 }, (_, i) => ({
    time: new Date(Date.UTC(2026, 10, 12, i)).toISOString(),
    precipMm: 0,
    tempC: 28,
    windKmh: 8,
    ...over(i),
  }));
const ev = (hs: WeatherHour[], settings: RuleSetting[] = defaultSettings(), now = NOW) => evaluateWeather(hs, settings, now);

test('a calm forecast gives no alert and the figures of the next 24 hours', () => {
  const r = ev(hours());
  assert.equal(r.covered, true);
  assert.equal(r.hoursInWindow, 24);
  assert.deepEqual(r.alerts, []);
  assert.deepEqual(r.summary, { rainMm: 0, maxTempC: 28, minTempC: 28, maxWindKmh: 8 });
  assert.equal(r.window.from, '2026-11-12T11:00:00.000Z');
  assert.equal(r.window.to, '2026-11-13T11:00:00.000Z');
});

test('rain: the forecast adds up over the window only; the severity follows the IMD classes; the alert quotes the real figure and the window', () => {
  // 1 mm an hour from 12:00 for 6 hours = 6 mm; rain after the window and before it do not count
  const r = ev(hours((h) => (h >= 12 && h < 18 ? { precipMm: 1 } : h === 5 || h === 40 ? { precipMm: 50 } : {})));
  const a = r.alerts.find((x) => x.code === 'RAIN_24H')!;
  assert.equal(a.value, 6);
  assert.equal(a.severity, 'LOW');
  assert.match(a.detail, /6 mm/);
  assert.match(a.detail, /2026-11-12T11:00Z to 2026-11-13T11:00Z/);
  assert.match(a.advisory, /Do not spray/);
  const mid = ev(hours((h) => (h >= 12 && h < 18 ? { precipMm: 3 } : {}))).alerts[0]!; // 18 mm
  assert.deepEqual([mid.value, mid.severity], [18, 'MEDIUM']);
  const heavy = ev(hours((h) => (h >= 12 && h < 14 ? { precipMm: 40 } : {}))).alerts[0]!; // 80 mm
  assert.deepEqual([heavy.value, heavy.severity], [80, 'HIGH']);
  // exactly the threshold fires, just under does not
  assert.equal(ev(hours((h) => (h === 12 ? { precipMm: 2.5 } : {}))).alerts.length, 1);
  assert.equal(ev(hours((h) => (h === 12 ? { precipMm: 2.4 } : {}))).alerts.length, 0);
});

test('heat, cold and wind: at the threshold they fire, five degrees above (two below) is severe, and each says what the forecast reaches', () => {
  const heat = ev(hours((h) => (h === 15 ? { tempC: 41 } : {}))).alerts;
  assert.deepEqual(
    heat.map((x) => [x.code, x.severity, x.value]),
    [['HEAT', 'MEDIUM', 41]],
  );
  assert.equal(ev(hours((h) => (h === 15 ? { tempC: 45 } : {}))).alerts[0]!.severity, 'HIGH');
  assert.equal(ev(hours((h) => (h === 15 ? { tempC: 39.9 } : {}))).alerts.length, 0);
  const cold = ev(hours((h) => (h === 20 ? { tempC: 3 } : {}))).alerts;
  assert.deepEqual(
    cold.map((x) => [x.code, x.severity, x.value]),
    [['COLD', 'MEDIUM', 3]],
  );
  assert.equal(ev(hours((h) => (h === 20 ? { tempC: 2 } : {}))).alerts[0]!.severity, 'HIGH');
  assert.equal(ev(hours((h) => (h === 20 ? { tempC: 4.1 } : {}))).alerts.length, 0);
  const wind = ev(hours((h) => (h === 14 ? { windKmh: 25 } : {}))).alerts;
  assert.deepEqual(
    wind.map((x) => [x.code, x.severity, x.value]),
    [['WIND_SPRAY', 'MEDIUM', 25]],
  );
  assert.equal(ev(hours((h) => (h === 14 ? { windKmh: 45 } : {}))).alerts[0]!.severity, 'HIGH');
});

test('a franchise can switch a rule off or move its threshold; a rule that is off never fires', () => {
  const rainy = hours((h) => (h === 12 ? { precipMm: 5 } : {}));
  const off = defaultSettings().map((s) => (s.code === 'RAIN_24H' ? { ...s, enabled: false } : s));
  assert.equal(ev(rainy, off).alerts.length, 0);
  const strict = defaultSettings().map((s) => (s.code === 'RAIN_24H' ? { ...s, threshold: 10 } : s));
  assert.equal(ev(rainy, strict).alerts.length, 0);
  const lenient = defaultSettings().map((s) => (s.code === 'RAIN_24H' ? { ...s, threshold: 5 } : s));
  assert.equal(ev(rainy, lenient).alerts.length, 1);
  assert.match(ev(rainy, lenient).alerts[0]!.detail, /rule: 5 mm or more/);
});

test('a forecast that does not cover the next 24 hours well gives NO alert and no figures, however bad the hours it has look', () => {
  const stormy = hours((h) => ({ precipMm: 90, tempC: 50, windKmh: 80 + h })); // every hour is extreme
  const until = (end: string) => stormy.filter((h) => Date.parse(h.time) < Date.parse(end));
  // the window is 11:00Z to 11:00Z: ending at 19:00Z gives 8 hours of it
  const short = ev(until('2026-11-12T19:00:00Z'));
  assert.deepEqual([short.covered, short.hoursInWindow, short.alerts, short.summary], [false, 8, [], null]);
  assert.equal(ev([]).covered, false);
  // 18 hours of the window is enough, 17 is not
  assert.equal(ev(until('2026-11-13T05:00:00Z')).covered, true); // 11:00Z..04:00Z = 18 hours
  assert.equal(ev(until('2026-11-13T04:00:00Z')).covered, false); // 17 hours
  assert.ok(ev(until('2026-11-13T05:00:00Z')).alerts.length > 0, 'with enough hours the same weather does alert');
});

test('cleaning: unreadable, impossible and duplicate hours are dropped and counted, never repaired; the rest is sorted by time', () => {
  const good = { time: '2026-11-12T12:00:00Z', precipMm: 1, tempC: 30, windKmh: 5 };
  const r = cleanHours([
    { ...good, time: '2026-11-12T13:00:00Z' },
    good,
    { ...good }, // duplicate instant
    { ...good, time: 'not a time' },
    { ...good, time: '2026-11-12T14:00:00Z', precipMm: -1 },
    { ...good, time: '2026-11-12T15:00:00Z', precipMm: 501 },
    { ...good, time: '2026-11-12T16:00:00Z', tempC: 70 },
    { ...good, time: '2026-11-12T17:00:00Z', windKmh: Number.NaN },
    { ...good, time: '2026-11-12T18:00:00Z', tempC: null },
    { ...good, time: '2026-11-12T19:00:00Z', tempC: '30' },
    null,
    'x',
  ]);
  assert.deepEqual(
    r.hours.map((h) => h.time),
    ['2026-11-12T12:00:00.000Z', '2026-11-12T13:00:00.000Z'],
  );
  assert.equal(r.dropped, 10);
});

test('Open-Meteo answer: parallel arrays become hours (times are UTC), a body of another shape is refused whole', () => {
  const body = {
    hourly: {
      time: ['2026-11-12T10:00', '2026-11-12T11:00', '2026-11-12T12:00'],
      precipitation: [0, 1.2, null],
      temperature_2m: [30.1, 31, 32],
      wind_speed_10m: [5, 6, 7],
    },
  };
  const r = parseOpenMeteo(body);
  assert.deepEqual(
    r.hours.map((h) => [h.time, h.precipMm, h.tempC, h.windKmh]),
    [
      ['2026-11-12T10:00:00.000Z', 0, 30.1, 5],
      ['2026-11-12T11:00:00.000Z', 1.2, 31, 6],
    ],
  );
  assert.equal(r.dropped, 1, 'the hour with no precipitation figure is dropped, not filled with zero');
  for (const bad of [
    null,
    {},
    { hourly: {} },
    { hourly: { time: [], precipitation: [], temperature_2m: [], wind_speed_10m: [] } },
    { hourly: { ...body.hourly, precipitation: [0] } },
    'rain',
    [],
  ])
    refused(() => parseOpenMeteo(bad), 'WEATHER_UNREADABLE');
});

test('the rules are the four known ones, each with a basis; an unknown rule is refused', () => {
  assert.deepEqual(
    defaultSettings().map((s) => [s.code, s.threshold, s.enabled]),
    [
      ['RAIN_24H', 2.5, true],
      ['HEAT', 40, true],
      ['COLD', 4, true],
      ['WIND_SPRAY', 20, true],
    ],
  );
  assert.ok(ruleDef('HEAT').basis.length > 10);
  refused(() => ruleDef('HAIL'), 'VALIDATION_FAILED');
});
