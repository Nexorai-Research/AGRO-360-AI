// UC-264 smart multilingual product search: pure matching. Words typed in English, Hindi, Marathi or Hinglish are brought to one SOUND KEY (Devanagari is transliterated to Latin, then spelling
// variants are folded: aa/a, ph/f, bh/b, w/v, vowels), so "कपास", "kapas" and "kapus" meet. Matching is explainable: every hit says which field matched, with which word and how (exact, same sound,
// prefix, alias, typo). No database and no model here; the aliases are passed in.

export type MatchHow = 'EXACT' | 'SOUND' | 'PREFIX' | 'ALIAS' | 'TYPO';
export type SearchField = 'name' | 'localName' | 'code' | 'brand' | 'category' | 'crop';

/** How much a hit in each field counts. The name the shop uses is worth the most; a category or crop hit is a weaker signal. */
export const FIELD_WEIGHT: Record<SearchField, number> = { name: 1, localName: 1, code: 0.9, brand: 0.7, crop: 0.6, category: 0.5 };
const HOW_SCORE: Record<MatchHow, number> = { EXACT: 1, SOUND: 0.9, PREFIX: 0.8, ALIAS: 0.75, TYPO: 0.7 };

// ---- script folding -------------------------------------------------------------------------------------------------------------------------------------------
const CONS: Record<string, string> = {
  क: 'k',
  ख: 'kh',
  ग: 'g',
  घ: 'gh',
  ङ: 'n',
  च: 'ch',
  छ: 'chh',
  ज: 'j',
  झ: 'jh',
  ञ: 'n',
  ट: 't',
  ठ: 'th',
  ड: 'd',
  ढ: 'dh',
  ण: 'n',
  त: 't',
  थ: 'th',
  द: 'd',
  ध: 'dh',
  न: 'n',
  प: 'p',
  फ: 'ph',
  ब: 'b',
  भ: 'bh',
  म: 'm',
  य: 'y',
  र: 'r',
  ल: 'l',
  ळ: 'l',
  व: 'v',
  श: 'sh',
  ष: 'sh',
  स: 's',
  ह: 'h',
};
const VOWEL: Record<string, string> = { अ: 'a', आ: 'aa', इ: 'i', ई: 'ee', उ: 'u', ऊ: 'oo', ऋ: 'ri', ए: 'e', ऐ: 'ai', ओ: 'o', औ: 'au', ऍ: 'e', ऑ: 'o' };
const MATRA: Record<string, string> = {
  'ा': 'aa',
  'ि': 'i',
  'ी': 'ee',
  'ु': 'u',
  'ू': 'oo',
  'ृ': 'ri',
  'े': 'e',
  'ै': 'ai',
  'ो': 'o',
  'ौ': 'au',
  'ॅ': 'e',
  'ॉ': 'o',
};
const VIRAMA = '्';
const NASAL = new Set(['ं', 'ँ']);

const isDevanagari = (c: string): boolean => c >= 'ऀ' && c <= 'ॿ';

/** Devanagari to Latin letters (a plain, lossy reading: enough to compare sounds, not a standard). The final inherent "a" of a word is dropped, as it is spoken. Latin text passes through. */
export function transliterate(text: string): string {
  const chars = [...text.normalize('NFC')];
  let out = '';
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (!isDevanagari(c)) {
      out += c;
      continue;
    }
    const cons = CONS[c];
    if (cons !== undefined) {
      if (chars[i + 1] === '़') i++; // a dot below the letter (nukta)
      const after = chars[i + 1];
      if (after !== undefined && MATRA[after] !== undefined) {
        out += cons + MATRA[after];
        i++;
      } else if (after === VIRAMA) {
        out += cons;
        i++;
      } else {
        const wordEnd = after === undefined || !isDevanagari(after); // a word-final consonant has no spoken "a"
        out += wordEnd ? cons : cons + 'a';
      }
    } else if (VOWEL[c] !== undefined) out += VOWEL[c];
    else if (NASAL.has(c)) out += 'n';
    else if (c === 'ः') out += 'h';
    else if (c === '़' || c === VIRAMA) continue;
    else out += ' ';
  }
  return out;
}

