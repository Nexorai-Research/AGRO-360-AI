// M12 pure rules: dates, attendance classification, leave days, geo distance, masking. No database, no clock.

export const ISO_RE = /^\d{4}-\d{2}-\d{2}$/;
export const PERIOD_RE = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'] as const;
export const WEEKDAYS = DAYS;

const utc = (d: string): number => Date.parse(`${d}T00:00:00Z`);
export const addDays = (d: string, n: number): string => new Date(utc(d) + n * 86_400_000).toISOString().slice(0, 10);
export const weekdayOf = (d: string): (typeof DAYS)[number] => DAYS[new Date(utc(d)).getUTCDay()]!;
export const daysBetween = (from: string, to: string): number => Math.round((utc(to) - utc(from)) / 86_400_000) + 1;
export function eachDay(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
export function periodRange(period: string): { from: string; to: string; days: number } {
  if (!PERIOD_RE.test(period)) throw new RangeError('period must be YYYY-MM');
  const y = Number(period.slice(0, 4));
  const m = Number(period.slice(5, 7));
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${period}-01`, to: `${period}-${String(days).padStart(2, '0')}`, days };
}

/** Days of a leave that count against the balance: weekly-off days inside the range are not leave. A half day is 0.5 and needs a single date. */
export function leaveDays(from: string, to: string, half: boolean, weeklyOff: readonly string[]): number {
  if (to < from) throw new RangeError('to is before from');
  if (half) {
    if (from !== to) throw new RangeError('a half day is a single date');
    return weeklyOff.includes(weekdayOf(from)) ? 0 : 0.5;
  }
  return eachDay(from, to).filter((d) => !weeklyOff.includes(weekdayOf(d))).length;
}
export const rangesOverlap = (aFrom: string, aTo: string, bFrom: string, bTo: string): boolean => aFrom <= bTo && bFrom <= aTo;

export type DayStatus = 'PRESENT' | 'HALF_DAY' | 'ABSENT';
/** Minutes worked in a day -> status, by the franchise's two thresholds. */
export function classifyDay(workedMinutes: number, halfDayMinutes: number, absentMinutes: number): DayStatus {
  if (workedMinutes < absentMinutes) return 'ABSENT';
  if (workedMinutes < halfDayMinutes) return 'HALF_DAY';
  return 'PRESENT';
}
export const minutesBetween = (a: Date, b: Date): number => Math.max(0, Math.round((b.getTime() - a.getTime()) / 60_000));

/** Great-circle distance in metres. */
export function distanceMeters(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6_371_000;
  const rad = (x: number): number => (x * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.min(1, Math.sqrt(h))));
}
export const withinFence = (d: number, meters: number): boolean => d <= meters;

export const last4 = (s: string): string => s.replace(/\s+/g, '').slice(-4);
/** "XXXXXX1234" style mask of a stored last-four. */
export const maskTail = (l4: string | null): string | null => (l4 ? `••••${l4}` : null);

/** Whether a local time string HH:MM has passed on a given ISO instant (IST). Used by the missed-checkout sweep. */
export function istClock(now: Date): { date: string; hm: string } {
  const t = new Date(now.getTime() + 5.5 * 3_600_000);
  return { date: t.toISOString().slice(0, 10), hm: t.toISOString().slice(11, 16) };
}
