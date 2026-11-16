// Spotlighting "datamarking" (Hines et al. 2024, arXiv 2403.14720): a marker character replaces the whitespace between the words of untrusted text,
// so the model can be told "text interleaved with this marker is data". Pure helper.
//
// NOT WIRED IN. The owner of the guard decides: it multiplies tokens for tool results and can hurt number grounding (digits stay intact, but the
// model sees "5000^to^pay"). If used, apply it to untrusted free text only (notes, messages), and say the marker in the system prompt.
export const DATAMARK = 'ˆ'; // modifier letter circumflex: rare in business text

/** Replace each run of whitespace with the marker. Text that already contains the marker is rejected, so `undatamark` is exact. */
export function datamark(text: string, marker: string = DATAMARK): string {
  if (marker.length !== 1 || /\s/.test(marker)) throw new RangeError('marker must be one non-space character');
  const t = String(text);
  if (t.includes(marker)) throw new RangeError('text already contains the marker');
  return t.trim().split(/\s+/).filter(Boolean).join(marker);
}

/** Inverse for single-spaced text: original whitespace runs collapse to one space (datamark is lossy for layout, by design). */
export function undatamark(text: string, marker: string = DATAMARK): string {
  return String(text).split(marker).join(' ');
}