/** Lower case, no accents, Devanagari as Latin, only letters and digits, single spaces. This is the "readable" form kept to show what matched. */
export function normalizeText(text: string): string {
  return transliterate(text)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** The sound key of ONE word: folds the spelling variants of Indian names (ph/f, bh/b, w/v, c/k, th/t, doubled letters, every vowel the same, no h). */
export function soundKey(word: string): string {
  let s = normalizeText(word).replace(/ /g, '');
  s = s
    .replace(/ph/g, 'f')
    .replace(/chh/g, 'c')
    .replace(/ch/g, 'c')
    .replace(/sh/g, 's')
    .replace(/[bdgjkpt]h/g, (m) => m[0]!)
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks')
    .replace(/c(?=[eiy])/g, 's')
    .replace(/c/g, 'k')
    .replace(/h/g, '')
    .replace(/[aeiou]+/g, 'a')
    .replace(/(.)\1+/g, '$1');
  return s;
}

/** Edit distance with swaps of two neighbouring letters counted as one change (the usual typing slip). Stops early above `max`. */
export function editDistance(a: string, b: string, max = 3): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const prev2: number[] = [];
  let prev: number[] = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur: number[] = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur.push(v);
    }
    prev2.length = 0;
    prev2.push(...prev);
    prev = cur;
  }
  return prev[b.length]!;
}
/** How many changes a word of this length may be off by: none for short words (a typo there is another word), one up to 7 letters, two above. */
export const allowedTypos = (len: number): number => (len < 4 ? 0 : len < 8 ? 1 : 2);

export interface Token {
  /** The readable normalised word. */
  text: string;
  key: string;
}
export function tokenize(text: string): Token[] {
  return normalizeText(text)
    .split(' ')
    .filter(Boolean)
    .map((t) => ({ text: t, key: soundKey(t) }))
    .filter((t) => t.key.length > 0);
}

// ---- aliases --------------------------------------------------------------------------------------------------------------------------------------------------
export interface AliasPair {
  term: string;
  canonical: string;
  kind?: string;
}
export interface AliasIndex {
  /** Phrase key (the sound keys of its words joined by a space) -> every phrase in the same group, as readable text with its key. */
  groups: Map<string, { phrases: { text: string; tokens: Token[]; key: string }[] }>;
  maxWords: number;
}
const phraseOf = (t: string): { text: string; tokens: Token[]; key: string } => {
  const tokens = tokenize(t);
  return { text: tokens.map((x) => x.text).join(' '), tokens, key: tokens.map((x) => x.key).join(' ') };
};
/** Groups the pairs: everything connected through a shared term (maize = makka = मक्का) is one group. */
export function buildAliasIndex(pairs: readonly AliasPair[]): AliasIndex {
  const parent = new Map<string, string>();
  const find = (k: string): string => {
    let r = k;
    while (parent.get(r) !== r) r = parent.get(r)!;
    parent.set(k, r);
    return r;
  };
  const phrases = new Map<string, { text: string; tokens: Token[]; key: string }>();
  for (const p of pairs) {
    const a = phraseOf(p.term);
    const b = phraseOf(p.canonical);
    if (!a.key || !b.key) continue;
    for (const x of [a, b]) {
      if (!phrases.has(x.key)) phrases.set(x.key, x);
      if (!parent.has(x.key)) parent.set(x.key, x.key);
    }
    parent.set(find(a.key), find(b.key));
  }
  const byRoot = new Map<string, { text: string; tokens: Token[]; key: string }[]>();
  for (const [k, p] of phrases) {
    const r = find(k);
    byRoot.set(r, [...(byRoot.get(r) ?? []), p]);
  }
  const groups: AliasIndex['groups'] = new Map();
  let maxWords = 1;
  for (const list of byRoot.values()) {
    const g = { phrases: list };
    for (const p of list) {
      groups.set(p.key, g);
      maxWords = Math.max(maxWords, p.tokens.length);
    }
  }
  return { groups, maxWords };
}

