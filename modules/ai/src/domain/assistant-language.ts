// M15 assistant languages: only en, hi, mr, ja are approved. Pure, no I/O. Money is always INR with Indian grouping, in every language.
export const APPROVED_LANGUAGES = ['en', 'hi', 'mr', 'ja'] as const;
export type Lang = (typeof APPROVED_LANGUAGES)[number];

export const isLang = (x: unknown): x is Lang => typeof x === 'string' && (APPROVED_LANGUAGES as readonly string[]).includes(x);

const DEVANAGARI = /[\u0900-\u097F]/g;
const KANA = /[\u3040-\u30FF]/g;
const HAN = /[\u4E00-\u9FFF]/g;

// Marker words that separate Marathi from Hindi (both use Devanagari), and romanised Hindi from English.
const MARATHI_MARKERS = ['आहे', 'आहेत', 'नाही', 'काय', 'मला', 'तुम्ही', 'आणि', 'माझ्या', 'करा', 'झाले', 'कसे', 'किती', 'आम्ही', 'द्या', 'दाखवा'];
const HINDI_MARKERS = ['है', 'हैं', 'नहीं', 'क्या', 'मैं', 'और', 'कृपया', 'मुझे', 'का', 'की', 'को', 'दिखाओ', 'बताओ', 'करो', 'कितना'];
const HINGLISH = new Set([
  'hai',
  'hain',
  'nahi',
  'nahin',
  'kya',
  'kitna',
  'kitne',
  'kitni',
  'mera',
  'meri',
  'mujhe',
  'aaj',
  'batao',
  'dikhao',
  'karo',
  'chahiye',
  'bhai',
  'paisa',
  'wala',
  'kaise',
  'abhi',
  'kal',
  'dukaan',
  'kisan',
  'baki',
  'udhaar',
]);

const count = (t: string, re: RegExp): number => (t.match(re) ?? []).length;

export function detectLanguage(text: string, preferred?: string): Lang {
  const fallback: Lang = isLang(preferred) ? preferred : 'en';
  const dev = count(text, DEVANAGARI);
  const kana = count(text, KANA);
  const han = count(text, HAN);
  if (kana > 0 || (han > 0 && dev === 0)) return 'ja';
  if (dev > 0) {
    const words = text.split(/[\s,.;:!?।()]+/);
    const mr = words.filter((w) => MARATHI_MARKERS.includes(w)).length + (text.includes('ळ') ? 2 : 0);
    const hi = words.filter((w) => HINDI_MARKERS.includes(w)).length;
    if (mr > hi) return 'mr';
    if (hi > mr) return 'hi';
    return fallback === 'mr' ? 'mr' : 'hi';
  }
  const latin = text.toLowerCase().match(/[a-z]+/g) ?? [];
  if (latin.length === 0) return fallback;
  return latin.some((w) => HINGLISH.has(w)) ? 'hi' : 'en';
}

/** The requested language wins when it is approved and supported; otherwise what was detected; otherwise English. */
export function resolveLanguage(a: { requested?: string; detected?: string; supported: readonly string[] }): Lang {
  const ok = (x: string | undefined): x is Lang => isLang(x) && a.supported.includes(x);
  if (ok(a.requested)) return a.requested;
  if (ok(a.detected)) return a.detected;
  return 'en';
}

// ---- numbers and dates -------------------------------------------------------------------------------------------------------------------------------------
const DEVANAGARI_DIGITS = '०१२३४५६७८९';

/** ₹1,23,456.50 in every language. Local digits are optional and off by default; ja keeps ₹, never ¥ or ￥. */
export function formatInr(n: number, lang: Lang, opts: { localDigits?: boolean } = {}): string {
  if (!Number.isFinite(n)) return '—';
  const cents = Math.round(Math.abs(n) * 100);
  const whole = Math.floor(cents / 100).toString();
  const frac = cents % 100;
  const head = whole.slice(0, -3);
  const grouped = (head ? `${head.replace(/\B(?=(\d{2})+(?!\d))/g, ',')},` : '') + whole.slice(-3);
  let s = `${n < 0 && cents > 0 ? '-' : ''}₹${grouped}${frac ? `.${String(frac).padStart(2, '0')}` : ''}`;
  if (opts.localDigits && (lang === 'hi' || lang === 'mr')) s = s.replace(/\d/g, (d) => DEVANAGARI_DIGITS[Number(d)]!);
  return s;
}

