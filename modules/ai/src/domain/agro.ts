// UC-254/255/256 crop doctor, product list for a problem, crop advisory. PURE: no database. Agronomy is an expert-reviewed domain, so every rule here is about NOT inventing: the only words about a
// pest, a control or a dose that ever reach a person are the text of an APPROVED knowledge entry (with its source), matched by fixed rules. Nothing here calls a model.

export const AGRO_DISCLAIMER = 'Advisory only - confirm with a qualified agronomist/your KVK before use';
/** Below this confidence a photo match is not shown as an answer: the person is told "not sure - ask an expert" and a case is kept. */
export const AGRO_MIN_CONFIDENCE = 0.6;
export const AGRO_PROBLEM_KINDS = ['PEST', 'DISEASE', 'DEFICIENCY', 'WEED'] as const;
export const AGRO_PRACTICE_KINDS = ['SOWING', 'NUTRIENT', 'IRRIGATION'] as const;
export const AGRO_KINDS = [...AGRO_PROBLEM_KINDS, ...AGRO_PRACTICE_KINDS] as const;
export const AGRO_SOURCES = ['ICAR', 'SAU', 'KVK', 'CIBRC_LABEL'] as const;
export const AGRO_SEASONS = ['KHARIF', 'RABI', 'ZAID'] as const;
export type AgroKind = (typeof AGRO_KINDS)[number];
export type AgroSource = (typeof AGRO_SOURCES)[number];
export type AgroSeason = (typeof AGRO_SEASONS)[number];
export type AgroStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'RETIRED';

export interface AgroEntry {
  id: string;
  kind: AgroKind;
  crop: string;
  nameEn: string;
  nameHi: string | null;
  nameMr: string | null;
  stage: string | null;
  season: AgroSeason | null;
  symptoms: string[];
  summary: string | null;
  cultural: string | null;
  biological: string | null;
  chemical: string | null;
  ingredients: string[];
  doseText: string | null;
  source: AgroSource;
  sourceRef: string;
  version: number;
  status: AgroStatus;
  sample: boolean;
}

export const isAgroProblem = (k: string): boolean => (AGRO_PROBLEM_KINDS as readonly string[]).includes(k);
export const agroNorm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const STOP = new Set(['the', 'and', 'with', 'are', 'for', 'has', 'have', 'on', 'of', 'in', 'to', 'a', 'an', 'is', 'it', 'at', 'by', 'from', 'leaves', 'leaf']);
export const agroTokens = (s: string): string[] =>
  s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length >= 3 && !STOP.has(t));

// ---- entry input -----------------------------------------------------------------------------------------------------------------------------------------------------
export interface AgroEntryInput {
  kind: AgroKind;
  crop: string;
  nameEn: string;
  nameHi: string | null;
  nameMr: string | null;
  stage: string | null;
  season: AgroSeason | null;
  symptoms: string[];
  summary: string | null;
  cultural: string | null;
  biological: string | null;
  chemical: string | null;
  ingredients: string[];
  doseText: string | null;
  source: AgroSource;
  sourceRef: string;
}
export interface AgroFieldError {
  field: string;
  message: string;
}
const text = (v: unknown, field: string, min: number, max: number, errs: AgroFieldError[], required: boolean): string | null => {
  if (v === undefined || v === null || v === '') {
    if (required) errs.push({ field, message: 'is required' });
    return null;
  }
  if (typeof v !== 'string') {
    errs.push({ field, message: 'must be text' });
    return null;
  }
  const t = v.trim();
  if (t.length < min || t.length > max) {
    errs.push({ field, message: `${min} to ${max} characters` });
    return null;
  }
  return t;
};
const list = (v: unknown, field: string, maxItems: number, maxLen: number, errs: AgroFieldError[]): string[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > maxItems || v.some((x) => typeof x !== 'string' || x.trim().length < 2 || x.trim().length > maxLen)) {
    errs.push({ field, message: `a list of up to ${maxItems} texts of 2 to ${maxLen} characters` });
    return [];
  }
  return [...new Set((v as string[]).map((x) => x.trim()))];
};
const KNOWN = [
  'kind',
  'crop',
  'nameEn',
  'nameHi',
  'nameMr',
  'stage',
  'season',
  'symptoms',
  'summary',
  'cultural',
  'biological',
  'chemical',
  'ingredients',
  'doseText',
  'source',
  'sourceRef',
  'expectedVersion',
];

