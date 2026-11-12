// UC-265 voice input for billing and search: a PURE parser from the words the browser heard (English, Hindi, Marathi, Hinglish, in Latin or Devanagari script) to a cart DRAFT:
// {customer?, lines:[{productQuery, qty, unit}]}. Audio never reaches the server; only this text does. Nothing here knows a product or a price: the screen looks each productQuery up in the
// catalogue and the person confirms every quantity. A quantity that was not said is 1 and is flagged `qtyAssumed`, never silently trusted.

export type VoiceUnit = 'BAG' | 'KG' | 'G' | 'L' | 'ML' | 'PACKET' | 'BOTTLE' | 'PIECE' | 'QUINTAL' | 'TON' | 'BOX';
export interface VoiceLine {
  productQuery: string;
  qty: number;
  unit: VoiceUnit | null;
  qtyAssumed: boolean;
  confidence: number;
}
export interface VoiceParse {
  customer: { query: string; confidence: number } | null;
  lines: VoiceLine[];
  warnings: string[];
}

const NUM: Record<string, number> = {};
const add = (n: number, ...words: string[]): void => {
  for (const w of words) NUM[w] = n;
};
add(0, 'zero', 'shunya', 'शून्य');
add(1, 'one', 'ek', 'एक');
add(2, 'two', 'do', 'don', 'दो', 'दोन');
add(3, 'three', 'teen', 'तीन');
add(4, 'four', 'char', 'chaar', 'चार');
add(5, 'five', 'paanch', 'panch', 'paach', 'pach', 'पाँच', 'पांच', 'पाच');
add(6, 'six', 'chhe', 'chhah', 'chhe', 'saha', 'छह', 'छः', 'छे', 'सहा');
add(7, 'seven', 'saat', 'sat', 'सात');
add(8, 'eight', 'aath', 'ath', 'आठ');
add(9, 'nine', 'nau', 'nav', 'नौ', 'नऊ');
add(10, 'ten', 'das', 'daha', 'दस', 'दहा');
add(11, 'eleven', 'gyarah', 'akra', 'ग्यारह', 'अकरा');
add(12, 'twelve', 'barah', 'bara', 'बारह', 'बारा');
add(13, 'thirteen', 'terah', 'tera', 'तेरह', 'तेरा');
add(14, 'fourteen', 'chaudah', 'chaudaa', 'चौदह');
add(15, 'fifteen', 'pandrah', 'pandra', 'पंद्रह', 'पंधरा');
add(16, 'sixteen', 'solah', 'sola', 'सोलह');
add(17, 'seventeen', 'satrah', 'satra', 'सत्रह');
add(18, 'eighteen', 'atharah', 'athara', 'अठारह', 'अठरा');
add(19, 'nineteen', 'unnis', 'ekonis', 'उन्नीस');
add(20, 'twenty', 'bees', 'vis', 'बीस', 'वीस');
add(25, 'pachees', 'pachchis', 'पच्चीस', 'पंचवीस');
add(30, 'thirty', 'tees', 'tis', 'तीस');
add(40, 'forty', 'chalis', 'chalees', 'चालीस');
add(50, 'fifty', 'pachas', 'pachaas', 'pannas', 'पचास', 'पन्नास');
add(60, 'sixty', 'saath', 'साठ');
add(70, 'seventy', 'sattar', 'सत्तर');
add(75, 'pachattar', 'पचहत्तर');
add(80, 'eighty', 'assi', 'ऐंशी', 'अस्सी');
add(90, 'ninety', 'nabbe', 'नब्बे');
add(100, 'hundred', 'sau', 'सौ', 'शंभर');
const HALF: Record<string, number> = {
  half: 0.5,
  aadha: 0.5,
  adha: 0.5,
  aadhe: 0.5,
  आधा: 0.5,
  अर्धा: 0.5,
  dedh: 1.5,
  deodh: 1.5,
  डेढ़: 1.5,
  दीड: 1.5,
  dhai: 2.5,
  adhai: 2.5,
  ढाई: 2.5,
  अडीच: 2.5,
};