const LOCALES: Readonly<Record<Lang, string>> = { en: 'en-IN', hi: 'hi-IN', mr: 'mr-IN', ja: 'ja-JP' };

export function formatDate(iso: string, lang: Lang, tz = 'Asia/Kolkata'): string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const d = new Date(dateOnly ? `${iso}T12:00:00Z` : iso); // a bare date has no time zone; noon keeps the day stable
  if (Number.isNaN(d.getTime())) return iso;
  const opts: Intl.DateTimeFormatOptions = dateOnly ? { dateStyle: 'medium', timeZone: 'UTC' } : { dateStyle: 'medium', timeZone: tz };
  return new Intl.DateTimeFormat(LOCALES[lang], opts).format(d);
}

// ---- identifiers ----------------------------------------------------------------------------------------------------------------------------------------------
const ID_RE = new RegExp(
  [
    '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}', // UUID
    '\\b\\d{2}[A-Z]{5}\\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\\b', // GSTIN
    '\\b[A-Z0-9]{2,}(?:[-/_][A-Z0-9]+)+\\b', // SKU, invoice and document numbers such as INV-2026-0042
    '\\b[A-Z]{2,5}\\d{3,}\\b', // codes such as SKU12345
  ].join('|'),
  'g',
);

/** Replaces codes with neutral tokens so a translation step cannot alter them; `restore` puts them back. */
export function preserveIdentifiers(text: string): { masked: string; restore: (t: string) => string } {
  const found: string[] = [];
  const masked = text.replace(ID_RE, (m) => {
    found.push(m);
    return `⟦${found.length - 1}⟧`;
  });
  return { masked, restore: (t) => t.replace(/⟦\s*(\d+)\s*⟧/g, (whole, i: string) => found[Number(i)] ?? whole) };
}

// ---- prompt and fallback text ------------------------------------------------------------------------------------------------------------------------------
const NAMES: Readonly<Record<Lang, string>> = { en: 'English', hi: 'Hindi (Devanagari script)', mr: 'Marathi (Devanagari script)', ja: 'Japanese' };

export function languageInstruction(lang: Lang): string {
  return `Reply in ${NAMES[lang]}. Keep product names, codes, invoice numbers, GSTIN and IDs exactly as given, unchanged. Write money as INR with the rupee sign and Indian grouping (for example ₹1,23,456.50), never as yen or dollars.`;
}

export type FallbackKind = 'refusal' | 'clarification' | 'unavailable';

const FALLBACKS: Readonly<Record<Lang, Readonly<Record<FallbackKind, string>>>> = {
  en: {
    refusal: 'Sorry, I cannot help with that request.',
    clarification: 'Could you tell me a little more so I can help?',
    unavailable: 'The assistant is not available right now. Please try again in a little while.',
  },
  hi: {
    refusal: 'क्षमा करें, मैं इस अनुरोध में मदद नहीं कर सकता।',
    clarification: 'कृपया थोड़ा और बताइए ताकि मैं मदद कर सकूँ।',
    unavailable: 'सहायक अभी उपलब्ध नहीं है। कृपया थोड़ी देर बाद फिर कोशिश करें।',
  },
  mr: {
    refusal: 'क्षमस्व, मी या विनंतीमध्ये मदत करू शकत नाही.',
    clarification: 'कृपया थोडी अधिक माहिती सांगा म्हणजे मी मदत करू शकेन.',
    unavailable: 'सहाय्यक सध्या उपलब्ध नाही. कृपया थोड्या वेळाने पुन्हा प्रयत्न करा.',
  },
  ja: {
    refusal: '申し訳ありませんが、そのご依頼にはお応えできません。',
    clarification: 'お手伝いするために、もう少し詳しく教えてください。',
    unavailable: 'アシスタントは現在ご利用いただけません。しばらくしてからもう一度お試しください。',
  },
};

export const fallbackMessage = (kind: FallbackKind, lang: Lang): string => FALLBACKS[lang][kind];