/** Checks an entry a person typed in. Errors name the field. A problem needs symptoms; a practice (sowing, nutrient, irrigation) needs its text. A dose is only taken as a separate, source-backed field. */
export function validateEntry(b: Record<string, unknown>): { ok: true; value: AgroEntryInput } | { ok: false; errors: AgroFieldError[] } {
  const errs: AgroFieldError[] = [];
  for (const k of Object.keys(b)) if (!KNOWN.includes(k)) errs.push({ field: k, message: 'is not a known field' });
  const kind = b.kind;
  if (typeof kind !== 'string' || !(AGRO_KINDS as readonly string[]).includes(kind)) errs.push({ field: 'kind', message: `one of ${AGRO_KINDS.join(', ')}` });
  const source = b.source;
  if (typeof source !== 'string' || !(AGRO_SOURCES as readonly string[]).includes(source))
    errs.push({ field: 'source', message: `one of ${AGRO_SOURCES.join(', ')}` });
  const season = b.season === undefined || b.season === null || b.season === '' ? null : b.season;
  if (season !== null && (typeof season !== 'string' || !(AGRO_SEASONS as readonly string[]).includes(season)))
    errs.push({ field: 'season', message: `one of ${AGRO_SEASONS.join(', ')}` });
  const v: AgroEntryInput = {
    kind: kind as AgroKind,
    crop: text(b.crop, 'crop', 2, 80, errs, true) ?? '',
    nameEn: text(b.nameEn, 'nameEn', 2, 120, errs, true) ?? '',
    nameHi: text(b.nameHi, 'nameHi', 1, 120, errs, false),
    nameMr: text(b.nameMr, 'nameMr', 1, 120, errs, false),
    stage: text(b.stage, 'stage', 1, 60, errs, false),
    season: season as AgroSeason | null,
    symptoms: list(b.symptoms, 'symptoms', 30, 200, errs),
    summary: text(b.summary, 'summary', 3, 2000, errs, false),
    cultural: text(b.cultural, 'cultural', 3, 2000, errs, false),
    biological: text(b.biological, 'biological', 3, 2000, errs, false),
    chemical: text(b.chemical, 'chemical', 3, 2000, errs, false),
    ingredients: list(b.ingredients, 'ingredients', 20, 120, errs),
    doseText: text(b.doseText, 'doseText', 3, 1000, errs, false),
    source: source as AgroSource,
    sourceRef: text(b.sourceRef, 'sourceRef', 3, 300, errs, true) ?? '',
  };
  if (typeof kind === 'string' && isAgroProblem(kind) && v.symptoms.length === 0)
    errs.push({ field: 'symptoms', message: 'a problem needs at least one symptom' });
  if (typeof kind === 'string' && (AGRO_PRACTICE_KINDS as readonly string[]).includes(kind) && !v.summary)
    errs.push({ field: 'summary', message: 'is required for sowing, nutrient and irrigation entries' });
  if (v.doseText && v.ingredients.length === 0 && !v.chemical)
    errs.push({ field: 'doseText', message: 'a dose belongs to a chemical control or an ingredient of this entry' });
  return errs.length ? { ok: false, errors: errs } : { ok: true, value: v };
}

/** Only approved entries may ever be shown; every reader goes through this. */
export const onlyApprovedAgro = <T extends { status: string }>(xs: readonly T[]): T[] => xs.filter((x) => x.status === 'APPROVED');

// ---- matching --------------------------------------------------------------------------------------------------------------------------------------------------------
export interface AgroVisionCandidate {
  name: string;
  confidence: number; // 0..1 as the vision service reported it
}
export interface AgroMatch {
  knowledgeId: string;
  version: number;
  name: string;
  kind: AgroKind;
  confidence: number;
  basis: string;
}
const cropOk = (e: AgroEntry, crop: string): boolean => agroNorm(e.crop) === agroNorm(crop);
const names = (e: AgroEntry): string[] => [e.nameEn, e.nameHi, e.nameMr].filter((x): x is string => !!x);

/** Matches what a vision service named against the approved problems of the crop: the name must equal one of the entry's names (English, Hindi or Marathi) or share all words of the shorter one. */
export function matchVision(cands: readonly AgroVisionCandidate[], entries: readonly AgroEntry[], crop: string): AgroMatch[] {
  const out = new Map<string, AgroMatch>();
  for (const e of onlyApprovedAgro(entries)) {
    if (!isAgroProblem(e.kind) || !cropOk(e, crop)) continue;
    for (const c of cands) {
      if (!Number.isFinite(c.confidence) || c.confidence < 0 || c.confidence > 1) continue;
      const hit = names(e).some((n) => {
        if (agroNorm(n) === agroNorm(c.name)) return true;
        const a = agroTokens(n);
        const b = agroTokens(c.name);
        const [s, l] = a.length <= b.length ? [a, b] : [b, a];
        return s.length > 0 && s.every((t) => l.includes(t));
      });
      if (!hit) continue;
      const prev = out.get(e.id);
      if (!prev || prev.confidence < c.confidence)
        out.set(e.id, {
          knowledgeId: e.id,
          version: e.version,
          name: e.nameEn,
          kind: e.kind,
          confidence: round3(c.confidence),
          basis: `the photo service named "${c.name}"`,
        });
    }
  }
  return [...out.values()].sort((x, y) => y.confidence - x.confidence || x.name.localeCompare(y.name));
}