// ---- documents and matching -----------------------------------------------------------------------------------------------------------------------------------
export interface SearchDoc {
  id: string;
  fields: Partial<Record<SearchField, string | null>>;
}
export interface Explanation {
  /** The word the person typed (or, for an alias, the phrase). */
  query: string;
  field: SearchField;
  /** The word in the product that matched. */
  matched: string;
  how: MatchHow;
  /** For ALIAS: the phrase in the alias group that was typed and the one that matched. */
  via?: { typed: string; means: string };
  distance?: number;
}
export interface SearchHit {
  id: string;
  /** 0 to 100. */
  score: number;
  because: Explanation[];
}

interface Indexed {
  id: string;
  words: { field: SearchField; token: Token }[];
}
const FIELDS: SearchField[] = ['name', 'localName', 'code', 'brand', 'category', 'crop'];
const indexDoc = (d: SearchDoc): Indexed => ({
  id: d.id,
  words: FIELDS.flatMap((f) => {
    const v = d.fields[f];
    return v ? tokenize(v).map((token) => ({ field: f, token })) : [];
  }),
});

interface Best {
  score: number;
  how: MatchHow;
  field: SearchField;
  matched: string;
  distance?: number;
}
/** The best hit of ONE typed word against the words of a product. `allowAlias` stops the alias step from matching by prefix/typo (an alias must be the word itself). */
function matchWord(q: Token, words: Indexed['words'], strict: boolean): Best | null {
  let best: Best | null = null;
  const take = (b: Best): void => {
    if (!best || b.score > best.score) best = b;
  };
  for (const { field, token: d } of words) {
    const w = FIELD_WEIGHT[field];
    if (q.text === d.text) take({ score: HOW_SCORE.EXACT * w, how: 'EXACT', field, matched: d.text });
    else if (q.key === d.key) take({ score: HOW_SCORE.SOUND * w, how: 'SOUND', field, matched: d.text });
    else if (strict) continue;
    else if (q.key.length >= 3 && d.key.startsWith(q.key)) take({ score: HOW_SCORE.PREFIX * w, how: 'PREFIX', field, matched: d.text });
    else {
      const max = allowedTypos(Math.min(q.key.length, d.key.length));
      if (max > 0) {
        const dist = editDistance(q.key, d.key, max);
        if (dist >= 1 && dist <= max) take({ score: (HOW_SCORE.TYPO - 0.1 * (dist - 1)) * w, how: 'TYPO', field, matched: d.text, distance: dist });
      }
    }
  }
  return best;
}

