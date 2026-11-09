// M13 dashboard tiles (D2906 section 4): value, period, last refresh and a link to the underlying report. A tile whose data is unavailable says so
// ("insufficient data"); it never shows a made-up number. UC-223 says "no data shows zero with an empty-state hint", D2906 says "insufficient data": both are kept apart here
// - `NO_ACTIVITY` is a real zero (the source answered, nothing happened) and `INSUFFICIENT_DATA` means the source could not answer (M13-OD-05).
export type TileState = 'OK' | 'NO_ACTIVITY' | 'INSUFFICIENT_DATA';
export interface Tile {
  id: string;
  label: string;
  state: TileState;
  /** Decimal string so money never passes through floating point. null unless state is OK or NO_ACTIVITY. */
  value: string | null;
  period: { from: string; to: string };
  asOf: string;
  /** API path of the report that this tile summarizes (drill-down). */
  link: string;
  hint: string | null;
}

export interface TileInput {
  id: string;
  label: string;
  /** undefined / null = the source could not answer; a string = the answer. */
  value: string | null | undefined;
  period: { from: string; to: string };
  asOf: string;
  link: string;
}

export function makeTile(i: TileInput): Tile {
  if (i.value === undefined || i.value === null || !/^-?\d+(\.\d+)?$/.test(i.value))
    return { ...base(i), state: 'INSUFFICIENT_DATA', value: null, hint: 'Insufficient data for this period.' };
  const zero = /^-?0+(\.0+)?$/.test(i.value);
  return { ...base(i), state: zero ? 'NO_ACTIVITY' : 'OK', value: i.value, hint: zero ? 'No activity in this period.' : null };
}
const base = (i: TileInput) => ({ id: i.id, label: i.label, period: i.period, asOf: i.asOf, link: i.link });

/** Tiles a user may see. A tile that needs a permission the user lacks is left out entirely, not shown blank. */
export function allowedTiles<T extends { permission: string }>(tiles: readonly T[], permissions: readonly string[]): T[] {
  const has = new Set(permissions);
  return tiles.filter((t) => has.has(t.permission));
}