const round3 = (n: number): number => Math.round(n * 1000) / 1000;
/** Share of a symptom phrase's words that appear in the text (0..1). */
const phraseHit = (phrase: string, have: Set<string>): number => {
  const t = agroTokens(phrase);
  return t.length === 0 ? 0 : t.filter((x) => have.has(x)).length / t.length;
};
/**
 * Without a photo: a symptom phrase of the entry counts as seen when at least 60% of its words are in what the person wrote. The score is the share of the entry's symptoms seen, and an entry needs
 * at least two symptoms seen (or its only symptom) to be a candidate. The confidence shown is the score capped at 0.85: a typed description is never as sure as it looks.
 */
export function matchSymptoms(textIn: string, entries: readonly AgroEntry[], crop: string): AgroMatch[] {
  const have = new Set(agroTokens(textIn));
  const out: AgroMatch[] = [];
  for (const e of onlyApprovedAgro(entries)) {
    if (!isAgroProblem(e.kind) || !cropOk(e, crop) || e.symptoms.length === 0) continue;
    const seen = e.symptoms.filter((s) => phraseHit(s, have) >= 0.6);
    if (seen.length < Math.min(2, e.symptoms.length)) continue;
    const score = seen.length / e.symptoms.length;
    out.push({
      knowledgeId: e.id,
      version: e.version,
      name: e.nameEn,
      kind: e.kind,
      confidence: round3(Math.min(0.85, score)),
      basis: `${seen.length} of ${e.symptoms.length} listed symptoms are in the description: ${seen.join('; ')}`,
    });
  }
  return out.sort((x, y) => y.confidence - x.confidence || x.name.localeCompare(y.name));
}

export type AgroOutcome = 'MATCHED' | 'NOT_SURE' | 'NO_KNOWLEDGE';
export interface AgroDecision {
  outcome: AgroOutcome;
  /** Shown as answers only when MATCHED: the candidates at or above the line. */
  shown: AgroMatch[];
  message: string;
  escalate: boolean;
}
/** The one rule: with no approved knowledge for the crop, or a best match under the line, the answer is "not sure - ask an expert" and a case is kept. */
export function decideAgro(matches: readonly AgroMatch[], approvedForCrop: number): AgroDecision {
  if (approvedForCrop === 0)
    return { outcome: 'NO_KNOWLEDGE', shown: [], escalate: true, message: 'There is no approved knowledge for this crop yet. Not sure - ask an expert.' };
  const shown = matches.filter((m) => m.confidence >= AGRO_MIN_CONFIDENCE);
  if (shown.length === 0)
    return { outcome: 'NOT_SURE', shown: [], escalate: true, message: 'Not sure - ask an expert. Nothing matched an approved entry with enough confidence.' };
  return { outcome: 'MATCHED', shown, escalate: false, message: 'Likely problems from approved knowledge. This is an aid, not a diagnosis.' };
}
export const agroLevelOf = (c: number): 'high' | 'medium' | 'low' => (c >= 0.8 ? 'high' : c >= AGRO_MIN_CONFIDENCE ? 'medium' : 'low');

// ---- products (UC-255) -----------------------------------------------------------------------------------------------------------------------------------------------
export interface AgroProductFact {
  skuId: string;
  code: string;
  name: string;
  /** Active ingredient names of the product. */
  ingredients: string[];
  active: boolean;
  banned: boolean;
  saleBlocked: boolean;
  registered: boolean;
  restricted: boolean;
  stockQty: number;
}
export interface AgroProductLine {
  skuId: string;
  code: string;
  name: string;
  matchedIngredients: string[];
  stockQty: number;
}
export interface AgroProductExclusion {
  code: string;
  name: string;
  reason: string;
}
/** Which products of the catalogue go on the list for an approved problem: the ingredient matches, and the product is active, not banned or blocked, registered, not restricted and in stock. */
export function eligibleProducts(
  entry: Pick<AgroEntry, 'ingredients'>,
  products: readonly AgroProductFact[],
): { lines: AgroProductLine[]; excluded: AgroProductExclusion[] } {
  const want = new Set(entry.ingredients.map(agroNorm));
  const lines: AgroProductLine[] = [];
  const excluded: AgroProductExclusion[] = [];
  for (const p of products) {
    const matched = p.ingredients.filter((i) => want.has(agroNorm(i)));
    if (matched.length === 0) continue;
    const reason = !p.active
      ? 'product is not active'
      : p.banned
        ? 'product is banned'
        : p.restricted
          ? 'contains a restricted or banned ingredient'
          : p.saleBlocked
            ? 'sale is blocked'
            : !p.registered
              ? 'no valid registration or licence on record'
              : p.stockQty <= 0
                ? 'no sellable stock at this branch'
                : null;
    if (reason) excluded.push({ code: p.code, name: p.name, reason });
    else lines.push({ skuId: p.skuId, code: p.code, name: p.name, matchedIngredients: matched, stockQty: p.stockQty });
  }
  const by = (a: { code: string }, b: { code: string }) => a.code.localeCompare(b.code);
  return { lines: lines.sort(by), excluded: excluded.sort(by) };
}

