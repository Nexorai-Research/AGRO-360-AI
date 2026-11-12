import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGRO_DISCLAIMER,
  AGRO_MIN_CONFIDENCE,
  buildAdvisory,
  controlOf,
  decideAgro,
  eligibleProducts,
  matchSymptoms,
  matchVision,
  stripJpegMetadata,
  validateEntry,
} from '#ai';
import type { AgroEntry, AgroProductFact } from '#ai';
import { SAMPLE_ENTRIES, sampleEarlyBlight, sampleWithDose } from '../fixtures/agro-samples.ts';
import { parseVisionAnswer } from '../../apps/api/src/agro-vision.ts';

// UC-254/255/256 pure rules: matching only against approved entries, the confidence line, the symptom path, the product filter, the advisory templates and that no dose is ever invented.
const entry = (i: number, over: Record<string, unknown> = {}, status: AgroEntry['status'] = 'APPROVED'): AgroEntry => {
  const v = validateEntry({ ...SAMPLE_ENTRIES[i]!, ...over });
  if (!v.ok) throw new Error(JSON.stringify(v.errors));
  return { id: `e${i}-${status}`, ...v.value, version: 1, status, sample: true };
};
const blight = entry(0);
const whitefly = entry(1);
const all = SAMPLE_ENTRIES.map((_, i) => entry(i));

test('validation: a problem needs symptoms, a practice needs its text, unknown fields and bad sources are refused with the field', () => {
  const f = (b: Record<string, unknown>) => {
    const r = validateEntry(b);
    return r.ok ? [] : r.errors.map((e) => e.field);
  };
  assert.deepEqual(f(sampleEarlyBlight), []);
  assert.ok(f({ ...sampleEarlyBlight, symptoms: [] }).includes('symptoms'));
  assert.ok(f({ kind: 'SOWING', crop: 'Tomato', nameEn: 'Sowing', source: 'ICAR', sourceRef: 'ref 1' }).includes('summary'));
  assert.ok(f({ ...sampleEarlyBlight, source: 'BLOG' }).includes('source'));
  assert.ok(f({ ...sampleEarlyBlight, sourceRef: '' }).includes('sourceRef'));
  assert.ok(f({ ...sampleEarlyBlight, colour: 'red' }).includes('colour'));
  assert.ok(f({ ...sampleEarlyBlight, season: 'WINTER' }).includes('season'));
  assert.ok(f({ ...sampleEarlyBlight, kind: 'ALIEN' }).includes('kind'));
  assert.ok(f({ ...sampleEarlyBlight, ingredients: [], chemical: undefined, doseText: 'x dose' }).includes('doseText'), 'a dose needs something it belongs to');
});

test('unapproved entries are never matched or shown, in any path', () => {
  for (const status of ['DRAFT', 'SUBMITTED', 'REJECTED', 'RETIRED'] as const) {
    const e = entry(0, {}, status);
    assert.deepEqual(matchVision([{ name: 'Early blight', confidence: 0.95 }], [e], 'Tomato'), [], status);
    assert.deepEqual(matchSymptoms('concentric rings on older leaves brown spots with yellow halo', [e], 'Tomato'), [], status);
    assert.equal(buildAdvisory([entry(2, {}, status)], 'Tomato', null, null, null).empty, true, status);
  }
});

test('photo path: candidates match approved names in English, Hindi or Marathi and only for the same crop', () => {
  const m = matchVision(
    [
      { name: 'early blight', confidence: 0.82 },
      { name: 'Unknown rot', confidence: 0.9 },
    ],
    all,
    'tomato',
  );
  assert.equal(m.length, 1);
  assert.equal(m[0]!.name, 'Early blight');
  assert.equal(m[0]!.confidence, 0.82);
  assert.equal(matchVision([{ name: 'लवकर करपा', confidence: 0.7 }], all, 'Tomato').length, 1, 'Marathi name');
  assert.equal(matchVision([{ name: 'सफेद मक्खी', confidence: 0.7 }], all, 'Tomato')[0]!.name, 'Whitefly', 'Hindi name');
  assert.deepEqual(matchVision([{ name: 'Early blight', confidence: 0.9 }], all, 'Wheat'), [], 'another crop');
  assert.deepEqual(matchVision([{ name: 'Early blight', confidence: 7 }], all, 'Tomato'), [], 'a confidence outside 0..1 is ignored');
});

test('low confidence or nothing approved means "not sure - ask an expert" and an escalation; a good match does not escalate', () => {
  const low = matchVision([{ name: 'Early blight', confidence: AGRO_MIN_CONFIDENCE - 0.01 }], all, 'Tomato');
  const d = decideAgro(low, 2);
  assert.equal(d.outcome, 'NOT_SURE');
  assert.equal(d.escalate, true);
  assert.deepEqual(d.shown, []);
  assert.match(d.message, /ask an expert/);
  const none = decideAgro([], 0);
  assert.equal(none.outcome, 'NO_KNOWLEDGE');
  assert.equal(none.escalate, true);
  const ok = decideAgro(matchVision([{ name: 'Early blight', confidence: AGRO_MIN_CONFIDENCE }], all, 'Tomato'), 2);
  assert.equal(ok.outcome, 'MATCHED');
  assert.equal(ok.escalate, false);
  assert.match(ok.message, /not a diagnosis/);
});

