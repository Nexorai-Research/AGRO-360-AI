// Argument provenance for data-changing assistant tools (CaMeL / plan-then-execute idea, Debenedetti et al. 2025, arXiv 2503.18813):
// the VALUES of a command tool call must come from what the PERSON typed in this conversation, never from retrieved data
// (a customer note, a tool result). Pure and dependency free; no I/O.
//
// Decision for the caller (the owner of assistant-harden.ts): this module only reports. The caller chooses whether an ungrounded
// call is refused, or kept but forced through an extra, explicit confirmation that names the ungrounded fields. Recommended: force
// confirmation first (low cost for a false positive), refuse only for record_payment amount / add_customer mobile.
//
// Trade-off (false positives vs. missed attacks): matching is deliberately literal, so an honest call can be flagged when the model
// converts script (a Hindi name typed in Devanagari but written in Latin), expands a nickname, or rounds an amount. We accept that:
// a flag costs one extra confirmation, a missed injected amount costs money. In the other direction this does NOT stop an attack whose
// payload the person also typed, nor a tool call that re-orders genuine values (e.g. the right amount for the wrong customer, which
// is why customerId must come from a lookup). It checks values, not intent.

export interface ProvenanceResult {
  ok: boolean;
  ungrounded: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ---- normalisation ------------------------------------------------------------------------------------------------------------------------------------------
/** Devanagari digits to ASCII, NFKC (full-width forms), lower case. */
function norm(s: string): string {
  return s
    .normalize('NFKC')
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x0966))
    .toLowerCase();
}

const joined = (texts: string[]): string => texts.map((t) => norm(String(t ?? ''))).join('\n');
const tokens = (s: string): string[] => s.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

const WORD_NUM: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  hundred: 100,
};
const MULT: Readonly<Record<string, number>> = {
  k: 1e3,
  thousand: 1e3,
  hazar: 1e3,
  hazaar: 1e3,
  hajar: 1e3,
  हज़ार: 1e3,
  हजार: 1e3,
  lakh: 1e5,
  lac: 1e5,
  lakhs: 1e5,
  लाख: 1e5,
  crore: 1e7,
  करोड़: 1e7,
};

/** Every amount the person's text can mean: "5,000", "5000", "₹5,000", "1,00,000", "5k", "5 thousand", "five thousand", "2.5 lakh". */
function amountsIn(text: string): number[] {
  const out: number[] = [];
  const t = text.replace(/(\d),(?=\d)/g, '$1'); // Western and Indian grouping
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*([\p{L}़]+)?/gu)) {
    const n = Number(m[1]);
    if (!Number.isFinite(n)) continue;
    out.push(n);
    const mult = m[2] ? MULT[m[2]] : undefined;
    if (mult) out.push(n * mult);
  }
  const ws = tokens(t);
  for (let i = 0; i < ws.length; i++) {
    const base = WORD_NUM[ws[i]!];
    if (base === undefined) continue;
    out.push(base);
    const mult = MULT[ws[i + 1] ?? ''];
    if (mult) out.push(base * mult);
  }
  return out;
}

function parseAmount(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const s = norm(v).replace(/[₹,\s]|rs\.?|inr/g, '');
  return /^\d+(?:\.\d+)?$/.test(s) ? Number(s) : undefined;
}

/** Phone numbers in the text as 10 digit strings (separators, +91 and a leading 0 removed). */
function phonesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\+?\d[\d\s().-]{6,}\d/g)) {
    const d = m[0].replace(/\D/g, '');
    out.push(d.length > 10 ? d.slice(-10) : d);
  }
  return out;
}

// ---- date forms ---------------------------------------------------------------------------------------------------------------------------------------------
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const RELATIVE =
  /\b(today|tomorrow|tonight|next\s+(week|month|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|in\s+\d+\s+(day|days|week|weeks)|aaj|kal|parso|agle\s+(hafte|mahine)|अगले\s+(हफ्ते|सप्ताह)|आज|कल|परसों)\b/u;

/** Is this ISO date (YYYY-MM-DD) something the person wrote, in ISO, dd/mm/yyyy, "5 Dec", "December 5th" or a relative word ("tomorrow")? */
function dateGrounded(iso: string, text: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (text.includes(iso)) return true;
  const num = new RegExp(`\\b0?${d}[/.-]0?${mo}(?:[/.-](?:${y}|${String(y).slice(2)}))?\\b`);
  if (num.test(text)) return true;
  const mon = MONTHS[mo - 1]!;
  const named = new RegExp(`\\b0?${d}(?:st|nd|rd|th)?\\s*(?:of\\s+)?${mon}[a-z]*\\b|\\b${mon}[a-z]*\\.?\\s+0?${d}(?:st|nd|rd|th)?\\b`);
  if (named.test(text)) return true;
  // A relative word cannot be checked without a clock; it is accepted (the date still goes through on-screen approval).
  return RELATIVE.test(text);
}

// ---- value checks -------------------------------------------------------------------------------------------------------------------------------------------
const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() !== '' ? v : undefined);

/** Every word of a name or place must have been typed by the person (case-insensitive). */
function wordsGrounded(value: string, text: string): boolean {
  const have = new Set(tokens(text));
  const want = tokens(norm(value));
  return want.length > 0 && want.every((w) => have.has(w));
}