// ---- advisory (UC-256) ----------------------------------------------------------------------------------------------------------------------------------------------
export interface AdvisorySection {
  title: string;
  items: { text: string; entryId: string; version: number; source: string; sourceRef: string; stage: string | null }[];
}
export interface CropAdvisory {
  crop: string;
  stage: string | null;
  season: AgroSeason | null;
  sections: AdvisorySection[];
  weatherNote: string | null;
  empty: boolean;
  disclaimer: string;
}
const SECTION_OF: [string, (e: AgroEntry) => boolean][] = [
  ['Sowing window', (e) => e.kind === 'SOWING'],
  ['Nutrient schedule', (e) => e.kind === 'NUTRIENT'],
  ['Irrigation', (e) => e.kind === 'IRRIGATION'],
  ['Common problems', (e) => isAgroProblem(e.kind)],
];
const stageOk = (e: AgroEntry, stage: string | null): boolean => stage === null || e.stage === null || agroNorm(e.stage) === agroNorm(stage);
const seasonOk = (e: AgroEntry, season: AgroSeason | null): boolean => season === null || e.season === null || e.season === season;

/** Assembles the advisory by fixed templates from approved entries of the crop (and stage and season when given). The words are the entries' own; nothing is added except section titles. */
export function buildAdvisory(
  entries: readonly AgroEntry[],
  crop: string,
  stage: string | null,
  season: AgroSeason | null,
  weatherNote: string | null,
): CropAdvisory {
  const pool = onlyApprovedAgro(entries).filter((e) => cropOk(e, crop) && stageOk(e, stage) && seasonOk(e, season));
  const sections: AdvisorySection[] = [];
  for (const [title, pick] of SECTION_OF) {
    const items = pool
      .filter(pick)
      .sort((a, b) => a.nameEn.localeCompare(b.nameEn))
      .map((e) => ({
        text: isAgroProblem(e.kind) ? `${e.nameEn} (${e.kind.toLowerCase()}): ${e.symptoms.join('; ')}` : `${e.nameEn}: ${e.summary ?? ''}`,
        entryId: e.id,
        version: e.version,
        source: e.source,
        sourceRef: e.sourceRef,
        stage: e.stage,
      }));
    if (items.length) sections.push({ title, items });
  }
  return { crop, stage, season, sections, weatherNote, empty: sections.length === 0, disclaimer: AGRO_DISCLAIMER };
}

/** The only text a problem entry gives for control: its own cultural/biological/chemical text, the ingredient names and, only when the entry states one, the dose with its source. */
export function controlOf(e: AgroEntry): {
  cultural: string | null;
  biological: string | null;
  chemical: string | null;
  ingredients: string[];
  dose: { text: string; source: string; sourceRef: string } | null;
} {
  return {
    cultural: e.cultural,
    biological: e.biological,
    chemical: e.chemical,
    ingredients: e.ingredients,
    dose: e.doseText ? { text: e.doseText, source: e.source, sourceRef: e.sourceRef } : null,
  };
}

/** Removes the metadata segments (EXIF with GPS location, XMP, IPTC) from a JPEG; other types are returned as they are. */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return bytes;
  const out: number[] = [0xff, 0xd8];
  let i = 2;
  while (i + 4 <= bytes.length) {
    if (bytes[i] !== 0xff) break;
    const marker = bytes[i + 1]!;
    if (marker === 0xda) break; // start of scan: the rest is image data
    const len = (bytes[i + 2]! << 8) | bytes[i + 3]!;
    if (len < 2 || i + 2 + len > bytes.length) return bytes; // damaged: leave untouched, the vision service will reject it
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe; // APP1 (EXIF/XMP), APP13 (IPTC), comment
    if (!drop) for (let k = 0; k < len + 2; k++) out.push(bytes[i + k]!);
    i += 2 + len;
  }
  const rest = bytes.subarray(i);
  const res = new Uint8Array(out.length + rest.length);
  res.set(out, 0);
  res.set(rest, out.length);
  return res;
}
