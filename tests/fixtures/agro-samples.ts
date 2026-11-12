// SAMPLE agronomy entries for tests and the demo seed ONLY. They are shaped like real entries so the features can be exercised, but their text is placeholder wording and every source reference says
// SAMPLE: nothing here is agronomic advice, and production starts with no knowledge at all. Real entries are written by an agronomist from ICAR / state university / KVK / CIB&RC label sources and
// approved by a second person.
export const SAMPLE_REF = 'SAMPLE - not for field use';

export const sampleEarlyBlight = {
  kind: 'DISEASE',
  crop: 'Tomato',
  nameEn: 'Early blight',
  nameHi: 'अगेती झुलसा',
  nameMr: 'लवकर करपा',
  stage: 'Vegetative',
  symptoms: ['concentric rings on older leaves', 'brown spots with yellow halo', 'leaves dry and drop'],
  cultural: 'SAMPLE: remove affected leaves; rotate the crop.',
  biological: 'SAMPLE: biological control text from the source.',
  chemical: 'SAMPLE: fungicide as per the registered label.',
  ingredients: ['Mancozeb'],
  source: 'KVK',
  sourceRef: SAMPLE_REF,
};
export const sampleWithDose = {
  kind: 'PEST',
  crop: 'Tomato',
  nameEn: 'Whitefly',
  nameHi: 'सफेद मक्खी',
  stage: 'Vegetative',
  symptoms: ['tiny white insects under leaves', 'sticky honeydew on leaves', 'leaf curl'],
  chemical: 'SAMPLE: insecticide as per the registered label.',
  ingredients: ['Imidacloprid'],
  doseText: 'SAMPLE dose wording exactly as printed in the cited label',
  source: 'CIBRC_LABEL',
  sourceRef: SAMPLE_REF,
};
export const sampleSowing = {
  kind: 'SOWING',
  crop: 'Tomato',
  nameEn: 'Sowing window',
  season: 'KHARIF',
  summary: 'SAMPLE: sowing window text as the source states it.',
  source: 'SAU',
  sourceRef: SAMPLE_REF,
};
export const sampleNutrient = {
  kind: 'NUTRIENT',
  crop: 'Tomato',
  nameEn: 'Nutrient schedule',
  stage: 'Vegetative',
  summary: 'SAMPLE: nutrient schedule text as the source states it.',
  source: 'ICAR',
  sourceRef: SAMPLE_REF,
};
export const sampleIrrigation = {
  kind: 'IRRIGATION',
  crop: 'Tomato',
  nameEn: 'Irrigation',
  summary: 'SAMPLE: irrigation text as the source states it.',
  source: 'ICAR',
  sourceRef: SAMPLE_REF,
};
export const SAMPLE_ENTRIES = [sampleEarlyBlight, sampleWithDose, sampleSowing, sampleNutrient, sampleIrrigation];