const compact = (s: string): string => norm(s).replace(/[^\p{L}\p{N}]/gu, '');

const MODE_WORDS: Readonly<Record<string, RegExp>> = {
  CASH: /\b(cash|नकद|नगद|कैश|rokda|cash\s+me)\b|नकद|नगद|कैश/u,
  UPI: /\b(upi|gpay|google\s*pay|phone\s*pe|phonepe|paytm|bhim)\b|यूपीआई/u,
  CARD: /\b(card|credit|debit|pos)\b|कार्ड/u,
  CHEQUE: /\b(che(?:que|ck)|chq|dd)\b|चेक/u,
  BANK_TRANSFER: /\b(bank|neft|imps|rtgs|transfer|net\s*banking|online)\b|बैंक/u,
};

/** Numbers and links an outgoing text may contain: only ones the person typed (small numbers up to 31 are free: days, counts). */
function textClaimsGrounded(value: string, text: string): string[] {
  const bad: string[] = [];
  const known = new Set(amountsIn(text));
  const t = norm(value);
  const stripped = t.replace(/\d{4}-\d{2}-\d{2}/g, ' ').replace(/(\d),(?=\d)/g, '$1');
  for (const n of stripped.match(/\d+(?:\.\d+)?/g) ?? []) {
    const x = Number(n);
    if (!(Number.isInteger(x) && x <= 31) && !known.has(x)) bad.push(n);
  }
  for (const u of t.match(/https?:\/\/\S+|www\.\S+|[\w.+-]+@[\w-]+\.[\w.]+/g) ?? []) if (!text.includes(u)) bad.push(u);
  for (const d of t.match(/\d{4}-\d{2}-\d{2}/g) ?? []) if (!dateGrounded(d, text)) bad.push(d);
  return bad;
}

function customerIdOk(v: unknown, lookup: ReadonlySet<string>, text: string): boolean {
  const id = str(v);
  if (!id || !UUID.test(id)) return false;
  const lc = id.toLowerCase();
  return lookup.has(lc) || text.includes(lc);
}

/**
 * Which values of a command tool call are NOT supported by what the person typed.
 * `personTexts`: the messages the person typed in this conversation (never tool results, never assistant text).
 * `lookupIds`: UUIDs that appeared in tool results; a customerId is accepted if it is one of them (the person asked for the lookup) or the person typed it.
 * Unknown tools are not ok. Fields the call does not carry are not checked (the tool's own validation handles missing ones).
 */
export function argsGroundedInPersonText(toolName: string, args: unknown, personTexts: string[], lookupIds: string[] = []): ProvenanceResult {
  const text = joined(personTexts);
  const lookup = new Set(lookupIds.map((i) => String(i).toLowerCase()));
  const a = args && typeof args === 'object' && !Array.isArray(args) ? (args as Record<string, unknown>) : undefined;
  const bad: string[] = [];
  const need = (field: string, ok: boolean): void => {
    if (a && a[field] !== undefined && a[field] !== null && !ok) bad.push(field);
  };
  if (!a) return { ok: false, ungrounded: ['args'] };

  switch (toolName) {
    case 'add_customer': {
      need('name', wordsGrounded(str(a.name) ?? '', text));
      need('village', wordsGrounded(str(a.village) ?? '', text));
      const mob = str(a.mobile)?.normalize('NFKC').replace(/\D/g, '') ?? '';
      const m10 = mob.length > 10 ? mob.slice(-10) : mob;
      need('mobile', m10.length === 10 && phonesIn(text).includes(m10));
      need('gstin', compact(str(a.gstin) ?? '') !== '' && compact(text).includes(compact(str(a.gstin) ?? '')));
      break;
    }
    case 'record_payment': {
      const amt = parseAmount(a.amount);
      need('amount', amt !== undefined && amountsIn(text).some((n) => Math.abs(n - amt) < 0.005));
      need('mode', typeof a.mode === 'string' && Object.hasOwn(MODE_WORDS, a.mode) && MODE_WORDS[a.mode]!.test(text));
      need('reference', compact(str(a.reference) ?? '') !== '' && compact(text).includes(compact(str(a.reference) ?? '')));
      need('customerId', customerIdOk(a.customerId, lookup, text));
      break;
    }
    case 'create_reminder': {
      need('dueDate', dateGrounded(str(a.dueDate) ?? '', text));
      need('customerId', customerIdOk(a.customerId, lookup, text));
      // Titles and notes are the model's paraphrase, so words are not matched; only figures and links are.
      for (const f of ['title', 'note']) need(f, textClaimsGrounded(str(a[f]) ?? '', text).length === 0);
      break;
    }
    case 'draft_customer_message': {
      need('customerId', customerIdOk(a.customerId, lookup, text));
      need('channel', a.channel === 'WHATSAPP' || a.channel === 'SMS');
      need('purpose', a.purpose === 'TRANSACTIONAL' || a.purpose === 'PROMOTIONAL');
      need('text', textClaimsGrounded(str(a.text) ?? '', text).length === 0);
      break;
    }
    default:
      return { ok: false, ungrounded: ['tool'] };
  }
  return { ok: bad.length === 0, ungrounded: bad };
}
