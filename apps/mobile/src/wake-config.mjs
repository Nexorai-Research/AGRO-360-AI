// Single source of truth for the native "Hey Agro" wake word (sherpa-onnx keyword spotting, see android/.../wake/).
// scripts/gen-wake-assets.mjs turns this object into android/app/src/main/assets/wake/{keywords.txt,wake-config.json};
// the Kotlin service only reads those two files, so every detection threshold lives here and nowhere else.
// Tokens are BPE pieces of the model's bpe.model (computed once with sentencepiece, e.g. "HEY AGRO" -> ▁HE Y ▁A G RO)
// and must exist in the model's tokens.txt (validateWakeConfig checks that).

export const WAKE_CONFIG = Object.freeze({
  sampleRate: 16000,
  chunkMs: 80, // audio read size per loop; the model decodes in 160 ms chunks, 80 ms keeps latency low
  cooldownMs: 2500, // ignore further hits this long after one
  engine: Object.freeze({
    numThreads: 1,
    maxActivePaths: 4,
    numTrailingBlanks: 1,
    keywordsScore: 1.0, // default boost for phrases that do not set their own
    keywordsThreshold: 0.25, // default trigger threshold; LOWER = easier to trigger = more false accepts
  }),
  phrases: Object.freeze([
    // boost: bonus score per token (raise if it misses you); threshold: acoustic score needed (raise if it triggers on noise)
    { id: 'HEY_AGRO', tokens: ['▁HE', 'Y', '▁A', 'G', 'RO'], boost: 1.5, threshold: 0.3 },
    { id: 'HEY_AGGRO', tokens: ['▁HE', 'Y', '▁A', 'G', 'G', 'RO'], boost: 1.5, threshold: 0.3 },
  ]),
});

/** @param {any} cfg  @param {Set<string>|string[]} [vocab] tokens.txt symbols, when available  @returns {{ok:boolean, errors:string[]}} */
export function validateWakeConfig(cfg = WAKE_CONFIG, vocab) {
  const errors = [];
  const num = (v, name, min, max) => {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) errors.push(`${name} must be a number in [${min}, ${max}]`);
  };
  if (!cfg || typeof cfg !== 'object') return { ok: false, errors: ['config missing'] };
  if (cfg.sampleRate !== 16000) errors.push('sampleRate must be 16000 (the model is trained at 16 kHz)');
  num(cfg.chunkMs, 'chunkMs', 20, 500);
  num(cfg.cooldownMs, 'cooldownMs', 0, 60000);
  const e = cfg.engine ?? {};
  num(e.numThreads, 'engine.numThreads', 1, 4);
  num(e.maxActivePaths, 'engine.maxActivePaths', 1, 16);
  num(e.numTrailingBlanks, 'engine.numTrailingBlanks', 0, 8);
  num(e.keywordsScore, 'engine.keywordsScore', 0, 10);
  num(e.keywordsThreshold, 'engine.keywordsThreshold', 0, 1);
  const known = vocab ? new Set(vocab) : null;
  const ids = new Set();
  if (!Array.isArray(cfg.phrases) || cfg.phrases.length === 0) errors.push('at least one phrase is required');
  for (const p of Array.isArray(cfg.phrases) ? cfg.phrases : []) {
    if (!p || !/^[A-Z0-9_]{1,40}$/.test(p.id ?? '')) {
      errors.push(`phrase id must match [A-Z0-9_]{1,40}: ${p?.id}`);
      continue;
    }
    if (ids.has(p.id)) errors.push(`duplicate phrase id ${p.id}`);
    ids.add(p.id);
    if (!Array.isArray(p.tokens) || p.tokens.length < 3 || p.tokens.some((t) => typeof t !== 'string' || !t || /\s/.test(t)))
      errors.push(`${p.id}: tokens must be >= 3 non-empty strings without spaces (short phrases false-trigger)`);
    else if (known) for (const t of p.tokens) if (!known.has(t)) errors.push(`${p.id}: token "${t}" is not in tokens.txt`);
    num(p.boost, `${p.id}.boost`, 0, 10);
    num(p.threshold, `${p.id}.threshold`, 0, 1);
  }
  return { ok: errors.length === 0, errors };
}

/** sherpa-onnx keywords file: one phrase per line "TOKENS :boost #threshold @label". Throws on an invalid config. */
export function buildKeywordsFile(cfg = WAKE_CONFIG, vocab) {
  const v = validateWakeConfig(cfg, vocab);
  if (!v.ok) throw new Error(`invalid wake config: ${v.errors.join('; ')}`);
  return cfg.phrases.map((p) => `${p.tokens.join(' ')} :${p.boost} #${p.threshold} @${p.id}`).join('\n') + '\n';
}

/** Runtime JSON the Kotlin service reads (engine numbers + timing). */
export function buildRuntimeJson(cfg = WAKE_CONFIG) {
  const v = validateWakeConfig(cfg);
  if (!v.ok) throw new Error(`invalid wake config: ${v.errors.join('; ')}`);
  return JSON.stringify({ sampleRate: cfg.sampleRate, chunkMs: cfg.chunkMs, cooldownMs: cfg.cooldownMs, ...cfg.engine }, null, 2) + '\n';
}