/** Ranks the products for a typed phrase. Every typed word must be found (directly or through an alias); the score is the average of the words' best hits. Ties: the shorter name, then the id. */
export function searchProducts(query: string, docs: readonly SearchDoc[], aliases: AliasIndex, limit = 20): SearchHit[] {
  const q = tokenize(query);
  if (q.length === 0) return [];
  // alias windows: runs of 1 to maxWords typed words that are a known alias phrase
  const windows: { from: number; to: number; group: { phrases: { text: string; tokens: Token[]; key: string }[] }; typed: string }[] = [];
  for (let from = 0; from < q.length; from++)
    for (let len = 1; len <= Math.min(aliases.maxWords, q.length - from); len++) {
      const key = q
        .slice(from, from + len)
        .map((t) => t.key)
        .join(' ');
      const g = aliases.groups.get(key);
      if (g)
        windows.push({
          from,
          to: from + len,
          group: g,
          typed: q
            .slice(from, from + len)
            .map((t) => t.text)
            .join(' '),
        });
    }
  const hits: SearchHit[] = [];
  for (const d of docs) {
    const ix = indexDoc(d);
    if (ix.words.length === 0) continue;
    const per: { score: number; why: Explanation[] }[] = [];
    let ok = true;
    for (let i = 0; i < q.length && ok; i++) {
      const direct = matchWord(q[i]!, ix.words, false);
      let best: { score: number; why: Explanation[] } | null = direct
        ? {
            score: direct.score,
            why: [
              { query: q[i]!.text, field: direct.field, matched: direct.matched, how: direct.how, ...(direct.distance ? { distance: direct.distance } : {}) },
            ],
          }
        : null;
      for (const w of windows) {
        if (i < w.from || i >= w.to) continue;
        for (const alt of w.group.phrases) {
          if (
            alt.key ===
            q
              .slice(w.from, w.to)
              .map((t) => t.key)
              .join(' ')
          )
            continue; // the typed phrase itself
          const ms = alt.tokens.map((t) => matchWord(t, ix.words, true));
          if (ms.some((m) => m === null)) continue;
          const score = (ms.reduce((s, m) => s + m!.score, 0) / ms.length) * HOW_SCORE.ALIAS;
          if (!best || score > best.score)
            best = {
              score,
              why: [
                { query: w.typed, field: ms[0]!.field, matched: ms.map((m) => m!.matched).join(' '), how: 'ALIAS', via: { typed: w.typed, means: alt.text } },
              ],
            };
        }
      }
      if (!best) ok = false;
      else per.push(best);
    }
    if (!ok) continue;
    const score = per.reduce((s, p) => s + p.score, 0) / per.length;
    const seen = new Set<string>();
    const because = per
      .flatMap((p) => p.why)
      .filter((e) => (seen.has(`${e.query}|${e.field}|${e.matched}`) ? false : (seen.add(`${e.query}|${e.field}|${e.matched}`), true)));
    hits.push({ id: d.id, score: Math.round(score * 100), because });
  }
  const nameLen = new Map(docs.map((d) => [d.id, (d.fields.name ?? '').length]));
  hits.sort((a, b) => b.score - a.score || (nameLen.get(a.id) ?? 0) - (nameLen.get(b.id) ?? 0) || a.id.localeCompare(b.id));
  return hits.slice(0, limit);
}

/** What a franchise admin may add as an alias. Returns the cleaned pair or the field errors. */
export function checkAlias(input: { term?: unknown; canonical?: unknown; kind?: unknown }): {
  term: string;
  canonical: string;
  kind: string;
  errors: { field: string; message: string }[];
} {
  const errors: { field: string; message: string }[] = [];
  const clean = (v: unknown, field: string): string => {
    if (typeof v !== 'string') {
      errors.push({ field, message: 'is required' });
      return '';
    }
    const t = v.trim().replace(/\s+/g, ' ');
    if (t.length < 1 || t.length > 60) errors.push({ field, message: '1 to 60 characters' });
    else if (tokenize(t).length === 0) errors.push({ field, message: 'must contain letters' });
    else if (tokenize(t).length > 3) errors.push({ field, message: 'at most 3 words' });
    return t;
  };
  const term = clean(input.term, 'term');
  const canonical = clean(input.canonical, 'canonical');
  const kinds = ['CROP', 'PEST', 'PRODUCT_TYPE', 'NUTRIENT', 'OTHER'];
  const kind = input.kind === undefined ? 'OTHER' : String(input.kind);
  if (!kinds.includes(kind)) errors.push({ field: 'kind', message: `one of ${kinds.join(', ')}` });
  if (
    term &&
    canonical &&
    tokenize(term)
      .map((t) => t.key)
      .join(' ') ===
      tokenize(canonical)
        .map((t) => t.key)
        .join(' ')
  )
    errors.push({ field: 'canonical', message: 'sounds the same as the term; an alias must be a different word' });
  return { term, canonical, kind, errors };
}