test('symptom path: deterministic score, two symptoms needed, capped confidence, no match for unrelated words', () => {
  const m = matchSymptoms('I see concentric rings on older leaves and brown spots with a yellow halo', [blight, whitefly], 'Tomato');
  assert.equal(m[0]!.name, 'Early blight');
  assert.ok(m[0]!.confidence >= 0.6 && m[0]!.confidence <= 0.85);
  assert.deepEqual(m, matchSymptoms('I see concentric rings on older leaves and brown spots with a yellow halo', [blight, whitefly], 'Tomato'));
  assert.deepEqual(matchSymptoms('concentric rings', [blight], 'Tomato'), [], 'one symptom of three is not enough');
  assert.deepEqual(matchSymptoms('the field looks sad', [blight, whitefly], 'Tomato'), []);
  const all3 = matchSymptoms('concentric rings on older leaves, brown spots with yellow halo, leaves dry and drop', [blight], 'Tomato');
  assert.equal(all3[0]!.confidence, 0.85, 'a typed description is never shown as more than 0.85');
});

test('no dose is invented: control text is the entry text and a dose appears only when the entry states one, with its source', () => {
  const c1 = controlOf(blight);
  assert.equal(c1.dose, null);
  assert.deepEqual(c1.ingredients, ['Mancozeb']);
  const c2 = controlOf(whitefly);
  assert.equal(c2.dose?.text, sampleWithDose.doseText);
  assert.equal(c2.dose?.source, 'CIBRC_LABEL');
  assert.equal(c2.dose?.sourceRef, sampleWithDose.sourceRef);
  const json = JSON.stringify(c1);
  assert.doesNotMatch(json, /\b\d+(\.\d+)?\s*(ml|g|gm|kg|l|litre|per|%)\b/i, 'no figure with a unit that the entry did not state');
});

const fact = (over: Partial<AgroProductFact>): AgroProductFact => ({
  skuId: 's',
  code: 'P1',
  name: 'Product',
  ingredients: ['Mancozeb 75% WP'.split(' ')[0]!],
  active: true,
  banned: false,
  saleBlocked: false,
  registered: true,
  restricted: false,
  stockQty: 10,
  ...over,
});
test('products: ingredient match plus active, not banned, not restricted, not blocked, registered and in stock; each exclusion says why', () => {
  const r = eligibleProducts(blight, [
    fact({ code: 'OK', skuId: 'ok' }),
    fact({ code: 'INACTIVE', active: false }),
    fact({ code: 'BANNED', banned: true }),
    fact({ code: 'RESTRICTED', restricted: true }),
    fact({ code: 'BLOCKED', saleBlocked: true }),
    fact({ code: 'UNREG', registered: false }),
    fact({ code: 'NOSTOCK', stockQty: 0 }),
    fact({ code: 'OTHER', ingredients: ['Urea'] }),
    fact({ code: 'CASE', skuId: 'c2', ingredients: ['MANCOZEB'] }),
  ]);
  assert.deepEqual(
    r.lines.map((l) => l.code),
    ['CASE', 'OK'],
  );
  assert.deepEqual(r.excluded.map((x) => x.code).sort(), ['BANNED', 'BLOCKED', 'INACTIVE', 'NOSTOCK', 'RESTRICTED', 'UNREG']);
  assert.ok(r.excluded.every((x) => x.reason.length > 5));
  assert.ok(!r.excluded.some((x) => x.code === 'OTHER'), 'a product with other ingredients is simply not on the list');
});

test('advisory: fixed sections from approved entries of the crop, stage and season; entries of other stages or seasons are left out; always the disclaimer', () => {
  const a = buildAdvisory(all, 'Tomato', 'Vegetative', 'KHARIF', 'Rain 5 mm');
  assert.deepEqual(
    a.sections.map((s) => s.title),
    ['Sowing window', 'Nutrient schedule', 'Irrigation', 'Common problems'],
  );
  assert.equal(a.weatherNote, 'Rain 5 mm');
  assert.equal(a.disclaimer, AGRO_DISCLAIMER);
  assert.ok(a.sections.every((s) => s.items.every((i) => i.source && i.sourceRef && i.version >= 1)));
  const rabi = buildAdvisory(all, 'Tomato', null, 'RABI', null);
  assert.ok(!rabi.sections.some((s) => s.title === 'Sowing window'), 'a kharif entry is not shown for rabi');
  const flowering = buildAdvisory(all, 'Tomato', 'Flowering', null, null);
  assert.ok(!flowering.sections.some((s) => s.title === 'Nutrient schedule'), 'a vegetative-stage entry is not shown for flowering');
  const empty = buildAdvisory(all, 'Banana', null, null, null);
  assert.equal(empty.empty, true);
  assert.equal(empty.disclaimer, AGRO_DISCLAIMER);
});

test('the photo service answer must have the expected shape; anything else is refused, not repaired', () => {
  const ok = parseVisionAnswer(
    '```json\n{"poorImage":false,"notCrop":false,"candidates":[{"name":"Early blight","confidence":0.8},{"name":"x","confidence":4}]}\n```',
  );
  assert.deepEqual(ok.candidates, [{ name: 'Early blight', confidence: 0.8 }]);
  for (const bad of ['sure, it is blight', '{"candidates":[]}', '{"poorImage":"no","notCrop":false,"candidates":[]}'])
    assert.throws(
      () => parseVisionAnswer(bad),
      (e: any) => e.code === 'AGRO_VISION_UNREADABLE',
      bad,
    );
});

test('JPEG location data (EXIF/XMP/comment segments) is removed and the image data is kept; other bytes are returned as they are', () => {
  const exif = [0xff, 0xe1, 0x00, 0x06, 0x45, 0x78, 0x69, 0x66]; // APP1 with 4 bytes of payload
  const app0 = [0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46];
  const sos = [0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9];
  const src = Uint8Array.from([0xff, 0xd8, ...app0, ...exif, ...sos]);
  const out = stripJpegMetadata(src);
  assert.deepEqual([...out], [0xff, 0xd8, ...app0, ...sos]);
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
  assert.equal(stripJpegMetadata(png), png);
});
