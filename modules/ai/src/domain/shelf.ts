// UC-G16 camera-assisted shelf stock estimation, pure part: reading what the vision model answered, and comparing the estimate with the system stock. The result is a variance SUGGESTION only;
// nothing here (or anywhere in this use case) changes stock. A person counts and a different person approves in Purchases/Inventory as for any stock count.

export interface ShelfCandidate {
  id: string;
  name: string;
}
export interface ShelfEstimate {
  /** The catalogue product the model matched (always one of the candidates sent), or null when it saw something it could not match. */
  skuId: string | null;
  label: string;
  count: number;
  confidence: number;
}

/** Reads the model's text: a JSON array (possibly inside a code fence) of {id|name, count, confidence}. Entries that are not usable are dropped and counted; an id that was not offered is treated as unmatched. */
export function parseShelfReply(text: string, candidates: readonly ShelfCandidate[]): { estimates: ShelfEstimate[]; dropped: number } {
  const m = /\[[\s\S]*\]/.exec(text);
  if (!m) return { estimates: [], dropped: 0 };
  let arr: unknown;
  try {
    arr = JSON.parse(m[0]);
  } catch {
    return { estimates: [], dropped: 0 };
  }
  if (!Array.isArray(arr)) return { estimates: [], dropped: 0 };
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const byName = new Map(candidates.map((c) => [c.name.trim().toLowerCase(), c]));
  const merged = new Map<string, ShelfEstimate>();
  const loose: ShelfEstimate[] = [];
  let dropped = 0;
  for (const raw of arr.slice(0, 200)) {
    const o = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : null;
    const count = o ? Number(o.count) : NaN;
    const conf = o ? Number(o.confidence) : NaN;
    if (!o || !Number.isInteger(count) || count < 0 || count > 100000 || !Number.isFinite(conf) || conf < 0 || conf > 1) {
      dropped++;
      continue;
    }
    const c = (typeof o.id === 'string' ? byId.get(o.id) : undefined) ?? (typeof o.name === 'string' ? byName.get(o.name.trim().toLowerCase()) : undefined);
    if (!c) {
      loose.push({ skuId: null, label: typeof o.name === 'string' ? o.name.slice(0, 80) : 'unknown item', count, confidence: conf });
      continue;
    }
    const prev = merged.get(c.id);
    // the same product seen twice (two rows of a rack): the counts add, the confidence is the lower of the two
    merged.set(
      c.id,
      prev ? { ...prev, count: prev.count + count, confidence: Math.min(prev.confidence, conf) } : { skuId: c.id, label: c.name, count, confidence: conf },
    );
  }
  return { estimates: [...merged.values(), ...loose], dropped };
}

export type ShelfFlag = 'MATCH' | 'SHORT' | 'OVER' | 'LOW_CONFIDENCE' | 'NOT_SEEN' | 'UNMATCHED';
export interface ShelfRow {
  skuId: string | null;
  name: string;
  estimated: number | null;
  confidence: number | null;
  systemQty: number | null;
  variance: number | null;
  flag: ShelfFlag;
}
export const SHELF_MIN_CONFIDENCE = 0.6;
/** A difference of up to 10 percent of the system quantity (at least 1 unit) is within what a photo can tell. */
export const tolerance = (systemQty: number): number => Math.max(1, Math.ceil(systemQty * 0.1));

export function compareShelf(estimates: readonly ShelfEstimate[], system: readonly { skuId: string; name: string; qty: number }[]): ShelfRow[] {
  const sys = new Map(system.map((s) => [s.skuId, s]));
  const rows: ShelfRow[] = [];
  const seen = new Set<string>();
  for (const e of estimates) {
    if (!e.skuId || !sys.has(e.skuId)) {
      rows.push({ skuId: null, name: e.label, estimated: e.count, confidence: e.confidence, systemQty: null, variance: null, flag: 'UNMATCHED' });
      continue;
    }
    const s = sys.get(e.skuId)!;
    seen.add(e.skuId);
    const variance = e.count - s.qty;
    const flag: ShelfFlag =
      e.confidence < SHELF_MIN_CONFIDENCE ? 'LOW_CONFIDENCE' : Math.abs(variance) <= tolerance(s.qty) ? 'MATCH' : variance < 0 ? 'SHORT' : 'OVER';
    rows.push({ skuId: s.skuId, name: s.name, estimated: e.count, confidence: e.confidence, systemQty: s.qty, variance, flag });
  }
  // stock the system has but the photo did not show: no figure is made up for it
  for (const s of system)
    if (!seen.has(s.skuId)) rows.push({ skuId: s.skuId, name: s.name, estimated: null, confidence: null, systemQty: s.qty, variance: null, flag: 'NOT_SEEN' });
  return rows;
}

/** Products worth a physical count: a difference beyond tolerance that the model was sure enough about. */
export const countCandidates = (rows: readonly ShelfRow[]): string[] =>
  rows.filter((r) => r.skuId && (r.flag === 'SHORT' || r.flag === 'OVER')).map((r) => r.skuId!);

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
