// Devices (UC-G15 weighing scale, UC-G18 electronic shelf labels, D3404). A device reading becomes an event that a validated command may use; a device never changes stock or money by itself.
// Pure rules: unit conversion, when a scale reading may be used, and the comparison of what a label shows with what the price list says.
import { dec, toFixed } from '#kernel';

export type WeightUnit = 'mg' | 'g' | 'kg' | 't' | 'ml' | 'l';
/** Factors to the smaller unit of the same family (g for mass, ml for volume). */
const TO_SMALL: Record<WeightUnit, { family: 'mass' | 'volume'; f: bigint }> = {
  mg: { family: 'mass', f: 1n }, // 1 mg = 0.001 g, handled with a scale of 1000 below
  g: { family: 'mass', f: 1000n },
  kg: { family: 'mass', f: 1_000_000n },
  t: { family: 'mass', f: 1_000_000_000n },
  ml: { family: 'volume', f: 1000n },
  l: { family: 'volume', f: 1_000_000n },
};
export const isUnit = (u: unknown): u is WeightUnit => typeof u === 'string' && u in TO_SMALL;

/**
 * Converts a quantity between units of the same family exactly (integer arithmetic on micro-units, no floating point). Returns null across families (kg to litres has no meaning without a
 * density, and the system does not guess).
 */
export function convert(qty: string, from: WeightUnit, to: WeightUnit): string | null {
  const a = TO_SMALL[from];
  const b = TO_SMALL[to];
  if (a.family !== b.family) return null;
  const v = dec(qty); // micro-units (6 decimals)
  const scaled = (v * a.f) / b.f;
  return toFixed(scaled, 6);
}

export interface ReadingIn {
  gross: string;
  tare: string;
  unit: WeightUnit;
  stable: boolean;
  manual: boolean;
  reason?: string | null;
}
export interface Calibration {
  legalForTrade: boolean;
  due: string | null;
}
export type ReadingVerdict =
  { ok: true; net: string } | { ok: false; code: 'UNSTABLE' | 'NEGATIVE_NET' | 'CALIBRATION_OVERDUE' | 'MANUAL_NEEDS_REASON'; message: string };
/** Capture only a stable reading; net = gross less tare; a trade scale past its calibration date cannot be used to sell; a typed-in weight needs a reason (and the permission, checked by the caller). */
export function checkReading(r: ReadingIn, cal: Calibration, today: string): ReadingVerdict {
  if (r.manual && (r.reason ?? '').trim().length < 5)
    return { ok: false, code: 'MANUAL_NEEDS_REASON', message: 'a weight typed by hand needs a reason of at least 5 characters' };
  if (!r.manual && !r.stable) return { ok: false, code: 'UNSTABLE', message: 'the reading is not stable yet; wait for the scale to settle' };
  if (cal.legalForTrade && (!cal.due || cal.due < today))
    return {
      ok: false,
      code: 'CALIBRATION_OVERDUE',
      message: `the scale calibration was due ${cal.due ?? '(never recorded)'}; it cannot be used to sell by weight`,
    };
  const net = dec(r.gross) - dec(r.tare);
  if (net <= 0n) return { ok: false, code: 'NEGATIVE_NET', message: 'the weight after tare is zero or negative' };
  return { ok: true, net: toFixed(net, 6) };
}

/** Labels whose confirmed price differs from what the price list says now need an update; a label that confirmed the wanted price is in sync. */
export function labelState(shown: string | null, wanted: string | null): 'SYNCED' | 'PENDING' {
  return shown !== null && wanted !== null && dec(shown) === dec(wanted) ? 'SYNCED' : 'PENDING';
}