const UNITS: Record<string, VoiceUnit> = {};
const unit = (u: VoiceUnit, ...words: string[]): void => {
  for (const w of words) UNITS[w] = u;
};
unit('BAG', 'bag', 'bags', 'bori', 'boru', 'bora', 'बैग', 'बोरी', 'बोरा', 'गोणी', 'गोण', 'gony', 'goni');
unit('KG', 'kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'किलो', 'किलोग्राम', 'केजी');
unit('G', 'g', 'gm', 'gram', 'grams', 'ग्राम');
unit('L', 'l', 'ltr', 'litre', 'liter', 'litres', 'liters', 'लीटर', 'लिटर');
unit('ML', 'ml', 'millilitre', 'मिलीलीटर');
unit('PACKET', 'packet', 'packets', 'pkt', 'paket', 'pakit', 'पैकेट', 'पाकीट', 'पॅकेट');
unit('BOTTLE', 'bottle', 'bottles', 'botal', 'bottal', 'बोतल', 'बाटली');
unit('PIECE', 'piece', 'pieces', 'pcs', 'pc', 'nag', 'नग', 'पीस');
unit('QUINTAL', 'quintal', 'quintals', 'क्विंटल', 'कुंतल');
unit('TON', 'ton', 'tons', 'tonne', 'tonnes', 'टन');
unit('BOX', 'box', 'boxes', 'dabba', 'dabbe', 'डब्बा', 'डबा', 'पेटी', 'peti');

/** Script variants of common product names, so a Devanagari transcript still finds the Latin catalogue name. Nothing else is guessed. */
const PRODUCT_WORDS: Record<string, string> = {
  यूरिया: 'urea',
  युरिया: 'urea',
  डीएपी: 'dap',
  'डी ए पी': 'dap',
  पोटाश: 'potash',
  एमओपी: 'mop',
  ग्लाइफोसेट: 'glyphosate',
  ग्लायफोसेट: 'glyphosate',
};

const FILLER = new Set([
  'de',
  'dena',
  'dijiye',
  'dedo',
  'chahiye',
  'chahie',
  'kar',
  'karo',
  'add',
  'bill',
  'banao',
  'banaiye',
  'please',
  'pls',
  'a',
  'an',
  'the',
  'of',
  'ka',
  'ki',
  'ke',
  'chi',
  'cha',
  'che',
  'dya',
  'dyaa',
  'pahije',
  'hava',
  'dikhao',
  'show',
  'search',
  'find',
  'dhundo',
  'khoja',
  'shodha',
  'need',
  'want',
  'give',
  'me',
  'cart',
  'mein',
  'me',
  'दे',
  'देना',
  'दीजिये',
  'दीजिए',
  'चाहिए',
  'करो',
  'का',
  'की',
  'के',
  'चा',
  'ची',
  'चे',
  'द्या',
  'पाहिजे',
  'हवा',
  'दिखाओ',
  'खोजो',
  'शोधा',
]);
const SEPARATORS = new Set(['aur', 'and', 'plus', 'tatha', 'aani', 'va', 'तथा', 'और', 'आणि', 'व', 'then', 'phir', 'mag']);
const CUSTOMER_AFTER = new Set(['ko', 'ला', 'को', 'sathi', 'साठी']);
const CUSTOMER_BEFORE = new Set(['for', 'customer', 'grahak', 'ग्राहक']);

const clean = (s: string): string =>
  s
    .normalize('NFC')
    .toLowerCase()
    .replace(/(?<!\d)\.|\.(?!\d)|[!?।|;:"'()]/g, ' ');

interface Tok {
  w: string;
  num?: number;
  unit?: VoiceUnit;
}
function tokenize(segment: string): Tok[] {
  const raw = clean(segment).split(/\s+/).filter(Boolean);
  const out: Tok[] = [];
  for (let i = 0; i < raw.length; i++) {
    let w = raw[i]!;
    // two-word forms: "ke liye", "के लिए", "d a p"
    if ((w === 'ke' || w === 'के') && (raw[i + 1] === 'liye' || raw[i + 1] === 'लिए')) {
      out.push({ w: 'for-after' });
      i++;
      continue;
    }
    if (/^\d+([.,]\d+)?$/.test(w)) {
      out.push({ w, num: Number(w.replace(',', '.')) });
      continue;
    }
    const m = /^(\d+(?:\.\d+)?)([a-z]+)$/.exec(w);
    if (m && UNITS[m[2]!]) {
      out.push({ w: m[1]!, num: Number(m[1]) }, { w: m[2]!, unit: UNITS[m[2]!]! });
      continue;
    }
    if (HALF[w] !== undefined) {
      out.push({ w, num: HALF[w]! });
      continue;
    }
    if (NUM[w] !== undefined) {
      const n = NUM[w]!;
      const prev = out[out.length - 1];
      // "twenty five" -> 25; "do sau" -> 200
      if (prev?.num !== undefined && Number.isInteger(prev.num)) {
        if (n === 100 && prev.num < 100) {
          prev.num *= 100;
          prev.w += ` ${w}`;
          continue;
        }
        if (
          prev.num >= 20 &&
          prev.num % 10 === 0 &&
          prev.num < 100 &&
          n < 10 &&
          n > 0 &&
          /^(twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)$/.test(prev.w)
        ) {
          prev.num += n;
          prev.w += ` ${w}`;
          continue;
        }
      }
      out.push({ w, num: n });
      continue;
    }
    if (UNITS[w]) {
      out.push({ w, unit: UNITS[w]! });
      continue;
    }
    w = PRODUCT_WORDS[w] ?? w;
    out.push({ w });
  }
  return out;
}

interface Draft {
  words: string[];
  qty: number | null;
  unit: VoiceUnit | null;
  qtyFirst: boolean;
}
const isComplete = (d: Draft): boolean => d.qty !== null && (d.unit !== null || d.qtyFirst === false);

function parseSegment(toks: Tok[]): Draft[] {
  const drafts: Draft[] = [];
  let cur: Draft | null = null;
  const fresh = (): Draft => ({ words: [], qty: null, unit: null, qtyFirst: false });
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]!;
    if (t.num !== undefined) {
      if (cur && cur.qty !== null) {
        drafts.push(cur);
        cur = null;
      }
      if (!cur) {
        cur = fresh();
        cur.qtyFirst = true;
      }
      cur.qty = t.num;
      const nx = toks[i + 1];
      if (nx?.unit) {
        cur.unit = nx.unit;
        i++;
      }
      continue;
    }
    if (t.unit) {
      if (cur && cur.unit === null && cur.qty === null) {
        cur.unit = t.unit; // "bag urea" : unit without a number
        continue;
      }
      if (!cur) {
        cur = fresh();
        cur.qtyFirst = true;
        cur.unit = t.unit;
        continue;
      }
      // a stray unit word after a complete line is part of the name ("l" etc. are too short to be names; drop it)
      continue;
    }
    if (FILLER.has(t.w) || SEPARATORS.has(t.w)) continue;
    // a product-first line ("urea 2 bag") is closed once its quantity is in, so the next word opens a new line
    if (cur && !cur.qtyFirst && isComplete(cur)) {
      drafts.push(cur);
      cur = null;
    }
    cur ??= fresh();
    cur.words.push(t.w);
  }
  if (cur) drafts.push(cur);
  return drafts;
}

/** Turns the heard text into a cart draft. `maxLines` guards the screen. */
export function parseVoiceOrder(transcript: string, maxLines = 30): VoiceParse {
  const warnings: string[] = [];
  let customer: VoiceParse['customer'] = null;
  const lines: VoiceLine[] = [];
  const segs = clean(transcript)
    .split(/[,\n]+/)
    .flatMap((s) => {
      // a separator word between two orders ("... urea aur ek dap") splits them
      const parts: string[] = [];
      let acc: string[] = [];
      for (const w of s.split(/\s+/).filter(Boolean)) {
        if (SEPARATORS.has(w)) {
          if (acc.length) parts.push(acc.join(' '));
          acc = [];
        } else acc.push(w);
      }
      if (acc.length) parts.push(acc.join(' '));
      return parts;
    });
  for (const seg of segs) {
    const toks = tokenize(seg);
    if (toks.length === 0) continue;
    const hasQty = toks.some((t) => t.num !== undefined);
    // customer: "Ramesh Patil ko", "Ramesh Patil ke liye", "for Ramesh Patil", "customer Ramesh Patil"
    const last = toks[toks.length - 1]!;
    const first = toks[0]!;
    if (!hasQty && (CUSTOMER_AFTER.has(last.w) || last.w === 'for-after' || CUSTOMER_BEFORE.has(first.w))) {
      const name = toks
        .filter((t) => !CUSTOMER_AFTER.has(t.w) && t.w !== 'for-after' && !CUSTOMER_BEFORE.has(t.w) && !t.unit)
        .map((t) => t.w)
        .join(' ')
        .trim();
      if (name) {
        if (customer) warnings.push('More than one customer was named; the first is used.');
        else customer = { query: name, confidence: 0.7 };
        continue;
      }
    }
    for (const d of parseSegment(toks)) {
      const productQuery = d.words.join(' ').trim();
      if (!productQuery) {
        warnings.push(
          d.qty !== null
            ? `A quantity (${d.qty}) was heard without a product name; it was left out.`
            : 'A unit was heard without a product name; it was left out.',
        );
        continue;
      }
      const qtyAssumed = d.qty === null;
      const qty = d.qty ?? 1;
      if (!(qty > 0) || qty > 100000) {
        warnings.push(`"${productQuery}": the quantity ${qty} is not usable; the line was left out.`);
        continue;
      }
      lines.push({ productQuery, qty, unit: d.unit, qtyAssumed, confidence: qtyAssumed ? 0.5 : d.unit ? 0.9 : 0.75 });
    }
  }
  if (lines.length > maxLines) {
    warnings.push(`Only the first ${maxLines} lines are kept.`);
    lines.length = maxLines;
  }
  if (lines.length === 0 && !customer) warnings.push('No product was heard. Say for example "do bag urea, ek DAP".');
  if (lines.some((l) => l.qtyAssumed)) warnings.push('Some lines had no quantity; 1 was assumed. Please check the quantities.');
  return { customer, lines, warnings };
}

/** Voice search: the spoken words without the command and filler words. */
export function parseVoiceSearch(transcript: string): { query: string } {
  const words = tokenize(clean(transcript))
    .filter((t) => !FILLER.has(t.w) && !SEPARATORS.has(t.w))
    .map((t) => t.w);
  return { query: words.join(' ').trim() };
}

export const VOICE_LANGS = ['en', 'hi', 'mr'] as const;
