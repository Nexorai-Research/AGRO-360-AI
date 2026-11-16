// Pure helpers for the assistant's voice and reply preferences: which browser voice reads a reply, how fast, what the person chose (remembered on this device),
// and how the "Replies: Short / Normal / Detailed" choice maps to what the server stores. No DOM here; the storage is passed in or the page's localStorage is used.
export const RATE_MIN = 0.7;
export const RATE_MAX = 1.4;
export const RATE_KEY = 'agro360.voice.rate';
export const NAME_KEY = 'agro360.voice.name';
export const SPEEDS = [0.8, 1, 1.2, 1.4];

/** A speed kept inside 0.7..1.4; anything that is not a number is the normal speed 1. */
export function clampRate(x) {
  const n = x === null || x === undefined || (typeof x === 'string' && x.trim() === '') ? NaN : Number(x);
  if (!Number.isFinite(n)) return 1;
  return Math.min(RATE_MAX, Math.max(RATE_MIN, n));
}

const norm = (tag) =>
  String(tag ?? '')
    .replace(/_/g, '-')
    .toLowerCase();
const primary = (tag) => norm(tag).split('-')[0];

/** The voices that can read this language: the exact language first, then the same primary language (hi-IN also offers a plain "hi" voice). Local voices come first in each group. */
export function voicesFor(voices, tag) {
  const want = norm(tag);
  const lang = primary(tag);
  if (!lang || !Array.isArray(voices)) return [];
  const rank = (v) => (norm(v.lang) === want ? 0 : 2) + (v.localService ? 0 : 1);
  return voices
    .filter((v) => v && typeof v.name === 'string' && primary(v.lang) === lang)
    .map((v, i) => ({ v, i }))
    .sort((a, b) => rank(a.v) - rank(b.v) || a.i - b.i)
    .map((x) => x.v);
}

/**
 * The voice to speak with: the person's choice if it can read this language, else an exact language match (a device voice before a network one), else a voice of the same
 * primary language, else null (the browser's own default for the utterance language).
 */
export function pickVoice(voices, tag, preferredName) {
  const list = voicesFor(voices, tag);
  if (!list.length) return null;
  if (preferredName) {
    const own = list.find((v) => v.name === preferredName);
    if (own) return own;
  }
  return list[0];
}

const store = (s) => {
  if (s) return s;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};
/** What the person chose on this device: { rate, name }. Storage that is missing, blocked or holds rubbish gives the defaults. */
export function loadVoicePrefs(storage) {
  let rate = 1;
  let name = '';
  try {
    const s = store(storage);
    rate = clampRate(s?.getItem(RATE_KEY) ?? 1);
    name = String(s?.getItem(NAME_KEY) ?? '');
  } catch {
    /* blocked storage: defaults */
  }
  return { rate, name };
}
/** Remembers a choice (`rate` and/or `name`); a failure is ignored. */
export function saveVoicePrefs(patch, storage) {
  try {
    const s = store(storage);
    if (!s) return;
    if (patch.rate !== undefined) s.setItem(RATE_KEY, String(clampRate(patch.rate)));
    if (patch.name !== undefined) s.setItem(NAME_KEY, String(patch.name));
  } catch {
    /* not remembered */
  }
}

/** Reply length: the value the server stores and the words the person sees. */
export const VERBOSITY = [
  ['short', 'Short'],
  ['normal', 'Normal'],
  ['detailed', 'Detailed'],
];
export const isVerbosity = (v) => VERBOSITY.some(([k]) => k === v);
/** From the answer of GET /assistant/memory: 'short' | 'normal' | 'detailed', 'normal' when nothing is stored, null when the answer is not a memory list at all. */
export function verbosityFrom(memory) {
  if (!memory || !Array.isArray(memory.items)) return null;
  const hit = memory.items.find((i) => i && i.key === 'verbosity');
  return hit && isVerbosity(hit.value) ? hit.value : 'normal';
}
/** The body of PUT /assistant/memory/verbosity, or null for a value that is not allowed. */
export const verbosityBody = (value) => (isVerbosity(value) ? { value } : null);
